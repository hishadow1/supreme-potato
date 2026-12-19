// Tiny synchronous event bus. on() returns an unsubscribe function - always keep it and call it in dispose().
export class EventBus {
  constructor() {
    this._map = new Map();
  }
  on(name, fn) {
    let set = this._map.get(name);
    if (!set) { set = new Set(); this._map.set(name, set); }
    set.add(fn);
    return () => this.off(name, fn);
  }
  once(name, fn) {
    const off = this.on(name, (p) => { off(); fn(p); });
    return off;
  }
  off(name, fn) {
    const set = this._map.get(name);
    if (set) set.delete(fn);
  }
  emit(name, payload) {
    const set = this._map.get(name);
    if (!set || set.size === 0) return;
    for (const fn of Array.from(set)) {
      try { fn(payload); } catch (err) { console.error(`[bus] handler for "${name}" failed`, err); }
    }
  }
  listenerCount(name) {
    if (name) return this._map.get(name)?.size || 0;
    let n = 0; for (const s of this._map.values()) n += s.size; return n;
  }
}

// Collects unsubscribers so a module can drop all its listeners in one call.
export class Disposer {
  constructor() { this._fns = []; }
  add(fn) { if (typeof fn === 'function') this._fns.push(fn); return fn; }
  listen(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this._fns.push(() => target.removeEventListener(type, fn, opts));
    return fn;
  }
  dispose() { const f = this._fns; this._fns = []; for (let i = f.length - 1; i >= 0; i--) { try { f[i](); } catch (e) { console.error(e); } } }
}
