// Mesh-based VFX pieces with custom shaders: instanced projectile orbs, hex energy bubbles (shield / mirror),
// crystalline ice walls, orbiting mirror shards and light pillars. All pooled; materials share one time uniform.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { makeRng } from '../../shared/math.js';

export const NOISE_GLSL = /* glsl */`
float h31(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vn3(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1, 0, 0)), f.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), f.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
float fbm3(vec3 p) { return vn3(p) * 0.55 + vn3(p * 2.1 + 5.2) * 0.3 + vn3(p * 4.3 + 1.7) * 0.15; }
`;

const FOOTER = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

/* ===================================================================== projectile orbs (instanced) */
const ORB_VERT = /* glsl */`
attribute vec4 iHot;    // rgb + seed
attribute vec4 iMid;    // rgb + wobble
attribute vec4 iEdge;   // rgb + intensity
uniform float uTime;
varying vec3 vN; varying vec3 vW; varying vec3 vObj;
varying vec4 vHot; varying vec4 vMid; varying vec4 vEdge;
${NOISE_GLSL}
void main() {
  mat4 m = modelMatrix * instanceMatrix;
  float n = vn3(position * 2.4 + vec3(0.0, -uTime * 2.6, 0.0) + iHot.a * 13.0);
  vec3 pd = position * (1.0 + (n - 0.5) * 0.42 * iMid.a);
  float tz = max(position.z, 0.0);                 // comet tail towards +Z (instance matrix points -Z along travel)
  pd.z += tz * 0.9 * iMid.a; pd.xy *= 1.0 - 0.38 * tz * iMid.a;
  vec4 wp = m * vec4(pd, 1.0);
  vW = wp.xyz; vN = normalize(mat3(m) * normal); vObj = position;
  vHot = iHot; vMid = iMid; vEdge = iEdge;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const ORB_FRAG = /* glsl */`
uniform float uTime;
varying vec3 vN; varying vec3 vW; varying vec3 vObj;
varying vec4 vHot; varying vec4 vMid; varying vec4 vEdge;
${NOISE_GLSL}
void main() {
  vec3 V = normalize(cameraPosition - vW);
  float f = 1.0 - abs(dot(normalize(vN), V));
  float n = fbm3(vObj * 2.6 + vec3(0.0, -uTime * 3.2, 0.0) + vHot.a * 7.0);
  float core = pow(1.0 - f, 3.0);
  float heat = clamp(core * 1.25 + (n - 0.5) * 0.85, 0.0, 1.0);
  vec3 c = mix(vEdge.rgb, vMid.rgb, smoothstep(0.08, 0.55, heat));
  c = mix(c, vHot.rgb, smoothstep(0.72, 1.0, heat));
  float a = clamp(1.0 - f * f * 0.9, 0.0, 1.0) * smoothstep(0.5, 2.0, length(cameraPosition - vW));
  gl_FragColor = vec4(c * vEdge.a, a);
  ${FOOTER}
}`;

export class OrbSystem {
  constructor(scene, timeUniform, cap = 48) {
    this.cap = cap; this.n = 0;
    const g = new THREE.IcosahedronGeometry(0.5, 2);
    this.attrs = {};
    for (const k of ['iHot', 'iMid', 'iEdge']) { this.attrs[k] = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, this.attrs[k]); }
    this.material = new THREE.ShaderMaterial({
      vertexShader: ORB_VERT, fragmentShader: ORB_FRAG, uniforms: { uTime: timeUniform },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.InstancedMesh(g, this.material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 26; this.mesh.count = 0; this.mesh.name = 'vfx-orbs';
    scene.add(this.mesh);
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._p = new THREE.Vector3(); this._s = new THREE.Vector3();
    this._z = new THREE.Vector3(); this._d = new THREE.Vector3(); this._up = new THREE.Vector3(0, 1, 0);
  }
  begin() { this.n = 0; }
  /** hot/mid/edge: linear {r,g,b}; k = HDR intensity; wob = wobble amount (0..1.5) */
  add(x, y, z, dx, dy, dz, scale, hot, mid, edge, k, seed, wob = 1) {
    if (this.n >= this.cap) return;
    const i = this.n++, o = i * 4;
    this._d.set(dx, dy, dz);
    if (this._d.lengthSq() < 1e-8) this._q.identity(); else { this._m.lookAt(this._z, this._d, this._up); this._q.setFromRotationMatrix(this._m); }
    this._p.set(x, y, z); this._s.set(scale, scale, scale);
    this._m.compose(this._p, this._q, this._s);
    this.mesh.setMatrixAt(i, this._m);
    const h = this.attrs.iHot.array, m = this.attrs.iMid.array, e = this.attrs.iEdge.array;
    h[o] = hot.r; h[o + 1] = hot.g; h[o + 2] = hot.b; h[o + 3] = seed;
    m[o] = mid.r; m[o + 1] = mid.g; m[o + 2] = mid.b; m[o + 3] = wob;
    e[o] = edge.r; e[o + 1] = edge.g; e[o + 2] = edge.b; e[o + 3] = k;
  }
  end() {
    this.mesh.count = this.n;
    if (this.n > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.attrs.iHot.needsUpdate = this.attrs.iMid.needsUpdate = this.attrs.iEdge.needsUpdate = true;
    }
  }
  dispose() { this.mesh.geometry.dispose(); this.material.dispose(); this.mesh.dispose(); this.mesh.removeFromParent(); }
}

/* ===================================================================== hex energy bubbles */
const BUB_VERT = /* glsl */`
varying vec3 vN; varying vec3 vW; varying vec3 vL;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz; vN = normalize(mat3(modelMatrix) * normal); vL = normalize(position);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const BUB_FRAG = /* glsl */`
uniform float uTime, uAppear, uAlpha, uMode;
uniform vec3 uColor, uAccent;
uniform vec4 uRip[4];    // xyz = unit direction of impact, w = age (<0 inactive)
varying vec3 vN; varying vec3 vW; varying vec3 vL;
float hexEdge(vec2 p) {
  vec2 r = vec2(1.0, 1.7320508), h = r * 0.5;
  vec2 a = mod(p, r) - h, b = mod(p - h, r) - h;
  vec2 g = dot(a, a) < dot(b, b) ? a : b;
  vec2 q = abs(g);
  return 0.5 - max(dot(q, vec2(0.5, 0.8660254)), q.x);
}
void main() {
  vec3 N = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(1.0 - abs(dot(N, V)), 2.2);
  vec3 q = normalize(vL);
  vec3 w = pow(abs(q), vec3(6.0)); w /= (w.x + w.y + w.z);
  float sc = 4.2;
  float e = hexEdge(q.zy * sc) * w.x + hexEdge(q.xz * sc) * w.y + hexEdge(q.xy * sc) * w.z;
  float line = smoothstep(0.075, 0.0, e);
  float cellId = fract(sin(dot(floor(q.xy * sc * 1.3) + floor(q.zy * sc * 1.3), vec2(12.9898, 78.233))) * 43758.5453);
  float shimmer = 0.5 + 0.5 * sin(uTime * 2.0 + cellId * 6.283 + q.y * 5.0);
  float rip = 0.0;
  for (int i = 0; i < 4; i++) {
    float age = uRip[i].w;
    if (age >= 0.0) {
      float dd = acos(clamp(dot(q, uRip[i].xyz), -1.0, 1.0));
      rip += smoothstep(0.42, 0.0, abs(dd - age * 3.4)) * exp(-age * 2.2) + smoothstep(0.5, 0.0, dd) * exp(-age * 7.0) * 0.8;
    }
  }
  vec3 c; float a;
  if (uMode < 0.5) {
    float cellGlow = shimmer * 0.12 * (1.0 - line);
    c = uColor * (fres * 1.1 + 0.05 + cellGlow) + uColor * line * (0.5 + fres * 1.6) + uAccent * rip * (1.4 + line * 2.0);
    a = fres * 0.55 + 0.05 + cellGlow * 0.5 + line * (0.35 + fres * 0.5) + rip * 0.8;
  } else {
    float bands = smoothstep(0.82, 1.0, sin((q.y * 2.4 + q.x * 1.7) * 5.0 + uTime * 1.3) * 0.5 + 0.5);
    float facets = smoothstep(0.06, 0.0, abs(fract(q.y * 3.0 + q.x * 2.0 + q.z) - 0.5) - 0.46);
    c = mix(uColor, uAccent, bands) * (fres * 1.3 + 0.04) + uAccent * (bands * 0.5 + line * 0.35) * (0.4 + fres) + uAccent * rip * 2.0 + uColor * facets * 0.5;
    a = fres * 0.5 + 0.03 + bands * 0.18 + line * 0.14 + rip * 0.8 + facets * 0.1;
  }
  a = clamp(a * uAlpha * uAppear, 0.0, 1.0);
  gl_FragColor = vec4(c * uAlpha * uAppear, a);
  ${FOOTER}
}`;

export class Bubble {
  constructor(geo, timeUniform) {
    this.uniforms = {
      uTime: timeUniform, uAppear: { value: 0 }, uAlpha: { value: 1 }, uMode: { value: 0 },
      uColor: { value: new THREE.Color() }, uAccent: { value: new THREE.Color() },
      uRip: { value: [new THREE.Vector4(0, 1, 0, -1), new THREE.Vector4(0, 1, 0, -1), new THREE.Vector4(0, 1, 0, -1), new THREE.Vector4(0, 1, 0, -1)] },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: BUB_VERT, fragmentShader: BUB_FRAG, uniforms: this.uniforms,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 30; this.mesh.name = 'vfx-bubble';
    this.ripNext = 0;
    this.pid = null; this.kind = 0; this.state = 0; // 0 free, 1 up, 2 fading
    this.appear = 0; this.fade = 1; this.radius = 1.1; this.phase = 0;
  }
  setStyle(mode, color, accent, k) {
    this.uniforms.uMode.value = mode;
    this.uniforms.uColor.value.setRGB(color.r * k, color.g * k, color.b * k);
    this.uniforms.uAccent.value.setRGB(accent.r * k, accent.g * k, accent.b * k);
  }
  addRipple(dx, dy, dz) {
    const l = Math.hypot(dx, dy, dz) || 1;
    this.uniforms.uRip.value[this.ripNext].set(dx / l, dy / l, dz / l, 0);
    this.ripNext = (this.ripNext + 1) & 3;
  }
  tickRipples(dt) {
    const r = this.uniforms.uRip.value;
    for (let i = 0; i < 4; i++) if (r[i].w >= 0) { r[i].w += dt; if (r[i].w > 1.6) r[i].w = -1; }
  }
  resetRipples() { const r = this.uniforms.uRip.value; for (let i = 0; i < 4; i++) r[i].w = -1; }
}

export class BubblePool {
  constructor(scene, timeUniform, count = 14) {
    this.geo = new THREE.SphereGeometry(1, 32, 20);
    this.items = [];
    for (let i = 0; i < count; i++) { const b = new Bubble(this.geo, timeUniform); scene.add(b.mesh); this.items.push(b); }
  }
  find(pid, kind) { for (const b of this.items) if (b.state !== 0 && b.pid === pid && b.kind === kind) return b; return null; }
  acquire(pid, kind) {
    let b = this.find(pid, kind); if (b) return b;
    for (const it of this.items) if (it.state === 0) { b = it; break; }
    if (!b) { let best = null; for (const it of this.items) if (!best || it.appear < best.appear) best = it; b = best; }
    b.pid = pid; b.kind = kind; b.state = 1; b.appear = 0; b.fade = 1; b.resetRipples(); b.mesh.visible = true;
    b.fresh = true; b.born = -1; b.seen = -1; b.maxAbs = 0; b.sh = undefined; b.shT = undefined;
    return b;
  }
  release(b) { b.state = 0; b.pid = null; b.mesh.visible = false; b.uniforms.uAppear.value = 0; }
  dispose() { this.geo.dispose(); for (const b of this.items) { b.material.dispose(); b.mesh.removeFromParent(); } }
}

/* ===================================================================== ice walls */
function buildIceGeometry() {
  const rng = makeRng(77);
  const parts = [];
  const N = 11;
  const add = (x, hgt, rx, rz, tiltX, tiltZ, stag, z0 = 0) => {
    const g = new THREE.CylinderGeometry(0.02, 1, 1, 6, 2, false).toNonIndexed();
    g.translate(0, 0.5, 0);
    g.scale(rx, hgt, rz);
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tiltX, rng() * 3.0, tiltZ));
    g.applyMatrix4(m);
    g.translate(x, 0, z0);
    g.computeVertexNormals();
    const n = g.attributes.position.count;
    const s = new Float32Array(n).fill(stag);
    g.setAttribute('aStag', new THREE.BufferAttribute(s, 1));
    g.deleteAttribute('uv');
    parts.push(g);
  };
  for (let k = 0; k < N; k++) {
    const t = (k + 0.5) / N * 2 - 1;
    const hgt = (0.62 + rng() * 0.38) * (1 - 0.22 * Math.abs(t));
    add(t + (rng() - 0.5) * 0.06, hgt, 0.2 + rng() * 0.05, 0.55 + rng() * 0.2, (rng() - 0.5) * 0.18, (rng() - 0.5) * 0.22, Math.abs(t) * 0.7 + rng() * 0.2, (rng() - 0.5) * 0.3);
  }
  for (let k = 0; k < 9; k++) { // small flanking spikes for a ragged silhouette
    const t = rng() * 2 - 1;
    add(t, 0.22 + rng() * 0.28, 0.1 + rng() * 0.05, 0.25, (rng() - 0.5) * 0.5, (rng() - 0.5) * 0.5, 0.5 + rng() * 0.4, (rng() < 0.5 ? -1 : 1) * (0.6 + rng() * 0.3));
  }
  // low frozen base slab
  const slab = new THREE.BoxGeometry(2.05, 0.12, 1.5).toNonIndexed(); slab.translate(0, 0.06, 0); slab.deleteAttribute('uv');
  slab.setAttribute('aStag', new THREE.BufferAttribute(new Float32Array(slab.attributes.position.count).fill(0), 1));
  parts.push(slab);
  const geo = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return geo;
}

const ICE_VERT = /* glsl */`
attribute float aStag;
uniform float uRise;
varying vec3 vW; varying float vY;
void main() {
  float r = clamp((uRise - aStag * 0.45) / 0.55, 0.0, 1.0);
  float e = 1.0 - pow(1.0 - r, 3.0); e *= 1.0 + 0.08 * sin(r * 3.14159);
  vec3 p = position; p.y *= e; p.xz *= 0.7 + 0.3 * e;
  vY = clamp(position.y, 0.0, 1.0);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const ICE_FRAG = /* glsl */`
uniform float uTime, uCrack, uAlpha, uFlash;
varying vec3 vW; varying float vY;
${NOISE_GLSL}
void main() {
  vec3 N = normalize(cross(dFdx(vW), dFdy(vW)));
  vec3 V = normalize(cameraPosition - vW);
  if (dot(N, V) < 0.0) N = -N;
  float fres = pow(1.0 - max(dot(N, V), 0.0), 2.0);
  vec3 L = normalize(vec3(0.45, 0.8, 0.35));
  float spec = pow(max(dot(reflect(-L, N), V), 0.0), 36.0);
  float diff = 0.5 + 0.5 * dot(N, L);
  float fr = fbm3(vW * 2.2);
  vec3 deep = vec3(0.10, 0.42, 0.95), pale = vec3(0.72, 0.98, 1.0);
  vec3 c = mix(deep, pale, clamp(vY * 0.9 + fres * 0.45 + (fr - 0.5) * 0.35, 0.0, 1.0)) * (0.55 + 0.6 * diff);
  c += vec3(0.5, 0.95, 1.3) * fres * 1.3 + vec3(1.0) * spec * 2.4;
  c += vec3(0.25, 0.65, 1.0) * smoothstep(0.35, 0.0, vY) * 0.5;               // inner glow at base
  float crackLine = smoothstep(0.045, 0.0, abs(fbm3(vW * 5.5) - 0.5)) * uCrack;
  c += vec3(1.1, 1.3, 1.4) * crackLine * 1.4 + vec3(0.8, 1.0, 1.2) * uFlash;
  float a = (0.8 + fres * 0.2) * uAlpha;
  gl_FragColor = vec4(c, a);
  ${FOOTER}
}`;

export class IceWall {
  constructor(geo, timeUniform) {
    this.uniforms = { uTime: timeUniform, uRise: { value: 0 }, uCrack: { value: 0 }, uAlpha: { value: 1 }, uFlash: { value: 0 } };
    this.material = new THREE.ShaderMaterial({ vertexShader: ICE_VERT, fragmentShader: ICE_FRAG, uniforms: this.uniforms, transparent: true, depthWrite: true, side: THREE.DoubleSide, extensions: {} });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 12; this.mesh.name = 'vfx-icewall';
    this.id = -1; this.state = 0; this.t = 0; this.hp0 = 1; this.hit = 0; this.crack = 0;
    this.hw = 1; this.hd = 0.3; this.h = 2.5; this.x = 0; this.z = 0; this.rot = 0; this.dyingT = 0; this.seen = 0;
  }
}

export class IceWallPool {
  constructor(scene, timeUniform, count = 8) {
    this.geo = buildIceGeometry();
    this.items = [];
    for (let i = 0; i < count; i++) { const w = new IceWall(this.geo, timeUniform); scene.add(w.mesh); this.items.push(w); }
  }
  find(id) { for (const w of this.items) if (w.state !== 0 && w.id === id) return w; return null; }
  acquire(id) {
    let w = this.find(id); if (w) return w;
    for (const it of this.items) if (it.state === 0) { w = it; break; }
    if (!w) { w = this.items[0]; for (const it of this.items) if (it.t > w.t) w = it; }
    w.id = id; w.state = 1; w.t = 0; w.crack = 0; w.hit = 0; w.dyingT = 0; w.hpFrac = undefined; w.flash = 0; w.melt = false; w.seen = 0; w.created = 0;
    w.uniforms.uRise.value = 0; w.uniforms.uCrack.value = 0; w.uniforms.uAlpha.value = 1; w.uniforms.uFlash.value = 0;
    w.mesh.visible = true;
    return w;
  }
  release(w) { w.state = 0; w.id = -1; w.mesh.visible = false; }
  dispose() { this.geo.dispose(); for (const w of this.items) { w.material.dispose(); w.mesh.removeFromParent(); } }
}

/* ===================================================================== mirror shards (instanced) */
const MIR_VERT = /* glsl */`
attribute vec2 iA;   // x = appear 0..1, y = phase
uniform float uTime;
varying vec3 vW; varying float vAp; varying float vPh;
void main() {
  mat4 m = modelMatrix * instanceMatrix;
  vec4 wp = m * vec4(position, 1.0);
  vW = wp.xyz; vAp = iA.x; vPh = iA.y;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const MIR_FRAG = /* glsl */`
uniform float uTime;
varying vec3 vW; varying float vAp; varying float vPh;
void main() {
  vec3 N = normalize(cross(dFdx(vW), dFdy(vW)));
  vec3 V = normalize(cameraPosition - vW);
  if (dot(N, V) < 0.0) N = -N;
  float fres = pow(1.0 - max(dot(N, V), 0.0), 1.6);
  vec3 L = normalize(vec3(0.3, 0.9, 0.35));
  float spec = pow(max(dot(reflect(-L, N), V), 0.0), 18.0);
  float sweep = pow(max(0.0, sin(uTime * 2.2 + vPh * 6.283 + dot(vW, vec3(1.4, 0.6, 1.0)) * 2.0)), 10.0);
  vec3 silver = vec3(0.86, 0.92, 1.0), gold = vec3(1.0, 0.82, 0.38);
  vec3 c = mix(silver, gold, clamp(fres * 1.2 + 0.25 * N.y + 0.15, 0.0, 1.0)) * (0.55 + 0.55 * (0.5 + 0.5 * dot(N, L)));
  c += vec3(1.0, 0.95, 0.8) * (spec * 2.5 + sweep * 2.2) + gold * fres * 0.9;
  gl_FragColor = vec4(c * vAp, 1.0);
  ${FOOTER}
}`;

export class MirrorShards {
  constructor(scene, timeUniform, cap = 80) {
    this.cap = cap; this.n = 0;
    // kite shard with a folded ridge for faceting
    const v = new Float32Array([
      0, 0.5, 0.0, -0.22, 0.0, 0.03, 0, 0.0, 0.07,
      0, 0.5, 0.0, 0, 0.0, 0.07, 0.22, 0.0, 0.03,
      0, -0.5, 0.0, 0, 0.0, 0.07, -0.22, 0.0, 0.03,
      0, -0.5, 0.0, 0.22, 0.0, 0.03, 0, 0.0, 0.07,
    ]);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    this.attr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iA', this.attr);
    this.material = new THREE.ShaderMaterial({ vertexShader: MIR_VERT, fragmentShader: MIR_FRAG, uniforms: { uTime: timeUniform }, side: THREE.DoubleSide, transparent: false });
    this.mesh = new THREE.InstancedMesh(g, this.material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; this.mesh.count = 0; this.mesh.renderOrder = 28; this.mesh.name = 'vfx-mirror';
    scene.add(this.mesh);
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(0, 0, 0, 'YXZ'); this._p = new THREE.Vector3(); this._s = new THREE.Vector3();
  }
  begin() { this.n = 0; }
  add(x, y, z, yaw, tilt, roll, sx, sy, appear, phase) {
    if (this.n >= this.cap) return;
    const i = this.n++;
    this._e.set(tilt, yaw, roll); this._q.setFromEuler(this._e);
    this._p.set(x, y, z); this._s.set(sx, sy, sx);
    this._m.compose(this._p, this._q, this._s); this.mesh.setMatrixAt(i, this._m);
    this.attr.array[i * 2] = appear; this.attr.array[i * 2 + 1] = phase;
  }
  end() { this.mesh.count = this.n; if (this.n) { this.mesh.instanceMatrix.needsUpdate = true; this.attr.needsUpdate = true; } }
  dispose() { this.mesh.geometry.dispose(); this.material.dispose(); this.mesh.dispose(); this.mesh.removeFromParent(); }
}

/* ===================================================================== light pillars (respawn) */
const PIL_VERT = /* glsl */`
varying vec2 vUv; varying vec3 vW;
void main() { vUv = uv; vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`;
const PIL_FRAG = /* glsl */`
uniform float uTime, uProg;
uniform vec3 uColor;
varying vec2 vUv; varying vec3 vW;
${NOISE_GLSL}
void main() {
  float y = vUv.y;
  float rise = smoothstep(0.0, 0.25, uProg) * (1.0 - smoothstep(0.55, 1.0, uProg));
  float cut = smoothstep(uProg * 1.4 + 0.05, uProg * 1.4 - 0.1, y);
  float streak = 0.55 + 0.6 * vn3(vec3(vUv.x * 14.0, y * 3.0 - uTime * 2.4, 1.0));
  float edge = pow(abs(sin(vUv.x * 3.14159 * 2.0 * 2.0)), 0.6);
  float fadeTop = pow(1.0 - y, 1.4);
  float base = smoothstep(0.35, 0.0, y) * 0.9;
  float a = (fadeTop * 0.9 + base) * streak * rise * cut * smoothstep(0.6, 2.4, length(cameraPosition - vW));
  vec3 c = uColor * (0.7 + base * 1.0 + edge * 0.4);
  gl_FragColor = vec4(c, a * 0.6);
  ${FOOTER}
}`;

export class PillarPool {
  constructor(scene, timeUniform, count = 4) {
    this.geo = new THREE.CylinderGeometry(0.55, 0.75, 7, 20, 1, true); this.geo.translate(0, 3.5, 0);
    this.items = [];
    for (let i = 0; i < count; i++) {
      const uniforms = { uTime: timeUniform, uProg: { value: 0 }, uColor: { value: new THREE.Color() } };
      const material = new THREE.ShaderMaterial({ vertexShader: PIL_VERT, fragmentShader: PIL_FRAG, uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(this.geo, material); mesh.visible = false; mesh.frustumCulled = false; mesh.renderOrder = 27; mesh.name = 'vfx-pillar';
      scene.add(mesh);
      this.items.push({ mesh, material, uniforms, t: 0, dur: 1.4, active: false });
    }
  }
  spawn(x, y, z, color, k, dur = 1.5) {
    let p = null; for (const it of this.items) if (!it.active) { p = it; break; }
    if (!p) p = this.items[0];
    p.active = true; p.t = 0; p.dur = dur; p.mesh.visible = true; p.mesh.position.set(x, y, z);
    p.uniforms.uColor.value.setRGB(color.r * k, color.g * k, color.b * k); p.uniforms.uProg.value = 0;
    return p;
  }
  update(dt) {
    for (const p of this.items) if (p.active) {
      p.t += dt; const u = p.t / p.dur;
      if (u >= 1) { p.active = false; p.mesh.visible = false; continue; }
      p.uniforms.uProg.value = u; const s = 1 + 0.25 * Math.sin(u * 3.14159); p.mesh.scale.set(s, 1, s);
    }
  }
  clear() { for (const p of this.items) { p.active = false; p.mesh.visible = false; } }
  dispose() { this.geo.dispose(); for (const p of this.items) { p.material.dispose(); p.mesh.removeFromParent(); } }
}
