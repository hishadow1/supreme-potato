// Custom post pipeline: HDR scene target -> threshold + dual-Kawase bloom chain -> one composite pass
// (tone map, split-tone grade, vignette, chroma, flash, low-HP, draw-mode) -> optional FXAA to screen.
import * as THREE from 'three';
import { PALETTE } from '../../shared/constants.js';

const FS_VERT = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const BLOOM_FIRST = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThreshold; uniform float uKnee;
varying vec2 vUv;
vec3 prefilter(vec3 c) {
  float b = max(max(c.r, c.g), c.b);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float m = mix(l, b, 0.6);
  float soft = clamp(m - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  float w = max(soft, m - uThreshold) / max(m, 1e-4);
  return c * w;
}
void main() {
  vec3 a = prefilter(texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb);
  vec3 b = prefilter(texture2D(tSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb);
  vec3 c = prefilter(texture2D(tSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb);
  vec3 d = prefilter(texture2D(tSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb);
  vec3 s = (a + b + c + d) * 0.25;
  s = min(s, vec3(24.0));
  gl_FragColor = vec4(s, 1.0);
}`;

const BLOOM_DOWN = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 s = texture2D(tSrc, vUv).rgb * 4.0;
  s += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
  gl_FragColor = vec4(s * 0.125, 1.0);
}`;

const BLOOM_UP = /* glsl */`
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uGain;
varying vec2 vUv;
void main() {
  vec3 s = texture2D(tSrc, vUv + uTexel * vec2(-1.0, 0.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2( 1.0, 0.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2( 0.0,-1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2( 0.0, 1.0)).rgb;
  s += 2.0 * texture2D(tSrc, vUv + uTexel * vec2(-0.5,-0.5)).rgb;
  s += 2.0 * texture2D(tSrc, vUv + uTexel * vec2( 0.5,-0.5)).rgb;
  s += 2.0 * texture2D(tSrc, vUv + uTexel * vec2(-0.5, 0.5)).rgb;
  s += 2.0 * texture2D(tSrc, vUv + uTexel * vec2( 0.5, 0.5)).rgb;
  gl_FragColor = vec4(s * (uGain / 12.0), 1.0);
}`;

const COMPOSITE = /* glsl */`
uniform sampler2D tScene; uniform sampler2D tBloom;
uniform float uBloom; uniform float uChroma; uniform float uExposure;
uniform vec4 uFlash; uniform float uLowHp; uniform float uDraw; uniform float uVig;
uniform float uTime; uniform float uAspect;
varying vec2 vUv;
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec2 uv = vUv;
  vec2 cc = uv - 0.5;
  vec3 col;
  if (uChroma > 0.0005) {
    vec2 off = cc * uChroma * (0.35 + dot(cc, cc) * 4.0);
    col = vec3(texture2D(tScene, uv + off).r, texture2D(tScene, uv).g, texture2D(tScene, uv - off).b);
  } else {
    col = texture2D(tScene, uv).rgb;
  }
  if (uBloom > 0.0) col += texture2D(tBloom, uv).rgb * uBloom;
  col *= uExposure;
  vec3 m = aces(col);
  float l = dot(m, vec3(0.2126, 0.7152, 0.0722));
  m *= mix(vec3(0.90, 0.93, 1.10), vec3(1.06, 1.01, 0.93), smoothstep(0.08, 0.7, l));
  m = mix(vec3(l), m, 1.03);
  m = m * m * (3.0 - 2.0 * m) * 0.35 + m * 0.65;
  m = mix(m, vec3(l) * vec3(0.82, 0.95, 1.25), uDraw * 0.42);
  m *= 1.0 - uDraw * 0.1;
  float rr = length(cc * vec2(1.0, 0.92));
  float vig = smoothstep(0.32, 0.92, rr);
  m *= 1.0 - vig * (uVig + uDraw * 0.28);
  if (uLowHp > 0.001) {
    float rv = smoothstep(0.18, 0.85, rr);
    m = mix(m, vec3(dot(m, vec3(0.33))) * vec3(1.0, 0.82, 0.82), uLowHp * 0.25);
    m = m * (1.0 - rv * uLowHp * 0.55) + vec3(0.62, 0.02, 0.05) * rv * rv * uLowHp;
  }
  m = mix(m, uFlash.rgb, uFlash.a);
  m += (hash12(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5) / 255.0;
  gl_FragColor = vec4(toSrgb(m), 1.0);
}`;

const FXAA = /* glsl */`
uniform sampler2D tLdr; uniform vec2 uInv;
varying vec2 vUv;
#define FXAA_REDUCE_MIN (1.0 / 128.0)
#define FXAA_REDUCE_MUL (1.0 / 8.0)
#define FXAA_SPAN_MAX 8.0
void main() {
  vec3 luma = vec3(0.299, 0.587, 0.114);
  vec3 rgbNW = texture2D(tLdr, vUv + vec2(-1.0, -1.0) * uInv).rgb;
  vec3 rgbNE = texture2D(tLdr, vUv + vec2( 1.0, -1.0) * uInv).rgb;
  vec3 rgbSW = texture2D(tLdr, vUv + vec2(-1.0,  1.0) * uInv).rgb;
  vec3 rgbSE = texture2D(tLdr, vUv + vec2( 1.0,  1.0) * uInv).rgb;
  vec3 rgbM  = texture2D(tLdr, vUv).rgb;
  float lNW = dot(rgbNW, luma), lNE = dot(rgbNE, luma), lSW = dot(rgbSW, luma), lSE = dot(rgbSE, luma), lM = dot(rgbM, luma);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  vec2 dir;
  dir.x = -((lNW + lNE) - (lSW + lSE));
  dir.y =  ((lNW + lSW) - (lNE + lSE));
  float dirReduce = max((lNW + lNE + lSW + lSE) * (0.25 * FXAA_REDUCE_MUL), FXAA_REDUCE_MIN);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = min(vec2(FXAA_SPAN_MAX), max(vec2(-FXAA_SPAN_MAX), dir * rcpDirMin)) * uInv;
  vec3 rgbA = 0.5 * (texture2D(tLdr, vUv + dir * (1.0 / 3.0 - 0.5)).rgb + texture2D(tLdr, vUv + dir * (2.0 / 3.0 - 0.5)).rgb);
  vec3 rgbB = rgbA * 0.5 + 0.25 * (texture2D(tLdr, vUv + dir * -0.5).rgb + texture2D(tLdr, vUv + dir * 0.5).rgb);
  float lB = dot(rgbB, luma);
  gl_FragColor = vec4((lB < lMin || lB > lMax) ? rgbA : rgbB, 1.0);
}`;

function fsMaterial(fragmentShader, uniforms, extra = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: FS_VERT, fragmentShader, uniforms,
    depthTest: false, depthWrite: false, toneMapped: false, fog: false, ...extra,
  });
}

const MAX_LEVELS = 5;

export class Post {
  constructor(renderer) {
    this.renderer = renderer;
    renderer.autoClear = false;
    this.width = 2; this.height = 2;
    this.hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
    // Switches (set by Gfx from the quality tier). Changing them never recompiles anything.
    this.bloomOn = true; this.fxaaOn = true; this.chromaOn = true;
    this.bloomStrength = 0.42; this.bloomThreshold = this.hdr ? 1.0 : 0.8; this.bloomKnee = 0.4; this.exposure = 1.0; this.vignette = 0.42;
    this.passes = 0;

    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    tri.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    this._geo = tri;
    this._mesh = new THREE.Mesh(tri, null);
    this._mesh.frustumCulled = false;
    this._scene = new THREE.Scene();
    this._scene.add(this._mesh);
    this._cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this._black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
    this._black.needsUpdate = true;

    this.mFirst = fsMaterial(BLOOM_FIRST, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1 }, uKnee: { value: 0.4 } });
    this.mDown = fsMaterial(BLOOM_DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.mUp = fsMaterial(BLOOM_UP, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uGain: { value: 1 } }, {
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.mComp = fsMaterial(COMPOSITE, {
      tScene: { value: null }, tBloom: { value: this._black },
      uBloom: { value: 0 }, uChroma: { value: 0 }, uExposure: { value: 1 },
      uFlash: { value: new THREE.Vector4() }, uLowHp: { value: 0 }, uDraw: { value: 0 }, uVig: { value: 0.4 },
      uTime: { value: 0 }, uAspect: { value: 1 },
    });
    this.mFxaa = fsMaterial(FXAA, { tLdr: { value: null }, uInv: { value: new THREE.Vector2() } });

    this.rtScene = null; this.rtLdr = null; this.bloomRT = []; this.levels = 0;
    this._flashCol = new THREE.Color();
    this._clear = new THREE.Color(PALETTE.fog);
  }

  _makeRT(w, h, { type, depth = false, linear = true }) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      type, format: THREE.RGBAFormat, depthBuffer: depth, stencilBuffer: false, samples: 0,
      minFilter: linear ? THREE.LinearFilter : THREE.NearestFilter, magFilter: linear ? THREE.LinearFilter : THREE.NearestFilter,
      generateMipmaps: false, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    });
    return rt;
  }

  setSize(w, h) {
    w = Math.max(2, w | 0); h = Math.max(2, h | 0);
    if (w === this.width && h === this.height && this.rtScene) return;
    this.width = w; this.height = h;
    const hdrType = this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
    if (!this.rtScene) this.rtScene = this._makeRT(w, h, { type: hdrType, depth: true });
    else this.rtScene.setSize(w, h);
    if (this.rtLdr) this.rtLdr.setSize(w, h);
    this._buildBloom();
  }

  _buildBloom() {
    const hdrType = this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
    let bw = Math.max(1, this.width >> 1), bh = Math.max(1, this.height >> 1);
    let levels = 0;
    const sizes = [];
    while (levels < MAX_LEVELS && bw >= 4 && bh >= 4) { sizes.push([bw, bh]); bw >>= 1; bh >>= 1; levels++; }
    this.levels = Math.max(1, levels);
    if (!sizes.length) sizes.push([2, 2]);
    while (this.bloomRT.length > sizes.length) this.bloomRT.pop().dispose();
    for (let i = 0; i < sizes.length; i++) {
      if (this.bloomRT[i]) this.bloomRT[i].setSize(sizes[i][0], sizes[i][1]);
      else this.bloomRT[i] = this._makeRT(sizes[i][0], sizes[i][1], { type: hdrType });
    }
    this.levels = sizes.length;
  }

  _ensureLdr() {
    if (!this.rtLdr) this.rtLdr = this._makeRT(this.width, this.height, { type: THREE.UnsignedByteType });
  }

  _pass(material, target) {
    const r = this.renderer;
    this._mesh.material = material;
    r.setRenderTarget(target);
    r.render(this._scene, this._cam);
    this.passes++;
  }

  /**
   * Renders the scene through the pipeline.
   * p: { time, chroma, flash:{r,g,b,a}, lowHp, draw } with all values already smoothed by Gfx.
   */
  render(scene, camera, p, forceAll = false) {
    const r = this.renderer;
    const bloom = (this.bloomOn || forceAll) && this.levels > 0;
    const fxaa = this.fxaaOn || forceAll;
    const chroma = (this.chromaOn || forceAll) ? p.chroma : 0;
    this.passes = 0;

    r.setRenderTarget(this.rtScene);
    r.setClearColor(this._clear, 1);
    r.clear(true, true, false);
    r.render(scene, camera);
    this.sceneCalls = r.info.render.calls;
    this.sceneTris = r.info.render.triangles;

    if (bloom) {
      const rt = this.bloomRT;
      const f = this.mFirst.uniforms;
      f.tSrc.value = this.rtScene.texture;
      f.uTexel.value.set(1 / this.width, 1 / this.height);
      f.uThreshold.value = this.bloomThreshold; f.uKnee.value = this.bloomKnee;
      this._pass(this.mFirst, rt[0]);
      const d = this.mDown.uniforms;
      for (let i = 1; i < this.levels; i++) {
        d.tSrc.value = rt[i - 1].texture;
        d.uTexel.value.set(1 / rt[i - 1].width, 1 / rt[i - 1].height);
        this._pass(this.mDown, rt[i]);
      }
      const u = this.mUp.uniforms;
      for (let i = this.levels - 2; i >= 0; i--) {
        u.tSrc.value = rt[i + 1].texture;
        u.uTexel.value.set(1 / rt[i + 1].width, 1 / rt[i + 1].height);
        u.uGain.value = 1.0;
        this._pass(this.mUp, rt[i]);
      }
    }

    const c = this.mComp.uniforms;
    c.tScene.value = this.rtScene.texture;
    c.tBloom.value = bloom ? this.bloomRT[0].texture : this._black;
    c.uBloom.value = bloom ? this.bloomStrength : 0;
    c.uChroma.value = chroma * 0.012;
    c.uExposure.value = this.exposure;
    c.uFlash.value.set(p.flash.r, p.flash.g, p.flash.b, p.flash.a);
    c.uLowHp.value = p.lowHp;
    c.uDraw.value = p.draw;
    c.uVig.value = this.vignette;
    c.uTime.value = p.time;
    c.uAspect.value = this.width / this.height;

    if (fxaa) {
      this._ensureLdr();
      this._pass(this.mComp, this.rtLdr);
      const x = this.mFxaa.uniforms;
      x.tLdr.value = this.rtLdr.texture;
      x.uInv.value.set(1 / this.width, 1 / this.height);
      this._pass(this.mFxaa, null);
    } else {
      this._pass(this.mComp, null);
    }
  }

  dispose() {
    if (this.rtScene) this.rtScene.dispose();
    if (this.rtLdr) this.rtLdr.dispose();
    for (const rt of this.bloomRT) rt.dispose();
    this.bloomRT.length = 0;
    this._black.dispose();
    this._geo.dispose();
    for (const m of [this.mFirst, this.mDown, this.mUp, this.mComp, this.mFxaa]) m.dispose();
  }
}
