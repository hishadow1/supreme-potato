// RUNE DUEL audio engine (AUDIO module). Everything is synthesized with WebAudio: no audio files.
// Art direction "Small Magic": warm, cozy-but-epic. Music is a generative layered score (warm pad, bell
// arpeggio, soft percussion, combat drums/bass/brass) whose layers crossfade with combat intensity.
// SFX are short procedural recipes played through a fixed pool of spatial voice channels.
//
// Graph:  voice vca → channel (gain → lowpass → stereo pan) → sfxBus ─┐
//                                              └→ send → sfxRev ─→ reverb ─┤
//         layers (pad/bells/perc/combat) → duck → musicLP → musicBus ─────┼→ master → compressor → out
//         stingers ─────────────────────────────────────→ musicBus      ─┘
import { Disposer } from '../core/bus.js';
import { DEFAULT_SETTINGS } from '../core/storage.js';
import { PLAYER, MATCH } from '../../shared/constants.js';
import { clamp, lerp, smoothstep } from '../../shared/math.js';

const MAX_CHANNELS = 28;   // concurrent SFX voices, one-shots and loops together
const MAX_LOOPS = 12;
const MAX_FLIGHT = 4;      // concurrent projectile flight loops
const TICK_MS = 50;
const LOOKAHEAD = 0.3;     // seconds of music/heartbeat scheduled ahead
const SILENT = 0.0001;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const rand = (a, b) => a + Math.random() * (b - a);
const EMPTY = Object.freeze({});
const hz = (f) => Math.min(20000, Math.max(10, f));

// ---------------------------------------------------------------------------------------------------
// Kit: node factory bound to the group being built. Every node is tracked on the group so it is
// disconnected and counted down when the group's last source ends.
class Kit {
  constructor(engine) { this.E = engine; this.g = null; this.out = null; this.loopEnd = 0; }
  bind(g, out, loopEnd = 0) { this.g = g; this.out = out; this.loopEnd = loopEnd; return this; }
  track(n) {
    this.g.nodes.push(n);
    if (this.g.music) this.E._musicNodes++; else this.E._sfxNodes++;
    return n;
  }
  src(s, t0, t1, offset = 0) {
    const g = this.g;
    this.track(s);
    g.live++;
    g.srcs.push(s);
    s.onended = g.onEnd;
    s.start(t0, offset);
    s.stop(t1 != null ? t1 : (this.loopEnd || t0 + 4));
    return s;
  }
  gain(v = 1) { const n = this.E.ctx.createGain(); n.gain.value = v; return this.track(n); }
  filt(type, f, q = 0.707) {
    const n = this.E.ctx.createBiquadFilter();
    n.type = type; n.frequency.value = hz(f); n.Q.value = q;
    return this.track(n);
  }
  osc(type, f, t0, t1) {
    const o = this.E.ctx.createOscillator();
    o.type = type;
    o.frequency.value = hz(f * this.g.r);
    o.frequency.setValueAtTime(hz(f * this.g.r), t0);
    return this.src(o, t0, t1);
  }
  noise(kind, t0, t1) {
    const s = this.E.ctx.createBufferSource();
    s.buffer = this.E._buffers[kind];
    s.loop = true;
    return this.src(s, t0, t1, Math.random() * 1.5);
  }
  // Exponential AD(SR) on a gain param. sus: attack then hold until the loop ends.
  env(p, t, a, peak, d, hold = 0, sus = false) {
    const pk = Math.max(peak, 0.0002);
    p.setValueAtTime(SILENT, t);
    p.exponentialRampToValueAtTime(pk, t + Math.max(a, 0.001));
    if (sus) return;
    if (hold > 0) p.setValueAtTime(pk, t + a + hold);
    p.exponentialRampToValueAtTime(SILENT, t + a + hold + d);
  }
  lfo(param, f, depth, t, t1 = null) {
    const o = this.osc('sine', f / this.g.r, t, t1);
    const d = this.gain(depth);
    o.connect(d); d.connect(param);
    return o;
  }
  // tone {t, f, f2, gl, a, d, hold, v, type, det, sus, out}
  tone(p) {
    const t = p.t, a = p.a ?? 0.005, d = p.d ?? 0.3, hold = p.hold ?? 0;
    const end = p.sus ? null : t + a + hold + d + 0.03;
    const s = this.osc(p.type || 'sine', p.f, t, end);
    if (p.det) s.detune.value = p.det;
    if (p.f2 && p.f2 !== p.f) s.frequency.exponentialRampToValueAtTime(hz(p.f2 * this.g.r), t + (p.gl ?? (a + hold + d)));
    const v = this.gain(0);
    this.env(v.gain, t, a, p.v ?? 0.3, d, hold, p.sus);
    s.connect(v); v.connect(p.out || this.out);
    return s;
  }
  // filtered noise {t, buf, type, f, f2, gl, q, a, d, hold, v, sus, out}
  nz(p) {
    const t = p.t, a = p.a ?? 0.005, d = p.d ?? 0.3, hold = p.hold ?? 0;
    const end = p.sus ? null : t + a + hold + d + 0.03;
    const s = this.noise(p.buf || 'white', t, end);
    const f = this.filt(p.type || 'bandpass', p.f * this.g.r, p.q ?? 0.9);
    f.frequency.setValueAtTime(hz(p.f * this.g.r), t);
    if (p.f2) f.frequency.exponentialRampToValueAtTime(hz(p.f2 * this.g.r), t + (p.gl ?? (a + hold + d)));
    const v = this.gain(0);
    this.env(v.gain, t, a, p.v ?? 0.3, d, hold, p.sus);
    s.connect(f); f.connect(v); v.connect(p.out || this.out);
    return f;
  }
  crackle(p) { return this.nz({ buf: 'crackle', type: 'highpass', f: 2200, q: 0.7, ...p }); }
  // FM bell {t, f, d, v, ratio, idx, a, out}
  bell(p) {
    const t = p.t, d = p.d ?? 1, f = p.f, ratio = p.ratio ?? 3.5, idx = p.idx ?? 2;
    const c = this.osc('sine', f, t, t + d + 0.05);
    const m = this.osc('sine', f * ratio, t, t + d + 0.05);
    const mg = this.gain(0);
    const dev = f * this.g.r * idx;
    mg.gain.setValueAtTime(dev, t);
    mg.gain.exponentialRampToValueAtTime(Math.max(dev * 0.03, 0.01), t + d);
    m.connect(mg); mg.connect(c.frequency);
    const v = this.gain(0);
    this.env(v.gain, t, p.a ?? 0.003, p.v ?? 0.2, d);
    c.connect(v); v.connect(p.out || this.out);
  }
  // Many bubbles from one oscillator: each bubble is a fast upward chirp with its own blip envelope.
  bubbles(p) {
    const { t, n, span, lo, hi } = p, v = p.v ?? 0.2;
    const o = this.osc('sine', lo, t, t + span + 0.15);
    const a = this.gain(0);
    a.gain.setValueAtTime(0, t);
    const step = span / n;
    for (let i = 0; i < n; i++) {
      const bt = t + i * step + Math.random() * step * 0.5;
      const f = hz(rand(lo, hi) * this.g.r);
      o.frequency.setValueAtTime(f, bt);
      o.frequency.exponentialRampToValueAtTime(hz(f * 2.3), bt + 0.05);
      a.gain.setValueAtTime(0, bt);
      a.gain.linearRampToValueAtTime(v * rand(0.6, 1), bt + 0.004);
      a.gain.exponentialRampToValueAtTime(SILENT, bt + 0.06);
    }
    o.connect(a); a.connect(p.out || this.out);
  }
  // Drum roll from one oscillator with repeated envelopes, crescendo v0 → v1.
  roll(p) {
    const { t, dur, n, f } = p;
    const o = this.osc('sine', f, t, t + dur + 0.5);
    const a = this.gain(0);
    a.gain.setValueAtTime(0, t);
    for (let i = 0; i < n; i++) {
      const bt = t + (dur * i) / n;
      a.gain.setValueAtTime(SILENT, bt);
      a.gain.exponentialRampToValueAtTime(lerp(p.v0, p.v1, i / (n - 1)), bt + 0.006);
      a.gain.exponentialRampToValueAtTime(SILENT, bt + (i === n - 1 ? 0.45 : dur / n));
    }
    o.connect(a); a.connect(p.out || this.out);
  }
  // Brass-ish chord: detuned saws through an enveloped lowpass {t, notes(hz), a, d, hold, v, cut}
  brass(p) {
    const t = p.t, a = p.a ?? 0.04, d = p.d ?? 0.6, hold = p.hold ?? 0, cut = p.cut ?? 2600;
    const end = t + a + hold + d + 0.05;
    const lp = this.filt('lowpass', cut * 0.2, 1.4);
    lp.frequency.setValueAtTime(hz(cut * 0.2), t);
    lp.frequency.exponentialRampToValueAtTime(hz(cut), t + a + 0.02);
    lp.frequency.exponentialRampToValueAtTime(hz(cut * 0.3), end);
    const amp = this.gain(0);
    this.env(amp.gain, t, a, p.v ?? 0.15, d, hold);
    for (const f of p.notes) {
      this.tone({ t, f, type: 'sawtooth', a: 0.001, d: 0.001, hold: a + hold + d, v: 0.5, det: -7, out: lp });
      this.tone({ t, f, type: 'sawtooth', a: 0.001, d: 0.001, hold: a + hold + d, v: 0.5, det: 7, out: lp });
    }
    lp.connect(amp); amp.connect(p.out || this.out);
  }
  // Soft "aah" choir: saws through two vowel formants.
  choir(p) {
    const t = p.t, a = p.a ?? 0.4, d = p.d ?? 1.2, hold = p.hold ?? 0.2;
    const f1 = this.filt('bandpass', 720, 5), f2 = this.filt('bandpass', 1150, 6);
    const amp = this.gain(0);
    this.env(amp.gain, t, a, p.v ?? 0.12, d, hold);
    const vib = this.osc('sine', 5.2 / this.g.r, t, t + a + hold + d + 0.05);
    const vd = this.gain(9);
    vib.connect(vd);
    for (const f of p.notes) {
      const s = this.tone({ t, f, type: 'sawtooth', a: 0.001, d: 0.001, hold: a + hold + d, v: 0.5, out: f1 });
      s.connect(f2);
      vd.connect(s.detune);
    }
    f1.connect(amp); f2.connect(amp); amp.connect(p.out || this.out);
  }
}

// ---------------------------------------------------------------------------------------------------
// SFX recipes: fn(k, t, o) builds the sound into k.out starting at ctx time t.
// prio (steal order), gap (min seconds between retriggers), max (concurrent of this name), vary (pitch).
const D5 = 587.33, FS5 = 739.99, A5 = 880, B5 = 987.77, D6 = 1174.66, E6 = 1318.51, FS6 = 1479.98;
const G6 = 1567.98, A6 = 1760, B6 = 1975.53, D7 = 2349.32;

const SFX = {
  // --- UI ---
  click: { prio: 3, gap: 0.03, max: 3, fn(k, t) {
    k.tone({ t, type: 'triangle', f: 1400, f2: 900, a: 0.002, d: 0.05, v: 0.22 });
    k.nz({ t, type: 'highpass', f: 3000, a: 0.001, d: 0.02, v: 0.1 });
  } },
  hover: { prio: 1, gap: 0.05, max: 2, fn(k, t) {
    k.tone({ t, f: 2200, f2: 2450, a: 0.006, d: 0.05, v: 0.05 });
  } },
  open: { prio: 3, gap: 0.1, max: 2, fn(k, t) {
    k.nz({ t, buf: 'pink', f: 600, f2: 2400, q: 1, a: 0.08, d: 0.25, v: 0.22 });
    k.bell({ t, f: D6, ratio: 2, idx: 1.2, d: 0.8, v: 0.11 });
    k.bell({ t: t + 0.07, f: A6, ratio: 2, idx: 1.2, d: 0.7, v: 0.09 });
  } },
  close: { prio: 3, gap: 0.1, max: 2, fn(k, t) {
    k.nz({ t, buf: 'pink', f: 2400, f2: 500, q: 1, a: 0.03, d: 0.25, v: 0.2 });
    k.bell({ t, f: A5, ratio: 2, idx: 1.2, d: 0.5, v: 0.09 });
  } },
  countdown: { prio: 3, gap: 0.3, max: 4, vary: 0, fn(k, t) {
    k.tone({ t, f: 880, a: 0.002, d: 0.2, v: 0.32 });
    k.tone({ t, type: 'triangle', f: 1760, a: 0.001, d: 0.06, v: 0.1 });
    k.nz({ t, type: 'highpass', f: 4000, a: 0.001, d: 0.02, v: 0.08 });
  } },
  fight: { prio: 3, gap: 0.5, max: 1, vary: 0, fn(k, t) {
    k.brass({ t, notes: [mtof(62), mtof(66), mtof(69), mtof(74)], a: 0.03, d: 0.9, hold: 0.15, v: 0.2, cut: 3200 });
    k.tone({ t, f: 85, f2: 48, a: 0.003, d: 0.6, v: 0.7 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 500, a: 0.003, d: 0.3, v: 0.4 });
    k.nz({ t, type: 'highpass', f: 6000, a: 0.02, d: 1.2, v: 0.12 });
    k.bell({ t: t + 0.04, f: D6, ratio: 2, d: 1.2, v: 0.12 });
    k.bell({ t: t + 0.1, f: A6, ratio: 2, d: 1.1, v: 0.1 });
  } },
  // --- stingers (routed to the music bus) ---
  menu: { prio: 3, gap: 1, max: 1, music: true, vary: 0, fn(k, t) {
    const notes = [62, 64, 66, 69, 71, 74, 76, 78, 81];
    for (let i = 0; i < notes.length; i++) {
      k.tone({ t: t + i * 0.055, type: 'triangle', f: mtof(notes[i]), a: 0.003, d: 0.9, v: 0.09 });
    }
    k.bell({ t: t + 0.55, f: D6, ratio: 2, idx: 1.4, d: 2.2, v: 0.12 });
    k.bell({ t: t + 0.58, f: A6, ratio: 2, idx: 1.4, d: 2, v: 0.08 });
    k.tone({ t: t + 0.5, f: mtof(50), a: 0.3, d: 1.8, v: 0.12 });
  } },
  victory: { prio: 3, gap: 1, max: 1, music: true, vary: 0, fn(k, t) {
    k.roll({ t, dur: 0.6, n: 10, f: mtof(38), v0: 0.08, v1: 0.5 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 300, a: 0.6, d: 0.2, v: 0.25 });
    k.brass({ t: t + 0.6, notes: [mtof(62), mtof(66), mtof(69)], a: 0.03, d: 0.3, v: 0.16 });
    k.brass({ t: t + 0.95, notes: [mtof(67), mtof(71), mtof(74)], a: 0.03, d: 0.25, v: 0.16 });
    k.brass({ t: t + 1.25, notes: [mtof(69), mtof(73), mtof(76)], a: 0.03, d: 0.25, v: 0.17 });
    k.brass({ t: t + 1.6, notes: [mtof(50), mtof(57), mtof(62), mtof(66), mtof(69), mtof(74)], a: 0.04, hold: 0.5, d: 1.8, v: 0.2, cut: 3600 });
    k.tone({ t: t + 1.6, f: 90, f2: 45, a: 0.004, d: 0.9, v: 0.6 });
    k.nz({ t: t + 1.1, type: 'highpass', f: 5000, a: 0.5, d: 2, v: 0.14 });
    const arp = [D6, FS6, A6, D7];
    for (let i = 0; i < arp.length; i++) k.bell({ t: t + 1.6 + i * 0.08, f: arp[i], ratio: 2, d: 1.6, v: 0.12 });
  } },
  defeat: { prio: 3, gap: 1, max: 1, music: true, vary: 0, fn(k, t) {
    const fall = [B5, A5, FS5, D5];
    for (let i = 0; i < fall.length; i++) k.bell({ t: t + i * 0.45, f: fall[i], ratio: 2, idx: 1.3, d: 1.6, v: 0.15 });
    const lp = k.filt('lowpass', 650, 0.8);
    const amp = k.gain(0);
    k.env(amp.gain, t, 0.5, 0.2, 2.4, 0.3);
    for (const m of [47, 54, 59, 62]) {
      const s = k.tone({ t, type: 'sawtooth', f: mtof(m), a: 0.001, d: 0.001, hold: 3.2, v: 0.4, out: lp });
      s.detune.setValueAtTime(0, t + 1.2);
      s.detune.linearRampToValueAtTime(-40, t + 3.2);
    }
    lp.connect(amp); amp.connect(k.out);
    k.tone({ t, f: 62, f2: 40, a: 0.01, d: 0.8, v: 0.35 });
  } },
  // --- game feedback ---
  discover: { prio: 3, gap: 0.5, max: 1, vary: 0, fn(k, t) {
    const gl = [69, 71, 74, 76, 78, 81, 83, 86, 88, 90];
    for (let i = 0; i < gl.length; i++) k.tone({ t: t + i * 0.045, f: mtof(gl[i]), a: 0.003, d: 0.5, v: 0.08 });
    const t2 = t + 0.48;
    k.brass({ t: t2, notes: [mtof(50), mtof(57), mtof(62), mtof(66)], a: 0.06, hold: 0.4, d: 1.5, v: 0.17, cut: 2800 });
    k.choir({ t: t2, notes: [mtof(62), mtof(66), mtof(69)], a: 0.5, hold: 0.4, d: 1.4, v: 0.14 });
    k.bell({ t: t2, f: D6, ratio: 2, d: 2, v: 0.12 });
    k.bell({ t: t2 + 0.06, f: FS6, ratio: 2, d: 1.9, v: 0.1 });
    k.bell({ t: t2 + 0.12, f: A6, ratio: 2, d: 1.8, v: 0.1 });
    k.nz({ t: t2, type: 'highpass', f: 8000, a: 0.3, d: 1.5, v: 0.05 });
    k.tone({ t: t2, f: 75, f2: 45, a: 0.004, d: 0.5, v: 0.4 });
  } },
  recognized: { prio: 3, gap: 0.08, max: 2, fn(k, t) {
    k.bell({ t, f: A5, ratio: 2, idx: 1.5, d: 0.6, v: 0.18 });
    k.bell({ t: t + 0.08, f: E6, ratio: 2, idx: 1.5, d: 0.9, v: 0.18 });
    k.tone({ t, f: 440, a: 0.02, d: 0.4, v: 0.07 });
    k.nz({ t, type: 'highpass', f: 7000, a: 0.02, d: 0.4, v: 0.06 });
  } },
  hint: { prio: 3, gap: 0.5, max: 1, fn(k, t) {
    k.bell({ t, f: D6, ratio: 1.5, idx: 1.2, d: 1, v: 0.11 });
    k.bell({ t: t + 0.18, f: A5, ratio: 1.5, idx: 1.2, d: 1, v: 0.1 });
    k.bell({ t: t + 0.36, f: E6, ratio: 1.5, idx: 1.2, d: 1.3, v: 0.11 });
  } },
  fizzle: { prio: 2, gap: 0.12, max: 3, fn(k, t) {
    k.nz({ t, buf: 'pink', f: 900, f2: 250, q: 1.5, a: 0.01, d: 0.4, v: 0.32 });
    const s = k.tone({ t, f: 420, f2: 170, a: 0.01, d: 0.35, v: 0.15 });
    k.lfo(s.frequency, 14, 25, t, t + 0.4);
    k.crackle({ t, f: 1800, d: 0.25, v: 0.12 });
  } },
  hit: { prio: 3, gap: 0.05, max: 3, fn(k, t) {
    k.tone({ t, f: 160, f2: 50, a: 0.003, d: 0.22, v: 0.65 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 900, f2: 200, a: 0.002, d: 0.15, v: 0.45 });
    k.nz({ t, f: 2200, q: 1, a: 0.001, d: 0.05, v: 0.14 });
  } },
  hitmarker: { prio: 3, gap: 0.04, max: 3, fn(k, t) {
    k.tone({ t, f: 1900, a: 0.001, d: 0.07, v: 0.2 });
    k.tone({ t, type: 'triangle', f: 2850, a: 0.001, d: 0.04, v: 0.07 });
  } },
  block: { prio: 2, gap: 0.06, max: 3, fn(k, t) {
    k.tone({ t, f: 700, f2: 620, a: 0.002, d: 0.15, v: 0.18 });
    k.bell({ t, f: 1400, ratio: 1.41, idx: 1.5, d: 0.3, v: 0.1 });
  } },
  kill: { prio: 3, gap: 0.2, max: 2, fn(k, t) {
    k.tone({ t, f: 110, f2: 45, a: 0.003, d: 0.3, v: 0.5 });
    k.bell({ t, f: A5, ratio: 2, d: 0.5, v: 0.18 });
    k.bell({ t: t + 0.09, f: D6, ratio: 2, d: 0.9, v: 0.2 });
    k.nz({ t, type: 'highpass', f: 7000, a: 0.05, d: 0.5, v: 0.06 });
  } },
  death: { prio: 2, gap: 0.15, max: 3, fn(k, t) {
    k.tone({ t, f: 320, f2: 70, a: 0.01, d: 0.7, v: 0.32 });
    k.nz({ t, buf: 'pink', type: 'lowpass', f: 1800, f2: 200, a: 0.02, d: 0.7, v: 0.24 });
    k.tone({ t, type: 'triangle', f: 220, f2: 110, a: 0.02, d: 0.5, v: 0.07 });
  } },
  respawn: { prio: 2, gap: 0.2, max: 2, fn(k, t) {
    k.nz({ t, f: 800, f2: 5000, q: 1.5, a: 0.4, d: 0.3, v: 0.09 });
    k.bell({ t: t + 0.1, f: D5, ratio: 2, d: 0.8, v: 0.1 });
    k.bell({ t: t + 0.2, f: A5, ratio: 2, d: 0.8, v: 0.1 });
    k.bell({ t: t + 0.3, f: D6, ratio: 2, d: 1, v: 0.1 });
  } },
  roundEnd: { prio: 3, gap: 1, max: 1, vary: 0, fn(k, t) {
    k.bell({ t, f: D5, ratio: 2, d: 1.5, v: 0.12 });
    k.bell({ t, f: FS5, ratio: 2, d: 1.5, v: 0.1 });
    k.bell({ t, f: A5, ratio: 2, d: 1.5, v: 0.1 });
    k.tone({ t, f: 146.83, a: 0.02, d: 1, v: 0.14 });
  } },
  heartbeat: { prio: 3, gap: 0.2, max: 2, vary: 0, fn(k, t) {
    k.tone({ t, f: 70, f2: 45, a: 0.006, d: 0.14, v: 0.8 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 150, a: 0.004, d: 0.08, v: 0.4 });
    k.tone({ t: t + 0.17, f: 62, f2: 42, a: 0.006, d: 0.12, v: 0.55 });
  } },
  dotBurn: { prio: 1, gap: 0.25, max: 2, fn(k, t) {
    k.crackle({ t, f: 2000, d: 0.2, v: 0.6 });
    k.nz({ t, buf: 'pink', f: 1500, a: 0.005, d: 0.1, v: 0.14 });
  } },
  dotPoison: { prio: 1, gap: 0.25, max: 2, fn(k, t) {
    k.bubbles({ t, n: 3, span: 0.2, lo: 300, hi: 700, v: 0.12 });
  } },
  // --- movement ---
  step: { prio: 0, gap: 0.1, max: 3, vary: 0.08, fn(k, t) {
    k.nz({ t, f: rand(320, 480), q: 1.2, a: 0.002, d: 0.07, v: 0.16 });
    k.tone({ t, f: 110, f2: 70, a: 0.002, d: 0.06, v: 0.12 });
  } },
  jump: { prio: 1, gap: 0.15, max: 2, fn(k, t) {
    k.nz({ t, buf: 'pink', f: 500, f2: 1400, a: 0.02, d: 0.18, v: 0.14 });
    k.tone({ t, f: 180, f2: 260, a: 0.01, d: 0.1, v: 0.05 });
  } },
  land: { prio: 1, gap: 0.15, max: 2, fn(k, t) {
    k.tone({ t, f: 120, f2: 50, a: 0.002, d: 0.15, v: 0.38 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 600, a: 0.003, d: 0.2, v: 0.24 });
    k.nz({ t, f: 300, q: 0.8, a: 0.002, d: 0.12, v: 0.09 });
  } },
  // --- drawing ---
  drawStart: { prio: 3, gap: 0.08, max: 2, fn(k, t) {
    k.nz({ t, f: 1500, f2: 6000, q: 2, a: 0.12, d: 0.2, v: 0.09 });
    k.bell({ t: t + 0.05, f: A6, ratio: 2, idx: 1, d: 0.6, v: 0.07 });
    k.tone({ t, f: D5, f2: A5, a: 0.1, d: 0.3, v: 0.05 });
  } },
  drawEnd: { prio: 3, gap: 0.08, max: 2, fn(k, t) {
    k.nz({ t, f: 6000, f2: 1500, q: 2, a: 0.02, d: 0.2, v: 0.07 });
    k.tone({ t, f: A5, f2: D5, a: 0.01, d: 0.2, v: 0.04 });
  } },
  // --- shared spell aftermath ---
  deflect: { prio: 2, gap: 0.06, max: 3, fn(k, t) {
    k.nz({ t, buf: 'pink', f: 600, f2: 2000, q: 1, a: 0.02, d: 0.2, v: 0.24 });
    k.bell({ t, f: 2100, ratio: 1.41, d: 0.4, v: 0.11 });
  } },
  shieldBreak: { prio: 2, gap: 0.1, max: 2, fn(k, t) {
    k.crackle({ t, f: 3000, d: 0.5, v: 0.34 });
    k.nz({ t, f: 5000, f2: 2500, q: 2, a: 0.002, d: 0.4, v: 0.24 });
    const fs = [2600, 1900, 1400];
    for (let i = 0; i < 3; i++) k.bell({ t: t + i * 0.04, f: fs[i], ratio: 2.76, idx: 1.6, d: 0.5, v: 0.09 });
    k.tone({ t, f: 300, f2: 120, a: 0.003, d: 0.3, v: 0.18 });
  } },
  wallUp: { prio: 2, gap: 0.1, max: 2, fn(k, t) {
    k.nz({ t, type: 'highpass', f: 2000, f2: 8000, a: 0.25, d: 0.15, v: 0.11 });
    k.crackle({ t: t + 0.05, type: 'bandpass', f: 3000, q: 1.2, a: 0.01, d: 0.45, v: 0.42 });
    for (let i = 0; i < 4; i++) k.bell({ t: t + 0.06 + i * 0.05, f: rand(2200, 4200), ratio: 2.76, idx: 1.6, d: 0.6, v: 0.07 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 500, a: 0.01, d: 0.35, v: 0.3 });
    k.tone({ t, f: 90, f2: 60, a: 0.005, d: 0.25, v: 0.24 });
  } },
  wallBreak: { prio: 2, gap: 0.1, max: 2, fn(k, t) {
    k.crackle({ t, f: 2000, d: 0.7, v: 0.42 });
    k.nz({ t, f: 3500, f2: 1500, q: 1, a: 0.003, d: 0.6, v: 0.28 });
    const fs = [3100, 2400, 1700, 1200];
    for (let i = 0; i < 4; i++) k.bell({ t: t + i * 0.05, f: fs[i], ratio: 2.76, idx: 1.6, d: 0.7, v: 0.09 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 400, a: 0.004, d: 0.5, v: 0.34 });
  } },
  thunder: { prio: 2, gap: 0.3, max: 2, fn(k, t) { thunder(k, t, 1); } },

  // --- spells: cast:<id> plays at the caster, impact:<id> where it lands ---
  'cast:fireball': { prio: 2, fn(k, t) {
    k.nz({ t, buf: 'pink', f: 300, f2: 2200, gl: 0.18, q: 1.1, a: 0.06, d: 0.45, v: 0.42 });
    k.crackle({ t, f: 2200, a: 0.02, d: 0.5, v: 0.3 });
    k.tone({ t, f: 95, f2: 50, a: 0.01, d: 0.3, v: 0.32 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 700, a: 0.02, d: 0.3, v: 0.22 });
  } },
  'impact:fireball': { prio: 2, fn(k, t) {
    k.tone({ t, f: 90, f2: 32, a: 0.003, d: 0.5, v: 0.75 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 1800, f2: 120, a: 0.003, d: 0.9, v: 0.75 });
    k.nz({ t, f: 1200, f2: 400, q: 0.7, a: 0.002, d: 0.25, v: 0.28 });
    k.crackle({ t: t + 0.05, f: 1800, a: 0.02, d: 0.9, v: 0.34 });
  } },
  'cast:heal': { prio: 2, fn(k, t) {
    for (const f of [D5, FS5, A5]) k.tone({ t, f, a: 0.15, d: 0.9, v: 0.06 });
    const ch = [D6, E6, FS6, A6, D7];
    for (let i = 0; i < ch.length; i++) k.bell({ t: t + i * 0.07, f: ch[i], ratio: 2, idx: 1.3, d: 1.2, v: 0.12 });
    k.nz({ t, type: 'highpass', f: 7000, a: 0.2, d: 0.6, v: 0.05 });
  } },
  'impact:heal': { prio: 1, gap: 0.15, max: 3, fn(k, t) {
    const ch = [A6, D7, 2959.96];
    for (let i = 0; i < ch.length; i++) k.bell({ t: t + i * 0.05, f: ch[i], ratio: 2, idx: 1, d: 0.7, v: 0.08 });
    k.nz({ t, type: 'highpass', f: 8000, a: 0.05, d: 0.3, v: 0.04 });
  } },
  'cast:shield': { prio: 2, fn(k, t) {
    k.tone({ t, f: 160, f2: 330, gl: 0.25, a: 0.02, d: 0.35, v: 0.28 });
    k.tone({ t, type: 'triangle', f: 110, a: 0.15, hold: 0.2, d: 0.4, v: 0.11 });
    k.bell({ t: t + 0.05, f: G6, ratio: 3, idx: 1.2, d: 0.6, v: 0.09 });
    k.nz({ t, f: 2500, q: 3, a: 0.1, d: 0.3, v: 0.05 });
  } },
  'impact:shield': { prio: 2, gap: 0.05, fn(k, t) {
    const s = k.tone({ t, f: 600, f2: 280, a: 0.002, d: 0.35, v: 0.28 });
    k.lfo(s.frequency, 22, 40, t, t + 0.4);
    k.nz({ t, f: 1400, q: 2, a: 0.001, d: 0.12, v: 0.18 });
    k.tone({ t, f: 140, f2: 90, a: 0.002, d: 0.15, v: 0.22 });
  } },
  'cast:icewall': { prio: 2, fn(k, t) {
    k.nz({ t, type: 'highpass', f: 3000, f2: 7000, a: 0.15, d: 0.25, v: 0.11 });
    k.bell({ t, f: 2637, ratio: 2.76, idx: 1.4, d: 0.5, v: 0.09 });
    k.tone({ t, f: E6, f2: 2637, a: 0.1, d: 0.2, v: 0.04 });
  } },
  'impact:icewall': { prio: 2, gap: 0.05, fn(k, t) {
    k.bell({ t, f: rand(2800, 3400), ratio: 2.76, idx: 1.5, d: 0.35, v: 0.13 });
    k.crackle({ t, f: 3500, d: 0.15, v: 0.2 });
    k.nz({ t, f: 2500, q: 1.5, a: 0.001, d: 0.06, v: 0.14 });
  } },
  'cast:lightning': { prio: 2, fn(k, t) {
    zap(k, t, 0.25, 0.22);
    k.crackle({ t, f: 3000, d: 0.3, v: 0.32 });
    k.nz({ t, type: 'highpass', f: 4000, a: 0.001, d: 0.05, v: 0.26 });
  } },
  'impact:lightning': { prio: 2, fn(k, t) {
    k.nz({ t, type: 'highpass', f: 1500, a: 0.0005, d: 0.08, v: 0.6 });
    k.crackle({ t, f: 2500, a: 0.002, d: 0.45, v: 0.45 });
    zap(k, t, 0.18, 0.18);
    thunder(k, t + clamp((k.g.dist || 0) / 343, 0.03, 0.35), 0.85);
  } },
  'cast:blink': { prio: 2, fn(k, t) {
    k.tone({ t, f: 320, f2: 2600, gl: 0.12, a: 0.005, d: 0.14, v: 0.22 });
    k.tone({ t, type: 'triangle', f: 640, f2: 5200, gl: 0.1, a: 0.005, d: 0.1, v: 0.05 });
    k.nz({ t, f: 1500, f2: 8000, q: 2, a: 0.01, d: 0.12, v: 0.14 });
  } },
  'impact:blink': { prio: 2, fn(k, t) {
    k.tone({ t, f: 2400, f2: 500, a: 0.003, d: 0.16, v: 0.13 });
    k.tone({ t, f: 300, f2: 160, a: 0.002, d: 0.1, v: 0.22 });
    k.bell({ t: t + 0.03, f: A6, ratio: 2, idx: 1, d: 0.5, v: 0.07 });
    k.bell({ t: t + 0.08, f: 2637, ratio: 2, idx: 1, d: 0.5, v: 0.06 });
  } },
  'cast:meteor': { prio: 2, fn(k, t) {
    k.brass({ t, notes: [mtof(47), mtof(54)], a: 0.25, d: 0.8, v: 0.16, cut: 1200 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 500, a: 0.2, d: 0.6, v: 0.28 });
    k.tone({ t, f: 60, f2: 40, a: 0.1, d: 0.8, v: 0.22 });
    k.bell({ t: t + 0.1, f: 493.88, ratio: 3.5, idx: 2.5, d: 1.2, v: 0.07 });
  } },
  'impact:meteor': { prio: 3, max: 3, fn(k, t) {
    k.tone({ t, f: 70, f2: 24, a: 0.004, d: 1.1, v: 0.95 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 2500, f2: 90, a: 0.003, d: 1.6, v: 0.85 });
    k.nz({ t, f: 900, f2: 300, q: 0.6, a: 0.002, d: 0.35, v: 0.38 });
    k.crackle({ t: t + 0.08, f: 1500, a: 0.02, d: 1.2, v: 0.38 });
    k.nz({ t: t + 0.1, buf: 'pink', type: 'lowpass', f: 600, a: 0.3, d: 1.5, v: 0.24 });
  } },
  'cast:lifedrain': { prio: 2, fn(k, t) {
    const lp = k.filt('lowpass', 200, 1.2);
    lp.frequency.setValueAtTime(200, t);
    lp.frequency.exponentialRampToValueAtTime(900, t + 0.35);
    lp.connect(k.out);
    k.tone({ t, type: 'sawtooth', f: 123.47, a: 0.35, d: 0.4, v: 0.12, out: lp });
    k.tone({ t, type: 'sawtooth', f: 130.81, a: 0.35, d: 0.4, v: 0.12, out: lp });
    k.nz({ t, buf: 'pink', f: 300, f2: 1200, q: 2, a: 0.35, d: 0.1, v: 0.14 });
    k.tone({ t, f: A5, f2: 659.25, a: 0.2, d: 0.4, v: 0.04 });
  } },
  'impact:lifedrain': { prio: 2, gap: 0.1, fn(k, t) {
    k.tone({ t, f: 420, f2: 110, a: 0.005, d: 0.18, v: 0.28 });
    k.tone({ t, f: 70, f2: 45, a: 0.004, d: 0.2, v: 0.28 });
    k.bell({ t, f: 659.25, ratio: 1.5, idx: 1.5, d: 0.5, v: 0.06 });
  } },
  'cast:poisonnova': { prio: 2, fn(k, t) {
    k.bubbles({ t, n: 10, span: 0.35, lo: 250, hi: 900, v: 0.2 });
    k.bubbles({ t, n: 6, span: 0.35, lo: 500, hi: 1400, v: 0.11 });
    k.nz({ t, buf: 'pink', type: 'lowpass', f: 400, f2: 1200, a: 0.3, d: 0.1, v: 0.1 });
  } },
  'impact:poisonnova': { prio: 2, fn(k, t) {
    k.tone({ t, f: 320, f2: 70, a: 0.004, d: 0.3, v: 0.42 });
    k.nz({ t, buf: 'pink', f: 500, f2: 1600, q: 0.9, a: 0.01, d: 0.5, v: 0.38 });
    k.bubbles({ t: t + 0.05, n: 16, span: 0.8, lo: 200, hi: 1100, v: 0.19 });
    k.nz({ t, type: 'highpass', f: 5000, a: 0.01, d: 0.6, v: 0.09 });
    k.nz({ t, buf: 'brown', type: 'lowpass', f: 300, a: 0.003, d: 0.3, v: 0.28 });
  } },
  'cast:windpush': { prio: 2, fn(k, t) {
    const f = k.nz({ t, buf: 'pink', f: 250, q: 0.9, a: 0.15, d: 0.65, v: 0.5 });
    f.frequency.exponentialRampToValueAtTime(hz(1800 * k.g.r), t + 0.25);
    f.frequency.exponentialRampToValueAtTime(hz(500 * k.g.r), t + 0.8);
    k.nz({ t, f: 1800, f2: 3000, q: 6, a: 0.2, d: 0.4, v: 0.05 });
    k.tone({ t, f: 70, f2: 45, a: 0.05, d: 0.3, v: 0.14 });
  } },
  'impact:windpush': { prio: 2, gap: 0.05, fn(k, t) {
    k.tone({ t, f: 130, f2: 55, a: 0.003, d: 0.22, v: 0.45 });
    k.nz({ t, buf: 'pink', type: 'lowpass', f: 1200, f2: 300, a: 0.005, d: 0.3, v: 0.32 });
  } },
  'cast:mirror': { prio: 2, fn(k, t) {
    k.bell({ t, f: G6, ratio: 2, idx: 1, d: 1.2, v: 0.15 });
    k.bell({ t: t + 0.06, f: D7, ratio: 2, idx: 1, d: 1, v: 0.09 });
    k.tone({ t, f: 3136, a: 0.005, d: 0.6, v: 0.03 });
    k.nz({ t, f: 3000, f2: 9000, q: 3, a: 0.2, d: 0.2, v: 0.05 });
  } },
  'impact:mirror': { prio: 2, gap: 0.05, fn(k, t) {
    k.bell({ t, f: 2093, ratio: 1.5, idx: 2, d: 0.9, v: 0.18 });
    k.bell({ t: t + 0.03, f: 3136, ratio: 2, d: 0.6, v: 0.11 });
    k.nz({ t, type: 'highpass', f: 3000, f2: 9000, a: 0.12, d: 0.04, v: 0.11 });
    k.tone({ t, f: 1046.5, f2: 2093, a: 0.002, d: 0.15, v: 0.05 });
  } },
};

function zap(k, t, dur, v) {
  const s = k.osc('sawtooth', 120, t, t + dur + 0.03);
  for (let x = t + 0.015; x < t + dur; x += 0.015) s.frequency.setValueAtTime(hz(rand(80, 420) * k.g.r), x);
  const bp = k.filt('bandpass', 1800, 0.8);
  const a = k.gain(0);
  k.env(a.gain, t, 0.005, v, dur);
  s.connect(bp); bp.connect(a); a.connect(k.out);
}
function thunder(k, t, v) {
  k.nz({ t, buf: 'brown', type: 'lowpass', f: 400, f2: 90, a: 0.06, d: 2.2, v: 0.65 * v });
  k.tone({ t, f: 55, f2: 35, a: 0.1, d: 1.5, v: 0.28 * v });
  k.nz({ t: t + 0.15, buf: 'pink', type: 'lowpass', f: 900, f2: 150, a: 0.2, d: 1.4, v: 0.22 * v });
}

// Loops: sustained sounds keyed by an id; life(o) caps their lifetime so nothing can leak.
const LOOPS = {
  draw: { prio: 3, vol: 1, life: () => 15, fn(k, t) {
    const trem = k.gain(0.5);
    k.lfo(trem.gain, 7, 0.4, t);
    trem.connect(k.out);
    k.nz({ t, f: 6500, q: 3, a: 0.35, v: 0.06, sus: true, out: trem });
    const a = k.tone({ t, f: D6, a: 0.4, v: 0.02, sus: true });
    const b = k.tone({ t, f: A6, a: 0.5, v: 0.016, sus: true });
    k.lfo(a.frequency, 5, 6, t);
    k.lfo(b.frequency, 4.3, 8, t);
    k.tone({ t, f: D5, a: 0.6, v: 0.022, sus: true });
  } },
  shield: { prio: 2, vol: 1, life: (o) => (o.dur || 3) + 0.5, fn(k, t) {
    const lp = k.filt('lowpass', 900);
    const amp = k.gain(0.75);
    k.lfo(amp.gain, 4.5, 0.25, t);
    lp.connect(amp); amp.connect(k.out);
    k.tone({ t, f: 110, a: 0.3, v: 0.3, sus: true, out: lp });
    k.tone({ t, f: 220.7, a: 0.3, v: 0.15, sus: true, out: lp });
    k.tone({ t, type: 'triangle', f: 330.4, a: 0.4, v: 0.09, sus: true, out: lp });
    k.nz({ t, f: 2400, q: 4, a: 0.4, v: 0.025, sus: true });
  } },
  reflect: { prio: 2, vol: 1, life: (o) => (o.dur || 3) + 0.5, fn(k, t) {
    const amp = k.gain(0.7);
    k.lfo(amp.gain, 0.8, 0.3, t);
    amp.connect(k.out);
    k.tone({ t, f: G6, a: 0.3, v: 0.035, sus: true, out: amp });
    k.tone({ t, f: 1572, a: 0.3, v: 0.035, sus: true, out: amp });
    k.nz({ t, type: 'highpass', f: 9000, a: 0.3, v: 0.015, sus: true, out: amp });
  } },
  beam: { prio: 2, vol: 1, life: () => 8, fn(k, t) {
    const bp = k.filt('bandpass', 700, 3);
    k.lfo(bp.frequency, 0.8, 450, t);
    bp.connect(k.out);
    k.tone({ t, type: 'sawtooth', f: 98, a: 0.25, v: 0.3, sus: true, out: bp });
    k.tone({ t, type: 'sawtooth', f: 103.5, a: 0.25, v: 0.3, sus: true, out: bp });
    const trem = k.gain(0.5);
    k.lfo(trem.gain, 6, 0.4, t);
    trem.connect(k.out);
    k.nz({ t, buf: 'pink', f: 900, q: 1.5, a: 0.3, v: 0.22, sus: true, out: trem });
    const wh = k.tone({ t, f: A5, a: 0.4, v: 0.03, sus: true });
    k.lfo(wh.frequency, 5.5, 12, t);
  } },
  flight: { prio: 1, vol: 0.4, life: () => 3.5, fn(k, t) {
    const amp = k.gain(0.8);
    k.lfo(amp.gain, 11, 0.2, t);
    amp.connect(k.out);
    k.nz({ t, buf: 'crackle', type: 'highpass', f: 1800, q: 0.7, a: 0.05, v: 0.45, sus: true, out: amp });
    k.nz({ t, buf: 'pink', f: 600, q: 0.8, a: 0.05, v: 0.4, sus: true, out: amp });
  } },
  meteorWarn: { prio: 3, vol: 1, life: (o) => Math.max(0.4, o.dur || 1.5) + 0.4, fn(k, t, o) {
    const d = Math.max(0.4, o.dur || 1.5);
    const lp = k.filt('lowpass', 90);
    lp.frequency.setValueAtTime(90, t);
    lp.frequency.exponentialRampToValueAtTime(380, t + d);
    const amp = k.gain(0);
    amp.gain.setValueAtTime(SILENT, t);
    amp.gain.exponentialRampToValueAtTime(0.55, t + d);
    k.noise('brown', t, null).connect(lp);
    lp.connect(amp); amp.connect(k.out);
    const sub = k.osc('sine', 38, t, null);
    sub.frequency.linearRampToValueAtTime(60 * k.g.r, t + d);
    const sg = k.gain(0);
    sg.gain.setValueAtTime(0.05, t);
    sg.gain.linearRampToValueAtTime(0.3, t + d);
    sub.connect(sg); sg.connect(k.out);
    k.tone({ t: t + d * 0.4, f: 2600, f2: 700, a: d * 0.6, d: 0.05, v: 0.07 });
    k.nz({ t: t + d * 0.4, f: 3000, f2: 900, q: 5, a: d * 0.6, d: 0.05, v: 0.05 });
  } },
};

// ---------------------------------------------------------------------------------------------------
// Music: chords as { bass, pad[], arp[] } in MIDI.
const ch = (bass, pad, arp) => ({ bass, pad, arp });
const CH_MENU = [
  ch(38, [50, 57, 62, 66, 69], [74, 76, 78, 81, 86]),      // D(add9)
  ch(37, [49, 57, 61, 64, 69], [73, 76, 81, 83, 85]),      // A/C#
  ch(35, [47, 54, 59, 62, 69], [71, 74, 78, 81, 83]),      // Bm7
  ch(43, [55, 59, 62, 66, 69], [74, 79, 81, 83, 86]),      // Gmaj7
];
const CH_BATTLE = [
  ch(35, [47, 54, 59, 62, 66], [71, 74, 78, 83, 86]),      // Bm
  ch(31, [43, 50, 55, 59, 62], [71, 74, 79, 83, 86]),      // G
  ch(38, [50, 57, 62, 66, 69], [74, 78, 81, 86, 90]),      // D
  ch(33, [45, 52, 57, 61, 64], [73, 76, 81, 85, 88]),      // A
];
const CH_VICTORY = [
  ch(38, [50, 57, 62, 66, 69], [74, 78, 81, 86, 88]),      // D
  ch(38, [50, 55, 59, 62, 67], [74, 79, 83, 86, 91]),      // G/D
  ch(40, [52, 59, 62, 67, 71], [76, 79, 83, 86, 88]),      // Em7
  ch(33, [45, 57, 61, 64, 69], [73, 76, 81, 85, 88]),      // A
];
const CH_DEFEAT = [
  ch(35, [47, 54, 59, 62, 66], [71, 74, 78, 83]),          // Bm
  ch(40, [52, 59, 64, 67, 71], [76, 79, 83, 88]),          // Em
  ch(31, [43, 50, 55, 59, 62], [74, 79, 83, 86]),          // G
  ch(42, [54, 58, 61, 66, 70], [73, 78, 82, 85]),          // F#
];
const P_SOFT = [0, -1, -1, 2, -1, -1, 1, -1, 3, -1, -1, 2, -1, -1, 4, -1];
const P_DRIVE = [0, -1, 2, -1, 1, -1, 3, -1, 4, -1, 2, -1, 3, -1, 1, -1];
const BASS_PAT = [0, -1, 0, -1, 12, -1, 0, -1, 0, -1, 0, -1, 12, -1, 7, -1];

const SONGS = {
  menu: { bpm: 72, bpc: 2, chords: CH_MENU, arp: P_SOFT, drop: 0.35, padCut: 1500, padAtk: 1.6, pad: 0.9, bells: 0.7, perc: 0, lite: false, stinger: 'menu', lead: 0.4 },
  tutorial: { bpm: 84, bpc: 2, chords: CH_MENU, arp: P_SOFT, drop: 0.2, padCut: 1800, padAtk: 1.2, pad: 0.85, bells: 0.75, perc: 0.35, lite: true },
  battle: { bpm: 98, bpc: 1, chords: CH_BATTLE, arp: P_DRIVE, drop: 0.15, padCut: 2000, padAtk: 0.6, dynamic: true },
  victory: { bpm: 76, bpc: 2, chords: CH_VICTORY, arp: P_SOFT, drop: 0.25, padCut: 2200, padAtk: 1.2, pad: 0.85, bells: 0.8, perc: 0.25, lite: true, stinger: 'victory', lead: 3.2 },
  defeat: { bpm: 60, bpc: 2, chords: CH_DEFEAT, arp: P_SOFT, drop: 0.55, padCut: 900, padAtk: 1.8, pad: 0.8, bells: 0.4, perc: 0, lite: false, stinger: 'defeat', lead: 3.2 },
};

const GESTURES = ['pointerdown', 'mousedown', 'touchend', 'keydown'];
const DOT_SFX = { fireball: 'dotBurn', poisonnova: 'dotPoison' };

// ---------------------------------------------------------------------------------------------------
export class AudioEngine {
  constructor(bus, profile) {
    this.bus = bus;
    this.profile = profile;
    this.ctx = null;
    this.output = null;          // final node (compressor), exposed for metering tools
    this._settings = { ...DEFAULT_SETTINGS, ...(profile?.settings || {}) };
    this._started = false;
    this._disposed = false;
    this._hidden = typeof document !== 'undefined' && document.hidden;
    this._timer = 0;
    this._lastTick = 0;
    this._kit = new Kit(this);

    this._gid = 0;
    this._active = new Set();
    this._nameCount = new Map();
    this._last = new Map();      // name → { t, x, z } retrigger guard
    this._loops = new Map();     // key → group
    this._chans = [];
    this._sfxNodes = 0;
    this._musicNodes = 0;
    this._persistentNodes = 0;
    this._buffers = null;

    this._listener = { x: 0, y: 0, z: 0, yaw: 0 };
    this._hasListener = false;
    this._sp = { pan: 0, gain: 1, cut: 20000, wet: 0.12, dist: 0 };
    this._opt = { x: undefined, y: undefined, z: undefined, volume: 1, rate: 1, delay: 0 };
    this._pos = new Map();       // pid → {x,y,z} last known position
    this._walls = new Map();     // wall id → {x,z}
    this._localId = null;
    this._pendingCast = null;    // { spellId, at } from spell:recognized, used to learn the local id
    this._lastFizzleUi = -1;

    this._intExt = 0;
    this._heat = 0;
    this._hbExt = null;
    this._hbAuto = 0;
    this._hbNext = 0;
    this._drawing = false;

    this._musicName = null;
    this._song = null;
    this._mStep = 0;
    this._mNext = 0;
    this._stepDur = 0.15;
    this._pad = null;
    this._layers = null;
    this._mix = { pad: -1, bells: -1, perc: -1, combat: -1, duck: -1, lp: -1 };
    this._mixT = { pad: 0, bells: 0, perc: 0, combat: 0 };

    this._onGesture = () => this.unlock();
    this._onVisibility = () => this._setHidden(document.hidden);

    const d = (this._disp = new Disposer());
    this._gestureDisp = new Disposer();
    if (bus) {
      d.add(bus.on('sim', (ev) => this._onSim(ev)));
      d.add(bus.on('spell:recognized', (e) => this._onRecognized(e)));
      d.add(bus.on('spell:fizzle', () => { this._lastFizzleUi = this._now(); this.play('fizzle'); }));
      d.add(bus.on('spell:discovered', () => this.play('discover')));
      d.add(bus.on('spell:hint', () => this.play('hint')));
      d.add(bus.on('draw:begin', () => this._setDrawing(true)));
      d.add(bus.on('draw:end', () => this._setDrawing(false)));
      d.add(bus.on('ui:click', () => this.play('click')));
      d.add(bus.on('ui:hover', () => this.play('hover')));
      d.add(bus.on('game:start', (e) => this._onGameStart(e)));
      d.add(bus.on('game:end', (e) => this._onGameEnd(e)));
      d.add(bus.on('game:exit', () => this._onGameExit()));
      d.add(bus.on('settings:changed', (e) => this.applySettings(e?.settings || (e?.key ? { [e.key]: e.value } : null))));
      d.add(bus.on('net:matchStart', (e) => { if (e && e.localId != null) this._localId = e.localId; }));
    }
    if (typeof window !== 'undefined') {
      for (const type of GESTURES) this._gestureDisp.listen(window, type, this._onGesture, { capture: true, passive: true });
    }
    if (typeof document !== 'undefined') d.listen(document, 'visibilitychange', this._onVisibility);
  }

  // ------------------------------------------------------------------------------------------ public
  /** Create/resume the AudioContext. Call from a user gesture; also self-armed on the first gesture. */
  unlock() {
    if (this._disposed) return;
    if (!this.ctx && !this._init()) return;
    if (this.ctx.state === 'running') { this._onRunning(); return; }
    if (this._hidden || this.ctx.state === 'closed') return;
    this.ctx.resume().then(() => { if (this.ctx && this.ctx.state === 'running') this._onRunning(); }, () => {});
  }

  applySettings(settings) {
    if (settings) for (const k of ['masterVolume', 'musicVolume', 'sfxVolume', 'muted']) {
      if (settings[k] !== undefined) this._settings[k] = settings[k];
    }
    if (!this.ctx) return;
    const s = this._settings, t = this.ctx.currentTime;
    const curve = (v) => { const x = clamp(Number(v) || 0, 0, 1); return x * x; };
    this._master.gain.setTargetAtTime(s.muted ? 0 : curve(s.masterVolume), t, 0.03);
    this._musicBus.gain.setTargetAtTime(curve(s.musicVolume), t, 0.03);
    this._musicRev.gain.setTargetAtTime(curve(s.musicVolume) * 0.6, t, 0.03);
    this._sfxBus.gain.setTargetAtTime(curve(s.sfxVolume), t, 0.03);
    this._sfxRev.gain.setTargetAtTime(curve(s.sfxVolume), t, 0.03);
  }

  setListener(x, y, z, yaw) {
    const L = this._listener;
    L.x = x; L.y = y; L.z = z; L.yaw = yaw || 0;
    this._hasListener = true;
  }

  /** External combat intensity 0..1; the score uses max(this, internal heat from sim events). */
  setIntensity(v) { this._intExt = clamp(Number(v) || 0, 0, 1); }

  get intensity() { return clamp(Math.max(this._intExt, this._heat), 0, 1); }

  music(name) {
    if (name !== 'off' && !SONGS[name]) return;
    if (name === this._musicName) return;
    this._musicName = name;
    if (this._started) this._startSong(name);
  }

  /** Play a one-shot. opts: { x,y,z (world, spatialised when given), volume=1, rate=1 }. Returns a voice id or 0. */
  play(name, opts) {
    if (!this._started || this._hidden) return 0;
    const R = SFX[name];
    if (!R) { this._warnOnce(name); return 0; }
    const o = opts || EMPTY;
    const vol = o.volume ?? 1;
    if (!(vol > 0.001)) return 0;
    const ctx = this.ctx, now = ctx.currentTime;
    const t = now + Math.max(0, o.delay || 0) + 0.005;
    const spatial = !R.music && o.x != null && this._hasListener;
    const sp = this._spatial(spatial ? o.x : null, o.y, o.z);
    if (sp.gain * vol < 0.02) return 0;
    if (!this._guard(name, R.gap ?? 0.03, t, spatial ? o.x : null, spatial ? o.z : null)) return 0;
    const max = R.max ?? 4;
    if ((this._nameCount.get(name) || 0) >= max) this._stealOldest(name);

    let chn = null;
    if (!R.music) { chn = this._acquire(R.prio ?? 2); if (!chn) return 0; }
    const g = this._group(name, R.prio ?? 2, false);
    g.t0 = t;
    g.dist = sp.dist;
    const vary = R.vary ?? 0.03;
    g.r = (o.rate || 1) * (vary ? 1 + (Math.random() * 2 - 1) * vary : 1);
    g.vca.gain.value = vol;
    if (chn) this._assign(chn, g, sp); else g.vca.connect(this._stingerBus);
    try {
      R.fn(this._kit.bind(g, g.vca), t, o);
    } catch (err) {
      console.error('[audio] recipe failed', name, err);
    }
    if (g.live === 0) this._release(g);
    return g.id;
  }

  /** Low-HP heartbeat level 0..1 (0 stops it). Once called, overrides the automatic level from sim hp. */
  heartbeat(level01) { this._hbExt = clamp(Number(level01) || 0, 0, 1); }

  /** Optional: tell audio which player is local (otherwise learned from net:matchStart or the first own cast). */
  setLocalId(id) { this._localId = id; }

  /** Diagnostics: live voices/loops/transient node counts (transient counts return to 0 when idle). */
  stats() {
    let busy = 0;
    for (const c of this._chans) if (c.voice) busy++;
    return {
      state: this.ctx ? this.ctx.state : 'none',
      voices: this._active.size,
      channelsBusy: busy,
      loops: this._loops.size,
      sfxNodes: this._sfxNodes,
      musicNodes: this._musicNodes,
      persistentNodes: this._persistentNodes,
      music: this._musicName,
      intensity: this.intensity,
    };
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._disp.dispose();
    this._gestureDisp.dispose();
    if (this._timer) { clearInterval(this._timer); this._timer = 0; }
    for (const g of Array.from(this._active)) this._release(g);
    this._loops.clear();
    this._pos.clear();
    this._walls.clear();
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      if (ctx.state !== 'closed') ctx.close().catch(() => {});
    }
    this._started = false;
  }

  // ------------------------------------------------------------------------------------------ setup
  _init() {
    const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AC) { this._warnOnce('(WebAudio unavailable)'); return false; }
    let ctx;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { this._warnOnce('(AudioContext failed)'); return false; }
    this.ctx = ctx;
    const P = (n) => { this._persistentNodes++; return n; };
    const gain = (v) => { const g = P(ctx.createGain()); g.gain.value = v; return g; };

    const comp = P(ctx.createDynamicsCompressor());
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 4;
    comp.attack.value = 0.004; comp.release.value = 0.2;
    comp.connect(ctx.destination);
    this.output = comp;
    this._master = gain(0);
    this._master.connect(comp);

    this._buffers = this._makeBuffers(ctx);
    const rev = P(ctx.createConvolver());
    rev.buffer = this._makeImpulse(ctx, 2.6);
    const revOut = gain(0.55);
    rev.connect(revOut); revOut.connect(this._master);

    this._sfxBus = gain(0); this._sfxBus.connect(this._master);
    this._sfxRev = gain(0); this._sfxRev.connect(rev);
    this._musicBus = gain(0); this._musicBus.connect(this._master);
    this._musicRev = gain(0); this._musicRev.connect(rev);
    this._musicLP = P(ctx.createBiquadFilter());
    this._musicLP.type = 'lowpass'; this._musicLP.frequency.value = 20000; this._musicLP.Q.value = 0.5;
    this._musicLP.connect(this._musicBus);
    this._duck = gain(1); this._duck.connect(this._musicLP);
    this._stingerBus = gain(1); this._stingerBus.connect(this._musicBus);
    const stSend = gain(0.5); this._stingerBus.connect(stSend); stSend.connect(this._musicRev);

    const layer = (send) => {
      const g = gain(0); g.connect(this._duck);
      const s = gain(send); g.connect(s); s.connect(this._musicRev);
      return g;
    };
    this._layers = { pad: layer(0.5), bells: layer(0.8), perc: layer(0.25), combat: layer(0.3) };

    for (let i = 0; i < MAX_CHANNELS; i++) {
      const input = gain(1), lp = P(ctx.createBiquadFilter()), pan = P(ctx.createStereoPanner()), send = gain(0.12);
      lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.5;
      input.connect(lp); lp.connect(pan); pan.connect(this._sfxBus); pan.connect(send); send.connect(this._sfxRev);
      this._chans.push({ input, lp, pan, send, voice: null });
    }
    this.applySettings(null);
    return true;
  }

  _makeBuffers(ctx) {
    const sr = ctx.sampleRate, n = Math.floor(sr * 2);
    const mk = () => ctx.createBuffer(1, n, sr);
    const white = mk(), pink = mk(), brown = mk(), crackle = mk();
    const w = white.getChannelData(0), p = pink.getChannelData(0), b = brown.getChannelData(0), c = crackle.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, br = 0;
    for (let i = 0; i < n; i++) {
      const x = Math.random() * 2 - 1;
      w[i] = x;
      // Paul Kellet's pink filter
      b0 = 0.99886 * b0 + x * 0.0555179; b1 = 0.99332 * b1 + x * 0.0750759; b2 = 0.969 * b2 + x * 0.153852;
      b3 = 0.8665 * b3 + x * 0.3104856; b4 = 0.55 * b4 + x * 0.5329522; b5 = -0.7616 * b5 - x * 0.016898;
      p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + x * 0.5362) * 0.11;
      b6 = x * 0.115926;
      br = (br + 0.02 * x) / 1.02;
      b[i] = br * 3.5;
    }
    // Fire/ice crackle: sparse decaying impulses of random size.
    let env = 0, sign = 1;
    for (let i = 0; i < n; i++) {
      if (Math.random() < 0.0009) { env = 0.3 + Math.random() * 0.7; sign = Math.random() < 0.5 ? -1 : 1; }
      env *= 0.985;
      c[i] = (Math.random() * 2 - 1) * env * 0.9 + sign * env * 0.1;
    }
    return { white, pink, brown, crackle };
  }

  _makeImpulse(ctx, seconds) {
    const sr = ctx.sampleRate, n = Math.floor(sr * seconds);
    const buf = ctx.createBuffer(2, n, sr);
    for (let chn = 0; chn < 2; chn++) {
      const d = buf.getChannelData(chn);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / n;
        lp += ((Math.random() * 2 - 1) - lp) * (0.55 - 0.4 * t);   // darker tail
        d[i] = lp * Math.pow(1 - t, 3.2) * (i < sr * 0.012 ? i / (sr * 0.012) : 1);
      }
    }
    return buf;
  }

  _onRunning() {
    if (this._started || this._disposed) return;
    this._started = true;
    this._gestureDisp.dispose();
    // iOS: playing a buffer inside the unlocking gesture keeps the context unmuted.
    const g = this._group('(unlock)', 0, false);
    const s = this.ctx.createBufferSource();
    s.buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
    this._kit.bind(g, g.vca).src(s, this.ctx.currentTime, this.ctx.currentTime + 0.01);
    g.vca.gain.value = 0;
    s.connect(g.vca); g.vca.connect(this._sfxBus);
    this.applySettings(null);
    this._startTimer();
    if (this._musicName) this._startSong(this._musicName);
  }

  _setHidden(hidden) {
    this._hidden = hidden;
    if (!this.ctx || this._disposed) return;
    if (hidden) {
      this._stopTimer();
      if (this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
    } else if (this._started) {
      this.ctx.resume().then(() => {
        if (this._disposed || this._hidden || !this.ctx) return;
        const now = this.ctx.currentTime;
        if (this._mNext < now) this._mNext = now + 0.05;
        this._hbNext = 0;
        this._startTimer();
      }, () => {});
    } else {
      this.unlock();
    }
  }

  _startTimer() {
    if (this._timer || this._disposed) return;
    this._lastTick = performance.now();
    this._timer = setInterval(() => this._tick(), TICK_MS);
    this._tick();
  }
  _stopTimer() { if (this._timer) { clearInterval(this._timer); this._timer = 0; } }

  _now() { return this.ctx ? this.ctx.currentTime : performance.now() / 1000; }

  _warnOnce(what) {
    if (!this._warned) this._warned = new Set();
    if (this._warned.has(what)) return;
    this._warned.add(what);
    console.warn('[audio] unknown or unavailable sound:', what);
  }

  // ------------------------------------------------------------------------------------------ voices
  _group(name, prio, music) {
    const g = { id: ++this._gid, name, prio, music, nodes: [], srcs: [], live: 0, r: 1, t0: 0, dist: 0,
      ch: null, loop: false, key: null, track: null, done: false, fading: false, vca: null, onEnd: null };
    g.onEnd = () => { if (--g.live <= 0) this._release(g); };
    const vca = this.ctx.createGain();
    g.vca = this._kit.bind(g, null).track(vca);
    this._active.add(g);
    this._nameCount.set(name, (this._nameCount.get(name) || 0) + 1);
    return g;
  }

  _release(g) {
    if (g.done) return;
    g.done = true;
    for (const n of g.nodes) { try { n.disconnect(); } catch (e) { /* already disconnected */ } }
    if (g.music) this._musicNodes -= g.nodes.length; else this._sfxNodes -= g.nodes.length;
    g.nodes.length = 0;
    g.srcs.length = 0;
    if (g.ch && g.ch.voice === g) g.ch.voice = null;
    g.ch = null;
    this._active.delete(g);
    const c = this._nameCount.get(g.name);
    if (c > 1) this._nameCount.set(g.name, c - 1); else this._nameCount.delete(g.name);
    if (g.key && this._loops.get(g.key) === g) this._loops.delete(g.key);
    if (this._pad === g) this._pad = null;
  }

  /** Fade a group out and stop its sources; it releases itself when they end. */
  _fade(g, dur) {
    if (g.done || g.fading || !this.ctx) return;
    g.fading = true;
    const t = this.ctx.currentTime;
    if (g.ch && g.ch.voice === g) g.ch.voice = null;
    g.ch = null;
    if (g.key && this._loops.get(g.key) === g) this._loops.delete(g.key);
    if (g.t0 > t + dur) { this._release(g); return; }   // scheduled but not yet audible
    const p = g.vca.gain;
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
    p.linearRampToValueAtTime(0, t + dur);
    for (const s of g.srcs) { try { s.stop(t + dur + 0.02); } catch (e) { /* already stopped */ } }
  }

  _stealOldest(name) {
    let old = null;
    for (const g of this._active) if (g.name === name && !g.fading && (!old || g.t0 < old.t0)) old = g;
    if (old) this._fade(old, 0.03);
  }

  _acquire(prio) {
    let victim = null, vScore = Infinity;
    for (const c of this._chans) {
      if (!c.voice) return c;
      const v = c.voice, score = v.prio + (v.loop ? 0.5 : 0);
      if (score < vScore || (score === vScore && v.t0 < victim.t0)) { victim = v; vScore = score; }
    }
    if (!victim || vScore > prio + 0.25) return null;
    const c = victim.ch;
    this._fade(victim, 0.025);
    return c;
  }

  _assign(c, g, sp) {
    c.voice = g;
    g.ch = c;
    g.vca.connect(c.input);
    this._applyChannel(c, sp, true);
  }

  _applyChannel(c, sp, instant) {
    const t = this.ctx.currentTime;
    if (instant) {
      for (const [p, v] of [[c.input.gain, sp.gain], [c.lp.frequency, sp.cut], [c.pan.pan, sp.pan], [c.send.gain, sp.wet]]) {
        p.cancelScheduledValues(t);
        p.setValueAtTime(v, t);
      }
    } else {
      c.input.gain.setTargetAtTime(sp.gain, t, 0.05);
      c.lp.frequency.setTargetAtTime(sp.cut, t, 0.05);
      c.pan.pan.setTargetAtTime(sp.pan, t, 0.05);
      c.send.gain.setTargetAtTime(sp.wet, t, 0.05);
    }
  }

  /** Listener-relative stereo pan, distance gain, air/occlusion lowpass and reverb send. */
  _spatial(x, y, z) {
    const out = this._sp;
    if (x == null || !this._hasListener) {
      out.pan = 0; out.gain = 1; out.cut = 20000; out.wet = 0.12; out.dist = 0;
      return out;
    }
    const L = this._listener;
    const dx = x - L.x, dz = (z ?? L.z) - L.z, dy = (y ?? L.y) - L.y;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const c = Math.cos(L.yaw), s = Math.sin(L.yaw);
    const side = dx * c - dz * s;
    const front = -dx * s - dz * c;
    const h = Math.sqrt(side * side + front * front);
    out.pan = h > 0.3 ? clamp(side / Math.max(h, 1.5), -1, 1) * 0.85 : 0;
    const d = Math.max(0, dist - 2);
    out.gain = 1 / (1 + d * 0.09);
    const behind = h > 0.5 ? clamp(-front / h, 0, 1) : 0;
    out.cut = clamp((18000 / (1 + d * 0.06)) * (1 - 0.45 * behind), 900, 20000);
    out.wet = 0.12 + clamp(d / 40, 0, 1) * 0.35;
    out.dist = dist;
    return out;
  }

  _guard(name, gap, t, x, z) {
    if (!(gap > 0)) return true;
    const last = this._last.get(name);
    if (last && Math.abs(t - last.t) < gap && (x == null || last.x == null || Math.abs(x - last.x) + Math.abs(z - last.z) < 4)) return false;
    if (last) { last.t = t; last.x = x; last.z = z; } else this._last.set(name, { t, x, z });
    return true;
  }

  // ------------------------------------------------------------------------------------------ loops
  _startLoop(key, name, opts) {
    if (!this._started || this._hidden) return null;
    const R = LOOPS[name];
    const prev = this._loops.get(key);
    if (prev) this._fade(prev, 0.1);
    if (name === 'flight') {
      let n = 0, old = null;
      for (const g of this._loops.values()) if (g.name === 'loop:flight') { n++; if (!old || g.t0 < old.t0) old = g; }
      if (n >= MAX_FLIGHT && old) this._fade(old, 0.05);
    }
    if (this._loops.size >= MAX_LOOPS) {
      let old = null;
      for (const g of this._loops.values()) if (!old || g.prio < old.prio || (g.prio === old.prio && g.t0 < old.t0)) old = g;
      if (!old || old.prio > R.prio) return null;
      this._fade(old, 0.1);
    }
    const o = opts || EMPTY;
    const pos = o.track ? this._trackPos(o.track) : (o.x != null ? o : null);
    const sp = this._spatial(pos ? pos.x : null, pos?.y, pos?.z);
    const c = this._acquire(R.prio);
    if (!c) return null;
    const g = this._group('loop:' + name, R.prio, false);
    const t = this.ctx.currentTime + 0.005;
    const life = R.life(o);
    g.t0 = t; g.loop = true; g.key = key; g.track = o.track || null; g.dist = sp.dist;
    g.r = 1;
    const vol = (o.volume ?? 1) * R.vol;
    g.vca.gain.setValueAtTime(vol, t);
    g.vca.gain.setValueAtTime(vol, t + life - 0.3);
    g.vca.gain.linearRampToValueAtTime(0, t + life);
    this._assign(c, g, sp);
    try {
      R.fn(this._kit.bind(g, g.vca, t + life), t, o);
    } catch (err) {
      console.error('[audio] loop failed', name, err);
    }
    if (g.live === 0) { this._release(g); return null; }
    this._loops.set(key, g);
    return g;
  }

  _stopLoop(key, fade = 0.25) {
    const g = this._loops.get(key);
    if (g) this._fade(g, fade);
    return g || null;
  }

  _trackPos(tr) {
    if (tr.kind === 'proj') {
      const dt = Math.max(0, this._now() - tr.t0);
      tr.x = tr.x0 + tr.vx * dt; tr.y = tr.y0 + tr.vy * dt; tr.z = tr.z0 + tr.vz * dt;
      return tr;
    }
    if (tr.kind === 'pid') {
      if (this._isLocal(tr.pid)) return null;
      return this._pos.get(tr.pid) || null;
    }
    if (tr.kind === 'beam') {
      const a = this._isLocal(tr.pid) ? null : this._pos.get(tr.pid);
      const b = this._isLocal(tr.target) ? null : this._pos.get(tr.target);
      if (!a || !b) return null;   // one end is the local player: keep it centred and close
      tr.x = (a.x + b.x) * 0.5; tr.y = (a.y + b.y) * 0.5; tr.z = (a.z + b.z) * 0.5;
      return tr;
    }
    return null;
  }

  _updateLoops() {
    for (const g of this._loops.values()) {
      if (!g.track || !g.ch) continue;
      const p = this._trackPos(g.track);
      this._applyChannel(g.ch, this._spatial(p ? p.x : null, p?.y, p?.z), false);
    }
  }

  // ------------------------------------------------------------------------------------------ tick
  _tick() {
    if (!this._started || this._hidden || !this.ctx) return;
    const nowMs = performance.now();
    const dt = Math.min(0.5, (nowMs - this._lastTick) / 1000);
    this._lastTick = nowMs;
    this._heat *= Math.exp(-dt / 7);
    this._updateMix();
    this._scheduleMusic();
    this._scheduleHeart();
    this._updateLoops();
  }

  _updateMix() {
    const S = this._song, i = this.intensity, T = this._mixT;
    if (!S) { T.pad = 0; T.bells = 0; T.perc = 0; T.combat = 0; }
    else if (S.dynamic) {
      T.pad = 0.85 - 0.2 * i;
      T.bells = 0.75 * (1 - 0.55 * smoothstep(0.3, 0.9, i));
      T.perc = 0.25 + 0.75 * smoothstep(0.05, 0.5, i);
      T.combat = smoothstep(0.35, 0.85, i);
    } else { T.pad = S.pad; T.bells = S.bells; T.perc = S.perc; T.combat = 0; }
    const t = this.ctx.currentTime, M = this._mix, Lr = this._layers;
    const set = (key, param, v, tau) => { if (Math.abs(M[key] - v) > 0.004) { M[key] = v; param.setTargetAtTime(v, t, tau); } };
    set('pad', Lr.pad.gain, T.pad, 1.2);
    set('bells', Lr.bells.gain, T.bells, 1.2);
    set('perc', Lr.perc.gain, T.perc, 1.0);
    set('combat', Lr.combat.gain, T.combat, T.combat > M.combat ? 0.6 : 1.6);
    set('duck', this._duck.gain, this._drawing ? 0.55 : 1, 0.2);
    const hb = this._hbLevel();
    set('lp', this._musicLP.frequency, hb > 0.04 ? lerp(12000, 1400, Math.pow(hb, 1.2)) : 20000, 0.3);
  }

  _hbLevel() { return this._hbExt != null ? this._hbExt : this._hbAuto; }

  _scheduleHeart() {
    const lvl = this._hbLevel(), now = this.ctx.currentTime;
    if (lvl < 0.04) { this._hbNext = 0; return; }
    if (this._hbNext < now) this._hbNext = now + 0.05;
    const o = this._opt;
    while (this._hbNext < now + LOOKAHEAD) {
      o.x = undefined; o.volume = 0.35 + 0.65 * lvl; o.rate = 1; o.delay = this._hbNext - now;
      this.play('heartbeat', o);
      o.delay = 0; o.volume = 1;
      this._hbNext += 60 / (64 + 56 * lvl);
    }
  }

  // ------------------------------------------------------------------------------------------ music
  _startSong(name) {
    const now = this.ctx.currentTime;
    if (this._pad) { this._fade(this._pad, 1.5); this._pad = null; }
    if (name === 'off' || !SONGS[name]) { this._song = null; this._updateMix(); return; }
    const S = SONGS[name];
    this._song = S;
    this._mStep = 0;
    this._stepDur = 60 / S.bpm / 4;
    this._mNext = now + 0.1 + (S.lead || 0);
    if (S.stinger) this.play(S.stinger);
    this._updateMix();
  }

  _scheduleMusic() {
    const S = this._song;
    if (!S) return;
    const now = this.ctx.currentTime;
    if (this._mNext < now - 0.2) this._mNext = now + 0.05;   // resync after a stall
    while (this._mNext < now + LOOKAHEAD) {
      this._musicStep(S, this._mStep, this._mNext);
      this._mStep++;
      this._mNext += this._stepDur;
    }
  }

  _musicStep(S, step, t) {
    const sd = this._stepDur, inBar = step & 15, bar = step >> 4;
    const chord = S.chords[Math.floor(bar / S.bpc) % S.chords.length];
    const T = this._mixT, i = this.intensity;
    if (inBar === 0 && bar % S.bpc === 0) {
      this._padChord(S, chord, t, S.bpc * 16 * sd);
      if (S.dynamic && T.combat > 0.05) this._mNote('combat', (k) => k.brass({ t, notes: chord.pad.slice(2).map(mtof), a: 0.03, d: 0.5, v: 0.13, cut: 2400 }));
    }
    if (T.bells > 0.02) {
      const ai = S.arp[inBar];
      if (ai >= 0 && Math.random() > S.drop) {
        const f = mtof(chord.arp[ai % chord.arp.length]);
        const v = (inBar % 4 === 0 ? 0.13 : 0.09) * rand(0.8, 1);
        this._mNote('bells', (k) => k.bell({ t, f, ratio: 4, idx: 1.1, d: 1.4, v }));
      }
    }
    if (T.perc > 0.02) {
      if (S.lite) {
        if ((inBar & 3) === 2) this._mNote('perc', (k) => k.nz({ t, type: 'highpass', f: 7000, a: 0.004, d: 0.05, v: 0.12 }));
        if (inBar === 0) this._mNote('perc', (k) => k.tone({ t, f: 110, f2: 45, a: 0.003, d: 0.25, v: 0.35 }));
      } else {
        const kick = inBar === 0 || inBar === 8 || (inBar === 10 && i > 0.55) || (inBar === 14 && i > 0.8);
        if (kick) this._mNote('perc', (k) => k.tone({ t, f: 120, f2: 42, a: 0.003, d: 0.3, v: inBar === 14 ? 0.35 : 0.55 }));
        if (inBar === 4 || inBar === 12) this._mNote('perc', (k) => {
          k.nz({ t, f: 900, q: 0.8, a: 0.002, d: 0.14, v: 0.2 });
          k.tone({ t, f: 190, f2: 150, a: 0.002, d: 0.1, v: 0.15 });
        });
        const odd = inBar & 1;
        if (!odd || i > 0.6) {
          const v = odd ? 0.05 : (inBar & 3) === 2 ? 0.13 : 0.08;
          this._mNote('perc', (k) => k.nz({ t, type: 'highpass', f: 7500, a: 0.003, d: 0.045, v }));
        }
      }
    }
    if (S.dynamic && T.combat > 0.02) {
      const bn = BASS_PAT[inBar];
      if (bn >= 0) {
        const f = mtof(chord.bass + 12 + bn);
        this._mNote('combat', (k) => {
          const lp = k.filt('lowpass', 200, 3);
          lp.frequency.setValueAtTime(200, t);
          lp.frequency.exponentialRampToValueAtTime(900, t + 0.02);
          lp.frequency.exponentialRampToValueAtTime(220, t + sd * 1.8);
          lp.connect(k.out);
          k.tone({ t, type: 'sawtooth', f, a: 0.004, d: sd * 1.8, v: 0.16, out: lp });
        });
      }
      const taiko = inBar === 0 ? 0.8 : inBar === 3 ? 0.45 : inBar === 6 ? 0.6 : (i > 0.7 && (inBar === 12 || inBar === 14)) ? 0.5 : 0;
      if (taiko) this._mNote('combat', (k) => {
        k.tone({ t, f: 95, f2: 58, a: 0.003, d: 0.45, v: taiko });
        k.nz({ t, buf: 'brown', type: 'lowpass', f: 700, a: 0.002, d: 0.18, v: taiko * 0.45 });
      });
    }
  }

  _mNote(layer, build) {
    const g = this._group('music:' + layer, 0, true);
    g.vca.connect(this._layers[layer]);
    build(this._kit.bind(g, g.vca));
    if (g.live === 0) this._release(g);
    return g;
  }

  _padChord(S, chord, t, dur) {
    const prev = this._pad;
    const g = this._mNote('pad', (k) => {
      const cut = S.padCut, atk = Math.min(S.padAtk, dur * 0.6), end = t + dur;
      const lp = k.filt('lowpass', cut * 0.55, 0.9);
      lp.frequency.setValueAtTime(cut * 0.55, t);
      lp.frequency.linearRampToValueAtTime(cut, t + dur * 0.5);
      lp.frequency.linearRampToValueAtTime(cut * 0.75, end);
      const amp = k.gain(0);
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(0.05, t + atk);
      amp.gain.setValueAtTime(0.05, end);
      amp.gain.setTargetAtTime(0, end, 0.6);
      lp.connect(amp); amp.connect(k.out);
      const stop = end + 3.2;
      for (const m of chord.pad) {
        const f = mtof(m);
        k.osc('sawtooth', f, t, stop).detune.value = -6;
        k.osc('sawtooth', f, t, stop).detune.value = 6;
      }
      for (const s of k.g.srcs) s.connect(lp);
      const bass = k.osc('sine', mtof(chord.bass + 12), t, stop);
      const bg = k.gain(0);
      bg.gain.setValueAtTime(0, t);
      bg.gain.linearRampToValueAtTime(0.16, t + atk);
      bg.gain.setValueAtTime(0.16, end);
      bg.gain.setTargetAtTime(0, end, 0.5);
      bass.connect(bg); bg.connect(k.out);
    });
    g.t0 = t;
    this._pad = g;
    if (prev && prev.t0 > t) this._fade(prev, 0.1);
  }

  // ------------------------------------------------------------------------------------------ events
  _isLocal(pid) { return pid != null && pid === this._localId; }

  _setPos(pid, x, y, z) {
    if (pid == null || x == null) return;
    let p = this._pos.get(pid);
    if (!p) { p = { x: 0, y: 0, z: 0 }; this._pos.set(pid, p); }
    p.x = x; p.y = y ?? 0; p.z = z ?? 0;
  }

  /** Fill the shared opts for an event at a world position; the local player's own sounds stay centred. */
  _at(pid, x, y, z, volume = 1) {
    const o = this._opt;
    const local = this._isLocal(pid);
    o.x = local ? undefined : x; o.y = y; o.z = z;
    o.volume = volume; o.rate = 1; o.delay = 0;
    return o;
  }
  _atPid(pid, volume = 1) {
    const p = this._isLocal(pid) ? null : this._pos.get(pid);
    return p ? this._at(pid, p.x, p.y, p.z, volume) : this._at(this._localId, undefined, 0, 0, volume);
  }
  _center(volume = 1) { return this._at(null, undefined, 0, 0, volume); }

  _onRecognized(e) {
    this.play('recognized');
    if (e && e.spellId) this._pendingCast = { spellId: e.spellId, at: this._now() };
  }

  _learnLocal(ev) {
    const pc = this._pendingCast;
    if (this._localId != null || !pc || pc.spellId !== ev.spellId) return;
    if (this._now() - pc.at > 1.5) { this._pendingCast = null; return; }
    if (this._hasListener && ev.x != null) {
      const L = this._listener;
      if (Math.abs(ev.x - L.x) + Math.abs(ev.z - L.z) > 3) return;
    }
    this._localId = ev.pid;
    this._pendingCast = null;
  }

  _bump(v) { this._heat = Math.min(1, this._heat + v); }

  _onSim(ev) {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case 'cast':
        this._setPos(ev.pid, ev.x, ev.y, ev.z);
        this._learnLocal(ev);
        this._bump(0.05);
        this.play('cast:' + ev.spellId, this._at(ev.pid, ev.x, ev.y, ev.z, this._isLocal(ev.pid) ? 1 : 0.9));
        break;
      case 'fizzle':
        this._setPos(ev.pid, ev.x, ev.y, ev.z);
        if (this._isLocal(ev.pid) || this._now() - this._lastFizzleUi < 0.4) break;
        this.play('fizzle', this._at(ev.pid, ev.x, ev.y, ev.z, 0.7));
        break;
      case 'proj':
        this._startLoop('proj:' + ev.id, 'flight', { track: { kind: 'proj', x0: ev.x, y0: ev.y, z0: ev.z, vx: ev.vx || 0, vy: ev.vy || 0, vz: ev.vz || 0, t0: this._now(), x: ev.x, y: ev.y, z: ev.z } });
        break;
      case 'projEnd': {
        this._stopLoop('proj:' + ev.id, 0.06);
        const r = ev.reason;
        if (r === 'hit' || r === 'collider' || r === 'wall' || r === 'floor') this.play('impact:' + ev.spellId, this._at(null, ev.x, ev.y, ev.z));
        else if (r === 'deflect') this.play('deflect', this._at(null, ev.x, ev.y, ev.z));
        else if (r === 'expire') this.play('fizzle', this._at(null, ev.x, ev.y, ev.z, 0.3));
        break;
      }
      case 'explode':
        this.play('impact:' + ev.spellId, this._at(null, ev.x, ev.y, ev.z));
        break;
      case 'damage': this._onDamage(ev); break;
      case 'heal':
        if (this._isLocal(ev.targetId) && this._hbExt == null) this._hbAuto = this._autoHeart(ev.hp);
        if (ev.hot) this.play('impact:heal', this._atPid(ev.targetId, this._isLocal(ev.targetId) ? 0.3 : 0.18));
        else this.play('impact:heal', this._atPid(ev.targetId));
        break;
      case 'shieldUp':
        this._startLoop('shield:' + ev.pid, 'shield', { track: { kind: 'pid', pid: ev.pid }, dur: ev.duration, volume: this._isLocal(ev.pid) ? 0.8 : 1 });
        break;
      case 'shieldHit':
        this._setPos(ev.pid, ev.x, ev.y, ev.z);
        this.play('impact:shield', this._at(ev.pid, ev.x, ev.y, ev.z));
        break;
      case 'shieldDown':
        this._stopLoop('shield:' + ev.pid, 0.3);
        if (ev.broken) this.play('shieldBreak', this._atPid(ev.pid));
        break;
      case 'reflectUp':
        this._startLoop('reflect:' + ev.pid, 'reflect', { track: { kind: 'pid', pid: ev.pid }, dur: ev.duration });
        break;
      case 'reflect':
        this._stopLoop('proj:' + ev.projId, 0.05);
        this.play('impact:mirror', this._at(ev.pid, ev.x, ev.y, ev.z));
        break;
      case 'reflectDown':
        this._stopLoop('reflect:' + ev.pid, 0.4);
        break;
      case 'blink':
        this._setPos(ev.pid, ev.tx, ev.ty, ev.tz);
        this.play('impact:blink', this._at(ev.pid, ev.tx, ev.ty, ev.tz));
        break;
      case 'wallUp':
        this._walls.set(ev.id, { x: ev.x, z: ev.z });
        this.play('wallUp', this._at(null, ev.x, (ev.h || 2) * 0.5, ev.z));
        break;
      case 'wallHit':
        this.play('impact:icewall', this._at(null, ev.x, ev.y, ev.z, 0.8));
        break;
      case 'wallDown': {
        const w = this._walls.get(ev.id);
        this._walls.delete(ev.id);
        this.play('wallBreak', w ? this._at(null, w.x, 1, w.z, ev.broken ? 1 : 0.35) : this._center(ev.broken ? 1 : 0.35));
        break;
      }
      case 'meteorWarn':
        this._startLoop('meteor:' + ev.id, 'meteorWarn', { x: ev.x, y: 0, z: ev.z, dur: ev.delay });
        break;
      case 'meteorImpact':
        this._stopLoop('meteor:' + ev.id, 0.05);
        this._bump(0.15);
        this.play('impact:meteor', this._at(null, ev.x, 0, ev.z));
        break;
      case 'lightning':
        this._setPos(ev.pid, ev.x, ev.y, ev.z);
        this.play('impact:lightning', this._at(ev.targetId, ev.tx, ev.ty, ev.tz));
        break;
      case 'beamStart':
        this._startLoop('beam:' + ev.id, 'beam', { track: { kind: 'beam', pid: ev.pid, target: ev.targetId, x: 0, y: 0, z: 0 } });
        break;
      case 'beamEnd': {
        const g = this._stopLoop('beam:' + ev.id, 0.3);
        const p = g && g.track ? this._trackPos(g.track) : null;
        this.play('impact:lifedrain', p ? this._at(null, p.x, p.y, p.z, 0.6) : this._center(0.6));
        break;
      }
      case 'nova':
        this._setPos(ev.pid, ev.x, ev.y, ev.z);
        this.play('impact:poisonnova', this._at(ev.pid, ev.x, ev.y, ev.z));
        break;
      case 'gust':
        // The matching 'cast' already voiced it; the retrigger guard drops this unless cast was missing.
        this._setPos(ev.pid, ev.x, ev.y, ev.z);
        this.play('cast:windpush', this._at(ev.pid, ev.x, ev.y, ev.z));
        break;
      case 'knockback':
        this.play('impact:windpush', this._atPid(ev.pid));
        break;
      case 'death': this._onDeath(ev); break;
      case 'respawn':
        this._setPos(ev.pid, ev.x, ev.y, ev.z);
        if (this._isLocal(ev.pid)) this._hbAuto = 0;
        this.play('respawn', this._at(ev.pid, ev.x, ev.y, ev.z, 0.8));
        break;
      case 'round': this._onRound(ev); break;
      default: break;
    }
  }

  _autoHeart(hp) { return hp > 0 ? clamp((40 - hp) / 30, 0, 1) : 0; }

  _onDamage(ev) {
    this._setPos(ev.targetId, ev.x, ev.y, ev.z);
    const amount = ev.amount || 0, local = this._isLocal(ev.targetId);
    if (local && this._hbExt == null) this._hbAuto = this._autoHeart(ev.hp);
    if (ev.dot) {
      const name = DOT_SFX[ev.spellId];
      if (name && (local || this._isLocal(ev.sourceId) || this._localId == null)) this.play(name, this._at(ev.targetId, ev.x, ev.y, ev.z, 0.6));
      this._bump(0.01);
      return;
    }
    this._bump(Math.min(0.25, amount / 80));
    const blocked = amount <= 0 && (ev.absorbed || 0) > 0;
    if (local) this.play(blocked ? 'block' : 'hit', this._center(blocked ? 0.8 : clamp(0.55 + amount / 50, 0.55, 1)));
    else if (this._isLocal(ev.sourceId)) this.play(blocked ? 'block' : 'hitmarker', this._center());
    else this.play(blocked ? 'block' : 'hit', this._at(ev.targetId, ev.x, ev.y, ev.z, 0.45));
  }

  _onDeath(ev) {
    this._bump(0.35);
    for (const key of ['shield:' + ev.pid, 'reflect:' + ev.pid]) this._stopLoop(key, 0.2);
    if (this._isLocal(ev.pid)) {
      this._hbAuto = 0;
      this.play('death', this._center());
    } else {
      if (this._isLocal(ev.killerId)) this.play('kill', this._center());
      this.play('death', this._atPid(ev.pid, 0.7));
    }
  }

  _onRound(ev) {
    if (ev.state === 'countdown') {
      this._cancelFuture();
      const rem = typeof ev.t === 'number' && ev.t > 0.2 && ev.t <= 10 ? ev.t : MATCH.COUNTDOWN;
      const n = Math.ceil(rem - 0.01);
      for (let k = 0; k < n; k++) {
        const o = this._center();
        o.delay = rem - (n - k);
        this.play('countdown', o);
        o.delay = 0;
      }
    } else if (ev.state === 'fight') {
      this._bump(0.2);
      this.play('fight', this._center());
    } else if (ev.state === 'roundEnd') {
      this.play('roundEnd', this._center());
    }
  }

  _cancelFuture() {
    const now = this._now();
    for (const g of Array.from(this._active)) if (!g.music && g.t0 > now + 0.02) this._fade(g, 0.02);
  }

  _stopAllLoops(fade = 0.3) {
    for (const g of Array.from(this._loops.values())) this._fade(g, fade);
  }

  _setDrawing(on) {
    if (on === this._drawing) return;
    this._drawing = on;
    if (on) {
      this.play('drawStart', this._center());
      this._startLoop('draw', 'draw', this._center());
    } else {
      this._stopLoop('draw', 0.2);
      this.play('drawEnd', this._center());
    }
  }

  _onGameStart(e) {
    this._cancelFuture();
    this._stopAllLoops(0.2);
    this._heat = 0;
    this._hbAuto = 0;
    this._hbExt = null;
    this._pos.clear();
    this._walls.clear();
    const mode = e && e.mode;
    this.music(mode === 'tutorial' || mode === 'training' ? 'tutorial' : 'battle');
  }

  _onGameEnd(e) {
    this._cancelFuture();
    this._stopAllLoops(0.4);
    this._setDrawing(false);
    this._hbAuto = 0;
    this._hbExt = null;
    this._heat = 0;
    this.music(e && e.victory ? 'victory' : 'defeat');
  }

  _onGameExit() {
    this._cancelFuture();
    this._stopAllLoops(0.2);
    this._setDrawing(false);
    this._hbAuto = 0;
    this._hbExt = null;
    this._heat = 0;
    this._intExt = 0;
    this._localId = null;
    this._pendingCast = null;
    this._pos.clear();
    this._walls.clear();
    this.music('menu');
  }
}

/** Every one-shot name accepted by play() (sandbox/tests). */
export const SOUND_NAMES = Object.freeze(Object.keys(SFX));
