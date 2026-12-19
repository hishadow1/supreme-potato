// Minimal local stand-in for shared/sim.js (NET testing only, never committed).
import { PLAYER } from './constants.js';
import { SPELL_BY_ID } from './spells.js';

export function createInputFrame() { return { seq: 0, moveX: 0, moveZ: 0, yaw: 0, pitch: 0, jump: false, cast: null, fizzle: false }; }

export function stepPlayerMovement(p, input, dt) {
  const fx = -Math.sin(input.yaw), fz = -Math.cos(input.yaw);
  const rx = Math.cos(input.yaw), rz = -Math.sin(input.yaw);
  p.vx = (fx * input.moveZ + rx * input.moveX) * PLAYER.MOVE_SPEED;
  p.vz = (fz * input.moveZ + rz * input.moveX) * PLAYER.MOVE_SPEED;
  if (input.jump && p.onGround) { p.vy = PLAYER.JUMP_VEL; p.onGround = false; }
  p.vy += PLAYER.GRAVITY * dt;
  p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
  if (p.y <= 0) { p.y = 0; p.vy = 0; p.onGround = true; }
  p.yaw = input.yaw; p.pitch = input.pitch;
}

export class World {
  constructor({ seed = 1, rules = {} } = {}) {
    this.seed = seed;
    this.rules = { respawn: false, rounds: false, roundsToWin: 2, teams: false, countdown: 3, keepHistory: false, timeScale: 1, ...rules };
    this.time = 0; this.tick = 0;
    this.players = new Map(); this.projectiles = []; this.walls = []; this.zones = []; this.beams = [];
    this.match = { state: 'idle', round: 0, t: 0, wins: {}, winner: null };
    this._inputs = new Map(); this._events = []; this._nextId = 1;
  }
  addPlayer({ id, name, team = -1, isBot = false, colorIndex = 0, spawn }) {
    const p = { id, name, team, kind: 'wizard', isBot, colorIndex, x: spawn?.x || 0, y: 0, z: spawn?.z || 0, vx: 0, vy: 0, vz: 0,
      yaw: spawn?.yaw || 0, pitch: 0, onGround: true, hp: 100, maxHp: 100, mana: 100, maxMana: 100, alive: true, respawnT: 0,
      cooldowns: {}, gcd: 0, lastInputSeq: 0, stats: { casts: 0, hits: 0, damage: 0, kills: 0, deaths: 0, healing: 0 } };
    this.players.set(id, p); this._inputs.set(id, createInputFrame());
    return p;
  }
  removePlayer(id) { this.players.delete(id); this._inputs.delete(id); }
  hasPlayer(id) { return this.players.has(id); }
  setInput(id, f) {
    const cur = this._inputs.get(id); if (!cur) return;
    const cast = f.cast || cur.cast; const jump = f.jump || cur.jump; const fizzle = f.fizzle || cur.fizzle;
    Object.assign(cur, f, { cast, jump, fizzle });
    this.players.get(id).lastInputSeq = f.seq;
  }
  canCast(id, spellId) {
    const p = this.players.get(id); const s = SPELL_BY_ID[spellId];
    if (!s) return { ok: false, reason: 'unknown' };
    if (!p || !p.alive) return { ok: false, reason: 'dead' };
    if (this.match.state !== 'fight' && this.rules.rounds) return { ok: false, reason: 'state' };
    if (p.gcd > 0) return { ok: false, reason: 'gcd' };
    if ((p.cooldowns[spellId] || 0) > 0) return { ok: false, reason: 'cooldown' };
    if (p.mana < s.manaCost) return { ok: false, reason: 'mana' };
    return { ok: true, reason: null };
  }
  startMatch() { this.match = { state: 'countdown', round: 1, t: this.rules.countdown, wins: {}, winner: null }; }
  step(dt) {
    dt *= this.rules.timeScale; this.time += dt; this.tick++;
    if (this.match.state === 'countdown') { this.match.t -= dt; if (this.match.t <= 0) { this.match.state = 'fight'; this._events.push({ type: 'round', state: 'fight', round: 1, t: 0, winner: null, wins: {} }); } }
    for (const [id, p] of this.players) {
      const f = this._inputs.get(id);
      p.gcd = Math.max(0, p.gcd - dt);
      for (const k in p.cooldowns) p.cooldowns[k] = Math.max(0, p.cooldowns[k] - dt);
      p.mana = Math.min(p.maxMana, p.mana + PLAYER.MANA_REGEN * dt);
      if (this.match.state === 'fight' || !this.rules.rounds) stepPlayerMovement(p, f, dt, this);
      if (f.fizzle) { p.mana = Math.max(0, p.mana - PLAYER.FIZZLE_MANA); this._events.push({ type: 'fizzle', pid: id, x: p.x, y: p.y, z: p.z }); }
      if (f.cast) {
        const c = f.cast; const chk = this.canCast(id, c.spellId);
        if (!chk.ok) this._events.push({ type: 'castFail', pid: id, spellId: c.spellId, reason: chk.reason });
        else {
          const s = SPELL_BY_ID[c.spellId];
          p.mana -= s.manaCost; p.cooldowns[s.id] = s.cooldown; p.gcd = PLAYER.GLOBAL_COOLDOWN; p.stats.casts++;
          this._events.push({ type: 'cast', pid: id, spellId: s.id, x: p.x, y: p.y + 1.3, z: p.z, ax: c.ax, ay: c.ay, az: c.az, rewind: c.rewind });
        }
      }
      f.cast = null; f.jump = false; f.fizzle = false;
    }
  }
  drainEvents() { const e = this._events; this._events = []; return e; }
  getState() { return JSON.parse(JSON.stringify({ time: this.time, tick: this.tick, rules: this.rules, match: this.match, players: [...this.players.values()], projectiles: this.projectiles, walls: this.walls, zones: this.zones, beams: this.beams })); }
  setState(s) {
    this.time = s.time; this.tick = s.tick; this.rules = s.rules; this.match = s.match;
    const seen = new Set();
    for (const ps of s.players) { seen.add(ps.id); const p = this.players.get(ps.id); if (p) Object.assign(p, ps); else this.players.set(ps.id, { ...ps }); }
    for (const id of [...this.players.keys()]) if (!seen.has(id)) this.players.delete(id);
    this.projectiles = s.projectiles; this.walls = s.walls; this.zones = s.zones; this.beams = s.beams;
  }
}
