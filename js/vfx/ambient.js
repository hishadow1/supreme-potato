// Ambient life: fireflies, brazier embers, pollen, crystal glints, lantern halos and rune-circle motes.
// One instanced draw call; every particle is animated in the vertex shader (no per-frame CPU work except uTime).
import * as THREE from 'three';
import { makeRng } from '../../shared/math.js';
import { ARENA } from '../../shared/arena-layout.js';
import { ADD } from './atlas.js';
import { lin } from './util.js';

const VERT = /* glsl */`
attribute vec4 iBase;   // xyz anchor, w = kind
attribute vec4 iRnd;
attribute vec4 iCol;    // rgb HDR colour, a = base size
uniform float uTime;
uniform vec2 uGrid;
varying vec2 vUv;
varying vec4 vCol;
void main() {
  float kind = iBase.w, t = uTime;
  vec3 p = iBase.xyz; float size = iCol.a; float alpha = 1.0; float frame = 0.0;
  vec4 r = iRnd;
  if (kind < 0.5) {                                   // fireflies: lazy drifting loops, soft blink
    p += vec3(sin(t * 0.31 * (0.6 + r.x) + r.y * 6.283) * 2.2 + sin(t * 0.77 + r.z * 9.0) * 0.5,
              sin(t * 0.43 * (0.6 + r.z) + r.x * 6.283) * 0.7,
              cos(t * 0.27 * (0.6 + r.y) + r.z * 6.283) * 2.2 + cos(t * 0.61 + r.x * 9.0) * 0.5);
    float b = sin(t * (0.8 + r.w * 1.4) + r.x * 40.0);
    alpha = smoothstep(-0.25, 0.9, b); alpha *= alpha;
    size *= 0.7 + 0.5 * alpha;
  } else if (kind < 1.5) {                            // brazier embers
    float u = fract(t * (0.07 + 0.08 * r.x) + r.y);
    p += vec3(sin(u * 7.0 + r.z * 6.283) * 0.5 * u, u * (3.0 + r.w * 2.5), cos(u * 6.0 + r.x * 9.0) * 0.5 * u);
    alpha = sin(u * 3.14159); alpha *= alpha * (0.7 + 0.3 * sin(t * 18.0 + r.z * 50.0));
    size *= 1.0 - 0.65 * u;
  } else if (kind < 2.5) {                            // pollen
    p += vec3(sin(t * 0.13 + r.x * 6.283) * 3.0, sin(t * 0.21 + r.y * 6.283) * 1.2, cos(t * 0.11 + r.z * 6.283) * 3.0);
    alpha = 0.3 + 0.3 * sin(t * 0.9 + r.w * 30.0);
  } else if (kind < 3.5) {                            // crystal glints
    float tw = pow(max(0.0, sin(t * (0.7 + r.x * 1.2) + r.y * 40.0)), 6.0);
    alpha = tw; size *= 0.35 + tw; frame = 1.0;
  } else if (kind < 4.5) {                            // rune-circle motes
    float u = fract(t * (0.06 + 0.05 * r.x) + r.y);
    float ang = atan(p.z, p.x) + u * 1.6 * (r.z - 0.35);
    float rad = length(p.xz) * (1.0 - 0.25 * u);
    p = vec3(cos(ang) * rad, iBase.y + u * (1.6 + r.w * 1.4), sin(ang) * rad);
    alpha = sin(u * 3.14159); alpha *= alpha;
    frame = r.w > 0.8 ? 7.0 : 0.0;
  } else {                                            // lantern halo
    alpha = 0.5 + 0.2 * sin(t * 2.3 + r.x * 20.0) + 0.1 * sin(t * 7.1 + r.y * 20.0);
  }
  vec3 toCam = cameraPosition - p;
  float dist = length(toCam);
  alpha *= smoothstep(0.4, 2.0, dist);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = p + (right * position.x + up * position.y) * size;
  float col = mod(frame, uGrid.x), row = floor(frame / uGrid.x);
  vec2 puv = position.xy + 0.5;
  vUv = vec2((col + puv.x) / uGrid.x, 1.0 - (row + 1.0 - puv.y) / uGrid.y);
  vCol = vec4(iCol.rgb, alpha);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const FRAG = /* glsl */`
uniform sampler2D uMap;
varying vec2 vUv;
varying vec4 vCol;
void main() {
  float t = texture2D(uMap, vUv).r;
  gl_FragColor = vec4(vCol.rgb * t, vCol.a);
  if (gl_FragColor.a < 0.003) discard;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const KIND = { FIREFLY: 0, EMBER: 1, POLLEN: 2, GLINT: 3, RUNE: 4, LANTERN: 5 };

export class Ambient {
  constructor(scene, addTex) {
    this.scene = scene;
    this.addTex = addTex;
    this.maxInstances = 900;
    this.vis = 1;
    this.count = 0;
    this.baseArr = new Float32Array(this.maxInstances * 4);
    this.rndArr = new Float32Array(this.maxInstances * 4);
    this.colArr = new Float32Array(this.maxInstances * 4);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(this.baseArr, 4));
    geo.setAttribute('iRnd', new THREE.InstancedBufferAttribute(this.rndArr, 4));
    geo.setAttribute('iCol', new THREE.InstancedBufferAttribute(this.colArr, 4));
    geo.instanceCount = 0;
    this.geometry = geo;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { uTime: { value: 0 }, uMap: { value: addTex }, uGrid: { value: new THREE.Vector2(ADD.cols, ADD.rows) } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 8; this.mesh.name = 'vfx-ambient';
    scene.add(this.mesh);
    this.build({});
  }

  /** (Re)build instance data from arena emitter anchors. scale: tier particle scale 0..1 (instance count only). */
  build({ brazierTops, lanternPositions, crystalPositions }) {
    const rng = makeRng(4242);
    const list = []; // [kind, x,y,z, size, r,g,b]
    const R = ARENA.PLAYABLE_RADIUS;
    const disc = (rad) => { const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * rad; return [Math.cos(a) * r, Math.sin(a) * r]; };
    const warm = lin(0xffe9a0), amber = lin(0xff9a3a), pale = lin(0xfff3d0), cyan = lin(0x8fe3ff);

    for (let i = 0; i < 80; i++) { const [x, z] = disc(R + 2); list.push([KIND.FIREFLY, x, 0.6 + rng() * 3.2, z, 0.17 + rng() * 0.1, warm.r * 2.6, warm.g * 2.2, warm.b * 0.9]); }
    const tops = (brazierTops && brazierTops.length) ? brazierTops : [{ x: 11.5, y: 1.3, z: 0 }, { x: -11.5, y: 1.3, z: 0 }, { x: 0, y: 1.3, z: 11.5 }, { x: 0, y: 1.3, z: -11.5 }];
    for (const b of tops) for (let i = 0; i < 18; i++) list.push([KIND.EMBER, b.x + (rng() - 0.5) * 0.4, b.y, b.z + (rng() - 0.5) * 0.4, 0.07 + rng() * 0.06, amber.r * 3.0, amber.g * 2.2, amber.b * 1.0]);
    for (let i = 0; i < 120; i++) { const [x, z] = disc(R + 3); list.push([KIND.POLLEN, x, 0.5 + rng() * 7, z, 0.05 + rng() * 0.05, pale.r * 1.4, pale.g * 1.3, pale.b * 1.0]); }
    if (crystalPositions) for (const c of crystalPositions) {
      const col = lin(c.color ?? 0x7fd8ff);
      for (let i = 0; i < 4; i++) list.push([KIND.GLINT, c.x + (rng() - 0.5) * 1.1, (c.y ?? 0) + 0.4 + rng() * 1.8, c.z + (rng() - 0.5) * 1.1, 0.35 + rng() * 0.25, col.r * 3.2 + 0.6, col.g * 3.2 + 0.6, col.b * 3.2 + 0.6]);
    }
    for (let i = 0; i < 70; i++) { const a = rng() * Math.PI * 2, r = 0.8 + rng() * (ARENA.CENTER_RUNE_RADIUS - 0.8); list.push([KIND.RUNE, Math.cos(a) * r, 0.1, Math.sin(a) * r, 0.06 + rng() * 0.05, cyan.r * 1.6, cyan.g * 1.6, cyan.b * 1.6]); }
    // shuffle so truncating instanceCount thins every kind evenly; lanterns are placed first and always drawn
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = list[i]; list[i] = list[j]; list[j] = t; }
    const lanternCount = lanternPositions ? lanternPositions.length : 0;
    if (lanternPositions) for (let i = lanternPositions.length - 1; i >= 0; i--) { const l = lanternPositions[i]; list.unshift([KIND.LANTERN, l.x, l.y, l.z, 1.5, amber.r * 0.7, amber.g * 0.5, amber.b * 0.25]); }
    const n = Math.min(list.length, this.maxInstances);
    for (let i = 0; i < n; i++) {
      const e = list[i], o = i * 4;
      this.baseArr[o] = e[1]; this.baseArr[o + 1] = e[2]; this.baseArr[o + 2] = e[3]; this.baseArr[o + 3] = e[0];
      this.rndArr[o] = rng(); this.rndArr[o + 1] = rng(); this.rndArr[o + 2] = rng(); this.rndArr[o + 3] = rng();
      this.colArr[o] = e[5]; this.colArr[o + 1] = e[6]; this.colArr[o + 2] = e[7]; this.colArr[o + 3] = e[4];
    }
    this.count = n; this.lanterns = lanternCount; this.body = n - lanternCount;
    const g = this.geometry;
    g.getAttribute('iBase').needsUpdate = true; g.getAttribute('iRnd').needsUpdate = true; g.getAttribute('iCol').needsUpdate = true;
    this.setScale(this.vis);
  }

  /** Thin the ambient field for lower tiers (instances are pre-shuffled; lanterns come first and always stay). */
  setScale(s) {
    this.vis = s;
    this.geometry.instanceCount = this.lanterns + Math.floor((this.count - this.lanterns) * s);
  }

  update(time) { this.material.uniforms.uTime.value = time; }
  dispose() { this.geometry.dispose(); this.material.dispose(); this.mesh.removeFromParent(); }
}
