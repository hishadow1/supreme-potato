// Minimal fake simulation for the VFX sandbox: produces the exact sim events / world shapes of ARCHITECTURE §5
// so Vfx can be exercised without shared/sim.js. Not gameplay-accurate.
const CHEST = 1.15, EYE = 1.6;

export function makePlayer(id, x, z, yaw = 0, extra = {}) {
  return {
    id, name: id, team: -1, kind: 'wizard', isBot: false, colorIndex: 0, x, y: 0, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, onGround: true,
    hp: 100, maxHp: 100, mana: 100, maxMana: 100, alive: true, respawnT: 0, cooldowns: {}, gcd: 0, shield: 0, shieldT: 0, reflectT: 0,
    burnT: 0, burnDps: 0, poisonT: 0, poisonDps: 0, regenT: 0, regenHps: 0, slowT: 0, slowFactor: 1, channel: null, ...extra,
  };
}

export class FakeSim {
  constructor(bus) {
    this.bus = bus;
    this.world = { time: 0, players: new Map(), projectiles: [], walls: [], zones: [], beams: [] };
    this.nextId = 1;
    this.timers = [];
  }
  emit(ev) { this.bus.emit('sim', ev); }
  /** Sim-time timer (deterministic under the manual stepper). */
  later(sec, fn) { this.timers.push({ t: sec, fn }); }
  p(id) { return this.world.players.get(id); }
  tip(p, out) { // staff tip: right/up/forward of the eye
    const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw), rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw);
    out.x = p.x + fx * 0.55 + rx * 0.32; out.y = p.y + EYE - 0.3; out.z = p.z + fz * 0.55 + rz * 0.32; return out;
  }
  _chest(p) { return { x: p.x, y: p.y + CHEST, z: p.z }; }

  fireball(owner, target, reflectedFrom = null) {
    const o = this.p(owner), t = this.p(target), tip = this.tip(o, {});
    const c = this._chest(t); const dx = c.x - tip.x, dy = c.y - tip.y, dz = c.z - tip.z, l = Math.hypot(dx, dy, dz), sp = 34;
    const pr = { id: this.nextId++, spellId: 'fireball', ownerId: owner, team: -1, x: tip.x, y: tip.y, z: tip.z, vx: dx / l * sp, vy: dy / l * sp, vz: dz / l * sp, r: 0.35, t: 0, life: 2.2, reflected: false };
    this.world.projectiles.push(pr);
    this.emit({ type: 'cast', pid: owner, spellId: 'fireball', x: tip.x, y: tip.y, z: tip.z, ax: c.x, ay: c.y, az: c.z });
    this.emit({ type: 'proj', id: pr.id, spellId: 'fireball', ownerId: owner, x: pr.x, y: pr.y, z: pr.z, vx: pr.vx, vy: pr.vy, vz: pr.vz });
    return pr;
  }

  cast(spellId, owner = 'p1', target = 'p2') {
    const o = this.p(owner), t = this.p(target), w = this.world;
    const tip = this.tip(o, {}), c = this._chest(t);
    const ce = (extra) => this.emit({ type: 'cast', pid: owner, spellId, x: tip.x, y: tip.y, z: tip.z, ax: c.x, ay: c.y, az: c.z, ...extra });
    switch (spellId) {
      case 'fireball': this.fireball(owner, target); break;
      case 'heal':
        ce(); o.regenT = 1.5; o.hp = 70; this.emit({ type: 'heal', targetId: owner, sourceId: owner, spellId: 'heal', amount: 0, hp: o.hp, hot: false });
        this._hot = { id: owner, t: 0 }; break;
      case 'shield':
        ce(); o.shield = 40; o.shieldT = 3.2; this.emit({ type: 'shieldUp', pid: owner, absorb: 40, duration: 3 });
        break;
      case 'icewall': {
        ce(); const f = { x: -Math.sin(o.yaw), z: -Math.cos(o.yaw) }; const x = o.x + f.x * 4, z = o.z + f.z * 4;
        const wl = { id: this.nextId++, ownerId: owner, x, z, rot: o.yaw, hw: 2.4, hd: 0.3, h: 2.6, hp: 100, t: 0, life: 6 };
        w.walls.push(wl); this.emit({ type: 'wallUp', id: wl.id, ownerId: owner, x, z, rot: wl.rot, hw: wl.hw, hd: wl.hd, h: wl.h, life: wl.life });
        break;
      }
      case 'lightning':
        ce(); t.slowT = 2.5; this.emit({ type: 'lightning', pid: owner, targetId: target, x: tip.x, y: tip.y, z: tip.z, tx: c.x, ty: c.y, tz: c.z });
        this.emit({ type: 'damage', targetId: target, sourceId: owner, spellId: 'lightning', amount: 18, absorbed: 0, hp: t.hp, x: c.x, y: c.y, z: c.z, dot: false });
        break;
      case 'blink': {
        ce(); const f = { x: -Math.sin(o.yaw), z: -Math.cos(o.yaw) }; const fx = o.x, fz = o.z, nx = o.x + f.x * 9, nz = o.z + f.z * 9;
        o.x = nx; o.z = nz; this.emit({ type: 'blink', pid: owner, fx, fy: 0, fz, tx: nx, ty: 0, tz: nz });
        this.later(2.6, () => { o.x = fx; o.z = fz; }); break;
      }
      case 'meteor': {
        ce(); const z = { id: this.nextId++, kind: 'meteor', ownerId: owner, x: t.x, z: t.z, r: 4, t: 0, delay: 1.7, life: 1.7 };
        w.zones.push(z); this.emit({ type: 'meteorWarn', id: z.id, ownerId: owner, x: z.x, z: z.z, r: z.r, delay: z.delay }); break;
      }
      case 'lifedrain': {
        ce(); const b = { id: this.nextId++, spellId: 'lifedrain', ownerId: owner, targetId: target, t: 0, life: 3.2 };
        w.beams.push(b); o.channel = { spellId: 'lifedrain', targetId: target, t: 0 };
        this.emit({ type: 'beamStart', id: b.id, pid: owner, targetId: target, spellId: 'lifedrain' }); break;
      }
      case 'poisonnova': {
        ce(); this.emit({ type: 'nova', pid: owner, spellId: 'poisonnova', x: o.x, y: o.y + CHEST, z: o.z, r: 6 });
        t.poisonT = 4; w.zones.push({ id: this.nextId++, kind: 'poison', ownerId: owner, x: o.x, z: o.z, r: 5, t: 0, delay: 0, life: 4 }); break;
      }
      case 'windpush': {
        ce(); const f = { x: c.x - o.x, z: c.z - o.z }; const l = Math.hypot(f.x, f.z) || 1;
        this.emit({ type: 'gust', pid: owner, x: tip.x, y: tip.y, z: tip.z, dx: f.x / l, dz: f.z / l, range: 8, angle: 1.0 });
        this.emit({ type: 'knockback', pid: target, sourceId: owner, vx: f.x / l * 9, vy: 3, vz: f.z / l * 9 }); break;
      }
      case 'mirror':
        ce(); o.reflectT = 3.4; this.emit({ type: 'reflectUp', pid: owner, duration: 3.4 });
        this._mirrorShot = { t: 0.9, by: target, at: owner }; break;
      default: ce();
    }
  }

  burn(id) { const p = this.p(id); p.burnT = 3; }

  step(dt) {
    const w = this.world; w.time += dt;
    for (let i = this.timers.length - 1; i >= 0; i--) { const tm = this.timers[i]; tm.t -= dt; if (tm.t <= 0) { this.timers.splice(i, 1); tm.fn(); } }
    // projectiles
    for (let i = w.projectiles.length - 1; i >= 0; i--) {
      const p = w.projectiles[i]; p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      let end = null, hitPlayer = null;
      for (const pl of w.players.values()) {
        if (!pl.alive || pl.id === p.ownerId) continue;
        if (Math.hypot(pl.x - p.x, pl.y + CHEST - p.y, pl.z - p.z) < 0.85) { hitPlayer = pl; break; }
      }
      if (hitPlayer) {
        if (hitPlayer.reflectT > 0 && !p.reflected) {
          p.reflected = true; this.emit({ type: 'reflect', pid: hitPlayer.id, projId: p.id, spellId: p.spellId, x: p.x, y: p.y, z: p.z });
          const o = this.p(p.ownerId); const c = this._chest(o); const dx = c.x - p.x, dy = c.y - p.y, dz = c.z - p.z, l = Math.hypot(dx, dy, dz), sp = 34;
          p.vx = dx / l * sp; p.vy = dy / l * sp; p.vz = dz / l * sp; p.ownerId = hitPlayer.id; continue;
        }
        if (hitPlayer.shieldT > 0) {
          hitPlayer.shield -= 25; this.emit({ type: 'shieldHit', pid: hitPlayer.id, amount: 25, x: p.x, y: p.y, z: p.z });
          end = 'shield';
          if (hitPlayer.shield <= 0) { hitPlayer.shieldT = 0; this.emit({ type: 'shieldDown', pid: hitPlayer.id, broken: true }); }
        } else {
          end = 'hit';
          this.emit({ type: 'damage', targetId: hitPlayer.id, sourceId: p.ownerId, spellId: p.spellId, amount: 20, absorbed: 0, hp: hitPlayer.hp - 20, x: p.x, y: p.y, z: p.z, dot: false });
          hitPlayer.hp -= 20; hitPlayer.burnT = 3;
        }
      }
      if (!end) for (const wl of w.walls) {
        const dx = p.x - wl.x, dz = p.z - wl.z, c = Math.cos(wl.rot), s = Math.sin(wl.rot);
        const lx = dx * c - dz * s, lz = dx * s + dz * c;
        if (Math.abs(lx) < wl.hw && Math.abs(lz) < wl.hd + 0.3 && p.y < wl.h) { end = 'wall'; wl.hp -= 30; this.emit({ type: 'wallHit', id: wl.id, x: p.x, y: p.y, z: p.z, amount: 30 }); if (wl.hp <= 0) { wl.t = 1e9; } break; }
      }
      if (!end && p.y < 0.05) end = 'floor';
      if (!end && p.t > p.life) end = 'expire';
      if (end) { w.projectiles.splice(i, 1); this.emit({ type: 'projEnd', id: p.id, spellId: p.spellId, ownerId: p.ownerId, x: p.x, y: p.y, z: p.z, reason: end, targetId: hitPlayer ? hitPlayer.id : null }); }
    }
    // walls
    for (let i = w.walls.length - 1; i >= 0; i--) {
      const wl = w.walls[i]; wl.t += dt;
      if (wl.t > wl.life) { w.walls.splice(i, 1); this.emit({ type: 'wallDown', id: wl.id, broken: wl.hp <= 0 }); }
    }
    // zones
    for (let i = w.zones.length - 1; i >= 0; i--) {
      const z = w.zones[i]; z.t += dt;
      if (z.kind === 'meteor' && z.t >= z.delay) { w.zones.splice(i, 1); this.emit({ type: 'meteorImpact', id: z.id, ownerId: z.ownerId, x: z.x, z: z.z, r: z.r }); this.emit({ type: 'explode', spellId: 'meteor', ownerId: z.ownerId, x: z.x, y: 0.2, z: z.z, r: z.r }); }
      else if (z.kind === 'poison' && z.t >= z.life) w.zones.splice(i, 1);
    }
    for (let i = w.beams.length - 1; i >= 0; i--) {
      const b = w.beams[i]; b.t += dt;
      if (b.t > b.life) { w.beams.splice(i, 1); this.emit({ type: 'beamEnd', id: b.id }); const o = this.p(b.ownerId); if (o) o.channel = null; }
    }
    for (const pl of w.players.values()) {
      pl.shieldT = Math.max(0, pl.shieldT - dt); if (pl.shieldT === 0) pl.shield = 0;
      pl.reflectT = Math.max(0, pl.reflectT - dt);
      if (pl.burnT > 0 && (pl.burnT -= dt) <= 0) pl.burnT = 0;
      pl.poisonT = Math.max(0, pl.poisonT - dt); pl.slowT = Math.max(0, pl.slowT - dt);
      if (pl.regenT > 0) { pl.regenT = Math.max(0, pl.regenT - dt); }
    }
    if (this._hot) { this._hot.t += dt; if (this._hot.t > 0.5 && this._hot.t < 1.6) { this._hot.n = (this._hot.n || 0) + dt; if (this._hot.n > 0.5) { this._hot.n = 0; this.emit({ type: 'heal', targetId: this._hot.id, sourceId: this._hot.id, spellId: 'heal', amount: 10, hp: 80, hot: true }); } } }
    if (this._mirrorShot) { this._mirrorShot.t -= dt; if (this._mirrorShot.t <= 0) { const s = this._mirrorShot; this._mirrorShot = null; this.fireball(s.by, s.at); } }
  }
}
