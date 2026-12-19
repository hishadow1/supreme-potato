// RUNE DUEL bot AI. A BotBrain only *reads* the World (positions, projectiles, canCast, raycast) and produces
// InputFrames; the caller feeds them through world.setInput(id, frame). Bots therefore obey exactly the same
// mana, cooldown, global cooldown and spell rules as human players. See ARCHITECTURE.md §6.

import { PLAYER } from './constants.js';
import { clamp, wrapAngle, makeRng } from './math.js';
import { ARENA, COLLIDERS } from './arena-layout.js';
import { SPELL_BY_ID } from './spells.js';
import { createInputFrame } from './sim.js';

const ALL_SPELLS = ['fireball', 'heal', 'shield', 'icewall', 'lightning', 'blink', 'meteor', 'lifedrain', 'poisonnova', 'windpush', 'mirror'];

// Parameter objects. reaction: seconds before reacting to anything new; aimError: radians of aim noise;
// lead: 0..1 fraction of target motion predicted; castInterval: [min,max] s between offensive casts;
// dodge / shieldReact: chance to dodge / block a threatening projectile; healAt: hp fraction that triggers Heal;
// manaReserve: mana kept back for defence; turnRate: rad/s look speed; moveScale: analog stick magnitude.
export const DIFFICULTY = Object.freeze({
  tutorial: Object.freeze({
    name: 'tutorial', reaction: 1.1, aimError: 0.13, lead: 0, castInterval: Object.freeze([3.2, 4.8]),
    spells: Object.freeze(['fireball']), dodge: 0, shieldReact: 0, healAt: 0, cover: false, manaReserve: 0,
    turnRate: 2.5, moveScale: 0.45, strafe: 0.4, preferredRange: 13, jump: 0, aimTolerance: 0.25,
  }),
  easy: Object.freeze({
    name: 'easy', reaction: 0.65, aimError: 0.075, lead: 0.35, castInterval: Object.freeze([1.5, 2.6]),
    spells: Object.freeze(['fireball', 'heal', 'shield']), dodge: 0.15, shieldReact: 0.2, healAt: 0.3, cover: false, manaReserve: 0,
    turnRate: 4.5, moveScale: 0.75, strafe: 0.6, preferredRange: 14, jump: 0.05, aimTolerance: 0.3,
  }),
  medium: Object.freeze({
    name: 'medium', reaction: 0.38, aimError: 0.04, lead: 0.7, castInterval: Object.freeze([0.8, 1.5]),
    spells: Object.freeze(['fireball', 'heal', 'shield', 'lightning', 'icewall', 'windpush', 'blink']),
    dodge: 0.45, shieldReact: 0.45, healAt: 0.4, cover: true, manaReserve: 10,
    turnRate: 8, moveScale: 1, strafe: 0.85, preferredRange: 13, jump: 0.15, aimTolerance: 0.3,
  }),
  hard: Object.freeze({
    name: 'hard', reaction: 0.16, aimError: 0.012, lead: 1, castInterval: Object.freeze([0.35, 0.75]),
    spells: Object.freeze(ALL_SPELLS), dodge: 0.85, shieldReact: 0.85, healAt: 0.5, cover: true, manaReserve: 18,
    turnRate: 14, moveScale: 1, strafe: 1, preferredRange: 12, jump: 0.3, aimTolerance: 0.35,
  }),
});

const CHEST = PLAYER.CHEST;
const COVER = COLLIDERS.filter((c) => c.h >= 1.4).map((c) => ({ x: c.x, z: c.z, r: c.type === 'cyl' ? c.r : Math.max(c.hw, c.hd) }));

export class BotBrain {
  constructor(world, playerId, difficulty = 'medium', seed = 1) {
    this.world = world;
    this.id = playerId;
    this.diffName = DIFFICULTY[difficulty] ? difficulty : 'medium';
    this.d = DIFFICULTY[this.diffName];
    this.seed = seed >>> 0;
    this.allowed = new Set(this.d.spells);
    this.frame = createInputFrame();
    this._cast = { spellId: '', ax: 0, ay: 0, az: 0 };
    this._o = { x: 0, y: 0, z: 0 };
    this._hit = { hit: false, dist: 0, x: 0, y: 0, z: 0, playerId: null, kind: 'none' };
    this._aim = { x: 0, y: 0, z: 0 };
    this._threat = { active: false, id: -1, tc: 0, vx: 0, vz: 0, px: 0, pz: 0 };
    this.reset();
  }

  reset() {
    this.rng = makeRng(this.seed || 1);
    this.time = 0;
    this.targetId = null;
    this.thinkT = 0;
    this.castT = this._range(this.d.castInterval) + this.d.reaction;
    this.strafeDir = this.rng() < 0.5 ? -1 : 1;
    this.strafeT = 1 + this.rng() * 2;
    this.errYaw = 0; this.errPitch = 0;
    this.threatId = -1; this.threatSeen = 0; this.threatAction = 'none';
    this.stuckT = 0; this.lastX = NaN; this.lastZ = NaN;
    this.wantJump = false;
    const f = this.frame;
    f.seq = 0; f.moveX = 0; f.moveZ = 0; f.jump = false; f.cast = null; f.fizzle = false;
    const me = this.world.players.get(this.id);
    if (me) { f.yaw = me.yaw; f.pitch = me.pitch; }
  }

  _range(r) { return r[0] + (r[1] - r[0]) * this.rng(); }

  _can(id) { return this.allowed.has(id) && this.world.canCast(this.id, id).ok; }

  update(dt) {
    const w = this.world, d = this.d, f = this.frame;
    f.seq++;
    f.jump = false; f.cast = null; f.fizzle = false;
    const me = w.players.get(this.id);
    if (!me || !me.alive) { f.moveX = 0; f.moveZ = 0; return f; }
    if (!(dt > 0)) dt = 1 / 30;
    this.time += dt;
    const st = w.match.state;
    if (st === 'countdown' || st === 'roundEnd' || st === 'matchEnd') {
      f.moveX = 0; f.moveZ = 0;
      this.castT = Math.max(this.castT, d.reaction);
      return f;
    }

    // ---- perception ---------------------------------------------------------------------------
    this.thinkT -= dt;
    if (this.thinkT <= 0) {
      this.thinkT = d.reaction * (0.7 + 0.6 * this.rng());
      this.targetId = this._pickTarget(me);
      this.errYaw = (this.rng() * 2 - 1) * d.aimError;
      this.errPitch = (this.rng() * 2 - 1) * d.aimError * 0.6;
    }
    let target = this.targetId != null ? w.players.get(this.targetId) : null;
    if (target && !target.alive) { target = null; this.targetId = null; this.thinkT = Math.min(this.thinkT, d.reaction * 0.5); }
    const threat = this._scanThreat(me, dt);
    const hpFrac = me.hp / me.maxHp;

    // ---- look ---------------------------------------------------------------------------------
    let dist = Infinity, visible = false;
    let desiredYaw = me.yaw, desiredPitch = 0;
    if (target) {
      dist = Math.hypot(target.x - me.x, target.z - me.z);
      visible = w.hasLineOfSight(me, target);
      const ex = me.x, ey = me.y + PLAYER.EYE, ez = me.z;
      const tx = target.x - ex, ty = target.y + CHEST - ey, tz = target.z - ez;
      desiredYaw = Math.atan2(-tx, -tz);
      desiredPitch = Math.atan2(ty, Math.hypot(tx, tz));
    }
    const maxTurn = d.turnRate * dt;
    f.yaw = wrapAngle(f.yaw + clamp(wrapAngle(desiredYaw - f.yaw), -maxTurn, maxTurn));
    f.pitch += clamp(desiredPitch - f.pitch, -maxTurn, maxTurn);
    const facing = Math.abs(wrapAngle(desiredYaw - f.yaw)) < d.aimTolerance;

    // ---- decide a cast ------------------------------------------------------------------------
    this.castT -= dt;
    let casted = false;
    // defence first: block / reflect / blow away an imminent projectile
    if (threat.active && this.threatSeen >= d.reaction * 0.6 && this.threatAction === 'block' && threat.tc < 0.5) {
      if (this._can('mirror') && this.rng() < 0.6) casted = this._castSelf(me, 'mirror');
      else if (this._can('shield') && me.shield <= 0) casted = this._castSelf(me, 'shield');
      else if (this._can('windpush') && threat.tc < 0.35) casted = this._castAimed(me, 'windpush', threat.px, me.y + CHEST, threat.pz);
      if (casted) this.threatAction = 'done';
    }
    // escape an incoming meteor
    const meteor = this._meteorDanger(me);
    if (!casted && meteor && this._can('blink') && meteor.left < 0.6) {
      const ax = me.x + (me.x - meteor.x) * 3, az = me.z + (me.z - meteor.z) * 3;
      casted = this._castAimed(me, 'blink', ax, me.y + 1, az);
    }
    // a draining beam on us: blow the caster away
    if (!casted && this.allowed.has('windpush')) {
      const drainer = this._drainedBy(me);
      if (drainer && Math.hypot(drainer.x - me.x, drainer.z - me.z) < SPELL_BY_ID.windpush.range && this._can('windpush')) {
        casted = this._castAimed(me, 'windpush', drainer.x, drainer.y + CHEST, drainer.z);
      }
    }
    // heal when low
    if (!casted && d.healAt > 0 && hpFrac < d.healAt && me.regenT <= 0 && this._can('heal')) casted = this._castSelf(me, 'heal');
    // wall off a visible attacker when hurt
    if (!casted && hpFrac < 0.45 && target && visible && dist > 5 && this._can('icewall') && this.rng() < 0.5 * dt * 10) {
      const k = Math.min(4, dist * 0.4) / dist;
      casted = this._castAimed(me, 'icewall', me.x + (target.x - me.x) * k, 0, me.z + (target.z - me.z) * k);
    }
    // offence
    if (!casted && target && visible && facing && this.castT <= 0) {
      const spell = this._chooseAttack(me, target, dist, hpFrac);
      if (spell) {
        this._aimAt(me, target, spell);
        casted = this._castAimed(me, spell, this._aim.x, this._aim.y, this._aim.z);
        this.castT = this._range(d.castInterval);
      }
    }

    // ---- movement -----------------------------------------------------------------------------
    let mx = 0, mz = 0; // desired world direction
    if (meteor) {
      const ax = me.x - meteor.x, az = me.z - meteor.z, l = Math.hypot(ax, az) || 1;
      mx = ax / l; mz = az / l;
    } else if (threat.active && this.threatAction === 'dodge' && this.threatSeen >= d.reaction * 0.6) {
      // sidestep perpendicular to the projectile, toward the side we're already on
      const vl = Math.hypot(threat.vx, threat.vz) || 1;
      let px = -threat.vz / vl, pz = threat.vx / vl;
      const side = (me.x - threat.px) * px + (me.z - threat.pz) * pz;
      if (side < 0) { px = -px; pz = -pz; }
      mx = px; mz = pz;
      if (this.rng() < d.jump * dt * 4) this.wantJump = true;
    } else if (target) {
      const tx = target.x - me.x, tz = target.z - me.z;
      const l = Math.hypot(tx, tz) || 1;
      const rx = tx / l, rz = tz / l;
      const lowHp = hpFrac < d.healAt + 0.15 && !this._can('heal');
      if (d.cover && lowHp && visible) {
        const c = this._coverPoint(me, target);
        if (c) { const cx = c.x - me.x, cz = c.z - me.z, cl = Math.hypot(cx, cz) || 1; mx = cx / cl; mz = cz / cl; }
      }
      if (mx === 0 && mz === 0) {
        if (!visible) {
          // regain sight: approach with a sideways bias around the obstacle
          mx = rx * 0.7 - rz * 0.7 * this.strafeDir; mz = rz * 0.7 + rx * 0.7 * this.strafeDir;
        } else {
          const radial = clamp((dist - d.preferredRange) / 6, -1, 1);
          mx = rx * radial + (-rz) * this.strafeDir * d.strafe;
          mz = rz * radial + rx * this.strafeDir * d.strafe;
        }
      }
    } else {
      // no enemies: drift toward the centre
      const l = Math.hypot(me.x, me.z);
      if (l > 6) { mx = -me.x / l; mz = -me.z / l; }
    }
    // stay off the rim
    const r = Math.hypot(me.x, me.z);
    if (r > ARENA.PLAYABLE_RADIUS - 4) { mx -= me.x / r * 1.2; mz -= me.z / r * 1.2; }
    // steer around obstacles directly ahead
    let ml = Math.hypot(mx, mz);
    if (ml > 1e-3) {
      mx /= ml; mz /= ml;
      if (!w.isPositionFree(me.x + mx * 1.1, me.y, me.z + mz * 1.1)) {
        const s = this.strafeDir;
        const c = Math.cos(1.1 * s), sn = Math.sin(1.1 * s);
        const nx = mx * c - mz * sn, nz = mx * sn + mz * c;
        mx = nx; mz = nz;
      }
    }
    // strafe flips and unsticking
    this.strafeT -= dt;
    if (this.strafeT <= 0) { this.strafeT = 0.8 + this.rng() * 2.2; if (this.rng() < 0.6) this.strafeDir = -this.strafeDir; }
    if (Number.isFinite(this.lastX) && ml > 1e-3) {
      const moved = Math.hypot(me.x - this.lastX, me.z - this.lastZ);
      this.stuckT = moved < PLAYER.MOVE_SPEED * dt * 0.15 ? this.stuckT + dt : 0;
      if (this.stuckT > 0.5) { this.strafeDir = -this.strafeDir; this.stuckT = 0; this.wantJump = true; }
    }
    this.lastX = me.x; this.lastZ = me.z;

    // world direction -> local stick using the look yaw (forward (-sin,-cos), right (cos,-sin))
    const sy = Math.sin(f.yaw), cy = Math.cos(f.yaw);
    ml = Math.hypot(mx, mz);
    const scale = ml > 1e-3 ? d.moveScale / Math.max(1, ml) : 0;
    f.moveZ = clamp((-sy * mx - cy * mz) * scale, -1, 1);
    f.moveX = clamp((cy * mx - sy * mz) * scale, -1, 1);
    if (this.wantJump && me.onGround) { f.jump = true; this.wantJump = false; }
    return f;
  }

  // ---- helpers ----------------------------------------------------------------------------------
  _pickTarget(me) {
    const w = this.world;
    let best = null, bestScore = Infinity;
    for (const q of w.players.values()) {
      if (!q.alive || !w.areEnemies(me, q)) continue;
      let score = Math.hypot(q.x - me.x, q.z - me.z);
      if (q.kind === 'dummy') score += 60;            // wizards first
      if (q.id === this.targetId) score -= 4;          // sticky
      if (!w.hasLineOfSight(me, q)) score += 8;
      score += (q.hp / q.maxHp) * 4;                   // finish the wounded
      if (score < bestScore) { bestScore = score; best = q; }
    }
    return best ? best.id : null;
  }

  _scanThreat(me, dt) {
    const w = this.world, th = this._threat;
    th.active = false; th.tc = Infinity;
    const cx = me.x, cy = me.y + CHEST, cz = me.z;
    for (let i = 0; i < w.projectiles.length; i++) {
      const pr = w.projectiles[i];
      if (pr.ownerId === me.id) continue;
      const owner = w.players.get(pr.ownerId);
      if (owner && !w.areEnemies(owner, me) && !w.rules.friendlyFire) continue;
      const v2 = pr.vx * pr.vx + pr.vy * pr.vy + pr.vz * pr.vz;
      if (v2 < 1e-6) continue;
      const rx = cx - pr.x, ry = cy - pr.y, rz = cz - pr.z;
      const tc = (rx * pr.vx + ry * pr.vy + rz * pr.vz) / v2;
      if (tc < 0 || tc > 1.2 || tc >= th.tc) continue;
      const mx = rx - pr.vx * tc, my = ry - pr.vy * tc, mz = rz - pr.vz * tc;
      if (mx * mx + my * my + mz * mz > 1.3 * 1.3) continue;
      th.active = true; th.id = pr.id; th.tc = tc; th.vx = pr.vx; th.vz = pr.vz; th.px = pr.x; th.pz = pr.z;
    }
    if (!th.active) { this.threatId = -1; this.threatSeen = 0; this.threatAction = 'none'; return th; }
    if (th.id !== this.threatId) {
      this.threatId = th.id; this.threatSeen = 0;
      const roll = this.rng();
      this.threatAction = roll < this.d.shieldReact * 0.5 ? 'block' : roll < this.d.dodge ? 'dodge' : 'none';
    } else this.threatSeen += dt;
    return th;
  }

  _meteorDanger(me) {
    const w = this.world;
    for (let i = 0; i < w.zones.length; i++) {
      const z = w.zones[i];
      if (z.kind !== 'meteor' || z.ownerId === me.id) continue;
      const owner = w.players.get(z.ownerId);
      if (owner && !w.areEnemies(owner, me)) continue;
      const dx = me.x - z.x, dz = me.z - z.z;
      if (dx * dx + dz * dz > (z.r + 1) * (z.r + 1)) continue;
      // reaction time applies to noticing the warning circle
      if (z.t < this.d.reaction) continue;
      return { x: z.x, z: z.z, left: z.delay - z.t };
    }
    return null;
  }

  _drainedBy(me) {
    const w = this.world;
    for (let i = 0; i < w.beams.length; i++) {
      const b = w.beams[i];
      if (b.targetId === me.id) { const o = w.players.get(b.ownerId); if (o && o.alive) return o; }
    }
    return null;
  }

  _coverPoint(me, target) {
    let best = null, bd = Infinity;
    for (let i = 0; i < COVER.length; i++) {
      const c = COVER[i];
      const d = Math.hypot(c.x - me.x, c.z - me.z);
      if (d > 12 || d >= bd) continue;
      bd = d; best = c;
    }
    if (!best) return null;
    const ax = best.x - target.x, az = best.z - target.z, l = Math.hypot(ax, az) || 1;
    const off = best.r + PLAYER.RADIUS + 0.6;
    const o = this._o;
    o.x = best.x + ax / l * off; o.z = best.z + az / l * off;
    return o;
  }

  _chooseAttack(me, target, dist, hpFrac) {
    const d = this.d, r = this.rng();
    const reserve = d.manaReserve;
    const ok = (id) => this._can(id) && me.mana - SPELL_BY_ID[id].manaCost >= (id === 'fireball' ? reserve * 0.5 : reserve);
    const tSpeed = Math.hypot(target.vx, target.vz);
    if (dist < 5.5 && ok('poisonnova') && r < 0.6) return 'poisonnova';
    if (dist < 6 && ok('windpush') && r < 0.5) return 'windpush';
    if (hpFrac < 0.75 && dist < SPELL_BY_ID.lifedrain.range * 0.75 && ok('lifedrain') && r < 0.6) return 'lifedrain';
    if (dist < 28 && (tSpeed < 2 || target.slowT > 0 || target.channel) && ok('meteor')) return 'meteor';
    if (dist < SPELL_BY_ID.lightning.range * 0.9 && ok('lightning') && (r < 0.55 || target.shield <= 0)) return 'lightning';
    if (dist < 40 && ok('fireball')) return 'fireball';
    // blink to reposition when everything else is down and we are far
    if (dist > 22 && ok('blink') && r < 0.3) return 'blink';
    return null;
  }

  // Aim point for an attack: chest (or feet for ground spells) with lead and per-think aim noise.
  _aimAt(me, target, spellId) {
    const w = this.world, sp = SPELL_BY_ID[spellId], a = this._aim;
    const o = w.staffOrigin(me, this._o);
    let px = target.x, pz = target.z;
    const py = spellId === 'meteor' ? target.y : target.y + CHEST;
    let speed = 0;
    if (sp.kind === 'projectile') speed = sp.speed;
    if (sp.kind === 'targetAoe') {
      // meteors land after a delay: predict where the target will be
      px += target.vx * sp.delay * this.d.lead;
      pz += target.vz * sp.delay * this.d.lead;
    } else if (speed > 0) {
      for (let k = 0; k < 2; k++) {
        const tof = Math.hypot(px - o.x, py - o.y, pz - o.z) / speed;
        px = target.x + target.vx * tof * this.d.lead;
        pz = target.z + target.vz * tof * this.d.lead;
      }
    }
    const dx = px - o.x, dz = pz - o.z, dist = Math.hypot(dx, dz) || 1;
    // lateral + vertical noise proportional to distance
    const rx = dz / dist, rz = -dx / dist;
    a.x = px + rx * this.errYaw * dist;
    a.z = pz + rz * this.errYaw * dist;
    a.y = py + this.errPitch * dist * (sp.kind === 'targetAoe' ? 0 : 1);
    if (spellId === 'blink') { a.x = me.x + (target.x - me.x) * 0.5; a.y = me.y + 1; a.z = me.z + (target.z - me.z) * 0.5; }
    return a;
  }

  _castSelf(me, spellId) { return this._castAimed(me, spellId, me.x - Math.sin(me.yaw) * 5, me.y + PLAYER.EYE, me.z - Math.cos(me.yaw) * 5); }

  _castAimed(me, spellId, ax, ay, az) {
    if (!this._can(spellId)) return false;
    const c = this._cast;
    c.spellId = spellId; c.ax = ax; c.ay = ay; c.az = az;
    this.frame.cast = c;
    return true;
  }
}
