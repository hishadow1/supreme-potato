// RUNE DUEL authoritative simulation. Pure JS (no DOM, no three.js): runs in the browser and in Node.
// One World owns all gameplay state; offline modes step it locally, the server steps it at TICK.SERVER_HZ and
// clients mirror it through getState()/setState(). Gameplay occurrences are queued as plain-object sim events
// and handed out by drainEvents(). See ARCHITECTURE.md §5 for the frozen contract.

import { PLAYER, DUMMY, MATCH, NET } from './constants.js';
import { clamp, wrapAngle, makeRng } from './math.js';
import { ARENA, COLLIDERS, SPAWNS, spawnOrder } from './arena-layout.js';
import { SPELL_BY_ID, SPELL_ORDER } from './spells.js';

const SUBSTEP = 1 / 60;
const MAX_STEP = 0.25;            // longest simulated span per step() call (avoids spiral of death)
const STATUS_TICK = 0.25;         // DoT / HoT / drain damage is grouped into events at this interval
const CHANNEL_MOVE = 0.6;         // movement multiplier while channelling
const DUMMY_MOVE = 0.55;          // moving dummies strafe at this fraction of player speed
const HIST_LEN = 32;              // lag-compensation samples per player (one per step)
const AIM_FALLBACK = 60;
const PITCH_LIMIT = 1.5;

const R = PLAYER.RADIUS;
const H = PLAYER.HEIGHT;

const M_FLOOR = 1, M_COLLIDER = 2, M_WALL = 4, M_PLAYER = 8;
const M_ALL = 15, M_STATIC = M_FLOOR | M_COLLIDER | M_WALL;

export const DEFAULT_RULES = Object.freeze({
  respawn: false, rounds: false, roundsToWin: MATCH.ROUNDS_TO_WIN, teams: false, friendlyFire: false,
  infiniteMana: false, noCooldowns: false, countdown: MATCH.COUNTDOWN, keepHistory: false, timeScale: 1,
});

// Static colliders with precomputed box axes.
const STATIC = COLLIDERS.map((c) => (c.type === 'box'
  ? { type: 'box', x: c.x, z: c.z, hw: c.hw, hd: c.hd, h: c.h, rot: c.rot, c: Math.cos(c.rot), s: Math.sin(c.rot), r: 0 }
  : { type: 'cyl', x: c.x, z: c.z, r: c.r, h: c.h, hw: 0, hd: 0, rot: 0, c: 1, s: 0 }));

// canCast results are shared frozen objects so callers (bots, UI) can query every frame without allocating.
const CAN = Object.freeze({
  ok: Object.freeze({ ok: true, reason: null }),
  mana: Object.freeze({ ok: false, reason: 'mana' }),
  cooldown: Object.freeze({ ok: false, reason: 'cooldown' }),
  gcd: Object.freeze({ ok: false, reason: 'gcd' }),
  dead: Object.freeze({ ok: false, reason: 'dead' }),
  state: Object.freeze({ ok: false, reason: 'state' }),
  unknown: Object.freeze({ ok: false, reason: 'unknown' }),
});

const fin = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

// ---------------------------------------------------------------------------------------------
// InputFrame
// ---------------------------------------------------------------------------------------------
export function createInputFrame() {
  return { seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, cast: null, fizzle: false };
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers (allocation free)
// ---------------------------------------------------------------------------------------------

// Ray vs vertical cylinder (axis Y, centre cx/cz, radius r, y in [y0,y1]). Returns t >= 0 or -1.
function rayCyl(ox, oy, oz, dx, dy, dz, cx, cz, r, y0, y1, maxT) {
  const fx = ox - cx, fz = oz - cz;
  const c = fx * fx + fz * fz - r * r;
  const a = dx * dx + dz * dz;
  if (c <= 0) {
    if (oy >= y0 && oy <= y1) return 0;
    if (oy > y1 && dy < 0) {
      const t = (y1 - oy) / dy;
      if (t > maxT) return -1;
      const hx = fx + dx * t, hz = fz + dz * t;
      return hx * hx + hz * hz <= r * r ? t : -1;
    }
    if (oy < y0 && dy > 0) {
      const t = (y0 - oy) / dy;
      if (t > maxT) return -1;
      const hx = fx + dx * t, hz = fz + dz * t;
      return hx * hx + hz * hz <= r * r ? t : -1;
    }
    return -1;
  }
  if (a < 1e-12) return -1;
  const b = fx * dx + fz * dz;
  const disc = b * b - a * c;
  if (disc < 0) return -1;
  const t = (-b - Math.sqrt(disc)) / a;
  if (t < 0 || t > maxT) return -1;
  const y = oy + dy * t;
  if (y >= y0 && y <= y1) return t;
  // missed the side: may still enter through a cap further along
  let tc = -1;
  if (y > y1 && dy < 0) tc = (y1 - oy) / dy;
  else if (y < y0 && dy > 0) tc = (y0 - oy) / dy;
  if (tc < t || tc > maxT) return -1;
  const hx = fx + dx * tc, hz = fz + dz * tc;
  return hx * hx + hz * hz <= r * r ? tc : -1;
}

// Ray vs oriented box (local X = (c,0,-s), local Z = (s,0,c)), y in [y0,y1]. Returns t >= 0 or -1.
function rayBox(ox, oy, oz, dx, dy, dz, cx, cz, cs, sn, hw, hd, y0, y1, maxT) {
  const px = ox - cx, pz = oz - cz;
  const ou = px * cs - pz * sn, ow = px * sn + pz * cs;
  const du = dx * cs - dz * sn, dw = dx * sn + dz * cs;
  let t0 = 0, t1 = maxT;
  // u slab
  if (Math.abs(du) < 1e-12) { if (ou < -hw || ou > hw) return -1; }
  else {
    let a = (-hw - ou) / du, b = (hw - ou) / du;
    if (a > b) { const k = a; a = b; b = k; }
    if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return -1;
  }
  if (Math.abs(dw) < 1e-12) { if (ow < -hd || ow > hd) return -1; }
  else {
    let a = (-hd - ow) / dw, b = (hd - ow) / dw;
    if (a > b) { const k = a; a = b; b = k; }
    if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return -1;
  }
  if (Math.abs(dy) < 1e-12) { if (oy < y0 || oy > y1) return -1; }
  else {
    let a = (y0 - oy) / dy, b = (y1 - oy) / dy;
    if (a > b) { const k = a; a = b; b = k; }
    if (a > t0) t0 = a; if (b < t1) t1 = b; if (t0 > t1) return -1;
  }
  return t0;
}

// Push a circle (feet at p.x/p.z, height p.y) out of an oriented box; removes the inward velocity.
function pushOutBox(p, cx, cz, cs, sn, hw, hd, rad) {
  const px = p.x - cx, pz = p.z - cz;
  const u = px * cs - pz * sn, w = px * sn + pz * cs;
  const cu = u < -hw ? -hw : u > hw ? hw : u;
  const cw = w < -hd ? -hd : w > hd ? hd : w;
  let du = u - cu, dw = w - cw;
  const d2 = du * du + dw * dw;
  if (d2 >= rad * rad) return false;
  let nu, nw, pen;
  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    nu = du / d; nw = dw / d; pen = rad - d;
  } else {
    const pu = hw - Math.abs(u), pw = hd - Math.abs(w);
    if (pu < pw) { nu = u >= 0 ? 1 : -1; nw = 0; pen = pu + rad; }
    else { nu = 0; nw = w >= 0 ? 1 : -1; pen = pw + rad; }
  }
  // local -> world: X axis (cs,-sn), Z axis (sn,cs)
  const nx = nu * cs + nw * sn, nz = -nu * sn + nw * cs;
  p.x += nx * pen; p.z += nz * pen;
  const vn = p.vx * nx + p.vz * nz;
  if (vn < 0) { p.vx -= vn * nx; p.vz -= vn * nz; }
  return true;
}

function pushOutCyl(p, cx, cz, r) {
  let dx = p.x - cx, dz = p.z - cz;
  const minD = r + R;
  const d2 = dx * dx + dz * dz;
  if (d2 >= minD * minD) return false;
  let d = Math.sqrt(d2);
  if (d < 1e-6) { dx = 1; dz = 0; d = 1; }
  const nx = dx / d, nz = dz / d;
  p.x = cx + nx * minD; p.z = cz + nz * minD;
  const vn = p.vx * nx + p.vz * nz;
  if (vn < 0) { p.vx -= vn * nx; p.vz -= vn * nz; }
  return true;
}

function clampArena(p) {
  const max = ARENA.PLAYABLE_RADIUS - R;
  const r2 = p.x * p.x + p.z * p.z;
  if (r2 <= max * max) return;
  const r = Math.sqrt(r2), nx = p.x / r, nz = p.z / r;
  p.x = nx * max; p.z = nz * max;
  const vn = p.vx * nx + p.vz * nz;
  if (vn > 0) { p.vx -= vn * nx; p.vz -= vn * nz; }
}

function resolveCollisions(p, walls) {
  for (let iter = 0; iter < 2; iter++) {
    for (let i = 0; i < STATIC.length; i++) {
      const c = STATIC[i];
      if (p.y >= c.h) continue;
      if (c.type === 'cyl') pushOutCyl(p, c.x, c.z, c.r);
      else pushOutBox(p, c.x, c.z, c.c, c.s, c.hw, c.hd, R);
    }
    if (walls) {
      for (let i = 0; i < walls.length; i++) {
        const w = walls[i];
        if (w.hp <= 0 || p.y >= w.h) continue;
        pushOutBox(p, w.x, w.z, Math.cos(w.rot), Math.sin(w.rot), w.hw, w.hd, R);
      }
    }
    clampArena(p);
  }
}

// ---------------------------------------------------------------------------------------------
// Shared movement (server sim AND client prediction)
// ---------------------------------------------------------------------------------------------
export function stepPlayerMovement(player, input, dt, world) {
  const p = player;
  if (!p.alive || !(dt > 0)) return p;
  if (input) {
    p.yaw = wrapAngle(fin(input.yaw, p.yaw));
    p.pitch = clamp(fin(input.pitch, p.pitch), -PITCH_LIMIT, PITCH_LIMIT);
  }
  const frozen = !!(world && world.match && world.match.state === 'countdown');
  let mx = 0, mz = 0;
  if (input && !frozen) { mx = clamp(fin(input.moveX), -1, 1); mz = clamp(fin(input.moveZ), -1, 1); }
  const ml = Math.sqrt(mx * mx + mz * mz);
  if (ml > 1) { mx /= ml; mz /= ml; }
  const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw);
  // world wish = right * mx + forward * mz ; right = (cy, -sy), forward = (-sy, -cy)
  const wx = cy * mx - sy * mz, wz = -sy * mx - cy * mz;
  let speed = PLAYER.MOVE_SPEED;
  if (p.slowT > 0) speed *= p.slowFactor;
  if (p.channel) speed *= CHANNEL_MOVE;
  if (p.kind === 'dummy') speed *= DUMMY_MOVE;
  const tx = wx * speed, tz = wz * speed;
  const moving = mx !== 0 || mz !== 0;
  let jump = !!(input && input.jump && !frozen);
  const walls = world ? world.walls : null;

  const n = Math.max(1, Math.ceil(dt / SUBSTEP - 1e-9));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    if (jump && p.onGround) { p.vy = PLAYER.JUMP_VEL; p.onGround = false; }
    jump = false;
    if (p.onGround) {
      if (moving) approach(p, tx, tz, PLAYER.ACCEL_GROUND * h);
      else { const k = Math.max(0, 1 - PLAYER.FRICTION * h); p.vx *= k; p.vz *= k; }
    } else if (moving) {
      approach(p, tx, tz, PLAYER.ACCEL_AIR * h);
    }
    p.vy += PLAYER.GRAVITY * h;
    p.x += p.vx * h; p.y += p.vy * h; p.z += p.vz * h;
    if (p.y <= ARENA.FLOOR_Y) { p.y = ARENA.FLOOR_Y; if (p.vy < 0) p.vy = 0; p.onGround = true; }
    else p.onGround = false;
    resolveCollisions(p, walls);
  }
  return p;
}

function approach(p, tx, tz, maxStep) {
  const dvx = tx - p.vx, dvz = tz - p.vz;
  const d = Math.sqrt(dvx * dvx + dvz * dvz);
  if (d <= maxStep) { p.vx = tx; p.vz = tz; }
  else { p.vx += (dvx / d) * maxStep; p.vz += (dvz / d) * maxStep; }
}

// ---------------------------------------------------------------------------------------------
// State factories
// ---------------------------------------------------------------------------------------------
function makeCooldowns() {
  const c = {};
  for (let i = 0; i < SPELL_ORDER.length; i++) c[SPELL_ORDER[i]] = 0;
  return c;
}

function makePlayer(o) {
  const dummyCfg = o.kind === 'dummy' ? o.dummy || {} : null;
  const maxHp = dummyCfg ? fin(dummyCfg.maxHp, DUMMY.MAX_HP) : PLAYER.MAX_HP;
  return {
    id: o.id, name: o.name || String(o.id), team: o.team ?? -1, kind: o.kind === 'dummy' ? 'dummy' : 'wizard',
    isBot: !!o.isBot, colorIndex: o.colorIndex | 0,
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, onGround: true,
    hp: maxHp, maxHp, mana: PLAYER.MAX_MANA, maxMana: PLAYER.MAX_MANA, alive: true, respawnT: 0,
    cooldowns: makeCooldowns(), gcd: 0,
    shield: 0, shieldT: 0, reflectT: 0,
    burnT: 0, burnDps: 0, poisonT: 0, poisonDps: 0, regenT: 0, regenHps: 0, slowT: 0, slowFactor: 1,
    channel: null, lastInputSeq: 0, lastDamagedBy: null,
    stats: { casts: 0, hits: 0, damage: 0, kills: 0, deaths: 0, healing: 0 },
    dummy: dummyCfg ? {
      behavior: dummyCfg.behavior || 'static', damageScale: fin(dummyCfg.damageScale, 0.5),
      fireInterval: fin(dummyCfg.fireInterval, 2.5), targetId: dummyCfg.targetId ?? null, maxHp,
      timer: fin(dummyCfg.fireInterval, 2.5), phase: 0,
    } : null,
    // extras (serialized, not part of the frozen PlayerState field list)
    spawn: o.spawn ? { x: fin(o.spawn.x), z: fin(o.spawn.z), yaw: fin(o.spawn.yaw) } : null,
    slot: -1, joinIndex: 0,
    burnSrc: null, poisonSrc: null, regenSrc: null,
    burnAcc: 0, poisonAcc: 0, regenAcc: 0, statusTickT: STATUS_TICK,
  };
}

function copyPlayer(p) {
  const o = { ...p };
  o.cooldowns = { ...p.cooldowns };
  o.stats = { ...p.stats };
  o.channel = p.channel ? { ...p.channel } : null;
  o.dummy = p.dummy ? { ...p.dummy } : null;
  o.spawn = p.spawn ? { ...p.spawn } : null;
  return o;
}

function assignPlayer(dst, src) {
  for (const k in src) {
    const v = src[k];
    if (k === 'cooldowns') Object.assign(dst.cooldowns, v);
    else if (k === 'stats') Object.assign(dst.stats, v);
    else if (k === 'channel' || k === 'dummy' || k === 'spawn') dst[k] = v ? { ...v } : null;
    else dst[k] = v;
  }
}

function syncArray(dst, src) {
  const n = src ? src.length : 0;
  for (let i = 0; i < n; i++) dst[i] = Object.assign(dst[i] && typeof dst[i] === 'object' ? dst[i] : {}, src[i]);
  dst.length = n;
}

// ---------------------------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------------------------
export class World {
  constructor({ seed = 1, rules = {} } = {}) {
    this.seed = seed;
    this.rng = makeRng(seed);
    this.rules = { ...DEFAULT_RULES, ...rules };
    this.time = 0;
    this.tick = 0;
    this.players = new Map();
    this.projectiles = [];
    this.walls = [];
    this.zones = [];
    this.beams = [];
    this.match = { state: 'idle', round: 0, t: 0, wins: {}, winner: null };
    this.colliders = COLLIDERS;
    this._events = [];
    this._nextId = 1;
    this._joinCounter = 0;
    this._inputs = new Map();
    this._hist = new Map();
    this._sidesAtStart = 0;
    // scratch
    this._hit = { hit: false, dist: 0, x: 0, y: 0, z: 0, playerId: null, kind: 'none' };
    this._hit2 = { hit: false, dist: 0, x: 0, y: 0, z: 0, playerId: null, kind: 'none' };
    this._v = { x: 0, y: 0, z: 0 };
    this._v2 = { x: 0, y: 0, z: 0 };
    this._sides = new Set();
  }

  // ---- players --------------------------------------------------------------------------------
  addPlayer({ id, name, team = -1, kind = 'wizard', isBot = false, colorIndex = 0, spawn, dummy } = {}) {
    if (this.players.has(id)) this.removePlayer(id);
    const p = makePlayer({ id, name, team, kind, isBot, colorIndex, spawn, dummy });
    p.joinIndex = this._joinCounter++;
    this.players.set(id, p);
    const inp = createInputFrame();
    inp.cast = { spellId: null, ax: 0, ay: 0, az: 0, rewind: 0 };
    inp.hasCast = false;
    this._inputs.set(id, inp);
    if (p.spawn) this._placeAt(p, p.spawn.x, p.spawn.z, p.spawn.yaw);
    else if (p.kind === 'dummy') this._placeAt(p, 0, 0, 0);
    else {
      const used = new Set();
      for (const q of this.players.values()) if (q !== p && q.kind === 'wizard' && q.slot >= 0) used.add(q.slot);
      const order = spawnOrder(Math.min(SPAWNS.length, used.size + 1));
      let slot = order.find((i) => !used.has(i));
      if (slot === undefined) { slot = 0; while (used.has(slot) && slot < SPAWNS.length - 1) slot++; }
      p.slot = slot;
      const s = SPAWNS[slot];
      this._placeAt(p, s.x, s.z, s.yaw);
    }
    if (p.dummy) { p.dummy.homeX = p.x; p.dummy.homeZ = p.z; p.dummy.homeYaw = p.yaw; }
    inp.yaw = p.yaw;
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      if (b.ownerId === id) this._endBeam(b);
      else if (b.targetId === id) b.targetId = null;
    }
    this._compactBeams();
    for (const q of this.players.values()) if (q.channel && q.channel.targetId === id) q.channel.targetId = null;
    this.players.delete(id);
    this._inputs.delete(id);
    this._hist.delete(id);
  }

  hasPlayer(id) { return this.players.has(id); }

  areEnemies(a, b) {
    if (!a || !b || a === b) return false;
    if (this.rules.teams && a.team >= 0 && a.team === b.team) return false;
    return true;
  }

  _canHurt(src, tgt) {
    if (!src) return true;
    if (src === tgt) return false;
    if (this.rules.teams && src.team >= 0 && src.team === tgt.team) return !!this.rules.friendlyFire;
    return true;
  }

  _placeAt(p, x, z, yaw) {
    p.x = x; p.y = 0; p.z = z; p.vx = 0; p.vy = 0; p.vz = 0; p.yaw = yaw; p.pitch = 0; p.onGround = true;
    const inp = this._inputs.get(p.id);
    if (inp) { inp.yaw = yaw; inp.pitch = 0; inp.moveX = 0; inp.moveZ = 0; }
  }

  // ---- input ----------------------------------------------------------------------------------
  setInput(id, frame) {
    const s = this._inputs.get(id);
    const p = this.players.get(id);
    if (!s || !p || !frame) return;
    s.moveX = clamp(fin(frame.moveX), -1, 1);
    s.moveZ = clamp(fin(frame.moveZ), -1, 1);
    s.yaw = fin(frame.yaw, s.yaw);
    s.pitch = clamp(fin(frame.pitch, s.pitch), -PITCH_LIMIT, PITCH_LIMIT);
    if (frame.jump) s.jump = true;
    if (frame.fizzle) s.fizzle = true;
    const c = frame.cast;
    if (c && typeof c.spellId === 'string') {
      s.hasCast = true;
      s.cast.spellId = c.spellId;
      s.cast.ax = fin(c.ax, NaN); s.cast.ay = fin(c.ay, NaN); s.cast.az = fin(c.az, NaN);
      s.cast.rewind = clamp(fin(c.rewind), 0, NET.MAX_REWIND);
    }
    if (typeof frame.seq === 'number' && frame.seq > p.lastInputSeq) p.lastInputSeq = frame.seq;
  }

  // ---- events ---------------------------------------------------------------------------------
  _emit(ev) { this._events.push(ev); }

  drainEvents() {
    const out = this._events;
    this._events = [];
    return out;
  }

  // ---- queries --------------------------------------------------------------------------------
  canCast(id, spellId) {
    const sp = SPELL_BY_ID[spellId];
    if (!sp) return CAN.unknown;
    const p = this.players.get(id);
    if (!p || !p.alive) return CAN.dead;
    const st = this.match.state;
    if (st === 'countdown' || st === 'roundEnd' || st === 'matchEnd') return CAN.state;
    if (p.gcd > 0) return CAN.gcd;
    if (!this.rules.noCooldowns && p.cooldowns[spellId] > 0) return CAN.cooldown;
    if (!this.rules.infiniteMana && p.mana < sp.manaCost) return CAN.mana;
    return CAN.ok;
  }

  eyePos(p, out) {
    out.x = p.x; out.y = p.y + PLAYER.EYE; out.z = p.z;
    return out;
  }

  staffOrigin(p, out) {
    const so = PLAYER.STAFF_OFFSET;
    const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw), sp = Math.sin(p.pitch), cp = Math.cos(p.pitch);
    // camera basis for rotation order YXZ
    const fx = -sy * cp, fy = sp, fz = -cy * cp;
    const rx = cy, rz = -sy;
    const ux = sy * sp, uy = cp, uz = cy * sp;
    out.x = p.x + rx * so.x + ux * so.y + fx * so.z;
    out.y = p.y + PLAYER.EYE + uy * so.y + fy * so.z;
    out.z = p.z + rz * so.x + uz * so.y + fz * so.z;
    return out;
  }

  raycast(ox, oy, oz, dx, dy, dz, maxDist, ignoreId, out) {
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    return this._cast(ox, oy, oz, dx / l, dy / l, dz / l, maxDist, ignoreId, 0, M_ALL, null, out || {});
  }

  // Swept query used by raycast, projectiles, line-of-sight and hitscan. `pad` inflates every shape
  // (sphere sweep approximation); `owner` skips players it cannot hurt (allies without friendly fire).
  _cast(ox, oy, oz, dx, dy, dz, maxDist, ignoreId, pad, mask, owner, out) {
    let best = maxDist, kind = 'none', pid = null;
    if ((mask & M_FLOOR) && dy < -1e-9) {
      let t = (ARENA.FLOOR_Y + pad - oy) / dy;
      if (t < 0) t = 0;
      if (t <= best) { best = t; kind = 'floor'; }
    }
    if (mask & M_COLLIDER) {
      for (let i = 0; i < STATIC.length; i++) {
        const c = STATIC[i];
        const t = c.type === 'cyl'
          ? rayCyl(ox, oy, oz, dx, dy, dz, c.x, c.z, c.r + pad, -pad, c.h + pad, best)
          : rayBox(ox, oy, oz, dx, dy, dz, c.x, c.z, c.c, c.s, c.hw + pad, c.hd + pad, -pad, c.h + pad, best);
        if (t >= 0 && t < best) { best = t; kind = 'collider'; pid = null; }
      }
    }
    if (mask & M_WALL) {
      const ws = this.walls;
      for (let i = 0; i < ws.length; i++) {
        const w = ws[i];
        if (w.hp <= 0) continue;
        const t = rayBox(ox, oy, oz, dx, dy, dz, w.x, w.z, Math.cos(w.rot), Math.sin(w.rot), w.hw + pad, w.hd + pad, -pad, w.h + pad, best);
        if (t >= 0 && t < best) { best = t; kind = 'wall'; pid = w.id; }
      }
    }
    if (mask & M_PLAYER) {
      for (const p of this.players.values()) {
        if (!p.alive || p.id === ignoreId) continue;
        if (owner && !this._canHurt(owner, p)) continue;
        const t = rayCyl(ox, oy, oz, dx, dy, dz, p.x, p.z, R + pad, p.y - pad, p.y + H + pad, best);
        if (t >= 0 && t < best) { best = t; kind = 'player'; pid = p.id; }
      }
    }
    out.hit = kind !== 'none';
    out.dist = best;
    out.x = ox + dx * best; out.y = oy + dy * best; out.z = oz + dz * best;
    out.kind = kind;
    out.playerId = kind === 'player' ? pid : null;
    out.wallId = kind === 'wall' ? pid : null;
    return out;
  }

  // Line of sight between two points against colliders and walls only.
  _los(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l < 1e-6) return true;
    const h = this._cast(ax, ay, az, dx / l, dy / l, dz / l, l, null, 0, M_COLLIDER | M_WALL, null, this._hit2);
    return !h.hit;
  }

  hasLineOfSight(a, b) {
    return this._los(a.x, a.y + PLAYER.CHEST, a.z, b.x, b.y + PLAYER.CHEST, b.z);
  }

  _wallById(id) {
    for (let i = 0; i < this.walls.length; i++) if (this.walls[i].id === id) return this.walls[i];
    return null;
  }

  // ---- match ----------------------------------------------------------------------------------
  startMatch() {
    const m = this.match;
    m.wins = {};
    m.winner = null;
    this._beginRound(1);
  }

  _beginRound(round) {
    const m = this.match;
    this.resetPlayers();
    m.round = round;
    m.winner = null;
    this._sidesAtStart = this._countAliveSides();
    if (this.rules.countdown > 0) { m.state = 'countdown'; m.t = this.rules.countdown; }
    else { m.state = 'fight'; m.t = 0; }
    this._emitRound();
  }

  _emitRound() {
    const m = this.match;
    this._emit({ type: 'round', state: m.state, round: m.round, t: m.t, winner: m.winner, wins: { ...m.wins } });
  }

  _sideKey(p) { return this.rules.teams && p.team >= 0 ? p.team : p.id; }

  _countAliveSides() {
    const s = this._sides;
    s.clear();
    for (const p of this.players.values()) if (p.kind === 'wizard' && p.alive) s.add(this._sideKey(p));
    return s.size;
  }

  _updateMatch(h) {
    const m = this.match;
    if (m.state === 'countdown') {
      m.t -= h;
      if (m.t <= 0) { m.t = 0; m.state = 'fight'; this._emitRound(); }
    } else if (m.state === 'roundEnd') {
      m.t -= h;
      if (m.t <= 0) this._beginRound(m.round + 1);
    } else if (m.state === 'fight' || m.state === 'idle') {
      m.t += h;
    }
  }

  _checkRoundOver() {
    const m = this.match;
    if (!this.rules.rounds || m.state !== 'fight' || this._sidesAtStart < 2) return;
    if (this._countAliveSides() > 1) return;
    let winner = null;
    for (const k of this._sides) winner = k;
    m.winner = winner;
    if (winner !== null) m.wins[winner] = (m.wins[winner] || 0) + 1;
    if (winner !== null && m.wins[winner] >= this.rules.roundsToWin) { m.state = 'matchEnd'; m.t = 0; }
    else { m.state = 'roundEnd'; m.t = MATCH.ROUND_END_DELAY; }
    this._endAllBeams();
    this._emitRound();
  }

  resetPlayers() {
    for (let i = 0; i < this.projectiles.length; i++) this._emitProjEnd(this.projectiles[i], 'expire', null);
    this.projectiles.length = 0;
    for (let i = 0; i < this.walls.length; i++) this._emit({ type: 'wallDown', id: this.walls[i].id, broken: false });
    this.walls.length = 0;
    this.zones.length = 0;
    this._endAllBeams();
    this._assignSpawns();
    for (const p of this.players.values()) {
      const wasDead = !p.alive;
      this._revive(p);
      if (p.kind === 'dummy') this._placeAt(p, p.dummy.homeX, p.dummy.homeZ, p.dummy.homeYaw);
      else if (p.spawn) this._placeAt(p, p.spawn.x, p.spawn.z, p.spawn.yaw);
      else { const s = SPAWNS[p.slot]; this._placeAt(p, s.x, s.z, s.yaw); }
      this._hist.delete(p.id);
      if (wasDead) this._emit({ type: 'respawn', pid: p.id, x: p.x, y: p.y, z: p.z });
    }
  }

  _assignSpawns() {
    const wiz = [];
    for (const p of this.players.values()) if (p.kind === 'wizard' && !p.spawn) wiz.push(p);
    wiz.sort((a, b) => a.joinIndex - b.joinIndex);
    if (this.rules.teams) {
      // team 0 fans out around spawn 0, team 1 around spawn 5, anyone else takes what is left
      const fan = [[0, 1, 9, 2, 8, 3, 7, 4, 6, 5], [5, 4, 6, 3, 7, 2, 8, 1, 9, 0]];
      const used = new Set();
      const take = (pref) => { for (const i of pref) if (!used.has(i)) { used.add(i); return i; } return 0; };
      for (const p of wiz) if (p.team === 0 || p.team === 1) p.slot = take(fan[p.team]);
      for (const p of wiz) if (p.team !== 0 && p.team !== 1) p.slot = take(fan[0]);
    } else {
      const order = spawnOrder(wiz.length);
      for (let i = 0; i < wiz.length; i++) wiz[i].slot = order[i % order.length];
    }
  }

  _revive(p) {
    p.alive = true; p.hp = p.maxHp; p.mana = p.maxMana; p.respawnT = 0;
    for (let i = 0; i < SPELL_ORDER.length; i++) p.cooldowns[SPELL_ORDER[i]] = 0;
    p.gcd = 0;
    this._clearStatuses(p);
  }

  _clearStatuses(p) {
    p.shield = 0; p.shieldT = 0; p.reflectT = 0;
    p.burnT = 0; p.burnDps = 0; p.poisonT = 0; p.poisonDps = 0; p.regenT = 0; p.regenHps = 0;
    p.slowT = 0; p.slowFactor = 1; p.channel = null;
    p.burnSrc = null; p.poisonSrc = null; p.regenSrc = null;
    p.burnAcc = 0; p.poisonAcc = 0; p.regenAcc = 0; p.statusTickT = STATUS_TICK;
  }

  // Spawn for a respawning wizard: the fixed spawn whose nearest living enemy is farthest away.
  _respawnPoint(p) {
    if (p.spawn) return p.spawn;
    let best = SPAWNS[p.slot >= 0 ? p.slot : 0], bestD = -1;
    for (let i = 0; i < SPAWNS.length; i++) {
      const s = SPAWNS[i];
      let nearest = Infinity;
      for (const q of this.players.values()) {
        if (!q.alive || q === p || !this.areEnemies(p, q)) continue;
        const dx = q.x - s.x, dz = q.z - s.z, d = dx * dx + dz * dz;
        if (d < nearest) nearest = d;
      }
      if (nearest > bestD) { bestD = nearest; best = s; }
    }
    return best;
  }

  // ---- stepping -------------------------------------------------------------------------------
  step(dt) {
    if (!(dt > 0)) return;
    let sdt = dt * fin(this.rules.timeScale, 1);
    if (!(sdt > 0)) return;
    if (sdt > MAX_STEP) sdt = MAX_STEP;
    const n = Math.max(1, Math.ceil(sdt / SUBSTEP - 1e-9));
    const h = sdt / n;
    for (let i = 0; i < n; i++) this._substep(h, i === 0);
    this.tick++;
    if (this.rules.keepHistory) this._recordHistory();
  }

  _substep(h, first) {
    this.time += h;
    this._updateMatch(h);
    const rules = this.rules;
    for (const p of this.players.values()) {
      const inp = this._inputs.get(p.id);
      if (!p.alive) {
        if (p.respawnT > 0) {
          p.respawnT -= h;
          if (p.respawnT <= 0) this._respawn(p);
        }
        if (first) inp.jump = false;
        continue;
      }
      if (p.kind === 'dummy') this._dummyThink(p, inp, h);
      stepPlayerMovement(p, inp, h, this);
      inp.jump = false;
      // timers
      if (p.gcd > 0) p.gcd = Math.max(0, p.gcd - h);
      const cds = p.cooldowns;
      for (let k = 0; k < SPELL_ORDER.length; k++) {
        const id = SPELL_ORDER[k];
        if (cds[id] > 0) cds[id] = Math.max(0, cds[id] - h);
      }
      if (rules.infiniteMana) p.mana = p.maxMana;
      else if (p.mana < p.maxMana) p.mana = Math.min(p.maxMana, p.mana + PLAYER.MANA_REGEN * h);
      this._updateStatuses(p, h);
    }
    if (first) this._processCasts();
    this._updateProjectiles(h);
    this._updateZones(h);
    this._updateWalls(h);
    this._updateBeams(h);
    this._checkRoundOver();
  }

  _processCasts() {
    for (const p of this.players.values()) {
      const inp = this._inputs.get(p.id);
      if (inp.fizzle) {
        inp.fizzle = false;
        if (p.alive) {
          if (!this.rules.infiniteMana) p.mana = Math.max(0, p.mana - PLAYER.FIZZLE_MANA);
          const o = this.staffOrigin(p, this._v);
          this._emit({ type: 'fizzle', pid: p.id, x: o.x, y: o.y, z: o.z });
        }
      }
      if (inp.hasCast) {
        inp.hasCast = false;
        const c = inp.cast;
        this.castSpell(p.id, c.spellId, c.ax, c.ay, c.az, c.rewind);
      }
    }
  }

  // Validated cast entry point (used for queued InputFrame casts and in-sim dummies).
  castSpell(id, spellId, ax, ay, az, rewind = 0) {
    const p = this.players.get(id);
    const res = this.canCast(id, spellId);
    if (!res.ok) {
      this._emit({ type: 'castFail', pid: id, spellId, reason: res.reason });
      return false;
    }
    const sp = SPELL_BY_ID[spellId];
    if (!this.rules.infiniteMana) p.mana -= sp.manaCost;
    if (!this.rules.noCooldowns) p.cooldowns[spellId] = sp.cooldown;
    p.gcd = PLAYER.GLOBAL_COOLDOWN;
    p.stats.casts++;
    if (p.channel) this._endChannelOf(p);

    const o = this.staffOrigin(p, this._v);
    const ox = o.x, oy = o.y, oz = o.z;
    // aim validation: non-finite or degenerate aim points fall back to the look direction
    const cp = Math.cos(p.pitch);
    const lx = -Math.sin(p.yaw) * cp, ly = Math.sin(p.pitch), lz = -Math.cos(p.yaw) * cp;
    if (!(Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(az))) {
      ax = p.x + lx * AIM_FALLBACK; ay = p.y + PLAYER.EYE + ly * AIM_FALLBACK; az = p.z + lz * AIM_FALLBACK;
    }
    let dx = ax - ox, dy = ay - oy, dz = az - oz;
    let l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    // aim points inside the staff's reach give no usable direction: shoot along the view instead
    if (l < 1) { dx = lx; dy = ly; dz = lz; l = 1; }
    dx /= l; dy /= l; dz /= l;
    this._emit({ type: 'cast', pid: id, spellId, x: ox, y: oy, z: oz, ax, ay, az });

    switch (sp.kind) {
      case 'projectile': this._spawnProjectile(sp, p, ox, oy, oz, dx, dy, dz, 1, false); break;
      case 'self': this._castHeal(p, sp); break;
      case 'shield':
        p.shield = sp.absorb; p.shieldT = sp.duration;
        this._emit({ type: 'shieldUp', pid: id, absorb: sp.absorb, duration: sp.duration });
        break;
      case 'wall': this._castWall(p, sp, ax, az); break;
      case 'hitscan': this._castLightning(p, sp, ox, oy, oz, dx, dy, dz, rewind); break;
      case 'blink': this._castBlink(p, sp, ax, az); break;
      case 'targetAoe': this._castMeteor(p, sp, ax, az); break;
      case 'beam': this._castDrain(p, sp, dx, dy, dz, rewind); break;
      case 'nova': this._castNova(p, sp); break;
      case 'cone': this._castWind(p, sp, dx, dz); break;
      case 'reflect':
        p.reflectT = sp.duration;
        this._emit({ type: 'reflectUp', pid: id, duration: sp.duration });
        break;
      default: break;
    }
    return true;
  }

  // ---- spells ---------------------------------------------------------------------------------
  _spawnProjectile(sp, owner, x, y, z, dx, dy, dz, power, reflected) {
    const pr = {
      id: this._nextId++, spellId: sp.id, ownerId: owner.id, team: owner.team,
      x, y, z, vx: dx * sp.speed, vy: dy * sp.speed, vz: dz * sp.speed,
      r: sp.radius, t: 0, life: Math.min(sp.lifetime, sp.range / sp.speed), reflected, power,
    };
    this.projectiles.push(pr);
    this._emit({ type: 'proj', id: pr.id, spellId: sp.id, ownerId: owner.id, x, y, z, vx: pr.vx, vy: pr.vy, vz: pr.vz });
    return pr;
  }

  _castHeal(p, sp) {
    const was = p.regenT > 0;
    p.regenT = sp.heal.duration;
    p.regenHps = sp.heal.amount / sp.heal.duration;
    p.regenSrc = p.id;
    if (!was) this._emit({ type: 'status', pid: p.id, status: 'regen', on: true });
  }

  _castWall(p, sp, ax, az) {
    const cfg = sp.wall;
    let dx = ax - p.x, dz = az - p.z;
    let d = Math.sqrt(dx * dx + dz * dz);
    if (!Number.isFinite(d) || d < 1e-3) { dx = -Math.sin(p.yaw); dz = -Math.cos(p.yaw); d = cfg.minDist; }
    else { dx /= d; dz /= d; }
    d = clamp(d, cfg.minDist, cfg.maxDist);
    let x = p.x + dx * d, z = p.z + dz * d;
    const lim = ARENA.PLAYABLE_RADIUS - 1, r = Math.sqrt(x * x + z * z);
    if (r > lim) { x *= lim / r; z *= lim / r; }
    const w = {
      id: this._nextId++, ownerId: p.id, x, z, rot: Math.atan2(dx, dz),
      hw: cfg.hw, hd: cfg.hd, h: cfg.h, hp: cfg.hp, t: 0, life: sp.duration,
    };
    this.walls.push(w);
    this._emit({ type: 'wallUp', id: w.id, ownerId: p.id, x, z, rot: w.rot, hw: w.hw, hd: w.hd, h: w.h, life: w.life });
  }

  _castLightning(p, sp, ox, oy, oz, dx, dy, dz, rewind) {
    const rewound = rewind > 0 && this.rules.keepHistory ? this._rewind(this.time - rewind, p.id) : false;
    const hit = this._cast(ox, oy, oz, dx, dy, dz, sp.range, p.id, 0.2, M_ALL, p, this._hit);
    if (rewound) this._restore();
    const kind = hit.kind, tid = hit.playerId, wid = hit.wallId;
    const tx = hit.x, ty = hit.y, tz = hit.z;
    this._emit({ type: 'lightning', pid: p.id, targetId: tid, x: ox, y: oy, z: oz, tx, ty, tz });
    if (kind === 'player') {
      const t = this.players.get(tid);
      if (t.reflectT > 0 && this.areEnemies(t, p)) {
        this._emit({ type: 'reflect', pid: t.id, projId: null, spellId: sp.id, x: tx, y: ty, z: tz });
        this._emit({ type: 'lightning', pid: t.id, targetId: p.id, x: tx, y: ty, z: tz, tx: p.x, ty: p.y + PLAYER.CHEST, tz: p.z });
        this._damage(p, t.id, sp.id, sp.damage, false);
        this._applySlow(p, sp.slow);
      } else {
        this._damage(t, p.id, sp.id, sp.damage, false);
        if (t.alive) this._applySlow(t, sp.slow);
      }
    } else if (kind === 'wall') {
      const w = this._wallById(wid);
      if (w) this._damageWall(w, sp.damage, tx, ty, tz);
    }
  }

  _applySlow(t, slow) {
    if (!slow || !t.alive) return;
    const was = t.slowT > 0;
    t.slowT = Math.max(t.slowT, slow.duration);
    t.slowFactor = Math.min(was ? t.slowFactor : 1, slow.factor);
    if (!was) this._emit({ type: 'status', pid: t.id, status: 'slow', on: true });
  }

  _castBlink(p, sp, ax, az) {
    let dx = ax - p.x, dz = az - p.z;
    let l = Math.sqrt(dx * dx + dz * dz);
    if (!Number.isFinite(l) || l < 0.5) { dx = -Math.sin(p.yaw); dz = -Math.cos(p.yaw); l = 1; }
    dx /= l; dz /= l;
    const fx = p.x, fy = p.y, fz = p.z;
    const stepLen = 0.2;
    let bx = p.x, bz = p.z;
    for (let d = stepLen; d <= sp.range + 1e-6; d += stepLen) {
      const nx = fx + dx * d, nz = fz + dz * d;
      if (!this.isPositionFree(nx, p.y, nz)) break;
      bx = nx; bz = nz;
    }
    p.x = bx; p.z = bz; p.vx = 0; p.vz = 0;
    this._emit({ type: 'blink', pid: p.id, fx, fy, fz, tx: p.x, ty: p.y, tz: p.z });
  }

  // True when a player-sized circle with feet at y fits at x/z.
  isPositionFree(x, y, z) {
    const max = ARENA.PLAYABLE_RADIUS - R;
    if (x * x + z * z > max * max) return false;
    const probe = this._probe || (this._probe = { x: 0, y: 0, z: 0, vx: 0, vz: 0 });
    for (let i = 0; i < STATIC.length; i++) {
      const c = STATIC[i];
      if (y >= c.h) continue;
      probe.x = x; probe.z = z; probe.vx = 0; probe.vz = 0;
      if (c.type === 'cyl' ? pushOutCyl(probe, c.x, c.z, c.r - 0.02) : pushOutBox(probe, c.x, c.z, c.c, c.s, c.hw, c.hd, R - 0.02)) return false;
    }
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (w.hp <= 0 || y >= w.h) continue;
      probe.x = x; probe.z = z; probe.vx = 0; probe.vz = 0;
      if (pushOutBox(probe, w.x, w.z, Math.cos(w.rot), Math.sin(w.rot), w.hw, w.hd, R - 0.02)) return false;
    }
    return true;
  }

  _castMeteor(p, sp, ax, az) {
    let x = Number.isFinite(ax) ? ax : p.x, z = Number.isFinite(az) ? az : p.z;
    let dx = x - p.x, dz = z - p.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > sp.range) { x = p.x + dx / d * sp.range; z = p.z + dz / d * sp.range; }
    const lim = ARENA.PLAYABLE_RADIUS, r = Math.sqrt(x * x + z * z);
    if (r > lim) { x *= lim / r; z *= lim / r; }
    const zone = { id: this._nextId++, kind: 'meteor', ownerId: p.id, x, z, r: sp.aoeRadius, t: 0, delay: sp.delay, life: sp.delay };
    this.zones.push(zone);
    this._emit({ type: 'meteorWarn', id: zone.id, ownerId: p.id, x, z, r: zone.r, delay: zone.delay });
  }

  _castDrain(p, sp, dx, dy, dz, rewind) {
    const rewound = rewind > 0 && this.rules.keepHistory ? this._rewind(this.time - rewind, p.id) : false;
    const target = this._acquireDrainTarget(p, sp, dx, dy, dz);
    if (rewound) this._restore();
    const b = { id: this._nextId++, spellId: sp.id, ownerId: p.id, targetId: target ? target.id : null, t: 0, life: sp.duration, acc: 0, tickT: STATUS_TICK };
    this.beams.push(b);
    p.channel = { spellId: sp.id, targetId: b.targetId, t: sp.duration };
    this._emit({ type: 'beamStart', id: b.id, pid: p.id, targetId: b.targetId, spellId: sp.id });
  }

  _acquireDrainTarget(p, sp, dx, dy, dz) {
    const ex = p.x, ey = p.y + PLAYER.EYE, ez = p.z;
    const cosMax = Math.cos(sp.cone);
    let best = null, bestCos = cosMax;
    for (const q of this.players.values()) {
      if (!q.alive || !this.areEnemies(p, q)) continue;
      const tx = q.x - ex, ty = q.y + PLAYER.CHEST - ey, tz = q.z - ez;
      const d = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (d > sp.range || d < 1e-6) continue;
      // widen the cone for close targets so point-blank drains still connect
      const c = (tx * dx + ty * dy + tz * dz) / d + Math.min(0.15, R / d);
      if (c < bestCos) continue;
      if (!this._los(ex, ey, ez, q.x, q.y + PLAYER.CHEST, q.z)) continue;
      bestCos = c; best = q;
    }
    return best;
  }

  _castNova(p, sp) {
    const cx = p.x, cy = p.y + PLAYER.CHEST, cz = p.z;
    this._emit({ type: 'nova', pid: p.id, spellId: sp.id, x: cx, y: p.y + 1, z: cz, r: sp.aoeRadius });
    for (const q of this.players.values()) {
      if (!q.alive || !this._canHurt(p, q)) continue;
      const dx = q.x - cx, dy = q.y + PLAYER.CHEST - cy, dz = q.z - cz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - R;
      if (d > sp.aoeRadius) continue;
      if (!this._los(cx, cy, cz, q.x, q.y + PLAYER.CHEST, q.z)) continue;
      this._damage(q, p.id, sp.id, sp.damage, false);
      if (q.alive) this._applyDot(q, sp.dot.type, sp.dot.dps, sp.dot.duration, p.id);
    }
    const zc = sp.zone;
    const zone = { id: this._nextId++, kind: 'poison', ownerId: p.id, x: cx, z: cz, r: zc.r, t: 0, delay: 0, life: zc.life };
    this.zones.push(zone);
  }

  _castWind(p, sp, adx, adz) {
    let dx = adx, dz = adz;
    let l = Math.sqrt(dx * dx + dz * dz);
    if (l < 1e-3) { dx = -Math.sin(p.yaw); dz = -Math.cos(p.yaw); l = 1; }
    dx /= l; dz /= l;
    const cx = p.x, cy = p.y + PLAYER.CHEST, cz = p.z;
    const cosA = Math.cos(sp.angle);
    this._emit({ type: 'gust', pid: p.id, x: cx, y: cy, z: cz, dx, dz, range: sp.range, angle: sp.angle });
    for (const q of this.players.values()) {
      if (!q.alive || !this._canHurt(p, q)) continue;
      const tx = q.x - cx, tz = q.z - cz;
      const d = Math.sqrt(tx * tx + tz * tz);
      if (d > sp.range + R || Math.abs(q.y - p.y) > 3) continue;
      let nx = dx, nz = dz;
      if (d > 1e-3) {
        nx = tx / d; nz = tz / d;
        if (d > 1.2 && nx * dx + nz * dz < cosA) continue;
      }
      if (!this._los(cx, cy, cz, q.x, q.y + PLAYER.CHEST, q.z)) continue;
      const f = 1 - 0.4 * clamp(d / sp.range, 0, 1);
      // push mostly along the gust, partly radially so grouped targets scatter
      let px = dx * 0.6 + nx * 0.4, pz = dz * 0.6 + nz * 0.4;
      const pl = Math.sqrt(px * px + pz * pz) || 1;
      px /= pl; pz /= pl;
      this._damage(q, p.id, sp.id, sp.damage, false);
      if (!q.alive) continue;
      this._knockback(q, p.id, px * sp.knockback * f, sp.lift, pz * sp.knockback * f);
      if (q.channel) this._endChannelOf(q);
    }
    // deflect hostile projectiles inside the cone (slightly longer reach than for bodies)
    const reach = sp.range + 2;
    const n = this.projectiles.length;
    for (let i = 0; i < n; i++) {
      const pr = this.projectiles[i];
      if (pr.t < 0 || pr.ownerId === p.id) continue;
      const owner = this.players.get(pr.ownerId);
      if (owner && !this._canHurt(owner, p)) continue;
      const tx = pr.x - cx, tz = pr.z - cz;
      const d = Math.sqrt(tx * tx + tz * tz);
      if (d > reach || Math.abs(pr.y - cy) > 4) continue;
      if (d > 1.2 && (tx * dx + tz * dz) / d < cosA) continue;
      this._emitProjEnd(pr, 'deflect', null);
      pr.t = -1; // mark dead; compacted in _updateProjectiles
      const sp2 = SPELL_BY_ID[pr.spellId];
      this._spawnProjectile(sp2, p, pr.x, pr.y, pr.z, dx, 0.05, dz, pr.power, true);
    }
  }

  _knockback(q, sourceId, vx, vy, vz) {
    q.vx = vx; q.vz = vz; q.vy = Math.max(q.vy, vy); q.onGround = false;
    if (q.y <= 0) q.y = 0.001;
    this._emit({ type: 'knockback', pid: q.id, sourceId, vx: q.vx, vy: q.vy, vz: q.vz });
  }

  // ---- damage / healing -----------------------------------------------------------------------
  _damage(t, srcId, spellId, amount, dot) {
    if (!t.alive || !(amount > 0)) return 0;
    const st = this.match.state;
    if (st === 'countdown' || st === 'roundEnd' || st === 'matchEnd') return 0;
    const src = srcId != null ? this.players.get(srcId) || null : null;
    if (src && !this._canHurt(src, t)) return 0;
    const cx = t.x, cy = t.y + PLAYER.CHEST, cz = t.z;
    let absorbed = 0;
    if (t.shield > 0) {
      absorbed = Math.min(t.shield, amount);
      t.shield -= absorbed;
      amount -= absorbed;
      this._emit({ type: 'shieldHit', pid: t.id, amount: absorbed, x: cx, y: cy, z: cz });
      if (t.shield <= 1e-6) {
        t.shield = 0; t.shieldT = 0;
        this._emit({ type: 'shieldDown', pid: t.id, broken: true });
      }
    }
    t.hp -= amount;
    if (src && src !== t) { src.stats.damage += amount; if (!dot) src.stats.hits++; }
    if (srcId != null) t.lastDamagedBy = srcId;
    this._emit({ type: 'damage', targetId: t.id, sourceId: srcId, spellId, amount, absorbed, hp: Math.max(0, t.hp), x: cx, y: cy, z: cz, dot });
    if (t.hp <= 0) this._kill(t, srcId, spellId);
    return amount;
  }

  _heal(t, srcId, spellId, amount, hot) {
    if (!t.alive || !(amount > 0)) return 0;
    const a = Math.min(amount, t.maxHp - t.hp);
    if (a <= 0) return 0;
    t.hp += a;
    const src = srcId != null ? this.players.get(srcId) : null;
    if (src) src.stats.healing += a;
    this._emit({ type: 'heal', targetId: t.id, sourceId: srcId, spellId, amount: a, hp: t.hp, hot });
    return a;
  }

  _applyDot(t, type, dps, duration, srcId) {
    if (type === 'burn') {
      const was = t.burnT > 0;
      t.burnT = Math.max(t.burnT, duration); t.burnDps = Math.max(was ? t.burnDps : 0, dps); t.burnSrc = srcId;
      if (!was) this._emit({ type: 'status', pid: t.id, status: 'burn', on: true });
    } else {
      const was = t.poisonT > 0;
      t.poisonT = Math.max(t.poisonT, duration); t.poisonDps = Math.max(was ? t.poisonDps : 0, dps); t.poisonSrc = srcId;
      if (!was) this._emit({ type: 'status', pid: t.id, status: 'poison', on: true });
    }
  }

  _kill(t, killerId, spellId) {
    t.hp = 0;
    t.alive = false;
    const killer = killerId != null ? this.players.get(killerId) : (t.lastDamagedBy != null ? this.players.get(t.lastDamagedBy) : null);
    if (killer && killer !== t) killer.stats.kills++;
    t.stats.deaths++;
    if (t.channel) this._endChannelOf(t);
    if (t.shield > 0 || t.shieldT > 0) this._emit({ type: 'shieldDown', pid: t.id, broken: false });
    if (t.reflectT > 0) this._emit({ type: 'reflectDown', pid: t.id });
    this._clearStatuses(t);
    for (let i = 0; i < this.beams.length; i++) if (this.beams[i].targetId === t.id) this.beams[i].targetId = null;
    if (t.kind === 'dummy') t.respawnT = DUMMY.RESPAWN_TIME;
    else t.respawnT = this.rules.respawn && !this.rules.rounds ? PLAYER.RESPAWN_TIME : 0;
    this._emit({ type: 'death', pid: t.id, killerId: killer ? killer.id : (killerId ?? null), spellId });
  }

  _respawn(p) {
    this._revive(p);
    if (p.kind === 'dummy') this._placeAt(p, p.dummy.homeX, p.dummy.homeZ, p.dummy.homeYaw);
    else { const s = this._respawnPoint(p); this._placeAt(p, s.x, s.z, s.yaw); }
    this._hist.delete(p.id);
    this._emit({ type: 'respawn', pid: p.id, x: p.x, y: p.y, z: p.z });
  }

  _updateStatuses(p, h) {
    if (p.burnT > 0) {
      p.burnAcc += p.burnDps * Math.min(h, p.burnT);
      p.burnT -= h;
      if (p.burnT <= 0) { p.burnT = 0; p.burnDps = 0; this._emit({ type: 'status', pid: p.id, status: 'burn', on: false }); }
    }
    if (p.poisonT > 0) {
      p.poisonAcc += p.poisonDps * Math.min(h, p.poisonT);
      p.poisonT -= h;
      if (p.poisonT <= 0) { p.poisonT = 0; p.poisonDps = 0; this._emit({ type: 'status', pid: p.id, status: 'poison', on: false }); }
    }
    if (p.regenT > 0) {
      p.regenAcc += p.regenHps * Math.min(h, p.regenT);
      p.regenT -= h;
      if (p.regenT <= 0) { p.regenT = 0; p.regenHps = 0; this._emit({ type: 'status', pid: p.id, status: 'regen', on: false }); }
    }
    if (p.slowT > 0) {
      p.slowT -= h;
      if (p.slowT <= 0) { p.slowT = 0; p.slowFactor = 1; this._emit({ type: 'status', pid: p.id, status: 'slow', on: false }); }
    }
    if (p.shieldT > 0) {
      p.shieldT -= h;
      if (p.shieldT <= 0) { p.shieldT = 0; p.shield = 0; this._emit({ type: 'shieldDown', pid: p.id, broken: false }); }
    }
    if (p.reflectT > 0) {
      p.reflectT -= h;
      if (p.reflectT <= 0) { p.reflectT = 0; this._emit({ type: 'reflectDown', pid: p.id }); }
    }
    p.statusTickT -= h;
    if (p.statusTickT <= 0) {
      p.statusTickT += STATUS_TICK;
      if (p.regenAcc > 0) { const a = p.regenAcc; p.regenAcc = 0; this._heal(p, p.regenSrc, 'heal', a, true); }
      if (p.burnAcc > 0) { const a = p.burnAcc; p.burnAcc = 0; this._damage(p, p.burnSrc, 'fireball', a, 'burn'); }
      if (p.alive && p.poisonAcc > 0) { const a = p.poisonAcc; p.poisonAcc = 0; this._damage(p, p.poisonSrc, 'poisonnova', a, 'poison'); }
    }
  }

  // ---- projectiles ----------------------------------------------------------------------------
  _emitProjEnd(pr, reason, targetId) {
    this._emit({ type: 'projEnd', id: pr.id, spellId: pr.spellId, ownerId: pr.ownerId, x: pr.x, y: pr.y, z: pr.z, reason, targetId });
  }

  _updateProjectiles(h) {
    const list = this.projectiles;
    const n = list.length;
    for (let i = 0; i < n; i++) {
      const pr = list[i];
      if (pr.t < 0) continue;
      pr.t += h;
      if (pr.t >= pr.life) { this._emitProjEnd(pr, 'expire', null); pr.t = -1; continue; }
      const sp = Math.sqrt(pr.vx * pr.vx + pr.vy * pr.vy + pr.vz * pr.vz);
      const step = sp * h;
      const owner = this.players.get(pr.ownerId) || null;
      const hit = this._cast(pr.x, pr.y, pr.z, pr.vx / sp, pr.vy / sp, pr.vz / sp, step, pr.ownerId, pr.r, M_ALL, owner, this._hit);
      if (!hit.hit) {
        pr.x += pr.vx * h; pr.y += pr.vy * h; pr.z += pr.vz * h;
        if (pr.y > ARENA.CEILING_Y) { this._emitProjEnd(pr, 'expire', null); pr.t = -1; }
        continue;
      }
      pr.x = hit.x; pr.y = hit.y; pr.z = hit.z;
      this._projectileImpact(pr, hit.kind, hit.playerId, hit.wallId, owner);
    }
    // compact (stable order, no allocation)
    let w = 0;
    for (let i = 0; i < list.length; i++) { const pr = list[i]; if (pr.t >= 0) list[w++] = pr; }
    list.length = w;
  }

  _projectileImpact(pr, kind, playerId, wallId, owner) {
    const sp = SPELL_BY_ID[pr.spellId];
    const dmg = sp.damage * pr.power;
    if (kind === 'player') {
      const t = this.players.get(playerId);
      if (t.reflectT > 0 && (!owner || this.areEnemies(t, owner))) {
        this._emitProjEnd(pr, 'reflect', t.id);
        this._emit({ type: 'reflect', pid: t.id, projId: pr.id, spellId: pr.spellId, x: pr.x, y: pr.y, z: pr.z });
        pr.t = -1;
        let dx = -pr.vx, dy = -pr.vy, dz = -pr.vz;
        if (owner && owner.alive) { dx = owner.x - pr.x; dy = owner.y + PLAYER.CHEST - pr.y; dz = owner.z - pr.z; }
        const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        // nudge the spawn point out of the reflector so it cannot re-hit it
        const nx = dx / l, ny = dy / l, nz = dz / l;
        this._spawnProjectile(sp, t, pr.x + nx * (R + pr.r), pr.y + ny * (R + pr.r), pr.z + nz * (R + pr.r), nx, ny, nz, pr.power, true);
        return;
      }
      const hadShield = t.shield > 0;
      const shieldBefore = t.shield;
      this._damage(t, pr.ownerId, pr.spellId, dmg, false);
      const fullyAbsorbed = hadShield && shieldBefore >= dmg;
      if (!fullyAbsorbed && t.alive && sp.dot) this._applyDot(t, sp.dot.type, sp.dot.dps * pr.power, sp.dot.duration, pr.ownerId);
      this._emitProjEnd(pr, fullyAbsorbed ? 'shield' : 'hit', t.id);
    } else if (kind === 'wall') {
      const w = this._wallById(wallId);
      if (w) this._damageWall(w, dmg, pr.x, pr.y, pr.z);
      this._emitProjEnd(pr, 'wall', null);
    } else {
      this._emitProjEnd(pr, kind === 'floor' ? 'floor' : 'collider', null);
    }
    pr.t = -1;
    if (sp.aoeRadius > 0) {
      this._emit({ type: 'explode', spellId: pr.spellId, ownerId: pr.ownerId, x: pr.x, y: pr.y, z: pr.z, r: sp.aoeRadius });
      const splash = (sp.splash || 0) * dmg;
      if (splash > 0) {
        for (const q of this.players.values()) {
          if (!q.alive || q.id === playerId || q.id === pr.ownerId) continue;
          if (owner && !this._canHurt(owner, q)) continue;
          const dx = q.x - pr.x, dz = q.z - pr.z;
          const dy = clamp(pr.y, q.y, q.y + H) - pr.y;
          if (Math.sqrt(dx * dx + dz * dz) - R > sp.aoeRadius || Math.abs(dy) > sp.aoeRadius) continue;
          if (!this._los(pr.x, pr.y + 0.1, pr.z, q.x, q.y + PLAYER.CHEST, q.z)) continue;
          this._damage(q, pr.ownerId, pr.spellId, splash, false);
        }
      }
    }
  }

  // ---- walls / zones / beams ------------------------------------------------------------------
  _damageWall(w, amount, x, y, z) {
    if (w.hp <= 0) return;
    w.hp -= amount;
    this._emit({ type: 'wallHit', id: w.id, x, y, z, amount });
    if (w.hp <= 0) { w.hp = 0; this._emit({ type: 'wallDown', id: w.id, broken: true }); }
  }

  _updateWalls(h) {
    const ws = this.walls;
    let k = 0;
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i];
      if (w.hp > 0) {
        w.t += h;
        if (w.t >= w.life) { w.hp = 0; this._emit({ type: 'wallDown', id: w.id, broken: false }); }
      }
      if (w.hp > 0) ws[k++] = w;
    }
    ws.length = k;
  }

  _updateZones(h) {
    const zs = this.zones;
    let k = 0;
    for (let i = 0; i < zs.length; i++) {
      const z = zs[i];
      z.t += h;
      const owner = this.players.get(z.ownerId) || null;
      if (z.kind === 'meteor') {
        if (z.t >= z.delay) { this._meteorImpact(z, owner); continue; }
      } else if (z.kind === 'poison') {
        const sp = SPELL_BY_ID.poisonnova;
        for (const q of this.players.values()) {
          if (!q.alive || (owner && !this._canHurt(owner, q)) || q.id === z.ownerId) continue;
          if (q.y > 3) continue;
          const dx = q.x - z.x, dz = q.z - z.z;
          if (dx * dx + dz * dz > (z.r + R) * (z.r + R)) continue;
          if (q.poisonT < sp.zone.refresh) this._applyDot(q, 'poison', sp.zone.dps, sp.zone.refresh, z.ownerId);
        }
        if (z.t >= z.life) continue;
      }
      zs[k++] = z;
    }
    zs.length = k;
  }

  _meteorImpact(z, owner) {
    const sp = SPELL_BY_ID.meteor;
    this._emit({ type: 'meteorImpact', id: z.id, ownerId: z.ownerId, x: z.x, z: z.z, r: z.r });
    this._emit({ type: 'explode', spellId: 'meteor', ownerId: z.ownerId, x: z.x, y: 0, z: z.z, r: z.r });
    for (const q of this.players.values()) {
      if (!q.alive || q.id === z.ownerId || (owner && !this._canHurt(owner, q))) continue;
      if (q.y > z.r + 1) continue;
      const dx = q.x - z.x, dz = q.z - z.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      const d = Math.max(0, dist - R);
      if (d > z.r) continue;
      const inner = z.r * 0.4;
      const f = d <= inner ? 1 : 1 - 0.5 * (d - inner) / (z.r - inner);
      this._damage(q, z.ownerId, 'meteor', sp.damage * f, false);
      if (!q.alive) continue;
      const nx = dist > 1e-3 ? dx / dist : 0, nz = dist > 1e-3 ? dz / dist : 1;
      this._knockback(q, z.ownerId, nx * sp.knockback * f, sp.lift * f, nz * sp.knockback * f);
    }
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (w.hp <= 0) continue;
      const dx = w.x - z.x, dz = w.z - z.z;
      if (Math.sqrt(dx * dx + dz * dz) <= z.r + w.hw) this._damageWall(w, sp.damage, w.x, w.h * 0.5, w.z);
    }
  }

  // Beams are flagged dead (t = -1) and compacted later so removal is safe mid-iteration.
  _endBeam(b) {
    if (b.t < 0) return;
    b.t = -1;
    const owner = this.players.get(b.ownerId);
    if (owner && owner.channel) owner.channel = null;
    this._emit({ type: 'beamEnd', id: b.id });
  }

  _endAllBeams() {
    for (let i = 0; i < this.beams.length; i++) this._endBeam(this.beams[i]);
    this.beams.length = 0;
  }

  _compactBeams() {
    const bs = this.beams;
    let k = 0;
    for (let i = 0; i < bs.length; i++) if (bs[i].t >= 0) bs[k++] = bs[i];
    bs.length = k;
  }

  _endChannelOf(p) {
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      if (b.ownerId === p.id && b.t >= 0) { this._flushBeam(b, p); this._endBeam(b); }
    }
    p.channel = null;
  }

  _flushBeam(b, owner) {
    if (!(b.acc > 0)) return;
    const a = b.acc;
    b.acc = 0;
    const t = b.targetId != null ? this.players.get(b.targetId) : null;
    if (!t || !owner) return;
    const sp = SPELL_BY_ID[b.spellId];
    const dealt = this._damage(t, owner.id, b.spellId, a, 'drain');
    if (dealt > 0 && owner.alive) this._heal(owner, owner.id, b.spellId, dealt * sp.healFrac, true);
  }

  _updateBeams(h) {
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      if (b.t < 0) continue;
      const owner = this.players.get(b.ownerId);
      if (!owner || !owner.alive || !owner.channel) { this._endBeam(b); continue; }
      const sp = SPELL_BY_ID[b.spellId];
      b.t += h;
      owner.channel.t = Math.max(0, b.life - b.t);
      let t = b.targetId != null ? this.players.get(b.targetId) : null;
      if (t) {
        const dx = t.x - owner.x, dy = t.y - owner.y, dz = t.z - owner.z;
        const far = dx * dx + dy * dy + dz * dz > (sp.range * 1.2) * (sp.range * 1.2);
        if (!t.alive || far || !this._los(owner.x, owner.y + PLAYER.EYE, owner.z, t.x, t.y + PLAYER.CHEST, t.z)) {
          this._flushBeam(b, owner);
          t = null; b.targetId = null;
        }
      }
      if (!t) {
        const cp = Math.cos(owner.pitch);
        t = this._acquireDrainTarget(owner, sp, -Math.sin(owner.yaw) * cp, Math.sin(owner.pitch), -Math.cos(owner.yaw) * cp);
        b.targetId = t ? t.id : null;
      }
      owner.channel.targetId = b.targetId;
      if (t) b.acc += sp.dps * h;
      b.tickT -= h;
      if (b.tickT <= 0) { b.tickT += STATUS_TICK; this._flushBeam(b, owner); }
      if (b.t >= b.life) { this._flushBeam(b, owner); this._endBeam(b); }
    }
    this._compactBeams();
  }

  // ---- dummies --------------------------------------------------------------------------------
  _dummyThink(p, inp, h) {
    const d = p.dummy;
    d.phase += h;
    inp.moveX = 0; inp.moveZ = 0;
    const st = this.match.state;
    const active = st === 'idle' || st === 'fight';
    if (d.behavior === 'moving') {
      // strafe +-3 m around home along the home right axis
      const rx = Math.cos(d.homeYaw), rz = -Math.sin(d.homeYaw);
      const cur = (p.x - d.homeX) * rx + (p.z - d.homeZ) * rz;
      const target = 3 * Math.sin(d.phase * 0.8);
      inp.yaw = d.homeYaw;
      const want = clamp((target - cur) * 1.5, -1, 1);
      // move in the home frame regardless of current yaw
      inp.moveX = want;
    } else if (d.behavior === 'attacker' || d.behavior === 'shielding') {
      const tgt = this._dummyTarget(p);
      if (tgt) {
        inp.yaw = Math.atan2(-(tgt.x - p.x), -(tgt.z - p.z));
        const dy = tgt.y + PLAYER.CHEST - (p.y + PLAYER.EYE);
        const dh = Math.sqrt((tgt.x - p.x) ** 2 + (tgt.z - p.z) ** 2);
        inp.pitch = Math.atan2(dy, dh);
        p.yaw = inp.yaw; p.pitch = inp.pitch;
      }
      if (!active) return;
      if (d.behavior === 'attacker') {
        d.timer -= h;
        if (d.timer <= 0) {
          d.timer = d.fireInterval;
          if (tgt && this._los(p.x, p.y + PLAYER.EYE, p.z, tgt.x, tgt.y + PLAYER.CHEST, tgt.z)) {
            const o = this.staffOrigin(p, this._v2);
            let dx = tgt.x - o.x, dy = tgt.y + PLAYER.CHEST - o.y, dz = tgt.z - o.z;
            const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
            dx /= l; dy /= l; dz /= l;
            const sp = SPELL_BY_ID.fireball;
            this._emit({ type: 'cast', pid: p.id, spellId: sp.id, x: o.x, y: o.y, z: o.z, ax: tgt.x, ay: tgt.y + PLAYER.CHEST, az: tgt.z });
            this._spawnProjectile(sp, p, o.x, o.y, o.z, dx, dy, dz, d.damageScale, false);
          }
        }
      } else if (p.shield <= 0 && this._projectileIncoming(p, 9, 1.4)) {
        this.castSpell(p.id, 'shield', p.x, p.y + PLAYER.CHEST, p.z);
      }
    }
  }

  _dummyTarget(p) {
    const d = p.dummy;
    if (d.targetId != null) {
      const t = this.players.get(d.targetId);
      return t && t.alive ? t : null;
    }
    let best = null, bd = Infinity;
    for (const q of this.players.values()) {
      if (q.kind !== 'wizard' || !q.alive) continue;
      const dx = q.x - p.x, dz = q.z - p.z, dd = dx * dx + dz * dz;
      if (dd < bd) { bd = dd; best = q; }
    }
    return best;
  }

  // True when a hostile projectile will pass within `miss` metres of p within `range` metres of travel.
  _projectileIncoming(p, range, miss) {
    const cx = p.x, cy = p.y + PLAYER.CHEST, cz = p.z;
    for (let i = 0; i < this.projectiles.length; i++) {
      const pr = this.projectiles[i];
      if (pr.t < 0 || pr.ownerId === p.id) continue;
      const owner = this.players.get(pr.ownerId);
      if (owner && !this._canHurt(owner, p)) continue;
      const rx = cx - pr.x, ry = cy - pr.y, rz = cz - pr.z;
      const v2 = pr.vx * pr.vx + pr.vy * pr.vy + pr.vz * pr.vz;
      if (v2 < 1e-6) continue;
      const tc = (rx * pr.vx + ry * pr.vy + rz * pr.vz) / v2;
      if (tc < 0) continue;
      const v = Math.sqrt(v2);
      if (tc * v > range) continue;
      const mx = rx - pr.vx * tc, my = ry - pr.vy * tc, mz = rz - pr.vz * tc;
      if (mx * mx + my * my + mz * mz < miss * miss) return true;
    }
    return false;
  }

  // ---- lag compensation -----------------------------------------------------------------------
  _recordHistory() {
    for (const p of this.players.values()) {
      let hs = this._hist.get(p.id);
      if (!hs) {
        hs = { n: 0, head: 0, t: new Float64Array(HIST_LEN), x: new Float64Array(HIST_LEN), y: new Float64Array(HIST_LEN), z: new Float64Array(HIST_LEN), sx: 0, sy: 0, sz: 0, saved: false };
        this._hist.set(p.id, hs);
      }
      const i = hs.head;
      hs.t[i] = this.time; hs.x[i] = p.x; hs.y[i] = p.y; hs.z[i] = p.z;
      hs.head = (i + 1) % HIST_LEN;
      if (hs.n < HIST_LEN) hs.n++;
    }
  }

  // Temporarily move every other player to where it was at `time`. Returns true if anything moved.
  _rewind(time, exceptId) {
    let any = false;
    for (const p of this.players.values()) {
      if (p.id === exceptId) continue;
      const hs = this._hist.get(p.id);
      if (!hs || hs.n === 0) continue;
      // walk newest -> oldest to find samples bracketing `time`
      let newer = -1;
      let idx = -1;
      for (let k = 1; k <= hs.n; k++) {
        const i = (hs.head - k + HIST_LEN) % HIST_LEN;
        if (hs.t[i] <= time) { idx = i; break; }
        newer = i;
      }
      let x, y, z;
      if (idx < 0) { const i = (hs.head - hs.n + HIST_LEN) % HIST_LEN; x = hs.x[i]; y = hs.y[i]; z = hs.z[i]; }
      else if (newer < 0) { x = hs.x[idx]; y = hs.y[idx]; z = hs.z[idx]; }
      else {
        const span = hs.t[newer] - hs.t[idx];
        const f = span > 1e-9 ? (time - hs.t[idx]) / span : 0;
        x = hs.x[idx] + (hs.x[newer] - hs.x[idx]) * f;
        y = hs.y[idx] + (hs.y[newer] - hs.y[idx]) * f;
        z = hs.z[idx] + (hs.z[newer] - hs.z[idx]) * f;
      }
      hs.sx = p.x; hs.sy = p.y; hs.sz = p.z; hs.saved = true;
      p.x = x; p.y = y; p.z = z;
      any = true;
    }
    return any;
  }

  _restore() {
    for (const p of this.players.values()) {
      const hs = this._hist.get(p.id);
      if (!hs || !hs.saved) continue;
      p.x = hs.sx; p.y = hs.sy; p.z = hs.sz; hs.saved = false;
    }
  }

  // ---- serialization --------------------------------------------------------------------------
  getState() {
    const players = [];
    for (const p of this.players.values()) players.push(copyPlayer(p));
    const m = this.match;
    return {
      v: 1, time: this.time, tick: this.tick, nextId: this._nextId,
      rules: { ...this.rules },
      match: { state: m.state, round: m.round, t: m.t, wins: { ...m.wins }, winner: m.winner },
      sidesAtStart: this._sidesAtStart,
      players,
      projectiles: this.projectiles.map((o) => ({ ...o })),
      walls: this.walls.map((o) => ({ ...o })),
      zones: this.zones.map((o) => ({ ...o })),
      beams: this.beams.map((o) => ({ ...o })),
    };
  }

  setState(s) {
    if (!s) return;
    this.time = fin(s.time, this.time);
    this.tick = fin(s.tick, this.tick);
    this._nextId = Math.max(this._nextId, fin(s.nextId, 1));
    if (s.rules) Object.assign(this.rules, s.rules);
    if (s.match) {
      const m = this.match;
      m.state = s.match.state; m.round = s.match.round; m.t = s.match.t; m.winner = s.match.winner ?? null;
      m.wins = { ...(s.match.wins || {}) };
    }
    if (typeof s.sidesAtStart === 'number') this._sidesAtStart = s.sidesAtStart;
    if (Array.isArray(s.players)) {
      const seen = new Set();
      for (const ps of s.players) {
        seen.add(ps.id);
        let p = this.players.get(ps.id);
        if (!p) {
          p = makePlayer({ id: ps.id, kind: ps.kind, dummy: ps.dummy || undefined });
          this.players.set(ps.id, p);
          const inp = createInputFrame();
          inp.cast = { spellId: null, ax: 0, ay: 0, az: 0, rewind: 0 };
          inp.hasCast = false;
          this._inputs.set(ps.id, inp);
        }
        assignPlayer(p, ps);
        const inp = this._inputs.get(ps.id);
        inp.yaw = p.yaw; inp.pitch = p.pitch;
        if (p.joinIndex >= this._joinCounter) this._joinCounter = p.joinIndex + 1;
      }
      for (const id of [...this.players.keys()]) if (!seen.has(id)) this.removePlayer(id);
    }
    syncArray(this.projectiles, s.projectiles);
    syncArray(this.walls, s.walls);
    syncArray(this.zones, s.zones);
    syncArray(this.beams, s.beams);
  }
}
