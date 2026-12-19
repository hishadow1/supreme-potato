// Ground decals in ONE instanced draw call: scorch marks, shockwave rings, meteor warning circles,
// toxic pools, rune sigils and frost patches. Pre-multiplied blending lets dark scorch and additive glow coexist.
import * as THREE from 'three';

export const DECAL = { SCORCH: 0, RING: 1, WARN: 2, POOL: 3, SIGIL: 4, FROST: 5 };

const VERT = /* glsl */`
attribute vec4 iA;   // x, z, radius, type
attribute vec4 iB;   // progress, alpha, rotation, seed
attribute vec4 iC;   // rgb HDR colour, extra
varying vec2 vP;
varying vec4 vA;
varying vec4 vB;
varying vec4 vC;
void main() {
  float cs = cos(iB.z), sn = sin(iB.z);
  vec2 q = vec2(position.x * cs - position.z * sn, position.x * sn + position.z * cs) * iA.z;
  vec3 wp = vec3(iA.x + q.x, 0.03 + iA.w * 0.004, iA.y + q.y);
  vP = position.xz; vA = iA; vB = iB; vC = iC;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  if (iB.y <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const FRAG = /* glsl */`
uniform float uTime;
varying vec2 vP;
varying vec4 vA;
varying vec4 vB;
varying vec4 vC;
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { return vn(p) * 0.5 + vn(p * 2.03 + 7.1) * 0.3 + vn(p * 4.1 + 3.7) * 0.2; }
const float PI = 3.14159265;
void main() {
  float d = length(vP);
  if (d > 1.0) discard;
  float type = floor(vA.w + 0.5);
  float prog = vB.x, al = vB.y, seed = vB.w;
  vec3 col = vC.rgb;
  vec3 rgb = vec3(0.0); float a = 0.0;
  float ang = atan(vP.y, vP.x);
  if (type < 0.5) {                      // scorch
    float n = fbm(vP * 3.0 + seed * 11.0);
    float body = smoothstep(1.0, 0.25, d + (n - 0.5) * 0.7);
    float cracks = smoothstep(0.07, 0.0, abs(fbm(vP * 5.0 + seed * 5.0 + 20.0) - 0.5)) * smoothstep(1.0, 0.2, d);
    float heat = (1.0 - prog) * (1.0 - prog);
    a = body * 0.78 * al;
    rgb = vec3(0.025, 0.018, 0.02) * a + col * cracks * heat * 1.6 * al + col * body * smoothstep(0.5, 0.0, d) * heat * 0.6 * al;
  } else if (type < 1.5) {               // expanding ring shockwave
    float r = 1.0 - pow(1.0 - prog, 2.2);
    float w = 0.05 + 0.16 * (1.0 - prog);
    float ring = smoothstep(w, 0.0, abs(d - r * 0.92));
    float disc = smoothstep(r, r * 0.2, d) * 0.25 * (1.0 - prog);
    float flick = 0.8 + 0.4 * vn(vec2(ang * 3.0 + seed * 9.0, d * 6.0 - uTime * 3.0));
    float i = (ring * 1.6 * flick + disc) * (1.0 - prog) * al;
    rgb = col * i;
  } else if (type < 2.5) {               // meteor warning
    float pulse = 0.65 + 0.35 * sin(uTime * (5.0 + 12.0 * prog));
    float rim = smoothstep(0.045, 0.0, abs(d - 0.96));
    float fillR = max(prog, 0.02);
    float fill = smoothstep(fillR, fillR - 0.05, d);
    float edge = smoothstep(0.05, 0.0, abs(d - fillR)) * step(0.02, prog);
    float ticks = step(0.5, fract(ang * 24.0 / (2.0 * PI) + uTime * 0.25)) * smoothstep(0.045, 0.0, abs(d - 0.84)) * 0.9;
    float inner = smoothstep(0.03, 0.0, abs(d - 0.62)) * 0.5;
    float tri = 0.0;
    for (int k = 0; k < 3; k++) {
      float a0 = float(k) * 2.0943951 + uTime * 0.6;
      vec2 dir = vec2(cos(a0), sin(a0));
      tri += smoothstep(0.02, 0.0, abs(dot(vP, dir) - 0.3)) * step(dot(vP, vec2(-dir.y, dir.x)), 0.55) * step(-0.55, dot(vP, vec2(-dir.y, dir.x)));
    }
    float i = rim * 1.4 * pulse + fill * (0.28 + 0.5 * prog) * pulse + edge * 1.8 + ticks * pulse + inner + tri * 0.6;
    i *= smoothstep(1.0, 0.94, d);
    rgb = col * i * al;
    a = fill * 0.12 * al;
    rgb += vec3(0.1, 0.0, 0.0) * a;
  } else if (type < 3.5) {               // toxic pool
    float n = fbm(vP * 4.0 + vec2(uTime * 0.3, -uTime * 0.2) + seed * 7.0);
    float swirl = fbm(vec2(ang * 1.5 + uTime * 0.6, d * 5.0 - uTime * 0.5) + seed * 3.0);
    float edge = smoothstep(1.0, 0.55, d + (n - 0.5) * 0.4);
    float bub = smoothstep(0.12, 0.0, abs(fbm(vP * 9.0 - uTime * 0.4 + seed) - 0.55));
    vec3 lime = vec3(0.55, 1.0, 0.1);
    rgb = (mix(col, lime, swirl) * edge * 0.55 + lime * bub * edge * 0.9) * al * (0.7 + 0.3 * sin(uTime * 2.0 + seed * 6.0));
  } else if (type < 4.5) {               // rune sigil
    float ring = smoothstep(0.05, 0.0, abs(d - 0.9));
    float ring2 = smoothstep(0.03, 0.0, abs(d - 0.58)) * 0.8;
    float spokes = smoothstep(0.05, 0.0, abs(sin(ang * 3.0 + uTime * 0.8 + prog * 3.0))) * step(0.58, d) * step(d, 0.9) * 0.45;
    float star = smoothstep(0.03, 0.0, abs(sin(ang * 6.0 + 1.0) * d - 0.28 * 0.0)) * step(d, 0.58) * 0.5;
    float tick = step(0.5, fract(ang * 18.0 / (2.0 * PI))) * smoothstep(0.04, 0.0, abs(d - 0.76)) * 0.7;
    float core = smoothstep(0.35, 0.0, d) * 0.5;
    float env = smoothstep(0.0, 0.12, prog) * (1.0 - smoothstep(0.55, 1.0, prog));
    rgb = col * (ring * 1.4 + ring2 + spokes + star * 0.6 + tick + core) * env * al;
  } else {                               // frost patch
    float n = fbm(vP * 5.0 + seed * 9.0);
    float edge = smoothstep(1.0, 0.45, d + (n - 0.5) * 0.55);
    float veins = smoothstep(0.1, 0.0, abs(fbm(vP * 8.0 + seed * 4.0) - 0.5)) * edge;
    float env = smoothstep(0.0, 0.1, prog) * (1.0 - smoothstep(0.6, 1.0, prog));
    rgb = (col * edge * 0.4 + vec3(0.9, 1.0, 1.0) * veins * 1.2) * env * al;
    a = edge * 0.08 * env * al;
  }
  gl_FragColor = vec4(rgb, a);
  if (rgb.r + rgb.g + rgb.b + a < 0.003) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Decals {
  constructor(scene, cap = 48) {
    this.cap = cap;
    this.A = new Float32Array(cap * 4); this.B = new Float32Array(cap * 4); this.C = new Float32Array(cap * 4);
    this.age = new Float32Array(cap); this.life = new Float32Array(cap); this.baseAlpha = new Float32Array(cap);
    this.fadeOut = new Float32Array(cap); this.used = new Uint8Array(cap); this.manual = new Uint8Array(cap);
    this.gen = new Uint32Array(cap);
    this.hi = 0; this.next = 0; this.count = 0;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]), 3));
    geo.setIndex([0, 2, 1, 0, 3, 2]);
    this.attrA = new THREE.InstancedBufferAttribute(this.A, 4).setUsage(THREE.DynamicDrawUsage);
    this.attrB = new THREE.InstancedBufferAttribute(this.B, 4).setUsage(THREE.DynamicDrawUsage);
    this.attrC = new THREE.InstancedBufferAttribute(this.C, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iA', this.attrA); geo.setAttribute('iB', this.attrB); geo.setAttribute('iC', this.attrC);
    geo.instanceCount = 0;
    this.geometry = geo;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: { uTime: { value: 0 } },
      transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 4; this.mesh.name = 'vfx-decals';
    scene.add(this.mesh);
  }

  /**
   * Add a decal. Returns a handle id (slot | generation<<8 encoded as a number) or -1.
   * life<=0 => manual progress via setProgress(). colour is HDR {r,g,b}.
   */
  add(type, x, z, radius, life, col, k, alpha = 1, rot = 0, fadeOut = 0) {
    let i = -1;
    for (let n = 0; n < this.cap; n++) { const j = (this.next + n) % this.cap; if (!this.used[j]) { i = j; break; } }
    if (i < 0) { // recycle the oldest
      let best = 0, bage = -1;
      for (let j = 0; j < this.cap; j++) { const f = this.life[j] > 0 ? this.age[j] / this.life[j] : 0; if (f > bage) { bage = f; best = j; } }
      i = best;
    } else this.count++;
    this.next = (i + 1) % this.cap;
    this.used[i] = 1; this.age[i] = 0; this.life[i] = life > 0 ? life : 1; this.manual[i] = life > 0 ? 0 : 1; this.gen[i]++;
    this.baseAlpha[i] = alpha; this.fadeOut[i] = fadeOut;
    const o = i * 4;
    this.A[o] = x; this.A[o + 1] = z; this.A[o + 2] = radius; this.A[o + 3] = type;
    this.B[o] = 0; this.B[o + 1] = alpha; this.B[o + 2] = rot; this.B[o + 3] = Math.random();
    this.C[o] = col.r * k; this.C[o + 1] = col.g * k; this.C[o + 2] = col.b * k; this.C[o + 3] = 0;
    if (i >= this.hi) this.hi = i + 1;
    return this.gen[i] * 64 + i;
  }

  _slot(h) { if (h < 0) return -1; const i = h % 64; return (this.used[i] && this.gen[i] === Math.floor(h / 64)) ? i : -1; }
  setProgress(h, p, alphaMul = 1) { const i = this._slot(h); if (i < 0) return; this.B[i * 4] = p; this.baseAlpha[i] = alphaMul; }
  setPos(h, x, z) { const i = this._slot(h); if (i < 0) return; this.A[i * 4] = x; this.A[i * 4 + 1] = z; }
  free(h) { const i = this._slot(h); if (i < 0) return; this._kill(i); }
  _kill(i) { this.used[i] = 0; this.B[i * 4 + 1] = 0; this.count--; }

  update(dt, time) {
    this.material.uniforms.uTime.value = time;
    if (this.hi === 0) return;
    let top = 0;
    for (let i = 0; i < this.hi; i++) {
      if (!this.used[i]) continue;
      const o = i * 4;
      this.age[i] += dt;
      let p;
      if (this.manual[i]) { p = this.B[o]; } else {
        p = this.age[i] / this.life[i];
        if (p >= 1) { this._kill(i); continue; }
        this.B[o] = p;
      }
      top = i + 1;
      const fin = Math.min(1, this.age[i] / 0.08);
      let a = this.baseAlpha[i] * fin;
      const fo = this.fadeOut[i];
      if (fo > 0 && p > 1 - fo) { const u = (p - (1 - fo)) / fo; a *= 1 - u * u * (3 - 2 * u); }
      this.B[o + 1] = a;
    }
    this.hi = Math.max(top, 0);
    this.geometry.instanceCount = this.hi;
    this.attrA.needsUpdate = this.attrB.needsUpdate = this.attrC.needsUpdate = true;
  }

  clear() { for (let i = 0; i < this.cap; i++) { this.used[i] = 0; this.B[i * 4 + 1] = 0; } this.count = 0; this.hi = 0; this.geometry.instanceCount = 0; this.attrB.needsUpdate = true; }
  dispose() { this.geometry.dispose(); this.material.dispose(); this.mesh.removeFromParent(); }
}
