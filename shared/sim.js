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
    const T = burn ? p.burnT : p.poisonT;
    const dps = burn ? p.burnDps : p.poisonDps;
    const use = Math.min(dt, T);
    let acc = (burn ? p.burnAcc : p.poisonAcc) + dps * use;
    const rem = T - use;
    const end = rem <= 1e-7;
    const src = burn ? p.burnSrc : p.poisonSrc;
    if (burn) p.burnT = end ? 0 : rem; else p.poisonT = end ? 0 : rem;
    if (acc >= dps * DOT_TICK - 1e-6 || end) {
      if (acc > 1e-4) {
        if (burn) p.burnAcc = 0; else p.poisonAcc = 0;
        acc = 0;
        // note: _damage may kill and clear statuses
        this._damage(p, (burn ? 0 : 0) + (dps * DOT_TICK >= 0 ? this._flushAmount : 0), src, DOT_SPELL[type], p.x, p.y + PLAYER.CHEST, p.z, true, 0, false);
      }
    }
    if (burn) { if (p.alive) p.burnAcc = acc; } else if (p.alive) p.poisonAcc = acc;
    if (end && p.alive) {
      if (burn) { p.burnDps = 0; p.burnSrc = null; } else { p.poisonDps = 0; p.poisonSrc = null; }
      this._emit({ type: 'status', pid: p.id, status: type, on: false });
    }
  }
}
