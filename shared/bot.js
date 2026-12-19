// RUNE DUEL bot AI. Pure JS (browser + Node). A BotBrain only produces InputFrames: it obeys the same mana,
// cooldown and cast rules as a human, perceives the world through a reaction-delayed snapshot, must "draw" a
// rune before every cast, turns its view with a limited turn rate and shoots along where it is actually looking.
import { PLAYER } from './constants.js';
import { ARENA, COLLIDERS } from './arena-layout.js';
import { SPELL_BY_ID } from './spells.js';
import { clamp, wrapAngle, makeRng } from './math.js';

// ---------------------------------------------------------------------------------------------
// Difficulty presets
// ---------------------------------------------------------------------------------------------
// spells      allowed spell ids                       reaction   seconds a stimulus is old when the bot acts on it
// predict     0..1 share of the reaction delay the bot extrapolates for        lead  0..1 projectile lead
// aimErr      angular aim error std (rad) + aimErrDist per metre; errRefresh seconds between re-rolls
// aimTol      max view misalignment (rad) to release a cast        turn  max turn rate (rad/s)
// turnLambda  turn smoothing (1/s)         lookMul  turn-rate multiplier while drawing a rune
// draw        [min,max] rune drawing seconds         reactDraw  multiplier for reactive casts (shield/mirror/blink)
// castPause   [min,max] seconds between two offensive draws      acquire  extra seconds a new target must be seen
// think       decision Hz        dist  [min,max] preferred fight distance      speed  walk speed scale
// strafe/strafeT strafe weight and flip interval        wander  random walk instead of strafing        jump  jumps per second
// dodge/shield/mirror  per-projectile chances           healBelow  hp fraction to heal at       healSafe  wait for a safe moment
// cover/coverHp  use cover when hurt                    blinkHp  blink away below this hp fraction (0 = never)
// still  seconds a target must stand still before meteor           nova/wind/drain  max range for those spells
// fizzle chance a drawing goes wrong      reserve  mana kept for defence      interrupt  may abandon a draw for a defence
// ramp   long rounds: after ~20 s the bot gets bolder (closer, faster, no more fussy healing) so rounds always end
const mk = (o) => Object.freeze(o);

export const DIFFICULTY = Object.freeze({
  tutorial: mk({
    name: 'tutorial', spells: ['fireball'],
    reaction: 1.2, predict: 0, lead: 0,
    aimErr: 0.1, aimErrDist: 0.003, errRefresh: 0.8, aimTol: 0.22,
    turn: 1.2, turnLambda: 2.6, lookMul: 0.5,
    draw: [1.1, 1.7], reactDraw: 1, castPause: [2.6, 3.4], acquire: 1.0,
    think: 3, dist: [9, 14], speed: 0.5,
    strafe: 0.15, strafeT: [2, 4], wander: true, jump: 0,
    dodge: 0, shield: 0, mirror: 0, healBelow: 0, healSafe: false,
    cover: false, coverHp: 0, blinkHp: 0, wall: false, still: 99, nova: 0, wind: 0, drain: 0,
    fizzle: 0.12, reserve: 0, interrupt: false, ramp: false,
  }),
  easy: mk({
    name: 'easy', spells: ['fireball', 'heal', 'shield'],
    reaction: 0.7, predict: 0, lead: 0,
    aimErr: 0.06, aimErrDist: 0.002, errRefresh: 0.5, aimTol: 0.16,
    turn: 2.6, turnLambda: 5, lookMul: 0.5,
    draw: [0.8, 1.4], reactDraw: 1, castPause: [0.3, 1.0], acquire: 0.5,
    think: 5, dist: [8, 16], speed: 0.85,
    strafe: 0.35, strafeT: [1.2, 3], wander: true, jump: 0.05,
    dodge: 0.1, shield: 0.15, mirror: 0, healBelow: 0.3, healSafe: false,
    cover: false, coverHp: 0, blinkHp: 0, wall: false, still: 99, nova: 0, wind: 0, drain: 0,
    fizzle: 0.06, reserve: 0, interrupt: false, ramp: true,
  }),
  medium: mk({
    name: 'medium', spells: ['fireball', 'heal', 'shield', 'lightning', 'icewall', 'windpush'],
    reaction: 0.4, predict: 0.8, lead: 0.85,
    aimErr: 0.03, aimErrDist: 0.001, errRefresh: 0.4, aimTol: 0.1,
    turn: 5, turnLambda: 8, lookMul: 0.6,
    draw: [0.55, 1.0], reactDraw: 0.85, castPause: [0.1, 0.5], acquire: 0.25,
    think: 8, dist: [7, 15], speed: 1,
    strafe: 0.8, strafeT: [0.8, 2.2], wander: false, jump: 0.12,
    dodge: 0.35, shield: 0.35, mirror: 0, healBelow: 0.4, healSafe: false,
    cover: false, coverHp: 0, blinkHp: 0, wall: false, still: 99, nova: 0, wind: 5, drain: 0,
    fizzle: 0.02, reserve: 18, interrupt: false, ramp: true,
  }),
  hard: mk({
    name: 'hard', spells: ['fireball', 'heal', 'shield', 'icewall', 'lightning', 'blink', 'meteor', 'lifedrain', 'poisonnova', 'windpush', 'mirror'],
    reaction: 0.22, predict: 1, lead: 1,
    aimErr: 0.022, aimErrDist: 0.0007, errRefresh: 0.3, aimTol: 0.06,
    turn: 9, turnLambda: 14, lookMul: 0.75,
    draw: [0.35, 0.65], reactDraw: 0.6, castPause: [0.05, 0.35], acquire: 0.1,
    think: 12, dist: [6, 14], speed: 1,
    strafe: 1, strafeT: [0.5, 1.5], wander: false, jump: 0.3,
    dodge: 0.75, shield: 0.7, mirror: 0.35, healBelow: 0.45, healSafe: true,
    cover: true, coverHp: 0.4, blinkHp: 0.3, wall: true, still: 1.0, nova: 6, wind: 6.5, drain: 13,
    fizzle: 0, reserve: 18, interrupt: true, ramp: true,
  }),
});

// ---------------------------------------------------------------------------------------------
// Static helpers
// ---------------------------------------------------------------------------------------------
const EYE = PLAYER.EYE, CHEST = PLAYER.CHEST, PR = PLAYER.RADIUS;
const ARENA_R = ARENA.PLAYABLE_RADIUS;
const SOFT_R = ARENA_R - 2;
const MAX_PITCH = 1.3;
const RING = 96, MAXP = 16, REC_DT = 1 / 64;
const KEEP = 1.4; // avoidance clearance (m) kept from obstacles
const D_LOW = 0.35; // hp fraction below which a hard bot always wants cover

// relative drawing effort per rune shape
const DRAW_MUL = {
  fireball: 1, heal: 0.9, shield: 0.7, icewall: 1.15, lightning: 1.1, blink: 0.8, meteor: 1.1,
  lifedrain: 1.25, poisonnova: 1.3, windpush: 1.15, mirror: 0.8,
};

// obstacle circles for steering: cylinders as-is, boxes approximated by a row of circles
const OBST = [];
for (let i = 0; i < COLLIDERS.length; i++) {
  const c = COLLIDERS[i];
  if (c.type === 'cyl') OBST.push({ x: c.x, z: c.z, r: c.r });
  else {
    const n = Math.max(1, Math.ceil((2 * c.hw) / 0.8));
    const rr = c.hd + 0.1;
    const ax = Math.cos(c.rot || 0), az = -Math.sin(c.rot || 0);
    for (let k = 0; k < n; k++) {
      const s = n === 1 ? 0 : -c.hw + rr + ((2 * c.hw - 2 * rr) * k) / (n - 1);
      OBST.push({ x: c.x + ax * s, z: c.z + az * s, r: rr });
    }
  }
}
// cover candidates (real collider shapes)
const COVERS = [];
for (let i = 0; i < COLLIDERS.length; i++) {
  const c = COLLIDERS[i];
  COVERS.push({ x: c.x, z: c.z, r: c.type === 'cyl' ? c.r : Math.max(c.hd, c.hw * 0.55) });
}

const gauss = (rng) => (rng() + rng() + rng() - 1.5) * 2;
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const hyp2 = (x, z) => Math.sqrt(x * x + z * z);

function makeSlot() {
  const e = [];
  for (let i = 0; i < MAXP; i++) e.push({ id: '', x: 0, y: 0, z: 0, vx: 0, vz: 0, hp: 0, maxHp: 100, alive: false, kind: 'wizard', team: -1 });
  return { t: 0, n: 0, e };
}

// ---------------------------------------------------------------------------------------------
// BotBrain
// ---------------------------------------------------------------------------------------------
export class BotBrain {
  constructor(world, playerId, difficulty = 'medium', seed = 1) {
    this.world = world;
    this.id = playerId;
    this.diffName = DIFFICULTY[difficulty] ? difficulty : 'medium';
    this.D = DIFFICULTY[this.diffName];
    this.rng = makeRng(seed);
    this.seq = 0;
    this.aborts = {}; // why drawings were abandoned (debug/tuning)
    this.frame = { seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, cast: null, fizzle: false };
    this._cast = { spellId: '', ax: 0, ay: 0, az: 0 };
    this._o = { x: 0, y: 0, z: 0 };
    this._ray = { hit: false, dist: 0, x: 0, y: 0, z: 0, playerId: null, kind: 'none' };
    this._ray2 = { hit: false, dist: 0, x: 0, y: 0, z: 0, playerId: null, kind: 'none' };
    this._pt = { x: 0, y: 0, z: 0 };
    this._look = { x: 0, y: 0, z: 0 };
    this._cp = { x: 0, z: 0, ok: false };
    this.sp = {};
    for (let i = 0; i < this.D.spells.length; i++) {
      const s = SPELL_BY_ID[this.D.spells[i]];
      if (s) this.sp[s.id] = s;
    }
    this.ring = [];
    for (let i = 0; i < RING; i++) this.ring.push(makeSlot());
    // personality (fixed per bot so a group of bots does not move in lockstep)
    const D = this.D;
    this.pDist = this.rng.range(-1, 1) * (D.dist[1] - D.dist[0]) * 0.25;
    this.pReact = this.rng.range(0.85, 1.15);
    this.reset();
  }

  _fightT() { const m = this.world.match; return m && m.state === 'fight' && this.world.rules.rounds ? m.t : 0; }
  get targetId() { return this.tId; }
  get state() { return this.st; }
  get drawing() { return this.dActive ? this.dId : null; }

  // clears all memory (new round, respawn)
  reset() {
    const w = this.world;
    const me = w.players.get(this.id);
    this.t = 0;
    this.rHead = -1; this.rCount = 0; this.lastRec = -1;
    this.ps = null;
    this.tId = null; this.tHold = 0; this.tx = 0; this.ty = 0; this.tz = 0; this.tvx = 0; this.tvz = 0;
    this.tDist = 99; this.tHp = 1; this.tVis = false; this.seenFor = 0; this.stillT = 0; this.tSpeed = 0;
    this.los = {};
    this.mem = { ok: false, x: 0, z: 0, t: -99, vx: 0, vz: 0, still: 0, noiseT: 0 };
    this.st = 'idle';
    this.stT = 0;
    this.thinkT = this.rng.range(0, 0.2);
    this.dActive = false; this.dId = ''; this.dT = 0; this.dNeed = 0; this.dWait = 0; this.dReactive = false;
    this.nextDraw = this.rng.range(0.2, 0.9) + (this.D.name === 'tutorial' ? 1.5 : 0);
    this.errY = 0; this.errP = 0; this.errTY = 0; this.errTP = 0; this.errT = 0;
    this.strafeDir = this.rng() < 0.5 ? -1 : 1; this.strafeT = 0;
    this.wanderT = 0; this.wanderA = 0; this.wanderM = 0;
    this.dodgeT = 0; this.dodgeX = 0; this.dodgeZ = 0;
    this.respId = 0; this.respShield = false; this.respMirror = false; this.respDodge = false; this.respWall = false;
    this.thrId = 0; this.thrT = 9; this.thrX = 0; this.thrZ = 0; this.thrOwner = null; this.thrLat = 0; this.thrSpell = '';
    this.blocked = {}; this.blockedN = 0;
    this.pressure = 0; this.lastHp = me ? me.hp : 100;
    this.coverT = 0; this.coverOk = false; this.coverX = 0; this.coverZ = 0; this.coverSearchT = 0;
    this.mis = 9; this.lpDist = 10; this.thrVX = 0; this.thrVZ = 0; this.thrPX = 0; this.thrPZ = 0;
    this.blinkX = 0; this.blinkZ = 0;
    this.stuckT = 0; this.stuckX = me ? me.x : 0; this.stuckZ = me ? me.z : 0; this.unstickT = 0; this.unstickDir = 1;
    this.jumpCool = 0;
    this.yaw = me ? me.yaw : 0; this.pitch = me ? me.pitch : 0;
    this.round = w.match ? w.match.round : 0;
    this.wasAlive = me ? me.alive : false;
    this.mx = 0; this.mz = 0;
    this.me = me || null;
    this.ramp = 0;
  }

  // ------------------------------------------------------------------ main entry
  update(dt) {
    const w = this.world;
    const f = this.frame;
    f.cast = null; f.jump = false; f.fizzle = false;
    f.seq = ++this.seq;
    const me = w.players.get(this.id);
    this.me = me || null;
    if (!me || me.kind === 'dummy') { f.moveX = 0; f.moveZ = 0; return f; }

    const D = this.D;
    const ts = num(w.rules && w.rules.timeScale, 1);
    const sdt = clamp(dt * ts, 0, 0.25);
    const ms = w.match ? w.match.state : 'idle';
    const round = w.match ? w.match.round : 0;
    if (me.alive !== this.wasAlive || round !== this.round) this.reset();
    this.wasAlive = me.alive;
    this.round = round;

    if (!me.alive) { f.moveX = 0; f.moveZ = 0; f.yaw = me.yaw; f.pitch = me.pitch; return f; }
    if (!(sdt > 0)) { f.yaw = this.yaw; f.pitch = this.pitch; return f; }

    this.t += sdt;
    this.yaw = me.yaw; this.pitch = me.pitch;
    this.ramp = D.ramp ? clamp((this._fightT() - 22) / 30, 0, 1) : 0;
    this._record(me);

    if (ms === 'countdown' || ms === 'roundEnd' || ms === 'matchEnd') {
      this.dActive = false;
      this.st = 'idle';
      f.moveX = 0; f.moveZ = 0; f.yaw = this.yaw; f.pitch = this.pitch;
      return f;
    }
    if (this.st === 'idle') this.st = 'engage';

    // damage pressure (decaying)
    if (me.hp < this.lastHp) this.pressure += this.lastHp - me.hp;
    this.lastHp = me.hp;
    this.pressure = Math.max(0, this.pressure - 6 * sdt);

    this._perceive(me);
    this._refreshTarget(me, sdt);
    this._scanThreats(me, sdt);
    this._respond(me, sdt);

    this.thinkT -= sdt;
    if (this.thinkT <= 0) {
      this.thinkT = 1 / this.D.think;
      this._think(me);
    }

    this._drawStep(me, sdt);
    this._steer(me, sdt);
    this._turn(me, sdt);
    this._tryFinishDraw(me, sdt);

    // movement is expressed in the final yaw of this frame
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    f.moveX = clamp(this.mx * cy - this.mz * sy, -1, 1);
    f.moveZ = clamp(-this.mx * sy - this.mz * cy, -1, 1);
    f.yaw = this.yaw;
    f.pitch = this.pitch;
    return f;
  }

  // ------------------------------------------------------------------ perception
  _record(me) {
    if (this.t - this.lastRec < REC_DT && this.rCount > 0) return;
    this.lastRec = this.t;
    this.rHead = (this.rHead + 1) % RING;
    if (this.rCount < RING) this.rCount++;
    const slot = this.ring[this.rHead];
    slot.t = this.t;
    let n = 0;
    for (const q of this.world.players.values()) {
      if (q === me || n >= MAXP) continue;
      const e = slot.e[n++];
      e.id = q.id; e.x = q.x; e.y = q.y; e.z = q.z;
      e.vx = q.vx + num(q.kx, 0); e.vz = q.vz + num(q.kz, 0);
      e.hp = q.hp; e.maxHp = q.maxHp || 100; e.alive = q.alive; e.kind = q.kind; e.team = q.team;
    }
    slot.n = n;
  }

  _perceive(me) {
    const want = this.t - this.D.reaction * this.pReact;
    let idx = this.rHead, best = null;
    for (let k = 0; k < this.rCount; k++) {
      const s = this.ring[idx];
      best = s;
      if (s.t <= want) break;
      idx = (idx - 1 + RING) % RING;
    }
    this.ps = best;
  }

  _entry(id) {
    const s = this.ps;
    if (!s) return null;
    for (let i = 0; i < s.n; i++) if (s.e[i].id === id) return s.e[i];
    return null;
  }

  _enemy(me, q) {
    const w = this.world;
    if (typeof w.isEnemy === 'function') return w.isEnemy(me, q);
    if (q.id === me.id) return false;
    if (w.rules.teams && me.team >= 0 && me.team === q.team) return !!w.rules.friendlyFire;
    return true;
  }

  _eyePos(me, out) { out.x = me.x; out.y = me.y + EYE; out.z = me.z; return out; }

  // line of sight from my staff to a chest point (what a projectile would travel)
  _sees(me, x, y, z, id) {
    const w = this.world;
    const o = w.staffOrigin(me, this._o);
    const dx = x - o.x, dy = y - o.y, dz = z - o.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 0.5) return true;
    const r = w.raycast(o.x, o.y, o.z, dx, dy, dz, d, this.id, this._ray);
    if (!r.hit || r.dist >= d - 0.3) return true;
    if (r.kind === 'player') {
      if (r.playerId === id) return true;
      const q = w.players.get(r.playerId);
      return !!q && !this._enemy(me, q); // teammates do not stop my shots
    }
    return false;
  }

  _refreshTarget(me, sdt) {
    const w = this.world;
    const D = this.D;
    this.tHold -= sdt;
    this.mem.noiseT -= sdt;
    const s = this.ps;
    if (!s) { this.tId = null; this.tVis = false; return; }

    // current target still valid?
    let cur = this.tId !== null ? this._entry(this.tId) : null;
    if (cur && (!cur.alive || !this._valid(me, cur))) { cur = null; this.tId = null; }

    if (this.tHold <= 0 || !cur) this._selectTarget(me, cur);
    cur = this.tId !== null ? this._entry(this.tId) : null;
    if (!cur) { this.tVis = false; this.seenFor = 0; return; }

    const dx0 = cur.x - me.x, dz0 = cur.z - me.z;
    this.tx = cur.x; this.ty = cur.y; this.tz = cur.z; this.tvx = cur.vx; this.tvz = cur.vz;
    this.tHp = cur.hp / cur.maxHp;
    this.tDist = hyp2(dx0, dz0);
    this.tSpeed = hyp2(cur.vx, cur.vz);

    const L = this.los[this.tId];
    this.tVis = !!L && L.vis;
    if (this.tVis) {
      this.seenFor += sdt;
      this.mem.ok = true; this.mem.x = cur.x; this.mem.z = cur.z; this.mem.t = this.t;
      this.mem.vx = cur.vx; this.mem.vz = cur.vz;
    } else {
      this.seenFor = 0;
      // footsteps: a nearby unseen enemy is still located roughly
      if (this.tDist < 16 && this.mem.noiseT <= 0) {
        this.mem.noiseT = 0.7;
        this.mem.ok = true; this.mem.t = this.t - 0.4;
        this.mem.x = cur.x + gauss(this.rng) * 2.2; this.mem.z = cur.z + gauss(this.rng) * 2.2;
        this.mem.vx = 0; this.mem.vz = 0;
      }
    }
    if (this.tSpeed < 1.2) this.stillT += sdt; else this.stillT = 0;
    if (this.mem.ok) {
      const ms = hyp2(this.mem.vx, this.mem.vz);
      this.mem.still = ms < 1.2 ? this.mem.still + sdt : 0;
    }
  }

  _valid(me, e) {
    const q = this.world.players.get(e.id);
    return !!q && q.alive && this._enemy(me, q) && (q.kind === 'wizard' || !this._anyWizardEnemy(me));
  }

  _anyWizardEnemy(me) {
    const s = this.ps;
    if (!s) return false;
    for (let i = 0; i < s.n; i++) {
      const e = s.e[i];
      if (e.alive && e.kind === 'wizard') {
        const q = this.world.players.get(e.id);
        if (q && this._enemy(me, q)) return true;
      }
    }
    return false;
  }

  // pick among perceived enemies by distance, hp, threat and stickiness; LOS is raycast for the best few only
  _selectTarget(me, cur) {
    const s = this.ps;
    const wizards = this._anyWizardEnemy(me);
    let b1 = null, b2 = null, s1 = Infinity, s2 = Infinity;
    for (let i = 0; i < s.n; i++) {
      const e = s.e[i];
      if (!e.alive) continue;
      if (wizards ? e.kind !== 'wizard' : e.kind === 'wizard') continue;
      const q = this.world.players.get(e.id);
      if (!q || !q.alive || !this._enemy(me, q)) continue;
      const d = hyp2(e.x - me.x, e.z - me.z);
      const hpf = e.hp / e.maxHp;
      let sc = d * (1 - 0.6 * (1 - hpf));
      if (me.lastDamagedBy === e.id) sc *= 0.8;
      if (cur && cur.id === e.id) sc *= 0.72;
      const L = this.los[e.id];
      if (!(L && L.vis)) sc *= 1.5;
      if (sc < s1) { s2 = s1; b2 = b1; s1 = sc; b1 = e; } else if (sc < s2) { s2 = sc; b2 = e; }
    }
    this._losCheck(me, b1);
    this._losCheck(me, b2);
    // re-score the two finalists with fresh LOS
    let pick = b1;
    if (b1 && b2) {
      const v1 = this.los[b1.id].vis, v2 = this.los[b2.id].vis;
      if (!v1 && v2 && s2 < s1 * 1.6) pick = b2;
    }
    const prev = this.tId;
    this.tId = pick ? pick.id : null;
    if (this.tId !== prev) { this.seenFor = 0; this.stillT = 0; this.mem.ok = false; this.mem.still = 0; }
    this.tHold = this.tId !== null ? 1.2 + this.rng() * 0.8 : 0.3;
  }

  _losCheck(me, e) {
    if (!e) return;
    let L = this.los[e.id];
    if (!L) L = this.los[e.id] = { t: -9, vis: false };
    if (this.t - L.t < 0.12) return;
    L.t = this.t;
    L.vis = this._sees(me, e.x, e.y + CHEST, e.z, e.id);
  }

  // ------------------------------------------------------------------ incoming projectiles
  _scanThreats(me, sdt) {
    const w = this.world;
    const D = this.D;
    const rt = D.reaction * this.pReact;
    this.thrId = 0; this.thrT = 9;
    const projs = w.projectiles;
    const cx = me.x, cy = me.y + CHEST, cz = me.z;
    const teams = w.rules && w.rules.teams && !w.rules.friendlyFire;
    for (let i = 0; i < projs.length; i++) {
      const pr = projs[i];
      if (pr.ownerId === this.id) continue;
      if (teams && pr.team >= 0 && pr.team === me.team) continue;
      if (pr.t < rt) continue;
      const vv = pr.vx * pr.vx + pr.vy * pr.vy + pr.vz * pr.vz;
      if (vv < 1) continue;
      const rx = pr.x - cx, ry = pr.y - cy, rz = pr.z - cz;
      const tc = -(rx * pr.vx + ry * pr.vy + rz * pr.vz) / vv;
      if (tc <= -0.02 || tc > 1.6 || tc >= this.thrT) continue;
      const mx = rx + pr.vx * tc, my = ry + pr.vy * tc, mz = rz + pr.vz * tc;
      const miss = Math.sqrt(mx * mx + my * my + mz * mz);
      if (miss > num(pr.r, 0.35) + PR + 0.4) continue;
      if (this._projBlocked(pr, tc)) continue;
      this.thrId = pr.id; this.thrT = Math.max(0.02, tc);
      this.thrOwner = pr.ownerId;
      this.thrSpell = pr.spellId;
      const sp = Math.sqrt(pr.vx * pr.vx + pr.vz * pr.vz) || 1;
      // sideways unit vector (perpendicular to the flight line) pointing away from the line, on my side
      const nx = -pr.vz / sp, nz = pr.vx / sp;
      const lat = (me.x - pr.x) * nx + (me.z - pr.z) * nz;
      this.thrLat = lat;
      this.thrX = nx; this.thrZ = nz;
      this.thrVX = pr.vx; this.thrVZ = pr.vz;
      this.thrPX = pr.x; this.thrPZ = pr.z;
    }
  }

  _projBlocked(pr, tc) {
    let b = this.blocked[pr.id];
    if (b === undefined) {
      const len = Math.sqrt(pr.vx * pr.vx + pr.vy * pr.vy + pr.vz * pr.vz) * tc;
      const r = this.world.raycast(pr.x, pr.y, pr.z, pr.vx, pr.vy, pr.vz, len, this.id, this._ray2);
      b = r.hit && (r.kind === 'collider' || r.kind === 'wall');
      if (this.blockedN > 40) { this.blocked = {}; this.blockedN = 0; }
      this.blocked[pr.id] = b; this.blockedN++;
    }
    return b;
  }

  // decide dodge / shield / mirror once per projectile, then execute at the right moment
  _respond(me, sdt) {
    const D = this.D;
    this.dodgeT -= sdt;
    this.jumpCool -= sdt;
    if (!this.thrId) return;
    const rng = this.rng;
    if (this.thrId !== this.respId) {
      this.respId = this.thrId;
      this.respDodge = rng() < D.dodge;
      this.respShield = !!this.sp.shield && rng() < D.shield;
      this.respMirror = !!this.sp.mirror && rng() < D.mirror;
      this.respWall = !!this.sp.icewall && D.wall && rng() < 0.3;
      if (this.respDodge) {
        this.dodgeT = clamp(this.thrT + 0.25, 0.3, 0.7);
        let side = this.thrLat >= 0 ? 1 : -1;
        if (Math.abs(this.thrLat) < 0.15) side = this.strafeDir;
        // prefer the side that is not blocked by an obstacle or the arena edge
        const px = me.x + this.thrX * side * 2.4, pz = me.z + this.thrZ * side * 2.4;
        if (this._blockedAt(px, pz)) side = -side;
        this.dodgeX = this.thrX * side; this.dodgeZ = this.thrZ * side;
        if (D.jump > 0 && this.thrT < 0.45 && this.thrT > 0.12 && me.onGround && rng() < 0.55 + D.jump) {
          this.frame.jump = true;
        }
      }
    }
    if (this.dActive && (this.dReactive || !D.interrupt)) return;
    const sh = this.sp.shield;
    if (this.respShield && sh && !(me.shield > 12 && me.shieldT > 0.6)) {
      const need = D.draw[1] * 0.7 * D.reactDraw;
      if (this.thrT > need * 0.75 && this._ready('shield', this.thrT - need * 0.75)) {
        this._startDraw('shield', true);
        this.respShield = false;
        return;
      }
    }
    if (this.respMirror && this.sp.mirror && me.reflectT <= 0) {
      const need = (D.draw[0] + D.draw[1]) * 0.5 * 0.8 * D.reactDraw;
      const slack = this.thrT - need;
      if (slack > -0.1 && slack < 0.45 && this._ready('mirror', Math.max(0, slack))) {
        this._startDraw('mirror', true);
        this.respMirror = false;
        return;
      }
    }
    if (this.respWall && this.sp.icewall && !this.dActive) {
      const need = (D.draw[0] + D.draw[1]) * 0.5 * 1.15;
      if (this.thrT > need && this._ready('icewall', this.thrT - need)) {
        this._startDraw('icewall', true);
        this.respWall = false;
      }
    }
  }

  _blockedAt(x, z) {
    if (x * x + z * z > SOFT_R * SOFT_R) return true;
    for (let i = 0; i < OBST.length; i++) {
      const o = OBST[i];
      const dx = x - o.x, dz = z - o.z, m = o.r + PR + 0.1;
      if (dx * dx + dz * dz < m * m) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ rules (read-only views of cooldown/mana)
  _ready(id, lead, extraMana = 0) {
    const s = this.sp[id];
    const me = this.me;
    if (!s || !me) return false;
    const r = this.world.rules;
    lead = lead || 0;
    if (!r.noCooldowns) {
      const cd = me.cooldowns ? num(me.cooldowns[id], 0) : 0;
      if (cd > lead || num(me.gcd, 0) > lead) return false;
    }
    if (!r.infiniteMana && me.mana + PLAYER.MANA_REGEN * lead + 1e-6 < num(s.manaCost, 20) + extraMana) return false;
    return true;
  }

  // ------------------------------------------------------------------ decisions
  _think(me) {
    const D = this.D;
    const w = this.world;
    const hpf = me.hp / (me.maxHp || 100);
    this.stT += 1 / D.think;
    this.coverT -= 1 / D.think;
    const fightT = this._fightT();
    const aggr = D.cover ? clamp((fightT - 35) / 35, 0, 1) : 0; // late in a round hard bots stop hiding

    // ---- movement state
    const hasT = this.tId !== null;
    const known = this.tVis || (this.mem.ok && this.t - this.mem.t < 6);
    let st = this.st;
    if (st === 'cover' && (this.coverT <= 0 || (hpf > 0.7 && this.coverT < 2.5) || aggr > 0.6)) st = 'engage';
    if (st !== 'cover') {
      if (D.cover && aggr < 0.5 && this.tVis && hpf < D.coverHp && this.coverT <= 0 && this._coverWanted(me, hpf)) {
        if (this._findCover(me)) { st = 'cover'; this.coverT = 3.2; }
      } else if (hasT && !this.tVis && known) st = 'reposition';
      else if (hasT && this.tVis) st = 'engage';
      else if (!hasT) st = 'search';
    }
    if (st !== this.st) { this.st = st; this.stT = 0; }

    if (this.dActive) return;
    if (this.t < this.nextDraw) { this._reactiveOnly(me, hpf); return; }
    this._chooseSpell(me, hpf);
  }

  _coverWanted(me, hpf) {
    // hurt and either healing is coming or offence is unavailable
    return this.pressure > 4 || hpf < D_LOW;
  }

  _reactiveOnly(me, hpf) {
    // heal is allowed between offensive pauses
    if (this._wantHeal(me, hpf)) this._startDraw('heal', false);
  }

  _wantHeal(me, hpf) {
    const D = this.D;
    if (!this.sp.heal || D.healBelow <= 0 || hpf >= D.healBelow * (1 - 0.6 * this.ramp) || me.regenT > 0.3) return false;
    if (!this._ready('heal', 0.1)) return false;
    if (D.healSafe && hpf > 0.22) {
      // heal when nobody is shooting at me: hidden, far away, or settled in cover
      if (this.st === 'cover') return this._atCover(me) || this.stT > 2.2;
      if (this.tVis && this.tDist < 22 && this.pressure > 8) return false;
    }
    return true;
  }

  _atCover(me) { return this.coverOk && hyp2(me.x - this.coverX, me.z - this.coverZ) < 1.3; }

  _chooseSpell(me, hpf) {
    const D = this.D;
    const sp = this.sp;
    const rng = this.rng;
    const w = this.world;

    if (this._wantHeal(me, hpf)) { this._startDraw('heal', false); return; }

    // blink away when hurt and pressed
    if (D.blinkHp > 0 && sp.blink && hpf < D.blinkHp && this.tId !== null && this.tVis && (this.tDist < 13 || this.pressure > 20) && this._ready('blink', 0.2)) {
      if (this._pickBlink(me)) { this._startDraw('blink', true); return; }
    }

    if (this.tId === null && !(this.mem.ok && this.t - this.mem.t < 3)) return;
    const vis = this.tVis && this.seenFor >= D.acquire;
    const dist = this.tDist;
    const lowTarget = this.tHp < 0.35;
    const reserve = lowTarget ? 0 : D.reserve;

    // meteor: stationary or hiding targets
    if (sp.meteor && this._ready('meteor', 0.3, reserve)) {
      let ok = false;
      if (vis && this.stillT >= D.still && dist >= 8 && dist <= 30) ok = true;
      else if (!vis && this.mem.ok && this.mem.still > 0.8 && this.t - this.mem.t < 3 && this.stT > 1) {
        const md = hyp2(this.mem.x - me.x, this.mem.z - me.z);
        ok = md >= 8 && md <= 30;
      }
      if (ok && rng() < 0.85) { this._startDraw('meteor', false); return; }
    }

    // ice wall when pressured at range
    if (D.wall && sp.icewall && vis && dist > 9 && this.pressure > 18 && this._ready('icewall', 0.2, reserve) && rng() < 0.5) {
      this._startDraw('icewall', true); return;
    }

    if (!vis) return;

    // close range toolkit
    if (D.nova > 0 && sp.poisonnova && dist <= D.nova && this._ready('poisonnova', 0.2, reserve) && rng() < 0.8) {
      this._startDraw('poisonnova', false); return;
    }
    if (D.wind > 0 && sp.windpush && dist <= D.wind && this._ready('windpush', 0.2, reserve) && rng() < (D.name === 'hard' ? 0.7 : 0.5)) {
      this._startDraw('windpush', false); return;
    }
    if (D.drain > 0 && sp.lifedrain && dist <= D.drain && dist >= 2 && (hpf < 0.85 || this.tHp < 0.5) && this._ready('lifedrain', 0.2, reserve) && rng() < 0.7) {
      this._startDraw('lifedrain', false); return;
    }
    if (sp.lightning && dist <= 38 && this._ready('lightning', 0.2, reserve) && rng() < 0.75) {
      this._startDraw('lightning', false); return;
    }
    if (sp.fireball && dist <= 44 && this._ready('fireball', 0.2, reserve)) {
      this._startDraw('fireball', false); return;
    }
  }

  // ------------------------------------------------------------------ drawing & casting
  _startDraw(id, reactive) {
    const D = this.D;
    if (this.dActive) {
      if (!(D.interrupt && reactive && !this.dReactive)) return;
    }
    const base = this.rng.range(D.draw[0], D.draw[1]) * (1 - 0.35 * this.ramp);
    this.dActive = true;
    this.dId = id;
    this.dT = 0;
    this.dWait = 0;
    this.dReactive = reactive;
    this.dNeed = base * (DRAW_MUL[id] || 1) * (reactive ? D.reactDraw : 1);
  }

  _drawStep(me, sdt) {
    if (!this.dActive) return;
    this.dT += sdt;
  }

  // world point the bot wants to look at (no error applied). Returns false when nothing to look at.
  _lookPoint(me, out) {
    const D = this.D;
    const id = this.dActive ? this.dId : '';
    const sp = id ? this.sp[id] : null;
    const kind = sp ? sp.kind : '';
    if (kind === 'blink') {
      out.x = me.x + this.blinkX * 9; out.z = me.z + this.blinkZ * 9; out.y = me.y + EYE * 0.6;
      return true;
    }
    if (kind === 'targetAoe') {
      if (this.tVis && this.tId !== null) {
        const tf = num(sp.delay, 1.3) * D.lead * 0.8;
        out.x = this.tx + this.tvx * (D.reaction * D.predict + tf);
        out.z = this.tz + this.tvz * (D.reaction * D.predict + tf);
      } else if (this.mem.ok) { out.x = this.mem.x; out.z = this.mem.z; } else return false;
      const r = hyp2(out.x, out.z);
      if (r > ARENA_R - 0.5) { out.x *= (ARENA_R - 0.5) / r; out.z *= (ARENA_R - 0.5) / r; }
      out.y = 0;
      return true;
    }
    if (this.tId !== null && (this.tVis || kind === 'wall')) {
      return this._predict(me, sp ? num(sp.speed, 0) : 0, kind === 'projectile' ? D.lead : 0, out);
    }
    if (this.tId !== null) return this._predict(me, 0, 0, out);
    if (this.mem.ok) { out.x = this.mem.x; out.z = this.mem.z; out.y = CHEST; return true; }
    return false;
  }

  _predict(me, speed, lead, out) {
    const D = this.D;
    const ex = me.x, ey = me.y + EYE, ez = me.z;
    const rtp = D.reaction * D.predict;
    let ax = this.tx + this.tvx * rtp, az = this.tz + this.tvz * rtp;
    const ay = this.ty + CHEST;
    if (speed > 0 && lead > 0) {
      for (let k = 0; k < 2; k++) {
        const dx = ax - ex, dy = ay - ey, dz = az - ez;
        const tf = Math.sqrt(dx * dx + dy * dy + dz * dz) / speed;
        ax = this.tx + this.tvx * (rtp + tf * lead);
        az = this.tz + this.tvz * (rtp + tf * lead);
      }
    }
    const r = hyp2(ax, az);
    if (r > ARENA_R - 0.5) { ax *= (ARENA_R - 0.5) / r; az *= (ARENA_R - 0.5) / r; }
    out.x = ax; out.y = ay; out.z = az;
    return true;
  }

  _turn(me, sdt) {
    const D = this.D;
    const lp = this._look;
    let has = this._lookPoint(me, lp);
    let errOn = has && this.tId !== null;
    if (!has) {
      // look where we walk, or at the middle of the arena
      const sp = hyp2(this.mx, this.mz);
      if (sp > 0.2) { lp.x = me.x + this.mx * 8; lp.z = me.z + this.mz * 8; } else { lp.x = 0; lp.z = 0; }
      lp.y = EYE;
      has = true;
    }
    // aim error: smooth random offset re-rolled every errRefresh seconds
    if (errOn) {
      this.errT -= sdt;
      if (this.errT <= 0) {
        this.errT = D.errRefresh * this.rng.range(0.7, 1.3);
        const dist = Math.max(3, this.tDist);
        const s = (D.aimErr + D.aimErrDist * dist) * (1 + 0.05 * this.tSpeed) * (1 - 0.4 * this.ramp);
        this.errTY = gauss(this.rng) * s;
        this.errTP = gauss(this.rng) * s * 0.8;
      }
    } else { this.errTY = 0; this.errTP = 0; }
    const k = 1 - Math.exp(-10 * sdt);
    this.errY += (this.errTY - this.errY) * k;
    this.errP += (this.errTP - this.errP) * k;

    const dx = lp.x - me.x, dy = lp.y - (me.y + EYE), dz = lp.z - me.z;
    const h = hyp2(dx, dz);
    let dYaw = h > 0.01 ? Math.atan2(-dx, -dz) : this.yaw;
    let dPitch = Math.atan2(dy, Math.max(h, 0.01));
    dYaw += this.errY; dPitch += this.errP;
    dPitch = clamp(dPitch, -MAX_PITCH, MAX_PITCH);

    const mul = this.dActive ? D.lookMul : 1;
    const maxStep = D.turn * mul * sdt;
    const fr = 1 - Math.exp(-D.turnLambda * sdt);
    const ey = wrapAngle(dYaw - this.yaw), ep = dPitch - this.pitch;
    this.yaw = wrapAngle(this.yaw + clamp(ey * fr, -maxStep, maxStep));
    this.pitch = clamp(this.pitch + clamp(ep * fr, -maxStep, maxStep), -MAX_PITCH, MAX_PITCH);
    this.mis = Math.sqrt(wrapAngle(dYaw - this.yaw) ** 2 + (dPitch - this.pitch) ** 2);
    this.lpDist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  _tryFinishDraw(me, sdt) {
    if (!this.dActive || this.dT < this.dNeed) return;
    const D = this.D;
    const w = this.world;
    const id = this.dId;
    const s = this.sp[id];
    const f = this.frame;
    if (!s) { this.dActive = false; return; }

    // validity of the intent at release time
    if (!this._stillSensible(me, id, s)) { this._abortDraw('sense'); return; }
    const rules = w.rules;
    const ok = w.canCast(this.id, id);
    if (!ok.ok) {
      this.dWait += sdt;
      if ((ok.reason === 'cooldown' || ok.reason === 'gcd' || ok.reason === 'mana') && this.dWait < 0.35) return;
      this._abortDraw('rules');
      return;
    }
    // self-targeted runes need no aim
    const aimed = !(s.kind === 'self' || s.kind === 'shield' || s.kind === 'reflect' || s.kind === 'nova');
    if (aimed) {
      const tol = D.aimTol + (s.kind === 'targetAoe' ? 0.12 : 0) + (s.kind === 'blink' || s.kind === 'wall' ? 0.15 : 0);
      if (this.mis > tol && this.dWait < 0.45) { this.dWait += sdt; return; }
      if (this.mis > tol + 0.15) { this._abortDraw('aim'); return; }
    }
    if (s.kind === 'beam') {
      // the beam locks onto whoever is under the cursor: check on the live picture, not the delayed one
      const q = this.tId !== null ? w.players.get(this.tId) : null;
      if (!q || !q.alive || !this._sees(me, q.x, q.y + CHEST, q.z, q.id)) { this._abortDraw('los'); return; }
      const o = w.staffOrigin(me, this._o);
      const vx = q.x - o.x, vy = q.y + CHEST - o.y, vz = q.z - o.z;
      const vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
      const cp = Math.cos(this.pitch);
      const dot = (vx * -Math.sin(this.yaw) * cp + vy * Math.sin(this.pitch) + vz * -Math.cos(this.yaw) * cp) / vl;
      const lim = Math.cos(Math.max(0.02, num(s.aimAssist, 0.13) - 0.03));
      if (dot < lim) {
        if (this.dWait < 0.4) { this.dWait += sdt; return; }
        this._abortDraw('aim'); return;
      }
    }

    // sloppy drawing: a fizzle instead of a cast
    if (D.fizzle > 0 && this.rng() < D.fizzle && (rules.infiniteMana || me.mana >= PLAYER.FIZZLE_MANA)) {
      f.fizzle = true;
      this._endDraw(false);
      return;
    }

    // aim point along the actual view direction
    const cp = Math.cos(this.pitch);
    const dx = -Math.sin(this.yaw) * cp, dy = Math.sin(this.pitch), dz = -Math.cos(this.yaw) * cp;
    const dist = (s.aim && s.aim.mode === 'self') || s.kind === 'self' || s.kind === 'shield' || s.kind === 'reflect' || s.kind === 'nova'
      ? 10 : Math.max(3, this.lpDist || 10);
    const c = this._cast;
    c.spellId = id;
    c.ax = me.x + dx * dist; c.ay = me.y + EYE + dy * dist; c.az = me.z + dz * dist;
    f.cast = c;
    this._endDraw(true);
  }

  _endDraw(cast) {
    const D = this.D;
    const reactive = this.dReactive;
    this.dActive = false;
    this.dReactive = false;
    if (reactive) this.nextDraw = Math.max(this.nextDraw, this.t + 0.12);
    else this.nextDraw = this.t + this.rng.range(D.castPause[0], D.castPause[1]) * (1 - 0.8 * this.ramp);
    if (!cast) this.nextDraw = Math.max(this.nextDraw, this.t + 0.3);
  }

  _abortDraw(why) {
    this.aborts[why] = (this.aborts[why] || 0) + 1;
    this.dActive = false;
    this.dReactive = false;
    this.nextDraw = Math.max(this.nextDraw, this.t + 0.15);
  }

  _stillSensible(me, id, s) {
    const D = this.D;
    const kind = s.kind;
    const hpf = me.hp / (me.maxHp || 100);
    switch (kind) {
      case 'projectile': case 'hitscan': case 'beam': case 'cone':
        if (this.tId === null || !this.tVis) return false;
        if (kind === 'cone' && this.tDist > 8.5) return false;
        if (kind === 'beam' && this.tDist > num(s.range, 18) - 0.5) return false;
        return true;
      case 'nova': {
        const s2 = this.ps;
        if (!s2) return false;
        const r = num(s.aoeRadius, 7) - 0.5;
        for (let i = 0; i < s2.n; i++) {
          const e = s2.e[i];
          if (!e.alive || e.kind !== 'wizard') continue;
          const q = this.world.players.get(e.id);
          if (!q || !this._enemy(me, q)) continue;
          if (hyp2(q.x - me.x, q.z - me.z) <= r && Math.abs(q.y - me.y) < 3) return true;
        }
        return false;
      }
      case 'targetAoe':
        return this._lookPoint(me, this._pt);
      case 'self':
        return hpf < 0.97 && me.regenT <= 0.3;
      case 'shield': return !(me.shield > 12 && me.shieldT > 0.6);
      case 'reflect': return me.reflectT <= 0;
      case 'blink': return true;
      case 'wall': return this.tId !== null || this.thrId !== 0;
      default: return true;
    }
  }

  // choose a blink direction: away from the enemy, taking the freest of three headings
  _pickBlink(me) {
    const ax = me.x - this.tx, az = me.z - this.tz;
    const l = hyp2(ax, az) || 1;
    const bx = ax / l, bz = az / l;
    let best = -1;
    for (let k = -1; k <= 1; k++) {
      const a = k * 0.9;
      const ca = Math.cos(a), sa = Math.sin(a);
      const dx = bx * ca - bz * sa, dz = bx * sa + bz * ca;
      const r = this.world.raycast(me.x, me.y + 0.9, me.z, dx, 0, dz, 9.5, this.id, this._ray2);
      let free = r.hit && r.kind !== 'player' ? r.dist : 9.5;
      const ex = me.x + dx * free, ez = me.z + dz * free;
      const er = hyp2(ex, ez);
      if (er > ARENA_R - 0.6) free -= (er - (ARENA_R - 0.6));
      // prefer ending behind cover relative to the enemy
      if (this._brokenFrom(ex, ez)) free += 4;
      if (free > best) { best = free; this.blinkX = dx; this.blinkZ = dz; }
    }
    return best > 3.5;
  }

  _brokenFrom(x, z) {
    if (this.tId === null) return false;
    const w = this.world;
    const tx = this.tx, tz = this.tz;
    const dx = x - tx, dy = CHEST - 1.3, dz = z - tz;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 1) return false;
    const r = w.raycast(tx, 1.3, tz, dx, dy, dz, d, this.tId, this._ray2);
    return r.hit && (r.kind === 'collider' || r.kind === 'wall') && r.dist < d - 0.3;
  }

  // nearest cover point that breaks the line from the current target to me
  _findCover(me) {
    if (this.tId === null) return false;
    if (this.t - this.coverSearchT < 0.8) return this.coverOk;
    this.coverSearchT = this.t;
    const tx = this.tx, tz = this.tz;
    this.coverOk = false;
    let bestD = 1e9;
    for (let i = 0; i < COVERS.length; i++) {
      const c = COVERS[i];
      const d0 = hyp2(c.x - me.x, c.z - me.z);
      if (d0 > 17 || d0 < 0.3) continue;
      if (hyp2(c.x - tx, c.z - tz) < 3) continue;
      const ux = c.x - tx, uz = c.z - tz, ul = hyp2(ux, uz) || 1;
      for (let k = 0; k < 2; k++) {
        const off = c.r + PR + 0.55 + k * 0.7;
        const px = c.x + (ux / ul) * off, pz = c.z + (uz / ul) * off;
        if (hyp2(px, pz) > ARENA_R - 1.5) continue;
        if (this._blockedAt(px, pz)) continue;
        const d = hyp2(px - me.x, pz - me.z);
        if (d >= bestD) continue;
        if (!this._brokenFrom(px, pz)) continue;
        bestD = d; this.coverX = px; this.coverZ = pz; this.coverOk = true;
      }
    }
    return this.coverOk;
  }

  // ------------------------------------------------------------------ movement
  _steer(me, sdt) {
    const D = this.D;
    const w = this.world;
    const rng = this.rng;
    let gx = 0, gz = 0, mag = 1;
    let urgent = false;

    // 1. meteor / hazard zones: leave them
    const zones = w.zones;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (z.done || z.t < D.reaction * 0.8) continue;
      const dx = me.x - z.x, dz = me.z - z.z;
      const d = hyp2(dx, dz);
      if (d < z.r + 1.6) {
        const l = d > 0.05 ? d : 1;
        gx += d > 0.05 ? dx / l : 1; gz += d > 0.05 ? dz / l : 0;
        urgent = true;
      }
    }

    // 2. dodge an incoming projectile
    if (this.dodgeT > 0) {
      gx += this.dodgeX * 2.2; gz += this.dodgeZ * 2.2;
      urgent = true;
    }

    // 3. state movement
    if (!urgent) {
      const st = this.st;
      const hasT = this.tId !== null;
      if (st === 'cover' && this.coverOk) {
        const dx = this.coverX - me.x, dz = this.coverZ - me.z;
        const d = hyp2(dx, dz);
        if (d > 0.5) { gx = dx / d; gz = dz / d; mag = clamp(d / 1.5, 0.3, 1); } else mag = 0;
      } else if (hasT && st !== 'search') {
        let px, pz, vis = this.tVis;
        if (vis) { px = this.tx; pz = this.tz; } else if (this.mem.ok) { px = this.mem.x; pz = this.mem.z; } else { px = this.tx; pz = this.tz; }
        const dx = px - me.x, dz = pz - me.z;
        const d = hyp2(dx, dz) || 1;
        const nx = dx / d, nz = dz / d;
        const squeeze = this.ramp * 0.55;
        const dmin = (D.dist[0] + this.pDist * 0.5) * (1 - squeeze), dmax = (D.dist[1] + this.pDist) * (1 - squeeze);
        let radial = 0;
        if (!vis) radial = 1; // go look for them
        else if (d > dmax) radial = clamp((d - dmax) / 3 + 0.3, 0, 1);
        else if (d < dmin) radial = -clamp((dmin - d) / 3 + 0.3, 0, 1);
        // strafing
        this.strafeT -= sdt;
        if (this.strafeT <= 0) {
          this.strafeT = rng.range(D.strafeT[0], D.strafeT[1]);
          if (rng() < 0.7) this.strafeDir = -this.strafeDir;
          this.wanderT = this.strafeT;
          this.wanderA = rng.range(-2.4, 2.4);
          this.wanderM = rng() < 0.3 ? 0 : 1;
        }
        let sx = -nz * this.strafeDir, sz = nx * this.strafeDir;
        let sw = D.strafe;
        if (D.wander) {
          // random walk: heading relative to the enemy, sometimes standing still
          const ca = Math.cos(this.wanderA), sa = Math.sin(this.wanderA);
          sx = nx * ca - nz * sa; sz = nx * sa + nz * ca;
          sw = D.strafe * this.wanderM;
          if (!vis) sw = 0;
        }
        gx = nx * radial + sx * sw;
        gz = nz * radial + sz * sw;
        // while channelling a beam keep still-ish
        if (me.channel) { gx *= 0.4; gz *= 0.4; }
        // occasional hop
        if (D.jump > 0 && vis && this.jumpCool <= 0 && me.onGround && rng() < D.jump * sdt) {
          this.frame.jump = true;
          this.jumpCool = 0.9;
        }
        mag = D.speed;
      } else {
        // search: head for last known position or the middle
        let px = 0, pz = 0;
        if (this.mem.ok && this.t - this.mem.t < 8) { px = this.mem.x; pz = this.mem.z; }
        const dx = px - me.x, dz = pz - me.z;
        const d = hyp2(dx, dz);
        if (d > 2) { gx = dx / d; gz = dz / d; } else { gx = 0; gz = 0; }
        mag = D.speed;
      }
    }

    // 4. obstacle / edge avoidance
    let l = hyp2(gx, gz);
    if (l > 0.001) { gx /= l; gz /= l; } else { gx = 0; gz = 0; }
    let ax = 0, az = 0;
    for (let i = 0; i < OBST.length; i++) {
      const o = OBST[i];
      const ox = me.x - o.x, oz = me.z - o.z;
      const rr = o.r + PR + KEEP;
      if (ox > rr || ox < -rr || oz > rr || oz < -rr) continue;
      const d = hyp2(ox, oz);
      if (d >= rr) continue;
      const clear = Math.max(0, d - o.r - PR);
      const wgt = (KEEP - clear) / KEEP;
      const nx = ox / (d || 1), nz = oz / (d || 1);
      ax += nx * wgt * 1.4; az += nz * wgt * 1.4;
      // slide around: tangent on the side we are already heading
      if (gx * -nx + gz * -nz > 0.05) {
        const tx0 = -nz, tz0 = nx;
        const sgn = gx * tx0 + gz * tz0 >= 0 ? 1 : -1;
        ax += tx0 * sgn * wgt * 1.6; az += tz0 * sgn * wgt * 1.6;
      }
    }
    const walls = w.walls;
    for (let i = 0; i < walls.length; i++) {
      const wl = walls[i];
      if (!(wl.hp > 0)) continue;
      const cs = Math.cos(wl.rot), sn = Math.sin(wl.rot);
      // box local axes: X=(cos,-sin), Z=(sin,cos)
      const ex = me.x - wl.x, ez = me.z - wl.z;
      const lx = ex * cs - ez * sn, lz = ex * sn + ez * cs;
      const fx = lx - clamp(lx, -wl.hw, wl.hw), fz = lz - clamp(lz, -wl.hd, wl.hd);
      const d = hyp2(fx, fz);
      if (d >= KEEP + PR) continue;
      const wgt = (KEEP + PR - d) / (KEEP + PR);
      // push out along the wall's local normal, converted back to world space
      let nxl = fx, nzl = fz;
      if (d < 1e-4) { nxl = 0; nzl = lz >= 0 ? 1 : -1; }
      const nl = hyp2(nxl, nzl) || 1; nxl /= nl; nzl /= nl;
      const nx = nxl * cs + nzl * sn, nz = -nxl * sn + nzl * cs;
      ax += nx * wgt * 1.4; az += nz * wgt * 1.4;
      if (gx * -nx + gz * -nz > 0.05) {
        const tx0 = -nz, tz0 = nx;
        const sgn = gx * tx0 + gz * tz0 >= 0 ? 1 : -1;
        ax += tx0 * sgn * wgt * 1.6; az += tz0 * sgn * wgt * 1.6;
      }
    }
    const rm = hyp2(me.x, me.z);
    if (rm > SOFT_R - 2) {
      const wgt = clamp((rm - (SOFT_R - 2)) / 3, 0, 1.5);
      ax -= (me.x / rm) * wgt * 2; az -= (me.z / rm) * wgt * 2;
    }
    gx += ax; gz += az;

    // 5. stuck recovery
    this.stuckT += sdt;
    if (this.stuckT >= 0.6) {
      const moved = hyp2(me.x - this.stuckX, me.z - this.stuckZ);
      if (moved < 0.5 * mag && l > 0.001 && mag > 0.2 && this.unstickT <= 0) {
        this.unstickT = 0.7;
        this.unstickDir = rng() < 0.5 ? -1 : 1;
      }
      this.stuckT = 0; this.stuckX = me.x; this.stuckZ = me.z;
    }
    if (this.unstickT > 0) {
      this.unstickT -= sdt;
      const tx0 = -gz, tz0 = gx;
      gx = tx0 * this.unstickDir + gx * 0.2; gz = tz0 * this.unstickDir + gz * 0.2;
    }

    l = hyp2(gx, gz);
    if (l > 1) { gx /= l; gz /= l; l = 1; }
    const m = urgent ? 1 : mag;
    this.mx = l > 0.001 ? gx * m : 0;
    this.mz = l > 0.001 ? gz * m : 0;
  }
}

