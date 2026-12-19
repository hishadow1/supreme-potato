// Rune templates, canonical guide paths and the glowing rune diagram renderer.
// Pure module: safe to import in Node (the recognizer tests do). Canvas is only touched through the ctx passed in.
// Stroke point format: {x, y}, y grows downward (screen space). Template strokes are in arbitrary units; the recognizer normalises.

export const RUNE_IDS = Object.freeze([
  'circle', 'plus', 'line', 'zigzag', 'lightning', 'arrow', 'triangle', 'spiral', 'star', 'swirl', 'v',
]);

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const P = (x, y) => ({ x, y });
const poly = (...xy) => { const a = []; for (let i = 0; i < xy.length; i += 2) a.push(P(xy[i], xy[i + 1])); return a; };

function sample(n, f) {
  const a = new Array(n + 1);
  for (let i = 0; i <= n; i++) a[i] = f(i / n);
  return a;
}

// Ellipse arc; angle measured on screen, counter-clockwise when a1 < a0.
function ellipse(cx, cy, rx, ry, a0, a1, n) {
  return sample(n, (t) => { const a = a0 + (a1 - a0) * t; return P(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry); });
}

function spiralPts(turns, startAngle, inward, n) {
  return sample(n, (t) => {
    const r = inward ? 0.5 - 0.46 * t : 0.04 + 0.46 * t;
    const a = startAngle - t * turns * TAU;
    return P(0.5 + Math.cos(a) * r, 0.5 + Math.sin(a) * r);
  });
}

function starPts(rot, retraceClose) {
  const v = [];
  for (let k = 0; k < 5; k++) { const a = (-90 + k * 72) * DEG + rot; v.push(P(Math.cos(a), Math.sin(a))); }
  const order = [0, 2, 4, 1, 3, 0];
  const pts = order.map((i) => v[i]);
  if (retraceClose) pts.push(v[2]);
  return pts;
}

// Smooth wave left→right with optional curl hook at the end.
function wavePts(periods, amp, curlTurns, curlR, startUp) {
  const len = 1 - (curlTurns > 0 ? curlR * 1.2 : 0);
  const sgn = startUp ? -1 : 1;
  const pts = sample(40, (t) => P(t * len, 0.5 + sgn * amp * Math.sin(t * periods * TAU)));
  if (curlTurns > 0) {
    const last = pts[pts.length - 1];
    const ph = periods * TAU;
    const slope = sgn * amp * Math.cos(ph) * ph / len;
    const heading = Math.atan2(slope, 1);
    // curl bends toward the side the wave was heading, so it reads as a gust hook
    const dir = slope >= 0 ? 1 : -1;
    const cx = last.x + Math.cos(heading + dir * Math.PI / 2) * curlR;
    const cy = last.y + Math.sin(heading + dir * Math.PI / 2) * curlR;
    const a0 = Math.atan2(last.y - cy, last.x - cx);
    for (let i = 1; i <= 24; i++) {
      const a = a0 - dir * (i / 24) * curlTurns * TAU;
      const r = curlR * (1 - 0.35 * i / 24);
      pts.push(P(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
    }
  }
  return pts;
}

function rotateAbout(strokes, deg, cx, cy) {
  if (!deg) return strokes;
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  return strokes.map((st) => st.map((p) => P(cx + (p.x - cx) * c - (p.y - cy) * s, cy + (p.x - cx) * s + (p.y - cy) * c)));
}
function scaleAbout(strokes, sx, sy, cx, cy) {
  if (sx === 1 && sy === 1) return strokes;
  return strokes.map((st) => st.map((p) => P(cx + (p.x - cx) * sx, cy + (p.y - cy) * sy)));
}

// ---- canonical guide forms (drawing order, 0..1 box) ----
const GUIDE = {
  circle: () => [ellipse(0.5, 0.5, 0.5, 0.5, -90 * DEG, -90 * DEG - 1.04 * TAU, 72)],
  plus: () => [poly(0.5, 0, 0.5, 1), poly(0, 0.5, 1, 0.5)],
  line: () => [poly(0, 0.5, 1, 0.5)],
  zigzag: () => [poly(0, 0.2, 0.25, 0.8, 0.5, 0.2, 0.75, 0.8, 1, 0.2)],
  lightning: () => [poly(0.05, 0, 0.95, 0, 0.05, 1, 0.95, 1)],
  arrow: () => [poly(0, 0.5, 1, 0.5), poly(0.62, 0.14, 1, 0.5, 0.62, 0.86)],
  triangle: () => [poly(0.5, 0, 1, 1, 0, 1, 0.5, 0)],
  spiral: () => [spiralPts(2.1, -90 * DEG, true, 120)],
  star: () => [starPts(0, false).map((p) => P(0.5 + p.x * 0.5, 0.52 + p.y * 0.5))],
  swirl: () => [wavePts(1.25, 0.15, 0.85, 0.15, true)],
  v: () => [poly(0, 0, 0.5, 1, 1, 0)],
};

// Single-stroke versions for PC players (the pen can't lift while the cast key is held).
const GHOST = {
  plus: () => [poly(0.5, 0, 0.5, 1, 0.5, 0.5, 0, 0.5, 1, 0.5)],
  arrow: () => [poly(0, 0.5, 1, 0.5, 0.62, 0.14, 1, 0.5, 0.62, 0.86)],
};

function fit01(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const st of strokes) for (const p of st) {
    if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
  }
  const s = Math.max(x1 - x0, y1 - y0, 1e-6);
  const ox = 0.5 - (x0 + x1) / 2 / s, oy = 0.5 - (y0 + y1) / 2 / s;
  return strokes.map((st) => st.map((p) => P(p.x / s + ox, p.y / s + oy)));
}

const guideCache = Object.create(null);
const ghostCache = Object.create(null);
export function runeGuidePath(rune) {
  const f = GUIDE[rune];
  if (!f) return [];
  if (!guideCache[rune]) guideCache[rune] = Object.freeze(fit01(f()));
  return guideCache[rune].map((st) => st.map((p) => P(p.x, p.y)));
}
// Same as runeGuidePath but as a single continuous stroke when the rune is naturally drawn with several.
export function runeGhostPath(rune) {
  if (!ghostCache[rune]) {
    const g = GHOST[rune];
    ghostCache[rune] = Object.freeze(g ? fit01(g()) : fit01(GUIDE[rune] ? GUIDE[rune]() : []));
  }
  return ghostCache[rune].map((st) => st.map((p) => P(p.x, p.y)));
}

// ---- template variants ----
function build() {
  const out = [];
  const add = (rune, strokes, opt = {}) => {
    const aspects = opt.aspects || [[1, 1]];
    const rots = opt.rots || [0];
    for (const [sx, sy] of aspects) for (const r of rots) {
      out.push({ rune, strokes: scaleAbout(rotateAbout(strokes, r, 0.5, 0.5), sx, sy, 0.5, 0.5) });
    }
  };
  const ASP = [[1, 1], [1.3, 1], [1, 1.3]];

  // circle: gap/overshoot variants and start points (cloud matching ignores order, but not density or gap position)
  for (const turns of [0.8, 0.9, 1.0, 1.12, 1.25]) {
    for (const start of (turns < 1 ? [-90, -45, 0, 45, 90, 135, 180, 225] : [-90, 0, 90, 180])) {
      add('circle', [ellipse(0.5, 0.5, 0.5, 0.5, start * DEG, start * DEG - turns * TAU, 56)], { aspects: [[1, 1]] });
    }
  }
  for (const turns of [0.9, 1.0, 1.12]) {
    for (const start of [-90, 90]) {
      add('circle', [ellipse(0.5, 0.5, 0.5, 0.5, start * DEG, start * DEG - turns * TAU, 56)], { aspects: [[1.35, 1], [1, 1.35], [1.6, 1]] });
    }
  }

  // plus: two strokes, PC single-stroke retraces, L-shaped single stroke, three stroke
  const plusForms = [
    [poly(0.5, 0, 0.5, 1), poly(0, 0.5, 1, 0.5)],
    [poly(0.5, 0, 0.5, 1, 0.5, 0.5, 0, 0.5, 1, 0.5)],
    [poly(0, 0.5, 1, 0.5, 0.5, 0.5, 0.5, 0, 0.5, 1)],
    [poly(0.5, 0, 0.5, 1, 0.5, 0.5, 1, 0.5, 0, 0.5)],
    [poly(0.5, 0, 0.5, 0.5, 0, 0.5, 1, 0.5, 0.5, 0.5, 0.5, 1)],
    [poly(0.5, 1, 0.5, 0, 0.5, 0.5, 1, 0.5, 0, 0.5)],
    [poly(0.5, 0, 0.5, 1), poly(0, 0.5, 0.5, 0.5, 1, 0.5)],
    [poly(0.5, 0, 0.5, 1, 0.5, 0.35, 0.05, 0.5, 0.95, 0.5)],
  ];
  for (const f of plusForms) add('plus', f, { aspects: ASP, rots: [-10, 0, 10] });

  // line: horizontal with tilt and slight arcs, either direction doesn't matter
  const lineTilts = [-18, -9, 0, 9, 18];
  for (const t of lineTilts) add('line', [poly(0, 0.5, 1, 0.5)], { rots: [t] });
  for (const sag of [0.05, 0.1, 0.17, 0.25]) {
    for (const sgn of [-1, 1]) {
      add('line', [sample(24, (t) => P(t, 0.5 + sgn * sag * Math.sin(t * Math.PI)))], { rots: [-9, 0, 9] });
    }
  }
  add('line', [sample(24, (t) => P(t, 0.5 + 0.12 * Math.sin((t * 2 - 1) * Math.PI * 0.5 + 1.2)))], {});
  add('line', [poly(0, 0.5, 1, 0.5, 0.8, 0.5)], { rots: [0] }); // overshoot retrace

  // zigzag: 4–6 sharp segments, wide
  for (const seg of [4, 5, 6]) {
    for (const first of [0, 1]) {
      for (const h of [0.5, 0.75]) {
        const xy = [];
        for (let i = 0; i <= seg; i++) xy.push(i / seg, ((i + first) % 2 ? 1 : 0) * h);
        add('zigzag', [poly(...xy)], { rots: [-10, 0, 10], aspects: [[1, 1], [1, 1.35]] });
      }
    }
  }

  // lightning: Z and bolt forms
  const zForms = [
    poly(0.05, 0, 0.95, 0, 0.05, 1, 0.95, 1),
    poly(0, 0, 1, 0, 0.1, 0.55, 0.9, 1),
    poly(0.2, 0, 0.95, 0, 0.05, 1, 0.8, 1),
    poly(0, 0, 0.9, 0.05, 0.1, 0.95, 1, 1),
    poly(0.7, 0, 0.2, 0.55, 0.6, 0.55, 0.25, 1),
    poly(0.75, 0, 0.15, 0.5, 0.85, 0.5, 0.25, 1),
    poly(0.95, 0, 0.05, 0.5, 0.95, 0.5, 0.05, 1),
    poly(0.1, 0, 0.9, 0, 0.1, 1, 0.9, 1, 0.3, 1),
  ];
  for (const f of zForms) add('lightning', [f], { aspects: [[1, 1], [1.3, 1], [1, 1.3]], rots: [-10, 0, 10] });
  // mirrored S-like Z drawn bottom-up is covered by order independence

  // arrow: right/down/left/up, two-stroke and single-stroke forms
  const arrowForms = [];
  for (const [hx, hy] of [[0.62, 0.36], [0.72, 0.24], [0.5, 0.4]]) {
    const a = 0.5 - hy, b = 0.5 + hy;
    arrowForms.push(
      [poly(0, 0.5, 1, 0.5), poly(hx, a, 1, 0.5, hx, b)],
      [poly(0, 0.5, 1, 0.5, hx, a, 1, 0.5, hx, b)],
      [poly(hx, a, 1, 0.5, hx, b, 1, 0.5, 0, 0.5)],
      [poly(0, 0.5, 1, 0.5), poly(hx + 0.08, a + 0.06, 1, 0.5), poly(hx + 0.08, b - 0.06, 1, 0.5)],
      [poly(0, 0.5, 0.95, 0.5, hx + 0.05, a + 0.03), poly(0.95, 0.5, hx + 0.05, b - 0.03)],
    );
  }
  for (const f of arrowForms) add('arrow', f, { rots: [-10, 0, 10, 80, 90, 100, 170, 180, 190, 260, 270, 280] });
  add('arrow', arrowForms[0], { aspects: [[1.3, 1], [0.75, 1]], rots: [0, 90, 180, 270] });
  add('arrow', arrowForms[1], { aspects: [[1.3, 1], [0.75, 1]], rots: [0, 90, 180, 270] });

  // triangle: closed, apex up/down, right-angled, with start overshoot
  const tris = [
    poly(0.5, 0, 1, 1, 0, 1, 0.5, 0),
    poly(0, 1, 0.5, 0, 1, 1, 0, 1),
    poly(0, 1, 1, 1, 0.5, 0, 0, 1),
    poly(0.5, 0, 0, 1, 1, 1, 0.5, 0),
    poly(0.5, 0, 1, 1, 0, 1, 0.5, 0, 0.8, 0.45),
    poly(0, 0, 1, 0, 0.5, 1, 0, 0),
    poly(0, 0, 0, 1, 1, 1, 0, 0),
    poly(1, 0, 0, 1, 1, 1, 1, 0),
    poly(0.15, 0.1, 0.95, 0.55, 0.1, 0.95, 0.15, 0.1),
    poly(0.9, 0.1, 0.05, 0.55, 0.9, 0.95, 0.9, 0.1),
  ];
  for (const f of tris) add('triangle', [f], { aspects: [[1, 1], [1.3, 1], [1, 1.3], [0.75, 1]], rots: [-12, 0, 12] });

  // spiral: inward/outward, 1.5–3 turns, any start angle
  for (const turns of [1.6, 2.1, 2.7]) {
    for (const sa of [-90, 90]) {
      add('spiral', [spiralPts(turns, sa * DEG, true, 120)], { aspects: [[1, 1], [1.3, 1], [1, 1.3]] });
    }
  }
  add('spiral', [spiralPts(2.1, 0, false, 120)], { aspects: [[1, 1]] });
  add('spiral', [spiralPts(1.5, 180 * DEG, false, 120)], { aspects: [[1, 1]] });

  // star: pentagram, upright and inverted and in between, single-stroke
  for (const rot of [0, 18, 36, 54, -18]) {
    add('star', [starPts(rot * DEG, false)], { aspects: [[1, 1], [1.25, 1], [1, 1.25]] });
  }
  add('star', [starPts(0, true)], {});

  // swirl: gentle smooth wave (≤1.25 periods) with an optional curl; sharper waves read as zigzag
  for (const periods of [0.75, 1, 1.25]) {
    for (const up of [true, false]) {
      for (const curl of [0, 0.85]) {
        add('swirl', [wavePts(periods, 0.15, curl, 0.15, up)], { aspects: [[1, 1], [1, 1.4], [1, 0.7]] });
      }
    }
  }
  add('swirl', [wavePts(1, 0.12, 1.1, 0.2, true)], { aspects: [[1, 1], [1, 1.3]] });
  add('swirl', [wavePts(0.5, 0.25, 1.1, 0.2, false)], { aspects: [[1, 1], [1, 1.3]] });

  // v: symmetric, check-mark, narrow, wide
  const vs = [
    poly(0, 0, 0.5, 1, 1, 0),
    poly(0, 0.45, 0.3, 1, 1, 0),
    poly(0, 0.35, 0.4, 1, 1, 0),
    poly(0, 0, 0.7, 1, 1, 0.3),
    poly(0, 0, 0.5, 1, 1, 0.1),
    poly(0.1, 0, 0.5, 1, 0.9, 0),
  ];
  for (const f of vs) add('v', [f], { aspects: [[1, 1], [1.3, 1], [0.75, 1], [1.05, 0.7]], rots: [-10, 0, 10] });

  return out;
}

export const RUNE_TEMPLATES = Object.freeze(build());

// ---- diagram rendering ----
const dense = Object.create(null);
function denseGuide(rune, ghost) {
  const key = (ghost ? 'g:' : 'd:') + rune;
  if (dense[key]) return dense[key];
  const strokes = ghost ? runeGhostPath(rune) : runeGuidePath(rune);
  const out = { strokes: [], total: 0 };
  for (const st of strokes) {
    const xs = [], ys = [], cum = [];
    let len = 0;
    for (let i = 0; i < st.length; i++) {
      if (i > 0) {
        const dx = st[i].x - st[i - 1].x, dy = st[i].y - st[i - 1].y;
        const d = Math.hypot(dx, dy);
        const k = Math.max(1, Math.ceil(d / 0.02));
        for (let j = 1; j <= k; j++) {
          len += d / k;
          xs.push(st[i - 1].x + dx * j / k); ys.push(st[i - 1].y + dy * j / k); cum.push(len);
        }
      } else { xs.push(st[0].x); ys.push(st[0].y); cum.push(0); }
    }
    out.strokes.push({ xs, ys, cum, len, start: out.total });
    out.total += len;
  }
  dense[key] = out;
  return out;
}

export function guideLength(rune, ghost = false) { return denseGuide(rune, ghost).total; }

// Point on the guide at fraction t of the total length: writes into out {x,y,stroke,dx,dy}.
export function guidePointAt(rune, t, out, ghost = false) {
  const g = denseGuide(rune, ghost);
  let L = Math.max(0, Math.min(1, t)) * g.total;
  for (let s = 0; s < g.strokes.length; s++) {
    const st = g.strokes[s];
    if (L <= st.len + 1e-9 || s === g.strokes.length - 1) {
      const l = Math.min(L, st.len);
      let i = 1;
      while (i < st.cum.length - 1 && st.cum[i] < l) i++;
      const a = Math.max(0, i - 1);
      const span = st.cum[i] - st.cum[a] || 1;
      const f = Math.max(0, Math.min(1, (l - st.cum[a]) / span));
      out.x = st.xs[a] + (st.xs[i] - st.xs[a]) * f;
      out.y = st.ys[a] + (st.ys[i] - st.ys[a]) * f;
      out.dx = st.xs[i] - st.xs[a]; out.dy = st.ys[i] - st.ys[a];
      out.stroke = s;
      return out;
    }
    L -= st.len;
  }
  return out;
}

const _pt = { x: 0, y: 0, dx: 1, dy: 0, stroke: 0 };
const _back = { x: 0, y: 0, dx: 1, dy: 0, stroke: 0 };

// Draws the rune inside the square (x, y)–(x+size, y+size). progress 0..1 animates the drawing.
export function drawRuneDiagram(ctx, rune, x, y, size, { color = '#fff', lineWidth = 4, progress = 1, glow = true } = {}) {
  const g = denseGuide(rune, false);
  if (!g.strokes.length) return;
  const pad = size * 0.14, span = size - pad * 2;
  const ox = x + pad, oy = y + pad;
  const limit = Math.max(0, Math.min(1, progress)) * g.total;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const passes = glow
    ? [[lineWidth * 3.2, 0.16, color, lineWidth * 5], [lineWidth * 1.7, 0.45, color, 0], [lineWidth * 0.8, 1, '#ffffff', 0]]
    : [[lineWidth, 1, color, 0]];
  for (let p = 0; p < passes.length; p++) {
    const [w, a, c, blur] = passes[p];
    ctx.lineWidth = w; ctx.globalAlpha = a; ctx.strokeStyle = c;
    ctx.shadowColor = color; ctx.shadowBlur = blur;
    ctx.beginPath();
    for (const st of g.strokes) {
      if (st.start >= limit) break;
      ctx.moveTo(ox + st.xs[0] * span, oy + st.ys[0] * span);
      for (let i = 1; i < st.xs.length; i++) {
        if (st.start + st.cum[i] > limit) {
          const prev = st.start + st.cum[i - 1];
          const f = Math.max(0, Math.min(1, (limit - prev) / ((st.cum[i] - st.cum[i - 1]) || 1)));
          ctx.lineTo(ox + (st.xs[i - 1] + (st.xs[i] - st.xs[i - 1]) * f) * span, oy + (st.ys[i - 1] + (st.ys[i] - st.ys[i - 1]) * f) * span);
          break;
        }
        ctx.lineTo(ox + st.xs[i] * span, oy + st.ys[i] * span);
      }
    }
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
  // start dot
  const s0 = g.strokes[0];
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(ox + s0.xs[0] * span, oy + s0.ys[0] * span, lineWidth * 1.1, 0, TAU); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(ox + s0.xs[0] * span, oy + s0.ys[0] * span, lineWidth * 0.55, 0, TAU); ctx.fill();
  // direction arrowhead at the head (or end) of the path
  const tEnd = limit >= g.total - 1e-6 ? 1 : (g.total > 0 ? limit / g.total : 0);
  if (tEnd > 0.04) {
    const back = guidePointAt(rune, Math.max(0, tEnd - 0.012), _back);
    const head = guidePointAt(rune, tEnd, _pt);
    let dx = head.x - back.x, dy = head.y - back.y;
    const m = Math.hypot(dx, dy);
    if (m > 1e-6) {
      dx /= m; dy /= m;
      const hx = ox + head.x * span, hy = oy + head.y * span, al = lineWidth * 2.6;
      ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.5, lineWidth * 0.8);
      ctx.beginPath();
      ctx.moveTo(hx - dx * al + dy * al * 0.6, hy - dy * al - dx * al * 0.6);
      ctx.lineTo(hx, hy);
      ctx.lineTo(hx - dx * al - dy * al * 0.6, hy - dy * al + dx * al * 0.6);
      ctx.stroke();
    }
  }
  ctx.restore();
}
