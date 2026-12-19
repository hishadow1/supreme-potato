// Rune recognizer accuracy / rejection / timing test.  Usage: node tools/test-recognizer.mjs [--n 400] [--seed 1] [--verbose]
// Synthetic "human-like" drawings are generated here independently from the template definitions:
// random rotation ±15°, non-uniform scale (aspect 0.7–1.4), jitter, wobble, corner rounding, over/undershoot,
// uneven point spacing, different start points / directions, single- and multi-stroke variants.
import { Recognizer } from '../js/gesture/recognizer.js';
import { RUNE_IDS } from '../js/gesture/templates.js';
import { DRAW } from '../shared/constants.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? Number(args[i + 1]) : d; };
const N_PER = opt('n', 400);
const SEED = opt('seed', 1);
const VERBOSE = args.includes('--verbose');

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rnd = mulberry32(SEED);
const U = (a, b) => a + (b - a) * rnd();
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const chance = (p) => rnd() < p;
const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += rnd(); return (u - 3) * Math.SQRT2; };
const TAU = Math.PI * 2, DEG = Math.PI / 180;

// ---------- base shapes: arrays of strokes, each an array of [x,y] vertices (polyline), unit-ish box, y down ----------
function arcPoly(cx, cy, rx, ry, a0, a1, n = 80, drift = 0) {
  const p = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, a = a0 + (a1 - a0) * t, k = 1 + drift * t;
    p.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  return p;
}
const reverseIf = (p, c) => (c ? p.slice().reverse() : p);

const SHAPES = {
  circle() {
    const turns = U(0.8, 1.15), a0 = U(0, TAU), dir = chance(0.5) ? 1 : -1;
    const egg = U(0, 0.1), ph = U(0, TAU), drift = U(-0.08, 0.08);
    const p = [];
    const n = 90;
    for (let i = 0; i <= n; i++) {
      const a = a0 + dir * turns * TAU * i / n;
      const r = 0.5 * (1 + egg * Math.sin(a + ph)) * (1 + drift * i / n);
      p.push([0.5 + Math.cos(a) * r, 0.5 + Math.sin(a) * r]);
    }
    return [p];
  },
  plus() {
    const v0 = U(-0.06, 0.06), h0 = U(-0.06, 0.06);
    const vt = U(0.0, 0.1), vb = U(0.9, 1), hl = U(0, 0.1), hr = U(0.9, 1);
    const cx = 0.5 + v0, cy = 0.5 + h0;
    const style = Math.floor(rnd() * 6);
    const vertical = (a, b) => [[cx, a], [cx, b]];
    const horizontal = (a, b) => [[a, cy], [b, cy]];
    switch (style) {
      case 0: return [reverseIf(vertical(vt, vb), chance(0.3)), reverseIf(horizontal(hl, hr), chance(0.3))];
      case 1: return [reverseIf(horizontal(hl, hr), chance(0.3)), reverseIf(vertical(vt, vb), chance(0.3))];
      case 2: return [[[cx, vt], [cx, vb], [cx, cy], [hl, cy], [hr, cy]]];            // retrace to middle then horizontal
      case 3: return [[[hl, cy], [hr, cy], [cx, cy], [cx, vt], [cx, vb]]];
      case 4: return [[[cx, vt], [cx, cy], [hl, cy], [hr, cy], [cx, cy], [cx, vb]]];  // down, left, right, back, down
      default: return [[[cx, vb], [cx, vt], [cx, cy], [hr, cy], [hl, cy]]];
    }
  },
  line() {
    const sag = chance(0.5) ? U(-0.12, 0.12) : U(-0.04, 0.04);
    const n = 20;
    const p = [];
    for (let i = 0; i <= n; i++) { const t = i / n; p.push([t, sag * Math.sin(t * Math.PI)]); }
    if (chance(0.15)) p.push([U(0.8, 0.97), U(-0.03, 0.03)]);
    if (chance(0.2)) p.push([1.03, U(0.0, 0.06)]);
    return [reverseIf(p, chance(0.5))];
  },
  zigzag() {
    const seg = pick([4, 4, 5, 6]);
    const h = U(0.4, 0.8), first = chance(0.5) ? 0 : 1;
    const xs = [0];
    for (let i = 1; i <= seg; i++) xs.push(i / seg + (i < seg ? U(-0.1, 0.1) / seg : 0));
    const p = xs.map((x, i) => [x, ((i + first) % 2) * h * U(0.85, 1.1)]);
    return [reverseIf(p, chance(0.4))];
  },
  lightning() {
    if (chance(0.55)) {
      const tl = U(0.0, 0.2), tr = U(0.8, 1.0), bl = U(0.0, 0.2), br = U(0.8, 1.0);
      const p = [[tl, 0], [tr, U(-0.03, 0.03)], [bl + U(-0.05, 0.1), 1 + U(-0.03, 0.03)], [br, 1]];
      return [reverseIf(p, chance(0.2))];
    }
    const x = U(0.6, 0.8);
    const p = [[x, 0], [U(0.15, 0.3), U(0.45, 0.6)], [U(0.55, 0.7), U(0.5, 0.58)], [U(0.2, 0.35), 1]];
    return [reverseIf(p, chance(0.15))];
  },
  arrow() {
    const hl = U(0.27, 0.42), ha = U(25, 45) * DEG;
    const shaft = [[0, 0], [1, 0]];
    const wing = (s) => [1 - Math.cos(ha) * hl, s * Math.sin(ha) * hl];
    const style = Math.floor(rnd() * 4);
    let strokes;
    if (style === 0) strokes = [shaft, [wing(-1), [1, 0], wing(1)]];
    else if (style === 1) strokes = [[[0, 0], [1, 0], wing(-1), [1, 0], wing(1)]];
    else if (style === 2) strokes = [[wing(-1), [1, 0], wing(1)], [[0, 0], [1, 0]]];
    else strokes = [[[0, 0], [1, 0], wing(1)], [[1, 0], wing(-1)]];
    const rot = pick([0, 0, 0, 90, 180, 270]) * DEG;
    const c = Math.cos(rot), s = Math.sin(rot);
    return strokes.map((st) => st.map(([x, y]) => [0.5 + (x - 0.5) * c - y * s, 0.5 + (x - 0.5) * s + y * c]));
  },
  triangle() {
    const kind = Math.floor(rnd() * 3);
    let v;
    if (kind === 0) v = [[0.5, 0], [1, 1], [0, 1]];
    else if (kind === 1) v = [[0.5 + U(-0.2, 0.2), 0], [1, 1], [0, 1]];
    else v = [[0, 0], [0, 1], [1, 1]];
    v = v.map(([x, y]) => [x + U(-0.05, 0.05), y + U(-0.05, 0.05)]);
    if (chance(0.25)) v = v.map(([x, y]) => [x, 1 - y]);
    const s = Math.floor(rnd() * 3), dir = chance(0.5);
    const order = dir ? [0, 1, 2] : [0, 2, 1];
    const seq = [];
    for (let i = 0; i < 3; i++) seq.push(v[order[(s + i) % 3]]);
    const close = U(0.9, 1.15);   // under/overshoot of the closing edge
    const first = seq[0], last = seq[2];
    seq.push([last[0] + (first[0] - last[0]) * close, last[1] + (first[1] - last[1]) * close]);
    if (close > 1.05 && chance(0.5)) seq.push([seq[1][0] * 0.2 + seq[0][0] * 0.8, seq[1][1] * 0.2 + seq[0][1] * 0.8]);
    return [seq];
  },
  spiral() {
    const turns = U(1.6, 3), a0 = U(0, TAU), dir = chance(0.5) ? 1 : -1, inward = chance(0.5);
    const p = [];
    const n = 140;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const r = inward ? 0.5 * (1 - 0.9 * t) : 0.5 * (0.1 + 0.9 * t);
      const a = a0 + dir * turns * TAU * t;
      p.push([0.5 + Math.cos(a) * r, 0.5 + Math.sin(a) * r]);
    }
    return [p];
  },
  star() {
    const inv = chance(0.3) ? Math.PI : 0;
    const k = U(0.92, 1.08);
    const v = [];
    for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * 72 * DEG + inv; v.push([0.5 + Math.cos(a) * 0.5 * k * U(0.95, 1.05), 0.5 + Math.sin(a) * 0.5 * k * U(0.95, 1.05)]); }
    const start = pick([0, 0, 0, 1, 2, 3, 4]);
    let ord = [0, 2, 4, 1, 3, 0].map((i) => (i + start) % 5);
    if (chance(0.5)) ord = [0, 3, 1, 4, 2, 0].map((i) => (i + start) % 5);
    const p = ord.map((i) => v[i]);
    if (chance(0.3)) p.push(p[1]);
    return [p];
  },
  swirl() {
    const periods = U(1.0, 1.6), amp = U(0.14, 0.24), len = 1;
    const curl = chance(0.85) ? U(0.6, 1.0) : 0;
    const up = chance(0.5) ? -1 : 1;
    const p = [];
    const n = 50;
    for (let i = 0; i <= n; i++) { const t = i / n; p.push([t * len, up * amp * Math.sin(t * periods * TAU)]); }
    if (curl > 0) {
      const last = p[p.length - 1];
      const ph = periods * TAU;
      const slope = up * amp * Math.cos(ph) * ph;
      const dirv = slope >= 0 ? 1 : -1, r = U(0.09, 0.14);
      const heading = Math.atan2(slope, 1);
      const cx = last[0] + Math.cos(heading + dirv * Math.PI / 2) * r, cy = last[1] + Math.sin(heading + dirv * Math.PI / 2) * r;
      const a0 = Math.atan2(last[1] - cy, last[0] - cx);
      for (let i = 1; i <= 30; i++) { const a = a0 - dirv * (i / 30) * curl * TAU; const rr = r * (1 - 0.3 * i / 30); p.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]); }
    }
    return [reverseIf(p, chance(0.2))];
  },
  v() {
    const left = U(0, 0.25), apexX = U(0.4, 0.6) + (chance(0.4) ? U(-0.2, 0.15) : 0);
    const rightY = chance(0.4) ? U(0, 0.5) : U(-0.05, 0.1);
    const leftY = chance(0.3) ? U(0.3, 0.6) : U(-0.05, 0.1);
    const p = [[left, leftY], [apexX, 1], [1, rightY]];
    return [reverseIf(p, chance(0.4))];
  },
};

// ---------- scribbles ----------
const SCRIBBLES = {
  randomPoints() {
    const n = Math.floor(U(15, 60));
    const p = []; for (let i = 0; i < n; i++) p.push([rnd(), rnd()]);
    return [p];
  },
  tightZig() {
    const n = Math.floor(U(10, 24)), h = U(0.3, 1);
    const p = []; for (let i = 0; i <= n; i++) p.push([i / n + U(-0.02, 0.02), (i % 2) * h * U(0.7, 1.2)]);
    return [p];
  },
  randomWalk() {
    const n = Math.floor(U(40, 120));
    let x = 0.5, y = 0.5, a = U(0, TAU);
    const p = [[x, y]];
    for (let i = 0; i < n; i++) { a += U(-1.6, 1.6); x += Math.cos(a) * 0.05; y += Math.sin(a) * 0.05; p.push([x, y]); }
    return [p];
  },
  squiggleLine() {
    const n = 40, p = []; for (let i = 0; i <= n; i++) p.push([i / n, 0.5 + U(0.1, 0.3) * (i % 2 ? 1 : -1) * U(0.5, 1.5)]);
    return [p];
  },
  bezier() {
    const pts = []; for (let i = 0; i < 7; i++) pts.push([rnd(), rnd()]);
    const p = [];
    for (let i = 0; i <= 60; i++) {
      const t = i / 60;
      // simple de Casteljau on 7 points
      let a = pts.map((q) => q.slice());
      for (let k = a.length - 1; k > 0; k--) for (let j = 0; j < k; j++) { a[j][0] = a[j][0] * (1 - t) + a[j + 1][0] * t; a[j][1] = a[j][1] * (1 - t) + a[j + 1][1] * t; }
      p.push([a[0][0], a[0][1]]);
    }
    return [p];
  },
  scrawl() {
    const strokes = [];
    for (let s = 0; s < Math.floor(U(2, 5)); s++) { const p = []; let x = rnd(), y = rnd(); for (let i = 0; i < 10; i++) { x += U(-0.4, 0.4); y += U(-0.4, 0.4); p.push([x, y]); } strokes.push(p); }
    return strokes;
  },
  blobLoops() {
    const p = []; const loops = Math.floor(U(3, 6));
    for (let i = 0; i <= 120; i++) { const a = i / 120 * TAU * loops; p.push([0.5 + Math.cos(a) * 0.3 + 0.2 * Math.sin(i * 0.37), 0.5 + Math.sin(a * 1.3) * 0.3 + 0.2 * Math.cos(i * 0.23)]); }
    return [p];
  },
  dotsAndDashes() {
    const strokes = [];
    for (let s = 0; s < 6; s++) { const x = rnd(), y = rnd(); strokes.push([[x, y], [x + U(-0.2, 0.2), y + U(-0.2, 0.2)]]); }
    return strokes;
  },
};

// ---------- distortion + sampling: shape → noisy, unevenly sampled px strokes ----------
function render(shapeFn, level) {
  const raw = shapeFn();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const st of raw) for (const [x, y] of st) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const span = Math.max(x1 - x0, y1 - y0, 1e-6);
  const size = U(150, 420);
  const k = size / span;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  // to centred px space
  const strokes = raw.map((st) => st.map(([x, y]) => [(x - cx) * k, (y - cy) * k]));
  const rot = U(-15, 15) * DEG * (level === 0 ? 0.5 : 1);
  const aspect = Math.exp(U(Math.log(0.7), Math.log(1.4)) * (level === 0 ? 0.4 : 1));
  const sx = Math.sqrt(aspect), sy = 1 / sx;
  const jitter = [0.002, 0.005, 0.009][level] * U(0.3, 1) * size;
  const wob = [0.004, 0.014, 0.026][level] * U(0, 1) * size;
  const roundR = [0.01, 0.03, 0.05][level] * U(0, 1) * size;
  const wf = U(1, 3), wp = U(0, TAU);
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const ox = U(200, 700), oy = U(200, 500);
  const baseStep = U(3, 14), speedVar = U(0.2, 1.2), sp = U(0.8, 1.2);
  const out = [];
  for (const st of strokes) {
    const dense = [];
    for (let i = 1; i < st.length; i++) {
      const [ax, ay] = st[i - 1], [bx, by] = st[i];
      const d = Math.hypot(bx - ax, by - ay);
      const n = Math.max(1, Math.ceil(d / 1.5));
      for (let j = (i === 1 ? 0 : 1); j <= n; j++) dense.push([ax + (bx - ax) * j / n, ay + (by - ay) * j / n]);
    }
    if (!dense.length) dense.push(st[0].slice());
    const w = Math.round(roundR / 1.5);
    const sm = [];
    for (let i = 0; i < dense.length; i++) {
      const r = Math.min(w, i, dense.length - 1 - i);
      let a = 0, b = 0;
      for (let j = i - r; j <= i + r; j++) { a += dense[j][0]; b += dense[j][1]; }
      sm.push([a / (2 * r + 1), b / (2 * r + 1)]);
    }
    const cum = [0];
    for (let i = 1; i < sm.length; i++) cum.push(cum[i - 1] + Math.hypot(sm[i][0] - sm[i - 1][0], sm[i][1] - sm[i - 1][1]));
    const L = cum[cum.length - 1] || 1;
    const pts = [];
    let s = 0, idx = 0;
    for (;;) {
      while (idx < cum.length - 1 && cum[idx] < s) idx++;
      const p = sm[idx], q = sm[Math.min(idx + 1, sm.length - 1)], q0 = sm[Math.max(idx - 1, 0)];
      let tx = q[0] - q0[0], ty = q[1] - q0[1]; const tm = Math.hypot(tx, ty) || 1; tx /= tm; ty /= tm;
      const prog = s / L;
      const wb = Math.sin(prog * wf * TAU + wp) * wob;
      const x = (p[0] - ty * wb + gauss() * jitter) * sx, y = (p[1] + tx * wb + gauss() * jitter) * sy;
      pts.push({ x: ox + x * cr - y * sr, y: oy + x * sr + y * cr });
      if (s >= L) break;
      const speed = 1 + speedVar * Math.sin(prog * Math.PI * 2 * sp + 1);
      s = Math.min(L, s + Math.max(1.2, baseStep * speed * U(0.4, 1.6)));
    }
    out.push(pts);
  }
  return out;
}

function ascii(strokes, W = 56, H = 22) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const st of strokes) for (const p of st) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const s = Math.max(x1 - x0, (y1 - y0) * 2, 1);
  const g = Array.from({ length: H }, () => Array(W).fill(' '));
  strokes.forEach((st, si) => { for (let i = 0; i < st.length; i++) { const a = st[i], b = st[Math.max(0, i - 1)]; for (let t = 0; t <= 1; t += 0.25) { const x = Math.round(((a.x * t + b.x * (1 - t)) - x0) / s * (W - 1)), y = Math.round(((a.y * t + b.y * (1 - t)) - y0) / s * (W - 1) / 2); if (g[y] && g[y][x] !== undefined) g[y][x] = String(si % 10); } } });
  return g.map((r) => r.join('').trimEnd()).join('\n').replace(/\n+$/, '');
}
// ---------- run ----------
const rec = new Recognizer();
const names = [...RUNE_IDS, 'none'];
const confusion = {};
for (const r of [...RUNE_IDS, 'scribble']) { confusion[r] = {}; for (const n of names) confusion[r][n] = 0; }
const bySloppy = {};
const failures = {};
const fmt = (v, w = 5) => String(v).padStart(w);

const samples = [];
for (const r of RUNE_IDS) for (let i = 0; i < N_PER; i++) {
  const level = i % 3;
  samples.push({ truth: r, level, strokes: render(SHAPES[r], level) });
}
const scribbleKeys = Object.keys(SCRIBBLES);
for (let i = 0; i < N_PER * 4; i++) {
  samples.push({ truth: 'scribble', level: 1, kind: scribbleKeys[i % scribbleKeys.length], strokes: render(SCRIBBLES[scribbleKeys[i % scribbleKeys.length]], 1) });
}
let degenerate = 0;
for (const bad of [[], [[]], [[{ x: 5, y: 5 }]], [[{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }]], [[{ x: 0, y: 0 }, { x: 300, y: 0 }], []]]) {
  const res = rec.recognize(bad);
  const ok = res && Number.isFinite(res.score) && res.top.length === 3 && res.top.every((t) => Number.isFinite(t.score)) && Number.isFinite(res.length) && typeof res.tooShort === 'boolean';
  if (!ok) { degenerate++; console.log('DEGENERATE FAIL', JSON.stringify(res)); }
}
// identical points with long "length" impossible; also NaN input must not throw or return NaN
{
  const res = rec.recognize([[{ x: NaN, y: 1 }, { x: 100, y: 100 }, { x: 300, y: 10 }]]);
  if (!Number.isFinite(res.score)) { degenerate++; console.log('NaN input produced NaN'); }
  const long = Array.from({ length: 5000 }, (_, i) => ({ x: i, y: Math.sin(i / 20) * 40 }));
  const r2 = rec.recognize([long]);
  if (!Number.isFinite(r2.score)) { degenerate++; console.log('long input NaN'); }
}

if (process.env.DUMP) { const fs = await import('node:fs'); fs.writeFileSync(process.env.DUMP, JSON.stringify(samples)); }
const scoreOwn = Object.fromEntries(RUNE_IDS.map((r) => [r, []]));
const scoreScr = {};
const t0 = process.hrtime.bigint();
for (const s of samples) {
  const res = rec.recognize(s.strokes);
  const accepted = res.rune !== null && res.score >= DRAW.CONFIDENCE;
  const pred = accepted ? res.rune : 'none';
  if (s.truth === "scribble") (scoreScr[s.kind] = scoreScr[s.kind] || []).push(res.score);
  else { const own = res.top.find((t) => t.rune === s.truth); scoreOwn[s.truth].push(own ? own.score : 0); }
  confusion[s.truth][pred]++;
  const key = s.truth + ':' + s.level;
  bySloppy[key] = bySloppy[key] || { n: 0, ok: 0 };
  bySloppy[key].n++;
  if (pred === s.truth) bySloppy[key].ok++;
  else if (VERBOSE && s.truth !== 'scribble') { if (process.env.ASCII === s.truth && (failures[s.truth] || []).length < 3) console.log('--- ' + s.truth + ' lvl' + s.level + ' score ' + res.score.toFixed(2) + ' top ' + res.top.map((t) => t.rune + ':' + t.score.toFixed(2)).join(' ') + '\n' + ascii(s.strokes)); } if (VERBOSE && s.truth !== 'scribble' && pred !== s.truth) (failures[s.truth] = failures[s.truth] || []).push({ pred, score: res.score.toFixed(2), D: (rec.runeBest[rec.runeIndex.get(s.truth)] - rec.pens[rec.runeIndex.get(s.truth)]).toFixed(3), pen: rec.pens[rec.runeIndex.get(s.truth)].toFixed(3), top: res.top.map((t) => t.rune + ':' + t.score.toFixed(2)).join(' '), lvl: s.level, f: JSON.stringify(rec.features(s.strokes)) });
}
const elapsed = Number(process.hrtime.bigint() - t0) / 1e6;

// timing
let sinks = 0;
const tt = process.hrtime.bigint();
const T = 2000;
for (let i = 0; i < T; i++) sinks += rec.recognize(samples[(i * 7) % samples.length].strokes).score;
const avgMs = Number(process.hrtime.bigint() - tt) / 1e6 / T;

// ---------- report ----------
console.log('\nConfusion matrix (rows = drawn, cols = recognised; none = below threshold)');
console.log(fmt('', 10) + names.map((n) => fmt(n.slice(0, 5), 6)).join(''));
for (const r of Object.keys(confusion)) console.log(fmt(r, 10) + names.map((n) => fmt(confusion[r][n], 6)).join(''));

const STARTERS = new Set(['circle', 'plus', 'line']);
let pass = degenerate === 0;
console.log('\nPer-rune accuracy (accepted & correct):');
const accuracy = {};
for (const r of RUNE_IDS) {
  const row = confusion[r];
  const tot = Object.values(row).reduce((a, b) => a + b, 0);
  const acc = row[r] / tot;
  accuracy[r] = acc;
  const need = STARTERS.has(r) ? 0.98 : 0.9;
  const lv = [0, 1, 2].map((l) => { const b = bySloppy[r + ':' + l]; return (100 * b.ok / b.n).toFixed(1) + '%'; }).join(' / ');
  const ok = acc >= need;
  if (!ok) pass = false;
  console.log(`  ${r.padEnd(10)} ${(acc * 100).toFixed(1).padStart(5)}%  (need ${need * 100}%)  clean/normal/sloppy: ${lv}  ${ok ? 'OK' : 'FAIL'}`);
}
const scrTot = Object.values(confusion.scribble).reduce((a, b) => a + b, 0);
const rejected = confusion.scribble.none / scrTot;
if (rejected < 0.85) pass = false;
console.log(`\nScribble rejection: ${(rejected * 100).toFixed(1)}% (need >= 85%) ${rejected >= 0.85 ? 'OK' : 'FAIL'}`);

let worstStarter = 0;
for (const r of STARTERS) {
  const row = confusion[r];
  const tot = Object.values(row).reduce((a, b) => a + b, 0);
  let wrongHidden = 0;
  for (const n of RUNE_IDS) if (!STARTERS.has(n)) wrongHidden += row[n];
  worstStarter = Math.max(worstStarter, wrongHidden / tot);
}
if (worstStarter > 0.03) pass = false;
console.log(`Starter -> hidden-spell false accepts (worst starter): ${(worstStarter * 100).toFixed(2)}% (need <= 3%) ${worstStarter <= 0.03 ? 'OK' : 'FAIL'}`);
let starterCross = 0, starterN = 0;
for (const r of STARTERS) for (const n of STARTERS) if (n !== r) { starterCross += confusion[r][n]; } 
for (const r of STARTERS) starterN += Object.values(confusion[r]).reduce((a, b) => a + b, 0);
console.log(`Starter <-> starter confusions: ${(starterCross / starterN * 100).toFixed(2)}%`);
// hidden-spell false accepts by scribbles
console.log(`Scribble false accepts: ${scrTot - confusion.scribble.none} of ${scrTot}: ` + names.filter((n) => n !== 'none' && confusion.scribble[n]).map((n) => `${n}=${confusion.scribble[n]}`).join(' '));

const avgBatch = elapsed / samples.length;
console.log(`\nTiming: recognize() avg ${avgMs.toFixed(3)} ms/call (${samples.length} samples batch avg ${avgBatch.toFixed(3)} ms) ${avgMs < 2 ? 'OK' : 'FAIL'}  [${sinks > 0 ? 'ran' : 'ran'}]`);
if (avgMs >= 2) pass = false;
console.log(`Degenerate-input checks: ${degenerate === 0 ? 'OK' : 'FAIL'}`);

if (VERBOSE) {
  for (const r of Object.keys(failures)) {
    console.log(`\nFailures for ${r} (${failures[r].length}):`);
    for (const f of failures[r].slice(0, 12)) console.log('  ', JSON.stringify(f));
  }
}
if (VERBOSE) {
  const q = (a, p) => { const s = a.slice().sort((x, y) => x - y); return (s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0).toFixed(2); };
  console.log('\nScore percentiles (own rune top-1 for correct-rune samples, p5/p10/p50) and scribble best (p90/p95/p99):');
  for (const r of RUNE_IDS) console.log('  ' + r.padEnd(10), q(scoreOwn[r], 0.05), q(scoreOwn[r], 0.1), q(scoreOwn[r], 0.5));
  for (const k of Object.keys(scoreScr)) console.log('  scr:' + k.padEnd(14), q(scoreScr[k], 0.9), q(scoreScr[k], 0.95), q(scoreScr[k], 0.99));
}
if (args.includes('--features')) {
  const q = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2) : '-'; };
  const collect = (filter, keyOf) => {
    const feats = {};
    for (const s of samples) {
      if (!filter(s)) continue;
      const f = rec.features(s.strokes); if (!f) continue;
      const o = feats[keyOf(s)] = feats[keyOf(s)] || { strokes: [], corners: [], turns: [], gap: [], straight: [], abs: [], curl: [] };
      for (const k in o) if (Number.isFinite(f[k])) o[k].push(f[k]);
    }
    return feats;
  };
  const feats = collect((s) => s.truth !== 'scribble', (s) => s.truth);
  console.log('\nFeature ranges per rune (p1 / p50 / p99):');
  for (const r of RUNE_IDS) console.log('  ' + r.padEnd(10) + Object.keys(feats[r]).map((k) => `${k}:${q(feats[r][k], 0.01)}/${q(feats[r][k], 0.5)}/${q(feats[r][k], 0.99)}`).join('  '));
  const sf = collect((s) => s.truth === 'scribble', (s) => s.kind);
  console.log('Scribbles (p10 / p50 / p90):');
  for (const k of Object.keys(sf)) console.log('  ' + k.padEnd(14) + Object.keys(sf[k]).map((m) => `${m}:${q(sf[k][m], 0.1)}/${q(sf[k][m], 0.5)}/${q(sf[k][m], 0.9)}`).join('  '));
}
console.log(pass ? '\nPASS' : '\nFAIL');
process.exit(pass ? 0 : 1);
