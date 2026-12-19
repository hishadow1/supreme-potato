// Bot test suite. Usage: node tools/test-bots.mjs [--quick]
import { World } from '../shared/sim.js';
import { BotBrain, DIFFICULTY } from '../shared/bot.js';
import { SPELL_BY_ID } from '../shared/spells.js';

const QUICK = process.argv.includes('--quick');
const DT = 1 / 30;

let passed = 0;
const failures = [];
let section = '';
function group(name) { section = name; console.log('\n# ' + name); }
function check(name, cond, info) {
  if (cond) { passed++; console.log('  ok   ' + name + (info !== undefined ? '  (' + info + ')' : '')); }
  else { failures.push(section + ': ' + name); console.log('  FAIL ' + name + (info !== undefined ? '  -> ' + info : '')); }
}

// ------------------------------------------------------------------ harness
const BAD_REASONS = new Set(['mana', 'cooldown', 'gcd', 'dead', 'state', 'unknown']);

function newStats() {
  return { castFails: 0, targetFails: 0, badCasts: 0, casts: 0, friendly: 0, teamTargets: 0, spells: {}, dmgBy: {}, fizzles: 0, idleActs: 0 };
}

// specs: [{ id, diff, team }]; returns { world, brains, stats, ... }
function setup(specs, { seed = 1, teams = false, rounds = true, rules = {} } = {}) {
  const world = new World({ seed, rules: Object.assign({ rounds, teams, respawn: false }, rules) });
  const brains = [];
  specs.forEach((s, i) => {
    world.addPlayer({ id: s.id, name: s.id, team: teams ? (s.team ?? i % 2) : -1, isBot: true, colorIndex: i });
  });
  specs.forEach((s, i) => { if (s.diff) brains.push(new BotBrain(world, s.id, s.diff, seed * 131 + i * 7 + 1)); });
  const stats = newStats();
  return { world, brains, stats, specs };
}

function tick(sim, hook) {
  const { world, brains, stats } = sim;
  const state = world.match.state;
  for (let i = 0; i < brains.length; i++) {
    const b = brains[i];
    const f = b.update(DT);
    if (f.cast) {
      const ok = world.canCast(b.id, f.cast.spellId);
      if (!ok.ok) stats.badCasts++;
      stats.casts++;
      stats.spells[b.id + ':' + f.cast.spellId] = (stats.spells[b.id + ':' + f.cast.spellId] || 0) + 1;
    }
    if (f.fizzle) stats.fizzles++;
    if (state === 'countdown' || state === 'roundEnd' || state === 'matchEnd') {
      if (f.cast || f.jump || f.moveX || f.moveZ || f.fizzle) stats.idleActs++;
    }
    if (world.rules.teams && b.targetId) {
      const me = world.players.get(b.id), t = world.players.get(b.targetId);
      if (t && me.team >= 0 && me.team === t.team) stats.teamTargets++;
    }
    world.setInput(b.id, f);
  }
  if (hook) hook(sim);
  world.step(DT);
  const ev = world.drainEvents();
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (e.type === 'castFail') {
      if (BAD_REASONS.has(e.reason)) stats.castFails++; else stats.targetFails++;
    } else if (e.type === 'damage') {
      const src = world.players.get(e.sourceId), tgt = world.players.get(e.targetId);
      if (src && tgt && world.rules.teams && src.team >= 0 && src.team === tgt.team && src.id !== tgt.id) stats.friendly++;
      if (e.sourceId && e.sourceId !== e.targetId) stats.dmgBy[e.sourceId] = (stats.dmgBy[e.sourceId] || 0) + (e.amount || 0);
    }
  }
  return ev;
}

// plays a whole match; returns { winner (player id or team key), time, rounds:[{secs}] }
function playMatch(sim, maxSecs = 900) {
  const { world } = sim;
  world.startMatch();
  const rounds = [];
  let fightStart = null;
  let lastState = world.match.state;
  const n = Math.round(maxSecs / DT);
  let t = 0;
  for (let i = 0; i < n; i++) {
    tick(sim);
    t += DT;
    const st = world.match.state;
    if (st === 'fight' && lastState !== 'fight') fightStart = t;
    if (st !== 'fight' && lastState === 'fight' && fightStart !== null) { rounds.push(t - fightStart); fightStart = null; }
    lastState = st;
    if (st === 'matchEnd') break;
  }
  if (fightStart !== null) rounds.push(t - fightStart);
  return { winner: world.match.state === 'matchEnd' ? world.match.winner : null, time: t, rounds, ended: world.match.state === 'matchEnd' };
}

const total = newStats();
function addStats(s) {
  for (const k of ['castFails', 'targetFails', 'badCasts', 'casts', 'friendly', 'teamTargets', 'fizzles', 'idleActs']) total[k] += s[k];
  for (const k in s.spells) total.spells[k] = (total.spells[k] || 0) + s.spells[k];
}

function winRate(diffA, diffB, n) {
  let aWins = 0, undecided = 0, secs = 0;
  for (let s = 1; s <= n; s++) {
    const swap = s % 2 === 0;
    const specs = swap ? [{ id: 'B', diff: diffB }, { id: 'A', diff: diffA }] : [{ id: 'A', diff: diffA }, { id: 'B', diff: diffB }];
    const sim = setup(specs, { seed: s });
    const r = playMatch(sim);
    addStats(sim.stats);
    secs += r.time;
    if (!r.ended) undecided++;
    else if (r.winner === 'A') aWins++;
  }
  return { rate: aWins / n, undecided, avgSecs: secs / n };
}

// ------------------------------------------------------------------ tests
const N = QUICK ? 6 : 20;

group('Difficulty presets');
check('presets exported', ['tutorial', 'easy', 'medium', 'hard'].every((k) => DIFFICULTY[k]));
check('tutorial only casts fireball', DIFFICULTY.tutorial.spells.length === 1 && DIFFICULTY.tutorial.spells[0] === 'fireball');
check('easy limited to starters', DIFFICULTY.easy.spells.every((id) => SPELL_BY_ID[id].starter));
check('medium = starters + 2-3 hidden', (() => { const h = DIFFICULTY.medium.spells.filter((id) => !SPELL_BY_ID[id].starter).length; return h >= 2 && h <= 3; })());
check('hard has every spell', DIFFICULTY.hard.spells.length === 11);
check('reaction times ordered', DIFFICULTY.tutorial.reaction > DIFFICULTY.easy.reaction && DIFFICULTY.easy.reaction > DIFFICULTY.medium.reaction && DIFFICULTY.medium.reaction > DIFFICULTY.hard.reaction);

group('Hard vs Easy (best of 3, 1v1)');
{
  const r = winRate('hard', 'easy', N);
  check('hard beats easy >= 85%', r.rate >= 0.85, (r.rate * 100).toFixed(0) + '% over ' + N + ', undecided ' + r.undecided + ', avg ' + r.avgSecs.toFixed(0) + 's');
  check('every match finished', r.undecided === 0);
}

group('Medium vs Easy (best of 3, 1v1)');
{
  const r = winRate('medium', 'easy', N);
  check('medium beats easy >= 70%', r.rate >= 0.7, (r.rate * 100).toFixed(0) + '% over ' + N + ', undecided ' + r.undecided + ', avg ' + r.avgSecs.toFixed(0) + 's');
  check('every match finished', r.undecided === 0);
}

group('Hard vs Medium (informational ordering)');
{
  const r = winRate('hard', 'medium', Math.min(N, 10));
  check('hard beats medium > 60%', r.rate > 0.6, (r.rate * 100).toFixed(0) + '%');
}

group('4-bot free-for-all completes');
{
  const mixes = [['hard', 'hard', 'hard', 'hard'], ['hard', 'medium', 'easy', 'easy'], ['medium', 'medium', 'medium', 'easy'], ['easy', 'easy', 'easy', 'easy'], ['tutorial', 'easy', 'medium', 'hard']];
  let worstRound = 0, unfinished = 0, matches = 0, maxMatch = 0;
  const seeds = QUICK ? 4 : 10;
  for (let s = 1; s <= seeds; s++) {
    const mix = mixes[s % mixes.length];
    const sim = setup(mix.map((d, i) => ({ id: 'P' + i, diff: d })), { seed: s });
    const r = playMatch(sim, 1500);
    addStats(sim.stats);
    matches++;
    if (!r.ended) unfinished++;
    for (const rs of r.rounds) worstRound = Math.max(worstRound, rs);
    maxMatch = Math.max(maxMatch, r.time);
  }
  check('no round longer than 120 s', worstRound <= 120, 'worst round ' + worstRound.toFixed(1) + 's');
  check('all FFA matches ended', unfinished === 0, matches + ' matches, longest ' + maxMatch.toFixed(0) + 's');
}

group('All-hard duels do not stall');
{
  let worst = 0, unfinished = 0;
  const seeds = QUICK ? 3 : 8;
  for (let s = 1; s <= seeds; s++) {
    const sim = setup([{ id: 'A', diff: 'hard' }, { id: 'B', diff: 'hard' }], { seed: 100 + s });
    const r = playMatch(sim, 900);
    addStats(sim.stats);
    if (!r.ended) unfinished++;
    for (const rs of r.rounds) worst = Math.max(worst, rs);
  }
  check('rounds end within 120 s', worst <= 120, 'worst ' + worst.toFixed(1) + 's');
  check('matches finish', unfinished === 0);
}

group('Rule obedience');
check('bots never emitted a cast that canCast rejected', total.badCasts === 0, total.badCasts + ' of ' + total.casts + ' casts');
check('no castFail events for mana/cooldown/gcd/dead/state', total.castFails === 0, total.castFails);
check('no failed beam target acquisitions', total.targetFails <= Math.max(2, total.casts * 0.002), total.targetFails);
check('bots idle during countdown / round end / match end', total.idleActs === 0, total.idleActs);
{
  const kinds = new Set();
  for (const k in total.spells) kinds.add(k.split(':')[1]);
  check('bots cast a broad range of spells in total', kinds.size >= 8, [...kinds].join(','));
}

group('Team mode');
{
  let friendly = 0, teamTargets = 0, finished = 0, count = 0, enemyDmg = 0;
  const seeds = QUICK ? 3 : 8;
  for (let s = 1; s <= seeds; s++) {
    const specs = [
      { id: 'a1', diff: 'hard', team: 0 }, { id: 'b1', diff: 'medium', team: 1 },
      { id: 'a2', diff: 'medium', team: 0 }, { id: 'b2', diff: 'hard', team: 1 },
    ];
    const sim = setup(specs, { seed: 300 + s, teams: true });
    const r = playMatch(sim, 900);
    addStats(sim.stats);
    friendly += sim.stats.friendly; teamTargets += sim.stats.teamTargets;
    count++; if (r.ended) finished++;
    for (const id in sim.stats.dmgBy) enemyDmg += sim.stats.dmgBy[id];
  }
  check('no damage between teammates', friendly === 0, friendly);
  check('never targets a teammate', teamTargets === 0, teamTargets);
  check('team matches finish', finished === count, finished + '/' + count + ', dmg dealt ' + enemyDmg.toFixed(0));
}

group('Tutorial bot is gentle');
{
  let dmg = 0, secs = 0, spells = new Set(), casts = 0;
  const runs = QUICK ? 3 : 8;
  for (let s = 1; s <= runs; s++) {
    const sim = setup([{ id: 'bot', diff: 'tutorial' }, { id: 'idle' }], { seed: 500 + s, rounds: false });
    const world = sim.world;
    const total_ = 90;
    for (let i = 0; i < Math.round(total_ / DT); i++) {
      tick(sim, () => { const v = world.players.get('idle'); v.hp = v.maxHp; v.alive = true; });
    }
    dmg += sim.stats.dmgBy.bot || 0;
    secs += total_;
    for (const k in sim.stats.spells) { spells.add(k.split(':')[1]); casts += sim.stats.spells[k]; }
    addStats(sim.stats);
  }
  const dps = dmg / secs;
  check('average damage < 25 dps against an idle wizard', dps < 25, dps.toFixed(2) + ' dps, ' + casts + ' casts');
  check('only fireball is cast', spells.size === 1 && spells.has('fireball'), [...spells].join(','));
  check('it does attack', dps > 0.5);
}

group('Seeded determinism');
{
  const a = playMatch(setup([{ id: 'A', diff: 'hard' }, { id: 'B', diff: 'medium' }], { seed: 42 }));
  const b = playMatch(setup([{ id: 'A', diff: 'hard' }, { id: 'B', diff: 'medium' }], { seed: 42 }));
  check('same seed gives the same match', a.winner === b.winner && Math.abs(a.time - b.time) < 1e-9, a.winner + ' ' + a.time.toFixed(2));
}

group('Behaviour spot checks');
{
  // bots turn their view toward the enemy and shoot along it
  const sim = setup([{ id: 'A', diff: 'hard' }, { id: 'B' }], { seed: 9, rounds: false });
  const w = sim.world;
  const a = w.players.get('A'), b = w.players.get('B');
  a.x = -10; a.z = 0; a.yaw = 0; b.x = 10; b.z = 0;
  let aimed = false;
  for (let i = 0; i < 90; i++) tick(sim);
  const want = Math.atan2(-(b.x - a.x), -(b.z - a.z));
  const diff = Math.abs(Math.atan2(Math.sin(a.yaw - want), Math.cos(a.yaw - want)));
  aimed = diff < 0.3;
  check('hard bot turns toward the enemy', aimed, 'yaw error ' + diff.toFixed(2) + ' rad');
  check('bot cast something within 3 s', sim.stats.casts > 0, sim.stats.casts);

  // meteor warning circle is avoided
  const s2 = setup([{ id: 'A', diff: 'hard' }, { id: 'B' }], { seed: 5, rounds: false });
  const w2 = s2.world;
  const a2 = w2.players.get('A');
  a2.x = 0; a2.z = 12; w2.players.get('B').x = 0; w2.players.get('B').z = -12;
  w2.zones.push({ id: 99, kind: 'meteor', ownerId: 'B', x: 0, z: 12.5, r: 4.5, t: 0, delay: 1.3, life: 1.55, spellId: 'meteor', done: false });
  let minD = 0;
  for (let i = 0; i < 24; i++) { tick(s2); minD = Math.max(minD, Math.hypot(a2.x - 0, a2.z - 12.5)); }
  check('bot leaves a meteor warning circle', minD > 3.5, 'moved to ' + minD.toFixed(1) + ' m from centre');

  // an incoming fireball is dodged / shielded most of the time by a hard bot
  let hits = 0, shots = 30;
  for (let s = 0; s < shots; s++) {
    const sm = setup([{ id: 'A', diff: 'hard' }, { id: 'B' }], { seed: 700 + s, rounds: false });
    const wm = sm.world;
    const A = wm.players.get('A'), B = wm.players.get('B');
    A.x = 0; A.z = 8; A.yaw = 0; B.x = 0; B.z = -8; B.yaw = Math.PI;
    for (let i = 0; i < 10; i++) tick(sm); // let it settle
    // B fires a fireball straight at A's chest
    
    const before = A.hp;
    for (let i = 0; i < 60; i++) tick(sm, (q) => { if (i === 0) q.world.setInput('B', { moveX: 0, moveZ: 0, yaw: Math.PI, pitch: 0, cast: { spellId: 'fireball', ax: A.x, ay: 1.15, az: A.z } }); });
    if (A.hp < before) hits++;
  }
  check('hard bot avoids most fireballs shot straight at it from 16 m', hits <= shots * 0.5, hits + '/' + shots + ' hit');
}

group('Robustness');
{
  let threw = null;
  try {
    // alone in the arena
    const solo = setup([{ id: 'A', diff: 'hard' }], { seed: 3, rounds: false });
    for (let i = 0; i < 300; i++) tick(solo);

    // only dummies: bots fall back to them, and ignore them when a wizard exists
    const d1 = setup([{ id: 'A', diff: 'medium' }], { seed: 4, rounds: false });
    d1.world.addPlayer({ id: 'D1', kind: 'dummy', dummy: { behavior: 'moving' } });
    for (let i = 0; i < 900; i++) tick(d1);
    const dumTarget = d1.brains[0].targetId;
    check('bot attacks a dummy when no wizard is present', dumTarget === 'D1' || d1.world.players.get('D1').hp < 120, 'target ' + dumTarget);

    const d2 = setup([{ id: 'A', diff: 'hard' }, { id: 'B' }], { seed: 5, rounds: false });
    d2.world.addPlayer({ id: 'D1', kind: 'dummy', dummy: { behavior: 'static' }, spawn: { x: 2, z: 10, yaw: 0 } });
    let onDummy = 0;
    for (let i = 0; i < 600; i++) { tick(d2); if (d2.brains[0].targetId === 'D1' && d2.world.players.get('B').alive) onDummy++; }
    check('bot ignores dummies while a wizard exists', onDummy === 0, onDummy + ' ticks');

    // target disappears mid-fight, bot itself removed, odd dt values and slow motion
    const m = setup([{ id: 'A', diff: 'hard' }, { id: 'B', diff: 'medium' }, { id: 'C', diff: 'easy' }], { seed: 6, rounds: false });
    for (let i = 0; i < 200; i++) tick(m);
    m.world.removePlayer('B');
    for (let i = 0; i < 200; i++) tick(m);
    m.world.rules.timeScale = 0.25;
    for (let i = 0; i < 200; i++) tick(m);
    m.world.rules.timeScale = 1;
    for (const dt of [1 / 60, 1 / 20, 0, 0.2, 1 / 120]) {
      for (let i = 0; i < 100; i++) {
        for (const b of m.brains) { const f = b.update(dt); if (b.id !== 'B') m.world.setInput(b.id, f); }
        m.world.step(dt || 0.001); m.world.drainEvents();
      }
    }
    m.world.removePlayer('A');
    for (let i = 0; i < 30; i++) for (const b of m.brains) b.update(DT);
    // state round trip on a live world (multiplayer join / rewind)
    const rt = setup([{ id: 'A', diff: 'hard' }, { id: 'B', diff: 'hard' }], { seed: 8 });
    rt.world.startMatch();
    for (let i = 0; i < 400; i++) tick(rt);
    rt.world.setState(JSON.parse(JSON.stringify(rt.world.getState())));
    for (let i = 0; i < 300; i++) tick(rt);
  } catch (e) { threw = e; }
  check('no exceptions in odd situations', !threw, threw && threw.stack);

  // frames: seq increments, one-shot fields are only set on the frame they are meant for
  const sim = setup([{ id: 'A', diff: 'hard' }, { id: 'B', diff: 'hard' }], { seed: 11, rounds: false });
  let lastSeq = 0, monotone = true, castFrames = 0, consecutiveCasts = 0, prev = false, sameObjects = true;
  const b0 = sim.brains[0];
  let firstFrame = null;
  for (let i = 0; i < 900; i++) {
    const f = b0.update(DT);
    if (!firstFrame) firstFrame = f;
    if (f !== firstFrame) sameObjects = false;
    if (f.seq <= lastSeq) monotone = false;
    lastSeq = f.seq;
    if (f.cast) { castFrames++; if (prev) consecutiveCasts++; }
    prev = !!f.cast;
    sim.world.setInput('A', f);
    sim.world.setInput('B', sim.brains[1].update(DT));
    sim.world.step(DT); sim.world.drainEvents();
  }
  check('frame seq strictly increases', monotone);
  check('the same frame object is reused (no per-tick allocation)', sameObjects);
  check('cast is a one-shot (never on consecutive frames)', consecutiveCasts === 0 && castFrames > 0, castFrames + ' casts');
}

group('Performance');
{
  const specs = [];
  const diffs = ['hard', 'medium', 'hard', 'easy', 'hard', 'medium', 'hard', 'easy', 'hard', 'medium'];
  for (let i = 0; i < 10; i++) specs.push({ id: 'P' + i, diff: diffs[i], team: i % 2 });
  const sim = setup(specs, { seed: 77, teams: false, rounds: false });
  sim.world.startMatch();
  const times = [];
  const ticks = 30 * 60;
  for (let i = 0; i < ticks; i++) {
    const t0 = performance.now();
    for (let k = 0; k < sim.brains.length; k++) {
      const b = sim.brains[k];
      sim.world.setInput(b.id, b.update(DT));
    }
    times.push(performance.now() - t0);
    sim.world.step(DT);
    sim.world.drainEvents();
    // keep everyone alive so the benchmark measures full fights
    for (const p of sim.world.players.values()) if (!p.alive || p.hp < 30) { p.alive = true; p.hp = 100; }
  }
  const warm = times.slice(0, 60).reduce((m, x) => Math.max(m, x), 0);
  times.splice(0, 60);
  times.sort((x, y) => x - y);
  const avg = times.reduce((s, x) => s + x, 0) / times.length;
  const p99 = times[Math.floor(times.length * 0.99)];
  console.log('  10 bots / tick: avg ' + avg.toFixed(3) + ' ms, p99 ' + p99.toFixed(3) + ' ms, max ' + times[times.length - 1].toFixed(3) + ' ms (warm-up max ' + warm.toFixed(1) + ' ms) over ' + ticks + ' ticks');
  check('benchmark bots were actually fighting', sim.world.players.get('P0').stats.casts + sim.world.players.get('P1').stats.casts > 30, sim.world.players.get('P0').stats.casts + ' casts (P0)');
  check('10 bots cost < 1 ms per 30 Hz tick (avg)', avg < 1, avg.toFixed(3) + ' ms');
  check('p99 under 2 ms', p99 < 2, p99.toFixed(3) + ' ms');
}

console.log('\n' + passed + ' passed, ' + failures.length + ' failed');
if (failures.length) { console.log('FAILURES:\n  ' + failures.join('\n  ')); process.exit(1); }
