// RUNE DUEL authoritative multiplayer server.
// Node ESM + Socket.IO 4.8: lobby / room codes / quick match, one authoritative World per room stepped at 30 Hz,
// bot fill, lag-compensated casts, rate limiting, rejoin tokens. Also serves the static client from the repo root.
//
// Protocol (client -> server, all request events take an ack callback):
//   quick {name}                      -> {ok, room, you, token} | {ok:false, error}
//   create {name, teamMode, botFill, maxPlayers, botTarget, botDifficulty}
//   join {name, code}  rejoin {token}  ready bool  team 0|1  config {...}  start  leave  resync
//   input {seq, mx, mz, yaw, pitch, jump, fizzle, cast:{spellId, ax, ay, az}|null}   (rate limited)
//   rtt {c} -> {t}                   (client-side latency probe)
// server -> client:
//   room <view>            lobby/room state (reliable)          matchStart {...full state...}
//   full {order, state, t} full resync                           snap <compact snapshot> (volatile)
//   ev [simEvents]         reliable sim events                   matchEnd {winner, standings, forfeit}
//   sping t (ack)          latency probe                          kicked {message}   notice {message}
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { TICK, NET, MATCH, PLAYER } from './shared/constants.js';
import { clamp } from './shared/math.js';
import { World } from './shared/sim.js';
import { SPELL_ORDER, SPELL_BY_ID } from './shared/spells.js';

let BotBrain = null;
try {
  ({ BotBrain } = await import('./shared/bot.js'));
} catch (err) {
  console.warn(`[server] bots unavailable: ${err.message}`);
}

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DT = 1 / TICK.SERVER_HZ;
const TICK_MS = 1000 / TICK.SERVER_HZ;
const MATCH_STATES = ['idle', 'countdown', 'fight', 'roundEnd', 'matchEnd'];
const ZONE_KINDS = ['meteor', 'poison'];
const SPELL_IDX = new Map(SPELL_ORDER.map((id, i) => [id, i]));
const BOT_NAMES = ['Cinder', 'Mossy', 'Tidewing', 'Quill', 'Ashka', 'Pebble', 'Glim', 'Nettle', 'Soot', 'Wisp'];
const MAX_CLIENTS = 500;
const MAX_ROOMS = 120;
const MAX_NAME = 16;
const LOBBY_GRACE = 8;
const QUICK_START_DELAY = 5;
const QUICK_SOLO_WAIT = 12;
const READY_START_DELAY = 3;
const MATCH_END_LINGER = 6;
const DEFAULT_RTT = 0.08;
const KICK_ABUSE = 1500;
const STATIC_REFRESH_TICKS = 15;

const now = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms, monotonic
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const r0 = Math.round;
const r1 = (v) => Math.round(v * 10) / 10;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// ------------------------------------------------------------------------------------------------ helpers
function cleanName(raw, fallback) {
  let s = typeof raw === 'string' ? raw.slice(0, 80) : '';
  try { s = s.normalize('NFKC'); } catch { /* keep as is */ }
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, '')
    .replace(/<[^>]*>/g, '').replace(/[<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim();
  s = Array.from(s).slice(0, MAX_NAME).join('').trim();
  return s || fallback;
}

function newToken() { return crypto.randomBytes(16).toString('hex'); }
function newPlayerId() { return `p${crypto.randomBytes(4).toString('hex')}`; }

function makeBucket(rate, burst) { return { rate, burst, tokens: burst, last: now() }; }
function take(b, n = 1) {
  const t = now();
  b.tokens = Math.min(b.burst, b.tokens + ((t - b.last) / 1000) * b.rate);
  b.last = t;
  if (b.tokens >= n) { b.tokens -= n; return true; }
  return false;
}

function quantEvent(ev) {
  const o = {};
  for (const k in ev) {
    const v = ev[k];
    o[k] = typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v;
  }
  return o;
}

const stats = {
  started: Date.now(), droppedInputs: 0, droppedCasts: 0, invalid: 0, kicks: 0, matches: 0, errors: 0,
  ticks: 0, workSum: 0, workMax: 0, intSum: 0, intMax: 0, lastTick: 0, bytesSnap: 0, snaps: 0, snapMax: 0,
};
function resetTickStats() {
  stats.ticks = 0; stats.workSum = 0; stats.workMax = 0; stats.intSum = 0; stats.intMax = 0; stats.lastTick = 0;
}

// ------------------------------------------------------------------------------------------------ rooms
const rooms = new Map();      // code -> Room
const tokens = new Map();     // token -> Member
let io = null;
let clientCount = 0;

class Member {
  constructor(id, name, socket) {
    this.id = id;
    this.name = name;
    this.token = newToken();
    this.socket = socket;
    this.connected = true;
    this.ready = false;
    this.team = -1;
    this.colorIndex = 0;
    this.room = null;
    this.queue = [];
    this.lastSeq = 0;
    this.rtt = DEFAULT_RTT;
    this.graceTimer = null;
    this.lastInputAt = 0;
    this.idleZeroed = false;
  }
}

function generateCode() {
  const A = NET.ROOM_CODE_ALPHABET;
  for (let n = 0; n < 200; n++) {
    let c = '';
    const buf = crypto.randomBytes(NET.ROOM_CODE_LEN);
    for (let i = 0; i < NET.ROOM_CODE_LEN; i++) c += A[buf[i] % A.length];
    if (!rooms.has(c)) return c;
  }
  return null;
}

class Room {
  constructor(code, opts) {
    this.code = code;
    this.hostId = null;
    this.state = 'lobby';
    this.teamMode = opts.teamMode === 'teams' ? 'teams' : 'ffa';
    this.botFill = opts.botFill !== false;
    this.maxPlayers = clamp(Math.floor(finite(opts.maxPlayers) ? opts.maxPlayers : 10), 2, MATCH.MAX_PLAYERS);
    this.botTarget = clamp(Math.floor(finite(opts.botTarget) ? opts.botTarget : Math.min(this.maxPlayers, 4)), 2, this.maxPlayers);
    this.botDifficulty = ['easy', 'medium', 'hard'].includes(opts.botDifficulty) ? opts.botDifficulty : 'medium';
    this.quick = !!opts.quick;
    this.isPublic = !!opts.quick;
    this.members = new Map();
    this.world = null;
    this.bots = new Map();
    this.order = [];
    this.idxOf = new Map();
    this.leftStats = [];
    this.startTimer = null;
    this.startAt = 0;
    this.endAt = 0;
    this.ended = false;
    this.tickNo = 0;
    this.sigs = { w: '', z: '', b: '' };
    this.failTicks = 0;
    this.channel = `r:${code}`;
    this.destroyed = false;
  }

  // ---------------------------------------------------------------- membership
  humans() { return Array.from(this.members.values()); }
  connectedHumans() { return this.humans().filter((m) => m.connected); }

  colorFree() {
    const used = new Set();
    for (const m of this.members.values()) used.add(m.colorIndex);
    for (const id of this.bots.keys()) used.add(this.bots.get(id).colorIndex);
    for (let i = 0; i < 10; i++) if (!used.has(i)) return i;
    return 0;
  }

  teamFree() {
    if (this.teamMode !== 'teams') return -1;
    let a = 0, b = 0;
    for (const m of this.members.values()) { if (m.team === 0) a++; else if (m.team === 1) b++; }
    return a <= b ? 0 : 1;
  }

  addMember(member) {
    member.room = this;
    member.colorIndex = this.colorFree();
    member.team = this.teamFree();
    member.ready = this.quick;
    this.members.set(member.id, member);
    tokens.set(member.token, member);
    if (!this.hostId) this.hostId = member.id;
  }

  bind(member, socket) {
    if (member.socket && member.socket !== socket) {
      const old = member.socket;
      old.data.member = null;
      try { old.emit('kicked', { message: 'Signed in from another window.' }); old.disconnect(true); } catch { /* ignore */ }
    }
    member.socket = socket;
    member.connected = true;
    member.queue.length = 0;
    member.lastSeq = 0;
    member.idleZeroed = false;
    if (member.graceTimer) { clearTimeout(member.graceTimer); member.graceTimer = null; }
    socket.data.member = member;
    socket.join(this.channel);
  }

  migrateHost() {
    const cur = this.members.get(this.hostId);
    if (cur && cur.connected) return;
    const next = this.connectedHumans()[0] || this.humans()[0];
    this.hostId = next ? next.id : null;
  }

  onDisconnect(member) {
    member.connected = false;
    member.socket = null;
    member.queue.length = 0;
    if (member.graceTimer) clearTimeout(member.graceTimer);
    const grace = (this.state === 'playing' ? NET.REJOIN_GRACE : Math.min(LOBBY_GRACE, NET.REJOIN_GRACE)) * 1000;
    member.graceTimer = setTimeout(() => this.removeMember(member, 'timeout'), grace);
    this.migrateHost();
    if (this.state === 'lobby') { member.ready = false; this.evalAutoStart(); }
    this.broadcastRoom();
  }

  removeMember(member, reason) {
    if (!this.members.has(member.id)) return;
    if (member.graceTimer) { clearTimeout(member.graceTimer); member.graceTimer = null; }
    this.members.delete(member.id);
    tokens.delete(member.token);
    if (this.world && this.world.hasPlayer(member.id)) {
      const p = this.world.getPlayer(member.id);
      this.leftStats.push(this.standingOf(p));
      this.world.removePlayer(member.id);
    }
    if (member.socket) {
      member.socket.leave(this.channel);
      member.socket.data.member = null;
    }
    member.socket = null;
    member.connected = false;
    member.room = null;
    log(`room ${this.code}: ${member.name} left (${reason})`);
    if (this.members.size === 0) { this.destroy(); return; }
    this.migrateHost();
    if (this.state === 'lobby') this.evalAutoStart();
    else this.checkForfeit();
    this.broadcastRoom();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    clearTimeout(this.startTimer);
    for (const m of this.members.values()) {
      if (m.graceTimer) clearTimeout(m.graceTimer);
      tokens.delete(m.token);
      m.room = null;
      if (m.socket) { m.socket.leave(this.channel); m.socket.data.member = null; }
    }
    this.members.clear();
    this.world = null;
    this.bots.clear();
    rooms.delete(this.code);
    log(`room ${this.code} closed`);
  }

  // ---------------------------------------------------------------- views
  view() {
    const players = [];
    for (const m of this.members.values()) {
      players.push({ id: m.id, name: m.name, ready: m.ready || m.id === this.hostId && false, team: m.team, isBot: false, connected: m.connected, colorIndex: m.colorIndex });
    }
    if (this.state === 'playing') {
      for (const [id, b] of this.bots) players.push({ id, name: b.name, ready: true, team: b.team, isBot: true, connected: true, colorIndex: b.colorIndex });
    }
    return {
      code: this.code, hostId: this.hostId, state: this.state, teamMode: this.teamMode, botFill: this.botFill,
      botTarget: this.botTarget, botDifficulty: this.botDifficulty, maxPlayers: this.maxPlayers,
      public: this.isPublic, quick: this.quick,
      startsIn: this.startAt ? Math.max(0, Math.round((this.startAt - Date.now()) / 100) / 10) : null,
      players,
    };
  }

  broadcastRoom() { if (io && !this.destroyed) io.to(this.channel).emit('room', this.view()); }

  // ---------------------------------------------------------------- lobby logic
  evalAutoStart() {
    if (this.state !== 'lobby') return;
    const humans = this.connectedHumans();
    let delay = null;
    if (this.quick) {
      if (humans.length >= 2) delay = humans.length >= this.maxPlayers ? 2 : QUICK_START_DELAY;
      else if (humans.length === 1 && this.botFill && BotBrain) delay = QUICK_SOLO_WAIT;
    } else if (humans.length >= 2 && humans.every((m) => m.ready)) delay = READY_START_DELAY;
    const prev = this.startAt;
    if (delay === null) {
      clearTimeout(this.startTimer);
      this.startAt = 0;
    } else {
      const at = Date.now() + delay * 1000;
      if (!this.startAt || at < this.startAt) {
        clearTimeout(this.startTimer);
        this.startAt = at;
        this.startTimer = setTimeout(() => this.autoStart(), delay * 1000);
      }
    }
    if (prev !== this.startAt) this.broadcastRoom();
  }

  autoStart() {
    this.startAt = 0;
    this.startTimer = null;
    if (this.state !== 'lobby' || this.destroyed) return;
    const res = this.canStart(true);
    if (!res.ok) {
      io.to(this.channel).emit('notice', { message: res.error });
      this.broadcastRoom();
      return;
    }
    this.start();
  }

  canStart(auto) {
    const humans = this.connectedHumans();
    if (humans.length === 0) return { ok: false, error: 'No wizards connected.' };
    if (!auto && humans.some((m) => m.id !== this.hostId && !m.ready)) return { ok: false, error: 'Waiting for everyone to ready up.' };
    let bots = this.botFill && BotBrain ? Math.max(0, this.botTarget - humans.length) : 0;
    if (humans.length + bots < 2) return { ok: false, error: this.botFill ? 'Bots are unavailable on this server.' : 'Need at least two wizards, or turn on bot fill.' };
    bots = Math.min(bots, this.maxPlayers - humans.length);
    if (this.teamMode === 'teams') {
      const a = humans.filter((m) => m.team === 0).length;
      const b = humans.filter((m) => m.team === 1).length;
      if (a + b + bots < 2 || (a === 0 && b === 0 && bots < 2) || (Math.min(a, b) === 0 && bots < 1 && (a === 0 || b === 0))) {
        return { ok: false, error: 'Both teams need at least one wizard.' };
      }
      if ((a === 0 || b === 0) && bots < 1) return { ok: false, error: 'Both teams need at least one wizard.' };
    }
    return { ok: true, bots };
  }

  // ---------------------------------------------------------------- match lifecycle
  start() {
    const check = this.canStart(true);
    if (!check.ok || this.state !== 'lobby') return check;
    clearTimeout(this.startTimer);
    this.startAt = 0;
    for (const m of this.humans()) if (!m.connected) this.removeMember(m, 'not connected at start');
    if (this.destroyed) return { ok: false, error: 'Room closed.' };
    const teams = this.teamMode === 'teams';
    const world = new World({
      seed: crypto.randomBytes(4).readUInt32LE(0),
      rules: { rounds: true, roundsToWin: MATCH.ROUNDS_TO_WIN, teams, keepHistory: true, respawn: false, friendlyFire: false, countdown: MATCH.COUNTDOWN },
    });
    this.world = world;
    this.bots.clear();
    this.order = [];
    this.idxOf.clear();
    this.leftStats = [];
    this.ended = false;
    this.endAt = 0;
    this.tickNo = 0;
    this.sigs = { w: '', z: '', b: '' };
    this.failTicks = 0;
    const counts = [0, 0];
    for (const m of this.members.values()) {
      if (teams && m.team >= 0) counts[m.team]++;
      world.addPlayer({ id: m.id, name: m.name, team: teams ? m.team : -1, isBot: false, colorIndex: m.colorIndex });
      m.queue.length = 0;
      m.lastSeq = 0;
      m.lastInputAt = now();
      m.idleZeroed = false;
      m.ready = false;
      this.order.push(m.id);
    }
    const nBots = Math.min(check.bots, this.maxPlayers - this.members.size);
    const used = new Set(Array.from(this.members.values(), (m) => m.colorIndex));
    const nameOffset = crypto.randomBytes(1)[0];
    for (let i = 0; i < nBots; i++) {
      const id = `bot${i + 1}`;
      let ci = 0;
      while (used.has(ci) && ci < 9) ci++;
      used.add(ci);
      const team = teams ? (counts[0] <= counts[1] ? 0 : 1) : -1;
      if (teams) counts[team]++;
      const name = BOT_NAMES[(nameOffset + i) % BOT_NAMES.length];
      world.addPlayer({ id, name, team, isBot: true, colorIndex: ci });
      this.bots.set(id, { id, name, team, colorIndex: ci, brain: new BotBrain(world, id, this.botDifficulty, (world.seed + i * 977) >>> 0) });
      this.order.push(id);
    }
    this.order.forEach((id, i) => this.idxOf.set(id, i));
    world.startMatch();
    this.state = 'playing';
    this.quick = false;
    this.isPublic = false;
    stats.matches++;
    log(`room ${this.code}: match start (${this.members.size} humans, ${this.bots.size} bots, ${this.teamMode})`);
    this.broadcastRoom();
    for (const m of this.members.values()) if (m.socket) m.socket.emit('matchStart', this.fullPayload(m));
    startLoop();
    return { ok: true };
  }

  playersInfo() {
    const out = [];
    for (const id of this.order) {
      const p = this.world.getPlayer(id);
      if (p) out.push({ id: p.id, name: p.name, team: p.team, isBot: p.isBot, colorIndex: p.colorIndex });
    }
    return out;
  }

  fullPayload(member) {
    const w = this.world;
    return {
      localId: member.id, rules: Object.assign({}, w.rules), seed: w.seed, players: this.playersInfo(),
      order: this.order.slice(), state: w.getState(), t: r0(w.time * 1000), room: this.view(),
    };
  }

  standingOf(p) {
    const s = p.stats;
    return {
      id: p.id, name: p.name, team: p.team, isBot: p.isBot, colorIndex: p.colorIndex,
      kills: s.kills, deaths: s.deaths, damage: r0(s.damage), healing: r0(s.healing), casts: s.casts, hits: s.hits,
    };
  }

  standings() {
    const out = this.leftStats.slice();
    for (const p of this.world.players.values()) if (p.kind === 'wizard') out.push(this.standingOf(p));
    out.sort((a, b) => b.kills - a.kills || b.damage - a.damage || a.deaths - b.deaths);
    return out;
  }

  sideKey(p) { return this.teamMode === 'teams' && p.team >= 0 ? p.team : p.id; }

  finishMatch(winnerKey, forfeit) {
    if (this.ended) return;
    this.ended = true;
    const w = this.world;
    const ids = [];
    let name = '';
    let team = -1;
    for (const p of w.players.values()) {
      if (p.kind === 'wizard' && winnerKey !== null && this.sideKey(p) === winnerKey) { ids.push(p.id); if (!name) { name = p.name; team = p.team; } }
    }
    if (this.teamMode === 'teams' && ids.length) name = `Team ${team === 0 ? 'Blue' : 'Ember'}`;
    const payload = {
      winner: ids.length ? { key: winnerKey, id: this.teamMode === 'teams' ? null : ids[0], ids, name, team } : null,
      standings: this.standings(), forfeit: !!forfeit, wins: Object.assign({}, w.match.wins),
    };
    io.to(this.channel).emit('matchEnd', payload);
    this.endAt = this.tickNo + Math.round(MATCH_END_LINGER * TICK.SERVER_HZ);
    log(`room ${this.code}: match end, winner ${name || 'none'}${forfeit ? ' (forfeit)' : ''}`);
  }

  checkForfeit() {
    if (this.state !== 'playing' || !this.world || this.ended) return;
    const keys = new Set();
    for (const p of this.world.players.values()) if (p.kind === 'wizard') keys.add(this.sideKey(p));
    if (keys.size < 2) this.finishMatch(keys.size === 1 ? Array.from(keys)[0] : null, true);
  }

  toLobby() {
    this.world = null;
    this.bots.clear();
    this.order = [];
    this.idxOf.clear();
    this.leftStats = [];
    this.state = 'lobby';
    this.ended = false;
    for (const m of this.humans()) {
      if (!m.connected) { this.removeMember(m, 'not connected after match'); continue; }
      m.ready = false;
      m.queue.length = 0;
    }
    if (this.destroyed) return;
    this.migrateHost();
    this.broadcastRoom();
    this.evalAutoStart();
  }

  // ---------------------------------------------------------------- input
  enqueueInput(member, msg, sock) {
    const w = this.world;
    if (!w || !w.hasPlayer(member.id)) return;
    if (!take(sock.data.inBucket)) {
      stats.droppedInputs++;
      sock.data.abuse++;
      return;
    }
    if (!msg || typeof msg !== 'object') { stats.invalid++; sock.data.abuse += 2; return; }
    const seq = msg.seq;
    if (!Number.isInteger(seq) || seq <= member.lastSeq || seq > member.lastSeq + 2000) {
      if (!Number.isInteger(seq)) { stats.invalid++; sock.data.abuse += 2; }
      return;
    }
    const mx = msg.mx, mz = msg.mz, yaw = msg.yaw, pitch = msg.pitch;
    if (!finite(mx) || !finite(mz) || !finite(yaw) || !finite(pitch) || Math.abs(yaw) > 1e5) {
      stats.invalid++;
      sock.data.abuse += 2;
      return;
    }
    if (member.queue.length >= 32) { stats.droppedInputs++; sock.data.abuse++; return; }
    const frame = {
      seq, moveX: clamp(mx, -1, 1), moveZ: clamp(mz, -1, 1), yaw, pitch: clamp(pitch, -1.45, 1.45),
      jump: msg.jump === 1 || msg.jump === true, fizzle: msg.fizzle === 1 || msg.fizzle === true, cast: null,
    };
    const c = msg.cast;
    if (c && typeof c === 'object') {
      const sp = typeof c.spellId === 'string' ? SPELL_BY_ID[c.spellId] : null;
      if (!sp || !finite(c.ax) || !finite(c.ay) || !finite(c.az)) {
        stats.invalid++;
        sock.data.abuse += 3;
      } else if (!take(sock.data.castBucket)) {
        stats.droppedCasts++;
        sock.data.abuse += 2;
      } else {
        let ax = clamp(c.ax, -1000, 1000), ay = clamp(c.ay, -1000, 1000), az = clamp(c.az, -1000, 1000);
        const p = w.getPlayer(member.id);
        const dx = ax - p.x, dy = ay - (p.y + PLAYER.EYE), dz = az - p.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > 300) { const k = 300 / d; ax = p.x + dx * k; ay = p.y + PLAYER.EYE + dy * k; az = p.z + dz * k; }
        frame.cast = { spellId: sp.id, ax, ay, az, rewind: clamp(member.rtt / 2 + TICK.INTERP_DELAY, 0, NET.MAX_REWIND) };
      }
    }
    member.lastSeq = seq;
    member.lastInputAt = now();
    member.idleZeroed = false;
    member.queue.push(frame);
  }

  // ---------------------------------------------------------------- tick
  tick() {
    const w = this.world;
    if (!w) return;
    this.tickNo++;
    if (this.ended) {
      if (this.tickNo >= this.endAt) this.toLobby();
      else this.stepAndSend(w, false);
      return;
    }
    let anyConnected = false;
    const t = now();
    for (const m of this.members.values()) {
      if (!w.hasPlayer(m.id)) continue;
      if (m.connected) anyConnected = true;
      if (m.queue.length) {
        for (let i = 0; i < m.queue.length; i++) w.setInput(m.id, m.queue[i]);
        m.queue.length = 0;
      } else if (!m.connected || (!m.idleZeroed && t - m.lastInputAt > 600)) {
        const p = w.getPlayer(m.id);
        w.setInput(m.id, { seq: m.lastSeq, moveX: 0, moveZ: 0, yaw: p.yaw, pitch: p.pitch });
        m.idleZeroed = true;
      }
    }
    if (!anyConnected) return; // nobody to play against: freeze the world until someone rejoins or grace expires
    for (const b of this.bots.values()) {
      if (w.hasPlayer(b.id)) w.setInput(b.id, b.brain.update(DT));
    }
    this.stepAndSend(w, true);
    if (w.match.state === 'matchEnd') this.finishMatch(w.match.winner, false);
    else this.checkForfeit();
  }

  stepAndSend(w, live) {
    if (live) w.step(DT); else w.step(DT);
    const events = w.drainEvents();
    if (events.length) {
      const out = new Array(events.length);
      for (let i = 0; i < events.length; i++) out[i] = quantEvent(events[i]);
      io.to(this.channel).emit('ev', out);
    }
    this.sendSnapshots(w);
  }

  // ---------------------------------------------------------------- snapshots
  sendSnapshots(w) {
    const idx = this.idxOf;
    const order = this.order;
    const P = new Array(order.length);
    for (let i = 0; i < order.length; i++) {
      const p = w.getPlayer(order[i]);
      if (!p) { P[i] = 0; continue; }
      let f = 0;
      if (p.alive) f |= 1;
      if (p.onGround) f |= 2;
      if (p.shieldT > 0) f |= 4;
      if (p.reflectT > 0) f |= 8;
      if (p.burnT > 0) f |= 16;
      if (p.poisonT > 0) f |= 32;
      if (p.slowT > 0) f |= 64;
      if (p.regenT > 0) f |= 128;
      P[i] = [r0(p.x * 100), r0(p.y * 100), r0(p.z * 100), r0(p.yaw * 1000), r0(p.pitch * 1000), r1(p.hp), r1(p.mana), r1(p.shield), f];
    }
    const snap = { t: r0(w.time * 1000), k: w.tick, p: P, m: [MATCH_STATES.indexOf(w.match.state), w.match.round, r0(w.match.t * 100)] };
    if (w.projectiles.length) {
      const PR = [];
      for (const pr of w.projectiles) {
        const oi = idx.get(pr.ownerId);
        PR.push([pr.id, SPELL_IDX.get(pr.spellId), oi === undefined ? -1 : oi, r0(pr.x * 100), r0(pr.y * 100), r0(pr.z * 100),
          r0(pr.vx * 10), r0(pr.vy * 10), r0(pr.vz * 10), pr.reflected ? 1 : 0]);
      }
      snap.pr = PR;
    }
    const refresh = this.tickNo % STATIC_REFRESH_TICKS === 0;
    const sw = w.walls.map((q) => `${q.id}:${r0(q.hp)}`).join(',');
    if (sw !== this.sigs.w || (refresh && sw)) {
      this.sigs.w = sw;
      snap.w = w.walls.map((q) => [q.id, idx.get(q.ownerId) ?? -1, r0(q.x * 100), r0(q.z * 100), r0(q.rot * 1000), r0(q.hw * 100), r0(q.hd * 100), r0(q.h * 100), r0(q.hp), r0(q.t * 100), r0(q.life * 100)]);
    }
    const sz = w.zones.map((q) => q.id).join(',');
    if (sz !== this.sigs.z || (refresh && sz)) {
      this.sigs.z = sz;
      snap.z = w.zones.map((q) => [q.id, ZONE_KINDS.indexOf(q.kind), idx.get(q.ownerId) ?? -1, r0(q.x * 100), r0(q.z * 100), r0(q.r * 100), r0(q.t * 100), r0(q.delay * 100), r0(q.life * 100)]);
    }
    const sb = w.beams.map((q) => q.id).join(',');
    if (sb !== this.sigs.b || (refresh && sb)) {
      this.sigs.b = sb;
      snap.b = w.beams.map((q) => [q.id, SPELL_IDX.get(q.spellId), idx.get(q.ownerId) ?? -1, idx.get(q.targetId) ?? -1, r0(q.t * 100), r0(q.life * 100)]);
    }
    for (const m of this.members.values()) {
      const sock = m.socket;
      if (!m.connected || !sock) continue;
      const p = w.getPlayer(m.id);
      if (!p) continue;
      const me = [m.lastSeq, r0(p.vx * 100), r0(p.vy * 100), r0(p.vz * 100), r0((p.kx || 0) * 100), r0((p.kz || 0) * 100),
        r0(p.gcd * 100), r0(p.slowFactor * 100), r0(p.shieldT * 100), r0(p.reflectT * 100), r0(p.burnT * 100), r0(p.poisonT * 100),
        r0(p.regenT * 100), r0(p.slowT * 100), r0(p.respawnT * 100)];
      for (let i = 0; i < SPELL_ORDER.length; i++) me.push(r0(p.cooldowns[SPELL_ORDER[i]] * 100));
      snap.me = me;
      sock.volatile.emit('snap', snap);
    }
    if (this.tickNo === 30) {
      const n = JSON.stringify(snap).length;
      stats.snapMax = Math.max(stats.snapMax, n);
    }
  }
}

// ------------------------------------------------------------------------------------------------ global loop
let loopTimer = null;
let nextDue = 0;

function activeRooms() {
  let n = 0;
  for (const r of rooms.values()) if (r.state === 'playing' && r.world) n++;
  return n;
}

function startLoop() {
  if (loopTimer) return;
  resetTickStats();
  nextDue = now() + TICK_MS;
  loopTimer = setTimeout(loopStep, TICK_MS);
}

function stopLoop() {
  if (loopTimer) clearTimeout(loopTimer);
  loopTimer = null;
}

function loopStep() {
  loopTimer = null;
  let t = now();
  let guard = 0;
  while (t >= nextDue && guard < 5) {
    runTick(t);
    nextDue += TICK_MS;
    guard++;
    t = now();
  }
  if (t >= nextDue) nextDue = t + TICK_MS; // fell badly behind: drop time instead of spiralling
  if (activeRooms() === 0) { stopLoop(); return; }
  loopTimer = setTimeout(loopStep, Math.max(0, nextDue - now() - 0.5));
}

function runTick(t) {
  if (stats.lastTick) {
    const iv = t - stats.lastTick;
    stats.intSum += iv;
    if (iv > stats.intMax) stats.intMax = iv;
  }
  stats.lastTick = t;
  for (const room of Array.from(rooms.values())) {
    if (room.state !== 'playing' || !room.world) continue;
    try {
      room.tick();
      room.failTicks = 0;
    } catch (err) {
      stats.errors++;
      room.failTicks++;
      log(`room ${room.code}: tick error: ${err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err}`);
      if (room.failTicks >= 5) {
        io.to(room.channel).emit('notice', { message: 'The match hit a snag and was ended.' });
        try { room.toLobby(); } catch (e2) { log('toLobby failed', e2.message); room.destroy(); }
      }
    }
  }
  const work = now() - t;
  stats.ticks++;
  stats.workSum += work;
  if (work > stats.workMax) stats.workMax = work;
}

// ------------------------------------------------------------------------------------------------ socket handlers
function roomOf(sock) { return sock.data.member && sock.data.member.room; }

function sessionReply(member) {
  return { ok: true, room: member.room.view(), you: member.id, token: member.token };
}

function leaveCurrent(sock) {
  const m = sock.data.member;
  if (m && m.room) m.room.removeMember(m, 'left');
  sock.data.member = null;
}

function joinRoom(sock, room, name) {
  const member = new Member(newPlayerId(), cleanName(name, `Mage${1 + Math.floor(Math.random() * 999)}`), sock);
  room.addMember(member);
  room.bind(member, sock);
  log(`room ${room.code}: ${member.name} joined (${room.members.size}/${room.maxPlayers})`);
  room.evalAutoStart();
  room.broadcastRoom();
  return member;
}

function openSlots(room) { return room.maxPlayers - room.members.size; }

function registerSocket(sock) {
  sock.data.inBucket = makeBucket(NET.MAX_INPUTS_PER_SEC, NET.MAX_INPUTS_PER_SEC);
  sock.data.castBucket = makeBucket(NET.MAX_CASTS_PER_SEC, NET.MAX_CASTS_PER_SEC);
  sock.data.reqBucket = makeBucket(12, 24);
  sock.data.abuse = 0;
  sock.data.member = null;

  const abuseTimer = setInterval(() => {
    sock.data.abuse = Math.max(0, sock.data.abuse - 60);
  }, 1000);

  const pingTimer = setInterval(() => {
    const m = sock.data.member;
    const sent = now();
    sock.timeout(4000).emit('sping', sent, (err) => {
      if (err || !m) return;
      const rtt = (now() - sent) / 1000;
      m.rtt = m.rtt === DEFAULT_RTT ? rtt : m.rtt * 0.7 + rtt * 0.3;
    });
  }, 2000);

  const checkAbuse = () => {
    if (sock.data.abuse > KICK_ABUSE) {
      stats.kicks++;
      log(`kicking ${sock.id}: input flood`);
      try { sock.emit('kicked', { message: 'Disconnected for sending too many messages.' }); } catch { /* ignore */ }
      sock.disconnect(true);
      return true;
    }
    return false;
  };

  // Request/ack style events.
  const req = (event, fn) => {
    sock.on(event, (...args) => {
      let ack = typeof args[args.length - 1] === 'function' ? args.pop() : null;
      const reply = (v) => { if (ack) { const a = ack; ack = null; try { a(v); } catch { /* ignore */ } } };
      try {
        if (!take(sock.data.reqBucket)) {
          sock.data.abuse += 5;
          reply({ ok: false, error: 'Slow down a little.' });
          checkAbuse();
          return;
        }
        const body = args[0] && typeof args[0] === 'object' ? args[0] : {};
        fn(body, reply, args[0]);
      } catch (err) {
        stats.errors++;
        log(`handler ${event} error: ${err && err.message}`);
        reply({ ok: false, error: 'Something went wrong on the relay.' });
      }
    });
  };

  req('quick', (body, reply) => {
    if (rooms.size >= MAX_ROOMS && !Array.from(rooms.values()).some((r) => r.quick)) return reply({ ok: false, error: 'The relay is full, try again shortly.' });
    leaveCurrent(sock);
    let best = null;
    for (const r of rooms.values()) {
      if (!r.quick || r.state !== 'lobby' || openSlots(r) <= 0) continue;
      if (!best || r.members.size > best.members.size) best = r;
    }
    if (!best) {
      const code = generateCode();
      if (!code) return reply({ ok: false, error: 'Could not allocate a room.' });
      best = new Room(code, { quick: true, botFill: true, maxPlayers: 6, botTarget: 2, teamMode: 'ffa' });
      rooms.set(code, best);
    }
    const m = joinRoom(sock, best, body.name);
    reply(sessionReply(m));
  });

  req('create', (body, reply) => {
    if (rooms.size >= MAX_ROOMS) return reply({ ok: false, error: 'The relay is full, try again shortly.' });
    leaveCurrent(sock);
    const code = generateCode();
    if (!code) return reply({ ok: false, error: 'Could not allocate a room.' });
    const room = new Room(code, body);
    rooms.set(code, room);
    const m = joinRoom(sock, room, body.name);
    reply(sessionReply(m));
  });

  req('join', (body, reply) => {
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase().slice(0, 8) : '';
    const room = rooms.get(code);
    if (!room) return reply({ ok: false, error: `No room "${code}" found.` });
    if (sock.data.member && sock.data.member.room === room) return reply(sessionReply(sock.data.member));
    if (room.state !== 'lobby') return reply({ ok: false, error: 'That match has already started.' });
    if (openSlots(room) <= 0) return reply({ ok: false, error: 'That room is full.' });
    leaveCurrent(sock);
    const m = joinRoom(sock, room, body.name);
    reply(sessionReply(m));
  });

  req('rejoin', (body, reply) => {
    const member = typeof body.token === 'string' ? tokens.get(body.token) : null;
    if (!member || !member.room) return reply({ ok: false, error: 'Your seat in that room has expired.' });
    const room = member.room;
    if (sock.data.member && sock.data.member !== member) leaveCurrent(sock);
    room.bind(member, sock);
    member.name = member.name || 'Mage';
    log(`room ${room.code}: ${member.name} rejoined`);
    room.migrateHost();
    reply(sessionReply(member));
    if (room.state === 'playing' && room.world) sock.emit('matchStart', room.fullPayload(member));
    room.broadcastRoom();
    if (room.state === 'lobby') room.evalAutoStart();
  });

  req('ready', (body, reply, raw) => {
    const m = sock.data.member;
    if (!m || !m.room || m.room.state !== 'lobby') return reply({ ok: false, error: 'Not in a lobby.' });
    m.ready = raw === true || raw === 1 || body.ready === true;
    m.room.evalAutoStart();
    m.room.broadcastRoom();
    reply({ ok: true });
  });

  req('team', (body, reply, raw) => {
    const m = sock.data.member;
    const room = m && m.room;
    if (!room || room.state !== 'lobby' || room.teamMode !== 'teams') return reply({ ok: false, error: 'Teams are not enabled.' });
    const t = typeof raw === 'number' ? raw : body.team;
    if (t !== 0 && t !== 1) return reply({ ok: false, error: 'Unknown team.' });
    const size = Array.from(room.members.values()).filter((x) => x.team === t && x !== m).length;
    if (size + 1 > Math.ceil(room.maxPlayers / 2)) return reply({ ok: false, error: 'That team is full.' });
    m.team = t;
    m.ready = false;
    room.evalAutoStart();
    room.broadcastRoom();
    reply({ ok: true });
  });

  req('config', (body, reply) => {
    const m = sock.data.member;
    const room = m && m.room;
    if (!room || room.state !== 'lobby') return reply({ ok: false, error: 'Not in a lobby.' });
    if (room.hostId !== m.id) return reply({ ok: false, error: 'Only the host can change the rules.' });
    if (body.teamMode === 'ffa' || body.teamMode === 'teams') {
      if (body.teamMode !== room.teamMode) {
        room.teamMode = body.teamMode;
        let i = 0;
        for (const x of room.members.values()) x.team = room.teamMode === 'teams' ? i++ % 2 : -1;
      }
    }
    if (typeof body.botFill === 'boolean') room.botFill = body.botFill;
    if (finite(body.maxPlayers)) room.maxPlayers = clamp(Math.floor(body.maxPlayers), Math.max(2, room.members.size), MATCH.MAX_PLAYERS);
    if (finite(body.botTarget)) room.botTarget = Math.floor(body.botTarget);
    room.botTarget = clamp(room.botTarget, 2, room.maxPlayers);
    if (['easy', 'medium', 'hard'].includes(body.botDifficulty)) room.botDifficulty = body.botDifficulty;
    for (const x of room.members.values()) if (x.id !== m.id) x.ready = room.quick ? x.ready : false;
    room.evalAutoStart();
    room.broadcastRoom();
    reply({ ok: true, room: room.view() });
  });

  req('start', (body, reply) => {
    const m = sock.data.member;
    const room = m && m.room;
    if (!room || room.state !== 'lobby') return reply({ ok: false, error: 'Not in a lobby.' });
    if (room.hostId !== m.id) return reply({ ok: false, error: 'Only the host can start the match.' });
    const res = room.canStart(false);
    if (!res.ok) return reply(res);
    room.start();
    reply({ ok: true });
  });

  req('leave', (body, reply) => {
    leaveCurrent(sock);
    reply({ ok: true });
  });

  req('resync', (body, reply) => {
    const m = sock.data.member;
    const room = m && m.room;
    if (!room || room.state !== 'playing' || !room.world) return reply({ ok: false });
    sock.emit('full', { order: room.order.slice(), state: room.world.getState(), t: r0(room.world.time * 1000) });
    reply({ ok: true });
  });

  req('rtt', (body, reply) => reply({ ok: true, t: Date.now() }));

  // Hot path: raw input (own token bucket, no ack).
  sock.on('input', (msg) => {
    try {
      const m = sock.data.member;
      if (!m || !m.room || m.room.state !== 'playing') return;
      m.room.enqueueInput(m, msg, sock);
      if (sock.data.abuse > KICK_ABUSE) checkAbuse();
    } catch (err) {
      stats.errors++;
      log(`input error: ${err && err.message}`);
    }
  });

  sock.on('disconnect', () => {
    clearInterval(abuseTimer);
    clearInterval(pingTimer);
    clientCount = Math.max(0, clientCount - 1);
    const m = sock.data.member;
    sock.data.member = null;
    if (m && m.room && m.socket === sock) m.room.onDisconnect(m);
  });

  sock.on('error', (err) => log(`socket error: ${err && err.message}`));
}

// ------------------------------------------------------------------------------------------------ static files
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.woff2': 'font/woff2',
};
const BLOCKED_DIRS = new Set(['node_modules', 'tools', '.git', '.hoplite', '.github']);
const BLOCKED_FILES = new Set(['server.js', 'package.json', 'package-lock.json', 'architecture.md']);
let rootReal = ROOT;
try { rootReal = fs.realpathSync(ROOT); } catch { /* keep */ }

function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return; }
  let urlPath;
  try { urlPath = decodeURIComponent((req.url || '/').split('?')[0].split('#')[0]); } catch { res.writeHead(400); res.end('Bad request'); return; }
  if (urlPath.includes('\0') || urlPath.includes('\\')) { res.writeHead(400); res.end('Bad request'); return; }
  if (urlPath.endsWith('/')) urlPath += 'index.html';
  const segs = urlPath.split('/').filter(Boolean);
  if (segs.some((s) => s === '..' || s.startsWith('.'))) { res.writeHead(403); res.end('Forbidden'); return; }
  if (segs.length === 1 ? BLOCKED_FILES.has(segs[0].toLowerCase()) : BLOCKED_DIRS.has(segs[0].toLowerCase())) { res.writeHead(403); res.end('Forbidden'); return; }
  if (segs.some((s) => BLOCKED_DIRS.has(s.toLowerCase()))) { res.writeHead(403); res.end('Forbidden'); return; }
  const file = path.join(ROOT, ...segs);
  fs.realpath(file, (rerr, real) => {
    if (rerr || !(real === rootReal || real.startsWith(rootReal + path.sep))) { res.writeHead(404); res.end('Not found'); return; }
    fs.stat(real, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(real).toLowerCase()] || 'application/octet-stream',
        'Content-Length': st.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = fs.createReadStream(real);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    });
  });
}

function healthJson() {
  let players = 0;
  let matches = 0;
  for (const r of rooms.values()) {
    for (const m of r.members.values()) if (m.connected) players++;
    if (r.state === 'playing') matches++;
  }
  const n = Math.max(1, stats.ticks);
  return {
    ok: true, rooms: rooms.size, players, matches, sockets: clientCount, loop: loopTimer ? 'running' : 'idle',
    uptime: Math.round((Date.now() - stats.started) / 1000),
    tick: {
      hz: TICK.SERVER_HZ, count: stats.ticks,
      avgIntervalMs: stats.ticks > 1 ? Math.round((stats.intSum / (stats.ticks - 1)) * 100) / 100 : 0,
      maxIntervalMs: Math.round(stats.intMax * 100) / 100,
      avgWorkMs: Math.round((stats.workSum / n) * 1000) / 1000, maxWorkMs: Math.round(stats.workMax * 1000) / 1000,
    },
    abuse: { droppedInputs: stats.droppedInputs, droppedCasts: stats.droppedCasts, invalid: stats.invalid, kicks: stats.kicks },
    errors: stats.errors, matchesPlayed: stats.matches, bots: !!BotBrain,
  };
}

// ------------------------------------------------------------------------------------------------ bootstrap
export function createGameServer({ port = Number(process.env.PORT) || NET.DEFAULT_PORT, host } = {}) {
  const httpServer = http.createServer((req, res) => {
    try {
      const url = (req.url || '/').split('?')[0];
      if (url === '/health' || url === '/health/') {
        const body = JSON.stringify(healthJson());
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
      serveStatic(req, res);
    } catch (err) {
      stats.errors++;
      try { res.writeHead(500); res.end('Server error'); } catch { /* ignore */ }
    }
  });
  io = new Server(httpServer, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    pingInterval: 8000, pingTimeout: 10000, maxHttpBufferSize: 16 * 1024, perMessageDeflate: false,
    connectTimeout: 8000,
  });
  io.on('connection', (sock) => {
    if (clientCount >= MAX_CLIENTS) { sock.emit('kicked', { message: 'The relay is full.' }); sock.disconnect(true); return; }
    clientCount++;
    try { registerSocket(sock); } catch (err) { log('register error', err.message); sock.disconnect(true); }
  });
  const listening = new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => resolve(httpServer.address().port));
  });
  const close = () => new Promise((resolve) => {
    stopLoop();
    for (const r of Array.from(rooms.values())) r.destroy();
    io.close(() => resolve());
    httpServer.closeAllConnections?.();
  });
  return { httpServer, io, listening, close };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const srv = createGameServer();
  srv.listening.then((p) => log(`RUNE DUEL server on http://localhost:${p} (tick ${TICK.SERVER_HZ} Hz, bots ${BotBrain ? 'on' : 'off'})`))
    .catch((err) => { console.error(`Could not start server: ${err.message}`); process.exit(1); });
  let closing = false;
  const shutdown = (sig) => {
    if (closing) return;
    closing = true;
    log(`${sig} received, shutting down`);
    const force = setTimeout(() => process.exit(0), 2000);
    force.unref();
    srv.close().then(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (err) => { stats.errors++; console.error('uncaughtException', err); });
  process.on('unhandledRejection', (err) => { stats.errors++; console.error('unhandledRejection', err); });
}
