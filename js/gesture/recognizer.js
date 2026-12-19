// $P point-cloud recognizer (stroke order / direction invariant, multistroke) with aspect-preserving normalisation.
// Pipeline: resample to 64 points → coarse shortlist over all template variants → greedy cloud match of the best
// variants at 32 points, refined by a constrained rotation/aspect alignment (so sloppy tilt and squash don't cost
// accuracy) → soft geometric constraints (corners, turning, closure, stroke count) that separate confusable pairs
// and reject scribbles. Pure module: works in Node and the browser; no allocation besides the result object.
import { DRAW } from '../../shared/constants.js';
import { RUNE_TEMPLATES, RUNE_IDS } from './templates.js';

const N = DRAW.RESAMPLE;          // resampled cloud size (64)
const NM = N >> 1;                // matching resolution (every second resampled point)
const NC = 10;                    // coarse shortlist resolution
const coarseIdx = (k) => Math.min(N - 1, Math.round((k + 0.5) * N / NC - 0.5));
// score(D) = exp(-(D / scale)^2): scale is the distance where the score falls to 1/e. The starter runes get more tolerance.
const SCORE_SCALE = 0.22;
const RUNE_SCALE = { circle: 0.25, plus: 0.245, line: 0.245 };
const PRUNE_PEN = 0.3;            // runes whose structural penalty exceeds this are skipped (cannot reach the threshold)
const STAGE2_RUNES = 5;           // runes (by coarse rank) refined
const STAGE2_PER_RUNE = 4;        // best coarse variants per rune refined

// Alignment freedom after greedy matching: max rotation (rad), cost per rad, cost per ln(aspect), max aspect ratio.
const ALIGN_DEFAULT = { rot: 0.4, kRot: 0.09, kAsp: 0.03, maxAsp: 1.9 };
const ALIGN = { circle: { rot: Math.PI, kRot: 0, kAsp: 0.02, maxAsp: 1.9 }, spiral: { rot: Math.PI, kRot: 0, kAsp: 0.02, maxAsp: 1.9 } };

// Soft constraints: feature → [lo, hi, weight]; penalty added to the cloud distance = weight * distance outside [lo, hi].
// Features: corners (sharp turns), turns (|total turning| / 2π, single stroke), gap (start–end distance, single stroke),
// straight (chord / path length, single stroke), abs (total absolute turning / 2π).
const CONSTRAINTS = {
  circle: { corners: [0, 1, 0.04], turns: [0.68, 1.3, 0.15], abs: [0.6, 1.6, 0.15] },
  plus: { abs: [0, 2.4, 0.15] },
  line: { corners: [0, 2, 0.04], abs: [0, 1.3, 0.06], straight: [0.6, 1, 0.15], curl: [0, 0.47, 0.25] },
  zigzag: { corners: [3, 6, 0.06], abs: [0.8, 2.8, 0.15], curl: [0, 0.47, 0.25] },
  lightning: { corners: [1, 3, 0.04], abs: [0.5, 2.2, 0.15], curl: [0, 0.47, 0.25] },
  arrow: { corners: [1, 3.5, 0.06], abs: [0.2, 2.6, 0.1] },
  triangle: { corners: [2, 3.5, 0.04], turns: [0.55, 1.3, 0.15], abs: [0.55, 1.8, 0.15] },
  spiral: { turns: [1.3, 3.2, 0.12], abs: [1.3, 3.2, 0.12] },
  star: { corners: [3, 6, 0.04], turns: [1.3, 2.4, 0.15], abs: [1.4, 2.6, 0.15] },
  swirl: { corners: [0, 4, 0.05], abs: [0.2, 2.4, 0.15] },
  v: { corners: [1, 2, 0.04], turns: [0.1, 0.9, 0.1], abs: [0.25, 1.5, 0.15], curl: [0, 0.47, 0.25] },
};
// Only these runes are naturally drawn with several strokes; others pay a small penalty per extra stroke.
const MULTI_STROKE_OK = { plus: 1, arrow: 1 };
const EXTRA_STROKE_PENALTY = 0.025;
const MAX_STROKES = 4;

const CORNER_K = 4;                // chord half-window (points) for corner detection
const CURL_W = 16;                 // window (points) for the curl feature
const CORNER_COS = 0.5;           // cos(turn) below this (turn > 60°) is a sharp corner


export class Recognizer {
  constructor(templates = RUNE_TEMPLATES) {
    this.runes = RUNE_IDS.slice();
    this.runeIndex = new Map(this.runes.map((r, i) => [r, i]));
    this.n = templates.length;
    this.tx = new Float64Array(this.n * NM);
    this.ty = new Float64Array(this.n * NM);
    this.cx = new Float64Array(this.n * NC);
    this.cy = new Float64Array(this.n * NC);
    this.trune = new Int16Array(this.n);
    this.runeAlign = this.runes.map((r) => ALIGN[r] || ALIGN_DEFAULT);
    this.scale = this.runes.map((r) => RUNE_SCALE[r] || SCORE_SCALE);
    const sx = new Float64Array(N), sy = new Float64Array(N), sid = new Int16Array(N);
    for (let t = 0; t < this.n; t++) {
      const tpl = templates[t];
      this.trune[t] = this.runeIndex.has(tpl.rune) ? this.runeIndex.get(tpl.rune) : -1;
      this._cloud(tpl.strokes, sx, sy, sid);
      for (let k = 0; k < NM; k++) { const a = k * 2, same = sid[a] === sid[a + 1]; this.tx[t * NM + k] = same ? (sx[a] + sx[a + 1]) * 0.5 : sx[a + 1]; this.ty[t * NM + k] = same ? (sy[a] + sy[a + 1]) * 0.5 : sy[a + 1]; }
      for (let k = 0; k < NC; k++) { this.cx[t * NC + k] = sx[coarseIdx(k)]; this.cy[t * NC + k] = sy[coarseIdx(k)]; }
    }
    // scratch buffers
    this.px = new Float64Array(N); this.py = new Float64Array(N); this.pid = new Int16Array(N);
    this.mx = new Float64Array(NM); this.my = new Float64Array(NM);       // input at matching resolution
    this.qx = new Float64Array(NC); this.qy = new Float64Array(NC);       // input at coarse resolution
    this.bx = new Float64Array(NM); this.by = new Float64Array(NM);       // aligned template
    this.matched = new Uint8Array(NM);
    this.asg = new Int16Array(NM); this.asgTmp = new Int16Array(NM);
    this.coarseD = new Float64Array(this.n);
    this.runeBest = new Float64Array(this.runes.length);
    this.runeCoarse = new Float64Array(this.runes.length);
    this.pens = new Float64Array(this.runes.length);
    this.rank = new Int16Array(this.runes.length);
    this.feat = { strokes: 0, corners: 0, turns: NaN, gap: NaN, straight: NaN, abs: 0, curl: 0 };
    this.sx = new Float64Array(N); this.sy = new Float64Array(N); this.cornerCos = new Float64Array(N);
    this.heading = new Float64Array(N);
    this.align = { theta: 0, ratio: 1 };
    this.cham = new Float64Array(NM);
    this.sel = new Int32Array(16);
    this.cost = new Float64Array(NM * NM);
    this.hu = new Float64Array(NM + 1); this.hv = new Float64Array(NM + 1); this.hp = new Int32Array(NM + 1);
    this.hway = new Int32Array(NM + 1); this.hminv = new Float64Array(NM + 1); this.hused = new Uint8Array(NM + 1);
  }

  // Resample all strokes together to N equidistant points (no jumps between strokes counted), then
  // scale uniformly so the longer bbox side is 1 (keeps aspect) and move the centroid to the origin.
  _cloud(strokes, ox, oy, oid) {
    let L = 0, first = null, count = 0;
    for (let s = 0; s < strokes.length; s++) {
      const st = strokes[s];
      for (let i = 0; i < st.length; i++) {
        if (!first) first = st[i];
        count++;
        if (i > 0) L += Math.hypot(st[i].x - st[i - 1].x, st[i].y - st[i - 1].y);
      }
    }
    if (!first) { ox.fill(0); oy.fill(0); oid.fill(0); return 0; }
    if (L < 1e-9) { ox.fill(0); oy.fill(0); oid.fill(0); return 0; }
    const step = L / (N - 1);
    let m = 0, D = 0;
    ox[m] = first.x; oy[m] = first.y; oid[m] = 0; m++;
    for (let s = 0; s < strokes.length && m < N; s++) {
      const st = strokes[s];
      let ax = st.length ? st[0].x : 0, ay = st.length ? st[0].y : 0;
      for (let i = 1; i < st.length && m < N; i++) {
        let bx = st[i].x, by = st[i].y;
        let d = Math.hypot(bx - ax, by - ay);
        while (d > 1e-12 && D + d >= step && m < N) {
          const t = (step - D) / d;
          const qx = ax + (bx - ax) * t, qy = ay + (by - ay) * t;
          ox[m] = qx; oy[m] = qy; oid[m] = s; m++;
          ax = qx; ay = qy;
          d = Math.hypot(bx - ax, by - ay);
          D = 0;
        }
        D += d;
        ax = bx; ay = by;
      }
    }
    const lastStroke = strokes.length - 1;
    const lst = strokes[lastStroke];
    const lp = lst.length ? lst[lst.length - 1] : first;
    while (m < N) { ox[m] = lp.x; oy[m] = lp.y; oid[m] = lastStroke; m++; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, cxs = 0, cys = 0;
    for (let i = 0; i < N; i++) {
      if (ox[i] < x0) x0 = ox[i]; if (ox[i] > x1) x1 = ox[i];
      if (oy[i] < y0) y0 = oy[i]; if (oy[i] > y1) y1 = oy[i];
    }
    const scale = Math.max(x1 - x0, y1 - y0) || 1;
    for (let i = 0; i < N; i++) { ox[i] = (ox[i] - x0) / scale; oy[i] = (oy[i] - y0) / scale; cxs += ox[i]; cys += oy[i]; }
    cxs /= N; cys /= N;
    for (let i = 0; i < N; i++) { ox[i] -= cxs; oy[i] -= cys; }
    return count;
  }


  // Greedy cloud match a→b (both NM points); starts at 2 offsets; records the best assignment when `rec` is set.
  // Returns the mean point distance, or a value ≥ limit when abandoned early.
  _greedy(ax, ay, aoff, bx, by, boff, limit, rec) {
    const matched = this.matched, tmp = this.asgTmp, n = NM;
    let best = limit * n, found = false;
    for (let start = 0; start < n; start += n >> 1) {
      matched.fill(0);
      let sum = 0, i = start, c = 0;
      for (; c < n; c++) {
        const px = ax[aoff + i], py = ay[aoff + i];
        let min = 1e9, idx = 0;
        for (let j = 0; j < n; j++) {
          if (matched[j] === 1) continue;
          const dx = px - bx[boff + j], dy = py - by[boff + j];
          const d = dx * dx + dy * dy;
          if (d < min) { min = d; idx = j; }
        }
        matched[idx] = 1;
        tmp[i] = idx;
        sum += Math.sqrt(min);
        if (sum >= best) break;
        if (++i === n) i = 0;
      }
      if (c === n && sum < best) {
        best = sum; found = true;
        if (rec) this.asg.set(tmp);
      }
    }
    return found ? best / n : limit;
  }

  // Constrained least-squares map from the matched template points onto the input: rotation (clamped) and
  // anisotropic scale (clamped), built from the polar decomposition of the ridge-regularised linear fit.
  // Fills (bx, by) with the aligned template; returns the alignment penalty.
  _alignTemplate(t, al) {
    const { mx, my, asg, tx, ty, bx, by } = this;
    const off = t * NM, n = NM, lam = 0.02 * n;
    let p11 = lam, p12 = 0, p21 = 0, p22 = lam, q11 = lam, q12 = 0, q22 = lam;
    for (let i = 0; i < n; i++) {
      const j = off + asg[i];
      const u = tx[j], v = ty[j];
      p11 += mx[i] * u; p12 += mx[i] * v; p21 += my[i] * u; p22 += my[i] * v;
    }
    for (let j = 0; j < n; j++) { const u = tx[off + j], v = ty[off + j]; q11 += u * u; q12 += u * v; q22 += v * v; }
    const det = q11 * q22 - q12 * q12;
    const i11 = q22 / det, i12 = -q12 / det, i22 = q11 / det;
    const m11 = p11 * i11 + p12 * i12, m12 = p11 * i12 + p12 * i22;
    const m21 = p21 * i11 + p22 * i12, m22 = p21 * i12 + p22 * i22;
    let theta = Math.atan2(m21 - m12, m11 + m22);
    theta = Math.max(-al.rot, Math.min(al.rot, theta));
    const c = Math.cos(theta), s = Math.sin(theta);
    // symmetric stretch S = R^-T-free part: S = R(-θ) M
    const s11 = c * m11 + s * m21, s12 = 0.5 * ((c * m12 + s * m22) + (-s * m11 + c * m21)), s22 = -s * m12 + c * m22;
    const mid = (s11 + s22) * 0.5, dif = Math.sqrt(((s11 - s22) * 0.5) ** 2 + s12 * s12);
    let l1 = mid + dif, l2 = mid - dif;
    const phi = 0.5 * Math.atan2(2 * s12, s11 - s22);
    l1 = Math.max(0.6, Math.min(1.6, l1)); l2 = Math.max(0.6, Math.min(1.6, l2));
    if (l1 > l2 * al.maxAsp) l1 = l2 * al.maxAsp; else if (l2 > l1 * al.maxAsp) l2 = l1 * al.maxAsp;
    const cp = Math.cos(phi), sp = Math.sin(phi), d = l1 - l2;
    const a11 = l2 + d * cp * cp, a12 = d * cp * sp, a22 = l2 + d * sp * sp;
    const r11 = c * a11 - s * a12, r12 = c * a12 - s * a22, r21 = s * a11 + c * a12, r22 = s * a12 + c * a22;
    for (let j = 0; j < n; j++) {
      const u = tx[off + j], v = ty[off + j];
      bx[j] = r11 * u + r12 * v; by[j] = r21 * u + r22 * v;
    }
    return al.kRot * Math.abs(theta) + al.kAsp * Math.abs(Math.log(l1 / l2)) + 0.02 * Math.abs(Math.log(l1 * l2));
  }

  // Optimal assignment cost (mean point distance) between the input and the aligned template (bx, by).
  _assign() {
    const n = NM, { mx, my, bx, by, cost, hu, hv, hp, hway, hminv, hused } = this;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const dx = mx[i] - bx[j], dy = my[i] - by[j]; cost[i * n + j] = Math.sqrt(dx * dx + dy * dy); }
    hu.fill(0); hv.fill(0); hp.fill(0);
    for (let i = 1; i <= n; i++) {
      hp[0] = i;
      let j0 = 0;
      hminv.fill(1e18); hused.fill(0);
      do {
        hused[j0] = 1;
        const i0 = hp[j0];
        let delta = 1e18, j1 = 0;
        const row = (i0 - 1) * n - 1;
        for (let j = 1; j <= n; j++) {
          if (hused[j] === 1) continue;
          const cur = cost[row + j] - hu[i0] - hv[j];
          if (cur < hminv[j]) { hminv[j] = cur; hway[j] = j0; }
          if (hminv[j] < delta) { delta = hminv[j]; j1 = j; }
        }
        for (let j = 0; j <= n; j++) {
          if (hused[j] === 1) { hu[hp[j]] += delta; hv[j] -= delta; } else hminv[j] -= delta;
        }
        j0 = j1;
      } while (hp[j0] !== 0);
      do { const j1 = hway[j0]; hp[j0] = hp[j1]; j0 = j1; } while (j0 !== 0);
    }
    let sum = 0;
    for (let j = 1; j <= n; j++) sum += cost[(hp[j] - 1) * n + (j - 1)];
    return sum / n;
  }

  // Cheap distance estimate input ↔ template t (greedy match → alignment → greedy on the aligned template).
  // Returns Infinity when the first greedy pass is hopeless (> limit * 1.7).
  _approx(t, al, limit) {
    const { mx, my, tx, ty, bx, by } = this;
    const lim0 = limit * 1.7;
    const d0 = this._greedy(mx, my, 0, tx, ty, t * NM, lim0, true);
    if (d0 >= lim0) return Infinity;
    const pen = this._alignTemplate(t, al);
    const d1 = this._greedy(mx, my, 0, bx, by, 0, Math.min(d0, lim0), false);
    return (d1 < d0 ? d1 : d0) + pen;
  }

  // Exact distance (optimal assignment on the aligned template) for the variant chosen by _approx.
  _exact(t, al) {
    const { mx, my, tx, ty, bx, by } = this;
    this._greedy(mx, my, 0, tx, ty, t * NM, 1e9, true);
    this._alignTemplate(t, al);
    this._greedy(mx, my, 0, bx, by, 0, 1e9, true);   // better correspondences from the aligned template
    const pen = this._alignTemplate(t, al);
    return this._assign() + pen;
  }


  _chamfer(ax, ay, bx, by) {
    const n = NM;
    let s1 = 0, s2 = 0;
    const m2 = this.cham;
    m2.fill(1e9);
    for (let i = 0; i < n; i++) {
      let min = 1e9;
      for (let j = 0; j < n; j++) {
        const dx = ax[i] - bx[j], dy = ay[i] - by[j];
        const d = dx * dx + dy * dy;
        if (d < min) min = d;
        if (d < m2[j]) m2[j] = d;
      }
      s1 += Math.sqrt(min);
    }
    for (let j = 0; j < n; j++) s2 += Math.sqrt(m2[j]);
    return (s1 + s2) / (2 * n);
  }

  _coarse(t) {
    const { qx, qy, cx, cy } = this;
    const n = NC, off = t * NC, matched = this.matched;
    matched.fill(0, 0, n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      let min = 1e9, idx = 0;
      for (let j = 0; j < n; j++) {
        if (matched[j] === 1) continue;
        const dx = qx[i] - cx[off + j], dy = qy[i] - cy[off + j];
        const d = dx * dx + dy * dy;
        if (d < min) { min = d; idx = j; }
      }
      matched[idx] = 1;
      sum += Math.sqrt(min);
    }
    return sum / n;
  }

  // Geometry features of the normalised cloud (px,py,pid): sharp corners, total turning, closure gap, straightness.
  _features(strokesCount) {
    const px = this.px, py = this.py, pid = this.pid, f = this.feat, sx = this.sx, sy = this.sy;
    f.strokes = strokesCount;
    // 5-tap smoothing inside each stroke (kills pointer jitter without flattening real corners)
    for (let i = 0; i < N; i++) {
      let a = 0, b = 0, w = 0;
      for (let j = i - 2; j <= i + 2; j++) {
        if (j < 0 || j >= N || pid[j] !== pid[i]) continue;
        const k = 3 - Math.abs(j - i);
        a += px[j] * k; b += py[j] * k; w += k;
      }
      sx[i] = a / w; sy[i] = b / w;
    }
    const K = CORNER_K;
    const cs = this.cornerCos;
    for (let i = 0; i < N; i++) {
      cs[i] = 1;
      if (i < K || i >= N - K || pid[i - K] !== pid[i + K]) continue;
      const ax = sx[i] - sx[i - K], ay = sy[i] - sy[i - K], bx = sx[i + K] - sx[i], by = sy[i + K] - sy[i];
      const m = Math.hypot(ax, ay) * Math.hypot(bx, by);
      if (m > 1e-9) cs[i] = (ax * bx + ay * by) / m;
    }
    let corners = 0, last = -99, turn = 0, plen = 0, prev = 0, have = false;
    for (let i = 0; i < N; i++) {
      if (cs[i] < CORNER_COS) {
        let isMin = true;
        for (let j = i - K; j <= i + K; j++) if (j >= 0 && j < N && j !== i && cs[j] < cs[i]) { isMin = false; break; }
        if (isMin && i - last > K) { corners++; last = i; }
      }
      if (i > 0 && pid[i - 1] === pid[i]) {
        const dx = sx[i] - sx[i - 1], dy = sy[i] - sy[i - 1];
        plen += Math.hypot(dx, dy);
        const ang = Math.atan2(dy, dx);
        if (have) {
          let d = ang - prev;
          if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
          turn += d;
        }
        prev = ang; have = true;
      }
    }
    // total absolute turning from 2-step chords (halved: every corner is seen by two overlapping chord pairs)
    let abs2 = 0;
    for (let i = 2; i < N - 2; i++) {
      if (pid[i - 2] !== pid[i + 2]) continue;
      const a1 = Math.atan2(sy[i] - sy[i - 2], sx[i] - sx[i - 2]), a2 = Math.atan2(sy[i + 2] - sy[i], sx[i + 2] - sx[i]);
      let d = a2 - a1;
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      abs2 += Math.abs(d);
    }
    f.corners = corners; f.abs = abs2 / 2 / (2 * Math.PI);
    // largest net (unwrapped) heading change over a CURL_W-point window: a curl / loop gives > 0.5 turn, wiggles cancel out
    const hd = this.heading;
    let prevH = 0, haveH = false, prevId = -1;
    for (let i = 0; i < N; i++) {
      if (i < 2 || i >= N - 2 || pid[i - 2] !== pid[i + 2]) { hd[i] = NaN; haveH = false; continue; }
      let h = Math.atan2(sy[i + 2] - sy[i - 2], sx[i + 2] - sx[i - 2]);
      if (haveH && pid[i] === prevId) {
        while (h - prevH > Math.PI) h -= 2 * Math.PI;
        while (h - prevH < -Math.PI) h += 2 * Math.PI;
      }
      hd[i] = h; prevH = h; haveH = true; prevId = pid[i];
    }
    let curl = 0;
    for (let i = 2; i + CURL_W < N - 2; i++) {
      const a = hd[i], b = hd[i + CURL_W];
      if (a === a && b === b && pid[i] === pid[i + CURL_W]) { const d = Math.abs(b - a); if (d > curl) curl = d; }
    }
    f.curl = curl / (2 * Math.PI);
    if (strokesCount === 1) {
      f.turns = Math.abs(turn) / (2 * Math.PI);
      f.gap = Math.hypot(sx[0] - sx[N - 1], sy[0] - sy[N - 1]);
      f.straight = plen > 1e-9 ? f.gap / plen : 1;
    } else { f.turns = NaN; f.gap = NaN; f.straight = NaN; }
    return f;
  }
  _penalty(runeId, f) {
    let p = 0;
    if (f.strokes > 1 && !MULTI_STROKE_OK[runeId]) p += (f.strokes - 1) * EXTRA_STROKE_PENALTY;
    if (f.strokes > MAX_STROKES) p += (f.strokes - MAX_STROKES) * 0.1;
    const c = CONSTRAINTS[runeId];
    if (!c) return p;
    for (const key in c) {
      const v = f[key];
      if (v !== v) continue;
      const [lo, hi, w] = c[key];
      if (v < lo) p += (lo - v) * w; else if (v > hi) p += (v - hi) * w;
    }
    return p;
  }


  // Features of a drawing (for tuning / debugging).
  features(strokes) {
    const cnt = this._cloud(strokes, this.px, this.py, this.pid);
    if (!cnt) return null;
    const f = this._features(strokes.filter((s) => s.length).length);
    return { strokes: f.strokes, corners: f.corners, turns: f.turns, gap: f.gap, straight: f.straight, abs: f.abs, curl: f.curl };
  }

  recognize(strokes) {
    let length = 0, pts = 0, nz = 0;
    if (strokes && strokes.length) {
      for (let s = 0; s < strokes.length; s++) {
        const st = strokes[s];
        if (!st || !st.length) continue;
        nz++;
        pts += st.length;
        for (let i = 1; i < st.length; i++) length += Math.hypot(st[i].x - st[i - 1].x, st[i].y - st[i - 1].y);
      }
    }
    const tooShort = !(length >= DRAW.MIN_STROKE_PX);
    const zero = () => ({ rune: null, score: 0, top: this.runes.slice(0, 3).map((r) => ({ rune: r, score: 0 })), length: length === length && length < 1e12 ? length : 0, tooShort: true });
    if (!pts || tooShort) return zero();
    const use = nz === strokes.length ? strokes : strokes.filter((s) => s && s.length);
    for (let s = 0; s < use.length; s++) for (let i = 0; i < use[s].length; i++) { const p = use[s][i]; if (!(p.x === p.x && p.y === p.y)) return zero(); }
    this._cloud(use, this.px, this.py, this.pid);
    const f = this._features(use.length);
    const { qx, qy, mx, my, runeCoarse, coarseD, trune, pens, rank, runeBest } = this;
    for (let k = 0; k < NM; k++) { const a = k * 2, same = this.pid[a] === this.pid[a + 1]; mx[k] = same ? (this.px[a] + this.px[a + 1]) * 0.5 : this.px[a + 1]; my[k] = same ? (this.py[a] + this.py[a + 1]) * 0.5 : this.py[a + 1]; }
    for (let k = 0; k < NC; k++) { qx[k] = this.px[coarseIdx(k)]; qy[k] = this.py[coarseIdx(k)]; }

    // stage 1: coarse distance to every template variant, then rank runes by best variant + structural penalty
    const R = this.runes.length;
    runeCoarse.fill(1e9);
    for (let r = 0; r < R; r++) { pens[r] = this._penalty(this.runes[r], f); rank[r] = r; }
    for (let t = 0; t < this.n; t++) {
      const r = trune[t];
      if (r < 0 || pens[r] > PRUNE_PEN) { coarseD[t] = 1e9; continue; }
      const d = this._coarse(t);
      coarseD[t] = d;
      if (d < runeCoarse[r]) runeCoarse[r] = d;
    }
    rank.sort((a, b) => (runeCoarse[a] + pens[a]) - (runeCoarse[b] + pens[b]));

    // stage 2: aligned greedy match of the best variants of the best runes
    runeBest.fill(Infinity);
    let limit = 1e9;
    const nRunes = Math.min(STAGE2_RUNES, R);
    for (let k = 0; k < nRunes; k++) {
      const r = rank[k];
      const sel = this.sel, K = STAGE2_PER_RUNE;
      let ns = 0;
      for (let t = 0; t < this.n; t++) {
        if (trune[t] !== r) continue;
        const d = coarseD[t];
        if (ns < K) ns++; else if (d >= coarseD[sel[K - 1]]) continue;
        let q = ns - 1;
        while (q > 0 && coarseD[sel[q - 1]] > d) { sel[q] = sel[q - 1]; q--; }
        sel[q] = t;
      }
      const al = this.runeAlign[r];
      let best = 1e9, bestT = -1;
      for (let v = 0; v < ns; v++) {
        const t = sel[v];
        const d = this._approx(t, al, Math.min(best, Math.max(limit - pens[r], 0.02)));
        if (d < best) { best = d; bestT = t; }
      }
      runeBest[r] = bestT < 0 ? Infinity : this._exact(bestT, al) + pens[r];
      if (k >= 2) {
        let a = Infinity, b = Infinity, c = Infinity;
        for (let q = 0; q <= k; q++) {
          const v = runeBest[rank[q]];
          if (v < a) { c = b; b = a; a = v; } else if (v < b) { c = b; b = v; } else if (v < c) c = v;
        }
        limit = Math.min(1e9, c);
      }
    }
    const order = [];
    for (let k = 0; k < nRunes; k++) if (runeBest[rank[k]] < Infinity) order.push(rank[k]);
    order.sort((a, b) => runeBest[a] - runeBest[b]);
    const top = [];
    for (let k = 0; k < 3 && k < order.length; k++) {
      const d = runeBest[order[k]] / this.scale[order[k]];
      top.push({ rune: this.runes[order[k]], score: Math.exp(-d * d) });
    }
    // abandoned runes still need a (low) score so the top-3 list is always full
    for (let k = 0; top.length < 3 && k < R; k++) {
      const r = rank[k];
      if (!top.some((e) => e.rune === this.runes[r])) {
        const d = (runeCoarse[r] + pens[r]) / this.scale[r];
        top.push({ rune: this.runes[r], score: Math.min(top.length ? top[top.length - 1].score : 1, Math.exp(-d * d)) });
      }
    }
    const score = top[0].score;
    return { rune: score >= DRAW.CONFIDENCE ? top[0].rune : null, score, top, length, tooShort: false };
  }
}
