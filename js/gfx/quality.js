// Quality tiers + adaptive quality controller.
// 'auto' walks a ladder: render scale (down to 0.6) -> bloom off -> shadows off -> next tier, with hysteresis.
// Manual tiers pin the configuration and disable adaptation.
import { QUALITY, BUDGET } from '../../shared/constants.js';
import { DEVICE } from '../core/device.js';

const TIERS = ['high', 'med', 'low'];
const MULS = [1.0, 0.85, 0.75, 0.65, 0.6];
const MIN_SCALE = 0.5;
const SIXTY_FPS_MS = 17.4;       // avg frame time that still counts as a full 60 fps (vsync-capped displays)
const PROBE_AFTER_MS = 10000;    // stable time before a 60 fps display is allowed to probe a higher level
const BACKOFF_BASE_MS = 8000;
const BACKOFF_MAX_MS = 120000;
const IGNORE_AFTER_CHANGE_MS = 2000;

function buildLadder(startTier) {
  const out = [];
  for (let t = TIERS.indexOf(startTier); t < TIERS.length; t++) {
    const tier = TIERS[t];
    const q = QUALITY[tier];
    const first = t === TIERS.indexOf(startTier);
    for (let m = first ? 0 : 1; m < MULS.length; m++) out.push({ tier, mul: MULS[m], bloom: true, shadows: true });
    if (q.bloom) out.push({ tier, mul: 0.6, bloom: false, shadows: true });
    if (q.shadows) out.push({ tier, mul: 0.6, bloom: false, shadows: false });
  }
  return out;
}

function makeCfg(setting, entry) {
  const q = QUALITY[entry.tier];
  return {
    setting,
    tier: entry.tier,
    dprMax: q.dprMax,
    renderScale: Math.max(MIN_SCALE, q.renderScale * entry.mul),
    shadows: q.shadows && entry.shadows,
    shadowMapSize: q.shadowMapSize,
    bloom: q.bloom && entry.bloom,
    fxaa: q.fxaa,
    chroma: q.chroma,
    particles: q.particles,
    grass: q.grass,
    propDetail: q.propDetail,
  };
}

export class Quality {
  /** onChange(cfg, tierOrSettingChanged) is called whenever the effective configuration changes. */
  constructor(setting, onChange) {
    this.onChange = onChange;
    this.setting = 'auto';
    this.adaptive = false;
    this.cfg = null;
    this.ladder = null;
    this.level = 0;
    this.bestLevel = 0;
    this._resetWindow(performance.now());
    this._ignoreUntil = 0;
    this._lastChange = 0; this._lastUp = -1e9; this._lastDown = -1e9;
    this._upBlockedUntil = 0; this._backoff = BACKOFF_BASE_MS;
    this._okWindows = 0;
    this.lastAvgMs = 0;
    this.set(setting, true);
  }

  _resetWindow(now) { this._winStart = now; this._winSum = 0; this._winN = 0; }

  /** Applies a user setting ('auto'|'low'|'med'|'high'). Returns the effective configuration. */
  set(setting, silent = false) {
    if (setting !== 'auto' && !QUALITY[setting]) setting = 'auto';
    this.setting = setting;
    if (setting === 'auto') {
      const startTier = DEVICE.isMobile ? 'med' : 'high';
      this.ladder = buildLadder(startTier);
      this.bestLevel = 0;
      this.level = DEVICE.isMobile ? 1 : 0;
      this.adaptive = true;
      this.cfg = makeCfg('auto', this.ladder[this.level]);
    } else {
      this.adaptive = false;
      this.ladder = null;
      this.level = 0;
      this.cfg = makeCfg(setting, { tier: setting, mul: 1, bloom: true, shadows: true });
    }
    const now = performance.now();
    this._ignoreUntil = now + IGNORE_AFTER_CHANGE_MS;
    this._lastChange = now;
    this._resetWindow(now);
    this._okWindows = 0;
    if (!silent) this.onChange(this.cfg, true);
    return this.cfg;
  }

  /** Ignore samples for `ms` milliseconds (shader warm-up, loading stalls). */
  hold(ms) {
    const now = performance.now();
    this._ignoreUntil = Math.max(this._ignoreUntil, now + ms);
    this._resetWindow(now);
  }

  /** Feed one frame interval (ms). Cheap; evaluates once per ADAPT_WINDOW. */
  sample(ms) {
    if (!this.adaptive) return;
    const now = performance.now();
    if (document.hidden || now < this._ignoreUntil) { this._resetWindow(now); return; }
    if (ms > 1000) { this._ignoreUntil = now + IGNORE_AFTER_CHANGE_MS; this._resetWindow(now); return; }
    this._winSum += ms > 100 ? 100 : ms;
    this._winN++;
    if (now - this._winStart < BUDGET.ADAPT_WINDOW * 1000 || this._winN < 8) return;
    const avg = this._winSum / this._winN;
    this.lastAvgMs = avg;
    this._resetWindow(now);
    this._evaluate(avg, now);
  }

  _evaluate(avg, now) {
    const sinceChange = now - this._lastChange;
    const cooldown = avg > BUDGET.ADAPT_DOWN_MS * 2 ? BUDGET.ADAPT_WINDOW * 1000 : BUDGET.ADAPT_COOLDOWN * 1000;
    if (sinceChange < cooldown) return;
    if (avg > BUDGET.ADAPT_DOWN_MS) {
      this._okWindows = 0;
      if (this.level < this.ladder.length - 1) this._step(1, now);
      return;
    }
    const fast = avg <= BUDGET.ADAPT_UP_MS;
    const sixty = avg <= SIXTY_FPS_MS && sinceChange >= PROBE_AFTER_MS;
    if ((fast || sixty) && this.level > this.bestLevel && now >= this._upBlockedUntil) {
      if (++this._okWindows >= 2) { this._okWindows = 0; this._step(-1, now); }
    } else {
      this._okWindows = 0;
    }
  }

  _step(dir, now) {
    const prev = this.ladder[this.level];
    this.level += dir;
    const next = this.ladder[this.level];
    if (dir > 0) {
      // A step down shortly after a step up means the higher level does not fit: back off exponentially.
      this._backoff = now - this._lastUp < 20000 ? Math.min(this._backoff * 2, BACKOFF_MAX_MS) : BACKOFF_BASE_MS;
      this._upBlockedUntil = now + this._backoff;
      this._lastDown = now;
    } else {
      if (now - this._lastDown > 60000) this._backoff = BACKOFF_BASE_MS;
      this._lastUp = now;
    }
    this._lastChange = now;
    this._ignoreUntil = now + IGNORE_AFTER_CHANGE_MS;
    this.cfg = makeCfg('auto', next);
    this.onChange(this.cfg, prev.tier !== next.tier);
  }
}
