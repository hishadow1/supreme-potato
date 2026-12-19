// Shared VFX helpers: linear colour cache, spell palettes, tiny math. No allocation after init.
import * as THREE from 'three';

const cache = new Map();

/** Linear-space colour {r,g,b} for an sRGB hex (cached; treat as read-only). */
export function lin(hex) {
  let c = cache.get(hex);
  if (!c) { c = new THREE.Color(); c.setHex(hex); cache.set(hex, c); }
  return c;
}

/** New linear colour scaled by k (setup-time only). */
export function scaled(hex, k) { const c = lin(hex); return new THREE.Color(c.r * k, c.g * k, c.b * k); }

function whiten(hex, t, k) { const c = lin(hex); return new THREE.Color((c.r + (1 - c.r) * t) * k, (c.g + (1 - c.g) * t) * k, (c.b + (1 - c.b) * t) * k); }

// Fixed colour language (ARCHITECTURE §4). [primary, accent, deep]. SPELLS data may override at init.
const BASE = {
  fireball:   [0xff7a2a, 0xffd36b, 0xc81e0a],
  heal:       [0x6dff9a, 0xe4ffb0, 0x1fa85a],
  shield:     [0x5ad8ff, 0xd2f6ff, 0x1c7fe0],
  icewall:    [0xaef4ff, 0xffffff, 0x4aa8ff],
  lightning:  [0xffe75a, 0xffffff, 0xffa000],
  blink:      [0xc77dff, 0xffc4ff, 0x6a28d8],
  meteor:     [0xff3b1f, 0xffb347, 0x8a0c08],
  lifedrain:  [0xff2d6a, 0xffa0c0, 0x8a0a3a],
  poisonnova: [0xa64dff, 0xb6ff3a, 0x4a1a8a],
  windpush:   [0xd8fff4, 0xffffff, 0x5ad8c8],
  mirror:     [0xfff2b0, 0xe8f0ff, 0xc8a24a],
};
// additive-atlas cell index of each rune glyph
export const RUNE_CELL = { circle: 8, plus: 9, line: 10, zigzag: 11, lightning: 12, arrow: 13, triangle: 14, spiral: 15, star: 16, swirl: 17, v: 18 };
const RUNE_OF = { fireball: 'circle', heal: 'plus', shield: 'line', icewall: 'zigzag', lightning: 'lightning', blink: 'arrow', meteor: 'triangle', lifedrain: 'spiral', poisonnova: 'star', windpush: 'swirl', mirror: 'v' };

const pal = new Map();
function build(id, a, b, c) {
  const p = {
    id, hex: a, hex2: b, hex3: c,
    main: scaled(a, 1.0), accent: scaled(b, 1.0), deep: scaled(c, 1.0),
    hot: whiten(b, 0.35, 2.6),      // HDR white-hot core tinted by the accent
    glowM: scaled(a, 1.8),          // HDR primary for bloom (kept moderate so hue survives tone mapping)
    glowD: scaled(c, 1.1),
    rune: RUNE_CELL[RUNE_OF[id]] ?? 0,
  };
  pal.set(id, p);
  return p;
}
for (const id in BASE) build(id, BASE[id][0], BASE[id][1], BASE[id][2]);

/** Palette for a spell id; unknown spells get a generic palette from fallbackHex. */
export function palette(id, fallbackHex = 0xc9a0ff) {
  return pal.get(id) || build(id, fallbackHex, 0xffffff, fallbackHex);
}

/** Override palettes/runes from spell data rows (called once at init if shared/spells.js loads). */
export function applySpellData(list) {
  for (const s of list) {
    if (!s || !s.id) continue;
    const base = BASE[s.id];
    const p = build(s.id, s.color ?? base?.[0] ?? 0xc9a0ff, s.color2 ?? base?.[1] ?? 0xffffff, base?.[2] ?? s.color ?? 0xc9a0ff);
    if (s.rune && RUNE_CELL[s.rune] !== undefined) p.rune = RUNE_CELL[s.rune];
  }
}

export const TAU = Math.PI * 2;
export const rr = (a, b) => a + (b - a) * Math.random();
export const sgn = () => (Math.random() < 0.5 ? -1 : 1);
