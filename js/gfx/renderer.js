// Gfx: owns the WebGL2 renderer, scene, camera, lighting, light pool, post pipeline, sky, camera fx and adaptive quality.
import * as THREE from 'three';
import { PALETTE, POINT_LIGHTS } from '../../shared/constants.js';
import { clamp, damp } from '../../shared/math.js';
import { DEVICE } from '../core/device.js';
import { Materials } from './materials.js';
import { Post } from './post.js';
import { Sky } from './sky.js';
import { Quality } from './quality.js';

const SHADOW_HALF = 28;          // ortho half-extent (m): covers the 26 m island with margin
const SHADOW_DIST = 60;          // light distance from the focus point
const LIGHT_DECAY = 1.5;
const MAX_PIXELS = DEVICE.isMobile ? 2.4e6 : 6.5e6;

// ---------------------------------------------------------------- camera fx
class Fx {
  constructor() {
    this.time = 0;
    this.trauma = 0; this._traumaRate = 1;
    this.kickX = 0; this.kickV = 0;
    this.chromaV = 0;
    this.flashV = 0; this.flashColor = new THREE.Color(1, 1, 1);
    this.lowHpTarget = 0; this.lowHpV = 0; this._beat = 0;
    this.drawTarget = 0; this.drawV = 0;
    // Smoothed values handed to the post composite.
    this.params = { time: 0, chroma: 0, flash: { r: 1, g: 1, b: 1, a: 0 }, lowHp: 0, draw: 0 };
    this._sv = { x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, fov: 0 };
    this._off = { yaw: 0, pitch: 0, roll: 0, x: 0, y: 0 };
  }

  /** Adds trauma (0..1); the shake decays to zero over ~duration seconds. */
  shake(amount01, duration = 0.4) {
    this.trauma = Math.min(1, this.trauma + amount01);
    this._traumaRate = this.trauma / Math.max(0.05, duration);
  }

  /** FOV punch in degrees that springs back to zero. */
  kick(fovDeg) { this.kickV += fovDeg * 14 * Math.E; }

  chroma(amount01) { this.chromaV = Math.max(this.chromaV, clamp(amount01, 0, 1)); }

  flash(colorHex, strength01 = 0.5) {
    const s = clamp(strength01, 0, 1);
    if (s >= this.flashV * 0.8) this.flashColor.set(colorHex);
    this.flashV = Math.max(this.flashV, s);
  }

  lowHp(level01) { this.lowHpTarget = clamp(level01, 0, 1); }

  drawMode(on) { this.drawTarget = on ? 1 : 0; }

  update(dt) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    this.trauma = Math.max(0, this.trauma - this._traumaRate * dt);
    // critically damped spring (omega 14) for the FOV punch
    const w = 14;
    this.kickV += (-w * w * this.kickX - 2 * w * this.kickV) * dt;
    this.kickX = clamp(this.kickX + this.kickV * dt, -18, 18);
    this.chromaV = Math.max(0, this.chromaV - dt * 3.2);
    this.flashV = Math.max(0, this.flashV - dt * 3.6);
    this.lowHpV = damp(this.lowHpV, this.lowHpTarget, 4, dt);
    this.drawV = damp(this.drawV, this.drawTarget, 7, dt);
    this._beat += dt * (1.05 + 1.5 * this.lowHpV);
    const f = this._beat - Math.floor(this._beat);
    const beat = Math.exp(-Math.pow(f * 7, 2)) + 0.6 * Math.exp(-Math.pow((f - 0.22) * 8, 2));
    const p = this.params;
    p.time = this.time;
    p.chroma = this.chromaV;
    p.flash.r = this.flashColor.r; p.flash.g = this.flashColor.g; p.flash.b = this.flashColor.b;
    p.flash.a = this.flashV * this.flashV * 0.9 + this.flashV * 0.1;
    p.lowHp = this.lowHpV * (0.45 + 0.55 * Math.min(1, beat));
    p.draw = this.drawV;
    const t = this.time * 17;
    const k = this.trauma * this.trauma;
    const o = this._off;
    o.yaw = k * 0.038 * this._noise(t, 1.3);
    o.pitch = k * 0.032 * this._noise(t, 7.1);
    o.roll = k * 0.05 * this._noise(t, 13.7);
    o.x = k * 0.035 * this._noise(t, 21.9);
    o.y = k * 0.03 * this._noise(t, 29.3);
  }

  _noise(t, s) {
    return Math.sin(t * 0.91 + s) * 0.5 + Math.sin(t * 1.73 + s * 1.7) * 0.32 + Math.sin(t * 3.11 + s * 2.3) * 0.18;
  }

  /** Adds shake to the camera transform; returns the fov offset (deg) to apply. */
  apply(camera) {
    const s = this._sv, o = this._off;
    s.x = camera.rotation.x; s.y = camera.rotation.y; s.z = camera.rotation.z;
    s.px = camera.position.x; s.py = camera.position.y; s.pz = camera.position.z;
    if (this.trauma > 0.0005) {
      camera.rotation.set(s.x + o.pitch, s.y + o.yaw, s.z + o.roll);
      camera.position.set(s.px + o.x, s.py + o.y, s.pz);
    }
    return this.kickX;
  }

  restore(camera) {
    const s = this._sv;
    if (this.trauma > 0.0005) {
      camera.rotation.set(s.x, s.y, s.z);
      camera.position.set(s.px, s.py, s.pz);
    }
  }
}

// ---------------------------------------------------------------- pooled point lights
class LightPool {
  constructor(scene, count) {
    this.lights = [];
    this.handles = [];
    this._free = [];
    for (let i = 0; i < count; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 1, LIGHT_DECAY);
      light.castShadow = false;
      light.name = 'pooledLight' + i;
      scene.add(light);
      this.lights.push(light);
      const h = {
        light,
        _used: false,
        _norm: 1,
        _intensity: 0,
        setPosition(x, y, z) { light.position.set(x, y, z); },
        setColor(hex) { light.color.set(hex); },
        setIntensity(v) { h._intensity = v; light.intensity = v * h._norm; },
        release: () => this._release(h),
      };
      this.handles.push(h);
      this._free.push(h);
    }
  }

  get free() { return this._free.length; }

  /** Intensity is perceptual: ~1 is a lantern, ~3 a fireball. Returns null when the pool is exhausted. */
  acquire(colorHex, intensity = 1, distance = 8) {
    const h = this._free.pop();
    if (!h) return null;
    h._used = true;
    const L = h.light;
    L.color.set(colorHex);
    L.distance = distance;
    h._norm = Math.pow(0.42 * distance, LIGHT_DECAY);
    h.setIntensity(intensity);
    return h;
  }

  /** Permanently reserves a slot (e.g. arena braziers). Returns the handle or null. */
  addStatic(colorHex, intensity, distance, x, y, z) {
    const h = this.acquire(colorHex, intensity, distance);
    if (h) h.setPosition(x, y, z);
    return h;
  }

  _release(h) {
    if (!h._used) return;
    h._used = false;
    h._intensity = 0;
    h.light.intensity = 0;
    this._free.push(h);
  }

  releaseAll() { for (const h of this.handles) this._release(h); }
}

// ---------------------------------------------------------------- Gfx
export class Gfx {
  constructor(canvas, bus, profile) {
    this.canvas = canvas;
    this.bus = bus;
    this.profile = profile;
    this.time = 0;
    this.contextLost = false;
    this.showFps = !!(profile && profile.settings && profile.settings.showFps);

    const renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, alpha: false, depth: false, stencil: false,
      powerPreference: 'high-performance', preserveDrawingBuffer: false,
    });
    renderer.setPixelRatio(1);
    renderer.autoClear = false;
    renderer.info.autoReset = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(PALETTE.fog, 1);
    this.renderer = renderer;

    if (!canvas.style.width) canvas.style.width = '100%';
    if (!canvas.style.height) canvas.style.height = '100%';
    canvas.style.display = 'block';

    this.mats = new Materials();
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(PALETTE.fog, 0.018);
    this.scene.name = 'rune-duel';

    this.baseFov = (profile && profile.settings && profile.settings.fov) || 78;
    this.camera = new THREE.PerspectiveCamera(this.baseFov, 16 / 9, 0.05, 500);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    this._appliedFov = -1;

    // lighting
    this.keyDir = new THREE.Vector3(-0.5, 0.8, -0.45).normalize();
    this.key = new THREE.DirectionalLight(PALETTE.keyLight, 1.85);
    this.key.castShadow = true;
    const sc = this.key.shadow.camera;
    sc.left = -SHADOW_HALF; sc.right = SHADOW_HALF; sc.top = SHADOW_HALF; sc.bottom = -SHADOW_HALF;
    sc.near = 1; sc.far = SHADOW_DIST * 2;
    sc.updateProjectionMatrix();
    this.key.shadow.bias = -0.0005;
    this.key.shadow.normalBias = 0.045;
    this.key.shadow.radius = 2.2;
    this.key.shadow.mapSize.set(1024, 1024);
    this.scene.add(this.key, this.key.target);
    this.hemi = new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 0.95);
    this.scene.add(this.hemi);
    this._focus = { x: 0, z: 0 };
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._snap = new THREE.Vector3();
    this.setShadowFocus(0, 0);

    this.lights = new LightPool(this.scene, POINT_LIGHTS);
    this.fx = new Fx();
    this.sky = null;
    this.post = null;
    this.stats = { fps: 60, frameMs: 16.7, renderMs: 0, drawCalls: 0, triangles: 0, passes: 0 };
    this._lastNow = 0;
    this._frame = 0;
    this._shadowEvery = 1;
    this._sizeDirty = true;
    this._cssW = 0; this._cssH = 0; this._pw = 0; this._ph = 0;
    this._cleanup = [];
    this.warming = false;

    this.quality = new Quality((profile && profile.settings && profile.settings.quality) || 'auto', (cfg, major) => this._onQuality(cfg, major));
    this.setting = this.quality.setting;
    this.tier = this.quality.cfg.tier;
    this._applyCfg(this.quality.cfg);

    this._bindEvents();
  }

  // -------------------------------------------------------------- lifecycle
  async init(onProgress) {
    const step = async (p, fn) => {
      fn();
      if (onProgress) onProgress(p);
      await new Promise((r) => setTimeout(r, 0));
    };
    if (!this.sky) await step(0.3, () => {
      this.sky = new Sky(this.mats);
      this.scene.add(this.sky.mesh);
    });
    if (!this.post) await step(0.7, () => {
      this.post = new Post(this.renderer);
      this._applyCfg(this.quality.cfg);
      this._pw = 0;
      this.resize();
    });
    await step(1, () => { this.sky.setDetail(this._skyDetail()); });
  }

  _bindEvents() {
    const mark = () => { this._sizeDirty = true; };
    const lateMark = () => { mark(); setTimeout(mark, 250); setTimeout(mark, 700); };
    const add = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      this._cleanup.push(() => target.removeEventListener(type, fn, opts));
    };
    add(window, 'resize', mark);
    add(window, 'orientationchange', lateMark);
    if (window.visualViewport) add(window.visualViewport, 'resize', mark);
    add(this.canvas, 'webglcontextlost', (e) => { e.preventDefault(); this.contextLost = true; });
    add(this.canvas, 'webglcontextrestored', () => { this.contextLost = false; this._sizeDirty = true; });
    add(document, 'fullscreenchange', lateMark);
    add(document, 'webkitfullscreenchange', lateMark);
    if (typeof ResizeObserver === 'function') {
      this._ro = new ResizeObserver(mark);
      this._ro.observe(this.canvas);
      this._cleanup.push(() => this._ro.disconnect());
    }
    if (this.bus) {
      this._cleanup.push(this.bus.on('settings:changed', (ev) => {
        if (!ev) return;
        if (ev.key === 'fov') { this.baseFov = ev.value; this._sizeDirty = true; }
        else if (ev.key === 'quality') this.setQuality(ev.value);
        else if (ev.key === 'showFps') this.showFps = !!ev.value;
      }));
    }
  }

  // -------------------------------------------------------------- quality
  setQuality(setting) {
    this.setting = setting;
    this.quality.set(setting);
  }

  _skyDetail() { return this.tier === 'high' ? 1 : this.tier === 'med' ? 0.45 : 0.2; }

  _onQuality(cfg, major) {
    this._applyCfg(cfg);
    if (major && this.bus) {
      this.bus.emit('quality:changed', { tier: cfg.tier, setting: this.quality.setting, renderScale: cfg.renderScale, bloom: cfg.bloom, shadows: cfg.shadows });
    }
  }

  _applyCfg(cfg) {
    this.tier = cfg.tier;
    this.setting = this.quality.setting;
    const shadow = this.key.shadow;
    if (this.key.castShadow !== cfg.shadows) this.key.castShadow = cfg.shadows;
    if (shadow.mapSize.x !== cfg.shadowMapSize) {
      shadow.mapSize.set(cfg.shadowMapSize, cfg.shadowMapSize);
      if (shadow.map) { shadow.map.dispose(); shadow.map = null; }
    }
    this._shadowEvery = (cfg.tier === 'med' && DEVICE.isMobile) ? 2 : 1;
    if (this._shadowEvery === 1) { this.renderer.shadowMap.autoUpdate = true; }
    if (this.post) {
      this.post.bloomOn = cfg.bloom; this.post.fxaaOn = cfg.fxaa; this.post.chromaOn = cfg.chroma;
    }
    if (this.sky) this.sky.setDetail(this._skyDetail());
    this._sizeDirty = true;
  }

  // -------------------------------------------------------------- sizing
  _fovFor(aspect) {
    // Narrow (portrait) screens widen the vertical FOV so the horizontal view never gets claustrophobic.
    const hMin = 66 * Math.PI / 180;
    const vFromH = 2 * Math.atan(Math.tan(hMin / 2) / Math.max(0.2, aspect)) * 180 / Math.PI;
    return clamp(Math.max(this.baseFov, vFromH), 30, 112);
  }

  resize() {
    this._sizeDirty = false;
    const cssW = Math.max(1, this.canvas.clientWidth || window.innerWidth || 1);
    const cssH = Math.max(1, this.canvas.clientHeight || window.innerHeight || 1);
    const cfg = this.quality.cfg;
    let dpr = Math.min(window.devicePixelRatio || 1, cfg.dprMax) * cfg.renderScale;
    const px = cssW * cssH * dpr * dpr;
    if (px > MAX_PIXELS) dpr *= Math.sqrt(MAX_PIXELS / px);
    const pw = Math.max(2, Math.round(cssW * dpr));
    const ph = Math.max(2, Math.round(cssH * dpr));
    this._cssW = cssW; this._cssH = cssH;
    const aspect = cssW / cssH;
    this.camera.aspect = aspect;
    this._appliedFov = -1;
    if (pw !== this._pw || ph !== this._ph) {
      this._pw = pw; this._ph = ph;
      this.renderer.setSize(pw, ph, false);
      if (this.post) this.post.setSize(pw, ph);
    }
  }

  // -------------------------------------------------------------- shadows
  /** Re-centres the shadow frustum (world x,z) with texel snapping so shadows never shimmer. */
  setShadowFocus(x, z) {
    this._focus.x = x; this._focus.z = z;
    const L = this.keyDir;
    const right = this._right.set(L.z, 0, -L.x).normalize();   // normalize(cross(up, L))
    const up = this._up.crossVectors(L, right);
    const texel = (SHADOW_HALF * 2) / this.key.shadow.mapSize.x;
    const fx = x * right.x + z * right.z;
    const fy = x * up.x + z * up.z;
    const sx = Math.round(fx / texel) * texel - fx;
    const sy = Math.round(fy / texel) * texel - fy;
    const s = this._snap.set(x + right.x * sx + up.x * sy, up.y * sy + right.y * sx, z + right.z * sx + up.z * sy);
    this.key.target.position.copy(s);
    this.key.position.set(s.x + L.x * SHADOW_DIST, s.y + L.y * SHADOW_DIST, s.z + L.z * SHADOW_DIST);
  }

  // -------------------------------------------------------------- frame
  update(dt) {
    this.time += dt;
    this.mats.update(this.time);
    this.mats.uniforms.uWind.value = 1 + 0.35 * Math.sin(this.time * 0.35) + 0.2 * Math.sin(this.time * 0.93 + 1.3);
    this.fx.update(dt);
  }

  render(dt) {
    if (this.contextLost) return;
    const t0 = performance.now();
    if (this._lastNow) {
      const ms = t0 - this._lastNow;
      if (ms > 0 && ms < 1000 && !this.warming) {
        const s = this.stats;
        s.frameMs += (ms - s.frameMs) * 0.08;
        s.fps = 1000 / Math.max(0.1, s.frameMs);
        this.quality.sample(ms);
      }
    }
    this._lastNow = t0;
    if (this._sizeDirty) this.resize();

    const r = this.renderer;
    const cam = this.camera;
    r.info.reset();

    const fovOff = this.fx.apply(cam);
    const fov = this._fovFor(cam.aspect) + fovOff;
    if (fov !== this._appliedFov) { cam.fov = fov; cam.updateProjectionMatrix(); this._appliedFov = fov; }

    this.setShadowFocus(this._focus.x, this._focus.z);
    if (this._shadowEvery > 1) {
      r.shadowMap.autoUpdate = false;
      r.shadowMap.needsUpdate = (this._frame % this._shadowEvery) === 0;
    }
    this._frame++;

    const s = this.stats;
    if (this.post) {
      this.post.render(this.scene, cam, this.fx.params);
      s.drawCalls = this.post.sceneCalls;
      s.triangles = this.post.sceneTris;
      s.passes = this.post.passes;
    } else {
      r.setRenderTarget(null);
      r.clear(true, true, false);
      r.render(this.scene, cam);
      s.drawCalls = r.info.render.calls;
      s.triangles = r.info.render.triangles;
    }
    this.fx.restore(cam);
    s.renderMs += (performance.now() - t0 - s.renderMs) * 0.08;
  }

  // -------------------------------------------------------------- warmup
  /** Compiles every material/shader with all pooled lights active and renders once offscreen. */
  async warmup(objects = []) {
    const r = this.renderer;
    const scene = this.scene;
    const cam = this.camera;
    this.warming = true;
    const added = [];
    const saved = [];
    for (const o of objects) {
      if (!o) continue;
      if (!o.parent) { scene.add(o); added.push(o); }
      o.traverse((c) => { saved.push(c, c.visible, c.frustumCulled); c.visible = true; c.frustumCulled = false; });
    }
    const lightSaved = this.lights.lights.map((l) => l.intensity);
    for (const l of this.lights.lights) { l.intensity = 1; l.distance = l.distance || 8; }
    if (this._sizeDirty) this.resize();
    const compile = async () => {
      if (typeof r.compileAsync === 'function') await r.compileAsync(scene, cam);
      else r.compile(scene, cam);
    };
    try {
      await compile();
      const wasShadow = this.key.castShadow;
      // Pre-compile the shadows-off programs too so the adaptive "disable shadows" step never hitches.
      this.key.castShadow = !wasShadow;
      await compile();
      this.key.castShadow = wasShadow;
      if (this.post) {
        this.fx.update(0);
        r.info.reset();
        this.post.render(scene, cam, this.fx.params, true);
      } else {
        r.setRenderTarget(null);
        r.render(scene, cam);
      }
      if (typeof r.getContext === 'function') r.getContext().finish();
    } finally {
      for (let i = saved.length - 3; i >= 0; i -= 3) { saved[i].visible = saved[i + 1]; saved[i].frustumCulled = saved[i + 2]; }
      for (const o of added) scene.remove(o);
      this.lights.lights.forEach((l, i) => { l.intensity = lightSaved[i]; });
      this.warming = false;
      this.quality.hold(2500);
      this._lastNow = 0;
    }
  }

  dispose() {
    for (const fn of this._cleanup) { try { fn(); } catch (e) { console.error(e); } }
    this._cleanup.length = 0;
    this.lights.releaseAll();
    if (this.key.shadow.map) this.key.shadow.map.dispose();
    if (this.post) this.post.dispose();
    if (this.sky) this.sky.dispose();
    this.mats.dispose();
    this.renderer.dispose();
  }
}
