// Stylised material factory: toon ramp + rim + sway, HDR glow, crystal, rune circle, water and lava.
// All magic uses HDR (>1) output; the post pipeline owns tone mapping so only HDR pixels bloom.
import * as THREE from 'three';
import { PALETTE } from '../../shared/constants.js';
import { createTextures } from './textures.js';

// Shared GLSL helpers (value noise, fbm, hashes). Imported by sky.js as well.
export const GLSL_NOISE = /* glsl */`
float rdHash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float rdHash31(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
float rdNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = rdHash21(i), b = rdHash21(i + vec2(1.0, 0.0));
  float c = rdHash21(i + vec2(0.0, 1.0)), d = rdHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float rdFbm(vec2 p, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    s += a * rdNoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return s;
}
`;

// Soft 4-band ramp. Linear filtering gives gently blended steps (hand-painted feel, not hard cel).
function makeRamp() {
  const W = 64;
  const data = new Uint8Array(W * 4);
  const bands = [[0.0, 0.30], [0.30, 0.52], [0.52, 0.78], [0.78, 1.0]];
  const levels = [0.36, 0.62, 0.86, 1.0];
  for (let i = 0; i < W; i++) {
    const x = i / (W - 1);
    let v = levels[0];
    for (let b = 1; b < bands.length; b++) {
      const edge = bands[b][0];
      const t = Math.min(1, Math.max(0, (x - (edge - 0.045)) / 0.09));
      const s = t * t * (3 - 2 * t);
      v = v + (levels[b] - v) * s;
    }
    const g = Math.round(v * 255);
    data[i * 4] = g; data[i * 4 + 1] = g; data[i * 4 + 2] = g; data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, W, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const FULL_VERT_FOG = /* glsl */`
#include <common>
#include <fog_pars_vertex>
varying vec3 vWorld;
varying vec3 vViewPos;
varying vec2 vUv;
varying float vPh;
void main() {
  vUv = uv;
  #include <begin_vertex>
  #include <project_vertex>
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    wp = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
  #endif
  vWorld = wp.xyz;
  vViewPos = -mvPosition.xyz;
  vPh = wp.x * 0.37 + wp.z * 0.53;
  #include <fog_vertex>
}
`;

const MOON_DIR = new THREE.Vector3(-0.34, 0.3, -0.89).normalize();

export class Materials {
  constructor() {
    this.uniforms = { uTime: { value: 0 }, uWind: { value: 1 } };
    this.textures = createTextures();
    this.ramp = makeRamp();
    this._cache = new Map();
    this._all = [];
    this.moonDir = MOON_DIR;
  }

  update(time) { this.uniforms.uTime.value = time; }

  _track(m, key) {
    this._all.push(m);
    if (key) this._cache.set(key, m);
    return m;
  }

  _fogUniforms(extra) {
    const u = THREE.UniformsUtils.clone(THREE.UniformsLib.fog);
    u.uTime = this.uniforms.uTime;
    return Object.assign(u, extra);
  }

  /** Toon-ramped lit material with rim light, optional vertex-colour AO, cloth/foliage sway. Cached by options. */
  toon(o = {}) {
    const opt = {
      color: 0xffffff, vertexColors: false, emissive: 0, emissiveIntensity: 1, rim: 0.35, rimColor: 0xbcd0ff,
      sway: 0, swayHeight: 2, transparent: false, opacity: 1, side: THREE.FrontSide, flat: false, map: null, ...o,
    };
    const key = `toon|${opt.color}|${opt.vertexColors ? 1 : 0}|${opt.emissive}|${opt.emissiveIntensity}|${opt.rim}|${opt.rimColor}|${opt.sway}|${opt.swayHeight}|${opt.transparent ? 1 : 0}|${opt.opacity}|${opt.side}|${opt.flat ? 1 : 0}|${opt.map ? opt.map.uuid : ''}`;
    const hit = this._cache.get(key);
    if (hit) return hit;

    const m = new THREE.MeshToonMaterial({
      color: opt.color,
      gradientMap: this.ramp,
      vertexColors: opt.vertexColors,
      emissive: opt.emissive,
      emissiveIntensity: opt.emissiveIntensity,
      transparent: opt.transparent || opt.opacity < 1,
      opacity: opt.opacity,
      side: opt.side,
      map: opt.map,
    });
    const rimOn = opt.rim > 0;
    const swayOn = opt.sway > 0;
    const rimColor = new THREE.Color(opt.rimColor);
    const uniforms = this.uniforms;
    m.customProgramCacheKey = () => `rdtoon-${rimOn ? 'r' : ''}${swayOn ? 's' : ''}${opt.flat ? 'f' : ''}`;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uniforms.uTime;
      shader.uniforms.uWind = uniforms.uWind;
      shader.uniforms.uRim = { value: opt.rim };
      shader.uniforms.uRimColor = { value: rimColor };
      shader.uniforms.uSwayAmp = { value: opt.sway };
      shader.uniforms.uSwayHeight = { value: Math.max(0.001, opt.swayHeight) };
      let vs = shader.vertexShader;
      let fs = shader.fragmentShader;
      if (swayOn) {
        vs = vs.replace('#include <common>', `#include <common>
uniform float uTime; uniform float uWind; uniform float uSwayAmp; uniform float uSwayHeight;`);
        vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>
{
  float swH = clamp(position.y / uSwayHeight, 0.0, 1.0);
  float swW = swH * swH;
  vec2 swP = modelMatrix[3].xz;
  #ifdef USE_INSTANCING
    swP += instanceMatrix[3].xz;
  #endif
  float swT = uTime * 1.7 + (swP.x + swP.y) * 0.9;
  float swA = uSwayAmp * swW * (0.55 + 0.45 * uWind);
  transformed.x += (sin(swT + position.y * 1.7) + 0.5 * sin(swT * 2.3 + position.z * 2.1)) * swA;
  transformed.z += (cos(swT * 0.9 + position.y * 1.3) + 0.4 * sin(swT * 1.9 + position.x * 2.4)) * swA * 0.8;
}`);
      }
      fs = fs.replace('#include <common>', `#include <common>
uniform float uRim; uniform vec3 uRimColor;`);
      fs = fs.replace('#include <opaque_fragment>', `
{
  vec3 rdWn = inverseTransformDirection(normal, viewMatrix);
  float rdUp = rdWn.y * 0.5 + 0.5;
  outgoingLight *= mix(vec3(1.05, 0.97, 0.93), vec3(0.96, 0.98, 1.07), rdUp);
  ${rimOn ? `
  float rdNdv = saturate(dot(normal, normalize(vViewPosition)));
  float rdRim = smoothstep(0.5, 0.97, 1.0 - rdNdv);
  outgoingLight += uRimColor * (rdRim * uRim * (0.5 + 0.5 * rdUp));` : ''}
}
#include <opaque_fragment>`);
      if (opt.flat) { vs = '#define FLAT_SHADED\n' + vs; fs = '#define FLAT_SHADED\n' + fs; }
      shader.vertexShader = vs;
      shader.fragmentShader = fs;
    };
    return this._track(m, key);
  }

  /** Unlit HDR magic. color*intensity can exceed 1 and blooms. Pass unique:true to get an uncached instance you may mutate. */
  glow(o = {}) {
    const opt = { color: 0xffffff, intensity: 2, opacity: 1, additive: true, map: null, side: THREE.FrontSide, vertexColors: false, depthTest: true, unique: false, ...o };
    const key = `glow|${opt.color}|${opt.intensity}|${opt.opacity}|${opt.additive ? 1 : 0}|${opt.map ? opt.map.uuid : ''}|${opt.side}|${opt.vertexColors ? 1 : 0}|${opt.depthTest ? 1 : 0}`;
    if (!opt.unique) { const hit = this._cache.get(key); if (hit) return hit; }
    const translucent = opt.additive || opt.opacity < 1 || !!opt.map;
    const m = new THREE.MeshBasicMaterial({
      map: opt.map,
      transparent: translucent,
      opacity: opt.opacity,
      blending: opt.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      depthWrite: !translucent,
      depthTest: opt.depthTest,
      side: opt.side,
      vertexColors: opt.vertexColors,
      toneMapped: false,
      fog: false,
    });
    m.color.set(opt.color).multiplyScalar(opt.intensity);
    return this._track(m, opt.unique ? null : key);
  }

  /** Faceted fresnel gem with HDR inner glow and sparkle. */
  crystal(o = {}) {
    const opt = { color: PALETTE.crystal, intensity: 1.5, ...o };
    const key = `crystal|${opt.color}|${opt.intensity}`;
    const hit = this._cache.get(key);
    if (hit) return hit;
    const m = new THREE.ShaderMaterial({
      uniforms: this._fogUniforms({ uColor: { value: new THREE.Color(opt.color) }, uIntensity: { value: opt.intensity } }),
      fog: true,
      vertexShader: /* glsl */`
#include <common>
#include <fog_pars_vertex>
varying vec3 vViewPos; varying vec3 vObj; varying float vPh;
void main() {
  #include <begin_vertex>
  #include <project_vertex>
  vViewPos = -mvPosition.xyz;
  vObj = position;
  float ph = modelMatrix[3].x * 0.73 + modelMatrix[3].z * 1.31;
  #ifdef USE_INSTANCING
    ph += instanceMatrix[3].x * 0.73 + instanceMatrix[3].z * 1.31;
  #endif
  vPh = ph;
  #include <fog_vertex>
}`,
      fragmentShader: /* glsl */`
uniform vec3 uColor; uniform float uIntensity; uniform float uTime;
varying vec3 vViewPos; varying vec3 vObj; varying float vPh;
#include <common>
#include <fog_pars_fragment>
float cHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
void main() {
  vec3 v = normalize(vViewPos);
  vec3 fn = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
  fn *= sign(dot(fn, v) + 1e-5);
  float ndv = clamp(dot(fn, v), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 2.2);
  vec3 on = normalize(cross(dFdx(vObj), dFdy(vObj)));
  float fid = cHash(floor(on * 2.5 + 0.5) + floor(vPh * 2.0));
  float facet = dot(on, normalize(vec3(0.35, 0.85, 0.25))) * 0.5 + 0.5;
  float core = pow(ndv, 2.5);
  vec3 col = uColor * mix(0.28, 0.85, core);
  col *= mix(0.6, 1.2, facet) * (0.85 + 0.3 * fid);
  col += uColor * uIntensity * (0.22 + 0.5 * core);
  col += mix(uColor, vec3(1.0), 0.4) * fres * uIntensity * 0.9;
  float tw = sin(uTime * (1.4 + fid * 3.0) + fid * 41.0 + vPh * 3.0);
  float sp = pow(max(tw, 0.0), 12.0) * (0.35 + fres);
  col += vec3(1.0, 0.96, 0.9) * sp * (0.8 + uIntensity);
  float sweep = smoothstep(0.93, 1.0, sin(dot(vObj, vec3(1.0, 2.0, 0.6)) * 3.5 - uTime * 1.1 + vPh));
  col += mix(uColor, vec3(1.0), 0.6) * sweep * 0.6 * uIntensity;
  gl_FragColor = vec4(col, 1.0);
  #include <fog_fragment>
}`,
    });
    return this._track(m, key);
  }

  /** Animated rune circle for a plane/ring with 0..1 UVs. Additive, transparent, unlit. */
  rune(o = {}) {
    const opt = { color: PALETTE.rune, intensity: 2, ...o };
    const key = `rune|${opt.color}|${opt.intensity}`;
    const hit = this._cache.get(key);
    if (hit) return hit;
    const m = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uniforms.uTime,
        uColor: { value: new THREE.Color(opt.color) },
        uIntensity: { value: opt.intensity },
        uAtlas: { value: this.textures.rune },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
      toneMapped: false,
      vertexShader: /* glsl */`
varying vec2 vUv; varying float vPh;
void main() {
  vUv = uv;
  float ph = modelMatrix[3].x * 0.7 + modelMatrix[3].z * 1.1;
  #ifdef USE_INSTANCING
    ph += instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 1.1;
  #endif
  vPh = ph;
  #include <begin_vertex>
  #include <project_vertex>
}`,
      fragmentShader: /* glsl */`
uniform float uTime; uniform vec3 uColor; uniform float uIntensity; uniform sampler2D uAtlas;
varying vec2 vUv; varying float vPh;
float rdHashF(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float ringL(float r, float c, float w) { float d = abs(r - c); return smoothstep(w, 0.0, d); }
float polyD(vec2 p, float n, float rot) {
  float a = atan(p.y, p.x) + rot; float seg = 6.2831853 / n;
  return cos(floor(0.5 + a / seg) * seg - a) * length(p);
}
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  float edge = smoothstep(1.0, 0.92, r);
  float ang = atan(p.y, p.x) * 0.15915494 + 0.5;
  float pulse = 0.72 + 0.28 * sin(uTime * 2.0 + vPh);
  float L = 0.0;
  L += ringL(r, 0.965, 0.022) * 1.0;
  L += ringL(r, 0.915, 0.010) * 0.7;
  L += ringL(r, 0.62, 0.012) * 0.9;
  L += ringL(r, 0.585, 0.007) * 0.6;
  L += ringL(r, 0.34, 0.011) * 0.8;
  float ticks = step(0.5, fract((ang + uTime * 0.01) * 72.0)) * ringL(r, 0.94, 0.024);
  L += ticks * 0.55;
  // rotating glyph band
  float N = 16.0;
  float aN = (ang + uTime * 0.018) * N;
  float id = floor(aN);
  float loc = fract(aN);
  float t = (r - 0.66) / 0.22;
  float bandM = smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.92, t) * step(0.0, t) * step(t, 1.0);
  float g = floor(rdHashF(mod(id, N) + 3.7) * 16.0);
  float col = mod(g, 8.0), row = floor(g / 8.0);
  vec2 guv = vec2((col + 0.08 + 0.84 * loc) / 8.0, (row + 0.06 + 0.88 * clamp(t, 0.0, 1.0)) / 2.0);
  float dA = dFdx(aN); dA -= floor(dA + 0.5); float dB = dFdy(aN); dB -= floor(dB + 0.5);
  vec2 gx = vec2(dA * 0.84 / 8.0, dFdx(t) * 0.88 / 2.0);
  vec2 gy = vec2(dB * 0.84 / 8.0, dFdy(t) * 0.88 / 2.0);
  float glyph = textureGrad(uAtlas, guv, gx, gy).a * bandM;
  float gl = 0.55 + 0.45 * sin(uTime * 1.6 + id * 1.9 + vPh);
  L += glyph * 1.3 * gl;
  // inner hexagram
  float star = ringL(polyD(p, 3.0, uTime * 0.12), 0.17, 0.008) + ringL(polyD(p, 3.0, uTime * 0.12 + 3.14159), 0.17, 0.008);
  L += star * 0.9 * smoothstep(0.38, 0.3, r);
  // sweeping highlight and central bloom
  float sweep = pow(0.5 + 0.5 * cos(ang * 6.2831853 - uTime * 1.3), 5.0);
  L *= 0.7 + 0.9 * sweep * step(0.3, r);
  L += exp(-r * r * 7.0) * 0.32;
  L *= pulse * edge;
  gl_FragColor = vec4(uColor * (uIntensity * L), clamp(L, 0.0, 1.0));
}`,
    });
    return this._track(m, key);
  }

  /** Stylised animated water with sine normals, sky/moon reflection and caustic streaks. */
  water(o = {}) {
    const opt = { color: 0x3b8fd0, opacity: 1, ...o };
    const key = `water|${opt.color}|${opt.opacity}`;
    const hit = this._cache.get(key);
    if (hit) return hit;
    const m = new THREE.ShaderMaterial({
      uniforms: this._fogUniforms({
        uColor: { value: new THREE.Color(opt.color) },
        uOpacity: { value: opt.opacity },
        uMoon: { value: this.moonDir },
        uHorizon: { value: new THREE.Color(PALETTE.skyHorizon) },
        uSkyMid: { value: new THREE.Color(PALETTE.skyMid) },
      }),
      fog: true,
      transparent: opt.opacity < 1,
      vertexShader: FULL_VERT_FOG,
      fragmentShader: /* glsl */`
uniform vec3 uColor; uniform float uOpacity; uniform vec3 uMoon; uniform vec3 uHorizon; uniform vec3 uSkyMid; uniform float uTime;
varying vec3 vWorld; varying vec3 vViewPos; varying vec2 vUv; varying float vPh;
#include <common>
#include <fog_pars_fragment>
${GLSL_NOISE}
void main() {
  vec2 w = vWorld.xz;
  float t = uTime;
  vec2 g = vec2(0.0);
  vec2 k1 = vec2(0.9, 0.4) * 1.3; vec2 k2 = vec2(-0.5, 0.95) * 2.1; vec2 k3 = vec2(0.3, -1.0) * 3.4;
  g += k1 * 0.10 * cos(dot(k1, w) + t * 0.9);
  g += k2 * 0.06 * cos(dot(k2, w) - t * 1.3);
  g += k3 * 0.035 * cos(dot(k3, w) + t * 1.9);
  float n1 = rdFbm(w * 0.35 + vec2(t * 0.04, t * 0.025), 3);
  float n2 = rdFbm(w * 0.8 - vec2(t * 0.03, -t * 0.05) + n1 * 1.7, 3);
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 v = normalize(vViewPos);
  float ndv = clamp(dot(n, v), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 3.0);
  vec3 deep = uColor * 0.22;
  vec3 shallow = uColor * 0.95;
  float depthMix = smoothstep(0.25, 0.75, n1 * 0.6 + n2 * 0.5);
  vec3 col = mix(deep, shallow, depthMix);
  float bands = smoothstep(0.46, 0.5, fract(n2 * 3.0)) * 0.1;
  col += uColor * bands;
  vec3 rv = reflect(-v, n);
  vec3 sky = mix(uHorizon, uSkyMid, smoothstep(0.0, 0.7, rv.y));
  col = mix(col, sky * 0.7, fres * 0.55);
  float streak = pow(1.0 - abs(n2 * 2.0 - 1.0), 7.0);
  col += vec3(0.55, 0.85, 1.0) * streak * 0.28;
  float spec = pow(max(dot(rv, normalize(uMoon)), 0.0), 320.0);
  col += vec3(1.0, 0.93, 0.8) * spec * 1.8;
  float foam = smoothstep(0.78, 0.9, n2 + g.x * 0.5);
  col = mix(col, vec3(0.8, 0.92, 1.0), foam * 0.35);
  gl_FragColor = vec4(col, uOpacity);
  #include <fog_fragment>
}`,
    });
    return this._track(m, key);
  }

  /** Stylised lava: dark crust with glowing HDR veins that blooms. */
  lava(o = {}) {
    const opt = { color: 0xff6a1a, ...o };
    const key = `lava|${opt.color}`;
    const hit = this._cache.get(key);
    if (hit) return hit;
    const m = new THREE.ShaderMaterial({
      uniforms: this._fogUniforms({ uColor: { value: new THREE.Color(opt.color) } }),
      fog: true,
      vertexShader: FULL_VERT_FOG,
      fragmentShader: /* glsl */`
uniform vec3 uColor; uniform float uTime;
varying vec3 vWorld; varying vec3 vViewPos; varying vec2 vUv; varying float vPh;
#include <common>
#include <fog_pars_fragment>
${GLSL_NOISE}
void main() {
  vec2 w = vWorld.xz * 0.3;
  float t = uTime;
  vec2 flow = vec2(t * 0.03, t * 0.045);
  float warp = rdFbm(w * 1.6 - flow * 1.4, 3);
  float n = rdFbm(w + flow + warp * 1.1, 4);
  float vein = 1.0 - abs(n * 2.0 - 1.0);
  float heat = smoothstep(0.55, 0.93, vein);
  float pulse = 0.85 + 0.15 * sin(t * 1.7 + n * 9.0);
  vec3 crust = vec3(0.045, 0.02, 0.035) * (0.6 + n);
  vec3 hot = uColor * 2.3;
  vec3 white = vec3(3.4, 2.2, 0.7);
  vec3 col = mix(crust, hot * pulse, heat);
  col = mix(col, white, smoothstep(0.86, 1.0, vein) * 0.8);
  col += uColor * 0.25 * smoothstep(0.35, 0.7, vein);
  gl_FragColor = vec4(col, 1.0);
  #include <fog_fragment>
}`,
    });
    return this._track(m, key);
  }

  dispose() {
    for (const m of this._all) m.dispose();
    this._all.length = 0;
    this._cache.clear();
    this.ramp.dispose();
    this.textures.dispose();
  }
}
