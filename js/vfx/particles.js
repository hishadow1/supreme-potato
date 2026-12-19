// GPU-friendly pooled particle systems: each system is ONE instanced draw call; simulation runs on the CPU in
// preallocated typed arrays (ring buffer, zero allocation). Colours are linear HDR (values > 1 bloom).
import * as THREE from 'three';
import { ADD, NORM } from './atlas.js';

const VERT = /* glsl */`
attribute vec4 iA;   // xyz = centre, w = size
attribute vec4 iB;   // rgb = HDR colour, a = alpha + 2*frame
attribute vec4 iC;   // xyz = velocity (streak) , w = rotation (billboard)
uniform vec2 uGrid;
uniform vec2 uStretch;
varying vec2 vUv;
varying vec4 vCol;
void main() {
  float size = iA.w;
  float frame = floor(iB.a * 0.5);
  float alpha = iB.a - frame * 2.0;
  vec3 c = iA.xyz;
  vec3 toCam = cameraPosition - c;
  float dist = length(toCam);
  float near = smoothstep(0.25, 1.4, dist);
  vec3 wp;
  #ifdef STREAK
    vec3 v = iC.xyz; float sp = length(v);
    vec3 ax = sp > 0.001 ? v / sp : vec3(0.0, 1.0, 0.0);
    float len = size * uStretch.x + sp * uStretch.y;
    vec3 side = cross(ax, toCam); float sl = length(side);
    side = sl > 1e-4 ? side / sl : vec3(1.0, 0.0, 0.0);
    wp = c + side * position.x * size + ax * position.y * len;
  #else
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float cs = cos(iC.w), sn = sin(iC.w);
    vec2 p = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs);
    wp = c + (right * p.x + up * p.y) * size;
  #endif
  float col = mod(frame, uGrid.x);
  float row = floor(frame / uGrid.x);
  vec2 puv = position.xy + 0.5;
  vUv = vec2((col + puv.x) / uGrid.x, 1.0 - (row + 1.0 - puv.y) / uGrid.y);
  vCol = vec4(iB.rgb, alpha * near);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  if (size <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // dead slot: clipped
}`;

const FRAG = /* glsl */`
uniform sampler2D uMap;
varying vec2 vUv;
varying vec4 vCol;
void main() {
  vec4 t = texture2D(uMap, vUv);
  #ifdef ADDITIVE
    gl_FragColor = vec4(vCol.rgb * t.r, vCol.a);
  #else
    gl_FragColor = vec4(vCol.rgb * t.rgb, t.a * vCol.a);
  #endif
  if (gl_FragColor.a < 0.002) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function upload(at, n) { at.clearUpdateRanges(); at.addUpdateRange(0, n * 4); at.needsUpdate = true; }

let quadGeo = null;
function baseQuad() {
  if (quadGeo) return quadGeo;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  quadGeo = g; return g;
}

export class ParticleSystem {
  /**
   * @param {object} o { cap, map, grid:[cols,rows], additive, streak, stretch:[base,vel], renderOrder, floorY }
   */
  constructor(o) {
    const N = this.cap = o.cap;
    this.limit = N;
    this.additive = !!o.additive;
    this.streak = !!o.streak;
    this.floorY = o.floorY ?? 0;
    this.fadeIn = 0.06;
    // simulation state
    this.alive = new Uint8Array(N);
    this.pos = new Float32Array(N * 3); this.vel = new Float32Array(N * 3);
    this.age = new Float32Array(N); this.life = new Float32Array(N);
    this.s0 = new Float32Array(N); this.s1 = new Float32Array(N);
    this.c0 = new Float32Array(N * 3); this.c1 = new Float32Array(N * 3);
    this.alpha = new Float32Array(N); this.frame = new Float32Array(N);
    this.drag = new Float32Array(N); this.grav = new Float32Array(N);
    this.rot = new Float32Array(N); this.rotV = new Float32Array(N); this.fo = new Float32Array(N);
    // optional orbit around a vertical axis (heal spirals, tornadoes)
    this.ang = new Float32Array(N); this.angV = new Float32Array(N); this.rad = new Float32Array(N); this.radV = new Float32Array(N);
    this.cx = new Float32Array(N); this.cz = new Float32Array(N);
    this.head = 0; this.hi = 0; this.live = 0;
    // GPU buffers
    this.aA = new Float32Array(N * 4); this.aB = new Float32Array(N * 4); this.aC = new Float32Array(N * 4);
    const geo = new THREE.InstancedBufferGeometry();
    const q = baseQuad();
    geo.index = q.index; geo.setAttribute('position', q.getAttribute('position'));
    this.attrA = new THREE.InstancedBufferAttribute(this.aA, 4).setUsage(THREE.DynamicDrawUsage);
    this.attrB = new THREE.InstancedBufferAttribute(this.aB, 4).setUsage(THREE.DynamicDrawUsage);
    this.attrC = new THREE.InstancedBufferAttribute(this.aC, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iA', this.attrA); geo.setAttribute('iB', this.attrB); geo.setAttribute('iC', this.attrC);
    geo.instanceCount = 0;
    this.geometry = geo;
    const defines = {};
    if (this.additive) defines.ADDITIVE = '';
    if (this.streak) defines.STREAK = '';
    this.material = new THREE.ShaderMaterial({
      defines, vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { uMap: { value: o.map }, uGrid: { value: new THREE.Vector2(o.grid[0], o.grid[1]) }, uStretch: { value: new THREE.Vector2(o.stretch?.[0] ?? 1, o.stretch?.[1] ?? 0) } },
      transparent: true, depthWrite: false, depthTest: true,
      blending: this.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = o.renderOrder ?? 10;
    this.mesh.name = 'vfx-particles';
  }

  setLimit(n) { this.limit = Math.max(8, Math.min(this.cap, n | 0)); if (this.head >= this.limit) this.head = 0; }

  /** Emit one particle. Colours are {r,g,b} (linear); k = HDR multiplier. Returns the slot index. */
  emit(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, k, alpha, frame, drag, grav, rot, rotV, fo) {
    const i = this.head; this.head = (i + 1 >= this.limit) ? 0 : i + 1;
    if (!this.alive[i]) { this.alive[i] = 1; this.live++; }
    if (i >= this.hi) this.hi = i + 1;
    const p = i * 3;
    this.pos[p] = x; this.pos[p + 1] = y; this.pos[p + 2] = z;
    this.vel[p] = vx; this.vel[p + 1] = vy; this.vel[p + 2] = vz;
    this.age[i] = 0; this.life[i] = life > 0.01 ? life : 0.01;
    this.s0[i] = s0; this.s1[i] = s1;
    this.c0[p] = c0.r * k; this.c0[p + 1] = c0.g * k; this.c0[p + 2] = c0.b * k;
    this.c1[p] = c1.r * k; this.c1[p + 1] = c1.g * k; this.c1[p + 2] = c1.b * k;
    this.alpha[i] = alpha; this.frame[i] = frame; this.drag[i] = drag; this.grav[i] = grav;
    this.rot[i] = rot; this.rotV[i] = rotV; this.fo[i] = fo;
    this.angV[i] = 0;
    return i;
  }

  /** Make slot i orbit the vertical axis through (cx,cz). */
  orbit(i, cx, cz, ang, angV, rad, radV) {
    this.cx[i] = cx; this.cz[i] = cz; this.ang[i] = ang; this.angV[i] = angV; this.rad[i] = rad; this.radV[i] = radV;
    const p = i * 3;
    this.pos[p] = cx + Math.cos(ang) * rad; this.pos[p + 2] = cz + Math.sin(ang) * rad;
  }

  clear() {
    this.alive.fill(0); this.aA.fill(0); this.live = 0; this.head = 0;
    if (this.hi > 0) { this.attrA.clearUpdateRanges(); this.attrA.addUpdateRange(0, this.hi * 4); this.attrA.needsUpdate = true; }
    this.hi = 0; this.geometry.instanceCount = 0;
  }

  update(dt) {
    const hi = this.hi; if (hi === 0) return;
    const { alive, pos, vel, age, life, s0, s1, c0, c1, alpha, frame, drag, grav, rot, rotV, fo, aA, aB, aC } = this;
    const fin = this.fadeIn, floorY = this.floorY;
    let top = 0;
    for (let i = 0; i < hi; i++) {
      if (!alive[i]) continue;
      const a = age[i] + dt;
      const i3 = i * 3, i4 = i * 4;
      if (a >= life[i]) { alive[i] = 0; this.live--; aA[i4 + 3] = 0; continue; }
      age[i] = a; top = i + 1;
      const t = a / life[i];
      // integrate
      const dr = 1 / (1 + drag[i] * dt);
      let vx = vel[i3] * dr, vy = (vel[i3 + 1] + grav[i] * dt) * dr, vz = vel[i3 + 2] * dr;
      let x = pos[i3] + vx * dt, y = pos[i3 + 1] + vy * dt, z = pos[i3 + 2] + vz * dt;
      if (this.angV[i] !== 0) {
        const an = this.ang[i] + this.angV[i] * dt; this.ang[i] = an;
        const r = Math.max(0, this.rad[i] + this.radV[i] * dt); this.rad[i] = r;
        x = this.cx[i] + Math.cos(an) * r; z = this.cz[i] + Math.sin(an) * r;
      }
      if (y < floorY && grav[i] < 0) { y = floorY; vy = -vy * 0.32; vx *= 0.65; vz *= 0.65; }
      vel[i3] = vx; vel[i3 + 1] = vy; vel[i3 + 2] = vz;
      pos[i3] = x; pos[i3 + 1] = y; pos[i3 + 2] = z;
      rot[i] += rotV[i] * dt;
      // appearance
      const e = 1 - (1 - t) * (1 - t);
      const size = s0[i] + (s1[i] - s0[i]) * e;
      let al = alpha[i];
      if (t < fin) al *= t / fin;
      const f0 = fo[i];
      if (t > f0) { const u = (t - f0) / (1 - f0); al *= 1 - u * u * (3 - 2 * u); }
      aA[i4] = x; aA[i4 + 1] = y; aA[i4 + 2] = z; aA[i4 + 3] = size;
      aB[i4] = c0[i3] + (c1[i3] - c0[i3]) * t; aB[i4 + 1] = c0[i3 + 1] + (c1[i3 + 1] - c0[i3 + 1]) * t; aB[i4 + 2] = c0[i3 + 2] + (c1[i3 + 2] - c0[i3 + 2]) * t;
      aB[i4 + 3] = al + frame[i] * 2;
      aC[i4] = vx; aC[i4 + 1] = vy; aC[i4 + 2] = vz; aC[i4 + 3] = rot[i];
    }
    this.hi = top;
    const n = Math.max(top, hi); // upload the tail we just zeroed too
    this.geometry.instanceCount = top;
    if (top > 0) { upload(this.attrA, n); upload(this.attrB, n); upload(this.attrC, n); }
  }

  dispose() { this.geometry.dispose(); this.material.dispose(); this.mesh.removeFromParent(); }
}

/**
 * Facade over the four systems used by every recipe:
 *  glow  - additive soft sprites (sparks, flares, glyphs, spirals)
 *  spark - additive streaks stretched along velocity
 *  smoke - normal-blended soft puffs (smoke, dust, mist)
 *  solid - normal-blended textured bits (debris, leaves, ice shards, bubbles)
 */
export class Particles {
  constructor(scene, addTex, normTex, capacityScale = 1) {
    const cap = (n) => Math.round(n * capacityScale);
    this.glow = new ParticleSystem({ cap: cap(2600), map: addTex, grid: [ADD.cols, ADD.rows], additive: true, renderOrder: 22 });
    this.spark = new ParticleSystem({ cap: cap(900), map: addTex, grid: [ADD.cols, ADD.rows], additive: true, streak: true, stretch: [1.4, 0.055], renderOrder: 23 });
    this.smoke = new ParticleSystem({ cap: cap(900), map: normTex, grid: [NORM.cols, NORM.rows], additive: false, renderOrder: 18 });
    this.solid = new ParticleSystem({ cap: cap(700), map: normTex, grid: [NORM.cols, NORM.rows], additive: false, renderOrder: 19, floorY: 0.04 });
    this.systems = [this.glow, this.spark, this.smoke, this.solid];
    for (const s of this.systems) scene.add(s.mesh);
    this.total = this.systems.reduce((a, s) => a + s.cap, 0);
  }

  setTier(scale) {
    for (const s of this.systems) s.setLimit(Math.floor(s.cap * scale));
  }
  get live() { return this.glow.live + this.spark.live + this.smoke.live + this.solid.live; }

  update(dt) { for (const s of this.systems) s.update(dt); }
  clear() { for (const s of this.systems) s.clear(); }
  dispose() { for (const s of this.systems) s.dispose(); }
}
