// Headless tests for shared/bot.js: bot-vs-bot matches per difficulty, rule compliance, skill ordering and a
// 10-player benchmark.  Run: node tools/test-bots.mjs
import { World } from '../shared/sim.js';
import { BotBrain, DIFFICULTY } from '../shared/bot.js';
import { SPELL_BY_ID } from '../shared/spells.js';

let passed = 0, failed = 0;
const lines = [];
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
async function test(name, fn) {
  try { const note = await fn(); passed++; lines.push(`  ok   ${name}${note ? `  (${note})` : ''}`); }
  catch (e) { failed++; lines.push(`  FAIL ${name}\n       ${e.stack.split('\n').slice(0, 3).join('\n       ')}`); }
}

const DT = 1 / 30;
const HIDDEN = new Set(['icewall', 'lightning', 'blink', 'meteor', 'lifedrain', 'poisonnova', 'windpush', 'mirror']);

// Plays a full match; validates every cast against the bot's difficulty and the sim's rules.
function playMatch({ diffs, teams = null, seed = 1, maxSeconds = 1200, rules = {} }) {
  const w = new World({ seed, rules: { rounds: true, teams: !!teams, ...rules } });
  const brains = [];
  diffs.forEach((d, i) => {
    const id = `bot${i}`;
    w.addPlayer({ id, name: `${d}-${i}`, isBot: true, team: teams ? teams[i] : -1, colorIndex: i });
    brains.push(new BotBrain(w, id, d, seed * 31 + i));
  });
  w.startMatch();
  const casts = {}, castFails = {}, spellsBy = diffs.map(() => new Set());
  let hits = 0, projectiles = 0, deaths = 0, t = 0;
  while (w.match.state !== 'matchEnd' && t < maxSeconds) {
    for (const b of brains) {
      w.setInput(b.id, b.update(DT));
      const tg = b.targetId != null ? w.players.get(b.targetId) : null;
      assert(!tg || w.areEnemies(w.players.get(b.id), tg), 'bot targeted an ally');
    }
    w.step(DT);
    t += DT;
    for (const ev of w.drainEvents()) {
      if (ev.type === 'cast') {
        casts[ev.spellId] = (casts[ev.spellId] || 0) + 1;
        const i = +ev.pid.slice(3);
        spellsBy[i].add(ev.spellId);
        assert(DIFFICULTY[diffs[i]].spells.includes(ev.spellId), `${diffs[i]} bot cast a spell outside its kit: ${ev.spellId}`);
      } else if (ev.type === 'castFail') castFails[ev.reason] = (castFails[ev.reason] || 0) + 1;
      else if (ev.type === 'proj') projectiles++;
      else if (ev.type === 'projEnd' && ev.reason === 'hit') hits++;
      else if (ev.type === 'death') deaths++;
    }
    for (const p of w.players.values()) {
      assert(p.mana >= -1e-9 && p.mana <= p.maxMana + 1e-9, 'mana within bounds');
      assert(Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.hp), 'finite state');
    }
  }
  return { w, t, brains, winner: w.match.winner, rounds: w.match.round, casts, castFails, spellsBy, hits, projectiles, deaths };
}

for (const diff of ['tutorial', 'easy', 'medium', 'hard']) {
  await test(`${diff} vs ${diff}: best-of-3 terminates with a winner`, () => {
    const r = playMatch({ diffs: [diff, diff], seed: 11 });
    assert(r.w.match.state === 'matchEnd', `match ended (state ${r.w.match.state} after ${r.t.toFixed(0)} s)`);
    assert(r.winner === 'bot0' || r.winner === 'bot1', 'has a winner');
    assert(r.w.match.wins[r.winner] === 2, 'winner has 2 round wins');
    const rejected = Object.values(r.castFails).reduce((a, b) => a + b, 0);
    assert(rejected === 0, `bots never submit casts the sim rejects (${JSON.stringify(r.castFails)})`);
    if (diff === 'tutorial') assert(Object.keys(r.casts).join() === 'fireball', 'tutorial uses fireball only');
    if (diff === 'hard') {
      const hidden = Object.keys(r.casts).filter((s) => HIDDEN.has(s));
      assert(hidden.length >= 4, `hard uses hidden spells (${hidden})`);
    }
    return `${r.t.toFixed(0)} s sim, ${r.rounds} rounds, winner ${r.winner}, casts ${JSON.stringify(r.casts)}`;
  });
}

await test('skill ordering: hard beats easy, medium beats tutorial', () => {
  let hardWins = 0, medWins = 0;
  const N = 6;
  for (let s = 0; s < N; s++) {
    const swap = s % 2 === 1; // alternate spawn sides
    const r1 = playMatch({ diffs: swap ? ['easy', 'hard'] : ['hard', 'easy'], seed: 100 + s });
    if (r1.winner === (swap ? 'bot1' : 'bot0')) hardWins++;
    const r2 = playMatch({ diffs: swap ? ['tutorial', 'medium'] : ['medium', 'tutorial'], seed: 200 + s });
    if (r2.winner === (swap ? 'bot1' : 'bot0')) medWins++;
  }
  assert(hardWins >= N - 1, `hard won ${hardWins}/${N}`);
  assert(medWins >= N - 1, `medium won ${medWins}/${N}`);
  return `hard ${hardWins}/${N} vs easy, medium ${medWins}/${N} vs tutorial`;
});

await test('hard bots block, heal, use their full kit and are harder to hit', () => {
  const r = playMatch({ diffs: ['hard', 'hard'], seed: 5 });
  const used = r.spellsBy[0].size + r.spellsBy[1].size;
  assert(r.casts.shield > 0 || r.casts.mirror > 0, 'blocked projectiles');
  assert(r.casts.heal > 0, 'healed');
  assert(used >= 10, `broad spell use (${used})`);
  // fireball accuracy against hard targets should be well below accuracy against tutorial targets
  const vsTut = playMatch({ diffs: ['hard', 'tutorial'], seed: 6 });
  const accHard = r.casts.fireball ? r.hits / Math.max(1, r.projectiles) : 0;
  const accTut = vsTut.hits / Math.max(1, vsTut.projectiles);
  assert(accTut > accHard, `projectiles hit tutorial bots more often (${(accTut * 100).toFixed(0)}% vs ${(accHard * 100).toFixed(0)}%)`);
  return `projectile hit rate vs hard ${(accHard * 100).toFixed(0)}%, vs tutorial ${(accTut * 100).toFixed(0)}%`;
});

await test('team match 2v2 terminates, bots never target allies', () => {
  const r = playMatch({ diffs: ['medium', 'hard', 'hard', 'medium'], teams: [0, 0, 1, 1], seed: 9 });
  assert(r.w.match.state === 'matchEnd' && (r.winner === 0 || r.winner === 1), `team winner (${r.winner})`);
  return `${r.t.toFixed(0)} s, team ${r.winner} won`;
});

await test('bots work with respawn deathmatch, dummies and reset()', () => {
  const w = new World({ seed: 4, rules: { respawn: true, countdown: 0 } });
  w.addPlayer({ id: 'b', isBot: true });
  w.addPlayer({ id: 'd', kind: 'dummy', spawn: { x: 0, z: 0, yaw: 0 }, dummy: { behavior: 'moving' } });
  const brain = new BotBrain(w, 'b', 'medium', 3);
  w.startMatch();
  let kills = 0;
  for (let i = 0; i < 30 * 60; i++) {
    w.setInput('b', brain.update(DT));
    w.step(DT);
    for (const ev of w.drainEvents()) if (ev.type === 'death' && ev.pid === 'd') kills++;
  }
  assert(kills >= 1, `bot killed the dummy (${kills})`);
  brain.reset();
  assert(brain.frame.cast === null && brain.targetId === null, 'reset clears state');
  // dead / missing player yields an idle frame
  w.removePlayer('b');
  const f = brain.update(DT);
  assert(f.cast === null && f.moveX === 0 && f.moveZ === 0, 'idle when removed');
  return `${kills} dummy kills in 60 s`;
});

await test('difficulty table', () => {
  for (const k of ['tutorial', 'easy', 'medium', 'hard']) {
    const d = DIFFICULTY[k];
    assert(d && d.spells.every((s) => SPELL_BY_ID[s]), `${k} params`);
  }
  assert(DIFFICULTY.hard.spells.length === 11 && DIFFICULTY.tutorial.spells.length === 1, 'kits');
});

// ---- benchmark: 10 hard bots, FFA respawn, lag-comp history on (server configuration) ---------------
function bench() {
  const w = new World({ seed: 8, rules: { respawn: true, keepHistory: true, countdown: 0 } });
  const brains = [];
  for (let i = 0; i < 10; i++) {
    w.addPlayer({ id: `p${i}`, isBot: true, colorIndex: i });
    brains.push(new BotBrain(w, `p${i}`, 'hard', i + 1));
  }
  w.startMatch();
  const ticks = 30 * 120;
  let simMs = 0, botMs = 0, events = 0;
  for (let t = 0; t < ticks; t++) {
    const a = performance.now();
    for (const b of brains) w.setInput(b.id, b.update(DT));
    const m = performance.now();
    w.step(DT);
    events += w.drainEvents().length;
    const e = performance.now();
    botMs += m - a; simMs += e - m;
  }
  return { ticks, sim: simMs / ticks, bots: botMs / ticks, events };
}
const b = bench();

console.log(lines.join('\n'));
console.log(`\nbot tests: ${passed} passed, ${failed} failed`);
console.log(`benchmark: 10 hard bots FFA, 30 Hz, ${b.ticks} ticks -> World.step ${b.sim.toFixed(3)} ms/tick, 10 BotBrains ${b.bots.toFixed(3)} ms/tick, total ${(b.sim + b.bots).toFixed(3)} ms/tick (${b.events} events)`);
if (failed) process.exit(1);
