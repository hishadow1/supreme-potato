// RUNE DUEL authoritative multiplayer server.
// Node + Socket.IO 4.8: serves the static client and runs one authoritative World per room at TICK.SERVER_HZ.
// Usage: node server.js [port]   (env PORT, HOST also honoured; PORT=0 picks a free port)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { TICK, NET, MATCH } from './shared/constants.js';
import { clamp, wrapAngle } from './shared/math.js';
import { spawnOrder, SPAWNS } from './shared/arena-layout.js';
import { World, createInputFrame } from './shared/sim.js';
import { SPELL_BY_ID } from './shared/spells.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TICK_DT = 1 / TICK.SERVER_HZ;
const MAX_CATCHUP_TICKS = 4;
const NAME_MAX = 16;
const MAX_PITCH = 1.55;
const AIM_LIMIT = 500;             // |aim coordinate| sanity bound (m)
const CONTROL_PER_SEC = 12;        // lobby/control messages per second per socket
const FLOOD_STRIKES = 300;         // dropped messages within FLOOD_WINDOW before the socket is cut
const FLOOD_WINDOW = 10;
const MATCH_END_LINGER = MATCH.ROUND_END_DELAY; // seconds the final state keeps streaming before returning to lobby
const QUICK_AUTOSTART_DELAY = 2;   // seconds a fully-ready quick-match lobby waits before starting
const BOT_DIFFICULTY = 'medium';
const BOT_NAMES = ['Ember', 'Frost', 'Volt', 'Sable', 'Thorn', 'Wisp', 'Cinder', 'Gale', 'Rook', 'Nyx'];

// ---- optional bot AI ---------------------------------------------------------------------------
let BotBrain = null;
try {
  ({ BotBrain } = await import('./shared/bot.js'));
} catch (err) {
  if (err?.code !== 'ERR_MODULE_NOT_FOUND') console.warn('[server] shared/bot.js failed to load, bot fill disabled:', err.message);
}

// ---- static files ------------------------------------------------------------------------------
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.glb': 'model/gltf-binary', '.webmanifest': 'application/manifest+json',
};
const STATIC_DIRS = ['js', 'shared', 'vendor', 'assets'];
const STATIC_FILES = new Set(['index.html', 'favicon.ico', 'manifest.webmanifest']);

function resolveStatic(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath.split('?')[0]); } catch { return null; }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.includes('\0')) return null;
  const norm = path.posix.normalize(rel).replace(/^\/+/, '');
  if (norm.startsWith('..')) return null;
  const top = norm.split('/')[0];
  if (!(STATIC_FILES.has(norm) || (STATIC_DIRS.includes(top) && norm.length > top.length + 1))) return null;
  const file = path.join(ROOT, norm);
  if (!file.startsWith(ROOT + path.sep)) return null;
  return file;
}

// ---- helpers -------------------------------------------------------------------------------------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function cleanName(raw) {
  const s = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, NAME_MAX) : '';
  return s || 'Wizard';
}

class Bucket {
  constructor(rate, burst = rate) { this.rate = rate; this.burst = burst; this.tokens = burst; this.last = performance.now(); }
  take() {
    const now = performance.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

// ---- server ------------------------------------------------------------------------------------
export function createGameServer({ port = NET.DEFAULT_PORT, host, log = console.log } = {}) {
  const rooms = new Map();        // code -> Room
  const tokens = new Map();       // rejoin token -> Member
  let nextPlayer = 1;
  let nextRoomSeq = 1;
  const tickStats = { samples: new Float64Array(300), n: 0, idx: 0, max: 0, ticks: 0, lastMs: 0 };

  const httpServer = http.createServer((req, res) => {
    const url = req.url || '/';
    if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }
    if (url === '/stats') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(stats()));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    const file = resolveStatic(url);
    if (!file) { res.writeHead(404); res.end('Not found'); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, {
        'Content-Type': STATIC_TYPES[path.extname(file)] || 'application/octet-stream',
        'Content-Length': st.size, 'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
  });

  const io = new Server(httpServer, {
    serveClient: true,
    cors: { origin: true },
    maxHttpBufferSize: 16 * 1024,
    pingInterval: 10000,
    pingTimeout: 8000,
  });

  // ---- rooms -----------------------------------------------------------------------------------
  function makeCode() {
    const A = NET.ROOM_CODE_ALPHABET;
    for (let tries = 0; tries < 1000; tries++) {
      let c = '';
      for (let i = 0; i < NET.ROOM_CODE_LEN; i++) c += A[crypto.randomInt(A.length)];
      if (!rooms.has(c)) return c;
    }
    throw new Error('room code space exhausted');
  }

  function createRoom({ teamMode, botFill, maxPlayers, isPublic }) {
    const room = {
      code: makeCode(),
      seq: nextRoomSeq++,
      hostId: null,
      state: 'lobby',
      teamMode: teamMode === 'teams' ? 'teams' : 'ffa',
      botFill: botFill !== false && !!BotBrain,
      maxPlayers: clamp(Math.round(num(maxPlayers, MATCH.MAX_PLAYERS)), 2, MATCH.MAX_PLAYERS),
      isPublic: !!isPublic,
      members: new Map(),        // pid -> Member (humans and bots)
      world: null,
      bots: new Map(),           // pid -> BotBrain
      accum: 0,
      endT: -1,                  // seconds left in the post-match linger, -1 when not ended
      autoStartT: -1,
      pendingEvents: [],         // server-generated sim events (castFail rejections) for the next snapshot
    };
    rooms.set(room.code, room);
    return room;
  }

  function humans(room) { let n = 0; for (const m of room.members.values()) if (!m.isBot) n++; return n; }

  function roomView(room) {
    const players = [];
    for (const m of room.members.values()) {
      players.push({ id: m.id, name: m.name, ready: m.ready, team: m.team, isBot: m.isBot, connected: m.connected, colorIndex: m.colorIndex });
    }
    return {
      code: room.code, hostId: room.hostId, state: room.state, teamMode: room.teamMode,
      botFill: room.botFill, maxPlayers: room.maxPlayers, players,
    };
  }

  function broadcastRoom(room) { io.to(room.code).emit('room', roomView(room)); }

  function freeColor(room) {
    const used = new Set(); for (const m of room.members.values()) used.add(m.colorIndex);
    for (let i = 0; i < MATCH.MAX_PLAYERS; i++) if (!used.has(i)) return i;
    return 0;
  }

  function smallerTeam(room) {
    const c = [0, 0];
    for (const m of room.members.values()) if (m.team === 0 || m.team === 1) c[m.team]++;
    return c[1] < c[0] ? 1 : 0;
  }

  function addMember(room, member) {
    member.room = room;
    member.ready = false;
    member.colorIndex = freeColor(room);
    member.team = room.teamMode === 'teams' ? smallerTeam(room) : -1;
    room.members.set(member.id, member);
    if (!room.hostId) room.hostId = member.id;
    if (member.socket) member.socket.join(room.code);
  }

  function pickHost(room) {
    let best = null;
    for (const m of room.members.values()) {
      if (m.isBot) continue;
      if (m.connected) { best = m; break; }
      if (!best) best = m;
    }
    room.hostId = best ? best.id : null;
  }

  function removeMember(room, member, reason) {
    room.members.delete(member.id);
    if (member.token) tokens.delete(member.token);
    member.token = null;
    if (member.socket) { member.socket.leave(room.code); member.socket.data.member = null; }
    member.room = null;
    member.socket = null;
    if (room.world && room.world.hasPlayer(member.id)) room.world.removePlayer(member.id);
    if (room.hostId === member.id) pickHost(room);
    log(`[room ${room.code}] ${member.name} left (${reason})`);
    if (humans(room) === 0) { destroyRoom(room); return; }
    if (room.state === 'playing') checkForfeit(room);
    broadcastRoom(room);
  }

  function destroyRoom(room) {
    for (const m of room.members.values()) {
      if (m.token) tokens.delete(m.token);
      if (m.socket) { m.socket.leave(room.code); m.socket.data.member = null; }
      m.room = null; m.socket = null;
    }
    room.members.clear();
    room.bots.clear();
    room.world = null;
    room.pendingEvents.length = 0;
    rooms.delete(room.code);
    log(`[room ${room.code}] closed`);
  }

  // ---- match lifecycle -------------------------------------------------------------------------
  function canStart(room) {
    let ready = 0; let total = 0;
    for (const m of room.members.values()) {
      if (m.isBot) continue;
      total++;
      if (m.connected && m.ready) ready++;
      else return { ok: false, error: 'Waiting for every wizard to be ready' };
    }
    const withBots = room.botFill ? Math.max(total, botTarget(room, total)) : total;
    if (withBots < 2) return { ok: false, error: 'Need at least 2 players (enable bot fill or invite a friend)' };
    if (room.teamMode === 'teams' && !room.botFill) {
      const c = [0, 0]; for (const m of room.members.values()) if (m.team >= 0) c[m.team]++;
      if (c[0] === 0 || c[1] === 0) return { ok: false, error: 'Both teams need at least one wizard' };
    }
    return { ok: ready === total ? true : false, error: null };
  }

  function botTarget(room, nHumans) {
    if (!room.botFill) return nHumans;
    if (room.teamMode === 'teams') {
      const even = Math.max(4, nHumans + (nHumans % 2));
      return Math.min(even, room.maxPlayers - (room.maxPlayers % 2));
    }
    return Math.min(room.maxPlayers, Math.max(4, nHumans));
  }

  function startMatch(room) {
    const nHumans = humans(room);
    const target = botTarget(room, nHumans);
    for (let i = 0; room.botFill && room.members.size < target; i++) {
      const id = `b${nextPlayer++}`;
      const bot = { id, name: BOT_NAMES[(room.seq + i) % BOT_NAMES.length], isBot: true, connected: true, socket: null, token: null };
      addMember(room, bot);
      bot.ready = true;
    }
    if (room.teamMode === 'teams') balanceBotTeams(room);

    const seed = crypto.randomInt(1, 2 ** 31 - 1);
    const rules = {
      respawn: false, rounds: true, roundsToWin: MATCH.ROUNDS_TO_WIN, teams: room.teamMode === 'teams',
      friendlyFire: false, infiniteMana: false, noCooldowns: false, countdown: MATCH.COUNTDOWN,
      keepHistory: true, timeScale: 1,
    };
    const world = new World({ seed, rules });
    const order = spawnOrder(room.members.size);
    let i = 0;
    for (const m of room.members.values()) {
      const sp = SPAWNS[order[i++ % order.length]];
      world.addPlayer({ id: m.id, name: m.name, team: m.team, isBot: m.isBot, colorIndex: m.colorIndex, spawn: { x: sp.x, z: sp.z, yaw: sp.yaw } });
      m.lastSeq = -1;
      if (m.isBot) room.bots.set(m.id, new BotBrain(world, m.id, BOT_DIFFICULTY, seed + i));
    }
    world.startMatch();
    world.drainEvents();
    room.world = world;
    room.state = 'playing';
    room.accum = 0;
    room.endT = -1;
    room.autoStartT = -1;
    room.pendingEvents.length = 0;
    room.matchInfo = {
      rules, seed,
      players: Array.from(room.members.values(), (m) => ({ id: m.id, name: m.name, team: m.team, isBot: m.isBot, colorIndex: m.colorIndex })),
    };
    for (const m of room.members.values()) if (m.socket) sendMatchStart(room, m);
    broadcastRoom(room);
    log(`[room ${room.code}] match started with ${room.members.size} players (${nHumans} human)`);
  }

  function balanceBotTeams(room) {
    const c = [0, 0];
    for (const m of room.members.values()) if (!m.isBot) c[m.team === 1 ? 1 : 0]++;
    for (const m of room.members.values()) {
      if (!m.isBot) continue;
      m.team = c[1] < c[0] ? 1 : 0;
      c[m.team]++;
    }
  }

  function sendMatchStart(room, m) {
    m.socket.emit('matchStart', { localId: m.id, ...room.matchInfo, t: room.world.time, state: room.world.getState() });
  }

  function standings(room) {
    const w = room.world;
    const list = [];
    for (const p of w.players.values()) {
      if (p.kind === 'dummy') continue;
      const key = w.rules.teams ? p.team : p.id;
      list.push({
        id: p.id, name: p.name, team: p.team, isBot: p.isBot, wins: w.match.wins?.[key] || 0,
        kills: p.stats?.kills || 0, deaths: p.stats?.deaths || 0, damage: Math.round(p.stats?.damage || 0),
        healing: Math.round(p.stats?.healing || 0), casts: p.stats?.casts || 0, hits: p.stats?.hits || 0,
      });
    }
    list.sort((a, b) => b.wins - a.wins || b.kills - a.kills || b.damage - a.damage);
    return list;
  }

  function endMatch(room) {
    room.endT = MATCH_END_LINGER;
    io.to(room.code).emit('matchEnd', { winner: room.world.match.winner ?? null, standings: standings(room) });
    log(`[room ${room.code}] match ended, winner ${room.world.match.winner}`);
  }

  function returnToLobby(room) {
    for (const m of Array.from(room.members.values())) {
      if (m.isBot) { room.members.delete(m.id); continue; }
      if (!m.connected && m.graceT <= 0) { removeMember(room, m, 'timeout'); if (!rooms.has(room.code)) return; continue; }
      m.ready = false;
    }
    room.bots.clear();
    room.world = null;
    room.matchInfo = null;
    room.state = 'lobby';
    room.endT = -1;
    room.pendingEvents.length = 0;
    pickHost(room);
    broadcastRoom(room);
  }

  // Ends the match early when no opponents remain (everyone else left).
  function checkForfeit(room) {
    const w = room.world;
    if (!w || room.endT >= 0) return;
    const sides = new Set();
    for (const m of room.members.values()) sides.add(room.teamMode === 'teams' ? `t${m.team}` : m.id);
    if (sides.size >= 2) return;
    const last = room.members.values().next().value;
    if (last) {
      w.match.state = 'matchEnd';
      w.match.winner = room.teamMode === 'teams' ? last.team : last.id;
    }
    endMatch(room);
  }

  // ---- tick ------------------------------------------------------------------------------------
  function stepRoom(room) {
    const w = room.world;
    for (const [id, brain] of room.bots) if (w.hasPlayer(id)) w.setInput(id, brain.update(TICK_DT));
    w.step(TICK_DT);
    const events = w.drainEvents();
    if (room.pendingEvents.length) { events.unshift(...room.pendingEvents); room.pendingEvents.length = 0; }
    io.to(room.code).emit('snap', { t: w.time, k: w.tick, s: w.getState(), e: events });
    if (room.endT < 0 && w.match.state === 'matchEnd') endMatch(room);
  }

  function tickRooms(dt) {
    for (const room of Array.from(rooms.values())) {
      // grace timers for disconnected humans
      for (const m of Array.from(room.members.values())) {
        if (m.isBot || m.connected) continue;
        m.graceT -= dt;
        if (m.graceT <= 0 && room.state === 'lobby') { removeMember(room, m, 'timeout'); if (!rooms.has(room.code)) break; }
        else if (m.graceT <= 0 && room.endT < 0 && room.state === 'playing') {
          removeMember(room, m, 'timeout'); if (!rooms.has(room.code)) break;
        }
      }
      if (!rooms.has(room.code)) continue;
      let connectedHumans = 0;
      for (const m of room.members.values()) if (!m.isBot && m.connected) connectedHumans++;

      if (room.state === 'lobby') {
        if (room.isPublic && room.autoStartT >= 0) {
          room.autoStartT -= dt;
          if (room.autoStartT <= 0) {
            room.autoStartT = -1;
            if (humans(room) >= 2 && canStart(room).ok) startMatch(room);
          }
        }
        continue;
      }
      if (room.world) {
        if (connectedHumans > 0) stepRoom(room);
        if (room.endT >= 0) {
          room.endT -= dt;
          if (room.endT < 0) returnToLobby(room);
        }
      }
    }
  }

  let loopTimer = null;
  let lastLoop = 0;
  let accum = 0;
  function loop() {
    const now = performance.now();
    accum += Math.min(0.25, (now - lastLoop) / 1000);
    lastLoop = now;
    let n = 0;
    while (accum >= TICK_DT && n < MAX_CATCHUP_TICKS) {
      const t0 = performance.now();
      try { tickRooms(TICK_DT); } catch (err) { console.error('[server] tick failed', err); }
      recordTick(performance.now() - t0);
      accum -= TICK_DT; n++;
    }
    if (n === MAX_CATCHUP_TICKS) accum = 0;
    const wait = Math.max(1, (TICK_DT - accum) * 1000);
    loopTimer = setTimeout(loop, wait);
  }

  function recordTick(ms) {
    const s = tickStats;
    s.samples[s.idx] = ms; s.idx = (s.idx + 1) % s.samples.length; s.n = Math.min(s.n + 1, s.samples.length);
    s.ticks++; s.lastMs = ms; if (ms > s.max) s.max = ms;
  }

  function stats() {
    const s = tickStats;
    const arr = Array.from(s.samples.subarray(0, s.n)).sort((a, b) => a - b);
    const avg = arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
    let players = 0; let playing = 0;
    for (const r of rooms.values()) { players += r.members.size; if (r.state === 'playing') playing++; }
    return {
      rooms: rooms.size, playingRooms: playing, players, sockets: io.engine.clientsCount, tokens: tokens.size,
      tick: {
        hz: TICK.SERVER_HZ, count: s.ticks, avgMs: +avg.toFixed(3),
        p95Ms: +(arr[Math.floor(arr.length * 0.95)] || 0).toFixed(3), maxMs: +s.max.toFixed(3),
      },
      memoryMB: +(process.memoryUsage().heapUsed / 1048576).toFixed(1),
      bots: !!BotBrain,
    };
  }

  // ---- sockets ---------------------------------------------------------------------------------
  function newMember(socket, name) {
    const m = {
      id: `p${nextPlayer++}`, name, isBot: false, connected: true, socket, room: null,
      token: crypto.randomBytes(18).toString('base64url'), ready: false, team: -1, colorIndex: 0, graceT: 0, lastSeq: -1,
    };
    tokens.set(m.token, m);
    return m;
  }

  function welcome(socket, m, rejoined) {
    socket.emit('welcome', { id: m.id, token: m.token, rejoined, room: m.room ? roomView(m.room) : null, bots: !!BotBrain });
    if (m.room && m.room.state === 'playing' && m.room.world) sendMatchStart(m.room, m);
  }

  io.on('connection', (socket) => {
    const auth = isObj(socket.handshake.auth) ? socket.handshake.auth : {};
    const name = cleanName(auth.name);
    const limits = {
      input: new Bucket(NET.MAX_INPUTS_PER_SEC, NET.MAX_INPUTS_PER_SEC),
      cast: new Bucket(NET.MAX_CASTS_PER_SEC, NET.MAX_CASTS_PER_SEC),
      control: new Bucket(CONTROL_PER_SEC, CONTROL_PER_SEC * 2),
      strikes: 0, strikeT: performance.now(),
    };
    socket.data.limits = limits;

    let member = null;
    const prior = typeof auth.token === 'string' ? tokens.get(auth.token) : null;
    if (prior && !prior.isBot && prior.room) {
      // rejoin within the grace window: take over the slot (also kicks a stale duplicate socket)
      if (prior.socket && prior.socket !== socket) {
        const old = prior.socket;
        old.data.member = null;
        old.leave(prior.room.code);
        old.disconnect(true);
      }
      member = prior;
      member.socket = socket;
      member.connected = true;
      member.graceT = 0;
      member.name = auth.name ? name : member.name;
      socket.join(member.room.code);
      log(`[room ${member.room.code}] ${member.name} rejoined`);
      broadcastRoom(member.room);
    } else {
      if (prior) tokens.delete(prior.token);
      member = newMember(socket, name);
    }
    socket.data.member = member;
    welcome(socket, member, member.room != null);

    const strike = () => {
      const now = performance.now();
      if (now - limits.strikeT > FLOOD_WINDOW * 1000) { limits.strikes = 0; limits.strikeT = now; }
      if (++limits.strikes > FLOOD_STRIKES) {
        socket.emit('net:error', { message: 'Disconnected for flooding the server' });
        socket.disconnect(true);
      }
    };
    const control = (fn) => (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = undefined; }
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!limits.control.take()) { strike(); reply({ ok: false, error: 'Slow down' }); return; }
      const m = socket.data.member;
      if (!m) { reply({ ok: false, error: 'Session expired, reconnect' }); return; }
      try { reply(fn(m, isObj(payload) ? payload : {}) || { ok: true }); } catch (err) {
        console.error('[server] handler failed', err);
        reply({ ok: false, error: 'Server error' });
      }
    };
    const leaveCurrent = (m, reason) => {
      if (!m.room) return;
      const room = m.room;
      removeMember(room, m, reason);
      // a leaving member keeps its session (and a fresh token) for the next room
      m.token = crypto.randomBytes(18).toString('base64url');
      tokens.set(m.token, m);
      m.socket = socket;
      socket.data.member = m;
      socket.emit('welcome', { id: m.id, token: m.token, rejoined: false, room: null, bots: !!BotBrain });
    };

    socket.on('createRoom', control((m, p) => {
      leaveCurrent(m, 'switched room');
      const room = createRoom({ teamMode: p.teamMode, botFill: p.botFill, maxPlayers: p.maxPlayers, isPublic: false });
      addMember(room, m);
      broadcastRoom(room);
      log(`[room ${room.code}] created by ${m.name}`);
      return { ok: true, room: roomView(room) };
    }));

    socket.on('joinRoom', control((m, p) => {
      const code = typeof p.code === 'string' ? p.code.trim().toUpperCase() : '';
      if (m.room && m.room.code === code) return { ok: true, room: roomView(m.room) };
      const room = rooms.get(code);
      if (!room) return { ok: false, error: `No room with code ${code || '????'}` };
      if (room.state !== 'lobby') return { ok: false, error: 'That match is already in progress' };
      if (room.members.size >= room.maxPlayers) return { ok: false, error: 'That room is full' };
      leaveCurrent(m, 'switched room');
      addMember(room, m);
      broadcastRoom(room);
      return { ok: true, room: roomView(room) };
    }));

    socket.on('quickMatch', control((m) => {
      if (m.room && m.room.isPublic && m.room.state === 'lobby') return { ok: true, room: roomView(m.room) };
      let best = null;
      for (const r of rooms.values()) {
        if (!r.isPublic || r.state !== 'lobby' || r.members.size >= r.maxPlayers || r === m.room) continue;
        if (!best || r.members.size > best.members.size) best = r;
      }
      leaveCurrent(m, 'quick match');
      const room = best || createRoom({ teamMode: 'ffa', botFill: true, maxPlayers: MATCH.MAX_PLAYERS, isPublic: true });
      addMember(room, m);
      broadcastRoom(room);
      return { ok: true, room: roomView(room) };
    }));

    socket.on('setReady', control((m, p) => {
      const room = m.room;
      if (!room || room.state !== 'lobby') return { ok: false, error: 'Not in a lobby' };
      m.ready = !!p.ready;
      if (room.isPublic) room.autoStartT = humans(room) >= 2 && canStart(room).ok ? QUICK_AUTOSTART_DELAY : -1;
      broadcastRoom(room);
      return { ok: true };
    }));

    socket.on('setTeam', control((m, p) => {
      const room = m.room;
      if (!room || room.state !== 'lobby') return { ok: false, error: 'Not in a lobby' };
      if (room.teamMode !== 'teams') return { ok: false, error: 'This room is free-for-all' };
      const t = p.team === 1 ? 1 : p.team === 0 ? 0 : null;
      if (t === null) return { ok: false, error: 'Invalid team' };
      m.team = t;
      broadcastRoom(room);
      return { ok: true };
    }));

    socket.on('startMatch', control((m) => {
      const room = m.room;
      if (!room) return { ok: false, error: 'Not in a room' };
      if (room.state !== 'lobby') return { ok: false, error: 'Match already running' };
      if (room.hostId !== m.id) return { ok: false, error: 'Only the host can start the match' };
      const chk = canStart(room);
      if (!chk.ok) return { ok: false, error: chk.error || 'Not everyone is ready' };
      startMatch(room);
      return { ok: true };
    }));

    socket.on('leaveRoom', control((m) => { leaveCurrent(m, 'left'); return { ok: true }; }));

    socket.on('rtt', (t, ack) => {
      if (typeof ack !== 'function') return;
      if (!limits.control.take()) { strike(); return; }
      ack(num(t));
    });

    socket.on('input', (p) => {
      if (!limits.input.take()) { strike(); return; }
      const m = socket.data.member;
      const room = m?.room;
      if (!room || room.state !== 'playing' || !room.world || !isObj(p)) return;
      const w = room.world;
      if (!w.hasPlayer(m.id)) return;
      const seq = p.seq;
      if (!Number.isInteger(seq) || seq <= m.lastSeq || seq > m.lastSeq + 100000) { strike(); return; }
      m.lastSeq = seq;
      const f = createInputFrame();
      f.seq = seq;
      let mx = clamp(num(p.moveX), -1, 1); let mz = clamp(num(p.moveZ), -1, 1);
      const l = Math.hypot(mx, mz); if (l > 1) { mx /= l; mz /= l; }
      f.moveX = mx; f.moveZ = mz;
      f.yaw = wrapAngle(num(p.yaw));
      f.pitch = clamp(num(p.pitch), -MAX_PITCH, MAX_PITCH);
      f.jump = p.jump === true;
      if (p.fizzle === true) {
        if (limits.cast.take()) f.fizzle = true; else strike();
      }
      if (p.cast != null) {
        const c = p.cast;
        const spell = isObj(c) && typeof c.spellId === 'string' ? SPELL_BY_ID[c.spellId] : null;
        const ax = num(c?.ax, NaN); const ay = num(c?.ay, NaN); const az = num(c?.az, NaN);
        if (!spell || !Number.isFinite(ax + ay + az) || Math.abs(ax) > AIM_LIMIT || Math.abs(ay) > AIM_LIMIT || Math.abs(az) > AIM_LIMIT) {
          strike();
        } else if (!limits.cast.take()) {
          strike();
          room.pendingEvents.push({ type: 'castFail', pid: m.id, spellId: spell.id, reason: 'gcd' });
        } else {
          const chk = w.canCast(m.id, spell.id);
          if (!chk.ok) {
            room.pendingEvents.push({ type: 'castFail', pid: m.id, spellId: spell.id, reason: chk.reason || 'state' });
          } else {
            // lag compensation: rewind to the server time the client was rendering remote players at
            const view = num(c.view, w.time);
            const rewind = clamp(w.time - view, 0, NET.MAX_REWIND);
            f.cast = { spellId: spell.id, ax, ay, az, rewind };
          }
        }
      }
      w.setInput(m.id, f);
    });

    socket.on('disconnect', (reason) => {
      const m = socket.data.member;
      socket.data.member = null;
      if (!m || m.socket !== socket) return;
      m.socket = null;
      const intentional = reason === 'client namespace disconnect';
      if (!m.room) { tokens.delete(m.token); return; }
      if (intentional) { removeMember(m.room, m, 'disconnected'); return; }
      m.connected = false;
      m.ready = false;
      m.graceT = NET.REJOIN_GRACE;
      if (m.room.world && m.room.world.hasPlayer(m.id)) {
        const idle = createInputFrame(); idle.seq = m.lastSeq;
        const p = m.room.world.players.get(m.id);
        if (p) { idle.yaw = p.yaw; idle.pitch = p.pitch; }
        m.room.world.setInput(m.id, idle);
      }
      if (m.room.hostId === m.id) pickHost(m.room);
      log(`[room ${m.room.code}] ${m.name} disconnected (${reason}), slot held ${NET.REJOIN_GRACE}s`);
      broadcastRoom(m.room);
    });
  });

  // ---- lifecycle -------------------------------------------------------------------------------
  return {
    io, httpServer, rooms, tokens, stats,
    listen() {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.off('error', reject);
          lastLoop = performance.now();
          loopTimer = setTimeout(loop, TICK_DT * 1000);
          resolve(httpServer.address().port);
        });
      });
    },
    async close() {
      clearTimeout(loopTimer); loopTimer = null;
      for (const room of Array.from(rooms.values())) destroyRoom(room);
      tokens.clear();
      await new Promise((r) => io.close(() => r()));
    },
  };
}

// ---- CLI entry ---------------------------------------------------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? process.env.PORT ?? NET.DEFAULT_PORT);
  const game = createGameServer({ port, host: process.env.HOST || undefined });
  game.listen().then((p) => {
    console.log(`RUNE DUEL server listening on http://localhost:${p}`);
    console.log(`bots: ${BotBrain ? 'enabled' : 'unavailable (shared/bot.js missing)'}`);
  }).catch((err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use (set PORT to choose another)` : err);
    process.exit(1);
  });
  const shutdown = () => { game.close().finally(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
