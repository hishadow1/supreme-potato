// RUNE DUEL shared constants. Pure data: imported by the browser client and the Node server.
// Coordinate system: right-handed, Y up, 1 unit = 1 meter, arena centred at the origin, floor top at y = 0.
// Yaw 0 looks down -Z. forward = (-sin(yaw), 0, -cos(yaw)), right = (cos(yaw), 0, -sin(yaw)). Pitch > 0 looks up.

export const VERSION = '1.0.0';

export const TICK = Object.freeze({
  SERVER_HZ: 30,            // authoritative server simulation + snapshot rate
  CLIENT_MAX_DT: 1 / 20,    // offline sim: variable dt is clamped to this, sim substeps internally
  INTERP_DELAY: 0.1,        // seconds remote players are rendered in the past (snapshot interpolation)
  INPUT_HZ: 30,             // client input send rate in multiplayer
});

export const PLAYER = Object.freeze({
  RADIUS: 0.45,
  HEIGHT: 1.8,
  EYE: 1.6,                 // eye height above feet
  CHEST: 1.15,              // where projectiles aim on a body
  MOVE_SPEED: 6.2,
  ACCEL_GROUND: 60,
  ACCEL_AIR: 14,
  FRICTION: 10,
  JUMP_VEL: 6.6,
  GRAVITY: -19,
  MAX_HP: 100,
  MAX_MANA: 100,
  MANA_REGEN: 9,            // per second
  FIZZLE_MANA: 5,           // mana lost on a failed cast
  RESPAWN_TIME: 3,          // seconds, only when rules.respawn
  GLOBAL_COOLDOWN: 0.35,    // seconds after any cast before another cast is accepted
  // staff-tip offset in view space (right, up, forward) used as the projectile origin
  STAFF_OFFSET: Object.freeze({ x: 0.32, y: -0.3, z: 0.55 }),
});

export const DUMMY = Object.freeze({
  MAX_HP: 120,
  RESPAWN_TIME: 2,
});

export const MATCH = Object.freeze({
  ROUNDS_TO_WIN: 2,         // best of 3
  COUNTDOWN: 3,             // seconds before each round
  ROUND_END_DELAY: 3.5,     // seconds the round result is shown
  FINAL_KILL_SLOWMO: 1.6,   // real seconds of slow motion on the match-deciding kill
  SLOWMO_SCALE: 0.25,
  MAX_PLAYERS: 10,
  MAX_BOTS_OFFLINE: 4,
});

export const DRAW = Object.freeze({
  TIME_SCALE_OFFLINE: 0.45, // world slow motion while drawing (offline modes only)
  LOOK_DAMP: 0.15,          // camera look multiplier while drawing
  MIN_STROKE_PX: 60,        // total path length (CSS px) below which a stroke is ignored (not a fizzle)
  CONFIDENCE: 0.75,         // recognizer score threshold
  RESAMPLE: 64,
  FAILS_FOR_HINT: 5,
});

export const TEAM_COLORS = Object.freeze([
  0x4fa8ff, // team 0 / blue
  0xff6a4f, // team 1 / ember
]);

// Wizard robe palette (index by spawn order) - cohesive "Small Magic" colours.
export const WIZARD_COLORS = Object.freeze([
  { robe: 0x3b4cc0, trim: 0xf2c46d, hat: 0x2c357f }, // local / sapphire
  { robe: 0xb8433a, trim: 0xf6d27a, hat: 0x7d2a2a }, // ember
  { robe: 0x2f8f6b, trim: 0xe9d9a0, hat: 0x1f5e48 }, // moss
  { robe: 0x7a3fa6, trim: 0xf0b8ff, hat: 0x4f2670 }, // amethyst
  { robe: 0xc77a2a, trim: 0xfff0c0, hat: 0x7e4a18 }, // amber
  { robe: 0x2a7fa8, trim: 0xbff4ff, hat: 0x1b5370 }, // tide
  { robe: 0xa83a6f, trim: 0xffd0e6, hat: 0x6e2448 }, // rose
  { robe: 0x5d6b2a, trim: 0xf3f0a0, hat: 0x3c461a }, // olive
  { robe: 0x3a3f5c, trim: 0xc9d4ff, hat: 0x23263a }, // slate
  { robe: 0xd0a63a, trim: 0x5a3b8c, hat: 0x8a6a1e }, // gold
]);

// Art-direction palette ("Small Magic"): twilight blues/purples, warm magic, mossy stone.
export const PALETTE = Object.freeze({
  skyTop: 0x0d0b2a,
  skyMid: 0x2b2160,
  skyHorizon: 0xd77a8a,
  fog: 0x3a2f6b,
  moon: 0xfff1d6,
  stone: 0x8d8aa6,
  stoneDark: 0x55506e,
  stoneWarm: 0xa89a8c,
  moss: 0x5f9a4a,
  mossDark: 0x3c6b38,
  grass: 0x7fbf5a,
  earth: 0x5a3f3a,
  wood: 0x7a4a2c,
  woodDark: 0x4a2a1a,
  gold: 0xf2c46d,
  lanternGlow: 0xffb35c,
  crystal: 0x7fd8ff,
  crystalPink: 0xff8ad8,
  rune: 0x8fe3ff,
  skin: 0xe8b48f,
  keyLight: 0xffd9a8,
  hemiSky: 0x8a8cff,
  hemiGround: 0x4a3a52,
});

export const QUALITY = Object.freeze({
  // renderScale multiplies the (capped) devicePixelRatio. Point-light count is identical on every tier
  // so switching tiers never changes the shader light count.
  low:  { name: 'low',  dprMax: 1.0, renderScale: 0.8, shadows: false, shadowMapSize: 512,  bloom: false, fxaa: false, chroma: false, particles: 0.45, grass: 0.35, propDetail: 0 },
  med:  { name: 'med',  dprMax: 1.5, renderScale: 1.0, shadows: true,  shadowMapSize: 1024, bloom: true,  fxaa: true,  chroma: true,  particles: 0.75, grass: 0.7,  propDetail: 1 },
  high: { name: 'high', dprMax: 2.0, renderScale: 1.0, shadows: true,  shadowMapSize: 2048, bloom: true,  fxaa: true,  chroma: true,  particles: 1.0,  grass: 1.0,  propDetail: 2 },
});

export const POINT_LIGHTS = 6;       // fixed pooled point light count (never changes => no shader recompiles)

export const BUDGET = Object.freeze({
  DRAW_CALLS: 220,
  TRIANGLES: 600000,
  PARTICLES: 6000,                    // max live particles on high
  FRAME_MS_TARGET_MOBILE: 16.6,
  FRAME_MS_TARGET_DESKTOP: 8.3,
  ADAPT_DOWN_MS: 19.5,                // sustained avg frame time that triggers downscale
  ADAPT_UP_MS: 13.0,                  // sustained avg frame time that allows upscale
  ADAPT_WINDOW: 1.5,                  // seconds per measurement window
  ADAPT_COOLDOWN: 3.0,                // seconds between adaptive changes (hysteresis)
});

export const NET = Object.freeze({
  DEFAULT_PORT: 3000,
  ROOM_CODE_LEN: 4,
  ROOM_CODE_ALPHABET: 'ABCDEFGHJKLMNPQRSTUVWXYZ', // no I / O
  MAX_INPUTS_PER_SEC: 75,
  MAX_CASTS_PER_SEC: 6,
  REJOIN_GRACE: 30,                   // seconds a disconnected player's slot is kept
  MAX_REWIND: 0.25,                   // lag compensation cap in seconds
});

export const STORAGE_KEY = 'runeduel.v1';
