// RUNE DUEL spell table. Pure data (no DOM / three.js). Adding a spell = add one row here, a rune template
// (js/gesture/templates.js) and a VFX recipe (js/vfx/spells.js).
//
// Every row carries EVERY field below (defaults filled by `row()`), so consumers never hit `undefined`.
// Unused objects are `null`, unused numbers are `0`.
//
// Field reference (units: seconds, metres, HP):
//   kind        'projectile'|'self'|'shield'|'wall'|'hitscan'|'blink'|'targetAoe'|'beam'|'nova'|'cone'|'reflect'
//   damage      projectile/hitscan/aoe hit damage, beam damage PER TICK, nova/cone burst damage
//   speed       projectile speed (m/s); range = max travel / reach (m); lifetime = projectile max age (s)
//   radius      projectile radius (m); explodeRadius = visual/impact explosion radius reported in `explode`
//   dot         { dps, duration, type:'burn'|'poison' } applied when direct damage reaches HP
//   heal        total healing; with `duration` it is a heal-over-time
//   absorb      shield capacity; duration = shield / reflect / wall life / beam channel time
//   knockback   horizontal launch speed (m/s); delay = meteor warning time; aoeRadius = area radius
//   slow        { factor (speed multiplier), duration }
//   chain       lightning arc { range, damage } to one extra nearby enemy
//   hp          ice wall hit points; wallHalfWidth/wallHalfDepth/wallHeight its box; tick = beam tick interval
//   angle       full cone angle in radians; aimAssist = hitscan aim-assist half cone (radians)
//   camera      local-caster juice { shake, kick (FOV kick, degrees), recoil (staff recoil 0..1), hitShake }
//   aim         AI descriptor { mode, min, max, lead, use, hpBelow } (preferred range band + when to use)

const DEG = Math.PI / 180;

const DEFAULTS = {
  id: '', name: '', rune: '', color: 0xffffff, color2: 0xffffff, starter: false, kind: 'projectile',
  manaCost: 0, cooldown: 0,
  damage: 0, speed: 0, radius: 0, range: 0, lifetime: 0, explodeRadius: 0,
  dot: null, heal: 0, absorb: 0, duration: 0, knockback: 0, delay: 0, aoeRadius: 0, slow: null,
  chain: null, hp: 0, wallHalfWidth: 0, wallHalfDepth: 0, wallHeight: 0, tick: 0, angle: 0, aimAssist: 0,
  camera: null, aim: null,
  desc: '', tip: '', hint: '',
};

function row(def) {
  const s = Object.assign({}, DEFAULTS, def);
  if (!s.camera) s.camera = { shake: 0.1, kick: 1, recoil: 0.5, hitShake: 0 };
  if (!s.aim) s.aim = { mode: 'enemy', min: 0, max: 30, lead: false, use: 'always', hpBelow: 1 };
  if (s.dot) Object.freeze(s.dot);
  if (s.slow) Object.freeze(s.slow);
  if (s.chain) Object.freeze(s.chain);
  Object.freeze(s.camera);
  Object.freeze(s.aim);
  return Object.freeze(s);
}

export const SPELLS = Object.freeze([
  // ------------------------------------------------------------------ starters
  row({
    id: 'fireball', name: 'Fireball', rune: 'circle', color: 0xff7a2a, color2: 0xffd36b, starter: true,
    kind: 'projectile', manaCost: 14, cooldown: 1.1,
    damage: 20, speed: 34, radius: 0.35, range: 60, lifetime: 2.2, explodeRadius: 1.8,
    dot: { dps: 4, duration: 3, type: 'burn' },
    camera: { shake: 0.15, kick: 2.5, recoil: 0.8, hitShake: 0.12 },
    aim: { mode: 'enemy', min: 4, max: 42, lead: true, use: 'always', hpBelow: 1 },
    desc: 'A roaring ball of flame that sets foes alight. 20 damage, then 12 more as it burns.',
    tip: 'Fast and cheap: your bread and butter. Lead moving targets.',
    hint: 'Close the loop and the flame is born.',
  }),
  row({
    id: 'heal', name: 'Heal', rune: 'plus', color: 0x6dff9a, color2: 0xe6ffb0, starter: true,
    kind: 'self', manaCost: 20, cooldown: 6,
    heal: 30, duration: 1.5,
    camera: { shake: 0.04, kick: -1, recoil: 0.2, hitShake: 0 },
    aim: { mode: 'self', min: 0, max: 0, lead: false, use: 'lowHp', hpBelow: 0.55 },
    desc: 'Leaf-green light mends your wounds: 30 health restored over 1.5 seconds.',
    tip: 'Cast it behind cover. Damage does not interrupt it.',
    hint: 'Where two roads cross, the wounded find mercy.',
  }),
  row({
    id: 'shield', name: 'Shield', rune: 'line', color: 0x5ad8ff, color2: 0xd8f6ff, starter: true,
    kind: 'shield', manaCost: 18, cooldown: 5,
    absorb: 40, duration: 3,
    camera: { shake: 0.06, kick: -1.5, recoil: 0.3, hitShake: 0.06 },
    aim: { mode: 'self', min: 0, max: 0, lead: false, use: 'incoming', hpBelow: 1 },
    desc: 'A hexagonal barrier of light absorbs up to 40 damage for 3 seconds.',
    tip: 'Raise it just before impact. Burning and poison seep through it.',
    hint: 'A single calm stroke makes a wall of light.',
  }),

  // ------------------------------------------------------------------ hidden
  row({
    id: 'icewall', name: 'Ice Wall', rune: 'zigzag', color: 0xaef4ff, color2: 0xffffff,
    kind: 'wall', manaCost: 24, cooldown: 9,
    duration: 6, hp: 60, range: 5, wallHalfWidth: 2.2, wallHalfDepth: 0.35, wallHeight: 3,
    camera: { shake: 0.12, kick: 1, recoil: 0.6, hitShake: 0 },
    aim: { mode: 'direction', min: 3, max: 22, lead: false, use: 'incoming', hpBelow: 1 },
    desc: 'Raises a frozen barrier in front of you. It blocks movement and spells until it shatters.',
    tip: 'Wall off a corridor, then heal. Fireballs crack it in three hits.',
    hint: 'Up, down, up, down: the frost builds its ramparts.',
  }),
  row({
    id: 'lightning', name: 'Lightning Bolt', rune: 'lightning', color: 0xffe75a, color2: 0xffffff,
    kind: 'hitscan', manaCost: 26, cooldown: 5,
    damage: 22, range: 45, aimAssist: 3 * DEG,
    slow: { factor: 0.5, duration: 2 },
    chain: { range: 6, damage: 10 },
    camera: { shake: 0.28, kick: 3, recoil: 1, hitShake: 0.2 },
    aim: { mode: 'enemy', min: 3, max: 38, lead: false, use: 'always', hpBelow: 1 },
    desc: 'An instant bolt that never misses a clean line of sight. Slows its victim and arcs to a nearby foe.',
    tip: 'No travel time: perfect for finishing a fleeing wizard.',
    hint: 'Strike like the sky: sharp, sharp, sharp.',
  }),
  row({
    id: 'blink', name: 'Blink', rune: 'arrow', color: 0xc77dff, color2: 0xf1d6ff,
    kind: 'blink', manaCost: 20, cooldown: 7,
    range: 9,
    camera: { shake: 0.1, kick: 6, recoil: 0.2, hitShake: 0 },
    aim: { mode: 'direction', min: 0, max: 9, lead: false, use: 'escape', hpBelow: 0.6 },
    desc: 'Step through space up to 9 metres toward where you aim, stopping before walls.',
    tip: 'Dodge a meteor or close the gap for a nova.',
    hint: 'Point the way and be there already.',
  }),
  row({
    id: 'meteor', name: 'Meteor', rune: 'triangle', color: 0xff3b1f, color2: 0xffc04a,
    kind: 'targetAoe', manaCost: 40, cooldown: 14,
    damage: 50, range: 32, delay: 1.3, aoeRadius: 4.5, knockback: 8, explodeRadius: 4.5,
    camera: { shake: 0.2, kick: 2, recoil: 0.7, hitShake: 0.4 },
    aim: { mode: 'ground', min: 8, max: 30, lead: true, use: 'always', hpBelow: 1 },
    desc: 'Calls a meteor on the marked ground. After a short warning it deals up to 50 damage in a wide blast.',
    tip: 'Aim ahead of runners. Anyone inside the red ring when it lands is hurt.',
    hint: 'Three corners hold the sky together; break one and it falls.',
  }),
  row({
    id: 'lifedrain', name: 'Life Drain', rune: 'spiral', color: 0xff2d6a, color2: 0xffb0c8,
    kind: 'beam', manaCost: 32, cooldown: 11,
    damage: 5, tick: 0.25, duration: 1.5, range: 18, aimAssist: 8 * DEG,
    camera: { shake: 0.08, kick: 1, recoil: 0.3, hitShake: 0.05 },
    aim: { mode: 'enemy', min: 2, max: 15, lead: false, use: 'lowHp', hpBelow: 0.8 },
    desc: 'A crimson tether siphons 30 health from a foe over 1.5 seconds and gives it to you.',
    tip: 'Keep your target in sight and in range. Shields stop the drain.',
    hint: 'Wind inward like a whirlpool and drink deep.',
  }),
  row({
    id: 'poisonnova', name: 'Poison Nova', rune: 'star', color: 0xa64dff, color2: 0xb6ff3a,
    kind: 'nova', manaCost: 36, cooldown: 12,
    damage: 10, aoeRadius: 7, explodeRadius: 7,
    dot: { dps: 5, duration: 4, type: 'poison' },
    camera: { shake: 0.2, kick: 4, recoil: 0.5, hitShake: 0.1 },
    aim: { mode: 'self', min: 0, max: 6, lead: false, use: 'closeRange', hpBelow: 1 },
    desc: 'A toxic shockwave bursts around you: 10 damage and 20 more as poison to every foe within 7 metres.',
    tip: 'Best when enemies crowd you. Poison ignores shields.',
    hint: 'Five points of venom radiate from a single heart.',
  }),
  row({
    id: 'windpush', name: 'Wind Push', rune: 'swirl', color: 0xd8fff4, color2: 0x7fe8ff,
    kind: 'cone', manaCost: 22, cooldown: 8,
    damage: 6, knockback: 15, range: 9, angle: 60 * DEG,
    camera: { shake: 0.22, kick: 4, recoil: 0.9, hitShake: 0.1 },
    aim: { mode: 'enemy', min: 0, max: 8, lead: false, use: 'closeRange', hpBelow: 1 },
    desc: 'A gale in a 60 degree cone hurls enemies back and throws their spells right back at them.',
    tip: 'Great against incoming fireballs and pushy wizards.',
    hint: 'Spin the air itself and let it carry them off.',
  }),
  row({
    id: 'mirror', name: 'Mirror Reflect', rune: 'v', color: 0xfff2b0, color2: 0xffffff,
    kind: 'reflect', manaCost: 26, cooldown: 10,
    duration: 1.2,
    camera: { shake: 0.05, kick: -1, recoil: 0.2, hitShake: 0.15 },
    aim: { mode: 'self', min: 0, max: 0, lead: false, use: 'incoming', hpBelow: 1 },
    desc: 'For 1.2 seconds a silver mirror flings projectiles and lightning back at their casters.',
    tip: 'Tight timing, huge payoff. Watch for the enemy windup.',
    hint: 'A cup turned to the light returns everything it is given.',
  }),
]);

export const SPELL_ORDER = Object.freeze(SPELLS.map((s) => s.id));
export const RUNE_IDS = Object.freeze(SPELLS.map((s) => s.rune));

// Lookup tables are plain frozen objects (SPELL_BY_ID.fireball / SPELL_BY_ID[id]); non-enumerable get/has
// helpers make them Map-friendly too.
function table(keyFn) {
  const t = {};
  for (const s of SPELLS) t[keyFn(s)] = s;
  Object.defineProperty(t, 'get', { value: (k) => t[k], enumerable: false });
  Object.defineProperty(t, 'has', { value: (k) => Object.prototype.hasOwnProperty.call(t, k), enumerable: false });
  return Object.freeze(t);
}

export const SPELL_BY_ID = table((s) => s.id);
export const SPELL_BY_RUNE = table((s) => s.rune);

export function getSpell(id) {
  const s = SPELL_BY_ID[id];
  return s && s.id === id ? s : null;
}
