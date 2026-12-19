// GestureOverlay: the magical drawing layer (glowing ribbon, sparkles, result glyph, fizzle smoke, ghost demonstrations).
// Draws on #gesture-canvas (pointer-events: none). All coordinates are CSS pixels. Pre-allocated buffers and sprites,
// no per-frame allocations, and nothing is drawn (or cleared) while nothing is visible.
import { drawRuneDiagram, guidePointAt, guideLength } from './templates.js';

const TAU = Math.PI * 2;
const MAX_POINTS = 2048;
const MAX_STROKES = 12;
const MAX_PARTICLES = 360;
const MIN_STEP = 2;               // px between stored points
const DISSOLVE_TIME = 0.42;
const RESULT_TIME = 1.15;
const GHOST_STEPS = 56;
const FONT = "'Cinzel Decorative', 'Cinzel', Georgia, serif";
const HEAD_COLOR = [88, 242, 255];     // cyan at the brush head
const TAIL_COLOR = [154, 107, 255];    // violet at the tail
const PAL_N = 16;

const KIND_STAR = 0, KIND_DOT = 1, KIND_SMOKE = 2;

function hexStr(c, fallback = '#ffd27a') {
  if (typeof c === 'number' && Number.isFinite(c)) return '#' + (c >>> 0 & 0xffffff).toString(16).padStart(6, '0');
  if (typeof c === 'string' && c) return c;
  return fallback;
}
const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class GestureOverlay {
  constructor(canvas, bus = null) {
    this.canvas = canvas;
    this.bus = bus;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.active = false;
    this.dpr = 1; this.w = 0; this.h = 0; this.k = 1;

    // live ink
    this.px = new Float32Array(MAX_POINTS); this.py = new Float32Array(MAX_POINTS);
    this.n = 0;
    this.starts = new Int32Array(MAX_STROKES + 1); this.nStrokes = 0;
    this.strokeOpen = false;
    this.session = 0;                 // seconds since the session began (twinkle phase)
    // dissolving ink (copy of the live ink at finish())
    this.dx = new Float32Array(MAX_POINTS); this.dy = new Float32Array(MAX_POINTS);
    this.dn = 0; this.dStarts = new Int32Array(MAX_STROKES + 1); this.dStrokes = 0; this.dT = DISSOLVE_TIME;

    // particles
    this.pxs = new Float32Array(MAX_PARTICLES); this.pys = new Float32Array(MAX_PARTICLES);
    this.pvx = new Float32Array(MAX_PARTICLES); this.pvy = new Float32Array(MAX_PARTICLES);
    this.plife = new Float32Array(MAX_PARTICLES); this.pmax = new Float32Array(MAX_PARTICLES);
    this.psize = new Float32Array(MAX_PARTICLES); this.prot = new Float32Array(MAX_PARTICLES);
    this.pspin = new Float32Array(MAX_PARTICLES); this.pkind = new Uint8Array(MAX_PARTICLES);
    this.ptint = new Uint8Array(MAX_PARTICLES); this.pgrow = new Float32Array(MAX_PARTICLES);
    this.pcount = 0;
    this.carry = 0;                   // distance carried between sparkle emissions

    // sprites
    this.tints = [];                  // [{color, star, dot}]
    this.tintMap = new Map();
    this.smokeSprite = this._makeSmoke();
    this.defaultTint = this._tint('#bff8ff');
    this.violetTint = this._tint('#b48cff');
    this.cyanTint = this._tint('#5ff0ff');
    this.greyTint = this._tint('#9aa0aa');
    this.headSprite = this._makeGlow('#ffffff', '#5ff0ff', '#7a4dff');

    // palettes (tail → head), precomputed strings
    this.palGlow = new Array(PAL_N); this.palMid = new Array(PAL_N);
    for (let i = 0; i < PAL_N; i++) {
      const u = i / (PAL_N - 1);
      const r = Math.round(TAIL_COLOR[0] + (HEAD_COLOR[0] - TAIL_COLOR[0]) * u);
      const g = Math.round(TAIL_COLOR[1] + (HEAD_COLOR[1] - TAIL_COLOR[1]) * u);
      const b = Math.round(TAIL_COLOR[2] + (HEAD_COLOR[2] - TAIL_COLOR[2]) * u);
      this.palGlow[i] = `rgb(${r},${g},${b})`;
      this.palMid[i] = `rgb(${Math.min(255, r + 40)},${Math.min(255, g + 25)},${Math.min(255, b + 20)})`;
    }

    // result glyph
    this.res = { on: false, t: 0, ok: true, rune: null, name: '', color: '#ffd27a', cracks: new Float32Array(3 * 7 * 2) };
    // ghost demo
    this.ghost = { on: false, rune: null, color: '#ffd27a', loop: true, x: 0, y: 0, size: 200, t: 0, dur: 2, hold: 0.9, fade: 0.35, pt: { x: 0, y: 0, dx: 1, dy: 0, stroke: 0 } };

    this._hadContent = false;
    this.gx = new Float32Array(GHOST_STEPS + 2); this.gy = new Float32Array(GHOST_STEPS + 2);
    this._dash = [3, 9];
    this._noDash = [];
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onResize);
    this.resize();
  }

  // ---------- sprites ----------
  _canvas(size) {
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    return c;
  }
  _makeGlow(inner, mid, outer) {
    const c = this._canvas(128), g = c.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, inner); gr.addColorStop(0.18, inner); gr.addColorStop(0.4, mid); gr.addColorStop(0.75, outer); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = 0.95; g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    return c;
  }
  _makeSmoke() {
    const c = this._canvas(96), g = c.getContext('2d');
    const gr = g.createRadialGradient(48, 48, 2, 48, 48, 48);
    gr.addColorStop(0, 'rgba(170,172,182,0.75)'); gr.addColorStop(0.55, 'rgba(120,122,134,0.35)'); gr.addColorStop(1, 'rgba(90,92,104,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 96, 96);
    return c;
  }
  _tint(color) {
    let i = this.tintMap.get(color);
    if (i !== undefined) return i;
    if (this.tints.length >= 250) return 0;
    const dot = this._makeGlow('#ffffff', color, 'rgba(0,0,0,0.0)');
    const star = this._canvas(96), g = star.getContext('2d');
    g.translate(48, 48);
    const glow = g.createRadialGradient(0, 0, 0, 0, 0, 30);
    glow.addColorStop(0, '#fff'); glow.addColorStop(0.3, color); glow.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = 0.5; g.fillStyle = glow; g.beginPath(); g.arc(0, 0, 30, 0, TAU); g.fill();
    g.globalAlpha = 1; g.fillStyle = '#fff';
    g.beginPath();
    for (let a = 0; a < 8; a++) {
      const r = a % 2 === 0 ? 44 : 6, ang = a * Math.PI / 4;
      if (a === 0) g.moveTo(Math.cos(ang) * r, Math.sin(ang) * r); else g.lineTo(Math.cos(ang) * r, Math.sin(ang) * r);
    }
    g.closePath(); g.shadowColor = color; g.shadowBlur = 8; g.fill();
    i = this.tints.length;
    this.tints.push({ color, star, dot });
    this.tintMap.set(color, i);
    return i;
  }

  // ---------- layout ----------
  resize() {
    const cv = this.canvas;
    const cw = cv.clientWidth || window.innerWidth || 800;
    const ch = cv.clientHeight || window.innerHeight || 600;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.round(cw * dpr)), H = Math.max(1, Math.round(ch * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    this.dpr = dpr; this.w = cw; this.h = ch;
    this.k = Math.max(0.75, Math.min(1.5, Math.min(cw, ch) / 720));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._hadContent = true;           // force one clear/redraw after a resize
  }

  // ---------- drawing session ----------
  begin(x, y) {
    if (!this.active) {
      this.active = true;
      this.n = 0; this.nStrokes = 0; this.session = 0; this.carry = 0;
    } else if (this.strokeOpen) {
      this.endStroke();
    }
    this._openStroke(x, y);
  }

  _openStroke(x, y) {
    if (this.nStrokes >= MAX_STROKES || this.n >= MAX_POINTS) { this.strokeOpen = false; return; }
    this.starts[this.nStrokes] = this.n;
    this.nStrokes++;
    this.strokeOpen = true;
    this.px[this.n] = x; this.py[this.n] = y; this.n++;
    this.starts[this.nStrokes] = this.n;
    this._burst(x, y, 4, 40);
  }

  addPoint(x, y) {
    if (!this.active) return;
    if (!this.strokeOpen) { this._openStroke(x, y); return; }
    if (this.n >= MAX_POINTS) return;
    const i = this.n - 1;
    const dx = x - this.px[i], dy = y - this.py[i];
    const d = Math.hypot(dx, dy);
    if (d < MIN_STEP) return;
    this.px[this.n] = x; this.py[this.n] = y; this.n++;
    this.starts[this.nStrokes] = this.n;
    // sparkles along the path
    this.carry += d;
    const every = 7 * this.k;
    while (this.carry >= every) {
      this.carry -= every;
      const t = 1 - this.carry / d;
      this._spawn(this.px[i] + dx * t + (Math.random() - 0.5) * 6, this.py[i] + dy * t + (Math.random() - 0.5) * 6,
        (Math.random() - 0.5) * 36, -10 - Math.random() * 34, 0.45 + Math.random() * 0.55,
        (5 + Math.random() * 9) * this.k, Math.random() < 0.55 ? KIND_STAR : KIND_DOT, Math.random() < 0.5 ? this.defaultTint : (Math.random() < 0.5 ? this.cyanTint : this.violetTint), 0);
    }
  }

  endStroke() { this.strokeOpen = false; }

  // Ends the session: returns the strokes (CSS px {x,y}) and dissolves the ink upward into sparkles.
  finish() {
    this.strokeOpen = false;
    const strokes = [];
    for (let s = 0; s < this.nStrokes; s++) {
      const a = this.starts[s], b = s + 1 < this.nStrokes ? this.starts[s + 1] : this.n;
      const st = [];
      for (let i = a; i < b; i++) st.push({ x: this.px[i], y: this.py[i] });
      if (st.length) strokes.push(st);
    }
    if (this.n > 0) {
      this.dx.set(this.px.subarray(0, this.n)); this.dy.set(this.py.subarray(0, this.n));
      this.dn = this.n; this.dStrokes = this.nStrokes;
      for (let s = 0; s <= this.nStrokes; s++) this.dStarts[s] = this.starts[s];
      this.dT = 0;
      const step = Math.max(1, Math.floor(this.n / 70));
      for (let i = 0; i < this.n; i += step) {
        this._spawn(this.px[i] + (Math.random() - 0.5) * 4, this.py[i], (Math.random() - 0.5) * 50, -50 - Math.random() * 110,
          0.35 + Math.random() * 0.35, (5 + Math.random() * 8) * this.k, Math.random() < 0.6 ? KIND_STAR : KIND_DOT,
          Math.random() < 0.4 ? this.defaultTint : (Math.random() < 0.5 ? this.cyanTint : this.violetTint), 0);
      }
    }
    this.active = false; this.n = 0; this.nStrokes = 0;
    return strokes;
  }

  // Clears the drawing immediately (faint puff of dust, no sparkles flood).
  cancel() {
    if (this.n > 0) this._burst(this.px[this.n - 1], this.py[this.n - 1], 6, 50);
    this.active = false; this.strokeOpen = false; this.n = 0; this.nStrokes = 0; this.dT = DISSOLVE_TIME;
    this._hadContent = true;
  }

  // ---------- result ----------
  showResult({ rune = null, name = '', colorHex = '#ffd27a', ok = true } = {}) {
    const r = this.res;
    r.on = true; r.t = 0; r.ok = !!ok; r.rune = rune; r.name = name || ''; r.color = ok ? hexStr(colorHex) : '#9aa0aa';
    const cx = this.w / 2, cy = this.h * 0.42, size = Math.min(this.w, this.h) * 0.3;
    if (ok) {
      const tint = this._tint(r.color);
      for (let i = 0; i < 30; i++) {
        const a = Math.random() * TAU, sp = 70 + Math.random() * 190;
        this._spawn(cx + Math.cos(a) * size * 0.2, cy + Math.sin(a) * size * 0.2, Math.cos(a) * sp, Math.sin(a) * sp - 20, 0.5 + Math.random() * 0.6,
          (6 + Math.random() * 12) * this.k, Math.random() < 0.6 ? KIND_STAR : KIND_DOT, Math.random() < 0.7 ? tint : this.defaultTint, 0);
      }
    } else {
      for (let i = 0; i < this.pcount; i++) {   // the dissolving ink turns to dull ash
        if (this.pkind[i] !== KIND_SMOKE) { this.ptint[i] = this.greyTint; this.plife[i] *= 0.6; }
      }
      for (let i = 0; i < 16; i++) {
        const a = Math.random() * TAU, sp = 15 + Math.random() * 55;
        this._spawn(cx + Math.cos(a) * size * 0.25, cy + Math.sin(a) * size * 0.25, Math.cos(a) * sp, Math.sin(a) * sp - 38, 0.8 + Math.random() * 0.7,
          (26 + Math.random() * 34) * this.k, KIND_SMOKE, 0, 34 * this.k);
      }
      const c = r.cracks;
      for (let k = 0; k < 3; k++) {
        let x = 0, y = 0, a = Math.random() * TAU;
        for (let j = 0; j < 7; j++) {
          c[(k * 7 + j) * 2] = x; c[(k * 7 + j) * 2 + 1] = y;
          a += (Math.random() - 0.5) * 1.3;
          const step = size * (0.07 + Math.random() * 0.07);
          x += Math.cos(a) * step; y += Math.sin(a) * step;
        }
      }
    }
  }

  // ---------- ghost demonstration ----------
  playGhost(rune, colorHex = '#ffd27a', { loop = true, x = this.w / 2, y = this.h / 2, size = Math.min(this.w, this.h) * 0.34 } = {}) {
    const g = this.ghost;
    g.on = true; g.rune = rune; g.color = hexStr(colorHex); g.loop = loop; g.x = x; g.y = y; g.size = size; g.t = 0;
    g.dur = Math.max(1.3, Math.min(3.0, 0.9 + guideLength(rune, true) * 1.5));
    this._tint(g.color);
  }
  stopGhost() { this.ghost.on = false; this._hadContent = true; }

  // ---------- particles ----------
  _spawn(x, y, vx, vy, life, size, kind, tint, grow) {
    let i = this.pcount;
    if (i >= MAX_PARTICLES) i = (Math.random() * MAX_PARTICLES) | 0; else this.pcount++;
    this.pxs[i] = x; this.pys[i] = y; this.pvx[i] = vx; this.pvy[i] = vy;
    this.plife[i] = life; this.pmax[i] = life; this.psize[i] = size; this.prot[i] = Math.random() * TAU;
    this.pspin[i] = (Math.random() - 0.5) * 5; this.pkind[i] = kind; this.ptint[i] = tint; this.pgrow[i] = grow;
  }
  _burst(x, y, n, speed) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, sp = speed * (0.3 + Math.random());
      this._spawn(x, y, Math.cos(a) * sp, Math.sin(a) * sp - 10, 0.3 + Math.random() * 0.4, (4 + Math.random() * 6) * this.k, KIND_DOT, this.defaultTint, 0);
    }
  }

  _stepParticles(dt) {
    let i = 0;
    while (i < this.pcount) {
      const l = this.plife[i] - dt;
      if (l <= 0) {
        const j = --this.pcount;
        if (i !== j) {
          this.pxs[i] = this.pxs[j]; this.pys[i] = this.pys[j]; this.pvx[i] = this.pvx[j]; this.pvy[i] = this.pvy[j];
          this.plife[i] = this.plife[j]; this.pmax[i] = this.pmax[j]; this.psize[i] = this.psize[j]; this.prot[i] = this.prot[j];
          this.pspin[i] = this.pspin[j]; this.pkind[i] = this.pkind[j]; this.ptint[i] = this.ptint[j]; this.pgrow[i] = this.pgrow[j];
        }
        continue;
      }
      this.plife[i] = l;
      const drag = Math.exp(-2.2 * dt);
      this.pvx[i] *= drag; this.pvy[i] = this.pvy[i] * drag - (this.pkind[i] === KIND_SMOKE ? 14 : 10) * dt;
      this.pxs[i] += this.pvx[i] * dt; this.pys[i] += this.pvy[i] * dt;
      this.prot[i] += this.pspin[i] * dt;
      this.psize[i] += this.pgrow[i] * dt;
      i++;
    }
  }

  // ---------- rendering ----------
  update(dt) {
    if (!(dt > 0)) dt = 0.016;
    if (dt > 0.1) dt = 0.1;
    const cv = this.canvas;
    if (cv.clientWidth && (cv.clientWidth !== this.w || cv.clientHeight !== this.h)) this.resize();
    const res = this.res, gh = this.ghost;
    const visible = this.active || this.dT < DISSOLVE_TIME || res.on || gh.on || this.pcount > 0;
    if (!visible) {
      if (this._hadContent) { this.ctx.clearRect(0, 0, this.w, this.h); this._hadContent = false; }
      return;
    }
    this._hadContent = true;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    this.session += dt;
    if (this.dT < DISSOLVE_TIME) this.dT += dt;
    this._stepParticles(dt);

    ctx.globalCompositeOperation = 'lighter';
    if (gh.on) this._drawGhost(ctx, dt);
    if (this.dT < DISSOLVE_TIME && this.dn > 0) {
      const u = this.dT / DISSOLVE_TIME;
      this._drawInk(ctx, this.dx, this.dy, this.dStarts, this.dStrokes, this.dn, 1 - u, -46 * u * this.k, 1 - 0.55 * u, false);
    }
    if (this.active && this.n > 0) {
      this._drawInk(ctx, this.px, this.py, this.starts, this.nStrokes, this.n, 1, 0, 1, true);
      this._drawHead(ctx);
    }
    this._drawParticles(ctx, true);
    ctx.globalCompositeOperation = 'source-over';
    this._drawParticles(ctx, false);
    if (res.on) this._drawResult(ctx, dt);
    ctx.globalAlpha = 1;
  }

  _drawInk(ctx, xs, ys, starts, ns, n, alpha, offY, widthScale, live) {
    const k = this.k * widthScale;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.save();
    ctx.translate(0, offY);
    const passW = [32 * k, 13 * k, 4.2 * k], passA = [0.17, 0.5, 0.97];
    for (let pass = 0; pass < 3; pass++) {
      for (let s = 0; s < ns; s++) {
        const a = starts[s], b = s + 1 < ns ? starts[s + 1] : n;
        const len = b - a;
        if (len < 2) continue;
        const BATCH = 3;
        for (let i = a + 1; i < b; i += BATCH) {
          const e = Math.min(b - 1, i + BATCH - 1);
          const u = (i - a) / (len - 1);
          // taper: thin at the very start, full body, slightly thinner for the dissolved/old tail
          const taper = Math.min(1, 0.28 + (i - a) / 10) * (0.55 + 0.45 * Math.pow(u, 0.6));
          const fade = 0.42 + 0.58 * Math.pow(u, 0.7);
          const flick = live ? 0.9 + 0.1 * Math.sin(this.session * 18 + i * 0.7) : 1;
          ctx.globalAlpha = Math.max(0, passA[pass] * alpha * fade * flick);
          ctx.lineWidth = Math.max(0.8, passW[pass] * taper);
          ctx.strokeStyle = pass === 2 ? '#f4fdff' : (pass === 1 ? this.palMid[Math.min(PAL_N - 1, (u * PAL_N) | 0)] : this.palGlow[Math.min(PAL_N - 1, (u * PAL_N) | 0)]);
          ctx.beginPath();
          ctx.moveTo(xs[i - 1], ys[i - 1]);
          for (let j = i; j <= e; j++) ctx.lineTo(xs[j], ys[j]);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  _drawHead(ctx) {
    const i = this.n - 1;
    if (!this.strokeOpen) return;
    const x = this.px[i], y = this.py[i];
    const pulse = 1 + 0.12 * Math.sin(this.session * 14);
    const s = 62 * this.k * pulse;
    ctx.globalAlpha = 0.95;
    ctx.drawImage(this.headSprite, x - s / 2, y - s / 2, s, s);
    const star = this.tints[this.defaultTint].star, ss = 38 * this.k * pulse, rot = this.session * 1.7;
    const c = Math.cos(rot) * this.dpr, sn = Math.sin(rot) * this.dpr;
    ctx.setTransform(c, sn, -sn, c, x * this.dpr, y * this.dpr);
    ctx.globalAlpha = 0.85;
    ctx.drawImage(star, -ss / 2, -ss / 2, ss, ss);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // continuous sparkle trickle at the head
    if (Math.random() < 0.5) {
      this._spawn(x + (Math.random() - 0.5) * 8, y + (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 50, -18 - Math.random() * 40, 0.4 + Math.random() * 0.4,
        (4 + Math.random() * 6) * this.k, KIND_DOT, Math.random() < 0.5 ? this.cyanTint : this.defaultTint, 0);
    }
  }

  _drawParticles(ctx, additive) {
    const dpr = this.dpr;
    for (let i = 0; i < this.pcount; i++) {
      const smoke = this.pkind[i] === KIND_SMOKE;
      if (smoke === additive) continue;
      const f = this.plife[i] / this.pmax[i];
      let a, sprite;
      if (smoke) {
        a = Math.min(1, f * 1.6) * 0.5; sprite = this.smokeSprite;
      } else {
        const tw = 0.7 + 0.3 * Math.sin(this.prot[i] * 3 + this.plife[i] * 25);
        a = Math.min(1, f * 2.2) * tw;
        const t = this.tints[this.ptint[i]];
        sprite = this.pkind[i] === KIND_STAR ? t.star : t.dot;
      }
      const s = this.psize[i] * (smoke ? 1 : (0.5 + 0.5 * Math.min(1, f * 2)));
      ctx.globalAlpha = a;
      if (this.pkind[i] === KIND_STAR) {
        const c = Math.cos(this.prot[i]) * dpr, sn = Math.sin(this.prot[i]) * dpr;
        ctx.setTransform(c, sn, -sn, c, this.pxs[i] * dpr, this.pys[i] * dpr);
        ctx.drawImage(sprite, -s, -s, s * 2, s * 2);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      } else {
        ctx.drawImage(sprite, this.pxs[i] - s, this.pys[i] - s, s * 2, s * 2);
      }
    }
  }

  _drawResult(ctx, dt) {
    const r = this.res;
    r.t += dt;
    const u = r.t / RESULT_TIME;
    if (u >= 1) { r.on = false; return; }
    const alpha = smooth(0, 0.1, u) * (1 - smooth(0.58, 1, u));
    const pop = u < 0.22 ? 0.55 + 0.5 * easeOutBack(u / 0.22) : 1.05 + 0.1 * (u - 0.22);
    const size = Math.min(this.w, this.h) * 0.3 * pop;
    const cx = this.w / 2 + (r.ok ? 0 : Math.sin(r.t * 70) * 4 * (1 - u)), cy = this.h * 0.42 - u * 26 * this.k;
    ctx.save();
    ctx.globalCompositeOperation = r.ok ? 'lighter' : 'source-over';
    if (r.rune) {
      drawRuneDiagram(ctx, r.rune, cx - size / 2, cy - size / 2, size, { color: r.color, lineWidth: Math.max(2.5, size * 0.034), glow: r.ok, alpha: alpha * (r.ok ? 1 : 0.7) });
    } else {
      ctx.globalAlpha = alpha * 0.7; ctx.strokeStyle = r.color; ctx.lineWidth = size * 0.03;
      ctx.beginPath(); ctx.arc(cx, cy, size * 0.32, 0.4, TAU - 0.9); ctx.stroke();
    }
    if (!r.ok) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = alpha * 0.85; ctx.strokeStyle = '#4a4d58'; ctx.lineWidth = Math.max(1.5, size * 0.016);
      ctx.beginPath();
      for (let kk = 0; kk < 3; kk++) {
        ctx.moveTo(cx + r.cracks[kk * 14], cy + r.cracks[kk * 14 + 1]);
        for (let j = 1; j < 7; j++) ctx.lineTo(cx + r.cracks[(kk * 7 + j) * 2], cy + r.cracks[(kk * 7 + j) * 2 + 1]);
      }
      ctx.stroke();
    }
    if (r.name) {
      const fs = Math.max(16, Math.min(this.w, this.h) * 0.065) * (0.9 + 0.1 * pop);
      ctx.globalCompositeOperation = 'source-over';
      ctx.font = `700 ${fs.toFixed(1)}px ${FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const ty = cy + size * 0.62;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = fs * 0.14; ctx.strokeStyle = 'rgba(14,8,34,0.85)'; ctx.lineJoin = 'round';
      ctx.strokeText(r.name, cx, ty);
      ctx.shadowColor = r.color; ctx.shadowBlur = r.ok ? fs * 0.55 : 4;
      ctx.fillStyle = r.ok ? '#fff6dc' : '#b4b8c4';
      ctx.fillText(r.name, cx, ty);
    }
    ctx.restore();
  }

  _drawGhost(ctx, dt) {
    const g = this.ghost;
    g.t += dt;
    const cycle = g.dur + g.hold + g.fade;
    let tt = g.t;
    if (tt >= cycle) {
      if (!g.loop) { g.on = false; return; }
      g.t = tt = tt % cycle;
    }
    const draw = Math.min(1, tt / g.dur);
    const ease = draw < 1 ? draw * draw * (3 - 2 * draw) * 0.35 + draw * 0.65 : 1;
    const fade = tt > g.dur + g.hold ? 1 - (tt - g.dur - g.hold) / g.fade : 1;
    const size = g.size, ox = g.x - size / 2, oy = g.y - size / 2, pad = size * 0.14, span = size - pad * 2;
    const p = g.pt;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // faint guide
    ctx.setLineDash(this._dash);
    ctx.globalAlpha = 0.2 * fade; ctx.strokeStyle = g.color; ctx.lineWidth = Math.max(1.5, size * 0.012);
    ctx.beginPath();
    for (let i = 0; i <= GHOST_STEPS; i++) {
      guidePointAt(g.rune, i / GHOST_STEPS, p, true);
      const x = ox + pad + p.x * span, y = oy + pad + p.y * span;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash(this._noDash);
    // drawn part: sample the path once, then stroke it in a few alpha/width bins (no bead artefacts from overlapping caps)
    const lw = Math.max(3, size * 0.034);
    const steps = Math.max(16, Math.ceil(GHOST_STEPS * ease));
    const gx = this.gx, gy = this.gy;
    for (let i = 0; i <= steps; i++) {
      const t = ease * i / steps;
      guidePointAt(g.rune, t, p, true);
      const wob = Math.sin(t * 41) * size * 0.003;
      gx[i] = ox + pad + p.x * span + wob; gy[i] = oy + pad + p.y * span - wob;
    }
    const BINS = 16;
    ctx.lineCap = 'butt';
    for (let pass = 0; pass < 2; pass++) {
      ctx.strokeStyle = pass === 0 ? g.color : '#ffffff';
      for (let b = 0; b < BINS; b++) {
        const i0 = Math.floor(steps * b / BINS), i1 = Math.ceil(steps * (b + 1) / BINS);
        const u = (b + 0.5) / BINS;                       // 0 tail → 1 head
        ctx.globalAlpha = (0.2 + 0.8 * u) * fade * (pass === 0 ? 0.7 : 0.95);
        ctx.lineWidth = lw * (pass === 0 ? 2.2 : 0.75) * (0.45 + 0.55 * u);
        ctx.beginPath(); ctx.moveTo(gx[i0], gy[i0]);
        for (let i = i0 + 1; i <= i1 && i <= steps; i++) ctx.lineTo(gx[i], gy[i]);
        ctx.stroke();
      }
    }
    ctx.lineCap = 'round';
    const hx = gx[steps], hy = gy[steps];
    // finger / pointer
    if (draw < 1 || tt < g.dur + g.hold * 0.5) {
      const s = Math.min(size * 0.2, 84 * this.k), ringR = Math.min(size * 0.034, 13 * this.k);
      ctx.globalAlpha = 0.9 * fade;
      ctx.drawImage(this.headSprite, hx - s / 2, hy - s / 2, s, s);
      ctx.globalAlpha = 0.9 * fade; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(1.5, size * 0.012);
      ctx.beginPath(); ctx.arc(hx, hy, ringR * (1 + 0.15 * Math.sin(g.t * 12)), 0, TAU); ctx.stroke();
      if (draw < 1 && Math.random() < 0.6) {
        this._spawn(hx + (Math.random() - 0.5) * 6, hy + (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 40, -14 - Math.random() * 30, 0.4 + Math.random() * 0.4,
          (4 + Math.random() * 6) * this.k, Math.random() < 0.5 ? KIND_STAR : KIND_DOT, this._tint(g.color), 0);
      }
    }
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('orientationchange', this._onResize);
    this.active = false; this.n = 0; this.pcount = 0; this.res.on = false; this.ghost.on = false;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.tints.length = 0; this.tintMap.clear();
  }
}
