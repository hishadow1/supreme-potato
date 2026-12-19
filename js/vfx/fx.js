// Allocation-free emission helpers shared by every recipe, plus the pooled point-light flasher.
import { ADD, NORM } from './atlas.js';

const TAU = Math.PI * 2;
export const R = { x: 0, y: 0, z: 1 };
/** Fills R with a random unit vector. */
export function randSphere() {
  const u = Math.random() * 2 - 1, a = Math.random() * TAU, s = Math.sqrt(1 - u * u);
  R.x = s * Math.cos(a); R.y = u; R.z = s * Math.sin(a);
}
const rr = (a, b) => a + (b - a) * Math.random();

export class Fx {
  constructor(particles) {
    this.p = particles; this.q = 1;
  }
  /** Scale a spawn count by the quality tier (never below 1). */
  n(c) { const v = Math.round(c * this.q); return v < 1 ? 1 : v; }

  glow(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, a, frame = ADD.SOFT, drag = 0, grav = 0, rot = 0, rotV = 0, fo = 0.3) {
    return this.p.glow.emit(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, a, frame, drag, grav, rot, rotV, fo);
  }
  spark(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, a, frame = ADD.DOT, drag = 0, grav = 0, fo = 0.35) {
    return this.p.spark.emit(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, a, frame, drag, grav, 0, 0, fo);
  }
  smoke(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, a, frame = NORM.SMOKE, drag = 1, grav = 0, rot = 0, rotV = 0, fo = 0.25) {
    return this.p.smoke.emit(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, a, frame, drag, grav, rot, rotV, fo);
  }
  solid(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, a, frame = NORM.CHUNK, drag = 0.2, grav = -14, rot = 0, rotV = 0, fo = 0.7) {
    return this.p.solid.emit(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, a, frame, drag, grav, rot, rotV, fo);
  }

  /** Single billboard flash (static). */
  flare(x, y, z, s0, s1, life, col, k, frame = ADD.SOFT, a = 1, fo = 0.25) {
    this.p.glow.emit(x, y, z, 0, 0, 0, life, s0, s1, col, col, k, a, frame, 0, 0, Math.random() * TAU, 0, fo);
  }

  /** Streaks thrown in a cone around (dx,dy,dz) (spread 0..1+, zero dir => full sphere). */
  sparkCone(x, y, z, dx, dy, dz, spread, n, spMin, spMax, life, size, c0, c1, k, grav = -6, drag = 0.6) {
    n = this.n(n);
    for (let i = 0; i < n; i++) {
      randSphere();
      let vx = dx + R.x * spread, vy = dy + R.y * spread, vz = dz + R.z * spread;
      const l = Math.hypot(vx, vy, vz) || 1; const sp = rr(spMin, spMax) / l;
      this.spark(x, y, z, vx * sp, vy * sp, vz * sp, life * rr(0.6, 1.2), size, size * 0.4, c0, c1, k, 1, ADD.DOT, drag, grav);
    }
  }
  /** Soft glow sprites thrown in a cone. */
  glowCone(x, y, z, dx, dy, dz, spread, n, spMin, spMax, life, s0, s1, c0, c1, k, a, frame = ADD.SOFT, drag = 1.2, grav = 0) {
    n = this.n(n);
    for (let i = 0; i < n; i++) {
      randSphere();
      const vx = dx + R.x * spread, vy = dy + R.y * spread, vz = dz + R.z * spread;
      const l = Math.hypot(vx, vy, vz) || 1; const sp = rr(spMin, spMax) / l;
      this.glow(x + R.x * 0.05, y + R.y * 0.05, z + R.z * 0.05, vx * sp, vy * sp, vz * sp, life * rr(0.7, 1.2), s0 * rr(0.7, 1.2), s1, c0, c1, k, a, frame, drag, grav, Math.random() * TAU, rr(-2, 2));
    }
  }
  /** Billboard ring sprite that expands (or contracts when s1 < s0). */
  ring(x, y, z, s0, s1, life, col, k, a = 1) { this.p.glow.emit(x, y, z, 0, 0, 0, life, s0, s1, col, col, k, a, ADD.RING, 0, 0, 0, 0, 0.35); }
  /** Smoke puffs inside a sphere of `radius`, drifting up. */
  puffs(x, y, z, n, radius, up, spread, s0, s1, life, c0, c1, k, a, frame = NORM.SMOKE, grav = 0.3) {
    n = this.n(n);
    for (let i = 0; i < n; i++) {
      randSphere();
      this.smoke(x + R.x * radius * Math.random(), y + R.y * radius * Math.random() * 0.6, z + R.z * radius * Math.random(),
        R.x * spread, up + R.y * spread * 0.4, R.z * spread, life * rr(0.7, 1.2), s0 * rr(0.8, 1.2), s1 * rr(0.8, 1.2), c0, c1, k, a * rr(0.7, 1), frame, 1.4, grav, Math.random() * TAU, rr(-0.6, 0.6));
    }
  }
  /** Debris chunks (or any solid frame) thrown outward/upward. */
  chunks(x, y, z, n, spMin, spMax, up, size, life, c0, c1, k, frame = NORM.CHUNK, grav = -16) {
    n = this.n(n);
    for (let i = 0; i < n; i++) {
      randSphere();
      const sp = rr(spMin, spMax);
      this.solid(x, y, z, R.x * sp, Math.abs(R.y) * sp * 0.6 + up * rr(0.5, 1), R.z * sp, life * rr(0.7, 1.2), size * rr(0.6, 1.3), size * rr(0.4, 0.9), c0, c1, k, 1, frame, 0.15, grav, Math.random() * TAU, rr(-9, 9), 0.75);
    }
  }
}

/** Pooled point-light flashes on top of gfx.lights.acquire (handle may be null: silently skipped). */
export class LightFlashes {
  constructor(gfx, cap = 4) {
    this.gfx = gfx; this.cap = cap;
    this.h = new Array(cap).fill(null); this.t = new Float32Array(cap); this.dur = new Float32Array(cap); this.peak = new Float32Array(cap);
    this.n = 0;
  }
  flash(x, y, z, hex, peak, dist, dur) {
    const lights = this.gfx && this.gfx.lights; if (!lights) return;
    let slot = -1;
    for (let i = 0; i < this.cap; i++) if (!this.h[i]) { slot = i; break; }
    if (slot < 0) { // replace the weakest/most-expired
      let best = 0, bv = 1e9; for (let i = 0; i < this.cap; i++) { const v = this.peak[i] * (1 - this.t[i] / this.dur[i]); if (v < bv) { bv = v; best = i; } }
      if (bv > peak) return;
      this.h[best].release(); this.h[best] = null; slot = best;
    }
    peak *= 0.7;
    const h = lights.acquire(hex, peak, dist); if (!h) return;
    h.setPosition(x, y, z); this.h[slot] = h; this.t[slot] = 0; this.dur[slot] = dur; this.peak[slot] = peak;
  }
  update(dt) {
    for (let i = 0; i < this.cap; i++) {
      const h = this.h[i]; if (!h) continue;
      this.t[i] += dt; const u = this.t[i] / this.dur[i];
      if (u >= 1) { h.release(); this.h[i] = null; continue; }
      const f = 1 - u; h.setIntensity(this.peak[i] * f * f);
    }
  }
  clear() { for (let i = 0; i < this.cap; i++) if (this.h[i]) { this.h[i].release(); this.h[i] = null; } }
}
