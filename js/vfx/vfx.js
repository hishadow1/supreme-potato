// VFX entry point (ARCHITECTURE §11). Owns every pool; subscribes to bus 'sim'; recipes live in spells.js.
import * as THREE from 'three';
import { QUALITY, BUDGET, PLAYER } from '../../shared/constants.js';
import { buildAdditiveAtlas, buildNormalAtlas } from './atlas.js';
import { Particles } from './particles.js';
import { RibbonPool } from './trails.js';
import { Decals } from './decals.js';
import { Ambient } from './ambient.js';
import { OrbSystem, BubblePool, IceWallPool, MirrorShards, PillarPool } from './meshes.js';
import { Fx, LightFlashes } from './fx.js';
import { palette, applySpellData, lin } from './util.js';
import { rec } from './spells.js';

const EMPTY = [];
const SCHED_CAP = 96;

class PV { // projectile visual
  constructor() { this.inUse = false; this.reset(0); }
  reset(id) {
    this.id = id; this.spellId = ''; this.x = 0; this.y = 0; this.z = 0; this.vx = 0; this.vy = 0; this.vz = 0; this.r = 0.35;
    this.reflected = false; this.rib = -1; this.light = null; this.seed = Math.random() * 10; this.pal = null;
    this.seen = 0; this.age = 0; this.a1 = 0; this.a2 = 0; this.a3 = 0; this.a4 = 0;
  }
}
class MV { // meteor visual
  constructor() { this.id = 0; this.x = 0; this.z = 0; this.r = 3; this.delay = 1.5; this.t = 0; this.decal = -1; this.rib = -1; this.light = null; this.seen = 0; this.px = 0; this.py = 0; this.pz = 0; this.acc = 0; this.dirx = 0; this.dirz = 0; this.fromEvent = false; }
}
class BV { // beam visual
  constructor() { this.id = 0; this.owner = ''; this.target = ''; this.spellId = 'lifedrain'; this.ribs = [-1, -1, -1, -1]; this.seen = 0; this.appear = 0; this.fading = false; this.acc = 0; this.n = 0; }
}
class ZV { // poison zone visual
  constructor() { this.id = 0; this.x = 0; this.z = 0; this.r = 4; this.decal = -1; this.seen = 0; this.acc = 0; this.acc2 = 0; }
}
class Aura { constructor() { this.burn = 0; this.poison = 0; this.slow = 0; this.regen = 0; this.wasAlive = true; } }

export class Vfx {
  constructor(gfx, bus) {
    this.gfx = gfx; this.bus = bus;
    this.scene = gfx.scene; this.camera = gfx.camera;
    this.timeU = { value: 0 };
    this.time = 0; this.dt = 1 / 60; this.frame = 1;
    this.ctx = { localId: null, getStaffTip: null, getEyePos: null };
    this.world = null;
    this.q = 1;

    this.addTex = buildAdditiveAtlas();
    this.normTex = buildNormalAtlas();
    this.particles = new Particles(this.scene, this.addTex, this.normTex);
    this.fx = new Fx(this.particles);
    this.decals = new Decals(this.scene, 48);
    this.rS = new RibbonPool(this.scene, 64, 18, { flicker: [3.5, 5.0, 0.55], renderOrder: 24 });
    this.rL = new RibbonPool(this.scene, 44, 40, { flicker: [0, 0, 0], renderOrder: 25, coreWhite: 0.0 });
    this.orbs = new OrbSystem(this.scene, this.timeU, 48);
    this.bubbles = new BubblePool(this.scene, this.timeU, 14);
    this.walls = new IceWallPool(this.scene, this.timeU, 8);
    this.mirror = new MirrorShards(this.scene, this.timeU, 80);
    this.pillars = new PillarPool(this.scene, this.timeU, 4);
    this.ambient = new Ambient(this.scene, this.addTex);
    this.lights = new LightFlashes(gfx, 3);

    // pools / registries
    this.pvPool = []; for (let i = 0; i < 64; i++) this.pvPool.push(new PV());
    this.pvMap = new Map();
    this.mvMap = new Map(); this.bvMap = new Map(); this.zvMap = new Map(); this.auras = new Map();
    this.maxProjLights = 2; this.projLights = 0;
    this.bolts = []; for (let i = 0; i < 6; i++) this.bolts.push({ active: false, t: 0, dur: 0.34, slots: [-1, -1, -1, -1, -1, -1], nSlots: 0, ox: 0, oy: 0, oz: 0, tx: 0, ty: 0, tz: 0, strike: 0, hex: 0xffe75a });
    this.gusts = []; for (let i = 0; i < 4; i++) this.gusts.push({ active: false, t: 0, dur: 0.6, slots: [-1, -1, -1, -1, -1], n: 0 });
    this.streaks = []; for (let i = 0; i < 4; i++) this.streaks.push({ active: false, t: 0, dur: 0.5, slots: [-1, -1] });
    // delayed actions
    this.sT = new Float32Array(SCHED_CAP); this.sK = new Int16Array(SCHED_CAP); this.sA = new Float32Array(SCHED_CAP * 5); this.sN = 0;
    // misc state
    this.lastFlash = { pid: null, t: -9, spell: '' };
    this.lastImpact = { t: -9, x: 0, y: 0, z: 0 };
    this.lastFizzle = { t: -9, x: 0, y: 0, z: 0 };
    this._tv = new THREE.Vector3(); this._tv2 = new THREE.Vector3();
    this.T1 = { x: 0, y: 0, z: 0 }; this.T2 = { x: 0, y: 0, z: 0 }; this.T3 = { x: 0, y: 0, z: 0 };
    this._arena = null; this._warm = null; this.ready = true; this.disposed = false;

    // bound callbacks for Map.forEach (no closures per frame)
    this._cbAnimPV = (pv) => rec.animProjectile(this, pv);
    this._cbSweepPV = (pv) => { if (pv.seen !== this.frame) this._dropPV(pv); };
    this._cbAnimMV = (mv) => rec.animMeteor(this, mv);
    this._cbSweepMV = (mv) => { if (mv.seen !== this.frame && !mv.fromEvent) rec.dropMeteor(this, mv); };
    this._cbAnimBV = (bv) => rec.animBeam(this, bv);
    this._cbSweepBV = (bv) => { if (bv.seen !== this.frame) bv.fading = true; };
    this._cbAnimZV = (zv) => rec.animZone(this, zv);
    this._cbSweepZV = (zv) => { if (zv.seen !== this.frame) rec.dropZone(this, zv); };
    this._cbAnimPlayer = (p, id) => rec.animPlayer(this, p, id);
    this._cbSweepAura = (a, id) => { if (!this.world || !this.world.players.has(id)) this.auras.delete(id); };

    this._unsub = bus ? [bus.on('sim', (ev) => this._onSim(ev)), bus.on('quality:changed', (e) => { if (e && e.tier) this.setQuality(e.tier); })] : [];
    this.setQuality(gfx.tier || 'high');
  }

  async init() {
    try { // pick up any spell colour/rune overrides (new spells need no VFX code changes to get a coloured recipe)
      const m = await import('../../shared/spells.js');
      if (m && m.SPELLS) applySpellData(m.SPELLS);
    } catch (e) { /* defaults already built in */ }
    return this;
  }

  setArena({ brazierTops, lanternPositions, crystalPositions } = {}) {
    this._arena = { brazierTops, lanternPositions, crystalPositions };
    this.ambient.build(this._arena);
    this.ambient.setScale(this.q);
  }

  setContext(c) { Object.assign(this.ctx, c || {}); }

  setQuality(tier) {
    const name = typeof tier === 'string' ? tier : (tier && tier.name) || 'high';
    const t = QUALITY[name] || QUALITY.high;
    this.tierName = t.name;
    this.q = t.particles;
    this.fx.q = Math.max(0.4, t.particles);
    this.particles.setTier(Math.min(1, t.particles * (BUDGET.PARTICLES - 900) / 5100));
    this.ambient.setScale(t.particles);
  }

  /* ------------------------------------------------------------------ helpers for recipes */
  /** Chest of a player into out; returns false when unknown. */
  chest(pid, out) {
    const p = this.world && this.world.players.get(pid);
    if (!p) return false;
    out.x = p.x; out.y = p.y + PLAYER.CHEST; out.z = p.z; return true;
  }
  feet(pid, out) {
    const p = this.world && this.world.players.get(pid);
    if (!p) return false;
    out.x = p.x; out.y = p.y; out.z = p.z; return true;
  }
  /** Staff tip for pid: live callback, else the event/fallback coordinates. */
  tip(pid, fx, fy, fz, out) {
    const g = this.ctx.getStaffTip;
    if (g && g(pid, this._tv)) { out.x = this._tv.x; out.y = this._tv.y; out.z = this._tv.z; return out; }
    out.x = fx; out.y = fy; out.z = fz; return out;
  }
  eye(pid, out) {
    const g = this.ctx.getEyePos;
    if (g && g(pid, this._tv)) { out.x = this._tv.x; out.y = this._tv.y; out.z = this._tv.z; return true; }
    const p = this.world && this.world.players.get(pid);
    if (!p) return false;
    out.x = p.x; out.y = p.y + PLAYER.EYE; out.z = p.z; return true;
  }
  isLocal(pid) { return pid === this.ctx.localId; }
  newMV() { return new MV(); }
  newBV() { return new BV(); }
  newZV() { return new ZV(); }
  pal(id) { return palette(id); }

  schedule(delay, kind, a = 0, b = 0, c = 0, d = 0, e = 0) {
    if (this.sN >= SCHED_CAP) return;
    const i = this.sN++;
    this.sT[i] = delay; this.sK[i] = kind;
    const o = i * 5; this.sA[o] = a; this.sA[o + 1] = b; this.sA[o + 2] = c; this.sA[o + 3] = d; this.sA[o + 4] = e;
  }
  _runScheduled(dt) {
    for (let i = this.sN - 1; i >= 0; i--) {
      this.sT[i] -= dt;
      if (this.sT[i] > 0) continue;
      const o = i * 5, kind = this.sK[i], a = this.sA[o], b = this.sA[o + 1], c = this.sA[o + 2], d = this.sA[o + 3], e = this.sA[o + 4];
      const last = --this.sN; // swap-remove
      if (i !== last) { this.sT[i] = this.sT[last]; this.sK[i] = this.sK[last]; const lo = last * 5; for (let k = 0; k < 5; k++) this.sA[o + k] = this.sA[lo + k]; }
      rec.scheduled(this, kind, a, b, c, d, e);
    }
  }

  /* ------------------------------------------------------------------ events */
  _onSim(ev) {
    if (this.disposed || !ev) return;
    switch (ev.type) {
      case 'cast': rec.cast(this, ev); break;
      case 'fizzle': this.fizzle(ev.x, ev.y, ev.z, ev.pid); break;
      case 'proj': rec.projStart(this, ev); break;
      case 'projEnd': rec.projEnd(this, ev); break;
      case 'explode': rec.explode(this, ev); break;
      case 'damage': rec.damage(this, ev); break;
      case 'heal': rec.heal(this, ev); break;
      case 'shieldUp': rec.shieldUp(this, ev); break;
      case 'shieldHit': rec.shieldHit(this, ev); break;
      case 'shieldDown': rec.shieldDown(this, ev); break;
      case 'reflectUp': rec.reflectUp(this, ev); break;
      case 'reflect': rec.reflect(this, ev); break;
      case 'reflectDown': rec.reflectDown(this, ev); break;
      case 'blink': rec.blink(this, ev); break;
      case 'wallUp': rec.wallUp(this, ev); break;
      case 'wallHit': rec.wallHit(this, ev); break;
      case 'wallDown': rec.wallDown(this, ev); break;
      case 'meteorWarn': rec.meteorWarn(this, ev); break;
      case 'meteorImpact': rec.meteorImpact(this, ev); break;
      case 'lightning': rec.lightning(this, ev); break;
      case 'beamStart': rec.beamStart(this, ev); break;
      case 'beamEnd': rec.beamEnd(this, ev); break;
      case 'nova': rec.nova(this, ev); break;
      case 'gust': rec.gust(this, ev); break;
      case 'knockback': rec.knockback(this, ev); break;
      case 'death': rec.death(this, ev); break;
      case 'respawn': rec.respawn(this, ev); break;
      default: break;
    }
  }

  /** Grey smoke + dying sparks at the staff tip. */
  fizzle(x, y, z, pid) {
    const f = this.lastFizzle;
    if (this.time - f.t < 0.3) return; // engine + sim both report the same failed cast
    f.t = this.time;
    if (pid !== undefined && pid !== null) this.tip(pid, x, y, z, this.T1); else { this.T1.x = x; this.T1.y = y; this.T1.z = z; }
    rec.fizzle(this, this.T1.x, this.T1.y, this.T1.z);
  }

  /** Immediate staff-tip flash (also invoked by the cast recipe; deduped against it). */
  castFlash(pid, spellId) {
    this.lastFlash.pid = pid; this.lastFlash.t = this.time; this.lastFlash.spell = spellId;
    rec.castFlash(this, pid, spellId);
  }

  /** Golden starburst / confetti in front of the camera. */
  discoverBurst(colorHex) { rec.discoverBurst(this, colorHex); }

  /* ------------------------------------------------------------------ per-frame */
  sync(world) {
    this.world = world; this.frame++;
    if (!world) return;
    const pr = world.projectiles || EMPTY;
    for (let i = 0; i < pr.length; i++) rec.syncProjectile(this, pr[i]);
    this.pvMap.forEach(this._cbSweepPV);
    const ws = world.walls || EMPTY;
    for (let i = 0; i < ws.length; i++) rec.syncWall(this, ws[i]);
    const zs = world.zones || EMPTY;
    for (let i = 0; i < zs.length; i++) rec.syncZone(this, zs[i]);
    this.mvMap.forEach(this._cbSweepMV); this.zvMap.forEach(this._cbSweepZV);
    const bs = world.beams || EMPTY;
    for (let i = 0; i < bs.length; i++) rec.syncBeam(this, bs[i]);
    this.bvMap.forEach(this._cbSweepBV);
    rec.sweepWalls(this);
  }

  update(dt, time) {
    if (this.disposed) return;
    if (dt > 0.1) dt = 0.1;
    this.dt = dt; this.time = time !== undefined ? time : this.time + dt; this.timeU.value = this.time;
    this._runScheduled(dt);
    this.lights.update(dt);

    this.orbs.begin();
    this.pvMap.forEach(this._cbAnimPV);
    this.mvMap.forEach(this._cbAnimMV);
    this.orbs.end();
    this.bvMap.forEach(this._cbAnimBV);
    this.zvMap.forEach(this._cbAnimZV);
    rec.updateBolts(this, dt); rec.updateGusts(this, dt); rec.updateStreaks(this, dt);
    rec.updateWalls(this, dt);

    this.mirror.begin();
    if (this.world) { this.world.players.forEach(this._cbAnimPlayer); }
    rec.updateBubbles(this, dt);
    this.mirror.end();
    if (this.world && (this.frame & 63) === 0) this.auras.forEach(this._cbSweepAura);
    // fading beams are released after their animation pass
    rec.reapBeams(this);
    this.pillars.update(dt);

    this.rS.update(dt, this.time); this.rL.update(dt, this.time);
    this.particles.update(dt);
    this.decals.update(dt, this.time);
    this.ambient.update(this.time);
  }

  /* ------------------------------------------------------------------ projectile visual lifecycle */
  _newPV(id) {
    let pv = null;
    for (let i = 0; i < this.pvPool.length; i++) if (!this.pvPool[i].inUse) { pv = this.pvPool[i]; break; }
    if (!pv) { pv = new PV(); this.pvPool.push(pv); }
    pv.reset(id); pv.inUse = true; this.pvMap.set(id, pv);
    return pv;
  }
  _dropPV(pv) {
    if (this.pvMap.get(pv.id) === pv) this.pvMap.delete(pv.id);
    if (pv.rib >= 0) { this.rS.stop(pv.rib); pv.rib = -1; }
    if (pv.light) { pv.light.release(); pv.light = null; this.projLights--; }
    pv.inUse = false; pv.id = 0;
  }

  /* ------------------------------------------------------------------ lifecycle */
  clear() {
    this.particles.clear(); this.rS.clear(); this.rL.clear(); this.decals.clear(); this.lights.clear();
    this.pvMap.forEach((pv) => { if (pv.light) { pv.light.release(); pv.light = null; } pv.rib = -1; pv.inUse = false; pv.id = 0; });
    this.pvMap.clear(); this.projLights = 0;
    this.mvMap.forEach((mv) => { if (mv.light) { mv.light.release(); mv.light = null; } }); this.mvMap.clear();
    this.bvMap.clear(); this.zvMap.clear(); this.auras.clear();
    for (const b of this.bolts) b.active = false; for (const g of this.gusts) g.active = false; for (const s of this.streaks) s.active = false;
    for (const b of this.bubbles.items) this.bubbles.release(b);
    for (const w of this.walls.items) this.walls.release(w);
    this.pillars.clear(); this.mirror.begin(); this.mirror.end(); this.orbs.begin(); this.orbs.end();
    this.sN = 0; this.world = null;
  }

  /** Objects containing every material/shader variant (proxies share geometry+materials with the live pools). */
  getWarmupObjects() {
    if (this._warm) return this._warm;
    const out = [];
    const prox = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.name = 'vfx-warm'; out.push(m); return m; };
    for (const s of this.particles.systems) prox(s.geometry, s.material);
    prox(this.rS.geometry, this.rS.material); prox(this.rL.geometry, this.rL.material);
    prox(this.decals.geometry, this.decals.material);
    prox(this.ambient.geometry, this.ambient.material);
    const orb = new THREE.InstancedMesh(this.orbs.mesh.geometry, this.orbs.material, 1); orb.frustumCulled = false; orb.name = 'vfx-warm'; out.push(orb);
    const mir = new THREE.InstancedMesh(this.mirror.mesh.geometry, this.mirror.material, 1); mir.frustumCulled = false; mir.name = 'vfx-warm'; out.push(mir);
    prox(this.bubbles.geo, this.bubbles.items[0].material);
    prox(this.walls.geo, this.walls.items[0].material);
    prox(this.pillars.geo, this.pillars.items[0].material);
    for (const o of out) { o.position.set(0, -500, 0); }
    this._warm = out;
    return out;
  }

  /** Counters for budgets / the perf overlay. */
  get stats() {
    const p = this.particles;
    let draws = p.systems.length + 2 + 1 + 1; // particle systems + 2 ribbon pools + decals + ambient
    if (this.orbs.mesh.count > 0) draws++;
    if (this.mirror.mesh.count > 0) draws++;
    for (const b of this.bubbles.items) if (b.mesh.visible) draws++;
    for (const w of this.walls.items) if (w.mesh.visible) draws++;
    for (const pi of this.pillars.items) if (pi.mesh.visible) draws++;
    return {
      particles: p.live, particleCap: p.total, ambient: this.ambient.geometry.instanceCount,
      ribbons: this.rS.active + this.rL.active, decals: this.decals.count, drawCalls: draws,
      projectiles: this.pvMap.size, tier: this.tierName,
    };
  }

  dispose() {
    this.disposed = true;
    for (const u of this._unsub) if (typeof u === 'function') u();
    this._unsub = [];
    this.clear();
    this.particles.dispose(); this.rS.dispose(); this.rL.dispose(); this.decals.dispose(); this.orbs.dispose();
    this.bubbles.dispose(); this.walls.dispose(); this.mirror.dispose(); this.pillars.dispose(); this.ambient.dispose();
    this.addTex.dispose(); this.normTex.dispose();
    this._warm = null;
  }
}
