// RUNE DUEL simulation. Pure JS, deterministic, no DOM / three.js / Node APIs.
// One World owns all gameplay state; the browser steps it offline and the Node server steps it authoritatively.
// See ARCHITECTURE.md §5 for the frozen interface. Coordinates: Y up, metres, yaw 0 faces -Z.
//
// Conventions beyond the contract:
//  - `world.tick` counts internal substeps (1/60 s).
//  - match.t: countdown/roundEnd = seconds remaining; fight/matchEnd = seconds elapsed.
//  - match.winner / round-event winner: team number in team mode (player.team >= 0), otherwise the winning player id.
//    `null` on a drawn round. wins is keyed the same way (String(team) or id).
//  - Heal/burn/poison tick 4x/s. Damage-over-time bypasses Shield (direct hits do not).
//  - gust.angle is the FULL cone angle in radians.

import { PLAYER, DUMMY, MATCH, NET } from './constants.js';
import { ARENA, COLLIDERS, SPAWNS, spawnOrder, TRAINING } from './arena-layout.js';
import { clamp, makeRng, dirFromYawPitch } from './math.js';
import { SPELL_ORDER, getSpell } from './spells.js';

const SUB_DT = 1 / 60;
const CAP_Y0 = 0.3;
const CAP_Y1 = 1.5;
const MAX_PITCH = 1.45;
const ARENA_LIMIT = ARENA.PLAYABLE_RADIUS - PLAYER.RADIUS;
const DOT_TICK = 0.25;
const SPAWN_SEQ = [0, 5, 2, 7, 1, 6, 3, 8, 4, 9];
const DOT_SPELL = { burn: 'fireball', poison: 'poisonnova' };
const HIST_SLOTS = 40;
const MAX_WALLS_PER_OWNER = 2;
const BLOCK_Y_TOP = 3.2; // blast / nova vertical reach above the floor

export function createInputFrame() {
  return { seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, cast: null, fizzle: false };
}

// ---------------------------------------------------------------------------------------------
// Static collision data
// ---------------------------------------------------------------------------------------------
const CB = COLLIDERS.map((c) => {
  if (c.type === 'cyl') return { x0: c.x - c.r, x1: c.x + c.r, z0: c.z - c.r, z1: c.z + c.r, cs: 1, sn: 0 };
  const rr = Math.sqrt(c.hw * c.hw + c.hd * c.hd);
  return { x0: c.x - rr, x1: c.x + rr, z0: c.z - rr, z1: c.z + rr, cs: Math.cos(c.rot), sn: Math.sin(c.rot) };
});

// ---------------------------------------------------------------------------------------------
// Ray helpers (allocation free). Directions need not be normalised; t is in units of |d|.
// ---------------------------------------------------------------------------------------------
function rayCylinder(ox, oy, oz, dx, dy, dz, tmax, cx, cz, R, ylo, yhi) {
  const ex = ox - cx, ez = oz - cz;
  const c = ex * ex + ez * ez - R * R;
  if (c <= 0 && oy >= ylo && oy <= yhi) return 0;
  let best = -1;
  const a = dx * dx + dz * dz;
  if (a > 1e-12 && c > 0) {
    const b = ex * dx + ez * dz;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t >= 0 && t <= tmax) {
        const y = oy + dy * t;
        if (y >= ylo && y <= yhi) best = t;
      }
    }
  }
  if (dy < 0 && oy > yhi) {
    const t = (yhi - oy) / dy;
    if (t >= 0 && t <= tmax && (best < 0 || t < best)) {
      const px = ex + dx * t, pz = ez + dz * t;
      if (px * px + pz * pz <= R * R) best = t;
    }
  }
  return best;
}

function rayBox(ox, oy, oz, dx, dy, dz, tmax, bx, bz, hw, hd, cs, sn, ylo, yhi) {
  const ex = ox - bx, ez = oz - bz;
  const lx = ex * cs - ez * sn, lz = ex * sn + ez * cs;
  const ldx = dx * cs - dz * sn, ldz = dx * sn + dz * cs;
  let t0 = 0, t1 = tmax;
  if (Math.abs(ldx) < 1e-9) { if (lx < -hw || lx > hw) return -1; } else {
    let ta = (-hw - lx) / ldx, tb = (hw - lx) / ldx;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return -1;
  }
  if (Math.abs(ldz) < 1e-9) { if (lz < -hd || lz > hd) return -1; } else {
    let ta = (-hd - lz) / ldz, tb = (hd - lz) / ldz;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return -1;
  }
  if (Math.abs(dy) < 1e-9) { if (oy < ylo || oy > yhi) return -1; } else {
    let ta = (ylo - oy) / dy, tb = (yhi - oy) / dy;
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return -1;
  }
  return t0;
}

// Ray vs vertical capsule (axis x=cx,z=cz, y in [y0,y1], radius R). Returns t or -1.
function rayCapsule(ox, oy, oz, dx, dy, dz, tmax, cx, y0, y1, cz, R) {
  const ex = ox - cx, ez = oz - cz;
  const R2 = R * R;
  const c = ex * ex + ez * ez - R2;
  if (c <= 0 && oy >= y0 && oy <= y1) return 0;
  let best = Infinity;
  const a = dx * dx + dz * dz;
  if (a > 1e-12 && c > 0) {
    const b = ex * dx + ez * dz;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t >= 0 && t <= tmax) {
        const y = oy + dy * t;
        if (y >= y0 && y <= y1) best = t;
      }
    }
  }
  const a2 = dx * dx + dy * dy + dz * dz;
  if (a2 > 1e-12) {
    for (let k = 0; k < 2; k++) {
      const cy = k === 0 ? y0 : y1;
      const fy = oy - cy;
      const c2 = ex * ex + fy * fy + ez * ez - R2;
      if (c2 <= 0) return 0;
      const b2 = ex * dx + fy * dy + ez * dz;
      const disc = b2 * b2 - a2 * c2;
      if (disc >= 0) {
        const t = (-b2 - Math.sqrt(disc)) / a2;
        if (t >= 0 && t <= tmax && t < best) best = t;
      }
    }
  }
  return best <= tmax ? best : -1;
}

// Earliest hit against colliders, walls and the floor. Writes res.kind ('collider'|'wall'|'floor') / res.wall.
function staticHit(ox, oy, oz, dx, dy, dz, tmax, m, floorY, walls, res) {
  let best = -1;
  res.kind = null;
  res.wall = null;
  const ex = ox + dx * tmax, ez = oz + dz * tmax;
  const bx0 = Math.min(ox, ex) - m, bx1 = Math.max(ox, ex) + m;
  const bz0 = Math.min(oz, ez) - m, bz1 = Math.max(oz, ez) + m;
  for (let i = 0; i < COLLIDERS.length; i++) {
    const b = CB[i];
    if (b.x1 < bx0 || b.x0 > bx1 || b.z1 < bz0 || b.z0 > bz1) continue;
    const c = COLLIDERS[i];
    const t = c.type === 'cyl'
      ? rayCylinder(ox, oy, oz, dx, dy, dz, tmax, c.x, c.z, c.r + m, -1, c.h + m)
      : rayBox(ox, oy, oz, dx, dy, dz, tmax, c.x, c.z, c.hw + m, c.hd + m, b.cs, b.sn, -1, c.h + m);
    if (t >= 0 && (best < 0 || t < best)) { best = t; res.kind = 'collider'; }
  }
  if (walls) {
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (w.hp <= 0) continue;
      const t = rayBox(ox, oy, oz, dx, dy, dz, tmax, w.x, w.z, w.hw + m, w.hd + m, Math.cos(w.rot), Math.sin(w.rot), -1, w.h + m);
      if (t >= 0 && (best < 0 || t < best)) { best = t; res.kind = 'wall'; res.wall = w; }
    }
  }
  if (dy < 0) {
    let tf = (floorY - oy) / dy;
    if (tf < 0) tf = 0;
    if (tf <= tmax && (best < 0 || tf < best)) { best = tf; res.kind = 'floor'; res.wall = null; }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Movement + collision (shared by sim and client prediction)
// ---------------------------------------------------------------------------------------------
let _pushNx = 0, _pushNz = 0;

function applyPush(p, nx, nz, pen) {
  p.x += nx * pen;
  p.z += nz * pen;
  let vn = p.vx * nx + p.vz * nz;
  if (vn < 0) { p.vx -= vn * nx; p.vz -= vn * nz; }
  vn = p.kx * nx + p.kz * nz;
  if (vn < 0) { p.kx -= vn * nx; p.kz -= vn * nz; }
}

function pushCyl(p, R, cx, cz, cr) {
  const dx = p.x - cx, dz = p.z - cz;
  const min = R + cr;
  const d2 = dx * dx + dz * dz;
  if (d2 >= min * min) return false;
  const d = Math.sqrt(d2);
  if (d < 1e-6) applyPush(p, 1, 0, min);
  else applyPush(p, dx / d, dz / d, min - d);
  return true;
}

function pushBox(p, R, bx, bz, hw, hd, cs, sn) {
  const ex = p.x - bx, ez = p.z - bz;
  const lx = ex * cs - ez * sn, lz = ex * sn + ez * cs;
  const px = clamp(lx, -hw, hw), pz = clamp(lz, -hd, hd);
  const fx = lx - px, fz = lz - pz;
  const d2 = fx * fx + fz * fz;
  if (d2 >= R * R) return false;
  let nlx, nlz, pen;
  if (d2 > 1e-10) {
    const d = Math.sqrt(d2);
    nlx = fx / d; nlz = fz / d; pen = R - d;
  } else {
    const penX = hw - Math.abs(lx), penZ = hd - Math.abs(lz);
    if (penX < penZ) { nlx = lx >= 0 ? 1 : -1; nlz = 0; pen = penX + R; }
    else { nlx = 0; nlz = lz >= 0 ? 1 : -1; pen = penZ + R; }
  }
  // local normal -> world (local X = (cs,0,-sn), local Z = (sn,0,cs))
  applyPush(p, nlx * cs + nlz * sn, -nlx * sn + nlz * cs, pen);
  return true;
}

function collideStatics(p, walls) {
  const R = PLAYER.RADIUS;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (let i = 0; i < COLLIDERS.length; i++) {
      const c = COLLIDERS[i];
      if (p.y >= c.h) continue;
      const b = CB[i];
      if (p.x < b.x0 - R || p.x > b.x1 + R || p.z < b.z0 - R || p.z > b.z1 + R) continue;
      if (c.type === 'cyl') { if (pushCyl(p, R, c.x, c.z, c.r)) moved = true; }
      else if (pushBox(p, R, c.x, c.z, c.hw, c.hd, b.cs, b.sn)) moved = true;
    }
    if (walls) {
      for (let i = 0; i < walls.length; i++) {
        const w = walls[i];
        if (w.hp <= 0 || p.y >= w.h) continue;
        if (pushBox(p, R, w.x, w.z, w.hw, w.hd, Math.cos(w.rot), Math.sin(w.rot))) moved = true;
      }
    }
    if (!moved) break;
  }
  const r2 = p.x * p.x + p.z * p.z;
  if (r2 > ARENA_LIMIT * ARENA_LIMIT) {
    const r = Math.sqrt(r2), nx = p.x / r, nz = p.z / r;
    p.x = nx * ARENA_LIMIT;
    p.z = nz * ARENA_LIMIT;
    let vn = p.vx * nx + p.vz * nz;
    if (vn > 0) { p.vx -= vn * nx; p.vz -= vn * nz; }
    vn = p.kx * nx + p.kz * nz;
    if (vn > 0) { p.kx -= vn * nx; p.kz -= vn * nz; }
  }
}

function moveToward(p, tx, tz, maxDelta) {
  const dx = tx - p.vx, dz = tz - p.vz;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d <= maxDelta || d < 1e-9) { p.vx = tx; p.vz = tz; } else { p.vx += (dx / d) * maxDelta; p.vz += (dz / d) * maxDelta; }
}

function moveOnce(p, input, h, walls, jump) {
  p.yaw = input.yaw;
  p.pitch = clamp(input.pitch, -MAX_PITCH, MAX_PITCH);
  const sy = Math.sin(input.yaw), cy = Math.cos(input.yaw);
  let wx = input.moveX * cy - input.moveZ * sy;
  let wz = -input.moveX * sy - input.moveZ * cy;
  const wl = Math.sqrt(wx * wx + wz * wz);
  if (wl > 1) { wx /= wl; wz /= wl; }
  const speed = PLAYER.MOVE_SPEED * (p.slowT > 0 ? p.slowFactor : 1);
  const hasWish = wl > 0.01;

  if (p.onGround) {
    if (hasWish) moveToward(p, wx * speed, wz * speed, PLAYER.ACCEL_GROUND * h);
    else {
      const sp = Math.sqrt(p.vx * p.vx + p.vz * p.vz);
      if (sp > 0) {
        const ns = Math.max(0, sp - Math.max(sp, 2) * PLAYER.FRICTION * h) / sp;
        p.vx *= ns; p.vz *= ns;
      }
    }
  } else {
    moveToward(p, hasWish ? wx * speed : p.vx, hasWish ? wz * speed : p.vz, PLAYER.ACCEL_AIR * h);
  }

  const kd = Math.exp(-(p.onGround ? 3 : 0.6) * h);
  p.kx *= kd; p.kz *= kd;
  if (p.kx * p.kx + p.kz * p.kz < 0.0025) { p.kx = 0; p.kz = 0; }

  p.x += (p.vx + p.kx) * h;
  p.z += (p.vz + p.kz) * h;

  if (jump && p.onGround) { p.vy = PLAYER.JUMP_VEL; p.onGround = false; }
  if (!p.onGround) {
    p.vy += PLAYER.GRAVITY * h;
    p.y += p.vy * h;
    if (p.y <= 0 && p.vy <= 0) { p.y = 0; p.vy = 0; p.onGround = true; }
  }
  collideStatics(p, walls);
}

// Deterministic player movement. `input`: {moveX, moveZ, yaw, pitch, jump}. `world` may be null (no ice walls).
export function stepPlayerMovement(player, input, dt, world) {
  if (!player.alive) return;
  if (player.kx === undefined) { player.kx = 0; player.kz = 0; }
  const walls = world && world.walls && world.walls.length ? world.walls : null;
  const n = Math.max(1, Math.ceil(dt * 60 - 1e-6));
  const h = dt / n;
  for (let i = 0; i < n; i++) moveOnce(player, input, h, walls, i === 0 && !!input.jump);
}

function circleBlocked(x, z, y, walls) {
  const R = PLAYER.RADIUS;
  if (x * x + z * z > ARENA_LIMIT * ARENA_LIMIT) return true;
  for (let i = 0; i < COLLIDERS.length; i++) {
    const c = COLLIDERS[i];
    if (y >= c.h) continue;
    const b = CB[i];
    if (x < b.x0 - R || x > b.x1 + R || z < b.z0 - R || z > b.z1 + R) continue;
    if (c.type === 'cyl') {
      const dx = x - c.x, dz = z - c.z, m = R + c.r;
      if (dx * dx + dz * dz < m * m) return true;
    } else if (boxDist2(x, z, c.x, c.z, c.hw, c.hd, b.cs, b.sn) < R * R) return true;
  }
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.hp <= 0 || y >= w.h) continue;
    if (boxDist2(x, z, w.x, w.z, w.hw, w.hd, Math.cos(w.rot), Math.sin(w.rot)) < R * R) return true;
  }
  return false;
}

function boxDist2(x, z, bx, bz, hw, hd, cs, sn) {
  const ex = x - bx, ez = z - bz;
  const lx = ex * cs - ez * sn, lz = ex * sn + ez * cs;
  const fx = lx - clamp(lx, -hw, hw), fz = lz - clamp(lz, -hd, hd);
  return fx * fx + fz * fz;
}

// ---------------------------------------------------------------------------------------------
// Player state factory
// ---------------------------------------------------------------------------------------------
function makePlayerState(o) {
  const cooldowns = {};
  for (let i = 0; i < SPELL_ORDER.length; i++) cooldowns[SPELL_ORDER[i]] = 0;
  return {
    id: o.id, name: o.name, team: o.team, kind: o.kind, isBot: o.isBot, colorIndex: o.colorIndex,
    x: o.spawn.x, y: 0, z: o.spawn.z, vx: 0, vy: 0, vz: 0, kx: 0, kz: 0,
    yaw: o.spawn.yaw || 0, pitch: 0, onGround: true,
    hp: o.maxHp, maxHp: o.maxHp, mana: PLAYER.MAX_MANA, maxMana: PLAYER.MAX_MANA,
    alive: true, respawnT: 0,
    cooldowns, gcd: 0,
    shield: 0, shieldT: 0, reflectT: 0,
    burnT: 0, burnDps: 0, burnAcc: 0, burnSrc: null,
    poisonT: 0, poisonDps: 0, poisonAcc: 0, poisonSrc: null,
    regenT: 0, regenHps: 0, regenAcc: 0,
    slowT: 0, slowFactor: 1,
    channel: null, lastInputSeq: 0, lastDamagedBy: null, hitCid: 0,
    stats: { casts: 0, hits: 0, damage: 0, kills: 0, deaths: 0, healing: 0 },
    spawnX: o.spawn.x, spawnZ: o.spawn.z, spawnYaw: o.spawn.yaw || 0, customSpawn: o.customSpawn,
    dummy: o.dummy,
  };
}

function cloneVal(v) {
  if (v === null || typeof v !== 'object') return v;
  const o = {};
  for (const k in v) o[k] = v[k];
  return o;
}

function clonePlain(src) {
  const o = {};
  for (const k in src) { const v = src[k]; o[k] = (v !== null && typeof v === 'object') ? cloneVal(v) : v; }
  return o;
}

const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

// ---------------------------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------------------------
export class World {
  constructor({ seed = 1, rules = {} } = {}) {
    this.seed = seed >>> 0;
    this.rules = Object.assign({
      respawn: false, rounds: false, roundsToWin: MATCH.ROUNDS_TO_WIN, teams: false, friendlyFire: false,
      infiniteMana: false, noCooldowns: false, countdown: MATCH.COUNTDOWN, keepHistory: false, timeScale: 1,
    }, rules);
    this.time = 0;
    this.tick = 0;
    this.players = new Map();
    this.projectiles = [];
    this.walls = [];
    this.zones = [];
    this.beams = [];
    this.match = { state: 'idle', round: 0, t: 0, wins: {}, winner: null, sides: 0, roundWinner: null };
    this._list = [];
    this._events = [];
    this._inputs = new Map();
    this._ids = { proj: 0, wall: 0, zone: 0, beam: 0, cast: 0, rng: 0 };
    this._hist = [];
    for (let i = 0; i < HIST_SLOTS; i++) this._hist.push({ t: 0, n: 0, ids: [], x: [], y: [], z: [] });
    this._histHead = 0;
    this._histCount = 0;
    // scratch
    this._mf = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false };
    this._o = { x: 0, y: 0, z: 0 };
    this._o2 = { x: 0, y: 0, z: 0 };
    this._d = { x: 0, y: 0, z: 0 };
    this._sh = { kind: null, wall: null };
    this._pt = { x: 0, y: 0, z: 0, dist: 0 };
    this._pos = { x: 0, y: 0, z: 0 };
    this._absorbed = 0;
    this._sides = [null, null];
  }

  // ------------------------------------------------------------------ players
  _rand() {
    this._ids.rng++;
    return makeRng((this.seed + Math.imul(this._ids.rng, 2654435761)) >>> 0)();
  }

  _emit(e) { this._events.push(e); }

  drainEvents() {
    const ev = this._events;
    this._events = [];
    return ev;
  }

  hasPlayer(id) { return this.players.has(id); }
  getPlayer(id) { return this.players.get(id) || null; }

  _rebuildList() {
    this._list.length = 0;
    for (const p of this.players.values()) this._list.push(p);
  }

  addPlayer(opts) {
    const id = String(opts.id);
    if (this.players.has(id)) this.removePlayer(id);
    const kind = opts.kind === 'dummy' ? 'dummy' : 'wizard';
    let spawn = opts.spawn;
    let custom = !!spawn;
    let dummy = null;
    let maxHp = PLAYER.MAX_HP;
    if (kind === 'dummy') {
      const d = opts.dummy || {};
      maxHp = d.maxHp || DUMMY.MAX_HP;
      dummy = {
        behavior: d.behavior || 'static', damageScale: d.damageScale === undefined ? 0.5 : d.damageScale,
        fireInterval: d.fireInterval === undefined ? 2.5 : d.fireInterval, targetId: d.targetId === undefined ? null : d.targetId,
        maxHp, t: 0, phase: 0,
      };
      if (!spawn) {
        let n = 0;
        for (let i = 0; i < this._list.length; i++) if (this._list[i].kind === 'dummy') n++;
        const slot = TRAINING.dummySlots[n % TRAINING.dummySlots.length];
        spawn = { x: slot.x, z: slot.z, yaw: Math.PI };
      }
      custom = true;
    } else if (!spawn) {
      let n = 0;
      for (let i = 0; i < this._list.length; i++) if (this._list[i].kind === 'wizard') n++;
      spawn = SPAWNS[SPAWN_SEQ[n % SPAWN_SEQ.length]];
    }
    const p = makePlayerState({
      id, name: opts.name || id, team: opts.team === undefined ? -1 : opts.team, kind, isBot: !!opts.isBot,
      colorIndex: opts.colorIndex || 0, spawn: { x: spawn.x, z: spawn.z, yaw: spawn.yaw || 0 }, customSpawn: custom, maxHp, dummy,
    });
    this.players.set(id, p);
    this._list.push(p);
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i];
      if (b.ownerId === id || b.targetId === id) this._endBeam(i);
    }
    this.players.delete(id);
    this._inputs.delete(id);
    const i = this._list.indexOf(p);
    if (i >= 0) this._list.splice(i, 1);
  }

  setInput(id, f) {
    const p = this.players.get(id);
    if (!p || !f) return;
    let s = this._inputs.get(id);
    if (!s) {
      s = { seq: 0, moveX: 0, moveZ: 0, yaw: p.yaw, pitch: p.pitch, jump: false, casts: [], fizzle: 0 };
      this._inputs.set(id, s);
    }
    s.moveX = clamp(num(f.moveX), -1, 1);
    s.moveZ = clamp(num(f.moveZ), -1, 1);
    s.yaw = num(f.yaw, s.yaw);
    s.pitch = clamp(num(f.pitch, s.pitch), -MAX_PITCH, MAX_PITCH);
    s.seq = num(f.seq, s.seq);
    p.lastInputSeq = s.seq;
    if (f.jump) s.jump = true;
    const c = f.cast;
    if (c && typeof c.spellId === 'string' && s.casts.length < 4) {
      s.casts.push({
        spellId: c.spellId, ax: num(c.ax), ay: num(c.ay), az: num(c.az),
        rewind: clamp(num(c.rewind), 0, NET.MAX_REWIND),
      });
    }
    if (f.fizzle && s.fizzle < 3) s.fizzle++;
  }

  // ------------------------------------------------------------------ helpers
  eyePos(p, out) {
    out.x = p.x; out.y = p.y + PLAYER.EYE; out.z = p.z;
    return out;
  }

  staffOrigin(p, out) {
    const sy = Math.sin(p.yaw), cy = Math.cos(p.yaw), sp = Math.sin(p.pitch), cp = Math.cos(p.pitch);
    const fx = -sy * cp, fy = sp, fz = -cy * cp;
    const ux = sy * sp, uy = cp, uz = cy * sp;
    const rx = cy, rz = -sy;
    const S = PLAYER.STAFF_OFFSET;
    out.x = p.x + rx * S.x + ux * S.y + fx * S.z;
    out.y = p.y + PLAYER.EYE + uy * S.y + fy * S.z;
    out.z = p.z + rz * S.x + uz * S.y + fz * S.z;
    return out;
  }

  isEnemy(a, b) {
    if (a === b) return false;
    if (a.kind === 'dummy') return b.kind === 'wizard';
    if (b.kind === 'dummy') return true;
    if (this.rules.teams && a.team >= 0 && a.team === b.team) return this.rules.friendlyFire;
    return true;
  }

  _castReason(p, sp) {
    if (!p.alive) return 'dead';
    if (this.match.state === 'countdown') return 'state';
    if (!this.rules.noCooldowns) {
      if (p.cooldowns[sp.id] > 0) return 'cooldown';
      if (p.gcd > 0) return 'gcd';
    }
    if (!this.rules.infiniteMana && p.mana + 1e-6 < sp.manaCost) return 'mana';
    return null;
  }

  canCast(id, spellId) {
    const p = this.players.get(id);
    const sp = getSpell(spellId);
    if (!p || !sp) return { ok: false, reason: 'unknown' };
    const reason = this._castReason(p, sp);
    return { ok: reason === null, reason };
  }

  _spawnPoint(p) {
    // respawning wizards without a fixed spawn pick the point farthest from living enemies
    if (p.kind === 'wizard' && !p.customSpawn) {
      let bestI = 0, bestD = -1;
      for (let i = 0; i < SPAWNS.length; i++) {
        let md = 1e9;
        for (let j = 0; j < this._list.length; j++) {
          const q = this._list[j];
          if (q === p || !q.alive || q.kind !== 'wizard') continue;
          const dx = q.x - SPAWNS[i].x, dz = q.z - SPAWNS[i].z;
          const d = dx * dx + dz * dz;
          if (d < md) md = d;
        }
        if (md > bestD) { bestD = md; bestI = i; }
      }
      return SPAWNS[bestI];
    }
    return { x: p.spawnX, z: p.spawnZ, yaw: p.spawnYaw };
  }

  _place(p, sp) {
    p.x = sp.x; p.z = sp.z; p.y = 0; p.vx = p.vy = p.vz = 0; p.kx = p.kz = 0;
    p.yaw = sp.yaw; p.pitch = 0; p.onGround = true;
    const inp = this._inputs.get(p.id);
    if (inp) { inp.yaw = sp.yaw; inp.pitch = 0; }
  }

  _clearTransient(p) {
    if (p.shield > 0 || p.shieldT > 0) { p.shield = 0; p.shieldT = 0; this._emit({ type: 'shieldDown', pid: p.id, broken: false }); }
    if (p.reflectT > 0) { p.reflectT = 0; this._emit({ type: 'reflectDown', pid: p.id }); }
    if (p.burnT > 0) { this._emit({ type: 'status', pid: p.id, status: 'burn', on: false }); }
    if (p.poisonT > 0) { this._emit({ type: 'status', pid: p.id, status: 'poison', on: false }); }
    if (p.regenT > 0) { this._emit({ type: 'status', pid: p.id, status: 'regen', on: false }); }
    if (p.slowT > 0) { this._emit({ type: 'status', pid: p.id, status: 'slow', on: false }); }
    p.burnT = p.burnDps = p.burnAcc = 0; p.burnSrc = null;
    p.poisonT = p.poisonDps = p.poisonAcc = 0; p.poisonSrc = null;
    p.regenT = p.regenHps = p.regenAcc = 0;
    p.slowT = 0; p.slowFactor = 1;
    p.channel = null;
    for (let i = this.beams.length - 1; i >= 0; i--) if (this.beams[i].ownerId === p.id) this._endBeam(i);
  }

  _resetAll() {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      this._emit({ type: 'projEnd', id: pr.id, spellId: pr.spellId, ownerId: pr.ownerId, x: pr.x, y: pr.y, z: pr.z, reason: 'expire', targetId: null });
    }
    this.projectiles.length = 0;
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (w.hp > 0) this._emit({ type: 'wallDown', id: w.id, broken: false });
    }
    this.walls.length = 0;
    this.zones.length = 0;
    for (let i = this.beams.length - 1; i >= 0; i--) this._endBeam(i);

    // assign wizard spawns by player count (teams occupy contiguous arcs)
    const wiz = [];
    for (let i = 0; i < this._list.length; i++) if (this._list[i].kind === 'wizard') wiz.push(this._list[i]);
    if (this.rules.teams) wiz.sort((a, b) => (a.team >= 0 ? a.team : 99) - (b.team >= 0 ? b.team : 99));
    const order = spawnOrder(wiz.length);
    for (let i = 0; i < wiz.length; i++) {
      const p = wiz[i];
      if (p.customSpawn) continue;
      const s = SPAWNS[order[i % order.length]];
      p.spawnX = s.x; p.spawnZ = s.z; p.spawnYaw = s.yaw;
    }
    for (let i = 0; i < this._list.length; i++) {
      const p = this._list[i];
      const wasDead = !p.alive;
      this._clearTransient(p);
      p.alive = true;
      p.hp = p.maxHp;
      p.mana = p.maxMana;
      p.gcd = 0;
      for (let k = 0; k < SPELL_ORDER.length; k++) p.cooldowns[SPELL_ORDER[k]] = 0;
      p.respawnT = 0;
      p.lastDamagedBy = null;
      this._place(p, { x: p.spawnX, z: p.spawnZ, yaw: p.spawnYaw });
      if (p.dummy) { p.dummy.t = 0; p.dummy.phase = 0; }
      if (wasDead) this._emit({ type: 'respawn', pid: p.id, x: p.x, y: p.y, z: p.z });
    }
  }

  resetPlayers() { this._resetAll(); }

  // ------------------------------------------------------------------ match flow
  _emitRound() {
    const m = this.match;
    const wins = {};
    for (const k in m.wins) wins[k] = m.wins[k];
    let winner = null;
    if (m.state === 'roundEnd') winner = m.roundWinner;
    else if (m.state === 'matchEnd') winner = m.winner;
    this._emit({ type: 'round', state: m.state, round: m.round, t: m.t, winner, wins });
  }

  _sideKey(p) { return this.rules.teams && p.team >= 0 ? p.team : p.id; }

  _countSides(aliveOnly) {
    let n = 0;
    const s = this._sides;
    s[0] = s[1] = null;
    for (let i = 0; i < this._list.length; i++) {
      const p = this._list[i];
      if (p.kind !== 'wizard' || (aliveOnly && !p.alive)) continue;
      const k = this._sideKey(p);
      if (n >= 1 && s[0] === k) continue;
      if (n >= 2 && s[1] === k) continue;
      if (n < 2) s[n] = k;
      n++;
      if (n >= 3) break;
    }
    return n;
  }

  startMatch() {
    const m = this.match;
    for (let i = 0; i < this._list.length; i++) {
      const st = this._list[i].stats;
      st.casts = st.hits = st.damage = st.kills = st.deaths = st.healing = 0;
    }
    this._resetAll();
    m.round = 1;
    m.wins = {};
    m.winner = null;
    m.roundWinner = null;
    m.sides = this._countSides(false);
    if (this.rules.rounds && this.rules.countdown > 0) { m.state = 'countdown'; m.t = this.rules.countdown; }
    else { m.state = 'fight'; m.t = 0; }
    this._emitRound();
  }

  _stepMatch(dt) {
    const m = this.match;
    if (m.state === 'countdown') {
      m.t -= dt;
      if (m.t <= 1e-9) { m.state = 'fight'; m.t = 0; this._emitRound(); }
    } else if (m.state === 'fight') {
      m.t += dt;
      if (this.rules.rounds && m.sides >= 2 && this._countSides(true) <= 1) {
        const alive = this._sides[0];
        const n = this._countSides(true);
        m.roundWinner = n === 1 ? alive : null;
        if (n === 1) {
          const key = String(alive);
          m.wins[key] = (m.wins[key] || 0) + 1;
          if (m.wins[key] >= this.rules.roundsToWin) {
            m.state = 'matchEnd'; m.winner = alive; m.t = 0;
            this._emitRound();
            return;
          }
        }
        m.state = 'roundEnd';
        m.t = MATCH.ROUND_END_DELAY;
        this._emitRound();
      }
    } else if (m.state === 'roundEnd') {
      m.t -= dt;
      if (m.t <= 1e-9) {
        m.round++;
        this._resetAll();
        m.sides = this._countSides(false);
        m.roundWinner = null;
        if (this.rules.countdown > 0) { m.state = 'countdown'; m.t = this.rules.countdown; }
        else { m.state = 'fight'; m.t = 0; }
        this._emitRound();
      }
    } else if (m.state === 'matchEnd') {
      m.t += dt;
    }
  }

  // ------------------------------------------------------------------ stepping
  step(dt) {
    dt *= this.rules.timeScale;
    if (!(dt > 0)) return;
    const n = Math.max(1, Math.ceil(dt / SUB_DT - 1e-6));
    const h = dt / n;
    for (let i = 0; i < n; i++) this._sub(h);
  }

  _sub(dt) {
    const frozen = this.match.state === 'countdown';
    const list = this._list;
    const mf = this._mf;

    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.kind === 'dummy') continue;
      const inp = this._inputs.get(p.id);
      if (!p.alive) {
        if (inp) { inp.jump = false; inp.casts.length = 0; inp.fizzle = 0; }
        continue;
      }
      if (inp) {
        mf.moveX = frozen ? 0 : inp.moveX; mf.moveZ = frozen ? 0 : inp.moveZ;
        mf.yaw = inp.yaw; mf.pitch = inp.pitch;
        mf.jump = !frozen && inp.jump;
        p.yaw = mf.yaw;
        p.pitch = clamp(mf.pitch, -MAX_PITCH, MAX_PITCH);
        inp.jump = false;
        if (inp.casts.length) {
          for (let k = 0; k < inp.casts.length; k++) this._tryCast(p, inp.casts[k]);
          inp.casts.length = 0;
        }
        if (inp.fizzle) {
          if (!frozen) this._fizzle(p);
          inp.fizzle = 0;
        }
      } else {
        mf.moveX = mf.moveZ = 0; mf.yaw = p.yaw; mf.pitch = p.pitch; mf.jump = false;
      }
      if (p.alive) stepPlayerMovement(p, mf, dt, this);
    }

    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.alive) this._stepStatus(p, dt);
    }
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.kind === 'dummy' && p.alive) this._stepDummy(p, dt, frozen);
    }

    this._stepProjectiles(dt);
    this._stepWalls(dt);
    this._stepZones(dt);
    this._stepBeams(dt);
    this._stepRespawns(dt);

    this.time += dt;
    this.tick++;
    if (this.rules.keepHistory) this._recordHistory();
    this._stepMatch(dt);
  }

  _fizzle(p) {
    if (!this.rules.infiniteMana) p.mana = Math.max(0, p.mana - PLAYER.FIZZLE_MANA);
    const o = this.staffOrigin(p, this._o);
    this._emit({ type: 'fizzle', pid: p.id, x: o.x, y: o.y, z: o.z });
  }

  _stepStatus(p, dt) {
    const rules = this.rules;
    for (let i = 0; i < SPELL_ORDER.length; i++) {
      const k = SPELL_ORDER[i];
      const v = p.cooldowns[k];
      p.cooldowns[k] = rules.noCooldowns || v <= dt ? 0 : v - dt;
    }
    p.gcd = rules.noCooldowns || p.gcd <= dt ? 0 : p.gcd - dt;
    p.mana = rules.infiniteMana ? p.maxMana : Math.min(p.maxMana, p.mana + PLAYER.MANA_REGEN * dt);

    if (p.shieldT > 0) {
      p.shieldT -= dt;
      if (p.shieldT <= 1e-9) {
        p.shieldT = 0;
        if (p.shield > 0) { p.shield = 0; this._emit({ type: 'shieldDown', pid: p.id, broken: false }); }
      }
    }
    if (p.reflectT > 0) {
      p.reflectT -= dt;
      if (p.reflectT <= 1e-9) { p.reflectT = 0; this._emit({ type: 'reflectDown', pid: p.id }); }
    }
    if (p.slowT > 0) {
      p.slowT -= dt;
      if (p.slowT <= 1e-9) { p.slowT = 0; p.slowFactor = 1; this._emit({ type: 'status', pid: p.id, status: 'slow', on: false }); }
    }
    if (p.burnT > 0) this._tickDot(p, 'burn', dt);
    if (p.alive && p.poisonT > 0) this._tickDot(p, 'poison', dt);
    if (p.alive && p.regenT > 0) {
      const use = Math.min(dt, p.regenT);
      p.regenAcc += p.regenHps * use;
      p.regenT -= use;
      const end = p.regenT <= 1e-7;
      if (p.regenAcc >= p.regenHps * DOT_TICK - 1e-6 || end) {
        if (p.regenAcc > 1e-4) this._heal(p, p.regenAcc, p.id, 'heal', true);
        p.regenAcc = 0;
      }
      if (end) { p.regenT = 0; p.regenHps = 0; this._emit({ type: 'status', pid: p.id, status: 'regen', on: false }); }
    }
  }

  _tickDot(p, type, dt) {
    const burn = type === 'burn';
    const dps = burn ? p.burnDps : p.poisonDps;
    const T = burn ? p.burnT : p.poisonT;
    const src = burn ? p.burnSrc : p.poisonSrc;
    const use = Math.min(dt, T);
    let acc = (burn ? p.burnAcc : p.poisonAcc) + dps * use;
    let rem = T - use;
    const end = rem <= 1e-7;
    if (end) rem = 0;
    let flush = 0;
    if (acc >= dps * DOT_TICK - 1e-6 || end) {
      if (acc > 1e-4) flush = acc;
      acc = 0;
    }
    if (burn) { p.burnT = rem; p.burnAcc = acc; if (end) { p.burnDps = 0; p.burnSrc = null; } }
    else { p.poisonT = rem; p.poisonAcc = acc; if (end) { p.poisonDps = 0; p.poisonSrc = null; } }
    if (end) this._emit({ type: 'status', pid: p.id, status: type, on: false });
    if (flush > 0) this._damage(p, flush, src, DOT_SPELL[type], p.x, p.y + PLAYER.CHEST, p.z, true, 0, false);
  }

  // ------------------------------------------------------------------ damage pipeline
  _heal(t, amount, srcId, spellId, hot) {
    if (!t.alive) return 0;
    const applied = Math.min(amount, t.maxHp - t.hp);
    if (applied <= 1e-6) return 0;
    t.hp = t.hp + applied > t.maxHp - 1e-6 ? t.maxHp : t.hp + applied;
    this._emit({ type: 'heal', targetId: t.id, sourceId: srcId, spellId, amount: applied, hp: t.hp, hot });
    const src = this.players.get(srcId);
    if (src) src.stats.healing += applied;
    return applied;
  }

  // Returns HP actually removed; this._absorbed holds what the shield soaked.
  _damage(t, amount, srcId, spellId, x, y, z, dot, cid, countHit) {
    this._absorbed = 0;
    if (!t.alive || !(amount > 0)) return 0;
    let absorbed = 0;
    if (!dot && t.shield > 0) {
      absorbed = Math.min(t.shield, amount);
      t.shield -= absorbed;
      amount -= absorbed;
      this._emit({ type: 'shieldHit', pid: t.id, amount: absorbed, x, y, z });
      if (t.shield <= 1e-6) {
        t.shield = 0; t.shieldT = 0;
        this._emit({ type: 'shieldDown', pid: t.id, broken: true });
      }
    }
    const dealt = Math.min(amount, t.hp);
    t.hp -= dealt;
    if (srcId != null && srcId !== t.id) t.lastDamagedBy = srcId;
    this._emit({ type: 'damage', targetId: t.id, sourceId: srcId, spellId, amount: dealt, absorbed, hp: t.hp, x, y, z, dot: !!dot });
    const src = srcId != null && srcId !== t.id ? this.players.get(srcId) : null;
    if (src && (dealt > 0 || absorbed > 0)) {
      src.stats.damage += dealt;
      if (countHit && !dot && cid && src.hitCid !== cid) { src.hitCid = cid; src.stats.hits++; }
    }
    if (t.hp <= 1e-9) this._kill(t, srcId, spellId);
    this._absorbed = absorbed;
    return dealt;
  }

  _kill(t, srcId, spellId) {
    t.alive = false;
    t.hp = 0;
    this._clearTransient(t);
    t.vx = t.vz = t.kx = t.kz = 0;
    let killerId = srcId != null && srcId !== t.id ? srcId : t.lastDamagedBy;
    if (killerId === t.id) killerId = null;
    t.stats.deaths++;
    const killer = killerId != null ? this.players.get(killerId) : null;
    if (killer) killer.stats.kills++;
    else killerId = null;
    t.respawnT = t.kind === 'dummy' ? DUMMY.RESPAWN_TIME : (this.rules.respawn ? PLAYER.RESPAWN_TIME : 0);
    this._emit({ type: 'death', pid: t.id, killerId, spellId });
  }

  _applyDot(t, type, dps, dur, srcId) {
    if (!t.alive) return;
    if (type === 'burn') {
      const was = t.burnT > 0;
      t.burnT = Math.max(t.burnT, dur);
      t.burnDps = was ? Math.max(t.burnDps, dps) : dps;
      t.burnSrc = srcId;
      if (!was) { t.burnAcc = 0; this._emit({ type: 'status', pid: t.id, status: 'burn', on: true }); }
    } else {
      const was = t.poisonT > 0;
      t.poisonT = Math.max(t.poisonT, dur);
      t.poisonDps = was ? Math.max(t.poisonDps, dps) : dps;
      t.poisonSrc = srcId;
      if (!was) { t.poisonAcc = 0; this._emit({ type: 'status', pid: t.id, status: 'poison', on: true }); }
    }
  }

  _applySlow(t, factor, dur) {
    if (!t.alive) return;
    const was = t.slowT > 0;
    t.slowFactor = was ? Math.min(t.slowFactor, factor) : factor;
    t.slowT = Math.max(t.slowT, dur);
    if (!was) this._emit({ type: 'status', pid: t.id, status: 'slow', on: true });
  }

  _knock(t, srcId, kx, kz, vy) {
    t.kx += kx; t.kz += kz;
    if (vy > t.vy) { t.vy = vy; t.onGround = false; }
    this._emit({ type: 'knockback', pid: t.id, sourceId: srcId, vx: kx, vy, vz: kz });
  }

  // ------------------------------------------------------------------ lag compensation
  _recordHistory() {
    const s = this._hist[this._histHead];
    s.t = this.time;
    const list = this._list;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      s.ids[i] = p.id; s.x[i] = p.x; s.y[i] = p.y; s.z[i] = p.z;
    }
    s.n = list.length;
    this._histHead = (this._histHead + 1) % HIST_SLOTS;
    if (this._histCount < HIST_SLOTS) this._histCount++;
  }

  _posAt(q, rewind, out) {
    out.x = q.x; out.y = q.y; out.z = q.z;
    if (!this.rules.keepHistory || !(rewind > 0) || this._histCount === 0) return out;
    const tt = this.time - Math.min(rewind, NET.MAX_REWIND);
    let a = null, b = null;
    for (let k = 0; k < this._histCount; k++) {
      const slot = this._hist[(this._histHead - 1 - k + HIST_SLOTS) % HIST_SLOTS];
      if (slot.t <= tt) { a = slot; break; }
      b = slot;
    }
    let f = 0;
    if (!a) { a = b; b = null; } else if (b) f = (tt - a.t) / Math.max(1e-6, b.t - a.t);
    else f = (tt - a.t) / Math.max(1e-6, this.time - a.t);
    let ia = -1;
    for (let i = 0; i < a.n; i++) if (a.ids[i] === q.id) { ia = i; break; }
    if (ia < 0) return out;
    let bx = q.x, by = q.y, bz = q.z;
    if (b) {
      let ib = -1;
      for (let i = 0; i < b.n; i++) if (b.ids[i] === q.id) { ib = i; break; }
      if (ib >= 0) { bx = b.x[ib]; by = b.y[ib]; bz = b.z[ib]; } else f = 0;
    }
    f = clamp(f, 0, 1);
    out.x = a.x[ia] + (bx - a.x[ia]) * f;
    out.y = a.y[ia] + (by - a.y[ia]) * f;
    out.z = a.z[ia] + (bz - a.z[ia]) * f;
    return out;
  }

  _los(ox, oy, oz, tx, ty, tz) {
    const dx = tx - ox, dy = ty - oy, dz = tz - oz;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (dist < 1e-4) return true;
    const t = staticHit(ox, oy, oz, dx / dist, dy / dist, dz / dist, dist, 0, 0, this.walls, this._sh);
    return !(t >= 0 && t < dist - 0.25);
  }

  // Enemy under the aim cone with line of sight. Writes the (possibly rewound) chest point into out.
  _findTarget(p, o, d, range, cone, rewind, nearest, out) {
    let best = null, bestScore = Infinity;
    const pos = this._pos;
    const tanC = Math.tan(cone);
    const list = this._list;
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      if (q === p || !q.alive || !this.isEnemy(p, q)) continue;
      this._posAt(q, rewind, pos);
      const cx = pos.x, cy = pos.y + PLAYER.CHEST, cz = pos.z;
      const vx = cx - o.x, vy = cy - o.y, vz = cz - o.z;
      const t = vx * d.x + vy * d.y + vz * d.z;
      if (t <= 0 || t > range + 0.5) continue;
      const dist2 = vx * vx + vy * vy + vz * vz;
      const perp2 = Math.max(0, dist2 - t * t);
      const allow = 0.55 + t * tanC;
      if (perp2 > allow * allow) continue;
      if (!this._los(o.x, o.y, o.z, cx, cy, cz)) continue;
      const score = nearest ? t : Math.sqrt(perp2) / t;
      if (score < bestScore) {
        bestScore = score; best = q;
        out.x = cx; out.y = cy; out.z = cz; out.dist = Math.sqrt(dist2);
      }
    }
    return best;
  }

  // ------------------------------------------------------------------ casting
  _tryCast(p, c) {
    const sp = getSpell(c.spellId);
    if (!sp) { this._emit({ type: 'castFail', pid: p.id, spellId: c.spellId, reason: 'unknown' }); return false; }
    const reason = this._castReason(p, sp);
    if (reason) { this._emit({ type: 'castFail', pid: p.id, spellId: sp.id, reason }); return false; }

    const o = this.staffOrigin(p, this._o);
    const d = this._d;
    const dx = c.ax - o.x, dy = c.ay - o.y, dz = c.az - o.z;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 1.5) dirFromYawPitch(p.yaw, p.pitch, d);
    else { d.x = dx / len; d.y = dy / len; d.z = dz / len; }

    let target = null;
    if (sp.kind === 'beam') {
      target = this._findTarget(p, o, d, sp.range, sp.aimAssist, c.rewind, false, this._pt);
      if (!target) { this._emit({ type: 'castFail', pid: p.id, spellId: sp.id, reason: 'target' }); return false; }
    }

    if (!this.rules.infiniteMana) p.mana = Math.max(0, p.mana - sp.manaCost);
    if (!this.rules.noCooldowns) { p.cooldowns[sp.id] = sp.cooldown; p.gcd = PLAYER.GLOBAL_COOLDOWN; }
    p.stats.casts++;
    const cid = ++this._ids.cast;
    this._emit({ type: 'cast', pid: p.id, spellId: sp.id, x: o.x, y: o.y, z: o.z, ax: c.ax, ay: c.ay, az: c.az });

    switch (sp.kind) {
      case 'projectile': this._spawnProjectile(sp, p, o, d, 1, 1, cid); break;
      case 'self': {
        const was = p.regenT > 0;
        p.regenT = sp.duration;
        p.regenHps = sp.heal / sp.duration;
        if (!was) { p.regenAcc = 0; this._emit({ type: 'status', pid: p.id, status: 'regen', on: true }); }
        break;
      }
      case 'shield': this._raiseShield(p, sp); break;
      case 'reflect':
        p.reflectT = sp.duration;
        this._emit({ type: 'reflectUp', pid: p.id, duration: sp.duration });
        break;
      case 'wall': this._castWall(p, sp, c); break;
      case 'hitscan': this._castHitscan(p, sp, o, d, c, cid); break;
      case 'blink': this._castBlink(p, sp, c); break;
      case 'targetAoe': this._castMeteor(p, sp, c, cid); break;
      case 'beam': this._castBeam(p, sp, target, cid); break;
      case 'nova': this._castNova(p, sp, cid); break;
      case 'cone': this._castCone(p, sp, o, c, cid); break;
      default: break;
    }
    return true;
  }

  _raiseShield(p, sp) {
    p.shield = sp.absorb;
    p.shieldT = sp.duration;
    this._emit({ type: 'shieldUp', pid: p.id, absorb: sp.absorb, duration: sp.duration });
  }

  _spawnProjectile(sp, owner, o, d, dmgScale, dotScale, cid) {
    const life = Math.min(sp.lifetime, sp.range / sp.speed);
    const pr = {
      id: ++this._ids.proj, spellId: sp.id, ownerId: owner.id, team: owner.team,
      x: o.x, y: o.y, z: o.z, vx: d.x * sp.speed, vy: d.y * sp.speed, vz: d.z * sp.speed,
      r: sp.radius, t: 0, life, reflected: false, dmg: sp.damage * dmgScale, ds: dotScale, cid, fromId: null,
    };
    this.projectiles.push(pr);
    this._emit({ type: 'proj', id: pr.id, spellId: pr.spellId, ownerId: pr.ownerId, x: pr.x, y: pr.y, z: pr.z, vx: pr.vx, vy: pr.vy, vz: pr.vz, reflected: false, r: pr.r });
    return pr;
  }

  // Ends `pr` and returns a new projectile owned by `newOwner` (not yet inserted into the world).
  _redirect(pr, newOwner, reason, aimAtOwner, x, y, z) {
    this._emit({ type: 'projEnd', id: pr.id, spellId: pr.spellId, ownerId: pr.ownerId, x, y, z, reason, targetId: newOwner.id });
    const speed = Math.sqrt(pr.vx * pr.vx + pr.vy * pr.vy + pr.vz * pr.vz);
    let dx = -pr.vx, dy = -pr.vy, dz = -pr.vz;
    const orig = aimAtOwner ? this.players.get(pr.ownerId) : null;
    if (orig && orig.alive) { dx = orig.x - x; dy = orig.y + PLAYER.CHEST - y; dz = orig.z - z; }
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const np = {
      id: ++this._ids.proj, spellId: pr.spellId, ownerId: newOwner.id, team: newOwner.team,
      x, y, z, vx: (dx / l) * speed, vy: (dy / l) * speed, vz: (dz / l) * speed,
      r: pr.r, t: 0, life: pr.life, reflected: true, dmg: pr.dmg, ds: pr.ds, cid: pr.cid, fromId: pr.fromId === null ? pr.ownerId : pr.fromId,
    };
    this._emit({ type: 'proj', id: np.id, spellId: np.spellId, ownerId: np.ownerId, x, y, z, vx: np.vx, vy: np.vy, vz: np.vz, reflected: true, r: np.r });
    return np;
  }

  _castWall(p, sp, c) {
    let hx = c.ax - p.x, hz = c.az - p.z;
    const hl = Math.sqrt(hx * hx + hz * hz);
    if (hl < 0.05) { hx = -Math.sin(p.yaw); hz = -Math.cos(p.yaw); } else { hx /= hl; hz /= hl; }
    const dist = hl < 0.05 ? sp.range : clamp(hl, 2.5, sp.range);
    let x = p.x + hx * dist, z = p.z + hz * dist;
    const lim = ARENA.PLAYABLE_RADIUS - 1;
    const r = Math.sqrt(x * x + z * z);
    if (r > lim) { x = (x / r) * lim; z = (z / r) * lim; }
    let mine = 0, oldest = -1;
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (w.ownerId === p.id && w.hp > 0) { mine++; if (oldest < 0) oldest = i; }
    }
    if (mine >= MAX_WALLS_PER_OWNER && oldest >= 0) {
      this._emit({ type: 'wallDown', id: this.walls[oldest].id, broken: false });
      this.walls.splice(oldest, 1);
    }
    const w = {
      id: ++this._ids.wall, ownerId: p.id, x, z, rot: Math.atan2(-hx, -hz),
      hw: sp.wallHalfWidth, hd: sp.wallHalfDepth, h: sp.wallHeight, hp: sp.hp, t: 0, life: sp.duration,
    };
    this.walls.push(w);
    this._emit({ type: 'wallUp', id: w.id, ownerId: w.ownerId, x: w.x, z: w.z, rot: w.rot, hw: w.hw, hd: w.hd, h: w.h, life: w.life });
  }

  _hitWall(w, amount, x, y, z) {
    if (w.hp <= 0) return;
    w.hp -= amount;
    this._emit({ type: 'wallHit', id: w.id, x, y, z, amount });
    if (w.hp <= 0) {
      w.hp = 0;
      this._emit({ type: 'wallDown', id: w.id, broken: true });
    }
  }

  _castHitscan(p, sp, o, d, c, cid) {
    const pt = this._pt;
    const tgt = this._findTarget(p, o, d, sp.range, sp.aimAssist, c.rewind, true, pt);
    let tx, ty, tz;
    if (tgt) { tx = pt.x; ty = pt.y; tz = pt.z; }
    else {
      const t = staticHit(o.x, o.y, o.z, d.x, d.y, d.z, sp.range, 0, 0, this.walls, this._sh);
      const L = t >= 0 ? t : sp.range;
      tx = o.x + d.x * L; ty = o.y + d.y * L; tz = o.z + d.z * L;
      if (t >= 0 && this._sh.kind === 'wall') this._hitWall(this._sh.wall, sp.damage, tx, ty, tz);
    }
    this._emit({ type: 'lightning', pid: p.id, targetId: tgt ? tgt.id : null, x: o.x, y: o.y, z: o.z, tx, ty, tz });
    if (!tgt) return;

    if (tgt.reflectT > 0) {
      this._emit({ type: 'reflect', pid: tgt.id, projId: 0, spellId: sp.id, x: tx, y: ty, z: tz });
      const cx = p.x, cy = p.y + PLAYER.CHEST, cz = p.z;
      this._emit({ type: 'lightning', pid: tgt.id, targetId: p.id, x: tx, y: ty, z: tz, tx: cx, ty: cy, tz: cz, reflected: true });
      this._damage(p, sp.damage, tgt.id, sp.id, cx, cy, cz, false, cid, false);
      if (sp.slow) this._applySlow(p, sp.slow.factor, sp.slow.duration);
      return;
    }
    this._damage(tgt, sp.damage, p.id, sp.id, tx, ty, tz, false, cid, true);
    if (sp.slow && tgt.alive) this._applySlow(tgt, sp.slow.factor, sp.slow.duration);
    if (sp.chain) {
      let best = null, bd = sp.chain.range * sp.chain.range;
      const list = this._list;
      for (let i = 0; i < list.length; i++) {
        const q = list[i];
        if (q === tgt || q === p || !q.alive || !this.isEnemy(p, q)) continue;
        const dx = q.x - tgt.x, dy = q.y - tgt.y, dz = q.z - tgt.z;
        const dd = dx * dx + dy * dy + dz * dz;
        if (dd < bd && this._los(tx, ty, tz, q.x, q.y + PLAYER.CHEST, q.z)) { bd = dd; best = q; }
      }
      if (best) {
        const cx = best.x, cy = best.y + PLAYER.CHEST, cz = best.z;
        this._emit({ type: 'lightning', pid: p.id, targetId: best.id, x: tx, y: ty, z: tz, tx: cx, ty: cy, tz: cz, chain: true });
        this._damage(best, sp.chain.damage, p.id, sp.id, cx, cy, cz, false, cid, true);
        if (sp.slow && best.alive) this._applySlow(best, sp.slow.factor, sp.slow.duration);
      }
    }
  }

  _castBlink(p, sp, c) {
    let hx = c.ax - p.x, hz = c.az - p.z;
    const hl = Math.sqrt(hx * hx + hz * hz);
    if (hl < 0.3) { hx = -Math.sin(p.yaw); hz = -Math.cos(p.yaw); } else { hx /= hl; hz /= hl; }
    const fx = p.x, fy = p.y, fz = p.z;
    let last = 0;
    for (let dd = 0.25; dd <= sp.range + 1e-6; dd += 0.25) {
      if (circleBlocked(fx + hx * dd, fz + hz * dd, p.y, this.walls)) break;
      last = dd;
    }
    p.x = fx + hx * last; p.z = fz + hz * last;
    p.vx = 0; p.vz = 0; p.kx = 0; p.kz = 0;
    this._emit({ type: 'blink', pid: p.id, fx, fy: fy + 0.9, fz, tx: p.x, ty: p.y + 0.9, tz: p.z });
  }

  _castMeteor(p, sp, c, cid) {
    const ex = p.x, ey = p.y + PLAYER.EYE, ez = p.z;
    const adx = c.ax - ex, ady = c.ay - ey, adz = c.az - ez;
    let gx, gz;
    if (ady < -1e-3) { const t = -ey / ady; gx = ex + adx * t; gz = ez + adz * t; }
    else {
      const hl = Math.sqrt(adx * adx + adz * adz);
      if (hl < 1e-3) { gx = ex - Math.sin(p.yaw) * sp.range; gz = ez - Math.cos(p.yaw) * sp.range; }
      else { gx = ex + (adx / hl) * sp.range; gz = ez + (adz / hl) * sp.range; }
    }
    const dx = gx - p.x, dz = gz - p.z;
    const dl = Math.sqrt(dx * dx + dz * dz);
    if (dl > sp.range) { gx = p.x + (dx / dl) * sp.range; gz = p.z + (dz / dl) * sp.range; }
    const gr = Math.sqrt(gx * gx + gz * gz);
    if (gr > ARENA.PLAYABLE_RADIUS) { gx = (gx / gr) * ARENA.PLAYABLE_RADIUS; gz = (gz / gr) * ARENA.PLAYABLE_RADIUS; }
    const z = { id: ++this._ids.zone, kind: 'meteor', ownerId: p.id, x: gx, z: gz, r: sp.aoeRadius, t: 0, delay: sp.delay, life: sp.delay + 0.25, spellId: sp.id, cid, done: false };
    this.zones.push(z);
    this._emit({ type: 'meteorWarn', id: z.id, ownerId: p.id, x: gx, z: gz, r: z.r, delay: z.delay });
  }

  _castBeam(p, sp, target, cid) {
    const b = { id: ++this._ids.beam, spellId: sp.id, ownerId: p.id, targetId: target.id, t: 0, life: sp.duration, acc: 0, cid };
    this.beams.push(b);
    p.channel = { spellId: sp.id, targetId: target.id, t: 0 };
    this._emit({ type: 'beamStart', id: b.id, pid: p.id, targetId: target.id, spellId: sp.id });
  }

  _endBeam(i) {
    const b = this.beams[i];
    const owner = this.players.get(b.ownerId);
    if (owner) owner.channel = null;
    this.beams.splice(i, 1);
    this._emit({ type: 'beamEnd', id: b.id });
  }

  _castNova(p, sp, cid) {
    this._emit({ type: 'nova', pid: p.id, spellId: sp.id, x: p.x, y: p.y + 1, z: p.z, r: sp.aoeRadius });
    const list = this._list;
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      if (q === p || !q.alive || !this.isEnemy(p, q)) continue;
      const dx = q.x - p.x, dz = q.z - p.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist - PLAYER.RADIUS > sp.aoeRadius || Math.abs(q.y - p.y) > BLOCK_Y_TOP) continue;
      const dealt = this._damage(q, sp.damage, p.id, sp.id, q.x, q.y + PLAYER.CHEST, q.z, false, cid, true);
      if (dealt > 0 && q.alive && sp.dot) this._applyDot(q, sp.dot.type, sp.dot.dps, sp.dot.duration, p.id);
    }
  }

  _castCone(p, sp, o, c, cid) {
    let hx = c.ax - p.x, hz = c.az - p.z;
    const hl = Math.sqrt(hx * hx + hz * hz);
    if (hl < 0.05) { hx = -Math.sin(p.yaw); hz = -Math.cos(p.yaw); } else { hx /= hl; hz /= hl; }
    const cosH = Math.cos(sp.angle / 2);
    this._emit({ type: 'gust', pid: p.id, x: o.x, y: o.y, z: o.z, dx: hx, dz: hz, range: sp.range, angle: sp.angle });
    const list = this._list;
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      if (q === p || !q.alive || !this.isEnemy(p, q)) continue;
      const vx = q.x - p.x, vz = q.z - p.z;
      const dist = Math.sqrt(vx * vx + vz * vz);
      if (dist - PLAYER.RADIUS > sp.range || Math.abs(q.y - p.y) > BLOCK_Y_TOP) continue;
      const nx = dist > 0.01 ? vx / dist : hx, nz = dist > 0.01 ? vz / dist : hz;
      if (dist > PLAYER.RADIUS + 0.4 && nx * hx + nz * hz < cosH) continue;
      const fall = 1 - 0.4 * clamp(dist / sp.range, 0, 1);
      this._damage(q, sp.damage, p.id, sp.id, q.x, q.y + PLAYER.CHEST, q.z, false, cid, true);
      if (q.alive) this._knock(q, p.id, nx * sp.knockback * fall, nz * sp.knockback * fall, 4.5);
    }
    const ey = p.y + PLAYER.EYE;
    for (let i = 0; i < this.projectiles.length; i++) {
      const pr = this.projectiles[i];
      if (pr.ownerId === p.id) continue;
      const owner = this.players.get(pr.ownerId);
      if (owner && !this.isEnemy(p, owner)) continue;
      const vx = pr.x - p.x, vz = pr.z - p.z;
      const dist = Math.sqrt(vx * vx + vz * vz);
      if (dist > sp.range || Math.abs(pr.y - ey) > 3) continue;
      if (dist > 0.5 && (vx * hx + vz * hz) / dist < cosH) continue;
      this.projectiles[i] = this._redirect(pr, p, 'deflect', false, pr.x, pr.y, pr.z);
    }
  }

  // ------------------------------------------------------------------ projectiles
  _stepProjectiles(dt) {
    const arr = this.projectiles;
    const n0 = arr.length;
    let w = 0;
    for (let i = 0; i < n0; i++) {
      const pr = arr[i];
      if (this._updateProjectile(pr, dt)) arr[w++] = pr;
    }
    for (let j = n0; j < arr.length; j++) arr[w++] = arr[j];
    arr.length = w;
  }

  _projEnd(pr, x, y, z, reason, targetId) {
    this._emit({ type: 'projEnd', id: pr.id, spellId: pr.spellId, ownerId: pr.ownerId, x, y, z, reason, targetId });
  }

  _updateProjectile(pr, dt) {
    const sp = getSpell(pr.spellId);
    let step = dt;
    let expire = false;
    if (pr.t + dt >= pr.life) { step = Math.max(0, pr.life - pr.t); expire = true; }
    const mx = pr.vx * step, my = pr.vy * step, mz = pr.vz * step;
    if (step > 0) {
      let bestT = 2, hitP = null;
      const owner = this.players.get(pr.ownerId);
      const list = this._list;
      const R = PLAYER.RADIUS + pr.r;
      for (let i = 0; i < list.length; i++) {
        const q = list[i];
        if (!q.alive || q.id === pr.ownerId) continue;
        if (owner && !this.isEnemy(owner, q)) continue;
        const t = rayCapsule(pr.x, pr.y, pr.z, mx, my, mz, 1, q.x, q.y + CAP_Y0, q.y + CAP_Y1, q.z, R);
        if (t >= 0 && t < bestT) { bestT = t; hitP = q; }
      }
      const st = staticHit(pr.x, pr.y, pr.z, mx, my, mz, 1, pr.r * 0.5, pr.r * 0.6, this.walls, this._sh);
      const staticFirst = st >= 0 && st <= bestT;
      if (staticFirst || hitP) {
        const t = staticFirst ? st : bestT;
        const hx = pr.x + mx * t, hy = pr.y + my * t, hz = pr.z + mz * t;
        if (staticFirst) {
          const kind = this._sh.kind;
          if (kind === 'wall') this._hitWall(this._sh.wall, pr.dmg, hx, hy, hz);
          if (sp && sp.explodeRadius > 0) this._emit({ type: 'explode', spellId: pr.spellId, ownerId: pr.ownerId, x: hx, y: hy, z: hz, r: sp.explodeRadius });
          this._projEnd(pr, hx, hy, hz, kind, null);
        } else {
          this._projHitPlayer(pr, sp, hitP, hx, hy, hz);
        }
        return false;
      }
      pr.x += mx; pr.y += my; pr.z += mz;
      pr.t += step;
      if (pr.y > ARENA.CEILING_Y) { this._projEnd(pr, pr.x, pr.y, pr.z, 'expire', null); return false; }
    }
    if (expire) { this._projEnd(pr, pr.x, pr.y, pr.z, 'expire', null); return false; }
    return true;
  }

  _projHitPlayer(pr, sp, q, hx, hy, hz) {
    if (q.reflectT > 0) {
      this._emit({ type: 'reflect', pid: q.id, projId: pr.id, spellId: pr.spellId, x: hx, y: hy, z: hz });
      this.projectiles.push(this._redirect(pr, q, 'reflect', true, hx, hy, hz));
      return;
    }
    const dealt = this._damage(q, pr.dmg, pr.ownerId, pr.spellId, hx, hy, hz, false, pr.cid, !pr.reflected);
    const absorbed = this._absorbed;
    if (sp) {
      if (dealt > 0 && q.alive) {
        if (sp.dot) this._applyDot(q, sp.dot.type, sp.dot.dps * pr.ds, sp.dot.duration, pr.ownerId);
        if (sp.slow) this._applySlow(q, sp.slow.factor, sp.slow.duration);
      }
      if (sp.explodeRadius > 0) this._emit({ type: 'explode', spellId: pr.spellId, ownerId: pr.ownerId, x: hx, y: hy, z: hz, r: sp.explodeRadius });
    }
    this._projEnd(pr, hx, hy, hz, absorbed > 0 ? 'shield' : 'hit', q.id);
  }

  // ------------------------------------------------------------------ walls, zones, beams
  _stepWalls(dt) {
    const arr = this.walls;
    let w = 0;
    for (let i = 0; i < arr.length; i++) {
      const wl = arr[i];
      if (wl.hp <= 0) continue;
      wl.t += dt;
      if (wl.t >= wl.life) { this._emit({ type: 'wallDown', id: wl.id, broken: false }); continue; }
      arr[w++] = wl;
    }
    arr.length = w;
  }

  _stepZones(dt) {
    const arr = this.zones;
    let w = 0;
    for (let i = 0; i < arr.length; i++) {
      const z = arr[i];
      z.t += dt;
      if (!z.done && z.t >= z.delay - 1e-9) { z.done = true; this._meteorImpact(z); }
      if (z.t >= z.life) continue;
      arr[w++] = z;
    }
    arr.length = w;
  }

  _meteorImpact(z) {
    const sp = getSpell(z.spellId);
    const owner = this.players.get(z.ownerId);
    this._emit({ type: 'meteorImpact', id: z.id, ownerId: z.ownerId, x: z.x, z: z.z, r: z.r });
    this._emit({ type: 'explode', spellId: z.spellId, ownerId: z.ownerId, x: z.x, y: 0, z: z.z, r: z.r });
    const list = this._list;
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      if (!q.alive || q.id === z.ownerId) continue;
      if (owner && !this.isEnemy(owner, q)) continue;
      const dx = q.x - z.x, dz = q.z - z.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist - PLAYER.RADIUS > z.r || q.y > BLOCK_Y_TOP) continue;
      const f = 1 - 0.5 * clamp(dist / z.r, 0, 1);
      this._damage(q, sp.damage * f, z.ownerId, z.spellId, q.x, q.y + PLAYER.CHEST, q.z, false, z.cid, true);
      if (q.alive) {
        const nx = dist > 0.05 ? dx / dist : 0, nz = dist > 0.05 ? dz / dist : 0;
        this._knock(q, z.ownerId, nx * sp.knockback * f, nz * sp.knockback * f, 6 * f);
      }
    }
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (w.hp <= 0) continue;
      const dx = w.x - z.x, dz = w.z - z.z;
      if (Math.sqrt(dx * dx + dz * dz) - w.hw <= z.r) this._hitWall(w, sp.damage, w.x, 1, w.z);
    }
  }

  _stepBeams(dt) {
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      const sp = getSpell(b.spellId);
      const owner = this.players.get(b.ownerId);
      const tgt = this.players.get(b.targetId);
      let broken = !owner || !owner.alive || !tgt || !tgt.alive;
      if (!broken) {
        const o = this.staffOrigin(owner, this._o2);
        const cx = tgt.x, cy = tgt.y + PLAYER.CHEST, cz = tgt.z;
        const dx = cx - o.x, dy = cy - o.y, dz = cz - o.z;
        if (dx * dx + dy * dy + dz * dz > sp.range * sp.range * 1.69 || !this._los(o.x, o.y, o.z, cx, cy, cz)) broken = true;
      }
      if (broken) { this._endBeam(i); i--; continue; }
      b.t += dt;
      b.acc += dt;
      if (owner.channel) owner.channel.t = b.t;
      while (b.acc >= sp.tick - 1e-6) {
        b.acc -= sp.tick;
        const dealt = this._damage(tgt, sp.damage, owner.id, sp.id, tgt.x, tgt.y + PLAYER.CHEST, tgt.z, false, b.cid, true);
        if (dealt > 0) this._heal(owner, dealt, owner.id, sp.id, false);
        if (!tgt.alive) break;
      }
      if (b.t >= b.life - 1e-6 || !tgt.alive) {
        // a kill inside _damage may already have removed other beams, so locate this one again
        const idx = this.beams.indexOf(b);
        if (idx >= 0) { this._endBeam(idx); i = idx - 1; }
      }
    }
  }

  // ------------------------------------------------------------------ respawn + dummies
  _stepRespawns(dt) {
    const list = this._list;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.alive || p.respawnT <= 0) continue;
      p.respawnT -= dt;
      if (p.respawnT > 1e-9) continue;
      p.respawnT = 0;
      this._clearTransient(p);
      p.alive = true;
      p.hp = p.maxHp;
      p.mana = p.maxMana;
      p.gcd = 0;
      p.lastDamagedBy = null;
      this._place(p, this._spawnPoint(p));
      if (p.dummy) { p.dummy.t = 0; p.dummy.cd = 0; }
      this._emit({ type: 'respawn', pid: p.id, x: p.x, y: p.y, z: p.z });
    }
  }

  _stepDummy(d, dt, frozen) {
    const dm = d.dummy;
    const mf = this._mf;
    let tgt = dm.targetId != null ? this.players.get(dm.targetId) : null;
    if (!tgt || !tgt.alive || tgt.kind !== 'wizard') {
      tgt = null;
      let bd = Infinity;
      const list = this._list;
      for (let i = 0; i < list.length; i++) {
        const q = list[i];
        if (q.kind !== 'wizard' || !q.alive) continue;
        const dx = q.x - d.x, dz = q.z - d.z;
        const dd = dx * dx + dz * dz;
        if (dd < bd) { bd = dd; tgt = q; }
      }
    }
    if (tgt) d.yaw = Math.atan2(-(tgt.x - d.x), -(tgt.z - d.z));
    mf.moveX = 0; mf.moveZ = 0; mf.yaw = d.yaw; mf.pitch = 0; mf.jump = false;
    if (dm.behavior === 'moving' && !frozen) {
      dm.phase += dt * 1.1;
      const sy = Math.sin(d.spawnYaw), cy = Math.cos(d.spawnYaw);
      const rx = cy, rz = -sy, fx = -sy, fz = -cy;
      const lat = Math.cos(dm.phase) * 0.55;
      const home = ((d.spawnX - d.x) * fx + (d.spawnZ - d.z) * fz) * 0.8;
      const wx = rx * lat + fx * home, wz = rz * lat + fz * home;
      const yx = Math.sin(d.yaw), yc = Math.cos(d.yaw);
      mf.moveX = wx * yc - wz * yx;
      mf.moveZ = -wx * yx - wz * yc;
    }
    stepPlayerMovement(d, mf, dt, this);

    if (dm.cd > 0) dm.cd -= dt;
    if (dm.behavior === 'shielding' && !frozen && d.shield <= 0 && !(dm.cd > 0)) {
      const ty = d.y + PLAYER.CHEST;
      const arr = this.projectiles;
      for (let i = 0; i < arr.length; i++) {
        const pr = arr[i];
        if (pr.ownerId === d.id) continue;
        const tx = d.x - pr.x, tz = d.z - pr.z, tyy = ty - pr.y;
        const dist2 = tx * tx + tyy * tyy + tz * tz;
        if (dist2 > 256) continue;
        if (tx * pr.vx + tyy * pr.vy + tz * pr.vz <= 0) continue;
        const sp = getSpell('shield');
        this._raiseShield(d, sp);
        dm.cd = sp.cooldown;
        break;
      }
    }
    if (dm.behavior === 'attacker' && !frozen && tgt) {
      dm.t += dt;
      if (dm.t >= dm.fireInterval) { dm.t = 0; this._dummyFire(d, tgt); }
    }
  }

  _dummyFire(d, tgt) {
    const sp = getSpell('fireball');
    const dm = d.dummy;
    const o = this._o;
    const dir = this._d;
    this.staffOrigin(d, o);
    const dx0 = tgt.x - o.x, dz0 = tgt.z - o.z;
    const flight = Math.sqrt(dx0 * dx0 + dz0 * dz0) / sp.speed;
    const ax = tgt.x + (tgt.vx + tgt.kx) * flight * 0.5 + (this._rand() - 0.5) * 0.4;
    const ay = tgt.y + PLAYER.CHEST;
    const az = tgt.z + (tgt.vz + tgt.kz) * flight * 0.5 + (this._rand() - 0.5) * 0.4;
    const dx = ax - o.x, dy = ay - o.y, dz = az - o.z;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    dir.x = dx / l; dir.y = dy / l; dir.z = dz / l;
    d.pitch = Math.asin(clamp(dir.y, -1, 1));
    this.staffOrigin(d, o);
    this._emit({ type: 'cast', pid: d.id, spellId: sp.id, x: o.x, y: o.y, z: o.z, ax, ay, az });
    this._spawnProjectile(sp, d, o, dir, dm.damageScale, dm.damageScale, ++this._ids.cast);
  }

  // ------------------------------------------------------------------ raycast
  raycast(ox, oy, oz, dx, dy, dz, maxDist, ignoreId, out) {
    out = out || { hit: false, dist: 0, x: 0, y: 0, z: 0, playerId: null, kind: 'none' };
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    dx /= l; dy /= l; dz /= l;
    let best = maxDist, kind = 'none', pid = null;
    const t = staticHit(ox, oy, oz, dx, dy, dz, maxDist, 0, 0, this.walls, this._sh);
    if (t >= 0) { best = t; kind = this._sh.kind; }
    const list = this._list;
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      if (!q.alive || q.id === ignoreId) continue;
      const tt = rayCapsule(ox, oy, oz, dx, dy, dz, best, q.x, q.y + CAP_Y0, q.y + CAP_Y1, q.z, PLAYER.RADIUS);
      if (tt >= 0 && tt < best) { best = tt; kind = 'player'; pid = q.id; }
    }
    out.hit = kind !== 'none';
    out.dist = best;
    out.x = ox + dx * best; out.y = oy + dy * best; out.z = oz + dz * best;
    out.playerId = pid;
    out.kind = kind;
    return out;
  }

  // ------------------------------------------------------------------ state sync
  getState() {
    const m = this.match;
    const wins = {};
    for (const k in m.wins) wins[k] = m.wins[k];
    const players = [];
    for (let i = 0; i < this._list.length; i++) players.push(clonePlain(this._list[i]));
    return {
      time: this.time, tick: this.tick, seed: this.seed,
      ids: Object.assign({}, this._ids),
      rules: Object.assign({}, this.rules),
      match: { state: m.state, round: m.round, t: m.t, wins, winner: m.winner, sides: m.sides, roundWinner: m.roundWinner },
      players,
      projectiles: this.projectiles.map(clonePlain),
      walls: this.walls.map(clonePlain),
      zones: this.zones.map(clonePlain),
      beams: this.beams.map(clonePlain),
    };
  }

  setState(st) {
    this.time = st.time; this.tick = st.tick;
    if (st.seed !== undefined) this.seed = st.seed >>> 0;
    Object.assign(this._ids, st.ids);
    Object.assign(this.rules, st.rules);
    const m = this.match, sm = st.match;
    m.state = sm.state; m.round = sm.round; m.t = sm.t; m.winner = sm.winner;
    m.sides = sm.sides || 0; m.roundWinner = sm.roundWinner === undefined ? null : sm.roundWinner;
    m.wins = {};
    for (const k in sm.wins) m.wins[k] = sm.wins[k];

    const seen = new Set();
    this._list.length = 0;
    for (let i = 0; i < st.players.length; i++) {
      const sp = st.players[i];
      let p = this.players.get(sp.id);
      if (!p) { p = clonePlain(sp); this.players.set(sp.id, p); } else copyPlayer(p, sp);
      seen.add(sp.id);
      this._list.push(p);
    }
    if (this.players.size !== seen.size) {
      for (const id of Array.from(this.players.keys())) {
        if (!seen.has(id)) { this.players.delete(id); this._inputs.delete(id); }
      }
    }
    syncArray(this.projectiles, st.projectiles);
    syncArray(this.walls, st.walls);
    syncArray(this.zones, st.zones);
    syncArray(this.beams, st.beams);
    this._histCount = 0;
    this._histHead = 0;
  }
}

function syncArray(dst, src) {
  dst.length = 0;
  for (let i = 0; i < src.length; i++) dst.push(clonePlain(src[i]));
}

function copyPlayer(p, sp) {
  for (const k in sp) {
    const v = sp[k];
    if (v !== null && typeof v === 'object') {
      if ((k === 'cooldowns' || k === 'stats') && p[k]) { for (const kk in v) p[k][kk] = v[kk]; }
      else p[k] = cloneVal(v);
    } else p[k] = v;
  }
}
