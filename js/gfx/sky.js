// Twilight sky dome: gradient, twinkling stars, lit fbm cloud bands, a giant cratered moon with halo, faint aurora.
// Drawn last among opaque objects at the far plane (z = w) so only uncovered pixels pay for the shader.
import * as THREE from 'three';
import { PALETTE } from '../../shared/constants.js';
import { GLSL_NOISE } from './materials.js';

const VERT = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = p.xyww;
}`;

const FRAG = /* glsl */`
uniform float uTime; uniform float uQ;
uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uFog;
uniform vec3 uMoonDir; uniform vec3 uMoonRight; uniform vec3 uMoonUp;
varying vec3 vDir;
${GLSL_NOISE}

const float MOON_R = 0.125;

vec3 starLayer(vec3 d, float scale, float density, float t) {
  vec3 sp = d * scale;
  vec3 cell = floor(sp);
  vec3 f = sp - cell;
  float h = rdHash31(cell);
  if (h < density) return vec3(0.0);
  float h2 = rdHash31(cell + 11.7);
  float h3 = rdHash31(cell + 29.3);
  vec3 c = 0.3 + 0.4 * vec3(h2, h3, rdHash31(cell + 5.1));
  float rad = mix(0.12, 0.26, h3 * h3);
  float dist = length(f - c);
  float s = smoothstep(rad, 0.0, dist);
  float tw = 0.65 + 0.35 * sin(t * (1.0 + h2 * 3.0) + h * 80.0);
  float mag = mix(0.7, 3.2, pow(h3, 6.0));
  vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.85, 0.8), h2);
  return tint * s * tw * mag;
}

float crater(vec2 p, float scale) {
  vec2 q = p * scale;
  vec2 cell = floor(q);
  vec2 f = fract(q);
  float h = rdHash21(cell);
  if (h > 0.55) return 0.0;
  vec2 c = 0.3 + 0.4 * vec2(rdHash21(cell + 3.3), rdHash21(cell + 7.7));
  float rad = 0.12 + 0.16 * rdHash21(cell + 1.9);
  float d = length(f - c) / rad;
  float bowl = smoothstep(1.0, 0.7, d) * 0.28;
  float rim = smoothstep(0.35, 0.0, abs(d - 1.0)) * 0.16;
  return rim - bowl;
}

void main() {
  vec3 d = normalize(vDir);
  float y = d.y;
  float t = uTime;
  vec3 moonDir = normalize(uMoonDir);

  vec3 col = mix(uHorizon, uMid, smoothstep(-0.04, 0.3, y));
  col = mix(col, uTop, smoothstep(0.16, 0.9, y));
  col = mix(col, uFog * 0.7, smoothstep(0.0, -0.4, y));
  float az = max(dot(normalize(d.xz + 1e-5), normalize(moonDir.xz)), 0.0);
  col += vec3(1.0, 0.52, 0.34) * pow(az, 3.0) * smoothstep(0.4, 0.0, y) * 0.42;

  // stars (hidden by clouds below)
  float horizonFade = smoothstep(0.0, 0.28, y);
  vec3 stars = starLayer(d, 64.0, 0.93, t);
  if (uQ > 0.5) stars += starLayer(d, 128.0, 0.9, t * 1.3) * 0.6;
  stars *= horizonFade;

  // aurora ribbon (high quality only)
  vec3 aur = vec3(0.0);
  if (uQ > 0.5 && y > 0.1) {
    float away = smoothstep(0.1, -0.7, dot(d.xz, moonDir.xz));
    float wob = sin(d.x * 5.0 + sin(d.z * 3.0 + t * 0.08) * 1.6 + t * 0.05);
    float band = smoothstep(0.55, 1.0, wob * 0.5 + 0.5 + rdNoise(d.xz * 6.0 + t * 0.03) * 0.25);
    float vert = smoothstep(0.1, 0.35, y) * smoothstep(0.85, 0.45, y);
    vec3 ac = mix(vec3(0.15, 0.9, 0.7), vec3(0.8, 0.25, 0.9), smoothstep(0.2, 0.7, y));
    aur = ac * band * vert * away * 0.42;
  }

  // clouds
  float cov = 0.0;
  vec3 cloudCol = vec3(0.0);
  if (y > -0.03) {
    vec2 uv = d.xz / (y + 0.22) * 0.9;
    vec2 drift = vec2(t * 0.006, t * 0.002);
    int oct = uQ > 0.5 ? 5 : 3;
    float n = rdFbm(uv * 1.35 + drift, oct);
    cov = smoothstep(0.46, 0.78, n);
    float lit;
    if (uQ > 0.3) {
      vec2 lv = normalize(moonDir.xz + 1e-5) * 0.14;
      float nl = rdFbm(uv * 1.35 + drift + lv, oct);
      lit = clamp((n - nl) * 3.6 + 0.5, 0.0, 1.0);
    } else {
      lit = clamp(0.5 + (0.25 - y) * 1.2, 0.0, 1.0);
    }
    float moonNear = pow(max(dot(d, moonDir), 0.0), 6.0);
    vec3 shade = mix(vec3(0.09, 0.06, 0.2), uMid * 1.4, 0.45);
    vec3 warm = mix(vec3(1.0, 0.5, 0.45), vec3(0.62, 0.58, 1.0), smoothstep(0.05, 0.55, y));
    vec3 litCol = warm * (0.55 + moonNear * 1.6);
    cloudCol = mix(shade, litCol, lit);
    float lowGlow = smoothstep(0.3, 0.0, y);
    cloudCol += uHorizon * lowGlow * 0.35;
    cov *= smoothstep(-0.03, 0.09, y);
    if (uQ > 0.5) {
      vec2 uv2 = vec2(uv.x * 0.35, uv.y) * 2.4 + vec2(t * 0.004, 0.0);
      float n2 = rdFbm(uv2, 4);
      float cov2 = smoothstep(0.52, 0.85, n2) * 0.4 * smoothstep(0.05, 0.3, y);
      cloudCol = mix(cloudCol, mix(shade * 1.3, litCol * 0.8, 0.55), cov2 / max(cov2 + cov, 1e-3));
      cov = clamp(cov + cov2 * (1.0 - cov), 0.0, 1.0);
    }
  }
  col += aur;
  col += stars * (1.0 - cov);
  col = mix(col, cloudCol, cov * 0.93);

  // moon
  float md = dot(d, moonDir);
  if (md > 0.7) {
    vec2 lp = vec2(dot(d, uMoonRight), dot(d, uMoonUp)) / MOON_R;
    float lr = length(lp);
    float halo = pow(md, 260.0) * 0.7 + pow(md, 70.0) * 0.32 + pow(md, 16.0) * 0.16 + pow(md, 6.0) * 0.05;
    halo *= smoothstep(0.7, 0.9, md);
    col += vec3(0.92, 0.82, 1.0) * halo * (1.0 - cov * 0.5);
    if (lr < 1.02) {
      float disc = smoothstep(1.0, 0.975, lr);
      vec3 mn = vec3(lp, sqrt(max(0.0, 1.0 - lr * lr)));
      float maria = smoothstep(0.42, 0.62, rdFbm(lp * 1.7 + 4.0, 4));
      float cr = crater(lp, 5.0) + crater(lp + 7.0, 9.0) * 0.7 + crater(lp + 3.0, 14.0) * 0.5;
      vec3 surf = mix(vec3(1.0, 0.94, 0.8), vec3(0.72, 0.68, 0.82), maria * 0.65);
      surf *= 1.0 + cr;
      float shade = 0.72 + 0.28 * smoothstep(-0.2, 0.7, dot(mn, normalize(vec3(-0.45, 0.35, 0.8))));
      float limb = pow(mn.z, 0.35);
      vec3 mc = surf * shade * mix(0.55, 1.0, limb) * 1.6;
      col = mix(col, mc, disc * (1.0 - cov * 0.3));
    }
  }
  gl_FragColor = vec4(col, 1.0);
}`;

export class Sky {
  constructor(mats) {
    this.moonDir = mats.moonDir.clone();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), this.moonDir).normalize();
    const up = new THREE.Vector3().crossVectors(this.moonDir, right).normalize();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: mats.uniforms.uTime,
        uQ: { value: 1 },
        uTop: { value: new THREE.Color(PALETTE.skyTop) },
        uMid: { value: new THREE.Color(PALETTE.skyMid) },
        uHorizon: { value: new THREE.Color(PALETTE.skyHorizon) },
        uFog: { value: new THREE.Color(PALETTE.fog) },
        uMoonDir: { value: this.moonDir },
        uMoonRight: { value: right },
        uMoonUp: { value: up },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      fog: false,
      toneMapped: false,
    });
    this.geometry = new THREE.SphereGeometry(1, 32, 16);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10000;
    this.mesh.name = 'sky';
  }

  /** quality 0..1 (0 = cheapest clouds, 1 = full clouds, stars, aurora). */
  setDetail(q) { this.material.uniforms.uQ.value = q; }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
