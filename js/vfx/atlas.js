// Canvas-generated sprite atlases (own copy so VFX never depends on GFX texture availability).
import * as THREE from 'three';
import { makeRng } from '../../shared/math.js';

const CELL = 128;

function mkCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
function toTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.NoColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

function radial(ctx, cx, cy, r, stops) {
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  for (const [o, v] of stops) g.addColorStop(o, `rgba(255,255,255,${v})`);
  ctx.fillStyle = g; ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
}

/* ------------------------------ additive atlas: 8 x 4 cells ------------------------------ */
export const ADD = { cols: 8, rows: 4, SOFT: 0, GLINT: 1, RING: 2, DOT: 3, FLAME: 4, HEX: 5, DIAMOND: 6, SPARKLE: 7, BUBBLE: 20, WISP: 21, STARBURST: 22, RAYS: 23 };

function glyph(ctx, kind) {
  const s = CELL, c = s / 2, R = s * 0.34;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const path = () => {
    ctx.beginPath();
    switch (kind) {
      case 'circle': ctx.arc(c, c, R, 0, Math.PI * 2); break;
      case 'plus': ctx.moveTo(c, c - R); ctx.lineTo(c, c + R); ctx.moveTo(c - R, c); ctx.lineTo(c + R, c); break;
      case 'line': ctx.moveTo(c - R * 1.15, c); ctx.lineTo(c + R * 1.15, c); break;
      case 'zigzag': ctx.moveTo(c - R, c - R * 0.9); ctx.lineTo(c + R * 0.7, c - R * 0.35); ctx.lineTo(c - R * 0.7, c + R * 0.35); ctx.lineTo(c + R, c + R * 0.9); break;
      case 'lightning': ctx.moveTo(c - R * 0.9, c - R * 0.9); ctx.lineTo(c + R * 0.6, c - R * 0.9); ctx.lineTo(c - R * 0.6, c + R * 0.9); ctx.lineTo(c + R * 0.9, c + R * 0.9); break;
      case 'arrow': ctx.moveTo(c - R, c); ctx.lineTo(c + R, c); ctx.moveTo(c + R * 0.25, c - R * 0.7); ctx.lineTo(c + R, c); ctx.lineTo(c + R * 0.25, c + R * 0.7); break;
      case 'triangle': ctx.moveTo(c, c - R); ctx.lineTo(c + R * 0.95, c + R * 0.75); ctx.lineTo(c - R * 0.95, c + R * 0.75); ctx.closePath(); break;
      case 'spiral': { for (let i = 0; i <= 60; i++) { const a = i / 60 * Math.PI * 5; const r = R * (i / 60) * 1.05; const x = c + Math.cos(a) * r, y = c + Math.sin(a) * r; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); } break; }
      case 'star': { for (let i = 0; i <= 5; i++) { const a = -Math.PI / 2 + ((i * 2) % 5) * (Math.PI * 2 / 5); const x = c + Math.cos(a) * R * 1.1, y = c + Math.sin(a) * R * 1.1; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); } break; }
      case 'swirl': { for (let i = 0; i <= 50; i++) { const t = i / 50; const a = t * Math.PI * 3.2 + 0.4; const r = R * (1.05 - t * 0.85); const x = c + Math.cos(a) * r, y = c + Math.sin(a) * r * 0.9; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); } break; }
      case 'v': ctx.moveTo(c - R, c - R * 0.8); ctx.lineTo(c, c + R * 0.85); ctx.lineTo(c + R, c - R * 0.8); break;
      default: ctx.arc(c, c, R, 0, Math.PI * 2);
    }
  };
  ctx.strokeStyle = '#fff';
  ctx.shadowColor = '#fff';
  ctx.globalAlpha = 0.55; ctx.lineWidth = 11; ctx.shadowBlur = 14; path(); ctx.stroke();
  ctx.globalAlpha = 1; ctx.lineWidth = 5; ctx.shadowBlur = 5; path(); ctx.stroke();
  ctx.shadowBlur = 0;
}

export function buildAdditiveAtlas() {
  const W = CELL * 8, H = CELL * 4;
  const cv = mkCanvas(W, H); const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'lighter';
  const cell = (i, fn) => {
    ctx.save(); const x = (i % 8) * CELL, y = Math.floor(i / 8) * CELL;
    ctx.beginPath(); ctx.rect(x + 1, y + 1, CELL - 2, CELL - 2); ctx.clip();
    ctx.translate(x, y); fn(); ctx.restore();
  };
  const c = CELL / 2;
  cell(0, () => radial(ctx, c, c, c - 2, [[0, 1], [0.12, 0.75], [0.35, 0.28], [0.65, 0.06], [1, 0]]));
  cell(1, () => { // 4-point glint
    radial(ctx, c, c, c * 0.3, [[0, 1], [1, 0]]);
    for (const [sx, sy] of [[1, 0.055], [0.055, 1]]) {
      ctx.save(); ctx.translate(c, c); ctx.scale(sx, sy);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, c - 2); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.3, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.fillRect(-c, -c, CELL, CELL); ctx.restore();
    }
  });
  cell(2, () => { ctx.lineWidth = 7; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.shadowColor = '#fff'; ctx.shadowBlur = 10; ctx.beginPath(); ctx.arc(c, c, c * 0.72, 0, Math.PI * 2); ctx.stroke(); ctx.shadowBlur = 0; });
  cell(3, () => radial(ctx, c, c, c - 2, [[0, 1], [0.25, 0.95], [0.5, 0.55], [0.8, 0.1], [1, 0]]));
  cell(4, () => { // flame / teardrop, tip up
    const rng = makeRng(7);
    for (let i = 0; i < 30; i++) {
      const t = i / 29; const y = c + c * 0.55 - t * c * 1.35; const r = (1 - t) ** 0.7 * c * 0.5 + 5; const x = c + (rng() - 0.5) * 9 * t;
      radial(ctx, x, y, r, [[0, 0.42 + (1 - t) * 0.2], [0.55, 0.22], [1, 0]]);
    }
    radial(ctx, c, c + 14, c * 0.55, [[0, 0.9], [1, 0]]);
  });
  cell(5, () => { ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.shadowColor = '#fff'; ctx.shadowBlur = 8; ctx.beginPath(); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3 + Math.PI / 6; const x = c + Math.cos(a) * c * 0.78, y = c + Math.sin(a) * c * 0.78; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); } ctx.closePath(); ctx.stroke(); ctx.shadowBlur = 0; ctx.globalAlpha = 0.18; ctx.fillStyle = '#fff'; ctx.fill(); });
  cell(6, () => { // diamond confetti
    ctx.shadowColor = '#fff'; ctx.shadowBlur = 8;
    ctx.beginPath(); ctx.moveTo(c, c * 0.18); ctx.lineTo(c * 1.55, c); ctx.lineTo(c, c * 1.82); ctx.lineTo(c * 0.45, c); ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, CELL, CELL); g.addColorStop(0, '#fff'); g.addColorStop(0.5, '#9a9a9a'); g.addColorStop(1, '#fff'); ctx.fillStyle = g; ctx.fill();
  });
  cell(7, () => { // soft plus sparkle
    radial(ctx, c, c, c * 0.5, [[0, 1], [1, 0]]);
    ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.shadowColor = '#fff'; ctx.shadowBlur = 12;
    ctx.fillRect(c - 3, c * 0.2, 6, CELL * 0.8); ctx.fillRect(c * 0.2, c - 3, CELL * 0.8, 6);
  });
  const names = ['circle', 'plus', 'line', 'zigzag', 'lightning', 'arrow', 'triangle', 'spiral', 'star', 'swirl', 'v'];
  names.forEach((n, i) => cell(8 + i, () => glyph(ctx, n)));
  cell(20, () => { // bubble: ring + highlight
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.beginPath(); ctx.arc(c, c, c * 0.7, 0, Math.PI * 2); ctx.stroke();
    radial(ctx, c, c, c * 0.8, [[0, 0.05], [0.7, 0.12], [0.88, 0.3], [1, 0]]);
    radial(ctx, c * 0.72, c * 0.72, c * 0.2, [[0, 0.95], [1, 0]]);
  });
  cell(21, () => { // wisp: tall soft streak
    ctx.save(); ctx.translate(c, c); ctx.scale(0.28, 1); const g = ctx.createRadialGradient(0, 0, 0, 0, 0, c - 2); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.4, 'rgba(255,255,255,0.4)'); g.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = g; ctx.fillRect(-c * 3.6, -c, c * 7.2, CELL); ctx.restore();
  });
  cell(22, () => { // starburst: 8 rays
    radial(ctx, c, c, c * 0.35, [[0, 1], [1, 0]]);
    for (let i = 0; i < 8; i++) {
      ctx.save(); ctx.translate(c, c); ctx.rotate(i * Math.PI / 4); ctx.scale(i % 2 ? 0.7 : 1, 0.06);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, c - 2); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = g; ctx.fillRect(-c, -c, CELL, CELL); ctx.restore();
    }
  });
  cell(23, () => radial(ctx, c, c, c - 2, [[0, 0.0], [0.55, 0.0], [0.8, 0.9], [0.92, 0.35], [1, 0]]));
  return toTexture(cv);
}

/* ------------------------------ normal-blend atlas: 4 x 2 cells ------------------------------ */
export const NORM = { cols: 4, rows: 2, SMOKE: 0, CHUNK: 1, LEAF: 2, SHARD: 3, BUBBLE: 4, DUST: 5, FLAKE: 6, WISP: 7 };

export function buildNormalAtlas() {
  const W = CELL * 4, H = CELL * 2;
  const cv = mkCanvas(W, H); const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  const c = CELL / 2;
  const cell = (i, fn) => { ctx.save(); const x = (i % 4) * CELL, y = Math.floor(i / 4) * CELL; ctx.beginPath(); ctx.rect(x + 1, y + 1, CELL - 2, CELL - 2); ctx.clip(); ctx.translate(x, y); fn(); ctx.restore(); };
  const rng = makeRng(31);
  const blob = (x, y, r, v, a) => { const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, `rgba(${v},${v},${v},${a})`); g.addColorStop(1, `rgba(${v},${v},${v},0)`); ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2); };
  cell(0, () => { // smoke puff: clustered blobs, lit from top-left
    for (let i = 0; i < 28; i++) {
      const a = rng() * 6.28, d = rng() * c * 0.42; const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d;
      const lit = 150 + Math.round((-Math.cos(a) - Math.sin(a)) * 50 * (d / (c * 0.42)));
      blob(x, y, c * (0.22 + rng() * 0.2), Math.max(70, Math.min(255, lit)), 0.5);
    }
  });
  cell(1, () => { // rock chunk
    ctx.beginPath(); const n = 7;
    for (let i = 0; i < n; i++) { const a = i / n * 6.283; const r = c * (0.5 + rng() * 0.32); const x = c + Math.cos(a) * r, y = c + Math.sin(a) * r; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
    ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, CELL, CELL); g.addColorStop(0, '#ffffff'); g.addColorStop(0.55, '#a8a8a8'); g.addColorStop(1, '#4a4a4a'); ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(40,40,40,0.55)'; ctx.lineWidth = 2; ctx.stroke();
  });
  cell(2, () => { // leaf
    ctx.beginPath(); ctx.moveTo(c * 0.28, c * 1.72); ctx.bezierCurveTo(c * 0.1, c * 0.6, c * 0.8, c * 0.1, c * 1.8, c * 0.22); ctx.bezierCurveTo(c * 1.9, c * 1.1, c * 1.2, c * 1.9, c * 0.28, c * 1.72); ctx.closePath();
    const g = ctx.createLinearGradient(0, CELL, CELL, 0); g.addColorStop(0, '#9a9a9a'); g.addColorStop(1, '#ffffff'); ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(70,70,70,0.7)'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(c * 0.3, c * 1.7); ctx.quadraticCurveTo(c, c, c * 1.75, c * 0.26); ctx.stroke();
  });
  cell(3, () => { // ice shard: elongated facets
    ctx.beginPath(); ctx.moveTo(c, c * 0.06); ctx.lineTo(c * 1.45, c * 1.0); ctx.lineTo(c * 1.1, c * 1.94); ctx.lineTo(c * 0.62, c * 1.5); ctx.lineTo(c * 0.55, c * 0.8); ctx.closePath(); ctx.fillStyle = '#c8c8c8'; ctx.fill();
    ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.moveTo(c, c * 0.06); ctx.lineTo(c * 1.45, c * 1.0); ctx.lineTo(c * 0.9, c * 1.1); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#8a8a8a'; ctx.beginPath(); ctx.moveTo(c * 0.9, c * 1.1); ctx.lineTo(c * 1.1, c * 1.94); ctx.lineTo(c * 0.62, c * 1.5); ctx.closePath(); ctx.fill();
  });
  cell(4, () => { // bubble
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.beginPath(); ctx.arc(c, c, c * 0.68, 0, 6.283); ctx.stroke();
    blob(c, c, c * 0.68, 255, 0.28); blob(c * 0.7, c * 0.7, c * 0.2, 255, 1);
  });
  cell(5, () => { blob(c, c, c - 3, 235, 0.55); });
  cell(6, () => { blob(c, c, c * 0.55, 255, 1); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(c, c, c * 0.32, 0, 6.283); ctx.fill(); });
  cell(7, () => { ctx.save(); ctx.translate(c, c); ctx.scale(0.35, 1); blob(0, 0, c * 0.95, 255, 0.7); ctx.restore(); });
  return toTexture(cv);
}
