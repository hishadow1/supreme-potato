// Sandbox-only stand-in for js/gfx/materials.js (same method names, simple three.js materials).
import * as THREE from 'three';

function canvasTex(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Materials {
  constructor() {
    this.uniforms = { uTime: { value: 0 }, uWind: { value: 1 } };
    this._cache = new Map();
    const g = new Uint8Array([70, 130, 200, 255]);
    this._ramp = new THREE.DataTexture(g, 4, 1, THREE.RedFormat);
    this._ramp.minFilter = this._ramp.magFilter = THREE.NearestFilter;
    this._ramp.needsUpdate = true;
    this.textures = {
      soft: canvasTex(64, (x, s) => { const gr = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2); gr.addColorStop(0, '#fff'); gr.addColorStop(1, '#0000'); x.fillStyle = gr; x.fillRect(0, 0, s, s); }),
      spark: canvasTex(64, (x, s) => { const gr = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2); gr.addColorStop(0, '#fff'); gr.addColorStop(0.2, '#fffc'); gr.addColorStop(1, '#0000'); x.fillStyle = gr; x.fillRect(0, 0, s, s); }),
      ring: canvasTex(128, (x, s) => { x.strokeStyle = '#fff'; x.lineWidth = 6; x.beginPath(); x.arc(s / 2, s / 2, s / 2 - 8, 0, 7); x.stroke(); }),
      hex: canvasTex(64, () => {}),
      smoke: canvasTex(64, () => {}),
      rune: canvasTex(512, (x, s) => {
        x.strokeStyle = '#fff'; x.fillStyle = '#fff'; x.lineWidth = 5; x.lineCap = 'round';
        const c = s / 2;
        for (const r of [0.97, 0.9, 0.62, 0.3]) { x.beginPath(); x.arc(c, c, c * r, 0, 7); x.stroke(); }
        x.lineWidth = 3;
        for (let i = 0; i < 24; i++) {
          const a = (i / 24) * Math.PI * 2;
          x.beginPath(); x.moveTo(c + Math.cos(a) * c * 0.9, c + Math.sin(a) * c * 0.9); x.lineTo(c + Math.cos(a + 0.05) * c * 0.78, c + Math.sin(a + 0.05) * c * 0.78); x.lineTo(c + Math.cos(a - 0.05) * c * 0.66, c + Math.sin(a - 0.05) * c * 0.66); x.stroke();
        }
        x.beginPath(); for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; x[i ? 'lineTo' : 'moveTo'](c + Math.cos(a) * c * 0.3, c + Math.sin(a) * c * 0.3); } x.closePath(); x.stroke();
        x.beginPath(); for (let i = 0; i < 6; i++) { const a = ((i * 2) / 6) * Math.PI * 2; x[i ? 'lineTo' : 'moveTo'](c + Math.cos(a) * c * 0.62, c + Math.sin(a) * c * 0.62); } x.closePath(); x.stroke();
      }),
    };
  }

  _get(key, make) { let m = this._cache.get(key); if (!m) { m = make(); this._cache.set(key, m); } return m; }

  toon(o = {}) {
    const { color = 0xffffff, vertexColors = false, emissive = 0, emissiveIntensity = 1, rim = 0.35, rimColor = 0xbcd0ff, sway = 0, swayHeight = 2, transparent = false, opacity = 1, side = THREE.FrontSide, flat = false, map = null } = o;
    const key = 'toon' + JSON.stringify([color, vertexColors, emissive, emissiveIntensity, rim, rimColor, sway, swayHeight, transparent, opacity, side, flat, map && map.uuid]);
    return this._get(key, () => {
      const m = new THREE.MeshToonMaterial({ color, vertexColors, emissive, emissiveIntensity, transparent, opacity, side, flatShading: flat, map, gradientMap: this._ramp });
      const u = this.uniforms;
      m.onBeforeCompile = (sh) => {
        sh.uniforms.uTime = u.uTime;
        sh.uniforms.uRim = { value: rim };
        sh.uniforms.uRimColor = { value: new THREE.Color(rimColor) };
        sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
          ${sway > 0 ? `float sw = clamp(1.0 - position.y / ${swayHeight.toFixed(3)}, 0.0, 1.0);
          transformed.x += sin(uTime * 1.7 + position.y * 2.0 + position.z * 3.0) * ${sway.toFixed(3)} * sw * sw;
          transformed.z += cos(uTime * 1.3 + position.y * 2.0 + position.x * 3.0) * ${sway.toFixed(3)} * sw * sw;` : ''}`);
        sh.fragmentShader = 'uniform float uRim; uniform vec3 uRimColor;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `
          float rimK = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 2.5);
          outgoingLight += uRimColor * rimK * uRim;
          #include <opaque_fragment>`);
      };
      m.customProgramCacheKey = () => key;
      return m;
    });
  }

  glow(o = {}) {
    const { color = 0xffffff, intensity = 2, opacity = 1, additive = true, map = null, side = THREE.FrontSide, vertexColors = false, unique = false } = o;
    const make = () => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(Math.min(intensity, 1.6)), transparent: additive || opacity < 1, opacity, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false, map, side, vertexColors });
    if (unique) return make();
    return this._get('glow' + JSON.stringify([color, intensity, opacity, additive, map && map.uuid, side, vertexColors]), make);
  }

  crystal(o = {}) {
    const { color = 0x7fd8ff, intensity = 1.5 } = o;
    return this._get('crystal' + JSON.stringify([color, intensity]), () => new THREE.MeshToonMaterial({
      color, emissive: color, emissiveIntensity: 0.55 * Math.min(intensity, 2), gradientMap: this._ramp, transparent: true, opacity: 0.92,
    }));
  }

  rune(o = {}) {
    const { color = 0x8fe3ff, intensity = 2 } = o;
    return this._get('rune' + JSON.stringify([color, intensity]), () => new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(Math.min(intensity, 1.4)), map: this.textures.rune, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
  }

  water(o = {}) {
    const { color = 0x4fb8e0 } = o;
    return this._get('water' + color, () => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8 }));
  }

  lava(o = {}) {
    const { color = 0xff7a2a } = o;
    return this._get('lava' + color, () => new THREE.MeshBasicMaterial({ color }));
  }
}
