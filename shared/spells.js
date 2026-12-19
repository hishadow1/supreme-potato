// Minimal local stand-in for shared/spells.js (NET testing only, never committed).
export const SPELLS = [
  { id: 'fireball', rune: 'circle', kind: 'projectile', manaCost: 14, cooldown: 1.1 },
  { id: 'heal', rune: 'plus', kind: 'self', manaCost: 20, cooldown: 6 },
  { id: 'shield', rune: 'line', kind: 'shield', manaCost: 18, cooldown: 5 },
  { id: 'lightning', rune: 'lightning', kind: 'hitscan', manaCost: 22, cooldown: 2.5 },
  { id: 'meteor', rune: 'triangle', kind: 'targetAoe', manaCost: 45, cooldown: 0.5 },
];
export const SPELL_BY_ID = Object.fromEntries(SPELLS.map((s) => [s.id, s]));
export const SPELL_BY_RUNE = Object.fromEntries(SPELLS.map((s) => [s.rune, s]));
export const SPELL_ORDER = SPELLS.map((s) => s.id);
export const RUNE_IDS = SPELLS.map((s) => s.rune);
