// Headless tests for shared/spells.js + shared/sim.js.  Run: node tools/test-sim.mjs
import { SPELLS, SPELL_BY_ID, SPELL_BY_RUNE, SPELL_ORDER, RUNE_IDS } from '../shared/spells.js';
import { World, createInputFrame, stepPlayerMovement, DEFAULT_RULES } from '../shared/sim.js';
import { PLAYER, DUMMY, MATCH } from '../shared/constants.js';
import { COLLIDERS } from '../shared/arena-layout.js';

let passed = 0, failed = 0;
const seenEvents = new Set();
const results = [];

function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function near(a, b, eps, msg) { if (!(Math.abs(a - b) <= eps)) throw new Error(`${msg || 'near'}: expected ${b} +-${eps}, got ${a}`); }

async function test(name, fn) {
  try { await fn(); passed++; results.push(`  ok   ${name}`); }
  catch (e) { failed++; results.push(`  FAIL ${name}\n       ${e.stack.split('\n').slice(0, 3).join('\n       ')}`); }
}

// ---- helpers ------------------------------------------------------------------------------------
function mkWorld(rules = {}) { return new World({ seed: 7, rules: { countdown: 0, ...rules } }); }

function place(w, p, x, z, yaw = 0) {
  p.x = x; p.y = 0; p.z = z; p.vx = p.vy = p.vz = 0; p.yaw = yaw; p.pitch = 0; p.onGround = true;
  w.setInput(p.id, { ...createInputFrame(), yaw, pitch: 0 });
}

// yaw that faces from a to b
const yawTo = (a, b) => Math.atan2(-(b.x - a.x), -(b.z - a.z));

function cast(w, p, spellId, ax, ay, az, extra = {}) {
  const f = createInputFrame();
  f.yaw = p.yaw; f.pitch = p.pitch;
  f.cast = { spellId, ax, ay, az, ...extra };
  w.setInput(p.id, f);
}
const castAt = (w, p, spellId, t, extra) => cast(w, p, spellId, t.x, t.y + PLAYER.CHEST, t.z, extra);

let log = [];
function run(w, secs, dt = 1 / 30) {
  const n = Math.round(secs / dt);
  for (let i = 0; i < n; i++) {
    w.step(dt);
    for (const ev of w.drainEvents()) { seenEvents.add(ev.type); log.push(ev); }
  }
}
const evs = (type) => log.filter((e) => e.type === type);
const clearLog = () => { log = []; };

function duel(rules) {
  const w = mkWorld(rules);
  const a = w.addPlayer({ id: 'a', name: 'A' });
  const b = w.addPlayer({ id: 'b', name: 'B' });
  place(w, a, 0, 5, 0);
  place(w, b, 0, -5, Math.PI);
  clearLog();
  return { w, a, b };
}

// ---- spell data ---------------------------------------------------------------------------------
await test('spell table matches the contract', () => {
  const expected = {
    fireball: ['circle', 0xff7a2a, true], heal: ['plus', 0x6dff9a, true], shield: ['line', 0x5ad8ff, true],
    icewall: ['zigzag', 0xaef4ff, false], lightning: ['lightning', 0xffe75a, false], blink: ['arrow', 0xc77dff, false],
    meteor: ['triangle', 0xff3b1f, false], lifedrain: ['spiral', 0xff2d6a, false], poisonnova: ['star', 0xa64dff, false],
    windpush: ['swirl', 0xd8fff4, false], mirror: ['v', 0xfff2b0, false],
  };
  assert(SPELLS.length === 11, 'eleven spells');
  for (const [id, [rune, color, starter]] of Object.entries(expected)) {
    const s = SPELL_BY_ID[id];
    assert(s, `spell ${id}`);
    assert(s.rune === rune && s.color === color && s.starter === starter, `${id} rune/color/starter`);
    assert(SPELL_BY_RUNE[rune] === s, `${id} by rune`);
    for (const k of ['name', 'color2', 'kind', 'manaCost', 'cooldown', 'camera', 'desc', 'hint']) assert(s[k] !== undefined, `${id}.${k}`);
    assert(s.manaCost > 0 && s.manaCost <= PLAYER.MAX_MANA && s.cooldown > 0, `${id} costs`);
  }
  assert(SPELL_BY_ID.poisonnova.color2 === 0xb6ff3a, 'poison accent lime');
  assert(SPELL_ORDER.join() === SPELLS.map((s) => s.id).join() && RUNE_IDS.length === 11, 'order + runes');
  const fb = SPELL_BY_ID.fireball;
  assert(fb.damage === 20 && fb.dot.type === 'burn' && fb.kind === 'projectile', 'fireball 20 + burn');
  assert(SPELL_BY_ID.heal.heal.amount === 30 && SPELL_BY_ID.heal.heal.duration === 1.5, 'heal 30/1.5s');
  assert(SPELL_BY_ID.shield.absorb === 40 && SPELL_BY_ID.shield.duration === 3, 'shield 40/3s');
  assert(Object.isFrozen(SPELLS) && Object.isFrozen(fb) && Object.isFrozen(fb.dot), 'frozen data');
});

await test('createInputFrame shape + default rules', () => {
  const f = createInputFrame();
  assert(JSON.stringify(f) === JSON.stringify({ seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, cast: null, fizzle: false }), 'frame');
  const w = new World({});
  for (const k of ['respawn', 'rounds', 'roundsToWin', 'teams', 'friendlyFire', 'infiniteMana', 'noCooldowns', 'countdown', 'keepHistory', 'timeScale']) {
    assert(k in w.rules && w.rules[k] === DEFAULT_RULES[k], `rule ${k}`);
  }
  assert(w.match.state === 'idle', 'idle');
});

// ---- movement -----------------------------------------------------------------------------------
await test('movement: forward is -Z at yaw 0, strafe right is +X, jump + gravity', () => {
  const w = mkWorld();
  const a = w.addPlayer({ id: 'a' });
  place(w, a, 0, 5, 0);
  w.setInput('a', { ...createInputFrame(), moveZ: 1 });
  run(w, 1);
  assert(a.z < 0 && Math.abs(a.x) < 1e-6, `moved forward to z=${a.z}`);
  near(Math.hypot(a.vx, a.vz), PLAYER.MOVE_SPEED, 0.01, 'top speed');
  place(w, a, 0, 5, 0);
  w.setInput('a', { ...createInputFrame(), moveX: 1 });
  run(w, 0.5);
  assert(a.x > 1.5, 'strafed right');
  place(w, a, 0, 5, 0);
  w.setInput('a', { ...createInputFrame(), jump: true });
  run(w, 0.2);
  assert(a.y > 0.5 && !a.onGround, 'airborne');
  run(w, 1);
  assert(a.y === 0 && a.onGround, 'landed');
});

await test('movement: colliders, arena edge and shared prediction function', () => {
  const w = mkWorld();
  const a = w.addPlayer({ id: 'a' });
  const pillar = COLLIDERS.find((c) => c.type === 'cyl' && c.r === 0.85);
  // walk straight at the pillar from 3 m away
  const yaw = Math.atan2(-(pillar.x - pillar.x * 1.25), -(pillar.z - pillar.z * 1.25));
  place(w, a, pillar.x * 1.25, pillar.z * 1.25, yaw);
  w.setInput('a', { ...createInputFrame(), moveZ: 1, yaw });
  run(w, 2);
  const d = Math.hypot(a.x - pillar.x, a.z - pillar.z);
  assert(d >= pillar.r + PLAYER.RADIUS - 1e-6, `stopped outside pillar (d=${d.toFixed(3)})`);
  // run off the edge of the world
  place(w, a, 0, 20, Math.PI);
  w.setInput('a', { ...createInputFrame(), moveZ: 1, yaw: Math.PI });
  run(w, 3);
  assert(Math.hypot(a.x, a.z) <= 23 - PLAYER.RADIUS + 1e-6, 'clamped to arena');
  // stepPlayerMovement standalone (client prediction) matches the world's movement
  const w2 = mkWorld();
  const p = w2.addPlayer({ id: 'p' });
  const q = { ...p };
  place(w2, p, 1, 2, 0.3);
  Object.assign(q, { x: 1, y: 0, z: 2, vx: 0, vy: 0, vz: 0, yaw: 0.3, onGround: true });
  const f = { ...createInputFrame(), moveX: 0.4, moveZ: 1, yaw: 0.3 };
  w2.setInput('p', f);
  for (let i = 0; i < 30; i++) { w2.step(1 / 30); stepPlayerMovement(q, f, 1 / 30, w2); }
  near(p.x, q.x, 1e-9, 'prediction x'); near(p.z, q.z, 1e-9, 'prediction z');
});

await test('countdown freezes movement and casting', () => {
  const w = new World({ rules: { rounds: true, countdown: 3 } });
  const a = w.addPlayer({ id: 'a' }); w.addPlayer({ id: 'b' });
  w.startMatch();
  assert(w.match.state === 'countdown', 'countdown');
  const x0 = a.x, z0 = a.z;
  w.setInput('a', { ...createInputFrame(), moveZ: 1, yaw: a.yaw });
  run(w, 1);
  near(Math.hypot(a.x - x0, a.z - z0), 0, 1e-9, 'frozen');
  assert(w.canCast('a', 'fireball').reason === 'state', 'cast blocked');
  run(w, 2.1);
  assert(w.match.state === 'fight', 'fight after countdown');
  run(w, 0.5);
  assert(Math.hypot(a.x - x0, a.z - z0) > 1, 'moves after countdown');
});

// ---- spells -------------------------------------------------------------------------------------
await test('fireball: 20 damage + burn DoT, projectile events, explode', () => {
  const { w, a, b } = duel();
  castAt(w, a, 'fireball', b);
  run(w, 0.6);
  assert(evs('cast').length === 1 && evs('proj').length === 1, 'cast + proj');
  const end = evs('projEnd')[0];
  assert(end && end.reason === 'hit' && end.targetId === 'b', 'projEnd hit');
  assert(evs('explode').length === 1, 'explode');
  const first = evs('damage')[0];
  assert(first.amount === 20 && first.targetId === 'b' && first.sourceId === 'a' && !first.dot, 'direct 20');
  assert(evs('status').some((e) => e.pid === 'b' && e.status === 'burn' && e.on), 'burn on');
  run(w, 3.5);
  near(b.hp, 100 - 20 - 12, 0.01, 'burn total 12');
  assert(evs('damage').some((e) => e.dot === 'burn'), 'burn ticks flagged');
  assert(evs('status').some((e) => e.status === 'burn' && !e.on), 'burn off');
  near(a.mana, 100, 0.01, 'mana regenerated');
  assert(a.stats.casts === 1 && a.stats.hits === 1 && Math.abs(a.stats.damage - 32) < 0.01, 'stats');
});

await test('fireball hits colliders and the floor', () => {
  const { w, a } = duel();
  cast(w, a, 'fireball', 0, 0, 2);
  run(w, 0.5);
  assert(evs('projEnd')[0].reason === 'floor', 'floor');
  clearLog();
  const pillar = COLLIDERS.find((c) => c.type === 'cyl' && c.r === 0.85 && c.h > 6);
  place(w, a, pillar.x * 0.8, pillar.z * 0.8, 0);
  a.yaw = yawTo(a, pillar);
  run(w, 2);
  cast(w, a, 'fireball', pillar.x, 1.5, pillar.z);
  run(w, 0.5);
  assert(evs('projEnd')[0].reason === 'collider', 'collider');
});

await test('heal: +30 HP over 1.5 s as HoT events', () => {
  const { w, a } = duel();
  a.hp = 40;
  cast(w, a, 'heal', a.x, 1, a.z - 5);
  run(w, 2);
  near(a.hp, 70, 0.01, 'healed 30');
  const heals = evs('heal');
  assert(heals.length >= 5 && heals.every((e) => e.hot && e.spellId === 'heal' && e.targetId === 'a'), 'hot ticks');
  assert(evs('status').filter((e) => e.status === 'regen').length === 2, 'regen on/off');
});

await test('shield: absorbs 40 for 3 s, blocks burn, breaks', () => {
  const { w, a, b } = duel();
  cast(w, b, 'shield', 0, 1, 0);
  run(w, 0.1);
  assert(evs('shieldUp')[0].absorb === 40 && b.shield === 40, 'shield up');
  castAt(w, a, 'fireball', b);
  run(w, 0.6);
  assert(b.hp === 100 && b.shield === 20, 'absorbed 20');
  assert(evs('projEnd')[0].reason === 'shield' && evs('shieldHit').length === 1, 'projEnd shield');
  assert(b.burnT === 0, 'no burn through full absorb');
  a.cooldowns.fireball = 0; a.gcd = 0;
  castAt(w, a, 'fireball', b);
  run(w, 0.6);
  assert(evs('shieldDown').some((e) => e.broken), 'broken');
  assert(b.shield === 0 && b.hp === 100, 'exactly absorbed');
  // expiry
  const d2 = duel();
  cast(d2.w, d2.b, 'shield', 0, 1, 0);
  run(d2.w, 3.2);
  assert(evs('shieldDown').some((e) => e.pid === 'b' && !e.broken) && d2.b.shield === 0, 'expired');
});

await test('icewall: blocks projectiles and movement, takes damage, expires', () => {
  const { w, a, b } = duel();
  cast(w, b, 'icewall', 0, 0, 0); // wall between the two at ~5 m in front of b
  run(w, 0.1);
  const up = evs('wallUp')[0];
  assert(up && w.walls.length === 1 && up.hw > 1, 'wall up');
  const wall = w.walls[0];
  near(wall.z, 0, 0.01, 'placed at aim');
  castAt(w, a, 'fireball', b);
  run(w, 0.6);
  assert(evs('projEnd')[0].reason === 'wall' && b.hp === 100, 'projectile blocked');
  assert(evs('wallHit').length === 1 && wall.hp === 40, 'wall damaged');
  // walk into it
  w.setInput('a', { ...createInputFrame(), moveZ: 1, yaw: 0 });
  run(w, 1.5);
  assert(a.z > wall.z + wall.hd + PLAYER.RADIUS - 1e-6, `movement blocked (z=${a.z.toFixed(2)})`);
  // lightning is blocked as well
  w.setInput('a', { ...createInputFrame(), yaw: 0 });
  a.gcd = 0;
  castAt(w, a, 'lightning', b);
  run(w, 0.1);
  assert(evs('lightning').at(-1).targetId === null && b.hp === 100, 'hitscan blocked');
  run(w, 6);
  assert(evs('wallDown').length === 1 && w.walls.length === 0, 'wall down');
});

await test('icewall breaks after enough damage', () => {
  const { w, a, b } = duel({ noCooldowns: true, infiniteMana: true });
  cast(w, b, 'icewall', 0, 0, 0);
  run(w, 0.1);
  for (let i = 0; i < 3; i++) { castAt(w, a, 'fireball', b); run(w, 0.6); }
  assert(evs('wallDown').some((e) => e.broken) && w.walls.length === 0, 'broken');
});

await test('lightning: hitscan damage + slow', () => {
  const { w, a, b } = duel();
  castAt(w, a, 'lightning', b);
  run(w, 1 / 30);
  const ev = evs('lightning')[0];
  assert(ev && ev.targetId === 'b', 'lightning event targets b');
  assert(b.hp === 100 - SPELL_BY_ID.lightning.damage, 'damage');
  assert(b.slowT > 0 && b.slowFactor === SPELL_BY_ID.lightning.slow.factor, 'slowed');
  w.setInput('b', { ...createInputFrame(), moveZ: 1, yaw: Math.PI });
  run(w, 0.5);
  near(Math.hypot(b.vx, b.vz), PLAYER.MOVE_SPEED * SPELL_BY_ID.lightning.slow.factor, 0.01, 'slowed speed');
  run(w, 2);
  assert(b.slowT === 0 && evs('status').some((e) => e.status === 'slow' && !e.on), 'slow expires');
});

await test('blink: ~9 m along aim, clamped by colliders and walls', () => {
  const { w, a } = duel();
  cast(w, a, 'blink', 0, 1, -20);
  run(w, 1 / 30);
  const ev = evs('blink')[0];
  assert(ev && ev.fz === 5, 'blink event');
  near(a.z, 5 - 9, 0.21, 'blinked 9 m');
  // blink toward a pillar stops in front of it
  const pillar = COLLIDERS.find((c) => c.type === 'cyl' && c.r === 0.85 && c.h > 6);
  const w2 = mkWorld();
  const p = w2.addPlayer({ id: 'p' });
  place(w2, p, pillar.x * 0.75, pillar.z * 0.75, 0);
  p.yaw = yawTo(p, pillar);
  cast(w2, p, 'blink', pillar.x, 1, pillar.z);
  run(w2, 1 / 30);
  const d = Math.hypot(p.x - pillar.x, p.z - pillar.z);
  assert(d >= pillar.r + PLAYER.RADIUS - 0.03 && d < pillar.r + PLAYER.RADIUS + 0.3, `stopped at pillar (d=${d.toFixed(2)})`);
  // blink toward the arena edge is clamped
  const w3 = mkWorld();
  const e = w3.addPlayer({ id: 'e' });
  place(w3, e, 0, -16, 0);
  cast(w3, e, 'blink', 0, 1, -40);
  run(w3, 1 / 30);
  assert(Math.hypot(e.x, e.z) <= 23 - PLAYER.RADIUS + 1e-6, 'clamped by edge');
});

await test('meteor: warning zone, delayed AoE impact with falloff and knockback', () => {
  const { w, a, b } = duel();
  cast(w, a, 'meteor', b.x, 0, b.z);
  run(w, 0.1);
  const warn = evs('meteorWarn')[0];
  assert(warn && warn.delay === SPELL_BY_ID.meteor.delay && w.zones[0].kind === 'meteor', 'warned');
  assert(b.hp === 100, 'no damage before delay');
  run(w, 1.4);
  assert(evs('meteorImpact').length === 1 && evs('explode').some((e) => e.spellId === 'meteor'), 'impact');
  near(b.hp, 100 - SPELL_BY_ID.meteor.damage, 0.01, 'full damage at centre');
  assert(evs('knockback').some((e) => e.pid === 'b'), 'knockback');
  assert(w.zones.length === 0, 'zone cleared');
  // edge falloff
  const d2 = duel();
  cast(d2.w, d2.a, 'meteor', 0, 0, -5 + SPELL_BY_ID.meteor.aoeRadius);
  run(d2.w, 1.5);
  assert(d2.b.hp < 100 && d2.b.hp > 100 - SPELL_BY_ID.meteor.damage, `falloff (${d2.b.hp.toFixed(1)})`);
});

await test('life drain: channelled beam damages target and heals caster', () => {
  const { w, a, b } = duel();
  a.hp = 50;
  castAt(w, a, 'lifedrain', b);
  run(w, 0.1);
  const start = evs('beamStart')[0];
  assert(start && start.targetId === 'b' && a.channel && w.beams.length === 1, 'beam started');
  run(w, 2.6);
  const sp = SPELL_BY_ID.lifedrain;
  near(100 - b.hp, sp.dps * sp.duration, 0.6, 'drained');
  near(a.hp - 50, (100 - b.hp) * sp.healFrac, 0.5, 'healed caster');
  assert(evs('beamEnd').length === 1 && !a.channel && w.beams.length === 0, 'ended');
  assert(evs('damage').every((e) => e.dot === 'drain'), 'drain dot flag');
});

await test('life drain breaks on line-of-sight loss and when the caster casts again', () => {
  const { w, a, b } = duel({ noCooldowns: true });
  castAt(w, a, 'lifedrain', b);
  run(w, 0.3);
  a.gcd = 0;
  cast(w, a, 'shield', 0, 1, 0);
  run(w, 0.1);
  assert(evs('beamEnd').length === 1 && !a.channel, 'interrupted by casting');
  const hpAfter = b.hp;
  run(w, 1);
  assert(b.hp === hpAfter, 'no more drain');
});

await test('poison nova: radial burst, poison DoT and lingering cloud', () => {
  const { w, a, b } = duel();
  place(w, b, 0, 1, Math.PI);
  const c = w.addPlayer({ id: 'c' });
  place(w, c, 0, -10, 0); // outside the radius
  cast(w, a, 'poisonnova', 0, 1, 0);
  run(w, 0.1);
  assert(evs('nova')[0].r === SPELL_BY_ID.poisonnova.aoeRadius, 'nova event');
  assert(b.hp === 90 && b.poisonT > 0 && c.hp === 100, 'b hit, c not');
  assert(w.zones.some((z) => z.kind === 'poison'), 'cloud zone');
  run(w, 4.5);
  assert(b.hp < 90 - 15, `poison ticked (${b.hp.toFixed(1)})`);
  assert(evs('damage').some((e) => e.dot === 'poison'), 'poison dot flag');
  run(w, 1);
  assert(!w.zones.some((z) => z.kind === 'poison'), 'cloud dissipates');
});

await test('wind push: cone knockback and projectile deflection', () => {
  const { w, a, b } = duel();
  place(w, b, 0, 1, Math.PI);
  castAt(w, a, 'windpush', b);
  run(w, 0.05);
  assert(evs('gust').length === 1, 'gust');
  const kb = evs('knockback').find((e) => e.pid === 'b');
  assert(kb && kb.vz < -5 && kb.vy > 0, 'pushed away');
  run(w, 1);
  assert(b.z < -3, `flew back (z=${b.z.toFixed(2)})`);
  assert(b.hp === 100 - SPELL_BY_ID.windpush.damage, 'chip damage');
  // deflect an incoming fireball
  const d2 = duel();
  castAt(d2.w, d2.b, 'fireball', d2.a);
  run(d2.w, 0.1);
  castAt(d2.w, d2.a, 'windpush', d2.b);
  run(d2.w, 0.05);
  const end = evs('projEnd').find((e) => e.reason === 'deflect');
  assert(end, 'deflected');
  const np = d2.w.projectiles.find((p) => p.ownerId === 'a' && p.reflected);
  assert(np && np.vz < 0, 'new projectile owned by pusher heading away');
  run(d2.w, 1);
  assert(d2.a.hp === 100, 'pusher unharmed');
  assert(d2.b.hp < 100 - SPELL_BY_ID.windpush.damage, 'deflected fireball hit the caster');
});

await test('mirror: reflects projectiles and lightning back to their owner', () => {
  const { w, a, b } = duel();
  cast(w, b, 'mirror', 0, 1, 0);
  run(w, 0.05);
  assert(evs('reflectUp').length === 1 && b.reflectT > 0, 'reflect up');
  castAt(w, a, 'fireball', b);
  run(w, 1);
  assert(evs('projEnd').some((e) => e.reason === 'reflect' && e.targetId === 'b'), 'projEnd reflect');
  assert(evs('reflect').some((e) => e.pid === 'b'), 'reflect event');
  assert(b.hp === 100 && a.hp < 100, 'owner took the hit');
  a.gcd = 0;
  const hp = a.hp;
  castAt(w, a, 'lightning', b);
  run(w, 0.05);
  assert(a.hp < hp && b.hp === 100, 'lightning reflected');
  run(w, 1.5);
  assert(evs('reflectDown').length === 1 && b.reflectT === 0, 'reflect down');
});

// ---- validation ---------------------------------------------------------------------------------
await test('server-side validation: mana, cooldown, gcd, dead, unknown', () => {
  const { w, a, b } = duel();
  assert(w.canCast('a', 'nope').reason === 'unknown', 'unknown');
  a.mana = 5;
  castAt(w, a, 'fireball', b);
  run(w, 1 / 30);
  assert(evs('castFail')[0].reason === 'mana' && evs('proj').length === 0, 'mana rejected');
  near(a.mana, 5 + PLAYER.MANA_REGEN / 30, 1e-6, 'mana untouched');
  a.mana = 100;
  castAt(w, a, 'fireball', b);
  run(w, 1 / 30);
  castAt(w, a, 'heal', b);
  run(w, 1 / 30);
  assert(evs('castFail').at(-1).reason === 'gcd', 'gcd rejected');
  run(w, 0.4);
  castAt(w, a, 'fireball', b);
  run(w, 1 / 30);
  assert(evs('castFail').at(-1).reason === 'cooldown', 'cooldown rejected');
  assert(evs('proj').length === 1, 'only one fireball');
  b.hp = 1;
  run(w, 1);
  castAt(w, b, 'fireball', a);
  run(w, 1 / 30);
  assert(evs('castFail').at(-1).reason === 'dead', 'dead rejected');
  cast(w, a, 'notaspell', 0, 0, 0);
  run(w, 1 / 30);
  assert(evs('castFail').at(-1).reason === 'unknown', 'unknown rejected');
});

await test('rules: infiniteMana, noCooldowns, fizzle cost', () => {
  const { w, a, b } = duel({ infiniteMana: true, noCooldowns: true });
  for (let i = 0; i < 4; i++) { castAt(w, a, 'meteor', b); run(w, 0.4); }
  assert(evs('meteorWarn').length === 4 && a.mana === 100, 'spam allowed');
  const d2 = duel();
  d2.w.setInput('a', { ...createInputFrame(), fizzle: true });
  run(d2.w, 1 / 30);
  assert(evs('fizzle').length === 1, 'fizzle event');
  near(d2.a.mana, 100 - PLAYER.FIZZLE_MANA + PLAYER.MANA_REGEN / 60, 1e-6, "fizzle cost (regen of the second substep only)");
});

await test('timeScale slows the simulation', () => {
  const w = mkWorld({ timeScale: 0.5 });
  w.step(1);
  near(w.time, 0.25, 1e-9, 'one step simulates at most 0.25 s');
  const w2 = mkWorld({ timeScale: 0.45 });
  for (let i = 0; i < 10; i++) w2.step(0.02);
  near(w2.time, 0.09, 1e-9, 'scaled time');
});

// ---- match flow ---------------------------------------------------------------------------------
await test('rounds: best of 3 with round events, resets and match winner', () => {
  const w = mkWorld({ rounds: true, countdown: 1 });
  const a = w.addPlayer({ id: 'a' });
  const b = w.addPlayer({ id: 'b' });
  w.startMatch();
  clearLog();
  for (let round = 1; round <= 2; round++) {
    run(w, 1.1);
    assert(w.match.state === 'fight' && w.match.round === round, `round ${round} fight`);
    place(w, a, 0, 5, 0); place(w, b, 0, -5, Math.PI); // spawns 0/5 have a pillar on the line of fire
    b.hp = 5;
    a.yaw = yawTo(a, b);
    castAt(w, a, 'lightning', b);
    run(w, 0.1);
    assert(!b.alive && evs('death').some((e) => e.pid === 'b' && e.killerId === 'a'), 'b died');
    if (round === 1) {
      assert(w.match.state === 'roundEnd' && w.match.wins.a === 1, 'round end');
      run(w, MATCH.ROUND_END_DELAY + 0.1);
      assert(w.match.state === 'countdown' && w.match.round === 2 && b.alive && b.hp === 100, 'next round reset');
    }
  }
  assert(w.match.state === 'matchEnd' && w.match.winner === 'a' && w.match.wins.a === 2, 'match end');
  const states = evs('round').map((e) => e.state);
  assert(states.join() === 'countdown,fight,roundEnd,countdown,fight,matchEnd', `round sequence ${states}`);
  assert(evs('respawn').some((e) => e.pid === 'b'), 'respawn on reset');
  assert(a.stats.kills === 2 && b.stats.deaths === 2, 'kill stats');
  assert(w.canCast('a', 'fireball').reason === 'state', 'no casting after match end');
});

await test('rounds: dummies do not count, draws give no win', () => {
  const w = mkWorld({ rounds: true });
  const a = w.addPlayer({ id: 'a' });
  const b = w.addPlayer({ id: 'b' });
  w.addPlayer({ id: 'd', kind: 'dummy', spawn: { x: 0, z: 0, yaw: 0 }, dummy: { behavior: 'static' } });
  w.startMatch();
  run(w, 0.1);
  clearLog();
  // both wizards die in the same tick -> draw
  a.hp = 1; b.hp = 1;
  a.burnT = 1; a.burnDps = 50; b.burnT = 1; b.burnDps = 50;
  run(w, 0.3);
  assert(w.match.state === 'roundEnd' && w.match.winner === null && Object.keys(w.match.wins).length === 0, 'draw');
});

await test('teams + friendly fire', () => {
  const w = mkWorld({ teams: true });
  const a = w.addPlayer({ id: 'a', team: 0 });
  const b = w.addPlayer({ id: 'b', team: 0 });
  const c = w.addPlayer({ id: 'c', team: 1 });
  place(w, a, 0, 6, 0); place(w, b, 0, 0, 0); place(w, c, 0, -6, Math.PI);
  clearLog();
  castAt(w, a, 'fireball', c);
  run(w, 1);
  assert(b.hp === 100 && c.hp < 100, 'projectile passed through ally');
  w.rules.friendlyFire = true;
  a.cooldowns.fireball = 0;
  castAt(w, a, 'fireball', b);
  run(w, 1);
  assert(b.hp < 100, 'friendly fire hurts');
  assert(!w.areEnemies(a, b) && w.areEnemies(a, c), 'areEnemies');
});

await test('respawn rule', () => {
  const { w, a, b } = duel({ respawn: true });
  b.hp = 1;
  castAt(w, a, 'lightning', b);
  run(w, 0.1);
  assert(!b.alive && b.respawnT > 0, 'dead, waiting');
  run(w, PLAYER.RESPAWN_TIME + 0.1);
  assert(b.alive && b.hp === 100 && evs('respawn').some((e) => e.pid === 'b'), 'respawned');
  const da = Math.hypot(b.x - a.x, b.z - a.z);
  assert(da > 10, `respawned away from the enemy (${da.toFixed(1)} m)`);
});

// ---- dummies ------------------------------------------------------------------------------------
await test('dummies: attacker fires scaled fireballs, shielding raises shield, moving strafes, respawn', () => {
  const w = mkWorld();
  const a = w.addPlayer({ id: 'a' });
  place(w, a, 0, 8, 0);
  const att = w.addPlayer({ id: 'att', kind: 'dummy', spawn: { x: 0, z: 0, yaw: Math.PI }, dummy: { behavior: 'attacker', damageScale: 0.5, fireInterval: 1 } });
  assert(att.maxHp === DUMMY.MAX_HP && att.kind === 'dummy', 'dummy hp');
  run(w, 1.6);
  const dmg = evs('damage').find((e) => e.targetId === 'a' && !e.dot);
  assert(dmg && dmg.amount === 10 && dmg.sourceId === 'att', 'practice fireball 10 dmg');
  w.removePlayer('att');
  assert(!w.hasPlayer('att'), 'removed');
  clearLog();
  const sh = w.addPlayer({ id: 'sh', kind: 'dummy', spawn: { x: 0, z: -2, yaw: 0 }, dummy: { behavior: 'shielding' } });
  a.cooldowns.fireball = 0;
  castAt(w, a, 'fireball', sh);
  run(w, 0.6);
  assert(evs('shieldUp').some((e) => e.pid === 'sh'), 'shield raised');
  assert(sh.hp === sh.maxHp, 'shield absorbed');
  w.removePlayer('sh');
  const mv = w.addPlayer({ id: 'mv', kind: 'dummy', spawn: { x: -2, z: -3, yaw: 0 }, dummy: { behavior: 'moving' } });
  run(w, 1.5);
  assert(Math.abs(mv.x + 2) > 1, 'moving dummy strafed');
  mv.hp = 1;
  a.cooldowns.lightning = 0; a.gcd = 0;
  a.yaw = yawTo(a, mv);
  castAt(w, a, 'lightning', mv);
  run(w, 0.1);
  assert(!mv.alive, 'dummy died');
  run(w, DUMMY.RESPAWN_TIME + 0.1);
  assert(mv.alive && mv.hp === mv.maxHp, 'dummy respawned');
});

// ---- queries ------------------------------------------------------------------------------------
await test('raycast: floor, collider, player, wall, ignoreId; staffOrigin/eyePos', () => {
  const { w, a, b } = duel();
  const out = {};
  w.raycast(0, 1.6, 5, 0, -1, 0, 60, 'a', out);
  assert(out.hit && out.kind === 'floor' && Math.abs(out.dist - 1.6) < 1e-9, 'floor');
  w.raycast(0, 1.2, 5, 0, 0, -1, 60, 'a', out);
  assert(out.kind === 'player' && out.playerId === 'b' && Math.abs(out.dist - (10 - PLAYER.RADIUS)) < 1e-6, 'player');
  w.raycast(0, 1.2, 5, 0, 0, -1, 60, 'b', out);
  assert(out.playerId === 'a' || out.dist === 0, 'ignore id honoured');
  const pillar = COLLIDERS.find((c) => c.type === 'cyl' && c.h > 6);
  const dx = pillar.x, dz = pillar.z, l = Math.hypot(dx, dz);
  w.raycast(0, 2, 0, dx / l, 0, dz / l, 60, null, out);
  assert(out.kind === 'collider' && Math.abs(out.dist - (l - pillar.r)) < 1e-6, 'collider');
  w.raycast(0, 50, 0, 0, 1, 0, 30, null, out);
  assert(!out.hit && out.kind === 'none' && out.dist === 30, 'miss');
  const e = w.eyePos(a, {});
  assert(e.y === PLAYER.EYE, 'eye');
  const s = w.staffOrigin(a, {});
  near(s.x, a.x + PLAYER.STAFF_OFFSET.x, 1e-9, 'staff right'); near(s.z, a.z - PLAYER.STAFF_OFFSET.z, 1e-9, 'staff fwd');
  near(s.y, PLAYER.EYE + PLAYER.STAFF_OFFSET.y, 1e-9, 'staff up');
  cast(w, b, 'icewall', 0, 0, 0);
  run(w, 0.05);
  w.raycast(0, 1.2, 5, 0, 0, -1, 60, 'a', out);
  assert(out.kind === 'wall', 'wall');
});

await test('lag compensation: rewound lightning hits where the target was', () => {
  const { w, a, b } = duel({ keepHistory: true });
  place(w, b, 0, -2, Math.PI); // clear lane (the diagonal cover wall sits near z = -5)
  w.setInput('b', { ...createInputFrame(), moveX: 1, yaw: Math.PI });
  for (let i = 0; i < 30; i++) w.step(1 / 30);
  w.drainEvents();
  // the shooter saw b 0.2 s ago
  const old = { x: b.x - b.vx * 0.2, z: b.z };
  assert(Math.abs(old.x - b.x) > 1, 'target moved meaningfully');
  a.yaw = yawTo(a, old);
  cast(w, a, 'lightning', old.x, 1.2, old.z, { rewind: 0.2 });
  w.step(1 / 30);
  const lev = w.drainEvents().find((e) => e.type === 'lightning');
  assert(lev && lev.targetId === 'b', 'rewound hit');
  const w2 = duel({ keepHistory: false });
  place(w2.w, w2.b, 0, -2, Math.PI);
  w2.w.setInput('b', { ...createInputFrame(), moveX: 1, yaw: Math.PI });
  for (let i = 0; i < 30; i++) w2.w.step(1 / 30);
  const o2 = { x: w2.b.x - w2.b.vx * 0.2, z: w2.b.z };
  cast(w2.w, w2.a, 'lightning', o2.x, 1.2, o2.z, { rewind: 0.2 });
  w2.w.step(1 / 30);
  assert(w2.w.drainEvents().find((e) => e.type === 'lightning').targetId === null, 'no rewind without history');
});

// ---- serialization --------------------------------------------------------------------------------
await test('serialization: JSON round-trip and deterministic continuation', () => {
  const w = mkWorld({ rounds: true });
  const a = w.addPlayer({ id: 'a', name: 'Alice', colorIndex: 1 });
  const b = w.addPlayer({ id: 'b', name: 'Bob', colorIndex: 2 });
  w.addPlayer({ id: 'd', kind: 'dummy', spawn: { x: 3, z: 3, yaw: 0 }, dummy: { behavior: 'attacker', fireInterval: 0.7 } });
  w.startMatch();
  place(w, a, 0, 5, 0); place(w, b, 0, -5, Math.PI);
  castAt(w, a, 'fireball', b);
  cast(w, b, 'icewall', 0, 0, 0);
  run(w, 0.4);
  castAt(w, a, 'lifedrain', b);
  cast(w, b, 'meteor', a.x, 0, a.z);
  run(w, 0.3);
  const s = w.getState();
  assert(s.projectiles.length + s.walls.length + s.zones.length + s.beams.length >= 3, 'rich state');
  const json = JSON.stringify(s);
  const w2 = new World({ seed: 99 });
  w2.setState(JSON.parse(json));
  assert(JSON.stringify(w2.getState()) === json, 'round-trip identical');
  const fa = { ...createInputFrame(), moveX: 1, yaw: a.yaw };
  for (let i = 0; i < 90; i++) {
    w.setInput('a', fa); w2.setInput('a', fa);
    w.step(1 / 30); w2.step(1 / 30);
  }
  const e1 = w.drainEvents().map((e) => e.type).join(), e2 = w2.drainEvents().map((e) => e.type).join();
  assert(JSON.stringify(w.getState()) === JSON.stringify(w2.getState()), 'deterministic continuation');
  assert(e1.length > 0 && e1.slice(-2000) === e2.slice(-2000), 'same events');
  // mirroring keeps object identity of existing players and drops removed ones
  const keep = w2.players.get('a');
  const s3 = w.getState();
  s3.players = s3.players.filter((p) => p.id !== 'd');
  w2.setState(s3);
  assert(w2.players.get('a') === keep && !w2.hasPlayer('d'), 'identity + removal');
});

await test('every contract sim event type was exercised', () => {
  const all = ['cast', 'castFail', 'fizzle', 'proj', 'projEnd', 'explode', 'damage', 'heal', 'shieldUp', 'shieldHit', 'shieldDown',
    'reflectUp', 'reflect', 'reflectDown', 'status', 'blink', 'wallUp', 'wallHit', 'wallDown', 'meteorWarn', 'meteorImpact',
    'lightning', 'beamStart', 'beamEnd', 'nova', 'gust', 'knockback', 'death', 'respawn', 'round'];
  const missing = all.filter((t) => !seenEvents.has(t));
  assert(missing.length === 0, `missing: ${missing.join(', ')}`);
});

// ---- benchmark ----------------------------------------------------------------------------------
function benchmark() {
  const w = new World({ seed: 3, rules: { respawn: true, keepHistory: true, countdown: 0 } });
  const ids = [];
  for (let i = 0; i < 10; i++) ids.push(w.addPlayer({ id: 'p' + i }).id);
  w.startMatch();
  const order = ['fireball', 'lightning', 'fireball', 'poisonnova', 'fireball', 'meteor', 'windpush', 'lifedrain', 'icewall', 'shield', 'heal'];
  const f = createInputFrame();
  f.cast = { spellId: '', ax: 0, ay: 0, az: 0 };
  const ticks = 30 * 60;
  let castN = 0;
  const t0 = performance.now();
  for (let t = 0; t < ticks; t++) {
    for (let i = 0; i < ids.length; i++) {
      const p = w.players.get(ids[i]);
      const q = w.players.get(ids[(i + 1 + (t >> 6)) % ids.length]);
      f.moveX = Math.sin(t * 0.05 + i); f.moveZ = Math.cos(t * 0.031 + i * 2);
      f.yaw = Math.atan2(-(q.x - p.x), -(q.z - p.z));
      f.jump = (t + i) % 47 === 0;
      const castNow = (t + i * 3) % 12 === 0;
      if (castNow) {
        f.cast.spellId = order[castN++ % order.length];
        f.cast.ax = q.x; f.cast.ay = q.y + 1.15; f.cast.az = q.z;
      }
      const c = f.cast;
      if (!castNow) f.cast = null;
      w.setInput(p.id, f);
      f.cast = c;
    }
    w.step(1 / 30);
    w.drainEvents();
  }
  const ms = (performance.now() - t0) / ticks;
  return { ms, ticks };
}

const bench = benchmark();

console.log(results.join('\n'));
console.log(`\nsim tests: ${passed} passed, ${failed} failed`);
console.log(`benchmark: 10 players, scripted casts every 0.4 s, 30 Hz -> ${bench.ms.toFixed(3)} ms/tick (${bench.ticks} ticks, World.step only)`);
if (failed) process.exit(1);
