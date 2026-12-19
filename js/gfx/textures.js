// Canvas-generated texture set. Everything is generated once and cached on the returned object.
// All masks are white-on-alpha and stored linear (NoColorSpace) so HDR tinting in materials stays predictable.
import * as THREE from 'three';
import { makeRng } from '../../shared/math.js';

const SQRT3 = Math.sqrt(3);

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function finish(canvas, { repeat = false, mips = true, aniso = 1 } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.NoColorSpace;
  t.generateMipmaps = mips;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = aniso;
  if (repeat) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
  else { t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping; }
  t.needsUpdate = true;
  return t;
}

const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Per-pixel generator writing white with the returned alpha.
function alphaTexture(w, h, fn, opts) {
  const canvas = makeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = fn((x + 0.5) / w, (y + 0.5) / h, x, y);
      const i = (y * w + x) * 4;
      d[i] = 255; d[i + 1] = 255; d[i + 2] = 255;
      d[i + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
    }
  }
  ctx.putImageData(img, 0, 0);
  return finish(canvas, opts);
}

function makeValueNoise(seed, size) {
  const rng = makeRng(seed);
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();
  const at = (x, y) => grid[((y % size + size) % size) * size + ((x % size + size) % size)];
  // Tileable value noise with period `size` lattice cells.
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

function genSoft() {
  return alphaTexture(128, 128, (u, v) => {
    const r = Math.hypot(u - 0.5, v - 0.5) * 2;
    const t = 1 - sstep(0, 1, r);
    return t * t * (0.35 + 0.65 * t);
  });
}

function genSpark() {
  return alphaTexture(128, 128, (u, v) => {
    const x = (u - 0.5) * 2, y = (v - 0.5) * 2;
    const ax = Math.abs(x), ay = Math.abs(y);
    const r2 = x * x + y * y;
    const core = Math.exp(-r2 * 26);
    const halo = Math.exp(-r2 * 5) * 0.28;
    const rayV = Math.exp(-ax * 38) * Math.exp(-ay * 2.4);
    const rayH = Math.exp(-ay * 38) * Math.exp(-ax * 2.4);
    const dx = (x + y) * 0.7071, dy = (x - y) * 0.7071;
    const diag = (Math.exp(-Math.abs(dx) * 46) * Math.exp(-Math.abs(dy) * 5) + Math.exp(-Math.abs(dy) * 46) * Math.exp(-Math.abs(dx) * 5)) * 0.35;
    return (core + halo + rayV + rayH + diag) * (1 - sstep(0.85, 1, Math.sqrt(r2)));
  });
}

function genSmoke() {
  const n = makeValueNoise(777, 8);
  return alphaTexture(128, 128, (u, v) => {
    const x = (u - 0.5) * 2, y = (v - 0.5) * 2;
    const r = Math.hypot(x, y);
    let f = 0, amp = 0.5, fr = 2.5;
    for (let o = 0; o < 4; o++) { f += n(u * fr + 3.1 * o, v * fr + 1.7 * o) * amp; amp *= 0.5; fr *= 2; }
    const falloff = 1 - sstep(0.25, 0.98, r);
    return sstep(0.28, 0.85, f * 1.25) * falloff * 0.9;
  });
}

function genRing() {
  return alphaTexture(256, 256, (u, v) => {
    const r = Math.hypot(u - 0.5, v - 0.5) * 2;
    const core = Math.exp(-Math.pow((r - 0.82) / 0.045, 2));
    const glow = Math.exp(-Math.pow((r - 0.82) / 0.16, 2)) * 0.35;
    return (core + glow) * (1 - sstep(0.94, 1.0, r));
  });
}

// Seamless hex-grid tile (two hex columns wide); .userData.aspect = height/width for uniform hexes.
function genHex() {
  const W = 256, H = 222;
  const rng = makeRng(4242);
  const cellTint = new Float32Array(4);
  for (let i = 0; i < 4; i++) cellTint[i] = rng();
  const sx = (2 * SQRT3) / W, sy = 3 / H;
  const tex = alphaTexture(W, H, (u, v, px, py) => {
    const x = (px + 0.5) * sx, y = (py + 0.5) * sy;
    const j0 = Math.floor(y / 1.5), i0 = Math.floor(x / SQRT3);
    let d1 = 1e9, d2 = 1e9, bi = 0, bj = 0;
    for (let j = j0 - 1; j <= j0 + 2; j++) {
      const off = (j & 1) ? SQRT3 * 0.5 : 0;
      for (let i = i0 - 2; i <= i0 + 2; i++) {
        const cx = i * SQRT3 + off, cy = j * 1.5;
        const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
        if (d < d1) { d2 = d1; d1 = d; bi = i; bj = j; } else if (d < d2) d2 = d;
      }
    }
    const edge = (d2 - d1) / (2 * SQRT3);
    const line = sstep(0.085, 0.03, edge);
    const glow = sstep(0.22, 0.0, edge) * 0.22;
    const id = (((bi % 2) + 2) % 2) * 2 + (((bj % 2) + 2) % 2);
    const fill = 0.05 + cellTint[id] * 0.17;
    return Math.min(1, line + glow + fill);
  }, { repeat: true, aniso: 4 });
  tex.userData.aspect = H / W;
  return tex;
}

function genNoise() {
  const S = 256, cells = 8;
  const n = makeValueNoise(31337, cells);
  const n2 = makeValueNoise(1717, cells * 2);
  return alphaTexture(S, S, (u, v) => {
    const a = n(u * cells, v * cells) * 0.65 + n2(u * cells * 2, v * cells * 2) * 0.35;
    return a;
  }, { repeat: true });
}

// 8x2 atlas of 16 procedurally drawn rune glyphs (Elder-futhark-like strokes).
function genRuneAtlas() {
  const COLS = 8, ROWS = 2, CELL = 64;
  const canvas = makeCanvas(COLS * CELL, ROWS * CELL);
  const ctx = canvas.getContext('2d');
  const rng = makeRng(90210);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const grid = (c, ix, iy) => [c.x + CELL * (0.28 + 0.44 * ix), c.y + CELL * (0.16 + 0.68 * iy)];
  for (let g = 0; g < COLS * ROWS; g++) {
    const c = { x: (g % COLS) * CELL, y: Math.floor(g / COLS) * CELL };
    const strokes = [];
    strokes.push([[0.5, 0], [0.5, 1]]);                       // stem
    const branches = 2 + Math.floor(rng() * 3);
    for (let b = 0; b < branches; b++) {
      const side = rng() < 0.5 ? 0 : 1;
      const y0 = Math.floor(rng() * 3) / 2;
      const y1 = Math.min(1, y0 + (rng() < 0.5 ? 0.5 : 1));
      const kind = rng();
      if (kind < 0.55) strokes.push([[0.5, y0], [side, y1]]);
      else if (kind < 0.8) strokes.push([[0.5, y0], [side, y0 === 0 ? 0.35 : y0 - 0.25]]);
      else strokes.push([[side, y0], [side, y1]]);
    }
    if (rng() < 0.4) strokes.push([[0, 0.5], [1, 0.5]]);
    const draw = (width, alpha, blur) => {
      ctx.save();
      ctx.shadowColor = `rgba(255,255,255,${alpha})`; ctx.shadowBlur = blur;
      ctx.strokeStyle = `rgba(255,255,255,${alpha})`; ctx.lineWidth = width;
      for (const s of strokes) {
        ctx.beginPath();
        const a = grid(c, s[0][0], s[0][1]), b = grid(c, s[1][0], s[1][1]);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }
      ctx.restore();
    };
    draw(6.5, 0.55, 7);
    draw(3.0, 1.0, 0);
    if (rng() < 0.5) {
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(c.x + CELL * (0.18 + rng() * 0.64), c.y + CELL * 0.1, 2.4, 0, Math.PI * 2); ctx.fill();
    }
  }
  const tex = finish(canvas, { aniso: 4 });
  tex.userData.cols = COLS; tex.userData.rows = ROWS;
  return tex;
}

export function createTextures() {
  const textures = {
    soft: genSoft(),
    spark: genSpark(),
    smoke: genSmoke(),
    ring: genRing(),
    hex: genHex(),
    rune: genRuneAtlas(),
    noise: genNoise(),
    dispose() {
      for (const k of ['soft', 'spark', 'smoke', 'ring', 'hex', 'rune', 'noise']) textures[k].dispose();
    },
  };
  return textures;
}
