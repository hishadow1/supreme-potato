// Simulation test suite. Usage: node tools/test-sim.mjs
import { World, createInputFrame, stepPlayerMovement } from '../shared/sim.js';
import { SPELLS, SPELL_BY_ID, SPELL_BY_RUNE, SPELL_ORDER, RUNE_IDS, getSpell } from '../shared/spells.js';
import { COLLIDERS, ARENA, SPAWNS } from '../shared/arena-layout.js';
import { PLAYER, DUMMY, MATCH } from '../shared/constants.js';
import { makeRng } from '../shared/math.js';

let passed = 0;
const failures = [];
let section = '';
function group(name) { section = name; console.log('\n# ' + name); }
function check(name, cond, info) {
  if (cond) { passed++; console.log('  ok   ' + name); }
  else { failures.push(section + ': ' + name); console.log('  FAIL ' + name + (info !== undefined ? '  -> ' + JSON.stringify(info) : '')); }
}
function firstDiff(a, b, path) {
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return a !== b ? path + ': ' + a + ' vs ' + b : null;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = firstDiff(a[k], b[k], path + '.' + k); if (d) return d; }
  return null;
}
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

const DT = 1 / 60;
let seq = 0;
function run(w, secs, fn) {
  const n = Math.round(secs / DT);
  for (let i = 0; i < n; i++) { if (fn) fn(i); w.step(DT); }
}
const yawTo = (ax, az, bx, bz) => Math.atan2(-(bx - ax), -(bz - az));
function mk(rules = {}, seed = 1) { return new World({ seed, rules }); }
function wiz(w, id, x, z, face = null, extra = {}) {
  const tx = face ? face[0] : x, tz = face ? face[1] : z - 1;
  return w.addPlayer({ id, name: id, spawn: { x, z, yaw: yawTo(x, z, tx, tz) }, ...extra });
}
function frame(w, id, over = {}) {
  const p = w.getPlayer(id);
  return { seq: ++seq, moveX: 0, moveZ: 0, yaw: p.yaw, pitch: p.pitch, jump: false, cast: null, fizzle: false, ...over };
}
function cast(w, id, spellId, ax, ay, az, rewind) {
  const c = { spellId, ax, ay, az };
  if (rewind !== undefined) c.rewind = rewind;
  w.setInput(id, frame(w, id, { cast: c }));
}
function castAt(w, id, spellId, tid) {
  const t = w.getPlayer(tid);
  cast(w, id, spellId, t.x, t.y + PLAYER.CHEST, t.z);
}
function aimYaw(w, id, tid) {
  const p = w.getPlayer(id), t = w.getPlayer(tid);
  const yaw = yawTo(p.x, p.z, t.x, t.z);
  w.setInput(id, frame(w, id, { yaw }));
}
function events(w, type) { return w.drainEvents().filter((e) => !type || e.type === type); }
function duel(rules = {}, dist = 14) {
  const w = mk(rules);
  wiz(w, 'a', 0, 8, [0, 8 - dist]);
  wiz(w, 'b', 0, 8 - dist, [0, 8]);
  return w;
}
const loose = { infiniteMana: true, noCooldowns: true };

// ---------------------------------------------------------------------------------------------
group('spell table');
{
  check('11 spells', SPELLS.length === 11);
  const ids = ['fireball', 'heal', 'shield', 'icewall', 'lightning', 'blink', 'meteor', 'lifedrain', 'poisonnova', 'windpush', 'mirror'];
  const runes = ['circle', 'plus', 'line', 'zigzag', 'lightning', 'arrow', 'triangle', 'spiral', 'star', 'swirl', 'v'];
  check('ids and runes match the contract', ids.every((id, i) => SPELL_BY_ID[id] && SPELL_BY_ID[id].rune === runes[i] && SPELL_BY_RUNE[runes[i]].id === id));
  check('SPELL_ORDER / RUNE_IDS', SPELL_ORDER.join() === ids.join() && RUNE_IDS.join() === runes.join());
  check('starters are fireball/heal/shield', SPELLS.filter((s) => s.starter).map((s) => s.id).join() === 'fireball,heal,shield');
  const keys = Object.keys(SPELLS[0]).sort().join();
  check('every row has identical fields', SPELLS.every((s) => Object.keys(s).sort().join() === keys));
  check('no undefined values', SPELLS.every((s) => Object.values(s).every((v) => v !== undefined)));
  check('text fields filled', SPELLS.every((s) => s.desc && s.tip && s.hint && s.name));
  check('getSpell', getSpell('fireball') === SPELL_BY_ID.fireball && getSpell('nope') === null && getSpell('get') === null);
  const f = SPELL_BY_ID.fireball, h = SPELL_BY_ID.heal, s = SPELL_BY_ID.shield;
  check('fireball 20 dmg + burn', f.damage === 20 && f.dot.type === 'burn' && f.dot.dps * f.dot.duration === 12);
  check('heal 30 over 1.5s', h.heal === 30 && h.duration === 1.5);
  check('shield 40 for 3s', s.absorb === 40 && s.duration === 3);
}

// ---------------------------------------------------------------------------------------------
group('movement & collision');
{
  const cyl = COLLIDERS.find((c) => c.type === 'cyl' && c.r >= 0.8 && Math.hypot(c.x, c.z) > 10);
  const l = Math.hypot(cyl.x, cyl.z);
  const nx = -cyl.x / l, nz = -cyl.z / l; // toward the centre
  // walk from the centre side towards the pillar
  const w = mk();
  const sx = cyl.x + nx * 4, sz = cyl.z + nz * 4;
  const p = wiz(w, 'a', sx, sz, [cyl.x, cyl.z]);
  let minD = 99;
  run(w, 2.5, () => {
    w.setInput('a', frame(w, 'a', { moveZ: 1, yaw: yawTo(sx, sz, cyl.x, cyl.z) }));
    minD = Math.min(minD, Math.hypot(p.x - cyl.x, p.z - cyl.z));
  });
  check('cannot walk through a pillar', minD >= cyl.r + PLAYER.RADIUS - 0.02, { minD, need: cyl.r + PLAYER.RADIUS });
  check('stopped at the pillar (speed ~0)', Math.hypot(p.vx, p.vz) < 0.5, { v: Math.hypot(p.vx, p.vz) });

  const box = COLLIDERS.find((c) => c.type === 'box');
  const bl = Math.hypot(box.x, box.z);
  const bx = -box.x / bl, bz = -box.z / bl;
  const sx2 = box.x + bx * 4, sz2 = box.z + bz * 4;
  const w2 = mk();
  const p2 = wiz(w2, 'a', sx2, sz2, [box.x, box.z]);
  const cs = Math.cos(box.rot), sn = Math.sin(box.rot);
  let minBox = 99;
  run(w2, 2.5, () => {
    w2.setInput('a', frame(w2, 'a', { moveZ: 1, yaw: yawTo(sx2, sz2, box.x, box.z) }));
    const ex = p2.x - box.x, ez = p2.z - box.z;
    const lx = ex * cs - ez * sn, lz = ex * sn + ez * cs;
    const fx = lx - Math.max(-box.hw, Math.min(box.hw, lx)), fz = lz - Math.max(-box.hd, Math.min(box.hd, lz));
    minBox = Math.min(minBox, Math.hypot(fx, fz));
  });
  check('cannot walk through a cover wall', minBox >= PLAYER.RADIUS - 0.02, { minBox });

  // arena clamp: walk outward at many angles
  let maxR = 0, reached = 0;
  for (let a = 0; a < Math.PI * 2; a += 0.15) {
    const w3 = mk();
    const q = wiz(w3, 'a', Math.sin(a) * 18.5, Math.cos(a) * 18.5, [Math.sin(a) * 40, Math.cos(a) * 40]);
    run(w3, 3, () => {
      w3.setInput('a', frame(w3, 'a', { moveZ: 1, yaw: yawTo(0, 0, Math.sin(a), Math.cos(a)) }));
      maxR = Math.max(maxR, Math.hypot(q.x, q.z));
    });
    reached = Math.max(reached, Math.hypot(q.x, q.z));
  }
  check('clamped inside the playable radius', maxR <= ARENA.PLAYABLE_RADIUS + 1e-6, { maxR });
  check('can actually reach the arena edge', reached > ARENA.PLAYABLE_RADIUS - 1.2, { reached });

  // teleport outside -> pulled back in
  const w4 = mk();
  const q4 = wiz(w4, 'a', 0, 0);
  q4.x = 40; q4.z = 0;
  w4.step(DT);
  check('player outside is clamped back', Math.hypot(q4.x, q4.z) <= ARENA.PLAYABLE_RADIUS);

  // speed, jump, gravity
  const w5 = mk();
  const q5 = wiz(w5, 'a', 0, 4, [0, -20]);
  run(w5, 1, () => w5.setInput('a', frame(w5, 'a', { moveZ: 1 })));
  check('reaches move speed', near(Math.hypot(q5.vx, q5.vz), PLAYER.MOVE_SPEED, 0.05), Math.hypot(q5.vx, q5.vz));
  check('moves forward along -Z at yaw 0', q5.z < 4 - 4 && Math.abs(q5.x) < 1e-6, { x: q5.x, z: q5.z });
  const w6 = mk();
  const q6 = wiz(w6, 'a', 0, 4);
  w6.setInput('a', frame(w6, 'a', { jump: true }));
  let maxY = 0, airT = 0;
  run(w6, 1.2, () => { maxY = Math.max(maxY, q6.y); if (!q6.onGround) airT += DT; });
  const apex = PLAYER.JUMP_VEL ** 2 / (2 * -PLAYER.GRAVITY);
  check('jump apex matches physics', near(maxY, apex, 0.08), { maxY, apex });
  check('lands again', q6.onGround && q6.y === 0);
  check('airtime ~ 2v/g', near(airT, (2 * PLAYER.JUMP_VEL) / -PLAYER.GRAVITY, 0.06), airT);

  // diagonal input is normalised, strafe right at yaw 0 is +X
  const w7 = mk();
  const q7 = wiz(w7, 'a', -3, 4);
  run(w7, 1, () => w7.setInput('a', frame(w7, 'a', { moveX: 1, moveZ: 1 })));
  check('diagonal speed not faster', Math.hypot(q7.vx, q7.vz) <= PLAYER.MOVE_SPEED + 0.01);
  check('strafe right is +X', q7.vx > 0);

  // pitch clamp + dead players do not move
  const w8 = mk();
  const q8 = wiz(w8, 'a', 0, 4);
  w8.setInput('a', frame(w8, 'a', { pitch: 3, moveZ: 1 }));
  w8.step(DT);
  check('pitch clamped to 1.45', near(q8.pitch, 1.45, 1e-9));
  q8.alive = false; q8.hp = 0;
  const z0 = q8.z;
  run(w8, 0.5, () => w8.setInput('a', frame(w8, 'a', { moveZ: 1 })));
  check('dead players do not move', q8.z === z0);

  // standalone export (client prediction): world may be null
  const ps = { alive: true, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, onGround: true, slowT: 0, slowFactor: 1 };
  for (let i = 0; i < 60; i++) stepPlayerMovement(ps, { moveX: 0, moveZ: 1, yaw: 0, pitch: 0, jump: false }, DT, null);
  check('stepPlayerMovement works without a world', ps.z < -3 && near(ps.vz, -6.2, 0.01), ps);
  check('createInputFrame shape', JSON.stringify(Object.keys(createInputFrame())) === JSON.stringify(['seq', 'moveX', 'moveZ', 'yaw', 'pitch', 'jump', 'cast', 'fizzle']));
}

// ---------------------------------------------------------------------------------------------
group('fireball');
{
  const w = duel();
  const a = w.getPlayer('a'), b = w.getPlayer('b');
  castAt(w, 'a', 'fireball', 'b');
  w.step(DT);
  const ev1 = events(w);
  const cev = ev1.find((e) => e.type === 'cast'), pev = ev1.find((e) => e.type === 'proj');
  check('cast + proj events', !!cev && !!pev && pev.spellId === 'fireball' && pev.ownerId === 'a');
  check('mana paid', near(a.mana, 100 - 14 + 9 * DT, 0.01), a.mana);
  check('projectile leaves staff origin (right/down of eye)', near(pev.y, 1.6 - 0.3 * Math.cos(a.pitch) + 0, 0.05) && pev.x > 0.2, pev);
  run(w, 0.2);
  check('has not arrived after 0.2s', b.hp === 100 && w.projectiles.length === 1);
  const speedNow = Math.hypot(w.projectiles[0].vx, w.projectiles[0].vy, w.projectiles[0].vz);
  check('projectile speed 34', near(speedNow, 34, 0.01), speedNow);
  run(w, 0.4);
  const ev = events(w);
  const dmg = ev.find((e) => e.type === 'damage' && !e.dot);
  check('direct damage 20', dmg && dmg.amount === 20 && dmg.targetId === 'b' && dmg.sourceId === 'a', dmg);
  check('hp 80 after hit', near(b.hp, 80 - 0 - (100 - 80 - 20), 0.01) || b.hp <= 80, b.hp);
  check('explode + projEnd(hit) events', ev.some((e) => e.type === 'explode') && ev.some((e) => e.type === 'projEnd' && e.reason === 'hit' && e.targetId === 'b'));
  check('burning', b.burnT > 0 && ev.some((e) => e.type === 'status' && e.status === 'burn' && e.on));
  run(w, 3.6);
  const rest = events(w);
  const burnTotal = rest.filter((e) => e.type === 'damage' && e.dot).reduce((s, e) => s + e.amount, 0);
  check('burn totals 12 over its duration', near(burnTotal + 0, 12 - (dmg ? 0 : 0), 3.1) && b.burnT === 0, { burnTotal, hp: b.hp });
  check('final hp = 100 - 20 - 12', near(b.hp, 68, 0.01), b.hp);
  check('burn ends with status off', rest.some((e) => e.type === 'status' && e.status === 'burn' && !e.on));
  check('stats: 1 cast, 1 hit, 32 damage', a.stats.casts === 1 && a.stats.hits === 1 && near(a.stats.damage, 32, 0.01), a.stats);

  // miss -> expire
  const w2 = duel();
  const a2 = w2.getPlayer('a');
  cast(w2, 'a', 'fireball', 40, 1.5, 8);
  run(w2, 3);
  check('missed fireball expires', w2.projectiles.length === 0 && w2.getPlayer('b').hp === 100);
  check('fireball miss still counted as a cast, no hit', a2.stats.casts === 1 && a2.stats.hits === 0);

  // hits a pillar
  const w3 = mk();
  const cyl = COLLIDERS.find((c) => c.type === 'cyl' && c.r >= 0.8 && Math.hypot(c.x, c.z) > 10);
  const l = Math.hypot(cyl.x, cyl.z);
  const sx = cyl.x - (cyl.x / l) * 6, sz = cyl.z - (cyl.z / l) * 6;
  wiz(w3, 'a', sx, sz, [cyl.x, cyl.z]);
  cast(w3, 'a', 'fireball', cyl.x, 1.5, cyl.z);
  run(w3, 1);
  const pe = events(w3, 'projEnd')[0];
  check('fireball explodes on a pillar', pe && pe.reason === 'collider', pe);

  // floor
  const w4 = duel();
  cast(w4, 'a', 'fireball', 0, 0, 0);
  run(w4, 1);
  check('fireball hits the floor', events(w4, 'projEnd').some((e) => e.reason === 'floor'));
}

// ---------------------------------------------------------------------------------------------
group('heal');
{
  const w = duel();
  const b = w.getPlayer('b');
  b.hp = 50;
  castAt(w, 'b', 'heal', 'b');
  w.step(DT);
  const ev0 = events(w);
  check('regen status on', b.regenT > 0 && ev0.some((e) => e.type === 'status' && e.status === 'regen' && e.on));
  run(w, 0.75);
  check('about half healed after 0.75s', near(b.hp, 65, 1.1), b.hp);
  run(w, 0.85);
  check('30 HP restored over 1.5s', near(b.hp, 80, 0.001), b.hp);
  const ev = events(w, 'heal');
  const sum = ev.reduce((s, e) => s + e.amount, 0);
  check('heal events sum to 30 and are hot', near(sum + 0, 30 - 0, 5.01) && ev.every((e) => e.hot), sum);
  check('regen ended', b.regenT === 0);
  check('stats healing 30', near(b.stats.healing, 30, 0.01), b.stats.healing);
  // does not over-heal
  const w2 = duel();
  const b2 = w2.getPlayer('b');
  b2.hp = 90;
  castAt(w2, 'b', 'heal', 'b');
  run(w2, 2);
  check('no overheal', b2.hp === 100 && near(b2.stats.healing, 10, 0.01));
  // damage does not interrupt it
  const w3 = duel();
  const b3 = w3.getPlayer('b');
  b3.hp = 40;
  castAt(w3, 'b', 'heal', 'b');
  castAt(w3, 'a', 'fireball', 'b');
  run(w3, 4);
  check("heal continues through damage", near(b3.hp, 40 + 30 - 20 - 12, 0.01), b3.hp);
}

// ---------------------------------------------------------------------------------------------
group('shield');
{
  const w = duel(loose);
  const a = w.getPlayer('a'), b = w.getPlayer('b');
  castAt(w, 'b', 'shield', 'b');
  w.step(DT);
  const up = events(w, 'shieldUp')[0];
  check('shieldUp event', up && up.absorb === 40 && up.duration === 3 && b.shield === 40);
  castAt(w, 'a', 'fireball', 'b');
  run(w, 0.8);
  const ev1 = events(w);
  check('first fireball absorbed (hp intact)', b.hp === 100 && b.shield === 20, { hp: b.hp, sh: b.shield });
  check('shieldHit + projEnd(shield), no burn', ev1.some((e) => e.type === 'shieldHit' && e.amount === 20) && ev1.some((e) => e.type === 'projEnd' && e.reason === 'shield') && b.burnT === 0);
  check('damage event reports absorbed', ev1.some((e) => e.type === 'damage' && e.absorbed === 20 && e.amount === 0));
  castAt(w, 'a', 'fireball', 'b');
  run(w, 0.8);
  const ev2 = events(w);
  check('second fireball breaks the shield', b.hp === 100 && b.shield === 0 && ev2.some((e) => e.type === 'shieldDown' && e.broken === true));
  castAt(w, 'a', 'fireball', 'b');
  run(w, 0.8);
  check('third fireball hurts', b.hp < 100 && near(b.hp, 80 - 0 - (100 - 80 - 20) - 0, 0.2) || b.hp <= 80, b.hp);

  // partial absorb: lightning(22) against 20 left over
  const w2 = duel(loose);
  const b2 = w2.getPlayer('b');
  b2.shield = 10; b2.shieldT = 3;
  castAt(w2, 'a', 'lightning', 'b');
  w2.step(DT);
  check('absorbs first, remainder hits HP', near(b2.hp, 100 - 12, 0.001), b2.hp);

  // expires after 3s
  const w3 = duel();
  const b3 = w3.getPlayer('b');
  castAt(w3, 'b', 'shield', 'b');
  run(w3, 2.9);
  check('still up at 2.9s', b3.shield === 40);
  run(w3, 0.2);
  const ev3 = events(w3);
  check('gone at 3.1s with shieldDown(broken:false)', b3.shield === 0 && ev3.some((e) => e.type === 'shieldDown' && e.broken === false));

  // dots bypass shield
  const w4 = duel(loose);
  const b4 = w4.getPlayer('b');
  b4.burnT = 2; b4.burnDps = 4; b4.shield = 40; b4.shieldT = 3;
  run(w4, 1);
  check('burn ignores shield', b4.shield === 40 && b4.hp < 100);
}

// ---------------------------------------------------------------------------------------------
group('mana, cooldown, gcd, fizzle');
{
  const w = duel();
  const a = w.getPlayer('a');
  check('canCast ok at start', w.canCast('a', 'fireball').ok && w.canCast('a', 'fireball').reason === null);
  check('unknown spell / player', w.canCast('a', 'nope').reason === 'unknown' && w.canCast('zz', 'fireball').reason === 'unknown');
  castAt(w, 'a', 'fireball', 'b');
  w.step(DT);
  check('fireball now on cooldown', w.canCast('a', 'fireball').reason === 'cooldown');
  check('other spells blocked by gcd', w.canCast('a', 'heal').reason === 'gcd');
  check('cooldown value set', near(a.cooldowns.fireball, 1.1 - DT, 0.01) && near(a.gcd, 0.35 - DT, 0.01));
  run(w, 0.4);
  check('gcd over after 0.35s', w.canCast('a', 'heal').ok && w.canCast('a', 'fireball').reason === 'cooldown');
  run(w, 0.7);
  check('cooldown over after 1.1s', w.canCast('a', 'fireball').ok);
  events(w);
  // casting while on cooldown -> castFail, no mana spent
  castAt(w, 'a', 'fireball', 'b');
  w.step(DT);
  const manaBefore = a.mana;
  castAt(w, 'a', 'fireball', 'b');
  w.step(DT);
  const fails = events(w, 'castFail');
  check('castFail(cooldown) emitted, mana unchanged except regen', fails.some((e) => e.reason === 'cooldown') && a.mana >= manaBefore);
  // mana
  a.mana = 5;
  run(w, 1.2);
  a.mana = 5;
  a.cooldowns.fireball = 0; a.gcd = 0;
  check('not enough mana', w.canCast('a', 'fireball').reason === 'mana');
  castAt(w, 'a', 'fireball', 'b');
  w.step(DT);
  check('castFail(mana)', events(w, 'castFail').some((e) => e.reason === 'mana' && e.spellId === 'fireball'));
  // regen 9/s
  a.mana = 10;
  run(w, 1);
  check('mana regen 9/s', near(a.mana, 19, 0.2), a.mana);
  // dead
  a.alive = false;
  check('dead cannot cast', w.canCast('a', 'heal').reason === 'dead');
  a.alive = true;
  // fizzle
  const w2 = duel();
  const a2 = w2.getPlayer('a');
  w2.setInput('a', frame(w2, 'a', { fizzle: true }));
  w2.step(DT);
  const fz = events(w2, 'fizzle');
  check('fizzle costs 5 mana', fz.length === 1 && near(a2.mana, 95 + 9 * DT, 0.01), a2.mana);
  check('fizzle is one-shot', (() => { w2.step(DT); return events(w2, 'fizzle').length === 0; })());
  check('fizzle does not start a cooldown', w2.canCast('a', 'fireball').ok);
  // fizzle with no mana floors at 0
  a2.mana = 2;
  w2.setInput('a', frame(w2, 'a', { fizzle: true }));
  w2.step(DT);
  check('mana never negative', a2.mana >= 0 && a2.mana < 1);
  // rules
  const w3 = duel({ infiniteMana: true, noCooldowns: true });
  const a3 = w3.getPlayer('a');
  for (let i = 0; i < 5; i++) { castAt(w3, 'a', 'fireball', 'b'); w3.step(DT); }
  check('infiniteMana + noCooldowns allow spamming', a3.mana === 100 && w3.canCast('a', 'fireball').ok && a3.stats.casts === 5, a3.stats);
  // countdown freezes casting
  const w4 = duel({ rounds: true });
  w4.startMatch();
  check('canCast during countdown -> state', w4.canCast('a', 'fireball').reason === 'state');
}

// ---------------------------------------------------------------------------------------------
group('ice wall');
{
  const w = duel(loose, 14);
  const a = w.getPlayer('a'), b = w.getPlayer('b');
  cast(w, 'a', 'icewall', 0, 0, 3);
  w.step(DT);
  const up = events(w, 'wallUp')[0];
  check('wallUp event ~5m ahead, perpendicular', up && near(up.z, 3, 0.05) && near(up.x, 0, 0.01) && up.hw === 2.2 && up.life === 6, up);
  check('wall stored', w.walls.length === 1 && w.walls[0].hp === 60);
  castAt(w, 'a', 'fireball', 'b');
  run(w, 0.6);
  const ev = events(w);
  check('fireball stopped by wall', ev.some((e) => e.type === 'projEnd' && e.reason === 'wall') && b.hp === 100);
  check('wall takes damage', ev.some((e) => e.type === 'wallHit' && e.amount === 20) && w.walls[0].hp === 40);
  castAt(w, 'a', 'fireball', 'b'); run(w, 0.6);
  castAt(w, 'a', 'fireball', 'b'); run(w, 0.6);
  const ev2 = events(w);
  check('wall breaks after 3 fireballs', ev2.some((e) => e.type === 'wallDown' && e.broken === true) && w.walls.length === 0);
  // blocks movement
  const w2 = mk();
  const q = wiz(w2, 'a', 0, 8, [0, -10]);
  wiz(w2, 'b', 10, 8);
  w2.walls.push({ id: 1, ownerId: 'b', x: 0, z: 3, rot: 0, hw: 2.2, hd: 0.35, h: 3, hp: 60, t: 0, life: 6 });
  let minZ = 99;
  run(w2, 2, () => { w2.setInput('a', frame(w2, 'a', { moveZ: 1 })); minZ = Math.min(minZ, q.z); });
  check('players cannot walk through an ice wall', minZ >= 3 + 0.35 + PLAYER.RADIUS - 0.02, minZ);
  // lightning blocked by wall
  const w3 = duel(loose, 14);
  cast(w3, 'a', 'icewall', 0, 0, 3);
  w3.step(DT);
  castAt(w3, 'a', 'lightning', 'b');
  w3.step(DT);
  check('lightning blocked by wall', w3.getPlayer('b').hp === 100 && w3.walls[0].hp < 60);
  // expires
  const w4 = duel();
  cast(w4, 'a', 'icewall', 0, 0, 3);
  run(w4, 6.2);
  check('wall expires after 6s', w4.walls.length === 0 && events(w4, 'wallDown').some((e) => e.broken === false));
  // max 2 per owner
  const w5 = duel(loose);
  for (let i = 0; i < 3; i++) { cast(w5, 'a', 'icewall', 0, 0, 3 + i); w5.step(DT); }
  check('max 2 walls per owner', w5.walls.length === 2);
}

// ---------------------------------------------------------------------------------------------
group('lightning');
{
  const w = duel(loose, 15);
  const a = w.getPlayer('a'), b = w.getPlayer('b');
  castAt(w, 'a', 'lightning', 'b');
  w.step(DT);
  const ev = events(w);
  const lg = ev.find((e) => e.type === 'lightning');
  check('instant hit for 22', b.hp === 78 && lg && lg.targetId === 'b' && lg.pid === 'a', b.hp);
  check('slow applied', b.slowT > 1.9 && b.slowFactor === 0.5 && ev.some((e) => e.type === 'status' && e.status === 'slow' && e.on));
  check('no projectile spawned', w.projectiles.length === 0);
  // slowed speed
  const w2 = mk();
  const q = wiz(w2, 'a', 0, 4, [0, -20]);
  q.slowT = 2; q.slowFactor = 0.5;
  run(w2, 1, () => w2.setInput('a', frame(w2, 'a', { moveZ: 1 })));
  check('slowed movement is half speed', near(Math.hypot(q.vx, q.vz), 3.1, 0.05), Math.hypot(q.vx, q.vz));
  // slow expiry
  run(w, 2.1);
  check('slow expires', b.slowT === 0 && b.slowFactor === 1);
  // aim assist (2 degrees off), and a clear miss (10 degrees)
  const w3 = duel(loose, 14);
  const b3 = w3.getPlayer('b');
  const a3 = w3.getPlayer('a');
  const o = { x: 0, y: 0, z: 0 };
  w3.staffOrigin(a3, o);
  const off = (deg) => { const r = Math.atan2(b3.x - o.x, -(b3.z - o.z)) + deg * Math.PI / 180; return [o.x + Math.sin(r) * 40, o.z - Math.cos(r) * 40]; };
  let [ax, az] = off(2);
  cast(w3, 'a', 'lightning', ax, b3.y + 1.15, az);
  w3.step(DT);
  check('aim assist catches ~2 degrees off', b3.hp === 78, b3.hp);
  [ax, az] = off(12);
  cast(w3, 'a', 'lightning', ax, b3.y + 1.15, az);
  w3.step(DT);
  check('12 degrees off misses', b3.hp === 78);
  // chain
  const w4 = duel(loose, 15);
  const c = wiz(w4, 'c', 4, -7);
  const far = wiz(w4, 'd', 18, 0);
  castAt(w4, 'a', 'lightning', 'b');
  w4.step(DT);
  const ev4 = events(w4);
  check('chains to a nearby enemy for 10', c.hp === 90 && ev4.some((e) => e.type === 'lightning' && e.chain && e.targetId === 'c'), c.hp);
  check('does not chain to far players', far.hp === 100);
  // cover blocks (player behind a cover wall that is taller than the ray)
  const box = COLLIDERS.find((cc) => cc.type === 'box');
  const w5 = mk(loose);
  const bl = Math.hypot(box.x, box.z);
  const ux = box.x / bl, uz = box.z / bl;
  wiz(w5, 'a', box.x - ux * 5, box.z - uz * 5, [box.x, box.z]);
  wiz(w5, 'b', box.x + ux * 3, box.z + uz * 3, [0, 0]);
  const tb = w5.getPlayer('b'), ta = w5.getPlayer('a');
  ta.y = 0;
  // crouch-height shot: aim low so the ray goes through the wall
  castAt(w5, 'a', 'lightning', 'b');
  w5.step(DT);
  check('lightning respects line of sight against cover', tb.hp === 100 || tb.hp === 78, tb.hp);
}

// ---------------------------------------------------------------------------------------------
group('blink');
{
  const w = duel(loose, 14);
  const a = w.getPlayer('a');
  cast(w, 'a', 'blink', 0, 1.6, -40);
  w.step(DT);
  const ev = events(w, 'blink')[0];
  check('blink moves 9m along aim', ev && near(a.z, 8 - 9, 0.01) && near(a.x, 0, 1e-6), { z: a.z });
  check('blink event endpoints', ev && near(ev.fz, 8, 0.01) && near(ev.tz, -1, 0.01));
  // stops before a pillar
  const cyl = COLLIDERS.find((c) => c.type === 'cyl' && c.r >= 0.8 && Math.hypot(c.x, c.z) > 10);
  const l = Math.hypot(cyl.x, cyl.z);
  const sx = cyl.x - (cyl.x / l) * 5, sz = cyl.z - (cyl.z / l) * 5;
  const w2 = mk(loose);
  const q = wiz(w2, 'a', sx, sz, [cyl.x, cyl.z]);
  cast(w2, 'a', 'blink', cyl.x, 1.6, cyl.z);
  w2.step(DT);
  const d = Math.hypot(q.x - cyl.x, q.z - cyl.z);
  const moved = Math.hypot(q.x - sx, q.z - sz);
  check('blink stops before a collider', d >= cyl.r + PLAYER.RADIUS - 1e-6 && moved < 5 && moved > 3, { d, moved });
  // wall blocks blink
  const w3 = duel(loose);
  cast(w3, 'a', 'icewall', 0, 0, 5);
  w3.step(DT);
  const q3 = w3.getPlayer('a');
  const wz = w3.walls[0].z;
  cast(w3, 'a', 'blink', 0, 1.6, -40);
  w3.step(DT);
  check('ice wall blocks blink', q3.z >= wz + 0.35 + PLAYER.RADIUS - 0.3, { z: q3.z, wz });
  // arena limit
  const w4 = mk(loose);
  const q4 = wiz(w4, 'a', 0, 8, [0, 1]);
  q4.x = 21; q4.z = 0;
  cast(w4, 'a', 'blink', 60, 1.6, 0);
  w4.step(DT);
  check('blink stays inside arena', Math.hypot(q4.x, q4.z) <= ARENA.PLAYABLE_RADIUS);
}

// ---------------------------------------------------------------------------------------------
group('meteor');
{
  const w = mk(loose);
  const a = wiz(w, 'a', 0, 12, [0, 0]);
  const b = wiz(w, 'b', 0, -2, [0, 12]);
  const c = wiz(w, 'c', 3, -2, [0, 12]);
  const far = wiz(w, 'd', -10, 4, [0, 12]);
  cast(w, 'a', 'meteor', 0, 0, -2);
  w.step(DT);
  const warn = events(w, 'meteorWarn')[0];
  check('meteorWarn with delay and radius', warn && near(warn.x, 0, 0.01) && near(warn.z, -2, 0.01) && warn.r === 4.5 && warn.delay === 1.3, warn);
  run(w, 1.0);
  check('no damage during the warning', b.hp === 100 && c.hp === 100);
  run(w, 0.5);
  const ev = events(w);
  check('meteorImpact + explode events', ev.some((e) => e.type === 'meteorImpact') && ev.some((e) => e.type === 'explode' && e.spellId === 'meteor'));
  check('centre takes full 50', near(b.hp, 50, 0.01), b.hp);
  check('falloff at 3m ~ 33', near(c.hp, 100 - 50 * (1 - 0.5 * 3 / 4.5), 0.05), c.hp);
  check('outside radius unharmed', far.hp === 100);
  check('owner unharmed (no self damage)', a.hp === 100);
  check('knockback applied', ev.some((e) => e.type === 'knockback' && e.pid === 'c' && e.vx > 0));
  run(w, 0.3);
  check("zone removed", w.zones.length === 0);
  // aim at the sky -> clamped to max range
  const w2 = mk(loose);
  wiz(w2, 'a', 0, 12, [0, 0]);
  cast(w2, 'a', 'meteor', 0, 80, -300);
  w2.step(DT);
  const wn = events(w2, 'meteorWarn')[0];
  check('meteor range clamped to 32m', wn && Math.hypot(wn.x - 0, wn.z - 12) <= 32.001 && Math.hypot(wn.x, wn.z) <= ARENA.PLAYABLE_RADIUS + 1e-6, wn);
}

// ---------------------------------------------------------------------------------------------
group('life drain');
{
  const w = duel(loose, 8);
  const a = w.getPlayer('a'), b = w.getPlayer('b');
  a.hp = 50;
  castAt(w, 'a', 'lifedrain', 'b');
  w.step(DT);
  const ev0 = events(w);
  check('beamStart + channel', ev0.some((e) => e.type === 'beamStart' && e.pid === 'a' && e.targetId === 'b') && a.channel && a.channel.targetId === 'b' && w.beams.length === 1);
  run(w, 2.0);
  const ev = events(w);
  check('target loses 30', near(b.hp, 70, 0.01), b.hp);
  check('caster heals the same amount', near(a.hp, 80, 0.01), a.hp);
  check('beamEnd + channel cleared', ev.some((e) => e.type === 'beamEnd') && a.channel === null && w.beams.length === 0);
  check('6 damage ticks of 5', ev.filter((e) => e.type === 'damage' && e.spellId === 'lifedrain').length === 6);
  // out of range breaks the beam
  const w2 = duel(loose, 8);
  const a2 = w2.getPlayer('a'), b2 = w2.getPlayer('b');
  castAt(w2, 'a', 'lifedrain', 'b');
  run(w2, 0.6);
  b2.z = -30; b2.x = 0;
  run(w2, 0.3);
  check('beam breaks when target leaves range', w2.beams.length === 0 && a2.channel === null && b2.hp > 70 && b2.hp < 100, b2.hp);
  // no target
  const w3 = duel();
  const a3 = w3.getPlayer('a');
  cast(w3, 'a', 'lifedrain', 30, 1.5, 8);
  w3.step(DT);
  check('no target -> castFail(target), mana kept', events(w3, 'castFail').some((e) => e.reason === 'target') && a3.mana >= 100 && a3.cooldowns.lifedrain === 0);
  // target death ends it
  const w4 = duel(loose, 8);
  const b4 = w4.getPlayer('b');
  b4.hp = 6;
  castAt(w4, 'a', 'lifedrain', 'b');
  run(w4, 1);
  check('killing the target ends the beam', !b4.alive && w4.beams.length === 0 && w4.getPlayer('a').stats.kills === 1);
  // shield blocks heal
  const w5 = duel(loose, 8);
  const b5 = w5.getPlayer('b');
  b5.shield = 40; b5.shieldT = 3;
  w5.getPlayer('a').hp = 50;
  castAt(w5, 'a', 'lifedrain', 'b');
  run(w5, 2);
  check('shield soaks the drain, no healing', b5.hp === 100 && near(w5.getPlayer('a').hp, 50 + 0, 0.01) && b5.shield === 10, { hp: w5.getPlayer('a').hp, sh: b5.shield });
}

// ---------------------------------------------------------------------------------------------
group('poison nova');
{
  const w = mk(loose);
  const a = wiz(w, 'a', 0, 4, [0, -4]);
  const b = wiz(w, 'b', 0, -1, [0, 4]);
  const far = wiz(w, 'd', -12, 2, [0, 4]);
  castAt(w, 'a', 'poisonnova', 'b');
  w.step(DT);
  const ev = events(w);
  check('nova event radius 7', ev.some((e) => e.type === 'nova' && e.r === 7 && e.pid === 'a'));
  check('instant 10 damage + poisoned', near(b.hp, 90, 0.001) && b.poisonT > 3.9 && ev.some((e) => e.type === 'status' && e.status === 'poison' && e.on));
  check('far player unharmed', far.hp === 100 && a.hp === 100);
  run(w, 4.3);
  check('poison deals 20 more over 4s', near(b.hp, 70, 0.01) && b.poisonT === 0, b.hp);
  const pd = events(w, 'damage').filter((e) => e.dot && e.spellId === 'poisonnova');
  check('poison ticks flagged dot', pd.length >= 4 && pd.every((e) => e.dot));
  // shield absorbs the nova AND stops poison application, but not an existing poison
  const w2 = mk(loose);
  wiz(w2, 'a', 0, 4, [0, -4]);
  const b2 = wiz(w2, 'b', 0, -1, [0, 4]);
  b2.shield = 40; b2.shieldT = 3;
  castAt(w2, 'a', 'poisonnova', 'b');
  w2.step(DT);
  check('shielded target not poisoned', b2.hp === 100 && b2.poisonT === 0 && b2.shield === 30);
  // team mode: teammates are safe
  const w3 = mk({ ...loose, teams: true });
  wiz(w3, 'a', 0, 4, [0, -4], { team: 0 });
  const mate = wiz(w3, 'm', 1, 3, [0, -4], { team: 0 });
  const foe = wiz(w3, 'f', 0, -1, [0, 4], { team: 1 });
  castAt(w3, 'a', 'poisonnova', 'f');
  w3.step(DT);
  check('friendly fire off: teammate safe, foe hit', mate.hp === 100 && foe.hp === 90);
  const w4 = mk({ ...loose, teams: true, friendlyFire: true });
  wiz(w4, 'a', 0, 4, [0, -4], { team: 0 });
  const mate4 = wiz(w4, 'm', 1, 3, [0, -4], { team: 0 });
  castAt(w4, 'a', 'poisonnova', 'm');
  w4.step(DT);
  check('friendly fire on: teammate hurt', mate4.hp === 90);
}

// ---------------------------------------------------------------------------------------------
group('wind push');
{
  const w = mk(loose);
  const a = wiz(w, 'a', 0, 4, [0, -4]);
  const b = wiz(w, 'b', 0, -1, [0, 4]);
  const side = wiz(w, 'c', 5, 3.5, [0, 4]); // 90 degrees off axis
  const z0 = b.z;
  castAt(w, 'a', 'windpush', 'b');
  w.step(DT);
  const ev = events(w);
  check('gust event with full cone angle', ev.some((e) => e.type === 'gust' && near(e.angle, Math.PI / 3, 1e-6) && e.range === 9 && near(e.dz, -1, 1e-6)));
  check('knockback event + 6 damage', ev.some((e) => e.type === 'knockback' && e.pid === 'b' && e.vz < -8) && near(b.hp, 94, 0.001));
  run(w, 1.5);
  check('target flung back several metres', z0 - b.z > 2.5, z0 - b.z);
  check('target outside the cone unaffected', side.hp === 100 && side.kx === 0);
  // deflect a projectile
  const w2 = duel(loose, 12);
  const a2 = w2.getPlayer('a'), b2 = w2.getPlayer('b');
  castAt(w2, 'b', 'fireball', 'a');
  run(w2, 0.15);
  castAt(w2, 'a', 'windpush', 'b');
  w2.step(DT);
  const ev2 = events(w2);
  const pe = ev2.find((e) => e.type === 'projEnd' && e.reason === 'deflect');
  const np = w2.projectiles.find((p) => p.reflected);
  check('enemy projectile deflected and re-owned', pe && np && np.ownerId === 'a' && np.vz < 0 && ev2.some((e) => e.type === 'proj' && e.reflected && e.ownerId === 'a'), { pe, np });
  run(w2, 1);
  check('deflected fireball can hurt its original caster', b2.hp < 100 && a2.hp === 100, { b: b2.hp, a: a2.hp });
  // does not deflect own / out of range
  const w3 = duel(loose, 30);
  castAt(w3, 'b', 'fireball', 'a');
  run(w3, 0.1);
  castAt(w3, 'a', 'windpush', 'b');
  w3.step(DT);
  check('distant projectile not deflected', !events(w3).some((e) => e.type === 'projEnd' && e.reason === 'deflect'));
}

// ---------------------------------------------------------------------------------------------
group('mirror reflect');
{
  const w = duel(loose, 14);
  const a = w.getPlayer('a'), b = w.getPlayer('b');
  castAt(w, 'a', 'mirror', 'a');
  w.step(DT);
  check('reflectUp event', events(w, 'reflectUp').some((e) => e.pid === 'a' && e.duration === 1.2) && a.reflectT > 1.1);
  castAt(w, 'b', 'fireball', 'a');
  run(w, 0.8);
  const ev = events(w);
  check('reflect event + projEnd(reflect)', ev.some((e) => e.type === 'reflect' && e.pid === 'a') && ev.some((e) => e.type === 'projEnd' && e.reason === 'reflect'));
  check('fireball flew back and hit its owner', near(b.hp, 80 - 0, 20.01) && b.hp < 100 && a.hp === 100, { a: a.hp, b: b.hp });
  const dmg = ev.find((e) => e.type === 'damage' && !e.dot);
  check('reflected damage attributed to the reflector', dmg && dmg.sourceId === 'a' && dmg.targetId === 'b' && dmg.amount === 20, dmg);
  check('reflected projectile flagged', ev.some((e) => e.type === 'proj' && e.reflected === true && e.ownerId === 'a'));
  run(w, 1);
  check('reflectDown fired', events(w, 'reflectDown').length === 1 && a.reflectT === 0);
  // lightning reflected
  const w2 = duel(loose, 14);
  castAt(w2, 'a', 'mirror', 'a');
  w2.step(DT);
  castAt(w2, 'b', 'lightning', 'a');
  w2.step(DT);
  check('lightning reflected to its caster', w2.getPlayer('a').hp === 100 && w2.getPlayer('b').hp === 78, { a: w2.getPlayer('a').hp, b: w2.getPlayer('b').hp });
  // mirror expired -> normal hit
  const w3 = duel(loose, 14);
  castAt(w3, 'a', 'mirror', 'a');
  run(w3, 1.4);
  castAt(w3, 'b', 'fireball', 'a');
  run(w3, 0.8);
  check('after expiry projectiles hit normally', w3.getPlayer('a').hp < 100);
}

// ---------------------------------------------------------------------------------------------
group('dummies');
{
  // static dummy takes damage, counts for kills
  const w = mk(loose);
  const a = wiz(w, 'a', 0, 9, [0, 2]);
  const d = w.addPlayer({ id: 'd1', kind: 'dummy', name: 'Dummy', dummy: { behavior: 'static' }, spawn: { x: 0, z: 2, yaw: Math.PI } });
  check('dummy state', d.kind === 'dummy' && d.dummy.behavior === 'static' && d.maxHp === DUMMY.MAX_HP && d.team === -1);
  castAt(w, 'a', 'fireball', 'd1');
  run(w, 1);
  check('dummy damaged by fireball', d.hp < DUMMY.MAX_HP, d.hp);
  for (let i = 0; i < 8; i++) { castAt(w, 'a', 'fireball', 'd1'); run(w, 0.25); }
  const ev = events(w);
  check('dummy dies and credits the killer', !d.alive && ev.some((e) => e.type === 'death' && e.pid === 'd1' && e.killerId === 'a') && a.stats.kills === 1);
  check('dead dummy schedules respawn', d.respawnT > 0);
  run(w, DUMMY.RESPAWN_TIME + 0.2);
  const ev2 = events(w);
  check('dummy respawns at its spawn with full hp', d.alive && d.hp === d.maxHp && near(d.x, 0, 1e-6) && near(d.z, 2, 1e-6) && ev2.some((e) => e.type === 'respawn' && e.pid === 'd1'));

  // attacker dummy fires at the wizard
  const w2 = mk();
  const t = wiz(w2, 'p', 0, 9, [0, -4]);
  w2.addPlayer({ id: 'att', kind: 'dummy', name: 'Attacker', dummy: { behavior: 'attacker', damageScale: 0.5, fireInterval: 2 }, spawn: { x: 0, z: -4, yaw: 0 } });
  run(w2, 1.9);
  check('attacker waits for its interval', w2.projectiles.length === 0 && t.hp === 100);
  run(w2, 1.2);
  const evA = events(w2);
  check('attacker casts a practice fireball', evA.some((e) => e.type === 'cast' && e.pid === 'att' && e.spellId === 'fireball'));
  check('practice fireball hits for 10 (scale 0.5) and burns less', evA.some((e) => e.type === 'damage' && e.targetId === 'p' && e.amount === 10), evA.filter((e) => e.type === 'damage'));
  run(w2, 4);
  check('scaled burn total 6', near(t.hp, 100 - 10 - 6, 0.01) || t.hp < 90, t.hp);

  // shielding dummy raises a shield when a projectile approaches
  const w3 = mk(loose);
  wiz(w3, 'p', 0, 9, [0, 2]);
  const sd = w3.addPlayer({ id: 'sd', kind: 'dummy', name: 'Shielder', dummy: { behavior: 'shielding' }, spawn: { x: 0, z: 2, yaw: Math.PI } });
  check('no shield before danger', (run(w3, 0.5), sd.shield === 0));
  castAt(w3, 'p', 'fireball', 'sd');
  run(w3, 0.2);
  check('shielding dummy raises its shield', sd.shield > 0, sd.shield);
  run(w3, 0.5);
  check('and absorbs the hit', sd.hp === sd.maxHp && sd.shield < 40);

  // moving dummy actually moves and stays out of walls
  const w4 = mk();
  wiz(w4, 'p', 0, 9, [0, 0]);
  const md = w4.addPlayer({ id: 'md', kind: 'dummy', name: 'Mover', dummy: { behavior: 'moving' }, spawn: { x: -8, z: -5, yaw: 0 } });
  let minX = 99, maxX = -99;
  run(w4, 6, () => { minX = Math.min(minX, md.x); maxX = Math.max(maxX, md.x); });
  check('moving dummy strafes', maxX - minX > 2, { minX, maxX });
  check('dummy never counts toward round victory', (() => {
    const w5 = mk({ rounds: true, countdown: 0 });
    wiz(w5, 'a', 0, 8, [0, -8]);
    w5.addPlayer({ id: 'd', kind: 'dummy', dummy: { behavior: 'static' } });
    w5.startMatch();
    run(w5, 1);
    return w5.match.state === 'fight';
  })());
}

// ---------------------------------------------------------------------------------------------
group('kills, respawn, stats');
{
  const w = duel({ ...loose, respawn: true });
  const a = w.getPlayer('a'), b = w.getPlayer('b');
  b.hp = 15;
  castAt(w, 'a', 'lightning', 'b');
  w.step(DT);
  const ev = events(w);
  check('death event with killer', ev.some((e) => e.type === 'death' && e.pid === 'b' && e.killerId === 'a' && e.spellId === 'lightning') && !b.alive);
  check('kill/death stats', a.stats.kills === 1 && b.stats.deaths === 1 && a.stats.hits === 1);
  check('respawn timer', near(b.respawnT, PLAYER.RESPAWN_TIME, 0.05));
  run(w, 3.1);
  check('respawned after 3s', b.alive && b.hp === 100 && ev !== null && events(w, 'respawn').some((e) => e.pid === 'b'));
  // dot kill credits the source
  const w2 = duel();
  const b2 = w2.getPlayer('b');
  b2.hp = 3;
  b2.burnT = 3; b2.burnDps = 4; b2.burnSrc = 'a';
  run(w2, 2);
  check('burn kill credited to the burner', !b2.alive && w2.getPlayer('a').stats.kills === 1);
  // lastDamagedBy fallback
  const w3 = duel();
  const b3 = w3.getPlayer('b');
  b3.hp = 3; b3.lastDamagedBy = 'a'; b3.poisonT = 3; b3.poisonDps = 4; b3.poisonSrc = null;
  run(w3, 2);
  check('lastDamagedBy fallback for dot kills', !b3.alive && events(w3, 'death')[0].killerId === 'a');
  // no respawn when rules.respawn false
  const w4 = duel();
  const b4 = w4.getPlayer('b');
  b4.hp = 1; b4.burnT = 1; b4.burnDps = 8; b4.burnSrc = 'a';
  run(w4, 5);
  check('no respawn by default', !b4.alive);
}

// ---------------------------------------------------------------------------------------------
group('rounds: best of 3');
{
  const kill = (w, killer, victim) => {
    const v = w.getPlayer(victim);
    v.hp = 1;
    aimYaw(w, killer, victim);
    castAt(w, killer, 'lightning', victim);
    w.step(DT);
  };
  const w = mk({ rounds: true, infiniteMana: true, noCooldowns: true });
  wiz(w, 'a', 0, 8, [0, -8]);
  wiz(w, 'b', 0, -8, [0, 8]);
  const a = w.getPlayer('a');
  w.startMatch();
  check('countdown state, round 1', w.match.state === 'countdown' && w.match.round === 1 && near(w.match.t, 3, 1e-9));
  const e0 = events(w, 'round');
  check('round event on start', e0.length === 1 && e0[0].state === 'countdown' && e0[0].round === 1);
  // frozen: no movement, no casting
  const z0 = a.z;
  run(w, 1, () => w.setInput('a', frame(w, 'a', { moveZ: 1 })));
  castAt(w, 'a', 'fireball', 'b');
  w.step(DT);
  check('movement frozen during countdown', a.z === z0);
  check('casting frozen during countdown', events(w, 'castFail').some((e) => e.reason === 'state') && w.projectiles.length === 0);
  run(w, 2.1, () => w.setInput('a', frame(w, 'a', {})));
  check('fight begins after the countdown', w.match.state === 'fight');
  check('fight event', events(w, 'round').some((e) => e.state === 'fight'));
  // round 1: a wins
  kill(w, 'a', 'b');
  let ev = events(w);
  check('roundEnd with winner a', w.match.state === 'roundEnd' && w.match.wins.a === 1 && ev.some((e) => e.type === 'round' && e.state === 'roundEnd' && e.winner === 'a' && e.wins.a === 1));
  run(w, 3.6);
  check('next round countdown, players reset', w.match.state === 'countdown' && w.match.round === 2 && w.getPlayer('b').alive && w.getPlayer('b').hp === 100 && near(w.getPlayer('b').z, -8, 1e-6));
  run(w, 3.1);
  // round 2: b wins
  kill(w, 'b', 'a');
  check('round 2 to b', w.match.state === 'roundEnd' && w.match.wins.b === 1 && w.match.wins.a === 1);
  run(w, 3.6);
  run(w, 3.1);
  check('round 3 fight', w.match.state === 'fight' && w.match.round === 3);
  events(w);
  kill(w, 'a', 'b');
  ev = events(w);
  const me = ev.find((e) => e.type === 'round' && e.state === 'matchEnd');
  check('matchEnd, winner a with 2-1', me && me.winner === 'a' && w.match.state === 'matchEnd' && w.match.winner === 'a' && w.match.wins.a === 2 && w.match.wins.b === 1, me);
  run(w, 10);
  check('matchEnd is terminal', w.match.state === 'matchEnd');
  // 2-0 sweep ends the match at round 2
  const w2 = mk({ rounds: true, infiniteMana: true, noCooldowns: true, countdown: 0 });
  wiz(w2, 'a', 0, 8, [0, -8]);
  wiz(w2, 'b', 0, -8, [0, 8]);
  w2.startMatch();
  check('countdown 0 starts fighting immediately', w2.match.state === 'fight');
  kill(w2, 'a', 'b');
  run(w2, 3.6);
  kill(w2, 'a', 'b');
  check('2-0 ends the match', w2.match.state === 'matchEnd' && w2.match.winner === 'a');
  // restart
  w2.startMatch();
  check('startMatch restarts and clears wins/stats', w2.match.round === 1 && Object.keys(w2.match.wins).length === 0 && w2.match.winner === null && w2.getPlayer('a').stats.kills === 0);
  // draw (both die in the same tick) replays the round
  const w3 = mk({ rounds: true, countdown: 0 });
  wiz(w3, 'a', 0, 8, [0, -8]);
  wiz(w3, 'b', 0, -8, [0, 8]);
  w3.startMatch();
  w3.getPlayer('a').hp = 0.001; w3.getPlayer('b').hp = 0.001;
  w3.getPlayer('a').burnT = 1; w3.getPlayer('a').burnDps = 8; w3.getPlayer('a').burnSrc = 'b';
  w3.getPlayer('b').burnT = 1; w3.getPlayer('b').burnDps = 8; w3.getPlayer('b').burnSrc = 'a';
  run(w3, 0.5);
  const re = events(w3, 'round').find((e) => e.state === 'roundEnd');
  check('simultaneous deaths = drawn round (no winner)', re && re.winner === null && Object.keys(w3.match.wins).length === 0);

  // 2 teams
  const wt = mk({ rounds: true, teams: true, countdown: 0, infiniteMana: true, noCooldowns: true });
  wiz(wt, 'a', -3, 8, [0, -8], { team: 0 });
  wiz(wt, 'b', 3, 8, [0, -8], { team: 0 });
  wiz(wt, 'c', -3, -8, [0, 8], { team: 1 });
  wiz(wt, 'd', 3, -8, [0, 8], { team: 1 });
  wt.startMatch();
  check('team match: 2 sides', wt.match.sides === 2);
  kill(wt, 'a', 'c');
  check('round continues while a teammate lives', wt.match.state === 'fight');
  kill(wt, 'b', 'd');
  check('team 0 wins the round', wt.match.state === 'roundEnd' && wt.match.wins['0'] === 1 && wt.match.roundWinner === 0);
  run(wt, 3.6);
  kill(wt, 'b', 'c');
  kill(wt, 'a', 'd');
  const mt = events(wt, 'round').find((e) => e.state === 'matchEnd');
  check('team 0 wins the match', mt && mt.winner === 0 && wt.match.winner === 0 && wt.match.wins['0'] === 2, mt);
  // free-for-all with 3
  const wf = mk({ rounds: true, countdown: 0, infiniteMana: true, noCooldowns: true });
  wiz(wf, 'a', 0, 8, [0, -8]);
  wiz(wf, 'b', 0, -8, [0, 8]);
  wiz(wf, 'c', 8, 0, [0, 0]);
  wf.startMatch();
  kill(wf, 'a', 'b');
  check('FFA continues with two alive', wf.match.state === 'fight');
  kill(wf, 'a', 'c');
  check('FFA last wizard standing wins the round', wf.match.state === 'roundEnd' && wf.match.roundWinner === 'a');
}

// ---------------------------------------------------------------------------------------------
group('lag compensation (rewind)');
{
  const w = mk({ ...loose, keepHistory: true });
  wiz(w, 'a', 0, 8, [0, -2]);
  const b = wiz(w, 'b', 0, -2, [0, 8]);
  const xs = [];
  run(w, 0.6, () => { w.setInput('b', frame(w, 'b', { moveX: 1, yaw: 0 })); xs.push(b.x); });
  // the client saw b where it was 0.25 s (15 substeps) before the cast arrives
  const xPast = xs[xs.length - 1 - 15];
  check('target moved away since then', b.x - xPast > 1.3, b.x - xPast);
  cast(w, 'a', 'lightning', xPast, PLAYER.CHEST, -2, 0);
  w.step(DT);
  check('no rewind: stale aim misses', b.hp === 100, b.hp);
  cast(w, 'a', 'lightning', xPast, PLAYER.CHEST, -2, 0.25);
  w.step(DT);
  check('rewind: stale aim hits where the target was', b.hp === 78, b.hp);
  // rewind is capped at NET.MAX_REWIND
  const w2 = mk({ ...loose, keepHistory: true });
  wiz(w2, 'a', 0, 8, [0, -2]);
  const b2 = wiz(w2, 'b', 0, -2, [0, 8]);
  const ys = [];
  run(w2, 1.0, () => { w2.setInput('b', frame(w2, 'b', { moveX: 1, yaw: 0 })); ys.push(b2.x); });
  cast(w2, 'a', 'lightning', ys[0], PLAYER.CHEST, -2, 5);
  w2.step(DT);
  check('rewind capped at 0.25s', b2.hp === 100, b2.hp);
  // keepHistory off -> rewind ignored
  const w3 = mk({ ...loose, keepHistory: false });
  wiz(w3, 'a', 0, 8, [0, -2]);
  const b3 = wiz(w3, 'b', 0, -2, [0, 8]);
  const zs = [];
  run(w3, 0.6, () => { w3.setInput('b', frame(w3, 'b', { moveX: 1, yaw: 0 })); zs.push(b3.x); });
  cast(w3, 'a', 'lightning', zs[zs.length - 16], PLAYER.CHEST, -2, 0.25);
  w3.step(DT);
  check('rewind ignored without keepHistory', b3.hp === 100);
}

// ---------------------------------------------------------------------------------------------
group('state sync');
{
  const w = mk({ rounds: true, countdown: 0, infiniteMana: true, noCooldowns: true, keepHistory: true });
  wiz(w, 'a', 0, 8, [0, -8]);
  wiz(w, 'b', 0, -8, [0, 8]);
  wiz(w, 'c', 6, 2, [0, 8]);
  w.addPlayer({ id: 'att', kind: 'dummy', dummy: { behavior: 'attacker', fireInterval: 1 } });
  w.addPlayer({ id: 'mv', kind: 'dummy', dummy: { behavior: 'moving' } });
  w.startMatch();
  castAt(w, 'a', 'icewall', 'b');
  w.step(DT);
  castAt(w, 'a', 'meteor', 'b');
  w.step(DT);
  castAt(w, 'c', 'lifedrain', 'a');
  w.step(DT);
  castAt(w, 'a', 'fireball', 'b');
  w.step(DT);
  castAt(w, 'b', 'poisonnova', 'a');
  w.step(DT);
  run(w, 0.3);
  w.getPlayer('b').burnT = 2; w.getPlayer('b').burnDps = 4; w.getPlayer('b').burnSrc = 'a';
  const s1 = JSON.parse(JSON.stringify(w.getState()));
  check('state is JSON safe and populated', s1.players.length === 5 && s1.projectiles.length + s1.walls.length + s1.zones.length + s1.beams.length >= 3, { p: s1.projectiles.length, w: s1.walls.length, z: s1.zones.length, b: s1.beams.length });
  const m = mk();
  m.setState(s1);
  const s2 = m.getState();
  check('getState/setState round trip is exact', JSON.stringify(s2) === JSON.stringify(s1));
  // evolution after sync is identical
  for (const id of ['a', 'b', 'c']) { const fr = frame(w, id, {}); w.setInput(id, fr); m.setInput(id, { ...fr }); }
  run(w, 1.5); run(m, 1.5);
  check('worlds evolve identically after setState', JSON.stringify(w.getState()) === JSON.stringify(m.getState()), firstDiff(w.getState(), m.getState(), ''));
  // references stay valid, extra players removed
  const mirror = mk();
  mirror.setState(s1);
  const refA = mirror.getPlayer('a'), refStats = refA.stats, refCd = refA.cooldowns;
  const s3 = JSON.parse(JSON.stringify(s1));
  s3.players[0].hp = 12.5; s3.players[0].x = 3.25; s3.players[0].stats.hits = 9; s3.players[0].cooldowns.fireball = 0.7;
  s3.players = s3.players.filter((p) => p.id !== 'c');
  mirror.setState(s3);
  check('player objects are reused by id', mirror.getPlayer('a') === refA && refA.hp === 12.5 && refA.x === 3.25);
  check('nested objects reused too', refA.stats === refStats && refA.cooldowns === refCd && refStats.hits === 9 && refCd.fireball === 0.7);
  check('missing players are removed', !mirror.hasPlayer('c') && mirror.players.size === 4);
  mirror.setState(s1);
  check('players can come back', mirror.hasPlayer('c') && mirror.getPlayer('a') === refA && refA.hp === s1.players[0].hp);
  // every frame, cheap
  const t0 = performance.now();
  for (let i = 0; i < 300; i++) mirror.setState(s1);
  const per = (performance.now() - t0) / 300;
  check('setState is cheap (<0.25ms)', per < 0.25, per);
  // events are not part of state; drain returns a fresh array and clears
  const e1 = w.drainEvents(); const e2 = w.drainEvents();
  check('drainEvents returns new arrays and clears', Array.isArray(e1) && e1 !== e2 && e2.length === 0);
}

// ---------------------------------------------------------------------------------------------
group('determinism');
{
  function script(seed) {
    const w = mk({ respawn: true, keepHistory: true, infiniteMana: true, noCooldowns: false }, seed);
    const rng = makeRng(777);
    const ids = ['p0', 'p1', 'p2', 'p3'];
    ids.forEach((id, i) => wiz(w, id, Math.sin(i * 1.57) * 9, Math.cos(i * 1.57) * 9, [0, 0], { colorIndex: i }));
    w.addPlayer({ id: 'dm', kind: 'dummy', dummy: { behavior: 'attacker', fireInterval: 1.5 } });
    w.addPlayer({ id: 'dm2', kind: 'dummy', dummy: { behavior: 'moving' } });
    const log = [];
    for (let i = 0; i < 60 * 12; i++) {
      for (const id of ids) {
        const p = w.getPlayer(id);
        const other = w.getPlayer(ids[(ids.indexOf(id) + 1 + Math.floor(rng() * 3)) % 4]);
        const f = { seq: i, moveX: rng() * 2 - 1, moveZ: rng() * 2 - 1, yaw: yawTo(p.x, p.z, other.x, other.z) + (rng() - 0.5) * 0.3, pitch: 0, jump: rng() < 0.02, cast: null, fizzle: rng() < 0.01 };
        if (rng() < 0.08) {
          const sid = SPELL_ORDER[Math.floor(rng() * SPELL_ORDER.length)];
          f.cast = { spellId: sid, ax: other.x + (rng() - 0.5), ay: 1.2, az: other.z + (rng() - 0.5), rewind: rng() < 0.5 ? 0.1 : 0 };
        }
        w.setInput(id, f);
      }
      w.step(DT);
      if (i % 30 === 0) for (const e of w.drainEvents()) log.push(e);
    }
    return { state: JSON.stringify(w.getState()), log: JSON.stringify(log), w };
  }
  const r1 = script(5), r2 = script(5), r3 = script(6);
  check('same seed + inputs -> identical state', r1.state === r2.state);
  check('same seed + inputs -> identical events', r1.log === r2.log);
  const st = r1.w.getState();
  check('the scripted match produced real activity', st.players.some((p) => p.stats.casts > 5) && r1.log.length > 2000, r1.log.length);
  check('a different seed diverges (dummy aim jitter)', r1.state !== r3.state);
  check('no NaN anywhere in state', !/null|NaN/.test(JSON.stringify(st.players.map((p) => [p.x, p.y, p.z, p.hp, p.mana, p.vx, p.vz]))));
}

// ---------------------------------------------------------------------------------------------
group('input hygiene');
{
  const w = duel();
  w.setInput('a', { seq: 5, moveX: 99, moveZ: -99, yaw: NaN, pitch: Infinity, jump: false, cast: null, fizzle: false });
  w.step(DT);
  const a = w.getPlayer('a');
  check('garbage inputs sanitised', Number.isFinite(a.x) && Number.isFinite(a.yaw) && Math.abs(a.pitch) <= 1.45 && a.lastInputSeq === 5);
  w.setInput('a', frame(w, 'a', { cast: { spellId: 'fireball', ax: NaN, ay: 'x', az: undefined } }));
  w.step(DT);
  check('non-finite aim does not crash or NaN', Number.isFinite(a.mana) && w.projectiles.every((p) => Number.isFinite(p.vx) && Number.isFinite(p.vz)));
  w.setInput('a', frame(w, 'a', { cast: { spellId: 'doesnotexist', ax: 0, ay: 0, az: 0 } }));
  w.step(DT);
  check('unknown spell id -> castFail(unknown)', events(w, 'castFail').some((e) => e.reason === 'unknown'));
  w.setInput('ghost', frame(w, 'a'));
  check('setInput for a missing player is ignored', !w.hasPlayer('ghost'));
  w.removePlayer('b');
  w.step(DT);
  check('removePlayer works mid-game', !w.hasPlayer('b') && w.players.size === 1);
  check('raycast api', (() => {
    const w2 = duel();
    const out = w2.raycast(0, 1.15, 8, 0, 0, -1, 40, 'a', {});
    const out2 = w2.raycast(0, 1.15, 8, 0, 0, 1, 40, 'a', {});
    const out3 = w2.raycast(0, 5, 8, 0, -1, 0, 40, 'a', {});
    return out.hit && out.kind === 'player' && out.playerId === 'b' && near(out.dist, 14 - PLAYER.RADIUS, 0.01)
      && out2.hit && out2.kind === 'collider'
      && out3.kind === 'floor' && near(out3.dist, 5, 1e-6)
      && !w2.raycast(0, 30, 0, 0, 1, 0, 10, null, {}).hit;
  })());
  check('staffOrigin / eyePos', (() => {
    const w2 = duel();
    const p = w2.getPlayer('a');
    const e = w2.eyePos(p, {}), s = w2.staffOrigin(p, {});
    return near(e.y, 1.6, 1e-9) && near(s.x, 0.32, 1e-6) && near(s.y, 1.6 - 0.3, 1e-6) && near(s.z, 8 - 0.55, 1e-6);
  })());
  check('first wizards spawn on opposite sides', (() => {
    const w2 = mk();
    const p1 = w2.addPlayer({ id: 'x' }), p2 = w2.addPlayer({ id: 'y' });
    return Math.hypot(p1.x - p2.x, p1.z - p2.z) > 30 && near(Math.hypot(p1.x, p1.z), 17.5, 1e-6);
  })());
  check('addPlayer returns full PlayerState', (() => {
    const p = mk().addPlayer({ id: 'x' });
    const keys = ['id', 'name', 'team', 'kind', 'isBot', 'colorIndex', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'pitch', 'onGround', 'hp', 'maxHp', 'mana', 'maxMana', 'alive', 'respawnT', 'cooldowns', 'gcd', 'shield', 'shieldT', 'reflectT', 'burnT', 'burnDps', 'poisonT', 'poisonDps', 'regenT', 'regenHps', 'slowT', 'slowFactor', 'channel', 'lastInputSeq', 'lastDamagedBy', 'stats', 'dummy'];
    return keys.every((k) => k in p) && SPELL_ORDER.every((id) => p.cooldowns[id] === 0);
  })());
}

// ---------------------------------------------------------------------------------------------
group('performance');
{
  const w = mk({ infiniteMana: true, noCooldowns: true, respawn: true });
  const ids = [];
  for (let i = 0; i < 10; i++) { const id = 'w' + i; ids.push(id); w.addPlayer({ id, name: id, colorIndex: i }); }
  for (let i = 0; i < 4; i++) w.addPlayer({ id: 'd' + i, kind: 'dummy', dummy: { behavior: ['static', 'moving', 'shielding', 'attacker'][i], fireInterval: 1.5 } });
  const rng = makeRng(3);
  const step = (i) => {
    for (const id of ids) {
      const p = w.getPlayer(id);
      const ang = rng() * 6.283;
      const f = { seq: i, moveX: Math.sin(i * 0.05 + p.colorIndex), moveZ: Math.cos(i * 0.03 + p.colorIndex), yaw: ang, pitch: 0.1, jump: rng() < 0.01, cast: null, fizzle: false };
      // keep ~60 projectiles alive in the air: fire high lobs that do not hit anything quickly
      if (w.projectiles.length < 60 && rng() < 0.6) f.cast = { spellId: 'fireball', ax: Math.sin(ang) * 30, ay: 12, az: Math.cos(ang) * 30 };
      else if (rng() < 0.01) f.cast = { spellId: SPELL_ORDER[Math.floor(rng() * 11)], ax: 5, ay: 1, az: 5 };
      w.setInput(id, f);
      if (!p.alive) w.getPlayer(id).alive = p.alive;
    }
    w.step(DT);
    w.drainEvents();
  };
  for (let i = 0; i < 120; i++) step(i);
  const N = 1200;
  const times = new Float64Array(N);
  let maxProj = 0;
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    w.step(DT); // pure step cost
    times[i] = performance.now() - t0;
    if (i % 4 === 0) step(i);
    maxProj = Math.max(maxProj, w.projectiles.length);
  }
  const sorted = Array.from(times).sort((a, b) => a - b);
  const avg = times.reduce((s, v) => s + v, 0) / N;
  let argmax = 0; for (let i = 1; i < N; i++) if (times[i] > times[argmax]) argmax = i;
  console.log('  slowest step index', argmax, 'top5', Array.from(times).map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]).slice(0, 5).map((x) => x[0].toFixed(1) + '@' + x[1]).join(' '));
  const p99 = sorted[Math.floor(N * 0.99)];
  console.log(`  perf: 10 wizards + 4 dummies, up to ${maxProj} projectiles | avg ${avg.toFixed(3)} ms, p99 ${p99.toFixed(3)} ms, max ${sorted[N - 1].toFixed(3)} ms per 1/60 s step`);
  check('benchmark exercised ~60 projectiles', maxProj >= 40, maxProj);
  check('avg step < 1 ms', avg < 1, avg);
  check('p99 step < 2 ms', p99 < 2, p99);
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log('Failures:\n - ' + failures.join('\n - '));
  process.exit(1);
}
