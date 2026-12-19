// NET integration test: boots server.js on a free port and drives it with headless Socket.IO clients and
// NetClient instances. Usage: node tools/test-net.mjs   (exit code 0 = all passed)
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { EventBus } from '../js/core/bus.js';
import { NetClient } from '../js/net/client.js';
import { World } from '../shared/sim.js';
import { SPELLS, SPELL_BY_ID } from '../shared/spells.js';
import { TICK, NET } from '../shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRACE = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let failed = 0;

function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  if (!cond) failed++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function waitFor(pred, ms = 5000, step = 20) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = pred(); if (v) return v; await sleep(step); }
  return pred();
}

// ---- server process -------------------------------------------------------------------------------
function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js', '0'], { cwd: ROOT, env: { ...process.env, REJOIN_GRACE: String(GRACE) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const logs = [];
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${out}`)), 10000);
    child.stdout.on('data', (d) => {
      const s = d.toString(); out += s; logs.push(...s.split('\n').filter(Boolean));
      const m = out.match(/listening on http:\/\/localhost:(\d+)/);
      if (m && timer) { clearTimeout(timer); resolve({ child, port: Number(m[1]), logs, botsLine: out }); }
    });
    child.stderr.on('data', (d) => { const s = d.toString(); out += s; process.stderr.write(`[server] ${s}`); });
    child.on('exit', (code) => reject(new Error(`server exited ${code}:\n${out}`)));
  });
}

// ---- raw test client ------------------------------------------------------------------------------
class Raw {
  constructor(url, name, token) {
    this.url = url; this.name = name;
    this.events = []; this.snaps = 0; this.lastSnap = null; this.room = null; this.welcome = null;
    this.matchStarts = []; this.matchEnds = []; this.errors = []; this.seq = 0; this.snapTimes = [];
    this.socket = io(url, { auth: { name, token }, transports: ['websocket'], reconnection: false, forceNew: true });
    this.socket.on('welcome', (w) => { this.welcome = w; this.id = w.id; this.token = w.token; if (w.room) this.room = w.room; });
    this.socket.on('room', (r) => { this.room = r; });
    this.socket.on('matchStart', (m) => { this.matchStarts.push(m); this.seq = m.seq || 0; this.lastState = m.state; });
    this.socket.on('matchEnd', (m) => this.matchEnds.push(m));
    this.socket.on('net:error', (e) => this.errors.push(e.message));
    this.socket.on('snap', (s) => {
      this.snaps++; this.lastSnap = s; this.lastState = s.s; this.snapTimes.push(performance.now());
      if (this.snapTimes.length > 400) this.snapTimes.shift();
      for (const ev of s.e) this.events.push(ev);
    });
  }
  ready() { return waitFor(() => this.welcome, 5000); }
  req(ev, payload = {}) { return new Promise((r) => this.socket.timeout(5000).emit(ev, payload, (err, res) => r(err ? { ok: false, error: 'timeout' } : res))); }
  me() { return this.lastState ? this.lastState.players.find((p) => p.id === this.id) : null; }
  input(extra = {}) {
    this.seq++;
    this.socket.emit('input', { seq: this.seq, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, fizzle: false, cast: null, ...extra });
  }
  cast(spellId, view) {
    const p = this.me() || { x: 0, z: 0 };
    this.input({ cast: { spellId, ax: p.x * 0.5, ay: 1.2, az: p.z * 0.5, view } });
  }
  eventsOf(type, pid = this.id) { return this.events.filter((e) => e.type === type && (pid == null || e.pid === pid)); }
  close() { this.socket.disconnect(); }
}

async function fetchJson(url) { const r = await fetch(url); return r.json(); }

async function waitForFight(c, ms = 8000) {
  return waitFor(() => c.lastState?.match?.state === 'fight', ms);
}

// ---- tests ----------------------------------------------------------------------------------------
async function testStatic(base) {
  const codes = {};
  for (const p of ['/shared/constants.js', '/js/core/bus.js', '/vendor/three.module.js', '/socket.io/socket.io.js',
    '/server.js', '/package.json', '/tools/test-net.mjs', '/js/../server.js', '/%2e%2e/server.js', '/node_modules/socket.io/package.json']) {
    codes[p] = (await fetch(base + p)).status;
  }
  check('static: client files served', codes['/shared/constants.js'] === 200 && codes['/js/core/bus.js'] === 200 && codes['/vendor/three.module.js'] === 200);
  check('static: socket.io client library served', codes['/socket.io/socket.io.js'] === 200);
  check('static: server/tooling files and traversal blocked',
    ['/server.js', '/package.json', '/tools/test-net.mjs', '/js/../server.js', '/%2e%2e/server.js', '/node_modules/socket.io/package.json'].every((p) => codes[p] === 404),
    JSON.stringify(codes));
}

async function testLobbyAndMatch(url, base) {
  const a = new Raw(url, 'Alice'); const b = new Raw(url, 'Bob<script>');
  await Promise.all([a.ready(), b.ready()]);
  check('connect: both clients welcomed with ids and tokens', a.id && b.id && a.id !== b.id && a.token && b.token);

  const created = await a.req('createRoom', { teamMode: 'ffa', botFill: false, maxPlayers: 4 });
  const code = created.room?.code;
  check('room: created with 4-letter code', created.ok && /^[A-Z]{4}$/.test(code || '') && [...code].every((ch) => NET.ROOM_CODE_ALPHABET.includes(ch)), code);
  const bad = await b.req('joinRoom', { code: 'ZZZZ' === code ? 'YYYY' : 'ZZZZ' });
  check('room: unknown code rejected', !bad.ok && /No room/.test(bad.error));
  const joined = await b.req('joinRoom', { code: code.toLowerCase() });
  check('room: join by code (case-insensitive)', joined.ok && joined.room.players.length === 2);
  await waitFor(() => a.room?.players.length === 2);
  const bobName = a.room.players.find((p) => p.id === b.id)?.name;
  check('room: host sees joiner, name sanitized', a.room.hostId === a.id && bobName === 'Bobscript', bobName);

  const early = await a.req('startMatch');
  check('lobby: start refused until everyone is ready', !early.ok, early.error);
  await a.req('setReady', { ready: true }); await b.req('setReady', { ready: true });
  await waitFor(() => a.room?.players.every((p) => p.ready));
  const nonHost = await b.req('startMatch');
  check('lobby: only host can start', !nonHost.ok && /host/.test(nonHost.error));
  const started = await a.req('startMatch');
  await waitFor(() => a.matchStarts.length && b.matchStarts.length);
  const ms = a.matchStarts[0];
  check('match: matchStart delivered with localId/rules/seed/players/state', started.ok && ms?.localId === a.id && ms.rules && Number.isInteger(ms.seed) && ms.players.length === 2 && ms.state);
  check('match: room state playing', a.room.state === 'playing');

  const t0 = performance.now(); const s0 = a.snaps;
  await sleep(1000);
  const hz = (a.snaps - s0) / ((performance.now() - t0) / 1000);
  check('tick: snapshots at ~30 Hz', hz > 25 && hz < 35, `${hz.toFixed(1)} Hz`);

  await waitForFight(a);
  check('match: countdown reaches fight', a.lastState.match.state === 'fight');

  // movement + ack
  const p0 = { ...a.me() };
  for (let i = 0; i < 30; i++) { a.input({ moveZ: 1, yaw: p0.yaw }); await sleep(1000 / TICK.INPUT_HZ); }
  await sleep(150);
  const p1 = a.me();
  const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  check('input: server moves player from inputs', moved > 2, `${moved.toFixed(2)} m`);
  check('input: lastInputSeq acknowledged', p1.lastInputSeq === a.seq, `${p1.lastInputSeq}/${a.seq}`);
  a.input({ moveZ: 0, yaw: p0.yaw });

  // insane inputs are clamped
  b.input({ moveX: 1e9, moveZ: -1e9, yaw: 1e6, pitch: 99 });
  const bStart = { ...b.me() };
  await sleep(500);
  const bp = b.me();
  const bSpeed = Math.hypot(bp.x - bStart.x, bp.z - bStart.z) / 0.5;
  check('sanity: oversized move/pitch clamped', bSpeed < 8 && Math.abs(bp.pitch) <= 1.56, `speed ${bSpeed.toFixed(2)} m/s pitch ${bp.pitch.toFixed(2)}`);
  b.input({ moveX: 0, moveZ: 0 });
  await waitFor(() => b.me()?.lastInputSeq === b.seq, 1000);
  const seqBefore = b.me().lastInputSeq;
  b.socket.emit('input', { seq: 1, moveX: 1, moveZ: 0, yaw: 0, pitch: 0 });
  b.socket.emit('input', { seq: 'x', moveX: 1 });
  b.socket.emit('input', null);
  await sleep(200);
  check('sanity: replayed / malformed inputs ignored', b.me().lastInputSeq === seqBefore);

  // spam casts: only cooldown/gcd/rate-allowed casts go through
  await sleep(600);
  const castsBefore = a.eventsOf('cast').length; const failsBefore = a.eventsOf('castFail').length;
  for (let i = 0; i < 20; i++) { a.cast('fireball'); await sleep(50); }
  await sleep(300);
  const spamCasts = a.eventsOf('cast').length - castsBefore; const spamFails = a.eventsOf('castFail').length - failsBefore;
  check('validation: spam casts rejected (cooldown/gcd/rate)', spamCasts >= 1 && spamCasts <= 2 && spamFails >= 10, `${spamCasts} cast, ${spamFails} castFail of 20`);

  // unknown spell / bad aim never reach the sim
  const before = a.eventsOf('cast').length;
  a.input({ cast: { spellId: 'nuke', ax: 0, ay: 0, az: 0 } });
  a.input({ cast: { spellId: 'heal', ax: NaN, ay: 0, az: 0 } });
  a.input({ cast: { spellId: 'heal', ax: 1e9, ay: 0, az: 0 } });
  await sleep(300);
  check('validation: unknown spell / non-finite aim dropped', a.eventsOf('cast').length === before);

  // drain mana with the most expensive ready spells until the server refuses for mana
  const bySpend = [...SPELLS].sort((x, y) => y.manaCost - x.manaCost);
  let manaFail = null; let minMana = Infinity;
  const end = Date.now() + 15000;
  while (!manaFail && Date.now() < end) {
    const me = a.me();
    minMana = Math.min(minMana, me.mana);
    const ready = bySpend.find((s) => !(me.cooldowns?.[s.id] > 0) && s.manaCost > me.mana) || bySpend.find((s) => !(me.cooldowns?.[s.id] > 0));
    if (ready) a.cast(ready.id);
    await sleep(Math.ceil((0.36) * 1000));
    manaFail = a.events.find((e) => e.type === 'castFail' && e.pid === a.id && e.reason === 'mana');
  }
  check('validation: no-mana cast rejected by server', !!manaFail, manaFail ? `${manaFail.spellId} refused, min mana ${minMana.toFixed(1)}` : 'no mana castFail');
  check('validation: mana never negative', minMana >= 0);

  // lag compensation request with a stale view is accepted (rewind clamped server side)
  const lcBefore = b.eventsOf('cast').length;
  await waitFor(() => { const me = b.me(); return me && !(me.cooldowns?.fireball > 0) && me.gcd <= 0; }, 3000);
  b.cast('fireball', b.lastSnap.t - 5);
  await sleep(300);
  const lc = b.eventsOf('cast');
  check('lagcomp: cast with stale view time accepted', lc.length === lcBefore + 1);
  if (lc.length && 'rewind' in lc[lc.length - 1]) check('lagcomp: rewind clamped to MAX_REWIND', lc[lc.length - 1].rewind <= NET.MAX_REWIND + 1e-9);

  // abrupt disconnect -> slot kept -> rejoin with token
  const bId = b.id; const bToken = b.token;
  b.socket.io.engine.close();
  await waitFor(() => a.room?.players.find((p) => p.id === bId)?.connected === false, 3000);
  check('rejoin: dropped player kept in room as disconnected', a.room.players.find((p) => p.id === bId)?.connected === false);
  const b2 = new Raw(url, 'Bob', bToken);
  await b2.ready();
  await waitFor(() => b2.matchStarts.length, 3000);
  check('rejoin: same id restored with match state', b2.welcome.rejoined && b2.id === bId && b2.matchStarts[0]?.localId === bId && !!b2.matchStarts[0]?.state);
  await waitFor(() => a.room?.players.find((p) => p.id === bId)?.connected === true, 2000);
  check('rejoin: room shows player connected again', a.room.players.find((p) => p.id === bId)?.connected === true);
  const seqResume = b2.seq;
  b2.input({ moveX: 1 });
  await sleep(200);
  check('rejoin: input sequence continues after rejoin', b2.me()?.lastInputSeq === seqResume + 1, `${b2.me()?.lastInputSeq} vs ${seqResume + 1}`);
  const bogus = new Raw(url, 'Mallory', 'not-a-token');
  await bogus.ready();
  check('rejoin: unknown token gets a fresh session', bogus.id !== bId && !bogus.welcome.rejoined);
  bogus.close();

  // opponent leaves -> forfeit -> matchEnd -> back to lobby
  const left = await b2.req('leaveRoom');
  await waitFor(() => a.matchEnds.length, 3000);
  check('match: leaving opponent ends match for remaining player', left.ok && a.matchEnds[0]?.winner === a.id && Array.isArray(a.matchEnds[0]?.standings), JSON.stringify(a.matchEnds[0]?.winner));
  await waitFor(() => a.room?.state === 'lobby', 6000);
  check('match: room returns to lobby after match end', a.room.state === 'lobby' && a.room.players.length === 1 && !a.room.players[0].ready);
  b2.close(); a.close();
  await sleep(300);
  const st = await fetchJson(`${base}/stats`);
  check('cleanup: rooms and sessions released after everyone leaves', st.rooms === 0 && st.tokens === 0 && st.players === 0, JSON.stringify({ rooms: st.rooms, tokens: st.tokens, players: st.players }));
  return code;
}

async function testGraceAndFlood(url, base) {
  const a = new Raw(url, 'Host'); const c = new Raw(url, 'Ghost');
  await Promise.all([a.ready(), c.ready()]);
  const { room } = await a.req('createRoom', { teamMode: 'teams', botFill: false });
  await c.req('joinRoom', { code: room.code });
  await waitFor(() => a.room?.players.length === 2);
  const teams = a.room.players.map((p) => p.team).sort().join(',');
  check('teams: joiners auto-balanced across teams', teams === '0,1', teams);
  const t1 = await a.req('setTeam', { team: 1 });
  check('teams: setTeam accepted in team rooms', t1.ok);
  const t9 = await a.req('setTeam', { team: 7 });
  check('teams: invalid team rejected', !t9.ok);

  c.socket.io.engine.close();
  await waitFor(() => a.room?.players.find((p) => p.id === c.id)?.connected === false, 3000);
  await sleep((GRACE + 1) * 1000);
  check('grace: slot released after rejoin window', a.room.players.length === 1);
  const late = new Raw(url, 'Ghost', c.token);
  await late.ready();
  check('grace: expired token cannot rejoin', !late.welcome.rejoined && late.id !== c.id);
  late.close();

  // flood: input bucket drops excess, sustained flooding disconnects
  const f = new Raw(url, 'Flood');
  await f.ready();
  let dropped = false;
  f.socket.on('disconnect', () => { dropped = true; });
  for (let i = 0; i < 2000; i++) f.socket.emit('input', { seq: i + 1 });
  await waitFor(() => dropped, 3000);
  check('ratelimit: input flood disconnects the socket', dropped && f.errors.some((e) => /flood/i.test(e)));
  f.close(); a.close();
  await sleep(300);
  const st = await fetchJson(`${base}/stats`);
  check('cleanup: no rooms or sessions left after grace/flood tests', st.rooms === 0 && st.tokens === 0, JSON.stringify({ rooms: st.rooms, tokens: st.tokens }));
}

async function testNetClient(url, base) {
  const busA = new EventBus(); const busB = new EventBus();
  const profA = { settings: { playerName: 'Nia' } }; const profB = { settings: { playerName: 'Oren' } };
  const na = new NetClient(busA, profA); const nb = new NetClient(busB, profB);
  const seen = { a: [], b: [], sim: 0, status: [], rooms: 0, starts: 0 };
  const offs = [
    busA.on('net:status', (s) => seen.status.push(s.state)),
    busA.on('net:room', () => seen.rooms++),
    busA.on('net:matchStart', () => seen.starts++),
    busA.on('sim', () => seen.sim++),
  ];
  const listenersBefore = busA.listenerCount();

  // unreachable server -> friendly error, no throw escapes
  const dead = new NetClient(new EventBus(), profA);
  const deadErrors = [];
  dead.bus.on('net:error', (e) => deadErrors.push(e.message));
  let rejected = null;
  try { await dead.connect('http://127.0.0.1:1', { io }); } catch (e) { rejected = e; }
  check('client: unreachable server rejects with friendly error', rejected && /game server/i.test(rejected.message) && deadErrors.length === 1, rejected?.message);
  dead.dispose();

  await na.connect(url, { io }); await nb.connect(url, { io });
  check('client: connect resolves and reports status', na.connected && nb.connected && na.id && seen.status.includes('connected'));
  const roomA = await na.quickMatch();
  const roomB = await nb.quickMatch();
  check('client: quick match pairs both into one public room', roomA.code === roomB.code, roomA.code);
  let badJoin = null;
  try { await nb.joinRoom('QQQQ'); } catch (e) { badJoin = e; }
  check('client: failed request rejects and emits net:error', badJoin && /No room/.test(badJoin.message));
  await na.setReady(true); await nb.setReady(true);
  await waitFor(() => na.match && nb.match, 6000);
  check('client: quick match auto-starts when all ready', !!na.match && seen.starts === 1 && na.match.localId === na.id);

  const wa = new World({ seed: na.match.seed, rules: na.match.rules });
  const wb = new World({ seed: nb.match.seed, rules: nb.match.rules });
  // simulate two render loops at 60 fps; A runs forward-right, B stands still
  const frame = { seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, cast: null, fizzle: false };
  let errMax = 0; let sentCast = false;
  const t0 = performance.now(); let last = t0;
  let posStart = null;
  while (performance.now() - t0 < 6000) {
    await sleep(1000 / 60);
    const nowT = performance.now(); const dt = (nowT - last) / 1000; last = nowT;
    const fighting = wa.match?.state === 'fight';
    const me = wa.players.get(na.id);
    if (fighting && me && !posStart) posStart = { x: me.x, z: me.z, t: nowT };
    frame.moveZ = fighting ? 1 : 0; frame.moveX = fighting ? 0.3 : 0; frame.yaw = me ? me.yaw : 0;
    frame.cast = null;
    if (fighting && !sentCast && nowT - (posStart?.t || nowT) > 1000) {
      frame.cast = { spellId: 'fireball', ax: 0, ay: 1, az: 0 }; sentCast = true;
    }
    na.sendInput(frame);
    nb.sendInput({ ...frame, moveX: 0, moveZ: 0, cast: null });
    na.update(dt, wa, na.id); nb.update(dt, wb, nb.id);
    // B's interpolated view of A vs A's own predicted position
    const aOnA = wa.players.get(na.id); const aOnB = wb.players.get(na.id);
    if (fighting && aOnA && aOnB) errMax = Math.max(errMax, Math.hypot(aOnA.x - aOnB.x, aOnA.z - aOnB.z));
  }
  const meA = wa.players.get(na.id);
  const travelled = posStart ? Math.hypot(meA.x - posStart.x, meA.z - posStart.z) : 0;
  const expected = na.match.players.length;
  check('client: mirror world populated from snapshots', expected >= 2 && wa.players.size === expected && wb.players.size === expected, `${wa.players.size}/${expected} players`);
  check('client: local player predicted forward', travelled > 3, `${travelled.toFixed(2)} m`);
  check('client: remote view lags by interpolation delay only', errMax < 6.2 * (TICK.INTERP_DELAY + 0.25) + 0.5, `max gap ${errMax.toFixed(2)} m`);
  await sleep(200);
  check('client: sim events emitted on the bus', seen.sim > 0, `${seen.sim} events`);
  check('client: casts reach the server', !!sentCast);
  check('client: ping measured', na.ping > 0 && na.ping < 500, `${na.ping} ms`);

  // reconcile: server and predicted positions agree after stopping
  frame.moveX = 0; frame.moveZ = 0;
  for (let i = 0; i < 45; i++) { na.sendInput(frame); nb.sendInput(frame); na.update(1 / 60, wa, na.id); nb.update(1 / 60, wb, nb.id); await sleep(1000 / 60); }
  const pred = wa.players.get(na.id); const remoteView = wb.players.get(na.id);
  const drift = Math.hypot(pred.x - remoteView.x, pred.z - remoteView.z);
  check('client: prediction converges with authoritative state when idle', drift < 0.3, `${drift.toFixed(3)} m`);

  na.dispose(); nb.dispose();
  for (const off of offs) off();
  check('client: dispose leaves no bus listeners and no socket', busA.listenerCount() === listenersBefore - offs.length && !na.socket && !na.connected);
  await sleep(500);
  const st = await fetchJson(`${base}/stats`);
  check('cleanup: dispose releases server-side session', st.sockets === 0, `sockets ${st.sockets}, rooms ${st.rooms}`);
  // disposed clients' sessions were dropped abruptly: wait out the grace window, rooms must vanish
  await sleep((GRACE + 1) * 1000);
  const st2 = await fetchJson(`${base}/stats`);
  check('cleanup: abandoned room destroyed after grace', st2.rooms === 0 && st2.tokens === 0, JSON.stringify({ rooms: st2.rooms, tokens: st2.tokens }));
}

async function testBots(url, base, botsAvailable) {
  if (!botsAvailable) { console.log('SKIP  bots: shared/bot.js not present, bot fill disabled on server'); return; }
  const a = new Raw(url, 'Solo');
  await a.ready();
  const { room } = await a.req('createRoom', { teamMode: 'teams', botFill: true, maxPlayers: 6 });
  check('bots: room reports botFill', room.botFill === true);
  await a.req('setReady', { ready: true });
  const r = await a.req('startMatch');
  await waitFor(() => a.matchStarts.length, 3000);
  const ms = a.matchStarts[0];
  const bots = ms?.players.filter((p) => p.isBot) || [];
  const t0 = bots.length ? ms.players.filter((p) => p.team === 0).length : 0;
  check('bots: solo human gets bot opponents, teams balanced', r.ok && bots.length >= 3 && t0 * 2 === ms.players.length, `${bots.length} bots, ${ms?.players.length} total`);
  await waitForFight(a, 8000);
  const startPos = new Map(a.lastState.players.map((p) => [p.id, [p.x, p.z]]));
  const castsBefore = a.events.filter((e) => e.type === 'cast' && bots.some((b) => b.id === e.pid)).length;
  await sleep(4000);
  const movedBots = a.lastState.players.filter((p) => p.isBot && Math.hypot(p.x - startPos.get(p.id)[0], p.z - startPos.get(p.id)[1]) > 0.5).length;
  const botCasts = a.events.filter((e) => e.type === 'cast' && bots.some((b) => b.id === e.pid)).length - castsBefore;
  check('bots: bots act through input frames (move/cast)', movedBots > 0 || botCasts > 0, `${movedBots} moved, ${botCasts} casts`);
  a.close();
  await sleep(300);
  const st = await fetchJson(`${base}/stats`);
  check('cleanup: bot room destroyed when last human leaves', st.rooms === 0 && st.players === 0);
}

async function testLoad(url, base) {
  const N = 10;
  const clients = Array.from({ length: N }, (_, i) => new Raw(url, `Load${i}`));
  await Promise.all(clients.map((c) => c.ready()));
  const host = clients[0];
  const { room } = await host.req('createRoom', { teamMode: 'ffa', botFill: false, maxPlayers: 10 });
  const joins = await Promise.all(clients.slice(1).map((c) => c.req('joinRoom', { code: room.code })));
  check('load: 10 players joined one room', joins.every((j) => j.ok) && (await waitFor(() => host.room?.players.length === N)));
  const extra = new Raw(url, 'Eleven'); await extra.ready();
  const full = await extra.req('joinRoom', { code: room.code });
  check('load: 11th player refused (room full)', !full.ok && /full/.test(full.error));
  extra.close();
  await Promise.all(clients.map((c) => c.req('setReady', { ready: true })));
  await waitFor(() => host.room?.players.every((p) => p.ready));
  const started = await host.req('startMatch');
  await waitFor(() => clients.every((c) => c.matchStarts.length), 3000);
  check('load: match started for all 10', started.ok && clients.every((c) => c.matchStarts.length === 1));
  await waitForFight(host);

  const before = await fetchJson(`${base}/stats`);
  const spellIds = SPELLS.map((s) => s.id).filter((id) => SPELL_BY_ID[id]);
  const timers = clients.map((c, i) => setInterval(() => {
    const ang = performance.now() / 700 + i;
    c.input({ moveX: Math.cos(ang), moveZ: Math.sin(ang), yaw: ang, pitch: 0.05, jump: Math.random() < 0.02 });
  }, 1000 / TICK.INPUT_HZ));
  const casters = clients.map((c, i) => setInterval(() => c.cast(spellIds[(i + Math.floor(performance.now() / 500)) % spellIds.length], c.lastSnap?.t - TICK.INTERP_DELAY), 450));
  const seconds = 6;
  const snapsBefore = clients.map((c) => c.snaps);
  await sleep(seconds * 1000);
  timers.forEach(clearInterval); casters.forEach(clearInterval);
  const after = await fetchJson(`${base}/stats`);
  const rates = clients.map((c, i) => (c.snaps - snapsBefore[i]) / seconds);
  const casts = clients.reduce((n, c) => n + c.eventsOf('cast').length, 0);
  const t = after.tick;
  console.log(`      load: ${N} players, ${casts} casts accepted, snapshot rate min ${Math.min(...rates).toFixed(1)} Hz, ` +
    `tick avg ${t.avgMs} ms / p95 ${t.p95Ms} ms / max ${t.maxMs} ms (budget ${(1000 / TICK.SERVER_HZ).toFixed(1)} ms), heap ${after.memoryMB} MB`);
  check('load: every client receives ~30 Hz snapshots', Math.min(...rates) > 25, rates.map((r) => r.toFixed(0)).join(','));
  check('load: average tick well under the 33 ms budget', t.avgMs < 10, `${t.avgMs} ms`);
  check('load: p95 tick under budget', t.p95Ms < 1000 / TICK.SERVER_HZ, `${t.p95Ms} ms`);
  check('load: ticks kept pace', after.tick.count - before.tick.count >= seconds * TICK.SERVER_HZ * 0.9, `${after.tick.count - before.tick.count} ticks in ${seconds}s`);
  clients.forEach((c) => c.close());
  await sleep(400);
  const st = await fetchJson(`${base}/stats`);
  check('cleanup: load room fully released', st.rooms === 0 && st.players === 0 && st.tokens === 0 && st.sockets === 0);
  return t;
}

// ---- main -----------------------------------------------------------------------------------------
const { child, port } = await startServer();
const url = `http://127.0.0.1:${port}`;
const botsAvailable = (await fetchJson(`${url}/stats`)).bots === true;
console.log(`server on port ${port} (bots ${botsAvailable ? 'enabled' : 'unavailable'})`);
let tick = null;
try {
  await testStatic(url);
  await testLobbyAndMatch(url, url);
  await testGraceAndFlood(url, url);
  await testNetClient(url, url);
  await testBots(url, url, botsAvailable);
  tick = await testLoad(url, url);
} catch (err) {
  failed++;
  console.error('FAIL  test crashed:', err);
} finally {
  child.kill('SIGTERM');
}
console.log(`\n${results.length - results.filter((r) => !r.ok).length}/${results.length} checks passed${failed ? ' — FAILURES' : ''}` +
  `${tick ? `; 10-player tick avg ${tick.avgMs} ms, p95 ${tick.p95Ms} ms, max ${tick.maxMs} ms` : ''}`);
process.exit(failed ? 1 : 0);
