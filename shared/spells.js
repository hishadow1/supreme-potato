// RUNE DUEL spell table. Pure data shared by the simulation, bots, UI, VFX and audio.
// Every number here is consumed by shared/sim.js; balance changes only need to touch this file.
//
// Common fields (see ARCHITECTURE.md §4):
//   id, name, rune, color, color2, starter, kind, manaCost, cooldown,
//   damage, speed, radius, range, lifetime, dot, heal, absorb, duration, knockback, delay, aoeRadius, slow,
//   camera, desc, hint
// Kind-specific extras (additive to the contract):
//   wall   { hw, hd, h, hp, minDist, maxDist }           icewall: half-width/half-depth/height/hp, placement clamp
//   zone   { r, life, dps, refresh }                     poisonnova: lingering cloud that re-applies poison
//   dps, healFrac                                        lifedrain: beam damage per second, fraction healed back
//   angle                                                windpush: cone HALF-angle in radians (also the gust event's `angle`)
//   lift                                                 upward velocity added by knockback
//   splash                                               fireball: fraction of damage dealt to others within aoeRadius
//   cone                                                 lifedrain: acquisition cone half-angle in radians

const deepFreeze = (o) => {
  for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') deepFreeze(o[k]);
  return Object.freeze(o);
};

const base = {
  starter: false, damage: 0, speed: 0, radius: 0, range: 0, lifetime: 0,
  dot: null, heal: null, absorb: 0, duration: 0, knockback: 0, delay: 0, aoeRadius: 0, slow: null,
};

const def = (s) => ({ ...base, ...s });

export const SPELLS = deepFreeze([
  def({
    id: 'fireball', name: 'Fireball', rune: 'circle',
    color: 0xff7a2a, color2: 0xffd36b, starter: true, kind: 'projectile',
    manaCost: 14, cooldown: 1.1,
    damage: 20, speed: 34, radius: 0.35, range: 60, lifetime: 2.2,
    dot: { dps: 4, duration: 3, type: 'burn' },
    aoeRadius: 1.6, splash: 0.35,
    camera: { shake: 0.15, kick: 2.5 },
    desc: 'A roaring ball of flame that sets foes alight.',
    hint: 'Close the loop and the flame is born.',
  }),
  def({
    id: 'heal', name: 'Heal', rune: 'plus',
    color: 0x6dff9a, color2: 0xe6ffd0, starter: true, kind: 'self',
    manaCost: 25, cooldown: 8,
    heal: { amount: 30, duration: 1.5 }, duration: 1.5,
    camera: { shake: 0, kick: -1.5 },
    desc: 'Living light knits your wounds over a breath and a half.',
    hint: 'Where two paths cross, life gathers.',
  }),
  def({
    id: 'shield', name: 'Shield', rune: 'line',
    color: 0x5ad8ff, color2: 0xd6f6ff, starter: true, kind: 'shield',
    manaCost: 18, cooldown: 7,
    absorb: 40, duration: 3,
    camera: { shake: 0.05, kick: -1 },
    desc: 'A shimmering ward that swallows up to 40 damage for 3 seconds.',
    hint: 'One straight stroke stands between you and harm.',
  }),
  def({
    id: 'icewall', name: 'Ice Wall', rune: 'zigzag',
    color: 0xaef4ff, color2: 0xffffff, kind: 'wall',
    manaCost: 20, cooldown: 9,
    duration: 6, range: 12,
    wall: { hw: 2.2, hd: 0.35, h: 2.6, hp: 60, minDist: 2.5, maxDist: 12 },
    camera: { shake: 0.25, kick: 1 },
    desc: 'Raises a wall of glacier ice that blocks bodies and spells alike.',
    hint: 'Teeth of frost bite back and forth.',
  }),
  def({
    id: 'lightning', name: 'Lightning', rune: 'lightning',
    color: 0xffe75a, color2: 0xffffff, kind: 'hitscan',
    manaCost: 20, cooldown: 4,
    damage: 18, range: 45,
    slow: { factor: 0.5, duration: 2 },
    camera: { shake: 0.3, kick: 3 },
    desc: 'An instant bolt that strikes true and leaves the target sluggish.',
    hint: 'The sky splits in a single crooked stroke.',
  }),
  def({
    id: 'blink', name: 'Blink', rune: 'arrow',
    color: 0xc77dff, color2: 0xf3dcff, kind: 'blink',
    manaCost: 16, cooldown: 6,
    range: 9,
    camera: { shake: 0.05, kick: 6 },
    desc: 'Step through the weave to a point nine metres ahead.',
    hint: 'Point the way and you are already there.',
  }),
  def({
    id: 'meteor', name: 'Meteor', rune: 'triangle',
    color: 0xff3b1f, color2: 0xffb02e, kind: 'targetAoe',
    manaCost: 32, cooldown: 12,
    damage: 40, range: 35, delay: 1.3, aoeRadius: 3.2, knockback: 7, lift: 5,
    camera: { shake: 0.1, kick: 1.5 },
    desc: 'Calls a burning star onto the marked ground after a short warning.',
    hint: 'Three sides, and the heavens fall.',
  }),
  def({
    id: 'lifedrain', name: 'Life Drain', rune: 'spiral',
    color: 0xff2d6a, color2: 0xffa3c0, kind: 'beam',
    manaCost: 20, cooldown: 9,
    range: 18, duration: 2.4, dps: 11, healFrac: 0.75, cone: 0.22,
    camera: { shake: 0.05, kick: 1 },
    desc: 'A crimson tether that siphons a foe\u2019s life into your own.',
    hint: 'Coil inward and take what is theirs.',
  }),
  def({
    id: 'poisonnova', name: 'Poison Nova', rune: 'star',
    color: 0xa64dff, color2: 0xb6ff3a, kind: 'nova',
    manaCost: 24, cooldown: 10,
    damage: 10, aoeRadius: 6,
    dot: { dps: 5, duration: 4, type: 'poison' },
    zone: { r: 4.5, life: 3, dps: 5, refresh: 1.2 },
    camera: { shake: 0.35, kick: 2 },
    desc: 'A toxic burst around you that leaves a choking cloud behind.',
    hint: 'Five points of a falling star, each one venom.',
  }),
  def({
    id: 'windpush', name: 'Wind Push', rune: 'swirl',
    color: 0xd8fff4, color2: 0x7fffe0, kind: 'cone',
    manaCost: 14, cooldown: 5,
    damage: 5, range: 9, knockback: 13, lift: 4.5, angle: 0.6,
    camera: { shake: 0.2, kick: 4 },
    desc: 'A howling gust that hurls foes back and turns their spells aside.',
    hint: 'Stir the air in a lazy circle.',
  }),
  def({
    id: 'mirror', name: 'Mirror', rune: 'v',
    color: 0xfff2b0, color2: 0xffffff, kind: 'reflect',
    manaCost: 18, cooldown: 10,
    duration: 1.5,
    camera: { shake: 0.05, kick: -1 },
    desc: 'For a heartbeat, every spell that touches you returns to its sender.',
    hint: 'Two lines meet below, and what comes goes back.',
  }),
]);

export const SPELL_BY_ID = Object.freeze(Object.fromEntries(SPELLS.map((s) => [s.id, s])));
export const SPELL_BY_RUNE = Object.freeze(Object.fromEntries(SPELLS.map((s) => [s.rune, s])));
export const SPELL_ORDER = Object.freeze(SPELLS.map((s) => s.id));
export const RUNE_IDS = Object.freeze(SPELLS.map((s) => s.rune));
export const STARTER_SPELLS = Object.freeze(SPELLS.filter((s) => s.starter).map((s) => s.id));
