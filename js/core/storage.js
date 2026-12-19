// Persistent profile storage. localStorage wrapped in try/catch with an in-memory fallback
// (private mode, sandboxed iframes, quota errors never break the game).
import { STORAGE_KEY } from '../../shared/constants.js';

export const DEFAULT_SETTINGS = Object.freeze({
  sensitivity: 1.0,     // 0.2 .. 3
  fov: 78,              // 60 .. 100
  masterVolume: 0.8,    // 0 .. 1
  musicVolume: 0.55,
  sfxVolume: 0.9,
  muted: false,
  quality: 'auto',      // 'auto' | 'low' | 'med' | 'high'
  showFps: false,
  leftHanded: false,    // mirror the mobile layout
  invertY: false,
  haptics: true,
  playerName: '',
});

const DEFAULT_PROFILE = () => ({
  settings: { ...DEFAULT_SETTINGS },
  discovered: ['fireball', 'heal', 'shield'],
  tutorialDone: false,
  stats: { matches: 0, wins: 0, casts: 0, kills: 0 },
});

let memory = null;
let storageOk = true;

function readRaw() {
  if (!storageOk) return memory;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    storageOk = false;
    return memory;
  }
}

function writeRaw(obj) {
  memory = obj;
  if (!storageOk) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch (e) {
    storageOk = false;
  }
}

function merge(def, src) {
  if (!src || typeof src !== 'object') return def;
  const out = { ...def };
  for (const k of Object.keys(def)) {
    if (src[k] === undefined) continue;
    if (def[k] && typeof def[k] === 'object' && !Array.isArray(def[k])) out[k] = merge(def[k], src[k]);
    else if (typeof src[k] === typeof def[k] || def[k] === null) out[k] = src[k];
  }
  return out;
}

export const Profile = {
  data: null,
  load() {
    this.data = merge(DEFAULT_PROFILE(), readRaw());
    if (!Array.isArray(this.data.discovered)) this.data.discovered = DEFAULT_PROFILE().discovered;
    if (!this.data.settings.playerName) {
      this.data.settings.playerName = 'Mage' + Math.floor(100 + Math.random() * 900);
    }
    memory = this.data;
    return this.data;
  },
  save() { if (this.data) writeRaw(this.data); },
  get settings() { return (this.data || this.load()).settings; },
  setSetting(key, value) { this.settings[key] = value; this.save(); },
  isDiscovered(id) { return (this.data || this.load()).discovered.includes(id); },
  /** returns true if this was a new discovery */
  discover(id) {
    const d = this.data || this.load();
    if (d.discovered.includes(id)) return false;
    d.discovered.push(id);
    this.save();
    return true;
  },
  get tutorialDone() { return (this.data || this.load()).tutorialDone; },
  setTutorialDone(v = true) { (this.data || this.load()).tutorialDone = v; this.save(); },
  addStats(delta) {
    const s = (this.data || this.load()).stats;
    for (const k of Object.keys(delta)) s[k] = (s[k] || 0) + delta[k];
    this.save();
  },
  resetProgress() {
    const keepSettings = { ...this.settings };
    this.data = DEFAULT_PROFILE();
    this.data.settings = keepSettings;
    this.save();
  },
  get persistent() { return storageOk; },
};
