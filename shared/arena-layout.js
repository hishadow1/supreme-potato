// RUNE DUEL arena layout: the single source of truth for prop placement (visual, js/models/arena.js)
// and collision (simulation, shared/sim.js). Pure data + helpers, no three.js.
//
// The playable floor is a flat disc at y = 0 of radius PLAYABLE_RADIUS (players are clamped inside it).
// The visual island extends to ISLAND_RADIUS with a magical barrier ring at the edge.

export const ARENA = Object.freeze({
  PLAYABLE_RADIUS: 23,
  ISLAND_RADIUS: 26,
  FLOOR_Y: 0,
  CEILING_Y: 40,           // projectiles above this expire
  CENTER_RUNE_RADIUS: 4.2,
});

const TAU = Math.PI * 2;
const polar = (r, a) => ({ x: Math.sin(a) * r, z: Math.cos(a) * r });

// ---- Props -----------------------------------------------------------------------------------
// kind: 'pillar' | 'brokenPillar' | 'arch' | 'statue' | 'brazier' | 'lanternPost' | 'crystal'
//       | 'coverWall' | 'stairs' | 'runeCircle'
// rot: yaw in radians. h: collider/visual height. scale: uniform visual scale.
function buildProps() {
  const props = [];

  // Central rune circle (decal, no collision)
  props.push({ kind: 'runeCircle', x: 0, z: 0, rot: 0, scale: 1, r: ARENA.CENTER_RUNE_RADIUS });

  // Ring of 8 pillars at r = 14.5, alternating intact / broken
  const pillarHeights = [6.2, 3.1, 6.2, 2.4, 6.2, 3.6, 6.2, 2.8];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + TAU / 16;
    const p = polar(14.5, a);
    const intact = i % 2 === 0;
    props.push({ kind: intact ? 'pillar' : 'brokenPillar', x: p.x, z: p.z, rot: a, scale: 1, h: pillarHeights[i], r: 0.85, variant: i });
  }

  // 4 arches on the cardinal directions at r = 19.5, oriented tangentially (legs at +-2.1 along tangent)
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const p = polar(19.5, a);
    props.push({ kind: 'arch', x: p.x, z: p.z, rot: a, scale: 1, h: 6.0, span: 4.2, legR: 0.6, variant: i });
  }

  // 4 low cover walls on the diagonals at r = 8.5, tangential
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + TAU / 8;
    const p = polar(8.5, a);
    props.push({ kind: 'coverWall', x: p.x, z: p.z, rot: a, scale: 1, h: 1.45, hw: 1.7, hd: 0.4, variant: i });
  }

  // 4 braziers at r = 11.5 on the cardinal directions
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const p = polar(11.5, a);
    props.push({ kind: 'brazier', x: p.x, z: p.z, rot: a, scale: 1, h: 1.25, r: 0.55, variant: i });
  }

  // 2 guardian statues at r = 21.5 between arches
  for (let i = 0; i < 2; i++) {
    const a = (i / 2) * TAU + TAU / 8;
    const p = polar(21.5, a);
    props.push({ kind: 'statue', x: p.x, z: p.z, rot: a + Math.PI, scale: 1, h: 4.6, r: 0.95, variant: i });
  }

  // 8 lantern posts near the rim at r = 22.4
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + TAU / 32;
    const p = polar(22.4, a);
    props.push({ kind: 'lanternPost', x: p.x, z: p.z, rot: a + Math.PI, scale: 1, h: 3.0, r: 0.22, variant: i });
  }

  // 6 crystal clusters around the rim
  const crystalAngles = [0.5, 2.16, 2.75, 3.6, 5.3, 5.95];
  for (let i = 0; i < crystalAngles.length; i++) {
    const a = crystalAngles[i];
    const p = polar(i % 2 ? 20.8 : 22.0, a);
    props.push({ kind: 'crystal', x: p.x, z: p.z, rot: a * 3.1, scale: 0.9 + (i % 3) * 0.2, h: 2.2, r: 0.8, variant: i, pink: i % 3 === 1 });
  }

  // 4 stairways leading off the island edge (visual only) aligned with the arches
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    const p = polar(24.2, a);
    props.push({ kind: 'stairs', x: p.x, z: p.z, rot: a, scale: 1, variant: i });
  }
  return props;
}

export const PROPS = Object.freeze(buildProps());

// ---- Colliders -------------------------------------------------------------------------------
// { type:'cyl', x, z, r, h }                 vertical cylinder from y=0 to y=h
// { type:'box', x, z, hw, hd, rot, h }       oriented box from y=0 to y=h; hw along local X, hd along local Z
//                                            local X axis = (cos(rot), 0, -sin(rot)), local Z = (sin(rot), 0, cos(rot))
function buildColliders(props) {
  const out = [];
  for (const p of props) {
    switch (p.kind) {
      case 'pillar':
      case 'brokenPillar':
      case 'statue':
      case 'brazier':
      case 'lanternPost':
      case 'crystal':
        out.push({ type: 'cyl', x: p.x, z: p.z, r: p.r, h: p.h });
        break;
      case 'arch': {
        // tangent direction at angle rot is (cos(rot), 0, -sin(rot))
        const tx = Math.cos(p.rot), tz = -Math.sin(p.rot);
        const half = p.span / 2;
        out.push({ type: 'cyl', x: p.x + tx * half, z: p.z + tz * half, r: p.legR, h: p.h });
        out.push({ type: 'cyl', x: p.x - tx * half, z: p.z - tz * half, r: p.legR, h: p.h });
        break;
      }
      case 'coverWall':
        out.push({ type: 'box', x: p.x, z: p.z, hw: p.hw, hd: p.hd, rot: p.rot, h: p.h });
        break;
      default:
        break;
    }
  }
  return out;
}

export const COLLIDERS = Object.freeze(buildColliders(PROPS));

// ---- Spawns ----------------------------------------------------------------------------------
// 10 spawn points at r = 17.5, facing the centre. 1v1 uses 0 and 5.
export const SPAWNS = Object.freeze(Array.from({ length: 10 }, (_, i) => {
  const a = (i / 10) * TAU + TAU / 20; // offset so spawns sit between pillars/arches
  const p = polar(17.5, a);
  return { x: p.x, z: p.z, yaw: Math.atan2(p.x, p.z) }; // yaw that faces the origin
}));

// Spawn order that spreads players out for N players
export function spawnOrder(n) {
  if (n <= 1) return [0];
  if (n === 2) return [0, 5];
  if (n === 3) return [0, 3, 7];
  if (n === 4) return [0, 2, 5, 7];
  return Array.from({ length: Math.min(n, 10) }, (_, i) => i);
}

// Training / tutorial layout: player stands south of centre looking north (-Z).
export const TRAINING = Object.freeze({
  playerSpawn: { x: 0, z: 13, yaw: 0 },
  dummySlots: [
    { x: -5, z: 2 }, { x: 0, z: 0 }, { x: 5, z: 2 },
    { x: -8, z: -5 }, { x: 8, z: -5 }, { x: 0, z: -8 },
  ],
  guideOrb: { x: 1.6, y: 2.2, z: 10.5 },
});

// Ambient decoration seeds (grass, floating rocks) are generated by the model module from this seed.
export const DECOR_SEED = 1337;
