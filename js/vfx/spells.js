// Per-spell / per-event VFX recipes. Every function takes the Vfx instance `v` (see vfx.js) and works only through
// pooled emitters: no allocation per frame. Colours are HDR linear (palette()); spell data supplies the hues.
import * as THREE from 'three';
import { ADD, NORM } from './atlas.js';
import { palette, lin, rr, sgn, TAU } from './util.js';
import { R, randSphere } from './fx.js';
import { DECAL } from './decals.js';
import { PLAYER } from '../../shared/constants.js';

const C = (h) => lin(h);
const WHITE = new THREE.Color(1, 1, 1);
const ROCK = new THREE.Color(0.55, 0.42, 0.34), ROCK_D = new THREE.Color(0.22, 0.17, 0.15);
const FIRE_A = new THREE.Color(2.8, 1.15, 0.22), FIRE_B = new THREE.Color(0.5, 0.06, 0.02);
const ASH_W = new THREE.Color(0.75, 0.38, 0.18), ASH_D = new THREE.Color(0.09, 0.085, 0.1), SMOKE_G = new THREE.Color(0.55, 0.55, 0.62), SMOKE_G2 = new THREE.Color(0.22, 0.22, 0.28);
const LEAF_A = C(0xa6ff78), LEAF_B = C(0x3fbf5a);
const ICE_A = C(0xdff9ff), ICE_B = C(0x7fd0ff);
const SOUL_A = new THREE.Color(0.7, 1.1, 1.4), SOUL_B = new THREE.Color(0.3, 0.45, 1.0);
const LIME = C(0xb6ff3a), PURPLE = C(0xa64dff), PURPLE_D = new THREE.Color(0.16, 0.05, 0.3);
const GOLD = C(0xf2c46d);
const REFL = { hot: new THREE.Color(4, 3.8, 3.4), glowM: new THREE.Color(3.2, 2.6, 1.1), glowD: new THREE.Color(1.5, 1.6, 2.0), main: C(0xfff2b0), accent: C(0xe8f0ff), deep: C(0xc8a24a) };
const _tmpC = new THREE.Color();

const D = { x: 0, y: 0, z: 0 };       // aim direction scratch
const P1 = { x: 0, y: 0, z: 0 }, P2 = { x: 0, y: 0, z: 0 };
let _V = null;                         // module-level handle for pre-bound callbacks

const FALLBACK = 'fireball';
const pal = (id) => palette(id || FALLBACK);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };

function tipFor(v, pid, fx, fy, fz, out) {
  const g = v.ctx.getStaffTip;
  if (g && g(pid, v._tv)) { out.x = v._tv.x; out.y = v._tv.y; out.z = v._tv.z; return true; }
  if (fx === fx && fx !== undefined) { out.x = fx; out.y = fy; out.z = fz; return true; }
  return v.chest(pid, out);
}
function aimDir(ev, tip, out) {
  let dx = ev.ax - tip.x, dy = ev.ay - tip.y, dz = ev.az - tip.z;
  const l = Math.hypot(dx, dy, dz);
  if (!(l > 1e-3)) { out.x = 0; out.y = 0; out.z = -1; return out; }
  out.x = dx / l; out.y = dy / l; out.z = dz / l; return out;
}
function groundRing(v, x, z, radius, life, col, k, rot = 0) { v.decals.add(DECAL.RING, x, z, radius, life, col, k, 1, rot, 0); }

/* ============================================================ scheduled actions */
const K = { RING: 1, SPRITE_RING: 2, EMBER_RAIN: 3, GUST_RING: 4, BLINK_POP: 5 };
function scheduled(v, kind, a, b, c, d, e) {
  const fx = v.fx;
  switch (kind) {
    case K.RING: _tmpC.setHex(d); groundRing(v, a, b, c, e, lin(d), 2.4, Math.random() * 6); break;
    case K.SPRITE_RING: fx.ring(a, b, c, e * 0.2, e, 0.4, lin(d), 2.2); break;
    case K.EMBER_RAIN: { // lingering embers drifting down after a meteor
      const n = fx.n(26);
      for (let i = 0; i < n; i++) { const an = Math.random() * TAU, r = Math.sqrt(Math.random()) * c; fx.glow(a + Math.cos(an) * r, 2 + Math.random() * 5, b + Math.sin(an) * r, rr(-0.5, 0.5), rr(-1.6, -0.5), rr(-0.5, 0.5), rr(1.2, 2.4), 0.1, 0.03, pal('meteor').hot, pal('meteor').glowD, 0.8, 1, ADD.DOT, 0.3, 0, 0, 0, 0.5); }
      break;
    }
    case K.GUST_RING: fx.ring(a, b, c, 0.6, 2.6, 0.36, lin(0x7fffe6), 0.9, 0.7); break;
    case K.BLINK_POP: fx.ring(a, b, c, 0.4, 3.0, 0.4, lin(0xc77dff), 3); break;
    default: break;
  }
}

/* ============================================================ casting */
function castFlash(v, pid, spellId, tipIn, dirIn) {
  const p = pal(spellId);
  let tip = tipIn;
  if (!tip) { tip = P1; if (!tipFor(v, pid, undefined, 0, 0, tip)) return; }
  const fx = v.fx, local = v.isLocal(pid);
  fx.flare(tip.x, tip.y, tip.z, 0.15, local ? 0.45 : 1.5, 0.22, p.hot, 1, ADD.SOFT, local ? 0.8 : 1, 0.3);
  fx.flare(tip.x, tip.y, tip.z, 0.08, local ? 0.4 : 1.2, 0.18, p.glowM, 1, ADD.STARBURST, 0.9, 0.3);
  v.lights.flash(tip.x, tip.y, tip.z, p.hex, local ? 0.9 : 1.6, 8, 0.28);
}

function cast(v, ev) {
  const p = pal(ev.spellId), fx = v.fx, local = v.isLocal(ev.pid);
  const tip = P2;
  if (!tipFor(v, ev.pid, ev.x, ev.y, ev.z, tip)) return;
  const dir = aimDir(ev, tip, D);
  const dedupe = v.lastFlash.pid === ev.pid && v.time - v.lastFlash.t < 0.15;
  if (!dedupe) castFlash(v, ev.pid, ev.spellId, tip);
  // rune sigil in front of the staff + shock ring
  const sd = local ? 1.5 : 0.9;
  fx.glow(tip.x + dir.x * sd, tip.y + dir.y * sd, tip.z + dir.z * sd, dir.x * 1.2, dir.y * 1.2, dir.z * 1.2, 0.6, local ? 0.2 : 0.3, local ? 0.8 : 1.2, p.main, p.main, 3.0, 1, p.rune, 0.5, 0, 0, 0, 0.45);
  if (!local) fx.ring(tip.x + dir.x * 0.2, tip.y + dir.y * 0.2, tip.z + dir.z * 0.2, 0.1, 1.4, 0.32, p.glowM, 1, 0.9);
  fx.sparkCone(tip.x, tip.y, tip.z, dir.x, dir.y, dir.z, 0.55, local ? 8 : 12, 3, 9, 0.4, local ? 0.04 : 0.06, p.hot, p.glowM, 1, -4, 1);

  switch (ev.spellId) {
    case 'fireball':
      fx.glowCone(tip.x, tip.y, tip.z, dir.x, dir.y + 0.3, dir.z, 0.7, 4, 1, 3.5, 0.45, local ? 0.18 : 0.35, 0.06, p.glowM, p.glowD, 1, 0.5, ADD.FLAME, 1, 1.5);
      if (!local) fx.puffs(tip.x, tip.y, tip.z, 3, 0.1, 0.5, 0.3, 0.2, 0.7, 0.9, ASH_W, ASH_D, 1, 0.35);
      break;
    case 'heal': {
      if (v.feet(ev.pid, P1)) healSpiral(v, P1.x, P1.y, P1.z, 1);
      break;
    }
    case 'shield':
      if (v.feet(ev.pid, P1)) groundRing(v, P1.x, P1.z, 2.2, 0.7, p.glowM, 1.5);
      break;
    case 'icewall':
      fx.glowCone(tip.x, tip.y, tip.z, dir.x, dir.y, dir.z, 0.9, 10, 1, 4, 0.8, 0.18, 0.06, ICE_A, ICE_B, 1.6, 1, ADD.DIAMOND, 1, -1);
      fx.puffs(tip.x, tip.y - 0.1, tip.z, 4, 0.2, 0.2, 0.8, 0.25, 0.9, 1.0, ICE_A, ICE_B, 1, 0.3);
      break;
    case 'lightning':
      fx.flare(tip.x, tip.y, tip.z, 0.2, local ? 0.7 : 2.2, 0.14, WHITE, 2.5, ADD.GLINT, 1, 0.2);
      fx.sparkCone(tip.x, tip.y, tip.z, dir.x, dir.y, dir.z, 1.4, 16, 5, 14, 0.25, 0.05, WHITE, p.glowM, 2, 0, 1.5);
      break;
    case 'blink':
      fx.sparkCone(tip.x, tip.y, tip.z, 0, 0, 0, 1, 14, 2, 6, 0.4, 0.05, p.hot, p.glowM, 1, 0, 2);
      break;
    case 'meteor':
      if (v.feet(ev.pid, P1)) v.decals.add(DECAL.SIGIL, P1.x, P1.z, 2.0, 1.0, p.glowM, 1.6, 1, Math.random() * 6, 0);
      fx.sparkCone(tip.x, tip.y, tip.z, 0, 1, 0, 0.4, 14, 3, 9, 0.9, 0.06, p.hot, p.glowD, 1, 2, 0.8);
      break;
    case 'lifedrain':
      for (let i = 0, n = fx.n(14); i < n; i++) { randSphere(); fx.glow(tip.x + R.x * 1.2, tip.y + R.y * 1.2, tip.z + R.z * 1.2, -R.x * 4, -R.y * 4, -R.z * 4, 0.3, 0.14, 0.04, p.glowM, p.glowD, 1, 1, ADD.SOFT, 0, 0, 0, 0, 0.3); }
      break;
    case 'poisonnova':
      if (v.feet(ev.pid, P1)) v.decals.add(DECAL.SIGIL, P1.x, P1.z, 2.4, 1.0, p.glowM, 1.6, 1, Math.random() * 6, 0);
      fx.glowCone(tip.x, tip.y, tip.z, 0, 0.4, 0, 1, 8, 0.5, 2, 1.0, 0.12, 0.2, LIME, PURPLE, 1.5, 0.9, ADD.BUBBLE, 0.8, 0.5);
      break;
    case 'windpush':
      fx.ring(tip.x + dir.x * 1.2, tip.y + dir.y * 1.2, tip.z + dir.z * 1.2, 0.2, local ? 1.0 : 1.6, 0.35, p.glowM, 0.9, 0.8);
      fx.sparkCone(tip.x, tip.y, tip.z, dir.x, dir.y, dir.z, 0.8, 12, 6, 16, 0.4, 0.04, WHITE, p.glowM, 1, 0, 2.5);
      break;
    case 'mirror':
      fx.flare(tip.x, tip.y, tip.z, 0.15, local ? 0.7 : 1.8, 0.3, p.hot, 1, ADD.GLINT, 1, 0.3);
      fx.glowCone(tip.x, tip.y, tip.z, 0, 0, 0, 1, 8, 1, 3, 0.7, 0.14, 0.04, p.hot, p.glowM, 1, 1, ADD.DIAMOND, 1, -1.5);
      break;
    default: break;
  }
}

/* ============================================================ heal */
function healSpiral(v, x, y, z, strength) {
  const fx = v.fx, p = pal('heal'), gl = v.particles.glow, so = v.particles.solid;
  const n = fx.n(26 * strength);
  for (let i = 0; i < n; i++) {
    const a0 = i / n * TAU * 2.2, t0 = i / n;
    const id = fx.glow(x, y + 0.1 + t0 * 0.5, z, 0, rr(1.2, 1.9), 0, rr(1.0, 1.5), 0.2, 0.05, p.hot, p.glowM, 1, 1, i & 1 ? ADD.SPARKLE : ADD.SOFT, 0, 0, 0, 0, 0.4);
    gl.orbit(id, x, z, a0, 4.2 + rr(-0.4, 0.4), 0.78, -0.2);
  }
  const nl = fx.n(9 * strength);
  for (let i = 0; i < nl; i++) {
    const id = fx.solid(x, y + 0.2, z, 0, rr(0.9, 1.5), 0, rr(1.5, 2.1), 0.22, 0.18, LEAF_A, LEAF_B, 1, 1, NORM.LEAF, 0, 0, Math.random() * TAU, rr(-4, 4), 0.7);
    so.orbit(id, x, z, i / nl * TAU, 2.2 + rr(-0.5, 0.5), 0.95, 0.1);
  }
  v.decals.add(DECAL.SIGIL, x, z, 1.4, 1.1, p.glowM, 1.5, 1, Math.random() * 6, 0);
  v.lights.flash(x, y + 1, z, p.hex, 2.2, 8, 0.6);
}
function heal(v, ev) {
  const p = pal(ev.spellId || 'heal');
  if (!v.feet(ev.targetId, P1)) { P1.x = 0; P1.y = 0; P1.z = 0; return; }
  const fx = v.fx;
  if (ev.spellId === 'lifedrain') { fx.sparkCone(P1.x, P1.y + 1.5, P1.z, 0, 1, 0, 0.5, 3, 1, 3, 0.5, 0.05, p.hot, p.glowM, 1, 1, 0.5); return; }
  if (!ev.hot) { healSpiral(v, P1.x, P1.y, P1.z, 1); return; }
  for (let i = 0; i < 3; i++) fx.glow(P1.x + rr(-0.4, 0.4), P1.y + 0.3, P1.z + rr(-0.4, 0.4), 0, rr(1.0, 2.0), 0, 0.8, 0.14, 0.04, p.hot, p.glowM, 1, 1, ADD.SPARKLE, 0.2, 0, 0, 0, 0.4);
  groundRing(v, P1.x, P1.z, 1.0, 0.5, p.glowM, 1.3);
}

/* ============================================================ projectiles */
function initPV(v, pv, spellId, r) {
  pv.spellId = spellId; pv.pal = pal(spellId); pv.r = r || 0.35;
  pv.rib = v.rS.alloc();
  if (pv.rib >= 0) {
    const fire = spellId === 'fireball';
    v.rS.startHistory(pv.rib, fire ? 0.24 : 0.3, Math.max(0.3, pv.r * (fire ? 2.6 : 1.4)), fire ? 0.22 : 0.3, pv.pal.glowM, pv.pal.glowD, fire ? 0.7 : 0.9, fire ? 0.9 : 1.1);
  }
  if (v.projLights < v.maxProjLights && v.gfx.lights) {
    const h = v.gfx.lights.acquire(pv.pal.hex, 1.1, 8);
    if (h) { pv.light = h; v.projLights++; }
  }
}
function projStart(v, ev) {
  let pv = v.pvMap.get(ev.id);
  if (!pv) { pv = v._newPV(ev.id); initPV(v, pv, ev.spellId, 0.35); }
  pv.x = ev.x; pv.y = ev.y; pv.z = ev.z; pv.vx = ev.vx; pv.vy = ev.vy; pv.vz = ev.vz; pv.seen = v.frame;
}
function syncProjectile(v, p) {
  let pv = v.pvMap.get(p.id);
  if (!pv) { pv = v._newPV(p.id); initPV(v, pv, p.spellId, p.r); }
  pv.seen = v.frame; pv.x = p.x; pv.y = p.y; pv.z = p.z; pv.vx = p.vx; pv.vy = p.vy; pv.vz = p.vz;
  if (p.r) pv.r = p.r;
  if (p.reflected && !pv.reflected) {
    pv.reflected = true;
    if (pv.rib >= 0) v.rS.setColors(pv.rib, REFL.glowM, REFL.glowD, 0.8);
    if (pv.light) pv.light.setColor(0xfff2b0);
    v.fx.flare(p.x, p.y, p.z, 0.4, 2.6, 0.25, REFL.hot, 1, ADD.STARBURST, 1, 0.3);
  }
}
function animProjectile(v, pv) {
  const dt = v.dt, fx = v.fx, q = v.fx.q;
  const p = pv.reflected ? REFL : pv.pal;
  const sp = Math.hypot(pv.vx, pv.vy, pv.vz) || 1;
  const ix = pv.vx / sp, iy = pv.vy / sp, iz = pv.vz / sp;
  const fire = pv.spellId === 'fireball' && !pv.reflected;
  pv.age += dt;
  const ce = v.camera.matrixWorld.elements, cdx = pv.x - ce[12], cdy = pv.y - ce[13], cdz = pv.z - ce[14];
  const near01 = clamp01(Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz) / 4), rs = pv.r * (0.35 + 0.65 * near01);
  v.orbs.add(pv.x, pv.y, pv.z, pv.vx, pv.vy, pv.vz, pv.r * 2.5 * (0.5 + 0.5 * near01), p.hot, p.glowM, p.glowD, 1, pv.seed, fire ? 1 : 0.7);
  if (pv.rib >= 0) v.rS.setHead(pv.rib, pv.x, pv.y, pv.z);
  if (pv.light) pv.light.setPosition(pv.x, pv.y, pv.z);
  // halo (re-spawned every frame so it never pops)
  fx.glow(pv.x, pv.y, pv.z, 0, 0, 0, Math.max(0.05, dt * 2.2), rs * 3.6, rs * 3.3, p.glowM, p.glowM, 0.8, 0.4, ADD.SOFT, 0, 0, 0, 0, 0.2);
  const back = -1;
  // flame tongues / sparkles
  pv.a1 += dt * (fire ? 60 : 36) * q;
  while (pv.a1 >= 1) {
    pv.a1 -= 1;
    const o = Math.random() * dt;
    randSphere();
    if (fire) {
      // emissive (alpha-blended) flame body keeps its orange under ACES; a faint additive tongue adds the glow
      fx.smoke(pv.x - pv.vx * o + R.x * 0.1, pv.y - pv.vy * o + R.y * 0.1, pv.z - pv.vz * o + R.z * 0.1, -ix * 2.0 + R.x * 0.6, -iy * 2.0 + R.y * 0.6 + 0.9, -iz * 2.0 + R.z * 0.6, rr(0.28, 0.5), rs * 2.6, rs * 0.7, FIRE_A, FIRE_B, 1, 0.8, NORM.SMOKE, 1.6, 0.6, Math.random() * TAU, rr(-3, 3), 0.15);
      fx.glow(pv.x - pv.vx * o, pv.y - pv.vy * o, pv.z - pv.vz * o, -ix * 1.5, -iy * 1.5 + 0.5, -iz * 1.5, rr(0.2, 0.34), rs * 1.6, rs * 0.3, p.glowM, p.glowD, 0.8, 0.45, ADD.FLAME, 1.5, 0, 0, 0, 0.3);
    }
    else fx.glow(pv.x - pv.vx * o + R.x * 0.1, pv.y - pv.vy * o + R.y * 0.1, pv.z - pv.vz * o + R.z * 0.1, -ix * 1.2 + R.x * 0.6, -iy * 1.2 + R.y * 0.6, -iz * 1.2 + R.z * 0.6, rr(0.3, 0.55), rs * 0.7, rs * 0.1, p.hot, p.glowM, 1, 0.9, ADD.SPARKLE, 1.2, 0, 0, 0, 0.3);
  }
  // embers
  pv.a2 += dt * 34 * q;
  while (pv.a2 >= 1) {
    pv.a2 -= 1; randSphere();
    const o = Math.random() * dt;
    fx.spark(pv.x - pv.vx * o, pv.y - pv.vy * o, pv.z - pv.vz * o, -ix * 3 + R.x * 2.8, -iy * 3 + R.y * 2.8, -iz * 3 + R.z * 2.8, rr(0.35, 0.8), 0.06, 0.02, p.hot, p.glowM, 1, 1, ADD.DOT, 0.8, fire ? -2.5 : 0);
  }
  if (fire) { // dark smoke curl
    pv.a3 += dt * 16 * q;
    while (pv.a3 >= 1) { pv.a3 -= 1; randSphere(); fx.smoke(pv.x + R.x * 0.1, pv.y + R.y * 0.1, pv.z + R.z * 0.1, -ix * 0.8 + R.x * 0.3, 0.6 + R.y * 0.3, -iz * 0.8 + R.z * 0.3, rr(0.8, 1.3), 0.3, 1.1, ASH_W, ASH_D, 1, 0.38, NORM.SMOKE, 1.4, 0.3, Math.random() * TAU, rr(-1, 1), 0); }
  }
}

function impactFire(v, x, y, z, s, scorch) {
  s *= 1.25;
  const p = pal('fireball'), fx = v.fx;
  v.lights.flash(x, y + 0.3, z, p.hex, 3.2 * Math.min(1.4, s), 12, 0.42);
  fx.flare(x, y, z, 0.7 * s, 3.0 * s, 0.2, p.hot, 1, ADD.SOFT, 1, 0.15);
  fx.flare(x, y, z, 0.3 * s, 3.4 * s, 0.26, p.glowM, 1.1, ADD.STARBURST, 1, 0.2);
  fx.ring(x, y, z, 0.4 * s, 3.4 * s, 0.34, p.glowM, 0.8, 0.8);
  // roiling fireball body: a few big overlapping orange blobs
  for (let i = 0, n = fx.n(11); i < n; i++) { randSphere(); fx.smoke(x + R.x * 0.3 * s, y + Math.abs(R.y) * 0.3 * s, z + R.z * 0.3 * s, R.x * 2.6, R.y * 1.6 + 1.4, R.z * 2.6, rr(0.45, 0.85), 1.0 * s, 2.7 * s, FIRE_A, FIRE_B, 1, 0.92, NORM.SMOKE, 2.0, 1.0, Math.random() * TAU, rr(-2, 2), 0.2); }
  fx.glowCone(x, y, z, 0, 0.35, 0, 1.0, 10 * s, 2.5, 7, 0.6, 1.0 * s, 0.25, p.glowM, p.glowD, 1, 0.5, ADD.FLAME, 1.6, 1.4);
  fx.sparkCone(x, y, z, 0, 0.5, 0, 1.0, 26 * s, 5, 14, 0.75, 0.08, p.hot, p.glowM, 1, -10, 0.5);
  fx.chunks(x, y, z, 11 * s, 3, 8, 3, 0.3, 1.2, ROCK, ROCK_D, 1);
  fx.puffs(x, y + 0.2, z, 8 * s, 0.5, 1.4, 0.9, 0.7, 2.6, 2.0, ASH_W, ASH_D, 1, 0.85);
  if (scorch) v.decals.add(DECAL.SCORCH, x, z, 0.85 * s + rr(0, 0.35), 16, p.glowM, 1.1, 1, Math.random() * 6.28, 0.4);
}
function impactGeneric(v, spellId, x, y, z, s) {
  const p = pal(spellId), fx = v.fx;
  v.lights.flash(x, y, z, p.hex, 4, 11, 0.3);
  fx.flare(x, y, z, 0.5 * s, 3 * s, 0.2, p.hot, 1, ADD.SOFT, 1, 0.15);
  fx.flare(x, y, z, 0.2 * s, 2.6 * s, 0.24, p.glowM, 1, ADD.STARBURST, 1, 0.2);
  fx.ring(x, y, z, 0.3 * s, 2.8 * s, 0.32, p.glowM, 1);
  fx.sparkCone(x, y, z, 0, 0.3, 0, 1, 24 * s, 3, 11, 0.6, 0.06, p.hot, p.glowM, 1, -8, 0.5);
  fx.glowCone(x, y, z, 0, 0.2, 0, 1, 10 * s, 1.5, 5, 0.6, 0.4 * s, 0.1, p.glowM, p.glowD, 1, 0.8, ADD.SOFT, 1.5, 0);
}
function impact(v, spellId, x, y, z, s, reason) {
  v.lastImpact.t = v.time; v.lastImpact.x = x; v.lastImpact.y = y; v.lastImpact.z = z;
  if (spellId === 'fireball' || !spellId) impactFire(v, x, y, z, s, reason === 'floor' || y < 0.5);
  else impactGeneric(v, spellId, x, y, z, s);
}
function projEnd(v, ev) {
  const pv = v.pvMap.get(ev.id);
  if (pv) { pv.x = ev.x; pv.y = ev.y; pv.z = ev.z; v._dropPV(pv); }
  const fx = v.fx, p = pal(ev.spellId);
  switch (ev.reason) {
    case 'hit': case 'collider': case 'wall': case 'floor': impact(v, ev.spellId, ev.x, ev.y, ev.z, 1, ev.reason); break;
    case 'shield':
      fx.sparkCone(ev.x, ev.y, ev.z, 0, 0.2, 0, 1, 12, 2, 7, 0.4, 0.05, p.hot, p.glowM, 1, -4, 1);
      fx.flare(ev.x, ev.y, ev.z, 0.3, 1.4, 0.18, p.hot, 1, ADD.SOFT, 1, 0.2); break;
    case 'deflect':
      fx.sparkCone(ev.x, ev.y, ev.z, 0, 0, 0, 1, 12, 3, 9, 0.5, 0.05, WHITE, lin(0xd8fff4), 1, 0, 1.5);
      fx.ring(ev.x, ev.y, ev.z, 0.3, 1.8, 0.3, lin(0xd8fff4), 1.2); break;
    case 'reflect': break; // reflect event draws the flash
    default: // expire: fizzle out
      fx.flare(ev.x, ev.y, ev.z, 0.4, 1.4, 0.3, p.glowM, 1, ADD.SOFT, 0.8, 0.1);
      fx.sparkCone(ev.x, ev.y, ev.z, 0, 0, 0, 1, 8, 1, 4, 0.5, 0.05, p.hot, p.glowD, 1, -3, 1);
      fx.puffs(ev.x, ev.y, ev.z, 2, 0.1, 0.4, 0.3, 0.2, 0.6, 0.8, SMOKE_G, SMOKE_G2, 1, 0.3);
  }
}
function explode(v, ev) {
  const li = v.lastImpact;
  if (v.time - li.t < 0.25 && Math.hypot(li.x - ev.x, li.y - ev.y, li.z - ev.z) < 2.5) return;
  impact(v, ev.spellId, ev.x, ev.y, ev.z, Math.max(0.8, (ev.r || 2) / 2.2), 'floor');
}

function damage(v, ev) {
  if (!(ev.amount > 0)) return;
  const p = pal(ev.spellId), fx = v.fx;
  if (ev.dot) { fx.sparkCone(ev.x, ev.y, ev.z, 0, 0.6, 0, 1, 2, 1, 3, 0.3, 0.04, p.hot, p.glowM, 1, -3, 1); return; }
  const n = Math.min(14, 3 + ev.amount * 0.35);
  fx.sparkCone(ev.x, ev.y, ev.z, 0, 0.4, 0, 1.0, n, 2.5, 7, 0.38, 0.07, p.hot, p.glowM, 1, -7, 0.8);
  fx.flare(ev.x, ev.y, ev.z, 0.2, 0.9, 0.14, p.hot, 1, ADD.SOFT, 1, 0.2);
}

/* ============================================================ shield & mirror (bubbles) */
function shieldUp(v, ev) {
  const p = pal('shield'), fx = v.fx;
  const b = v.bubbles.acquire(ev.pid, 0); b.maxAbs = ev.absorb || 40; b.state = 1;
  if (!v.chest(ev.pid, P1)) return;
  v.feet(ev.pid, P2);
  groundRing(v, P2.x, P2.z, 2.6, 0.7, p.glowM, 1.8);
  fx.ring(P1.x, P1.y, P1.z, 0.6, 3.0, 0.4, p.glowM, 1.2, 0.7);
  for (let i = 0, n = fx.n(14); i < n; i++) { randSphere(); fx.glow(P1.x + R.x * 1.0, P1.y + R.y * 1.0, P1.z + R.z * 1.0, R.x * 0.9, R.y * 0.9, R.z * 0.9, 0.65, 0.2, 0.08, p.hot, p.glowM, 1, 1, ADD.HEX, 1, 0, Math.random() * TAU, rr(-2, 2), 0.4); }
  v.lights.flash(P1.x, P1.y, P1.z, p.hex, 2.4, 8, 0.45);
}
function shieldHit(v, ev) {
  const p = pal('shield'), fx = v.fx;
  const b = v.bubbles.find(ev.pid, 0);
  if (b && v.chest(ev.pid, P1)) { b.addRipple(ev.x - P1.x, ev.y - (P1.y - 0.2), ev.z - P1.z); }
  fx.sparkCone(ev.x, ev.y, ev.z, 0, 0.1, 0, 1, 12, 2, 7, 0.4, 0.06, p.hot, p.glowM, 1, -3, 1);
  fx.flare(ev.x, ev.y, ev.z, 0.2, 1.3, 0.2, p.hot, 1, ADD.HEX, 1, 0.3);
  v.lights.flash(ev.x, ev.y, ev.z, p.hex, 2, 6, 0.2);
}
function shieldDown(v, ev) {
  const b = v.bubbles.find(ev.pid, 0);
  if (!b) return;
  if (ev.broken) {
    const p = pal('shield'), fx = v.fx;
    if (v.chest(ev.pid, P1)) {
      for (let i = 0, n = fx.n(30); i < n; i++) { randSphere(); fx.glow(P1.x + R.x * 1.1, P1.y - 0.2 + R.y * 1.1, P1.z + R.z * 1.1, R.x * 3.2, R.y * 3.2 + 1, R.z * 3.2, rr(0.6, 1.1), rr(0.16, 0.3), 0.05, p.hot, p.glowD, 1, 1, i % 3 ? ADD.DIAMOND : ADD.HEX, 0.9, -5, Math.random() * TAU, rr(-8, 8), 0.5); }
      fx.sparkCone(P1.x, P1.y, P1.z, 0, 0, 0, 1, 24, 3, 9, 0.6, 0.06, p.hot, p.glowM, 1, -6, 0.5);
      fx.ring(P1.x, P1.y, P1.z, 1.0, 4.2, 0.35, p.glowM, 1.4, 0.8);
      v.lights.flash(P1.x, P1.y, P1.z, p.hex, 3.2, 9, 0.3);
    }
    b.appear = Math.min(b.appear, 0.2);
  }
  b.state = 2;
}
function reflectUp(v, ev) {
  const p = pal('mirror'), fx = v.fx;
  const b = v.bubbles.acquire(ev.pid, 1); b.state = 1;
  if (!v.chest(ev.pid, P1)) return;
  fx.flare(P1.x, P1.y, P1.z, 0.5, 3.0, 0.4, p.hot, 1, ADD.GLINT, 1, 0.3);
  fx.ring(P1.x, P1.y, P1.z, 0.5, 3.4, 0.45, p.glowM, 1.1, 0.8);
  for (let i = 0, n = fx.n(14); i < n; i++) { randSphere(); fx.glow(P1.x + R.x, P1.y + R.y, P1.z + R.z, R.x * 1.5, R.y * 1.5, R.z * 1.5, 0.7, 0.16, 0.04, p.hot, p.glowM, 1, 1, ADD.DIAMOND, 1, 0, Math.random() * TAU, rr(-5, 5), 0.5); }
  v.lights.flash(P1.x, P1.y, P1.z, p.hex, 2.4, 8, 0.4);
}
function reflect(v, ev) {
  const p = pal('mirror'), fx = v.fx;
  const b = v.bubbles.find(ev.pid, 1);
  if (b && v.chest(ev.pid, P1)) b.addRipple(ev.x - P1.x, ev.y - (P1.y - 0.2), ev.z - P1.z);
  fx.flare(ev.x, ev.y, ev.z, 0.2, 1.9, 0.28, REFL.hot, 0.8, ADD.STARBURST, 1, 0.3);
  fx.flare(ev.x, ev.y, ev.z, 0.2, 1.1, 0.22, p.hot, 0.8, ADD.SOFT, 0.8, 0.2);
  fx.ring(ev.x, ev.y, ev.z, 0.2, 2.4, 0.3, p.glowM, 1.4);
  fx.sparkCone(ev.x, ev.y, ev.z, 0, 0, 0, 1, 18, 3, 10, 0.5, 0.06, REFL.hot, REFL.glowM, 1, -3, 0.6);
  v.lights.flash(ev.x, ev.y, ev.z, p.hex, 2.0, 9, 0.3);
}
function reflectDown(v, ev) {
  const b = v.bubbles.find(ev.pid, 1);
  if (b) b.state = 2;
  if (!v.chest(ev.pid, P1)) return;
  const p = pal('mirror'), fx = v.fx;
  for (let i = 0, n = fx.n(10); i < n; i++) { randSphere(); fx.glow(P1.x + R.x, P1.y + R.y, P1.z + R.z, R.x * 2.5, R.y * 2.5, R.z * 2.5, 0.6, 0.18, 0.04, p.hot, p.glowD, 1, 1, ADD.DIAMOND, 1, -2, Math.random() * TAU, rr(-7, 7), 0.4); }
}

function updateBubbles(v, dt) {
  const w = v.world;
  for (let i = 0; i < v.bubbles.items.length; i++) {
    const b = v.bubbles.items[i];
    if (b.state === 0) continue;
    const pl = w ? w.players.get(b.pid) : null;
    if (b.born < 0) b.born = v.time;
    if (b.fresh) { // initialise style once
      b.fresh = false;
      if (b.kind === 0) { const p = pal('shield'); b.setStyle(0, p.main, p.accent, 1.5); b.radius = 1.15; }
      else { const p = pal('mirror'); b.setStyle(1, p.main, REFL.accent, 1.2); b.radius = 1.35; }
      b.resetRipples();
    }
    // the world state keeps a bubble alive; events may create it slightly earlier, hence the grace period
    if (b.state === 1 && (b.seen !== v.frame || !pl) && v.time - b.born > 0.35) b.state = 2;
    if (b.state === 1) b.appear = Math.min(1, b.appear + dt * 5); else b.appear = Math.max(0, b.appear - dt * 6);
    if (b.state === 2 && b.appear <= 0.01) { v.bubbles.release(b); continue; }
    if (pl) { b.lx = pl.x; b.ly = pl.y + 0.95; b.lz = pl.z; if (b.kind === 0) b.sh = clamp01(pl.shield / (b.maxAbs || 40)); b.shT = pl.shieldT; }
    const e = easeOutBack(clamp01(b.appear));
    const s = b.radius * (0.55 + 0.45 * e);
    b.mesh.position.set(b.lx || 0, b.ly || 0, b.lz || 0); b.mesh.scale.setScalar(s);
    let a = 1;
    if (b.kind === 0) {
      a = 0.5 + 0.5 * (b.sh === undefined ? 1 : Math.max(0.35, b.sh));
      if (b.shT !== undefined && b.shT < 0.8 && b.state === 1) a *= 0.55 + 0.45 * Math.sin(v.time * 34);
    } else a = 0.9;
    if (v.isLocal(b.pid)) a *= b.kind === 0 ? 0.6 : 0.5;
    b.uniforms.uAlpha.value = a; b.uniforms.uAppear.value = clamp01(b.appear);
    b.tickRipples(dt);
  }
}

/* ============================================================ per-player state (auras, bubbles, mirror shards) */
function animPlayer(v, p, id) {
  if (!p.alive) return;
  const dt = v.dt, fx = v.fx, local = id === v.ctx.localId, q = fx.q;
  if (p.shieldT > 0) {
    const b = v.bubbles.acquire(id, 0); b.seen = v.frame; if (b.state === 2) b.state = 1;
    if (!b.maxAbs) b.maxAbs = p.shield || 40;
  }
  if (p.reflectT > 0) {
    const b = v.bubbles.acquire(id, 1); b.seen = v.frame; if (b.state === 2) b.state = 1;
    const ap = clamp01(b.appear), tt = v.time;
    for (let k = 0; k < 7; k++) {
      const a = k / 7 * TAU + tt * 0.95;
      const r = 0.5 + 0.5 * easeOutBack(ap) * 1.0;
      const rad = 0.35 + r * 0.7;
      v.mirror.add(p.x + Math.cos(a) * rad, p.y + 1.0 + Math.sin(tt * 1.7 + k * 1.3) * 0.16 + (k % 2) * 0.22, p.z + Math.sin(a) * rad,
        Math.PI / 2 - a, 0.18 * Math.sin(tt * 1.3 + k), tt * 0.8 + k, 0.36, 0.7, ap, k / 7);
    }
  }
  let a = v.auras.get(id);
  if (!a) { a = { burn: 0, poison: 0, slow: 0, regen: 0 }; v.auras.set(id, a); }
  const ymax = local ? 1.1 : 1.6;
  if (p.burnT > 0) {
    const pb = pal('fireball');
    a.burn += dt * (local ? 24 : 44) * q;
    while (a.burn >= 1) {
      a.burn -= 1; const an = Math.random() * TAU, r = 0.22 + Math.random() * 0.18;
      fx.glow(p.x + Math.cos(an) * r, p.y + 0.15 + Math.random() * ymax, p.z + Math.sin(an) * r, rr(-0.2, 0.2), rr(1.2, 2.4), rr(-0.2, 0.2), rr(0.45, 0.8), 0.7, 0.12, pb.glowM, pb.glowD, 0.9, 0.85, ADD.FLAME, 0.8, 0, 0, 0, 0.35);
      if (Math.random() < 0.3) fx.spark(p.x + Math.cos(an) * r, p.y + 0.5 + Math.random() * ymax, p.z + Math.sin(an) * r, rr(-0.5, 0.5), rr(1.5, 3), rr(-0.5, 0.5), rr(0.5, 1), 0.04, 0.015, pb.hot, pb.glowM, 1, 1, ADD.DOT, 0.5, 0);
      if (!local && Math.random() < 0.14) fx.smoke(p.x, p.y + 1.7, p.z, rr(-0.2, 0.2), 1.0, rr(-0.2, 0.2), 1.0, 0.25, 0.9, ASH_W, ASH_D, 1, 0.3, NORM.SMOKE, 1.2, 0.2, Math.random() * 6, 0.4, 0);
    }
  }
  if (p.poisonT > 0) {
    a.poison += dt * (local ? 7 : 12) * q;
    while (a.poison >= 1) {
      a.poison -= 1; const an = Math.random() * TAU, r = 0.25 + Math.random() * 0.2;
      fx.glow(p.x + Math.cos(an) * r, p.y + 0.3 + Math.random() * ymax * 0.8, p.z + Math.sin(an) * r, rr(-0.1, 0.1), rr(0.5, 1.0), rr(-0.1, 0.1), rr(0.8, 1.3), 0.08, 0.2, Math.random() < 0.5 ? LIME : PURPLE, PURPLE, 2.2, 0.85, ADD.BUBBLE, 0.4, 0, 0, 0, 0.5);
    }
  }
  if (p.slowT > 0) {
    a.slow += dt * (local ? 8 : 14) * q;
    while (a.slow >= 1) {
      a.slow -= 1; const an = Math.random() * TAU, r = 0.3 + Math.random() * 0.3;
      fx.glow(p.x + Math.cos(an) * r, p.y + 0.2 + Math.random() * ymax, p.z + Math.sin(an) * r, rr(-0.15, 0.15), rr(-0.5, 0.1), rr(-0.15, 0.15), rr(0.9, 1.5), 0.12, 0.03, WHITE, ICE_B, 1.8, 1, Math.random() < 0.5 ? ADD.DIAMOND : ADD.SPARKLE, 0.2, 0, Math.random() * 6, rr(-3, 3), 0.5);
    }
    if (!local && Math.random() < dt * 3) fx.smoke(p.x + rr(-0.3, 0.3), p.y + 0.1, p.z + rr(-0.3, 0.3), rr(-0.3, 0.3), 0.15, rr(-0.3, 0.3), 1.2, 0.3, 0.9, ICE_A, ICE_B, 1, 0.22, NORM.SMOKE, 1, 0, 0, 0.3, 0);
  }
  if (p.regenT > 0) {
    const ph = pal('heal');
    a.regen += dt * (local ? 12 : 20) * q;
    while (a.regen >= 1) {
      a.regen -= 1;
      const an = Math.random() * TAU;
      const id2 = fx.glow(p.x, p.y + 0.1 + Math.random() * 0.4, p.z, 0, rr(1.0, 1.7), 0, rr(0.9, 1.3), 0.16, 0.04, ph.hot, ph.glowM, 1, 1, Math.random() < 0.5 ? ADD.SPARKLE : ADD.SOFT, 0, 0, 0, 0, 0.4);
      v.particles.glow.orbit(id2, p.x, p.z, an, 3.6, 0.55 + Math.random() * 0.2, 0);
      if (Math.random() < 0.15) { const id3 = fx.solid(p.x, p.y + 0.2, p.z, 0, rr(0.8, 1.2), 0, 1.6, 0.2, 0.16, LEAF_A, LEAF_B, 1, 1, NORM.LEAF, 0, 0, Math.random() * 6, rr(-3, 3), 0.7); v.particles.solid.orbit(id3, p.x, p.z, an, 2.4, 0.8, 0.05); }
    }
  }
}

/* ============================================================ ice walls */
function setupWall(v, w, x, z, rot, hw, hd, h) {
  w.x = x; w.z = z; w.rot = rot; w.hw = hw; w.hd = hd; w.h = h;
  w.mesh.position.set(x, 0, z); w.mesh.rotation.set(0, rot, 0); w.mesh.scale.set(hw, h, Math.max(0.15, hd) * 1.3);
}
function wallRiseFx(v, x, z, rot, hw, hd, h) {
  const fx = v.fx, p = pal('icewall'), cx = Math.cos(rot), sx = -Math.sin(rot);
  for (let i = 0, n = fx.n(18); i < n; i++) {
    const t = (i / (n - 1)) * 2 - 1;
    fx.smoke(x + cx * t * hw, 0.15, z + sx * t * hw, rr(-0.4, 0.4), rr(0.2, 0.7), rr(-0.4, 0.4), rr(1.0, 1.7), 0.4, 1.4, ICE_A, ICE_B, 1, 0.4, NORM.SMOKE, 1.2, 0.2, Math.random() * 6, 0.4, 0);
    fx.glow(x + cx * t * hw, 0.3 + Math.random() * h * 0.5, z + sx * t * hw, 0, rr(0.5, 1.5), 0, rr(0.8, 1.3), 0.09, 0.02, WHITE, p.glowM, 1.5, 1, ADD.SPARKLE, 0.3, 0, 0, 0, 0.5);
  }
  v.decals.add(DECAL.FROST, x, z, hw * 1.15, 3.0, p.glowM, 1.2, 1, rot, 0.4);
  v.lights.flash(x, h * 0.6, z, p.hex, 3, 10, 0.5);
}
function wallUp(v, ev) {
  const w = v.walls.acquire(ev.id); w.seen = v.frame; w.hp0 = 1; w.created = v.time;
  setupWall(v, w, ev.x, ev.z, ev.rot, ev.hw, ev.hd, ev.h);
  wallRiseFx(v, ev.x, ev.z, ev.rot, ev.hw, ev.hd, ev.h);
}
function syncWall(v, ww) {
  let w = v.walls.find(ww.id);
  if (!w) {
    w = v.walls.acquire(ww.id); w.hp0 = ww.hp || 1; w.created = v.time;
    setupWall(v, w, ww.x, ww.z, ww.rot, ww.hw, ww.hd, ww.h);
    wallRiseFx(v, ww.x, ww.z, ww.rot, ww.hw, ww.hd, ww.h);
  }
  w.seen = v.frame;
  if (ww.hp > w.hp0) w.hp0 = ww.hp;
  w.hpFrac = w.hp0 > 0 ? clamp01(ww.hp / w.hp0) : 1;
}
function sweepWalls(v) {
  for (let i = 0; i < v.walls.items.length; i++) {
    const w = v.walls.items[i];
    if (w.state === 1 && w.seen !== v.frame && v.time - (w.created || 0) > 0.3) { w.state = 2; w.dyingT = 0; w.melt = true; }
  }
}
function wallHit(v, ev) {
  const w = v.walls.find(ev.id); const p = pal('icewall'), fx = v.fx;
  if (w) { w.crack = Math.min(1, w.crack + 0.12 + (ev.amount || 0) / 120); w.flash = 1; }
  fx.sparkCone(ev.x, ev.y, ev.z, 0, 0.2, 0, 1, 14, 2, 8, 0.5, 0.06, WHITE, p.glowM, 1.5, -9, 0.6);
  fx.chunks(ev.x, ev.y, ev.z, 5, 2, 5, 2, 0.14, 0.9, ICE_A, ICE_B, 1.2, NORM.SHARD, -12);
  fx.flare(ev.x, ev.y, ev.z, 0.2, 1.2, 0.16, WHITE, 1.5, ADD.GLINT, 1, 0.2);
}
function wallDown(v, ev) {
  const w = v.walls.find(ev.id); if (!w) return;
  const fx = v.fx, p = pal('icewall'), cx = Math.cos(w.rot), sx = -Math.sin(w.rot);
  if (ev.broken) {
    for (let i = 0, n = fx.n(46); i < n; i++) {
      const t = rr(-1, 1), hh = Math.random() * w.h;
      const px = w.x + cx * t * w.hw, pz = w.z + sx * t * w.hw;
      fx.solid(px, hh, pz, rr(-3, 3) + cx * t * 2, rr(1, 5), rr(-3, 3) + sx * t * 2, rr(0.8, 1.4), rr(0.18, 0.4), rr(0.1, 0.25), ICE_A, ICE_B, 1.3, 1, NORM.SHARD, 0.2, -14, Math.random() * 6, rr(-9, 9), 0.75);
      if (i % 2 === 0) fx.glow(px, hh, pz, rr(-2, 2), rr(0.5, 3), rr(-2, 2), rr(0.6, 1.0), 0.12, 0.03, WHITE, p.glowM, 2, 1, ADD.DIAMOND, 0.6, -2, Math.random() * 6, rr(-6, 6), 0.5);
    }
    fx.puffs(w.x, w.h * 0.4, w.z, 12, w.hw * 0.8, 0.6, 1.8, 0.8, 2.6, 1.3, ICE_A, ICE_B, 1, 0.45);
    fx.sparkCone(w.x, w.h * 0.5, w.z, 0, 0.3, 0, 1, 30, 3, 10, 0.7, 0.06, WHITE, p.glowM, 1.6, -9, 0.5);
    v.lights.flash(w.x, w.h * 0.6, w.z, p.hex, 3.4, 10, 0.4);
    v.walls.release(w);
  } else { w.state = 2; w.dyingT = 0; w.melt = true; }
}
function updateWalls(v, dt) {
  for (let i = 0; i < v.walls.items.length; i++) {
    const w = v.walls.items[i];
    if (w.state === 0) continue;
    const u = w.uniforms;
    w.t += dt;
    if (w.state === 1) {
      u.uRise.value = clamp01(w.t / 0.55);
      const target = w.hpFrac !== undefined ? 1 - w.hpFrac : 0;
      if (target > w.crack) w.crack = target;
      u.uCrack.value = w.crack * 0.95;
      w.flash = Math.max(0, (w.flash || 0) - dt * 4); u.uFlash.value = w.flash * 0.6;
      if (w.t < 0.6) { // frost mist while rising
        const n = Math.round(w.hw * 6 * dt * 20 * v.fx.q * 0.15 + Math.random());
        for (let k = 0; k < n; k++) { const t = rr(-1, 1); v.fx.smoke(w.x + Math.cos(w.rot) * t * w.hw, 0.1, w.z - Math.sin(w.rot) * t * w.hw, rr(-0.3, 0.3), rr(0.3, 0.8), rr(-0.3, 0.3), 1, 0.3, 1.1, ICE_A, ICE_B, 1, 0.3, NORM.SMOKE, 1, 0, 0, 0.3, 0); }
      } else if (Math.random() < dt * 4 * v.fx.q) { // occasional cold sparkle
        const t = rr(-1, 1);
        v.fx.glow(w.x + Math.cos(w.rot) * t * w.hw, rr(0.2, w.h), w.z - Math.sin(w.rot) * t * w.hw, 0, rr(-0.2, 0.3), 0, 1, 0.3, 0.05, WHITE, ICE_B, 1.8, 1, ADD.GLINT, 0, 0, 0, 0, 0.4);
      }
    } else {
      w.dyingT += dt;
      const k = w.dyingT / 0.7;
      u.uAlpha.value = Math.max(0, 1 - k); u.uRise.value = Math.max(0, 1 - k * 0.8);
      if (Math.random() < 0.6) v.fx.puffs(w.x + rr(-w.hw, w.hw) * Math.cos(w.rot), 0.2, w.z - rr(-w.hw, w.hw) * Math.sin(w.rot), 1, 0.2, 0.3, 0.3, 0.4, 1.0, 1.0, ICE_A, ICE_B, 1, 0.25);
      if (k >= 1) v.walls.release(w);
    }
  }
}

/* ============================================================ blink */
function blink(v, ev) {
  const p = pal('blink'), fx = v.fx;
  const fy = ev.fy + 1.0, ty = ev.ty + 1.0;
  // implosion at the origin
  v.lights.flash(ev.fx, fy, ev.fz, p.hex, 4, 10, 0.35);
  fx.ring(ev.fx, fy, ev.fz, 3.4, 0.2, 0.32, p.glowM, 2.2);
  fx.ring(ev.fx, fy, ev.fz, 2.2, 0.1, 0.26, p.hot, 1.6);
  for (let i = 0, n = fx.n(32); i < n; i++) { randSphere(); const r = rr(1.2, 2.2); fx.glow(ev.fx + R.x * r, fy + R.y * r, ev.fz + R.z * r, -R.x * r / 0.28, -R.y * r / 0.28, -R.z * r / 0.28, 0.28, 0.16, 0.04, p.hot, p.glowM, 1, 1, ADD.SOFT, 0, 0, 0, 0, 0.4); }
  fx.flare(ev.fx, fy, ev.fz, 0.4, 2.2, 0.3, p.hot, 1, ADD.SOFT, 1, 0.3);
  v.decals.add(DECAL.SIGIL, ev.fx, ev.fz, 1.5, 0.8, p.glowM, 1.8, 1, Math.random() * 6, 0);
  // streak
  let s = null; for (let i = 0; i < v.streaks.length; i++) if (!v.streaks[i].active) { s = v.streaks[i]; break; }
  if (s) {
    s.active = true; s.t = 0; s.dur = 0.5;
    s.slots[0] = v.rL.alloc(); s.slots[1] = v.rL.alloc();
    const dx = ev.tx - ev.fx, dy = ty - fy, dz = ev.tz - ev.fz, L = Math.hypot(dx, dy, dz) || 1;
    const hl = Math.hypot(dx, dz) || 1, ux = -dz / hl, uz = dx / hl;
    for (let k = 0; k < 2; k++) {
      const id = s.slots[k]; if (id < 0) continue;
      v.rL.startExplicit(id, 30, k === 0 ? 0.9 : 0.16, p.glowM, k === 0 ? p.glowD : WHITE, k === 0 ? 1.2 : 3.0, 0);
      for (let i = 0; i < 30; i++) {
        const t = i / 29, w = Math.sin(t * Math.PI * 3) * 0.12 * Math.sin(t * Math.PI);
        v.rL.setPoint(id, i, ev.fx + dx * t + ux * w, fy + dy * t, ev.fz + dz * t + uz * w);
      }
    }
  }
  // arrival
  v.lights.flash(ev.tx, ty, ev.tz, p.hex, 4.5, 11, 0.45);
  fx.flare(ev.tx, ty, ev.tz, 0.5, 3.4, 0.35, p.hot, 1, ADD.SOFT, 1, 0.25);
  fx.flare(ev.tx, ty, ev.tz, 0.3, 3.8, 0.4, p.glowM, 1, ADD.STARBURST, 1, 0.25);
  fx.ring(ev.tx, ty, ev.tz, 0.3, 4.0, 0.45, p.glowM, 2.4);
  fx.sparkCone(ev.tx, ty, ev.tz, 0, 0, 0, 1, 34, 4, 13, 0.65, 0.07, p.hot, p.glowM, 1, -5, 0.8);
  fx.glowCone(ev.tx, ty - 0.5, ev.tz, 0, 1, 0, 0.5, 16, 1, 4, 1.0, 0.2, 0.05, p.hot, p.glowD, 1.3, 1, ADD.SPARKLE, 0.6, 0);
  v.decals.add(DECAL.SIGIL, ev.tx, ev.tz, 1.9, 1.0, p.glowM, 2.0, 1, Math.random() * 6, 0);
  v.schedule(0.1, K.BLINK_POP, ev.tx, ty, ev.tz);
}
function updateStreaks(v, dt) {
  for (let i = 0; i < v.streaks.length; i++) {
    const s = v.streaks[i]; if (!s.active) continue;
    s.t += dt; const u = s.t / s.dur;
    if (u >= 1) { v.rL.free(s.slots[0]); v.rL.free(s.slots[1]); s.active = false; continue; }
    const a = Math.pow(1 - u, 1.3);
    for (let k = 0; k < 2; k++) if (s.slots[k] >= 0) v.rL.alphaMul[s.slots[k]] = a * (k ? 1 : 0.9);
  }
}

/* ============================================================ lightning */
const BOLT = new Float32Array(40 * 3);
function genBolt(v, b) {
  const dx = b.tx - b.ox, dy = b.ty - b.oy, dz = b.tz - b.oz, L = Math.hypot(dx, dy, dz) || 1;
  const nx = dx / L, ny = dy / L, nz = dz / L;
  // perpendicular basis
  let ux = -nz, uy = 0, uz = nx; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
  const wx = ny * uz - nz * uy, wy = nz * ux - nx * uz, wz = nx * uy - ny * ux;
  const N = 33;
  for (let i = 0; i < N; i++) { const t = i / (N - 1); BOLT[i * 3] = b.ox + dx * t; BOLT[i * 3 + 1] = b.oy + dy * t; BOLT[i * 3 + 2] = b.oz + dz * t; }
  for (let seg = 16; seg >= 1; seg >>= 1) {
    const amp = (0.05 + L * 0.012) * Math.pow(seg / 16, 0.75) * 1.4;
    for (let i = seg; i < N - 1; i += seg * 2) {
      const env = Math.sin(Math.PI * i / (N - 1));
      const a = (Math.random() * 2 - 1) * amp * env, c = (Math.random() * 2 - 1) * amp * env;
      BOLT[i * 3] += ux * a + wx * c; BOLT[i * 3 + 1] += uy * a + wy * c; BOLT[i * 3 + 2] += uz * a + wz * c;
    }
  }
  const r = v.rL;
  for (let s = 0; s < 2; s++) { const id = b.slots[s]; if (id < 0) continue; r.setCount(id, N); for (let i = 0; i < N; i++) r.setPoint(id, i, BOLT[i * 3], BOLT[i * 3 + 1], BOLT[i * 3 + 2]); }
  // forks
  for (let f = 0; f < 3; f++) {
    const id = b.slots[2 + f]; if (id < 0) continue;
    const si = 6 + Math.floor(Math.random() * 20);
    let px = BOLT[si * 3], py = BOLT[si * 3 + 1], pz = BOLT[si * 3 + 2];
    let fdx = BOLT[(si + 3) * 3] - px, fdy = BOLT[(si + 3) * 3 + 1] - py, fdz = BOLT[(si + 3) * 3 + 2] - pz;
    const fl = Math.hypot(fdx, fdy, fdz) || 1; fdx /= fl; fdy /= fl; fdz /= fl;
    const side = (Math.random() < 0.5 ? -1 : 1) * rr(0.5, 1.1);
    fdx += ux * side + (Math.random() - 0.5) * 0.4; fdy += uy * side - 0.25 + (Math.random() - 0.5) * 0.4; fdz += uz * side + (Math.random() - 0.5) * 0.4;
    const M = 12, step = (0.25 + L * 0.03);
    r.setCount(id, M);
    for (let i = 0; i < M; i++) {
      r.setPoint(id, i, px, py, pz);
      fdx += (Math.random() - 0.5) * 0.9; fdy += (Math.random() - 0.5) * 0.9; fdz += (Math.random() - 0.5) * 0.9;
      const l = Math.hypot(fdx, fdy, fdz) || 1; fdx /= l; fdy /= l; fdz /= l;
      px += fdx * step; py += fdy * step; pz += fdz * step;
    }
  }
}
function lightning(v, ev) {
  const p = pal('lightning'), fx = v.fx;
  const o = P1; tipFor(v, ev.pid, ev.x, ev.y, ev.z, o);
  let b = null; for (let i = 0; i < v.bolts.length; i++) if (!v.bolts[i].active) { b = v.bolts[i]; break; }
  if (b) {
    b.active = true; b.t = 0; b.dur = 0.36; b.strike = 0;
    b.ox = o.x; b.oy = o.y; b.oz = o.z; b.tx = ev.tx; b.ty = ev.ty; b.tz = ev.tz;
    for (let i = 0; i < 5; i++) b.slots[i] = v.rL.alloc();
    const r = v.rL;
    if (b.slots[0] >= 0) r.startExplicit(b.slots[0], 33, 1.1, p.glowM, p.glowD, 1.5, 0);
    if (b.slots[1] >= 0) r.startExplicit(b.slots[1], 33, 0.14, WHITE, p.hot, 3.5, 0);
    for (let f = 0; f < 3; f++) if (b.slots[2 + f] >= 0) r.startExplicit(b.slots[2 + f], 12, 0.09, p.hot, p.glowM, 2.2, 2);
    genBolt(v, b);
  }
  // origin + impact
  fx.flare(o.x, o.y, o.z, 0.4, 2.6, 0.16, WHITE, 3.5, ADD.GLINT, 1, 0.2);
  fx.flare(ev.tx, ev.ty, ev.tz, 0.5, 4.0, 0.24, WHITE, 3.5, ADD.SOFT, 1, 0.2);
  fx.flare(ev.tx, ev.ty, ev.tz, 0.3, 3.2, 0.28, p.glowM, 1.5, ADD.STARBURST, 1, 0.25);
  fx.sparkCone(ev.tx, ev.ty, ev.tz, 0, 0.3, 0, 1.2, 34, 4, 15, 0.55, 0.06, WHITE, p.glowM, 2, -8, 0.4);
  fx.sparkCone(o.x, o.y, o.z, 0, 0, 0, 1, 10, 2, 8, 0.3, 0.05, WHITE, p.glowM, 2, 0, 1.2);
  fx.puffs(ev.tx, ev.ty, ev.tz, 3, 0.2, 0.7, 0.4, 0.3, 1, 1.0, SMOKE_G, SMOKE_G2, 1, 0.3);
  v.lights.flash(ev.tx, ev.ty, ev.tz, p.hex, 3.6, 12, 0.32);
  v.lights.flash(o.x, o.y, o.z, p.hex, 1.6, 8, 0.2);
  if (ev.ty < 2.4) v.decals.add(DECAL.SCORCH, ev.tx, ev.tz, 0.55 + Math.random() * 0.2, 8, p.glowM, 0.9, 0.9, Math.random() * 6, 0.4);
  // radial crackle on the ground
  groundRing(v, ev.tx, ev.tz, 1.8, 0.3, p.glowM, 1.6);
}
function updateBolts(v, dt) {
  for (let i = 0; i < v.bolts.length; i++) {
    const b = v.bolts[i]; if (!b.active) continue;
    b.t += dt; const u = b.t / b.dur;
    if (u >= 1) { for (let k = 0; k < 5; k++) { v.rL.free(b.slots[k]); b.slots[k] = -1; } b.active = false; continue; }
    if (b.strike === 0 && b.t > 0.09) { b.strike = 1; genBolt(v, b); }
    else if (b.strike === 1 && b.t > 0.18) { b.strike = 2; genBolt(v, b); }
    const flick = 0.8 + 0.2 * Math.sin(b.t * 140);
    const a = Math.pow(1 - u, 1.5) * flick;
    const r = v.rL;
    if (b.slots[0] >= 0) { r.alphaMul[b.slots[0]] = a * 0.8; r.width[b.slots[0]] = 1.1 * (1 - u * 0.6); }
    if (b.slots[1] >= 0) { r.alphaMul[b.slots[1]] = Math.min(1, a * 1.6); r.width[b.slots[1]] = 0.14 * (1 - u * 0.5); }
    for (let f = 0; f < 3; f++) if (b.slots[2 + f] >= 0) r.alphaMul[b.slots[2 + f]] = a * (b.strike === 2 ? 0.7 : 1);
  }
}

/* ============================================================ meteor */
function meteorWarn(v, ev) {
  const p = pal('meteor');
  let mv = v.mvMap.get(ev.id); if (mv) return;
  mv = v.newMV(); v.mvMap.set(ev.id, mv);
  initMeteor(v, mv, ev.id, ev.x, ev.z, ev.r, ev.delay); mv.fromEvent = true; mv.seen = v.frame;
}
function initMeteor(v, mv, id, x, z, r, delay) {
  const p = pal('meteor');
  mv.id = id; mv.x = x; mv.z = z; mv.r = r || 3; mv.delay = Math.max(0.2, delay || 1.5); mv.t = 0; mv.acc = 0; mv.fromEvent = false;
  const a = id * 2.399 + 0.7; mv.dirx = Math.cos(a); mv.dirz = Math.sin(a);
  mv.decal = v.decals.add(DECAL.WARN, x, z, mv.r + 0.25, 0, p.glowM, 1.5, 1, 0, 0);
  mv.rib = v.rS.alloc();
  if (mv.rib >= 0) v.rS.startHistory(mv.rib, 0.9, 2.4, 2.2, p.hot, p.glowD, 1, 0.7);
  if (v.gfx.lights) { const h = v.gfx.lights.acquire(p.hex, 2, 22); if (h) mv.light = h; }
  meteorPos(mv, 0);
}
function meteorPos(mv, u) {
  const e = Math.pow(u, 1.75);
  const sx = mv.x + mv.dirx * 30, sy = 66, sz = mv.z + mv.dirz * 30;
  mv.px = sx + (mv.x - sx) * e; mv.py = sy + (1.0 - sy) * e; mv.pz = sz + (mv.z - sz) * e;
}
function syncZone(v, z) {
  if (z.kind === 'meteor') {
    let mv = v.mvMap.get(z.id);
    if (!mv) { mv = v.newMV(); v.mvMap.set(z.id, mv); initMeteor(v, mv, z.id, z.x, z.z, z.r, z.delay); }
    mv.seen = v.frame; mv.fromEvent = false; mv.zt = z.t; mv.zdelay = z.delay || mv.delay;
  } else if (z.kind === 'poison') {
    let zv = v.zvMap.get(z.id);
    if (!zv) { zv = v.newZV(); zv.id = z.id; zv.x = z.x; zv.z = z.z; zv.r = z.r; zv.decal = v.decals.add(DECAL.POOL, z.x, z.z, z.r * 0.98, 0, pal('poisonnova').glowM, 1.3, 1, 0, 0); v.zvMap.set(z.id, zv); }
    zv.seen = v.frame; zv.age = z.t; zv.life = z.life;
  }
}
function dropMeteor(v, mv) {
  v.decals.free(mv.decal); v.rS.stop(mv.rib); if (mv.light) { mv.light.release(); mv.light = null; }
  v.mvMap.delete(mv.id);
}
function animMeteor(v, mv) {
  const dt = v.dt, fx = v.fx, q = fx.q, p = pal('meteor');
  let u;
  if (mv.zdelay > 0 && mv.zt !== undefined && mv.seen === v.frame) u = mv.zt / mv.zdelay; else { mv.t += dt; u = mv.t / mv.delay; }
  if (mv.fromEvent && mv.t > mv.delay + 1.5) { dropMeteor(v, mv); return; }
  u = clamp01(u); if (u > 0.999) u = 0.999;
  meteorPos(mv, u);
  v.decals.setProgress(mv.decal, u, 1);
  const dx = mv.x - (mv.x + mv.dirx * 30), dz = mv.z - (mv.z + mv.dirz * 30);
  const sc = 3.0 + 3.4 * u;
  v.orbs.add(mv.px, mv.py, mv.pz, dx, -65, dz, sc, p.hot, p.glowM, p.glowD, 1.3, mv.id, 1.2);
  if (mv.rib >= 0) { v.rS.width[mv.rib] = 1.6 + 2.2 * u; v.rS.setHead(mv.rib, mv.px, mv.py, mv.pz); }
  fx.glow(mv.px, mv.py, mv.pz, 0, 0, 0, Math.max(0.05, dt * 2.2), 6 + 14 * u, 6 + 14 * u, p.glowM, p.glowM, 0.8, 0.6, ADD.SOFT, 0, 0, 0, 0, 0.2);
  mv.acc += dt * 70 * q;
  while (mv.acc >= 1) {
    mv.acc -= 1; randSphere(); const o = Math.random() * dt, s = sc * 0.4;
    fx.glow(mv.px + R.x * s - o * 0, mv.py + R.y * s, mv.pz + R.z * s, -dx * 0.05 + R.x * 2, 6 + R.y * 2, -dz * 0.05 + R.z * 2, rr(0.5, 0.9), sc * 0.6, sc * 0.2, p.glowM, p.glowD, 1, 0.7, ADD.FLAME, 1, 0, 0, 0, 0.4);
    if (Math.random() < 0.6) fx.spark(mv.px + R.x * s, mv.py + R.y * s, mv.pz + R.z * s, R.x * 6 - dx * 0.2, R.y * 6 + 14, R.z * 6 - dz * 0.2, rr(0.5, 1.1), 0.15, 0.04, p.hot, p.glowM, 1, 1, ADD.DOT, 0.5, -6);
    if (Math.random() < 0.35) fx.smoke(mv.px + R.x * s, mv.py + R.y * s, mv.pz + R.z * s, R.x, 4, R.z, rr(1.0, 1.6), sc * 0.5, sc * 1.4, ASH_W, ASH_D, 1, 0.5, NORM.SMOKE, 1.2, 0, Math.random() * 6, 0.3, 0);
  }
  // ground heat shimmer on the rim
  if (u > 0.35 && Math.random() < dt * 30 * q) {
    const a = Math.random() * TAU;
    fx.spark(mv.x + Math.cos(a) * mv.r, 0.1, mv.z + Math.sin(a) * mv.r, 0, rr(2, 4), 0, rr(0.5, 0.9), 0.08, 0.02, p.hot, p.glowM, 1, 0.8, ADD.DOT, 0.3, 0);
  }
  if (mv.light) { mv.light.setPosition(mv.px, mv.py, mv.pz); mv.light.setIntensity(2 + 8 * u); }
}
function meteorImpact(v, ev) {
  const p = pal('meteor'), fx = v.fx, x = ev.x, z = ev.z, r = ev.r || 3;
  const mv = v.mvMap.get(ev.id); if (mv) dropMeteor(v, mv);
  v.lastImpact.t = v.time; v.lastImpact.x = x; v.lastImpact.y = 0.5; v.lastImpact.z = z;
  v.lights.flash(x, 2, z, p.hex, 12, 30, 0.7);
  fx.flare(x, 1.2, z, 2, r * 3.4, 0.28, p.hot, 1.2, ADD.SOFT, 1, 0.1);
  fx.flare(x, 1.2, z, 1, r * 3.8, 0.32, p.glowM, 1.4, ADD.STARBURST, 1, 0.15);
  fx.flare(x, 1.0, z, 1, r * 2.2, 0.55, p.glowM, 1, ADD.SOFT, 0.8, 0.3);
  fx.ring(x, 0.6, z, 0.5, r * 3.2, 0.45, p.glowM, 1.8);
  groundRing(v, x, z, r * 1.7, 0.95, p.glowM, 2.8);
  v.schedule(0.12, K.RING, x, z, r * 2.4, 0xff6a2a, 1.2);
  // fire + sparks
  fx.glowCone(x, 0.5, z, 0, 0.9, 0, 1.6, 52, 3, 14, 1.0, r * 0.38, r * 0.1, p.glowM, p.glowD, 1.2, 0.9, ADD.FLAME, 1.4, 1.5);
  fx.sparkCone(x, 0.6, z, 0, 1.0, 0, 1.5, 64, 6, 24, 1.1, 0.1, p.hot, p.glowM, 1, -12, 0.35);
  fx.chunks(x, 0.5, z, 22, 5, 15, 7, 0.32, 1.6, ROCK, ROCK_D, 1, NORM.CHUNK, -18);
  // smoke column + mushroom ring
  for (let i = 0, n = fx.n(26); i < n; i++) {
    const t = i / n; const a = Math.random() * TAU, rad = Math.random() * r * 0.35;
    fx.smoke(x + Math.cos(a) * rad, 0.4 + t * 1.5, z + Math.sin(a) * rad, Math.cos(a) * rr(0.5, 3), rr(3.5, 9) * (0.5 + t), Math.sin(a) * rr(0.5, 3), rr(2.0, 3.4), r * 0.5, r * 1.7, ASH_W, ASH_D, 1, 0.62, NORM.SMOKE, 0.9, 0, Math.random() * 6, rr(-0.5, 0.5), 0);
  }
  for (let i = 0, n = fx.n(18); i < n; i++) { const a = i / n * TAU; fx.smoke(x, 0.5, z, Math.cos(a) * r * 1.9, 0.6, Math.sin(a) * r * 1.9, 1.6, r * 0.5, r * 1.3, SMOKE_G, ASH_D, 1, 0.4, NORM.DUST, 2.2, 0, Math.random() * 6, 0.3, 0); }
  v.decals.add(DECAL.SCORCH, x, z, r * 1.2, 26, p.glowM, 1.2, 1, Math.random() * 6.28, 0.35);
  v.schedule(0.45, K.EMBER_RAIN, x, z, r);
}
function meteorShake() { /* camera shake is applied by the engine from the same event */ }

/* ============================================================ beams (life drain) */
function syncBeam(v, b) {
  let bv = v.bvMap.get(b.id);
  if (!bv) {
    bv = v.newBV(); bv.id = b.id; bv.spellId = b.spellId || 'lifedrain'; bv.appear = 0;
    const p = pal(bv.spellId);
    for (let k = 0; k < 4; k++) {
      const id = v.rL.alloc(); bv.ribs[k] = id; if (id < 0) continue;
      if (k === 0) v.rL.startExplicit(id, 36, 0.3, p.glowM, p.glowM, 1.0, 0);
      else if (k === 3) v.rL.startExplicit(id, 36, 1.0, p.glowD, p.glowD, 0.8, 0);
      else v.rL.startExplicit(id, 36, 0.2, p.glowM, p.glowM, 1.3, 0);
    }
    v.bvMap.set(b.id, bv);
  }
  bv.owner = b.ownerId; bv.target = b.targetId; bv.seen = v.frame; bv.fading = false;
}
const _beamA = { x: 0, y: 0, z: 0 }, _beamB = { x: 0, y: 0, z: 0 };
function animBeam(v, bv) {
  const dt = v.dt, fx = v.fx, p = pal(bv.spellId);
  bv.appear = clamp01(bv.appear + (bv.fading ? -dt * 5 : dt * 6));
  const hasT = v.chest(bv.target, _beamA), hasO = tipFor(v, bv.owner, undefined, 0, 0, _beamB);
  if (!hasT || !hasO) { for (let k = 0; k < 4; k++) if (bv.ribs[k] >= 0) v.rL.alphaMul[bv.ribs[k]] = 0; return; }
  const dx = _beamB.x - _beamA.x, dy = _beamB.y - _beamA.y, dz = _beamB.z - _beamA.z, L = Math.hypot(dx, dy, dz) || 1;
  const nx = dx / L, ny = dy / L, nz = dz / L;
  let ux = -nz, uy = 0, uz = nx; const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
  const wx = ny * uz - nz * uy, wy = nz * ux - nx * uz, wz = nx * uy - ny * ux;
  const N = 36, t = v.time;
  for (let i = 0; i < N; i++) {
    const s = i / (N - 1), env = Math.pow(Math.sin(Math.PI * s), 0.8), rad = 0.3 * env;
    const ph = s * 11 - t * 10;
    const bx = _beamA.x + dx * s, by = _beamA.y + dy * s, bz = _beamA.z + dz * s;
    const wob = Math.sin(s * 25 - t * 14) * 0.03 * env;
    if (bv.ribs[0] >= 0) v.rL.setPoint(bv.ribs[0], i, bx + ux * wob, by + wob, bz + uz * wob);
    if (bv.ribs[3] >= 0) v.rL.setPoint(bv.ribs[3], i, bx, by, bz);
    const c1 = Math.cos(ph) * rad, s1 = Math.sin(ph) * rad;
    if (bv.ribs[1] >= 0) v.rL.setPoint(bv.ribs[1], i, bx + ux * c1 + wx * s1, by + uy * c1 + wy * s1, bz + uz * c1 + wz * s1);
    if (bv.ribs[2] >= 0) v.rL.setPoint(bv.ribs[2], i, bx - ux * c1 - wx * s1, by - uy * c1 - wy * s1, bz - uz * c1 - wz * s1);
  }
  for (let k = 0; k < 4; k++) if (bv.ribs[k] >= 0) v.rL.alphaMul[bv.ribs[k]] = bv.appear * (0.85 + 0.15 * Math.sin(t * 30 + k));
  // motes flowing from the victim to the caster
  bv.acc += dt * 70 * fx.q;
  while (bv.acc >= 1) {
    bv.acc -= 1; const s = Math.random();
    const bx = _beamA.x + dx * s, by = _beamA.y + dy * s, bz = _beamA.z + dz * s;
    const spd = 9 + Math.random() * 5;
    fx.spark(bx + rr(-0.2, 0.2), by + rr(-0.2, 0.2), bz + rr(-0.2, 0.2), nx * spd, ny * spd, nz * spd, rr(0.2, 0.35), 0.07, 0.02, p.hot, p.glowM, 1, bv.appear, ADD.DOT, 0, 0);
  }
  if (Math.random() < dt * 24 * fx.q) { randSphere(); fx.glow(_beamA.x + R.x * 0.3, _beamA.y + R.y * 0.3, _beamA.z + R.z * 0.3, R.x * 0.6 + nx * 3, R.y * 0.6 + ny * 3 + 0.5, R.z * 0.6 + nz * 3, rr(0.4, 0.7), 0.24, 0.05, p.glowM, p.glowD, 1, bv.appear, ADD.SOFT, 1, 0, 0, 0, 0.3); }
  // caster end: pulsing core + green life sparks
  const pulse = 0.55 + 0.2 * Math.sin(t * 22);
  fx.glow(_beamB.x, _beamB.y, _beamB.z, 0, 0, 0, Math.max(0.05, dt * 2.2), pulse, pulse, p.glowM, p.glowM, 1, 0.7 * bv.appear, ADD.SOFT, 0, 0, 0, 0, 0.2);
  fx.glow(_beamA.x, _beamA.y, _beamA.z, 0, 0, 0, Math.max(0.05, dt * 2.2), pulse * 1.3, pulse * 1.3, p.glowM, p.glowM, 0.9, 0.5 * bv.appear, ADD.SOFT, 0, 0, 0, 0, 0.2);
  if (Math.random() < dt * 12 * fx.q) fx.glow(_beamB.x + rr(-0.3, 0.3), _beamB.y + rr(-0.2, 0.3), _beamB.z + rr(-0.3, 0.3), 0, rr(0.8, 1.6), 0, 0.8, 0.12, 0.03, pal('heal').hot, pal('heal').glowM, 1, bv.appear, ADD.SPARKLE, 0.2, 0, 0, 0, 0.4);
}
function reapBeams(v) { _V = v; v.bvMap.forEach(reapCb); }
function reapCb(bv) {
  const v = _V;
  if (bv.fading && bv.appear <= 0.001) {
    for (let k = 0; k < 4; k++) { v.rL.free(bv.ribs[k]); bv.ribs[k] = -1; }
    v.bvMap.delete(bv.id);
  }
}
function beamStart(v, ev) {
  const p = pal(ev.spellId || 'lifedrain'), fx = v.fx;
  if (v.chest(ev.targetId, P1)) {
    fx.flare(P1.x, P1.y, P1.z, 0.3, 2.4, 0.3, p.hot, 1, ADD.SOFT, 1, 0.2);
    fx.ring(P1.x, P1.y, P1.z, 0.2, 2.4, 0.35, p.glowM, 1.2);
    fx.sparkCone(P1.x, P1.y, P1.z, 0, 0, 0, 1, 18, 2, 8, 0.5, 0.06, p.hot, p.glowM, 1, -2, 1);
    v.lights.flash(P1.x, P1.y, P1.z, p.hex, 3, 9, 0.3);
  }
}
function beamEnd(v, ev) {
  const bv = v.bvMap.get(ev.id); if (bv) bv.fading = true;
}

/* ============================================================ poison nova & zones */
function nova(v, ev) {
  const sid = ev.spellId || 'poisonnova', p = pal(sid), fx = v.fx, r = ev.r || 6, x = ev.x, z = ev.z, y = ev.y;
  const fy = Math.max(0, y - PLAYER.CHEST);
  v.lights.flash(x, y, z, p.hex, 5, 16, 0.55);
  fx.flare(x, y, z, 0.8, r * 0.9, 0.35, p.hot, 0.9, ADD.SOFT, 1, 0.2);
  fx.ring(x, y, z, 0.6, r * 1.3, 0.5, p.glowM, 1.0, 0.7);
  groundRing(v, x, z, r * 1.05, 0.8, p.glowM, 1.7);
  v.schedule(0.1, K.RING, x, z, r * 0.9, 0xb6ff3a, 0.75);
  v.decals.add(DECAL.SIGIL, x, z, r * 0.55, 1.2, p.glowM, 1.6, 1, Math.random() * 6, 0);
  // billowing toxic cloud pushed outwards along the ground
  for (let i = 0, n = fx.n(44); i < n; i++) {
    const a = Math.random() * TAU, sp = r * rr(0.6, 1.8), lime = Math.random() < 0.32;
    fx.smoke(x + Math.cos(a) * 0.4, fy + rr(0.1, 0.9), z + Math.sin(a) * 0.4, Math.cos(a) * sp, rr(0.1, 0.9), Math.sin(a) * sp, rr(1.5, 2.4), 1.0, r * 0.5 + rr(0, 1), lime ? LIME : PURPLE, lime ? PURPLE : PURPLE_D, lime ? 0.9 : 1.1, 0.55, NORM.SMOKE, 2.3, 0.1, Math.random() * 6, rr(-0.8, 0.8), 0);
  }
  // bubbles + spores bursting up, then lingering motes orbiting the centre
  fx.glowCone(x, fy + 0.3, z, 0, 1, 0, 1.2, 22, 1, 5, 1.4, 0.16, 0.3, LIME, PURPLE, 1.8, 0.85, ADD.BUBBLE, 0.6, 0.3);
  const gl = v.particles.glow;
  for (let i = 0, n = fx.n(40); i < n; i++) {
    const rad = Math.sqrt(Math.random()) * r * 0.9;
    const id = fx.glow(x, fy + rr(0.2, 1.4), z, 0, rr(0.1, 0.6), 0, rr(2.4, 3.6), 0.14, 0.05, Math.random() < 0.5 ? LIME : PURPLE, PURPLE, 2.4, 0.9, i & 1 ? ADD.SPARKLE : ADD.SOFT, 0, 0, 0, 0, 0.55);
    gl.orbit(id, x, z, Math.random() * TAU, rr(-0.7, 0.7), rad, 0);
  }
  fx.sparkCone(x, fy + 0.8, z, 0, 0.3, 0, 1.5, 26, 3, 11, 0.7, 0.06, LIME, p.glowM, 1.6, -3, 0.6);
}
function animZone(v, zv) {
  const dt = v.dt, fx = v.fx, q = fx.q, p = pal('poisonnova');
  zv.acc += dt * zv.r * zv.r * 0.16 * q;
  while (zv.acc >= 1) {
    zv.acc -= 1; const a = Math.random() * TAU, rad = Math.sqrt(Math.random()) * zv.r * 0.92;
    fx.glow(zv.x + Math.cos(a) * rad, 0.15, zv.z + Math.sin(a) * rad, rr(-0.1, 0.1), rr(0.5, 1.2), rr(-0.1, 0.1), rr(1.0, 1.8), 0.08, 0.26, Math.random() < 0.5 ? LIME : PURPLE, PURPLE, 2.0, 0.9, ADD.BUBBLE, 0.3, 0, 0, 0, 0.5);
  }
  zv.acc2 += dt * zv.r * 1.6 * q;
  while (zv.acc2 >= 1) {
    zv.acc2 -= 1; const a = Math.random() * TAU, rad = Math.sqrt(Math.random()) * zv.r * 0.9;
    fx.smoke(zv.x + Math.cos(a) * rad, 0.2, zv.z + Math.sin(a) * rad, rr(-0.3, 0.3), rr(0.2, 0.6), rr(-0.3, 0.3), rr(1.4, 2.2), 0.8, 1.9, Math.random() < 0.3 ? LIME : PURPLE, PURPLE_D, 0.8, 0.22, NORM.SMOKE, 0.8, 0, Math.random() * 6, 0.3, 0);
  }
  const rem = zv.life > 0 ? clamp01((zv.life - zv.age) / Math.max(0.5, zv.life)) : 1;
  v.decals.setProgress(zv.decal, 0, Math.min(1, rem * 4));
}
function dropZone(v, zv) { v.decals.free(zv.decal); v.zvMap.delete(zv.id); }

/* ============================================================ wind */
function gust(v, ev) {
  const p = pal('windpush'), fx = v.fx;
  const dl = Math.hypot(ev.dx, ev.dz) || 1, dx = ev.dx / dl, dz = ev.dz / dl;
  const rng = Math.max(3, ev.range || 7), half = Math.min(1.2, Math.max(0.25, (ev.angle || 0.9) * 0.5));
  const ox = ev.x, oy = ev.y, oz = ev.z;
  const px = -dz, pz = dx;
  const TEAL = lin(0x7fffe6);
  // streaks racing out of the cone
  for (let i = 0, n = fx.n(64); i < n; i++) {
    const side = rr(-1, 1) * Math.tan(half) , sp = rr(16, 30), d0 = rr(0.3, 1.5);
    const vx = dx + px * side, vz = dz + pz * side, l = Math.hypot(vx, vz);
    fx.spark(ox + dx * d0 + px * side * d0, oy + rr(-0.5, 0.5), oz + dz * d0 + pz * side * d0, vx / l * sp, rr(-1.0, 1.0), vz / l * sp, rr(0.3, 0.55), 0.07, 0.02, WHITE, TEAL, 1.6, 0.9, ADD.DOT, 1.4, 0);
  }
  for (let i = 0, n = fx.n(34); i < n; i++) {
    const side = rr(-1, 1) * Math.tan(half), sp = rr(8, 17);
    const vx = dx + px * side, vz = dz + pz * side, l = Math.hypot(vx, vz);
    fx.glow(ox + dx * 0.6, oy + rr(-0.5, 0.5), oz + dz * 0.6, vx / l * sp, rr(-0.5, 1.0), vz / l * sp, rr(0.45, 0.8), 0.5, 1.5, p.glowM, p.glowD, 0.9, 0.3, ADD.WISP, 1.6, 0, Math.atan2(vz, vx) - Math.PI / 2, 0, 0.5);
  }
  // leaves caught in the wind
  for (let i = 0, n = fx.n(14); i < n; i++) {
    const side = rr(-1, 1) * Math.tan(half), sp = rr(7, 15), vx = dx + px * side, vz = dz + pz * side, l = Math.hypot(vx, vz);
    fx.solid(ox + dx, oy + rr(-0.6, 0.4), oz + dz, vx / l * sp, rr(0.5, 3), vz / l * sp, rr(0.9, 1.5), 0.18, 0.15, LEAF_A, LEAF_B, 1, 1, NORM.LEAF, 1.2, -1.5, Math.random() * 6, rr(-10, 10), 0.7);
  }
  fx.puffs(ox + dx * 2, 0.2, oz + dz * 2, 6, 1, 0.3, 2.5, 0.5, 1.6, 1.0, SMOKE_G, SMOKE_G2, 1, 0.25, NORM.DUST);
  v.schedule(0.06, K.GUST_RING, ox + dx * rng * 0.2, oy, oz + dz * rng * 0.2);
  v.schedule(0.14, K.GUST_RING, ox + dx * rng * 0.45, oy, oz + dz * rng * 0.45);
  v.schedule(0.22, K.GUST_RING, ox + dx * rng * 0.7, oy, oz + dz * rng * 0.7);
  v.lights.flash(ox + dx, oy, oz + dz, 0xbffff0, 2.2, 9, 0.3);
  // helical ribbons expanding down the cone
  let g = null; for (let i = 0; i < v.gusts.length; i++) if (!v.gusts[i].active) { g = v.gusts[i]; break; }
  if (g) {
    g.active = true; g.t = 0; g.dur = 0.7; g.n = 5;
    const N = 30;
    for (let k = 0; k < 5; k++) {
      const id = v.rL.alloc(); g.slots[k] = id; if (id < 0) continue;
      v.rL.startExplicit(id, N, 0.16, WHITE, p.glowM, 1.6, 0);
      const ph = k / 5 * TAU;
      for (let i = 0; i < N; i++) {
        const s = i / (N - 1), d = s * rng, rad = (0.15 + s * Math.tan(half) * rng * 0.55);
        const a = ph + s * 9;
        v.rL.setPoint(id, i, ox + dx * d + px * Math.cos(a) * rad, oy + Math.sin(a) * rad * 0.8, oz + dz * d + pz * Math.cos(a) * rad);
      }
    }
  }
}
function updateGusts(v, dt) {
  for (let i = 0; i < v.gusts.length; i++) {
    const g = v.gusts[i]; if (!g.active) continue;
    g.t += dt; const u = g.t / g.dur;
    if (u >= 1) { for (let k = 0; k < 5; k++) { v.rL.free(g.slots[k]); g.slots[k] = -1; } g.active = false; continue; }
    const head = Math.min(1.25, u * 1.6), tail = Math.max(0, head - 0.5);
    for (let k = 0; k < 5; k++) { const id = g.slots[k]; if (id < 0) continue; v.rL.sweep0[id] = tail; v.rL.sweep1[id] = head; v.rL.alphaMul[id] = Math.min(1, (1 - u) * 1.8) * 0.8; }
  }
}
function knockback(v, ev) {
  if (!v.feet(ev.pid, P1)) return;
  const sp = Math.hypot(ev.vx, ev.vz); if (sp < 2) return;
  const fx = v.fx, dx = ev.vx / sp, dz = ev.vz / sp;
  fx.puffs(P1.x, P1.y + 0.15, P1.z, 6, 0.4, 0.3, 1.8, 0.5, 1.7, 0.9, SMOKE_G, SMOKE_G2, 1, 0.35, NORM.DUST);
  fx.sparkCone(P1.x, P1.y + 0.6, P1.z, -dx, 0.1, -dz, 0.4, 10, 4, 10, 0.4, 0.05, WHITE, lin(0xd8fff4), 1.4, 0, 1.5);
  groundRing(v, P1.x, P1.z, 1.6, 0.4, lin(0xd8fff4), 1.4);
}

/* ============================================================ death / respawn / fizzle / discover */
function death(v, ev) {
  if (!v.chest(ev.pid, P1)) return;
  const p = ev.spellId ? pal(ev.spellId) : pal('shield'), fx = v.fx;
  v.lights.flash(P1.x, P1.y, P1.z, 0xbfe6ff, 4.4, 12, 0.6);
  fx.flare(P1.x, P1.y, P1.z, 0.5, 3.0, 0.35, WHITE, 1.4, ADD.SOFT, 1, 0.2);
  fx.flare(P1.x, P1.y, P1.z, 0.4, 3.6, 0.4, p.glowM, 1.2, ADD.STARBURST, 1, 0.25);
  fx.ring(P1.x, P1.y, P1.z, 0.4, 4.4, 0.5, p.glowM, 1.6);
  fx.glowCone(P1.x, P1.y, P1.z, 0, 0.2, 0, 1, 40, 2, 7, 1.1, 0.28, 0.06, p.hot, p.glowM, 1, 0.9, ADD.SOFT, 1.4, 0);
  fx.sparkCone(P1.x, P1.y, P1.z, 0, 0.4, 0, 1, 26, 3, 10, 0.8, 0.06, WHITE, p.glowM, 1.4, -4, 0.6);
  const gl = v.particles.glow;
  for (let i = 0, n = fx.n(14); i < n; i++) { // soul wisps spiralling upward
    const id = fx.glow(P1.x, P1.y - 0.6 + rr(0, 0.6), P1.z, 0, rr(1.4, 3), 0, rr(1.6, 2.4), 0.9, 0.25, SOUL_A, SOUL_B, 2.0, 1, ADD.WISP, 0.1, 0, 0, 0, 0.45);
    gl.orbit(id, P1.x, P1.z, Math.random() * TAU, rr(1.5, 3) * sgn(), 0.15, 0.3);
  }
  v.feet(ev.pid, P2); groundRing(v, P2.x, P2.z, 2.8, 0.9, p.glowM, 2.0);
  fx.puffs(P1.x, P1.y - 0.5, P1.z, 5, 0.4, 0.8, 0.6, 0.5, 1.6, 1.4, SMOKE_G, SMOKE_G2, 1, 0.3);
}
function respawn(v, ev) {
  const fx = v.fx, gold = C(0xffe9a8), warm = C(0xffc86a);
  v.pillars.spawn(ev.x, ev.y, ev.z, gold, 1.0, 1.6);
  v.decals.add(DECAL.SIGIL, ev.x, ev.z, 1.9, 1.7, warm, 1.3, 1, Math.random() * 6, 0);
  groundRing(v, ev.x, ev.z, 2.4, 0.8, warm, 1.2);
  v.lights.flash(ev.x, ev.y + 1, ev.z, 0xffd88a, 4, 12, 0.9);
  fx.flare(ev.x, ev.y + 0.3, ev.z, 0.5, 2.4, 0.5, gold, 0.9, ADD.SOFT, 1, 0.3);
  const gl = v.particles.glow;
  for (let i = 0, n = fx.n(26); i < n; i++) {
    const id = fx.glow(ev.x, ev.y + 0.1, ev.z, 0, rr(2, 5), 0, rr(0.9, 1.5), 0.2, 0.04, gold, warm, 2.2, 1, i & 1 ? ADD.SPARKLE : ADD.SOFT, 0.4, 0, 0, 0, 0.4);
    gl.orbit(id, ev.x, ev.z, Math.random() * TAU, rr(2, 5), rr(0.4, 1.0), 0);
  }
}
function fizzle(v, x, y, z) {
  const fx = v.fx;
  fx.puffs(x, y, z, 6, 0.1, 0.9, 0.5, 0.12, 0.6, 0.9, SMOKE_G, SMOKE_G2, 1, 0.5, NORM.SMOKE, 0.2);
  fx.sparkCone(x, y, z, 0, 0.4, 0, 0.8, 7, 1, 3.2, 0.5, 0.04, lin(0xffa24a), SMOKE_G2, 1.2, -5, 1.2);
  fx.flare(x, y, z, 0.15, 0.6, 0.2, SMOKE_G, 0.8, ADD.SOFT, 0.6, 0.2);
}
function discoverBurst(v, colorHex) {
  const fx = v.fx, cam = v.camera;
  cam.getWorldPosition(v._tv); cam.getWorldDirection(v._tv2);
  const cx = v._tv.x + v._tv2.x * 3.2, cy = v._tv.y + v._tv2.y * 3.2, cz = v._tv.z + v._tv2.z * 3.2;
  const gold = C(0xffd36b), col = lin(colorHex || 0xffd36b), warm = C(0xffc24a);
  v.lights.flash(cx, cy, cz, 0xffd36b, 2.5, 10, 0.8);
  fx.flare(cx, cy, cz, 0.4, 2.6, 0.5, warm, 1.3, ADD.SOFT, 0.9, 0.3);
  fx.flare(cx, cy, cz, 0.3, 3.6, 0.9, gold, 1.2, ADD.STARBURST, 1, 0.4);
  fx.flare(cx, cy, cz, 0.2, 2.2, 0.9, col, 1.4, ADD.GLINT, 1, 0.4);
  fx.ring(cx, cy, cz, 0.3, 4.2, 0.8, gold, 1.0);
  fx.ring(cx, cy, cz, 0.2, 2.8, 0.6, col, 1.2);
  fx.sparkCone(cx, cy, cz, 0, 0, 0, 1, 70, 3, 11, 1.2, 0.06, warm, gold, 1.6, -2.5, 0.8);
  for (let i = 0, n = fx.n(46); i < n; i++) { // confetti diamonds in spell + gold hues
    randSphere(); const sp = rr(2, 6.5);
    const cc = i % 3 === 0 ? col : i % 3 === 1 ? gold : warm;
    fx.glow(cx, cy, cz, R.x * sp, R.y * sp + 1.5, R.z * sp, rr(1.4, 2.4), 0.14, 0.05, cc, cc, 1.6, 1, i % 4 === 0 ? ADD.SPARKLE : ADD.DIAMOND, 1.1, -2.4, Math.random() * 6, rr(-9, 9), 0.55);
  }
}

export const rec = {
  scheduled, cast, castFlash, projStart, projEnd, explode, damage, heal,
  shieldUp, shieldHit, shieldDown, reflectUp, reflect, reflectDown,
  blink, wallUp, wallHit, wallDown, meteorWarn, meteorImpact, lightning,
  beamStart, beamEnd, nova, gust, knockback, death, respawn, fizzle, discoverBurst,
  syncProjectile, syncWall, syncZone, syncBeam, sweepWalls,
  animProjectile, animMeteor, animBeam, animZone, animPlayer, dropMeteor, dropZone, reapBeams,
  updateBolts, updateGusts, updateStreaks, updateWalls, updateBubbles,
};
