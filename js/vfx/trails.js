// Ribbon trails: ONE merged dynamic triangle-list mesh per pool (single draw call for every trail in the pool).
// Slots are either "history" ribbons (follow a moving emitter, tail fades) or "explicit" ribbons (caller writes the
// points: lightning bolts, beams, wind spirals, blink streaks).
import * as THREE from 'three';

const VERT = /* glsl */`
attribute vec3 aTan;
attribute vec4 aInfo;   // x = side (-1|1), y = flow coordinate, z = width, w = unused
attribute vec4 aColor;
varying vec2 vUv;
varying vec4 vCol;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 toCam = cameraPosition - wp.xyz;
  vec3 s = cross(aTan, toCam);
  float l = length(s);
  s = l > 1e-6 ? s / l : vec3(0.0, 1.0, 0.0);
  wp.xyz += s * aInfo.x * aInfo.z * 0.5;
  vUv = vec2(aInfo.y, aInfo.x);
  vCol = aColor;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

const FRAG = /* glsl */`
uniform float uTime;
uniform vec3 uFlicker;   // x = frequency along flow, y = speed, z = amount
uniform float uCoreWhite;
varying vec2 vUv;
varying vec4 vCol;
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void main() {
  float s = abs(vUv.y);
  float prof = pow(max(1.0 - s, 0.0), 1.5);
  float core = pow(max(1.0 - s, 0.0), 5.0);
  float fl = 1.0;
  if (uFlicker.z > 0.0) fl = 1.0 - uFlicker.z + uFlicker.z * 1.6 * vn(vec2(vUv.x * uFlicker.x - uTime * uFlicker.y, vUv.y * 1.3 + 3.1));
  vec3 c = vCol.rgb * prof * 0.65 + mix(vCol.rgb, vec3(1.0), uCoreWhite) * core * 1.2;
  gl_FragColor = vec4(c * fl, vCol.a * prof);
  if (gl_FragColor.a < 0.002) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class RibbonPool {
  constructor(scene, slots, P, { flicker = [3.0, 4.0, 0.0], renderOrder = 24, coreWhite = 0.3 } = {}) {
    this.slots = slots; this.P = P;
    const V = slots * P * 2;
    this.V = V;
    this.pos = new Float32Array(V * 3); this.tan = new Float32Array(V * 3);
    this.info = new Float32Array(V * 4); this.col = new Float32Array(V * 4);
    // per-slot source data
    this.pts = new Float32Array(slots * P * 3);   // centre points (history: [0] = head, newest first)
    this.age = new Float32Array(slots * P);
    this.pw = new Float32Array(slots * P);        // optional per-point width multiplier (explicit mode)
    this.mode = new Uint8Array(slots);            // 0 idle, 1 history, 2 explicit
    this.used = new Uint8Array(slots);
    this.dying = new Uint8Array(slots);
    this.n = new Int16Array(slots);
    this.maxAge = new Float32Array(slots); this.width = new Float32Array(slots); this.spacing = new Float32Array(slots);
    this.cH = new Float32Array(slots * 3); this.cT = new Float32Array(slots * 3);
    this.alphaMul = new Float32Array(slots); this.taper = new Float32Array(slots);
    this.sweep0 = new Float32Array(slots); this.sweep1 = new Float32Array(slots);
    this.shape = new Uint8Array(slots);           // explicit: 0 taper both ends, 1 constant, 2 taper tail only
    this.dirty = new Uint8Array(slots);
    this.freeList = new Int16Array(slots); this.freeTop = 0;
    for (let i = slots - 1; i >= 0; i--) this.freeList[this.freeTop++] = i;
    this.active = 0;

    const idx = new Uint32Array(slots * (P - 1) * 6);
    let k = 0;
    for (let s = 0; s < slots; s++) {
      for (let i = 0; i < P - 1; i++) {
        const a = (s * P + i) * 2;
        idx[k++] = a; idx[k++] = a + 1; idx[k++] = a + 2;
        idx[k++] = a + 1; idx[k++] = a + 3; idx[k++] = a + 2;
      }
    }
    const geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.aTan = new THREE.BufferAttribute(this.tan, 3).setUsage(THREE.DynamicDrawUsage);
    this.aInfo = new THREE.BufferAttribute(this.info, 4).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.aPos); geo.setAttribute('aTan', this.aTan);
    geo.setAttribute('aInfo', this.aInfo); geo.setAttribute('aColor', this.aCol);
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geometry = geo;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { uTime: { value: 0 }, uFlicker: { value: new THREE.Vector3(flicker[0], flicker[1], flicker[2]) }, uCoreWhite: { value: coreWhite } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = renderOrder; this.mesh.name = 'vfx-ribbons';
    scene.add(this.mesh);
  }

  alloc() {
    if (this.freeTop === 0) return -1;
    const id = this.freeList[--this.freeTop];
    this.mode[id] = 0; this.dying[id] = 0; this.n[id] = 0; this.alphaMul[id] = 1; this.sweep0[id] = 0; this.sweep1[id] = 1; this.shape[id] = 0; this.taper[id] = 1;
    this.used[id] = 1; this.dirty[id] = 0;
    this.active++;
    return id;
  }

  free(id) {
    if (id < 0 || !this.used[id]) return;
    this.used[id] = 0; this.mode[id] = 0; this.n[id] = 0; this.dying[id] = 0; this.dirty[id] = 1;
    this.freeList[this.freeTop++] = id; this.active--;
    this.needsUpload = true;
  }

  setColors(id, head, tail, k) {
    const o = id * 3;
    this.cH[o] = head.r * k; this.cH[o + 1] = head.g * k; this.cH[o + 2] = head.b * k;
    this.cT[o] = tail.r * k; this.cT[o + 1] = tail.g * k; this.cT[o + 2] = tail.b * k;
  }

  /** History ribbon that follows head(x,y,z). */
  startHistory(id, maxAge, width, spacing, head, tail, k, taper = 1) {
    this.mode[id] = 1; this.dying[id] = 0; this.n[id] = 0;
    this.maxAge[id] = maxAge; this.width[id] = width; this.spacing[id] = spacing; this.taper[id] = taper;
    this.setColors(id, head, tail, k);
  }
  setHead(id, x, y, z) {
    if (id < 0 || this.mode[id] !== 1 || this.dying[id] === 1) return;
    const P = this.P, b = id * P, pts = this.pts, age = this.age;
    let n = this.n[id];
    if (n === 0) { pts[b * 3] = x; pts[b * 3 + 1] = y; pts[b * 3 + 2] = z; age[b] = 0; this.n[id] = 1; return; }
    // commit the previous head when it moved far enough from the last committed point
    let commit = n === 1;
    if (!commit) {
      const dx = pts[b * 3] - pts[(b + 1) * 3], dy = pts[b * 3 + 1] - pts[(b + 1) * 3 + 1], dz = pts[b * 3 + 2] - pts[(b + 1) * 3 + 2];
      commit = dx * dx + dy * dy + dz * dz > this.spacing[id] * this.spacing[id];
    }
    if (commit) {
      const keep = Math.min(n, P - 1);
      pts.copyWithin((b + 1) * 3, b * 3, (b + keep) * 3);
      age.copyWithin(b + 1, b, b + keep);
      n = Math.min(n + 1, P); this.n[id] = n;
    }
    pts[b * 3] = x; pts[b * 3 + 1] = y; pts[b * 3 + 2] = z; age[b] = 0;
  }
  /** Stop emitting; the existing tail fades out then the slot frees itself. */
  stop(id) { if (id >= 0 && this.mode[id] === 1) this.dying[id] = 1; else this.free(id); }

  /** Explicit ribbon: write points into pts[id*P*3 ...] then update(). */
  startExplicit(id, n, width, c0, c1, k, shape = 0) {
    this.mode[id] = 2; this.dying[id] = 0; this.n[id] = Math.min(n, this.P); this.width[id] = width; this.shape[id] = shape;
    this.alphaMul[id] = 1; this.sweep0[id] = 0; this.sweep1[id] = 1; this.setColors(id, c0, c1, k);
    const b = id * this.P; for (let i = 0; i < this.P; i++) this.pw[b + i] = 1;
  }
  setPoint(id, i, x, y, z) { const o = (id * this.P + i) * 3; this.pts[o] = x; this.pts[o + 1] = y; this.pts[o + 2] = z; }
  setCount(id, n) { this.n[id] = Math.min(n, this.P); }

  update(dt, time) {
    this.material.uniforms.uTime.value = time;
    if (this.active === 0 && !this.needsUpload) return;
    const P = this.P;
    for (let id = 0; id < this.slots; id++) {
      const mode = this.mode[id];
      if (mode === 0) {
        if (this.dirty[id]) { this.zeroSlot(id); this.dirty[id] = 0; }
        continue;
      }
      if (mode === 1) this.writeHistory(id, dt); else this.writeExplicit(id, dt);
    }
    this.needsUpload = false;
    this.aPos.needsUpdate = this.aTan.needsUpdate = this.aInfo.needsUpdate = this.aCol.needsUpdate = true;
  }

  zeroSlot(id) {
    const P = this.P, v0 = id * P * 2;
    this.info.fill(0, v0 * 4, (v0 + P * 2) * 4);
    this.col.fill(0, v0 * 4, (v0 + P * 2) * 4);
  }

  writeHistory(id, dt) {
    const P = this.P, b = id * P, pts = this.pts, age = this.age;
    let n = this.n[id];
    const dying = this.dying[id] === 1;
    if (n <= 0) { if (dying) this.free(id); else this.zeroSlot(id); return; }
    const maxAge = this.maxAge[id];
    for (let i = (dying ? 0 : 1); i < n; i++) age[b + i] += dt;
    while (n > 0 && age[b + n - 1] > maxAge) n--;
    this.n[id] = n;
    if (n <= 1 && dying) { this.free(id); return; }
    const o = id * 3, wBase = this.width[id], taper = this.taper[id], am = this.alphaMul[id];
    let u = 0;
    for (let i = 0; i < P; i++) {
      const ii = i < n ? i : n - 1;
      const px = pts[(b + ii) * 3], py = pts[(b + ii) * 3 + 1], pz = pts[(b + ii) * 3 + 2];
      const ip = ii > 0 ? ii - 1 : ii, inx = ii < n - 1 ? ii + 1 : ii;
      let tx = pts[(b + ip) * 3] - pts[(b + inx) * 3], ty = pts[(b + ip) * 3 + 1] - pts[(b + inx) * 3 + 1], tz = pts[(b + ip) * 3 + 2] - pts[(b + inx) * 3 + 2];
      if (i > 0 && i < n) { const dx = pts[(b + i) * 3] - pts[(b + i - 1) * 3], dy = pts[(b + i) * 3 + 1] - pts[(b + i - 1) * 3 + 1], dz = pts[(b + i) * 3 + 2] - pts[(b + i - 1) * 3 + 2]; u += Math.sqrt(dx * dx + dy * dy + dz * dz); }
      let w = 0, a = 0, r = 0, g = 0, bl = 0;
      if (i < n && n > 1) {
        let an = age[b + i] / maxAge; if (an > 1) an = 1;
        const k = 1 - an;
        w = wBase * Math.pow(k, taper);
        a = am * Math.pow(k, 1.25);
        r = this.cH[o] + (this.cT[o] - this.cH[o]) * an; g = this.cH[o + 1] + (this.cT[o + 1] - this.cH[o + 1]) * an; bl = this.cH[o + 2] + (this.cT[o + 2] - this.cH[o + 2]) * an;
      }
      this.putPoint(id, i, px, py, pz, tx, ty, tz, u, w, r, g, bl, a);
    }
  }

  writeExplicit(id, dt) {
    const P = this.P, b = id * P, pts = this.pts;
    const n = this.n[id];
    if (n <= 0) { this.zeroSlot(id); return; }
    const o = id * 3, wBase = this.width[id], am = this.alphaMul[id], shape = this.shape[id];
    const s0 = this.sweep0[id], s1 = this.sweep1[id];
    let u = 0;
    for (let i = 0; i < P; i++) {
      const ii = i < n ? i : n - 1;
      const px = pts[(b + ii) * 3], py = pts[(b + ii) * 3 + 1], pz = pts[(b + ii) * 3 + 2];
      const ip = ii > 0 ? ii - 1 : ii, inx = ii < n - 1 ? ii + 1 : ii;
      const tx = pts[(b + inx) * 3] - pts[(b + ip) * 3], ty = pts[(b + inx) * 3 + 1] - pts[(b + ip) * 3 + 1], tz = pts[(b + inx) * 3 + 2] - pts[(b + ip) * 3 + 2];
      if (i > 0 && i < n) { const dx = pts[(b + i) * 3] - pts[(b + i - 1) * 3], dy = pts[(b + i) * 3 + 1] - pts[(b + i - 1) * 3 + 1], dz = pts[(b + i) * 3 + 2] - pts[(b + i - 1) * 3 + 2]; u += Math.sqrt(dx * dx + dy * dy + dz * dz); }
      let w = 0, a = 0, r = 0, g = 0, bl = 0;
      if (i < n && n > 1) {
        const t = i / (n - 1);
        let sh = 1;
        if (shape === 0) sh = Math.max(0.12, Math.pow(Math.sin(Math.PI * t), 0.55));
        else if (shape === 2) sh = Math.max(0.05, 1 - t);
        // sweep window: alpha fades in at s0 and out at s1 (used for wind spirals / reveal animations)
        let win = 1;
        if (s0 > 0 || s1 < 1) { const d = Math.min(Math.max((t - s0) / 0.12, 0), 1) * Math.min(Math.max((s1 - t) / 0.12, 0), 1); win = d; }
        w = wBase * sh * this.pw[b + i];
        a = am * win;
        r = this.cH[o] + (this.cT[o] - this.cH[o]) * t; g = this.cH[o + 1] + (this.cT[o + 1] - this.cH[o + 1]) * t; bl = this.cH[o + 2] + (this.cT[o + 2] - this.cH[o + 2]) * t;
      }
      this.putPoint(id, i, px, py, pz, tx, ty, tz, u, w, r, g, bl, a);
    }
  }

  putPoint(id, i, px, py, pz, tx, ty, tz, u, w, r, g, b, a) {
    const v = (id * this.P + i) * 2;
    for (let s = 0; s < 2; s++) {
      const vi = v + s, p3 = vi * 3, p4 = vi * 4;
      this.pos[p3] = px; this.pos[p3 + 1] = py; this.pos[p3 + 2] = pz;
      this.tan[p3] = tx; this.tan[p3 + 1] = ty; this.tan[p3 + 2] = tz;
      this.info[p4] = s === 0 ? -1 : 1; this.info[p4 + 1] = u; this.info[p4 + 2] = w; this.info[p4 + 3] = 0;
      this.col[p4] = r; this.col[p4 + 1] = g; this.col[p4 + 2] = b; this.col[p4 + 3] = a;
    }
  }

  clear() { for (let id = 0; id < this.slots; id++) if (this.mode[id] !== 0) this.free(id); }
  dispose() { this.geometry.dispose(); this.material.dispose(); this.mesh.removeFromParent(); }
}
