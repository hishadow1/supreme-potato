// RUNE DUEL network client: lobby/matchmaking API, input upload, snapshot mirroring with client-side
// prediction + reconciliation of the local player and interpolation of remote players.
import { TICK, STORAGE_KEY } from '../../shared/constants.js';
import { wrapAngle } from '../../shared/math.js';
import { stepPlayerMovement } from '../../shared/sim.js';

const CONNECT_TIMEOUT_MS = 5000;
const REQUEST_TIMEOUT_MS = 5000;
const PING_INTERVAL_MS = 2000;
const SNAP_BUFFER = 32;            // ~1 s of snapshots at 30 Hz
const MAX_PENDING = 240;           // unacknowledged prediction records kept
const MAX_EVENT_QUEUE = 4000;
const PREDICT_STEP = 1 / 60;
const SNAP_ERROR = 1.5;            // predicted-vs-server error (m) above which the local player snaps
const BLEND = 0.35;                // fraction of a small prediction error corrected per snapshot
const CLOCK_SNAP = 0.5;            // server clock error (s) above which the estimate jumps
const CLOCK_NUDGE = 0.08;
const EXTRAPOLATE_MAX = 0.1;       // seconds remote players may be extrapolated past the newest snapshot
const TOKEN_KEY = `${STORAGE_KEY}.net`;

const scriptLoads = new Map();     // url -> Promise<io>

function loadSocketIo(url) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Socket.IO client is not available in this environment'));
  }
  if (typeof window.io === 'function') return Promise.resolve(window.io);
  const src = `${url.replace(/\/+$/, '')}/socket.io/socket.io.js`;
  let p = scriptLoads.get(src);
  if (p) return p;
  p = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.async = true;
    const done = (err) => {
      clearTimeout(timer);
      el.onload = el.onerror = null;
      if (err) { el.remove(); scriptLoads.delete(src); reject(err); } else resolve(window.io);
    };
    const timer = setTimeout(() => done(new Error('The game server did not respond. Multiplayer is unavailable right now.')), CONNECT_TIMEOUT_MS);
    el.onload = () => (typeof window.io === 'function' ? done(null) : done(new Error('The game server sent an invalid client library.')));
    el.onerror = () => done(new Error('Could not reach the game server. Multiplayer is unavailable; other modes still work.'));
    document.head.appendChild(el);
  });
  scriptLoads.set(src, p);
  return p;
}

function readToken() {
  try { return globalThis.sessionStorage?.getItem(TOKEN_KEY) || null; } catch { return null; }
}
function writeToken(token) {
  try {
    if (token) globalThis.sessionStorage?.setItem(TOKEN_KEY, token);
    else globalThis.sessionStorage?.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable (private mode): rejoin only works within this page */ }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class NetClient {
  constructor(bus, profile) {
    this.bus = bus;
    this.profile = profile;
    this.connected = false;
    this.id = null;
    this.room = null;
    this.ping = 0;
    this._pinged = false;
    this.socket = null;
    this.serverTime = 0;           // estimated authoritative world time (s)
    this.renderTime = 0;           // time remote players are displayed at (serverTime - INTERP_DELAY)
    this.match = null;             // last net:matchStart payload
    this._token = readToken();
    this._connecting = null;
    this._disposed = false;
    this._pingTimer = null;
    this._socketOffs = [];
    this._resetMatchState();
  }

  _resetMatchState() {
    this._snaps = [];              // [{ t, s, pose: Map<id, [x,y,z,yaw,pitch]> }]
    this._latest = null;           // newest snapshot not yet applied to the mirror world
    this._events = [];
    this._clockInit = false;
    this._pending = [];            // prediction records [{ seq, dt, moveX, moveZ, yaw, pitch, jump }]
    this._seq = 0;
    this._frame = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0 };
    this._haveFrame = false;
    this._predictJump = false;
    this._out = null;              // input waiting for the next throttled send
    this._lastSend = 0;
  }

  _status(state, message) { this.bus.emit('net:status', { state, message }); }
  _error(message) { this.bus.emit('net:error', { message }); }

  // ---- connection --------------------------------------------------------------------------------
  // opts.io: an already-loaded socket.io `io` factory (used by Node tests); browsers load it from the server.
  connect(url = globalThis.location?.origin, opts = {}) {
    if (this._disposed) return Promise.reject(new Error('Network client was disposed'));
    if (this.connected) return Promise.resolve(this);
    if (this._connecting) return this._connecting;
    if (!url) return Promise.reject(new Error('No game server address'));
    this._status('connecting', 'Connecting to the game server…');
    const started = now();
    const attempt = (async () => {
      const ioFactory = opts.io || await loadSocketIo(url);
      const remaining = Math.max(500, CONNECT_TIMEOUT_MS - (now() - started));
      await this._open(ioFactory, url, remaining);
      return this;
    })();
    this._connecting = attempt.then((v) => { this._connecting = null; return v; }, (err) => {
      this._connecting = null;
      this._teardownSocket();
      const message = err?.message || 'Could not reach the game server.';
      this._status('error', message);
      this._error(message);
      throw new Error(message);
    });
    return this._connecting;
  }

  _open(ioFactory, url, timeoutMs) {
    return new Promise((resolve, reject) => {
      const socket = ioFactory(url, {
        auth: (cb) => cb({ name: this._playerName(), token: this._token }),
        transports: ['websocket', 'polling'],
        timeout: timeoutMs,
        reconnection: true,
        reconnectionAttempts: 8,
        reconnectionDelay: 500,
        reconnectionDelayMax: 4000,
      });
      this.socket = socket;
      let settled = false;
      const timer = setTimeout(() => fail(new Error('The game server did not respond. Multiplayer is unavailable right now.')), timeoutMs);
      const fail = (err) => { if (settled) return; settled = true; clearTimeout(timer); reject(err); };
      const ok = () => { if (settled) return; settled = true; clearTimeout(timer); resolve(); };

      const on = (target, ev, fn) => { target.on(ev, fn); this._socketOffs.push(() => target.off(ev, fn)); };
      on(socket, 'connect_error', (err) => {
        if (!settled) { fail(new Error('Could not reach the game server. Multiplayer is unavailable; other modes still work.')); return; }
        this._status('connecting', `Reconnecting… (${err?.message || 'network error'})`);
      });
      on(socket, 'welcome', (msg) => {
        this.id = msg.id;
        this._token = msg.token;
        writeToken(msg.token);
        this._setRoom(msg.room);
        if (!this.connected) {
          this.connected = true;
          this._status('connected', msg.rejoined ? 'Rejoined the game server' : 'Connected to the game server');
        }
        ok();
      });
      on(socket, 'disconnect', (reason) => {
        const was = this.connected;
        this.connected = false;
        if (!settled) { fail(new Error('Lost the connection to the game server.')); return; }
        if (reason === 'io client disconnect') return;
        if (was) this._status('disconnected', 'Connection lost, trying to rejoin…');
      });
      on(socket.io, 'reconnect_failed', () => {
        this._status('error', 'Could not reconnect to the game server.');
        this._error('Could not reconnect to the game server.');
      });
      on(socket, 'room', (room) => this._setRoom(room));
      on(socket, 'matchStart', (msg) => this._onMatchStart(msg));
      on(socket, 'snap', (snap) => this._onSnap(snap));
      on(socket, 'matchEnd', (msg) => this.bus.emit('net:matchEnd', { winner: msg.winner, standings: msg.standings }));
      on(socket, 'net:error', (msg) => this._error(msg?.message || 'Server error'));

      clearInterval(this._pingTimer);
      this._pingTimer = setInterval(() => this._measurePing(), PING_INTERVAL_MS);
    });
  }

  _playerName() {
    const n = this.profile?.settings?.playerName;
    return typeof n === 'string' && n.trim() ? n.trim().slice(0, 16) : 'Wizard';
  }

  _measurePing() {
    const s = this.socket;
    if (!s || !this.connected) return;
    const t0 = now();
    s.timeout(PING_INTERVAL_MS).emit('rtt', t0, (err) => {
      if (err) return;
      const rtt = now() - t0;
      const ms = this._pinged ? this.ping * 0.7 + rtt * 0.3 : rtt;
      this._pinged = true;
      this.ping = Math.max(0.1, Math.round(ms * 10) / 10);
    });
  }

  _teardownSocket() {
    clearInterval(this._pingTimer);
    this._pingTimer = null;
    for (const off of this._socketOffs) off();
    this._socketOffs = [];
    if (this.socket) { this.socket.disconnect(); this.socket = null; }
    this.connected = false;
  }

  disconnect() {
    const had = !!this.socket;
    this._teardownSocket();
    this.id = null;
    this._token = null;
    writeToken(null);
    this._setRoom(null);
    this.match = null;
    this._resetMatchState();
    if (had) this._status('disconnected', 'Disconnected');
  }

  dispose() {
    if (this._disposed) return;
    this._teardownSocket();
    this._disposed = true;
    this.room = null;
    this.match = null;
    this._resetMatchState();
  }

  // ---- lobby ---------------------------------------------------------------------------------------
  _request(event, payload) {
    if (!this.socket || !this.connected) {
      const message = 'Not connected to the game server';
      this._error(message);
      return Promise.reject(new Error(message));
    }
    return new Promise((resolve, reject) => {
      this.socket.timeout(REQUEST_TIMEOUT_MS).emit(event, payload, (err, res) => {
        const message = err ? 'The game server did not answer in time' : (!res || !res.ok ? res?.error || 'Request failed' : null);
        if (message) { this._error(message); reject(new Error(message)); return; }
        if (res.room) this._setRoom(res.room);
        resolve(res.room || this.room);
      });
    });
  }

  _setRoom(room) {
    const changed = room !== this.room;
    this.room = room || null;
    if (changed) this.bus.emit('net:room', { room: this.room });
  }

  quickMatch() { return this._request('quickMatch', {}); }
  createRoom({ teamMode = 'ffa', botFill = true, maxPlayers = 10 } = {}) {
    return this._request('createRoom', { teamMode, botFill, maxPlayers });
  }
  joinRoom(code) { return this._request('joinRoom', { code: String(code || '').trim().toUpperCase() }); }
  setReady(ready) { return this._request('setReady', { ready: !!ready }); }
  setTeam(team) { return this._request('setTeam', { team }); }
  startMatch() { return this._request('startMatch', {}); }
  leaveRoom() {
    this.match = null;
    this._resetMatchState();
    return this._request('leaveRoom', {});
  }

  // ---- match ---------------------------------------------------------------------------------------
  _onMatchStart(msg) {
    this._resetMatchState();
    this._seq = Number.isInteger(msg.seq) && msg.seq > 0 ? msg.seq : 0;
    this.match = { localId: msg.localId, rules: msg.rules, seed: msg.seed, players: msg.players, state: msg.state };
    if (msg.state) this._onSnap({ t: msg.t ?? msg.state.time ?? 0, s: msg.state, e: [] });
    this.bus.emit('net:matchStart', this.match);
  }

  _onSnap(snap) {
    if (!snap || !snap.s) return;
    const players = snap.s.players;
    const pose = new Map();
    const list = Array.isArray(players) ? players : players && typeof players === 'object' ? Object.values(players) : [];
    for (const p of list) pose.set(p.id, [p.x, p.y, p.z, p.yaw, p.pitch]);
    const entry = { t: snap.t, s: snap.s, pose };
    const buf = this._snaps;
    if (buf.length && snap.t < buf[buf.length - 1].t) buf.length = 0; // server world restarted
    buf.push(entry);
    if (buf.length > SNAP_BUFFER) buf.shift();
    this._latest = entry;
    if (snap.e && snap.e.length) {
      for (const ev of snap.e) this._events.push(ev);
      if (this._events.length > MAX_EVENT_QUEUE) this._events.splice(0, this._events.length - MAX_EVENT_QUEUE);
    }
    if (!this._clockInit) { this.serverTime = snap.t; this._clockInit = true; }
    else {
      const err = snap.t - this.serverTime;
      if (Math.abs(err) > CLOCK_SNAP) this.serverTime = snap.t;
      else this.serverTime += err * CLOCK_NUDGE;
    }
  }

  // Called every frame by the session with the current input; movement/look is throttled to TICK.INPUT_HZ,
  // one-shot jump/fizzle ride along with the next send, casts go out immediately.
  sendInput(frame) {
    if (!frame) return;
    const f = this._frame;
    f.moveX = frame.moveX || 0; f.moveZ = frame.moveZ || 0; f.yaw = frame.yaw || 0; f.pitch = frame.pitch || 0;
    this._haveFrame = true;
    if (frame.jump) this._predictJump = true;
    const out = this._out || (this._out = { jump: false, fizzle: false, cast: null });
    if (frame.jump) out.jump = true;
    if (frame.fizzle) out.fizzle = true;
    if (frame.cast) {
      const c = frame.cast;
      out.cast = { spellId: c.spellId, ax: c.ax, ay: c.ay, az: c.az, view: this.renderTime };
    }
    const t = now();
    if (out.cast || out.fizzle || t - this._lastSend >= 1000 / TICK.INPUT_HZ - 1) this._flush(t);
  }

  _flush(t) {
    if (!this.socket || !this.connected || !this.match) { this._out = null; return; }
    const out = this._out;
    const f = this._frame;
    this._seq++;
    this.socket.emit('input', {
      seq: this._seq, moveX: f.moveX, moveZ: f.moveZ, yaw: f.yaw, pitch: f.pitch,
      jump: !!out?.jump, fizzle: !!out?.fizzle, cast: out?.cast || null,
    });
    this._out = null;
    this._lastSend = t;
  }

  update(dt, world, localId = this.id) {
    if (!world || !this.match) return;
    dt = Math.min(Math.max(dt || 0, 0), 0.25);
    const scale = world.rules?.timeScale ?? 1;
    if (this._clockInit) this.serverTime += dt * scale;
    this.renderTime = this.serverTime - TICK.INTERP_DELAY;

    if (this._out && now() - this._lastSend >= 1000 / TICK.INPUT_HZ - 1) this._flush(now());

    const local = localId != null ? world.players.get(localId) : null;
    const predicted = local ? { x: local.x, y: local.y, z: local.z } : null;

    if (this._latest) {
      world.setState(this._latest.s);
      this._latest = null;
      this._reconcile(world, localId, predicted);
    }
    if (this._haveFrame) this._predict(world, localId, dt);

    this._interpolate(world, localId);
    if (this._events.length) {
      const evs = this._events;
      this._events = [];
      for (const ev of evs) this.bus.emit('sim', ev);
    }
    this._advanceProjectiles(world, dt);
  }

  _predict(world, localId, dt) {
    const p = world.players.get(localId);
    if (!p || dt <= 0) return;
    const rec = {
      seq: this._seq + 1, dt, moveX: this._frame.moveX, moveZ: this._frame.moveZ,
      yaw: this._frame.yaw, pitch: this._frame.pitch, jump: this._predictJump,
    };
    this._predictJump = false;
    this._pending.push(rec);
    if (this._pending.length > MAX_PENDING) this._pending.shift();
    if (p.alive !== false) this._step(p, rec, world);
  }

  _step(p, rec, world) {
    const input = this._stepInput || (this._stepInput = { seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, cast: null, fizzle: false });
    input.seq = rec.seq; input.moveX = rec.moveX; input.moveZ = rec.moveZ;
    input.yaw = rec.yaw; input.pitch = rec.pitch;
    let left = rec.dt;
    let jump = rec.jump;
    while (left > 1e-6) {
      const h = Math.min(PREDICT_STEP, left);
      input.jump = jump; jump = false;
      stepPlayerMovement(p, input, h, world);
      left -= h;
    }
  }

  _reconcile(world, localId, predicted) {
    const p = localId != null ? world.players.get(localId) : null;
    if (!p) return;
    const ack = p.lastInputSeq ?? 0;
    let drop = 0;
    while (drop < this._pending.length && this._pending[drop].seq <= ack) drop++;
    if (drop) this._pending.splice(0, drop);
    if (p.alive !== false) for (const rec of this._pending) this._step(p, rec, world);
    if (this._haveFrame) { p.yaw = this._frame.yaw; p.pitch = this._frame.pitch; }
    if (predicted && p.alive !== false) {
      const ex = p.x - predicted.x; const ey = p.y - predicted.y; const ez = p.z - predicted.z;
      const err = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (err < SNAP_ERROR) {
        p.x = predicted.x + ex * BLEND;
        p.z = predicted.z + ez * BLEND;
      }
    }
  }

  _interpolate(world, localId) {
    const buf = this._snaps;
    if (!buf.length) return;
    const rt = this.renderTime;
    let a = null; let b = null;
    for (let i = buf.length - 1; i >= 0; i--) {
      if (buf[i].t <= rt) { a = buf[i]; b = buf[i + 1] || null; break; }
    }
    if (!a) { a = buf[0]; b = null; }
    const span = b ? b.t - a.t : 0;
    const k = b && span > 1e-6 ? (rt - a.t) / span : 0;
    const extra = b ? 0 : Math.min(Math.max(rt - a.t, 0), EXTRAPOLATE_MAX);
    for (const p of world.players.values()) {
      if (p.id === localId) continue;
      const pa = a.pose.get(p.id);
      const pb = b ? b.pose.get(p.id) : null;
      if (pa && pb) {
        p.x = pa[0] + (pb[0] - pa[0]) * k;
        p.y = pa[1] + (pb[1] - pa[1]) * k;
        p.z = pa[2] + (pb[2] - pa[2]) * k;
        p.yaw = pa[3] + wrapAngle(pb[3] - pa[3]) * k;
        p.pitch = pa[4] + (pb[4] - pa[4]) * k;
      } else if (pa) {
        p.x = pa[0] + (p.vx || 0) * extra;
        p.y = pa[1];
        p.z = pa[2] + (p.vz || 0) * extra;
        p.yaw = pa[3]; p.pitch = pa[4];
      }
    }
  }

  // Projectiles are mirrored at 30 Hz; move them along their velocity between snapshots for smooth visuals.
  _advanceProjectiles(world, dt) {
    const list = world.projectiles;
    if (!list || !dt) return;
    for (const pr of list) { pr.x += (pr.vx || 0) * dt; pr.y += (pr.vy || 0) * dt; pr.z += (pr.vz || 0) * dt; }
  }
}
