// Training dummies: stone-based wooden post, straw-stuffed burlap body with rope bindings and a painted target, stitched
// sack/pumpkin head, little cape. Behaviours: 'static' | 'moving' (wheeled sled) | 'shielding' (round shield) |
// 'attacker' (wand with a glowing gem). Feet at the origin, front faces -Z. Wobble is a damped spring; death = topple.
import * as THREE from 'three';
import * as G from './geo.js';
import { PALETTE } from '../../shared/constants.js';
import { clamp, damp, smoothstep, lerp } from '../../shared/math.js';

const TAU = Math.PI * 2;
const BURLAP = 0xc9a66b, STRAW = 0xe8cf7a, ROPE = 0x9a7a4a, RED = 0xc2453a, CREAM = 0xf1e3c0, PUMPKIN = 0xe8832a;
const WOOD = 0x8a5632, WOOD_DARK = 0x4a2a1a, IRON = 0x6c6a8c, THREAD = 0x2b1d2e;
const _c = new THREE.Color(), _c2 = new THREE.Color();
const _v = new THREE.Vector3();

const GEO = new Map();

function burlap(g, seed, shade = 1) {
  G.paint(g, BURLAP);
  G.noiseTint(g, 9, 0.28, seed);
  G.bake(g, (x, y, z, nx, ny, nz, c) => {
    // woven look: faint grid
    const w = 0.93 + 0.07 * Math.sin(x * 140) * Math.sin(y * 140 + z * 140);
    c.multiplyScalar(w * shade * (0.8 + 0.3 * smoothstep(-1, 1, ny)));
  });
  return g;
}

function ropeRing(R, y, z = 0, tilt = 0) {
  const t = G.xf(G.torus(R, 0.014, 14, 5), { y, z, rx: tilt });
  return G.paint(t, ROPE);
}

function strawTuft(x, y, z, rx, rz, n = 7, len = 0.14) {
  const rng = G.makeRng(Math.floor(x * 100 + y * 31 + z * 17 + 5));
  const parts = [];
  for (let i = 0; i < n; i++) {
    const s = G.cone(0.011, len * (0.7 + rng() * 0.6), 4);
    G.xf(s, { rx: rx + (rng() - 0.5) * 0.9, rz: rz + (rng() - 0.5) * 0.9, ry: rng() * 6 });
    G.paint(s, STRAW); G.shadeY(s, 0, len, 0.8, 1.15);
    parts.push(s);
  }
  const m = G.merge(parts);
  return G.xf(m, { x, y, z });
}

function stitchedFace(zFront, y, kind) {
  const parts = [];
  const bar = (x, yy, w, h, rz) => { const b = G.xf(G.roundedBox(w, h, 0.012, 0.004), { x, y: yy, z: zFront, rz }); return G.paint(b, THREAD); };
  for (const sx of [-1, 1]) { parts.push(bar(sx * 0.065, y + 0.04, 0.05, 0.011, Math.PI / 4), bar(sx * 0.065, y + 0.04, 0.05, 0.011, -Math.PI / 4)); }
  for (let i = 0; i < 6; i++) {
    const t = (i / 5) * 2 - 1;
    parts.push(bar(t * 0.075, y - 0.065 + Math.abs(t) * 0.0 + t * t * 0.018, 0.011, 0.034, t * 0.2));
  }
  parts.push(bar(0, y - 0.065 - 0.001 + 0.0, 0.15, 0.007, 0));
  if (kind === 'x') parts.push(bar(0, y, 0.014, 0.03, 0));
  return G.merge(parts);
}

function targetDisc(y, zFront) {
  const parts = [];
  const rings = [[0.17, RED], [0.135, CREAM], [0.1, RED], [0.065, CREAM], [0.03, RED]];
  rings.forEach(([r, col], i) => {
    const d = G.cyl(r, r, 0.012, 20); d.rotateX(-Math.PI / 2);
    G.xf(d, { y, z: zFront - i * 0.003 });
    G.paint(d, col);
    parts.push(d);
  });
  return G.merge(parts);
}

function baseGeometry(behavior) {
  const parts = [];
  if (behavior === 'moving') {
    const deck = G.roundedBox(1.05, 0.1, 0.78, 0.035); G.xf(deck, { y: 0.2 }); G.paint(deck, WOOD); G.noiseTint(deck, 8, 0.3, 1); G.shadeY(deck, 0.14, 0.26, 0.7, 1.1); parts.push(deck);
    for (const sz of [-1, 1]) { const rail = G.roundedBox(1.05, 0.06, 0.07, 0.02); G.xf(rail, { y: 0.27, z: sz * 0.34 }); G.paint(rail, WOOD_DARK); parts.push(rail); }
    const socket = G.revolve([[0, 0.25], [0.17, 0.25, 1], [0.15, 0.4], [0.1, 0.42], [0, 0.42]], 10); G.paint(socket, IRON); parts.push(socket);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const ax = G.cyl(0.02, 0.02, 0.1, 6); G.xf(ax, { x: sx * 0.46, y: 0.14, z: sz * 0.26, rz: Math.PI / 2 }); G.paint(ax, IRON); void ax; }
    const tow = G.tube([[0.0, 0.2, -0.38], [0, 0.24, -0.55], [0, 0.2, -0.72]], 0.02, 0.02, 5, 4); G.paint(tow, ROPE); parts.push(tow);
  } else {
    const base = G.revolve([[0, 0], [0.64, 0, 1], [0.66, 0.06], [0.6, 0.18], [0.5, 0.25], [0.2, 0.28], [0, 0.28]], 14,
      (th, y, r) => r * (1 + 0.05 * Math.sin(th * 5 + 1) + 0.03 * Math.sin(th * 9)));
    G.paint(base, PALETTE.stone); G.noiseTint(base, 3, 0.25, 9);
    G.mossTop(base, { thr: 0.45, amt: 0.9, scale: 3, seed: 4 });
    G.shadeY(base, 0, 0.2, 0.62, 1);
    parts.push(base);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU, s = 0.07 + (i % 2) * 0.04;
      const r = G.rock(s, { detail: 0, seed: i, sy: 0.6 }); G.xf(r, { x: Math.sin(a) * 0.7, y: s * 0.4, z: Math.cos(a) * 0.7 });
      G.paint(r, PALETTE.stoneDark); G.mossTop(r, { amt: 0.7 }); parts.push(r);
    }
  }
  return G.merge(parts);
}

function bodyGeometry(behavior) {
  const parts = [];
  const y0 = behavior === 'moving' ? 0.42 : 0.28;
  const rng = G.makeRng(behavior.length * 13 + 7);
  // wooden post + cross bar
  const post = G.revolve([[0, y0 - 0.02], [0.075, y0 - 0.02, 1], [0.07, 0.8], [0.06, 1.55], [0, 1.6]], 8, (th, y, r) => r * (1 + 0.06 * Math.sin(y * 14 + th * 2)));
  G.paint(post, WOOD); G.noiseTint(post, 11, 0.3, 5); G.shadeY(post, y0, 0.8, 0.7, 1.05);
  parts.push(post);
  const bar = G.tube([[-0.62, 1.2, 0], [0, 1.21, 0], [0.62, 1.2, 0]], 0.04, 0.04, 6, 6); G.paint(bar, WOOD); G.noiseTint(bar, 10, 0.25, 2); parts.push(bar);
  for (const sx of [-1, 1]) { const cap = G.xf(G.sphere(0.045, 6, 5), { x: sx * 0.62, y: 1.2 }); G.paint(cap, WOOD_DARK); parts.push(cap); }
  // burlap torso
  const torso = G.revolve([[0, 0.66], [0.21, 0.68, 1], [0.265, 0.86], [0.285, 1.04], [0.265, 1.2], [0.2, 1.3], [0.11, 1.36], [0.0, 1.37]], 16,
    (th, y, r) => r * (1 + 0.06 * Math.sin(th * 4 + y * 8 + 1) + 0.035 * Math.cos(th * 7 - y * 11)));
  G.xf(torso, { sz: 0.8 });
  burlap(torso, 3);
  G.shadeY(torso, 0.66, 0.95, 0.65, 1.0);
  parts.push(torso);
  const skirt = G.revolve([[0.18, 0.5], [0.24, 0.55], [0.22, 0.68]], 10); void skirt;
  parts.push(ropeRing(0.215, 0.86).applyMatrix4(new THREE.Matrix4().makeScale(1, 1, 0.8)));
  parts.push(ropeRing(0.265, 1.02).applyMatrix4(new THREE.Matrix4().makeScale(1, 1, 0.8)));
  parts.push(ropeRing(0.13, 1.33).applyMatrix4(new THREE.Matrix4().makeScale(1, 1, 0.8)));
  parts.push(G.xf(strawTuft(0, 0, 0, 0, 0, 6, 0.1), { y: 0.66 }));
  // sack arms around the bar + straw hands
  for (const sx of [-1, 1]) {
    const arm = G.revolve([[0, 0], [0.085, 0.0, 1], [0.1, 0.1], [0.095, 0.3], [0.08, 0.48], [0.0, 0.49]], 10, (th, y, r) => r * (1 + 0.07 * Math.sin(th * 3 + y * 12)));
    arm.rotateZ(-sx * Math.PI / 2);
    G.xf(arm, { x: sx * 0.17, y: 1.2 });
    burlap(arm, 6 + sx); G.shadeY(arm, 1.0, 1.4, 0.85, 1.0);
    parts.push(arm);
    const wr = G.xf(G.torus(0.085, 0.014, 10, 5), { x: sx * 0.57, y: 1.2, rz: Math.PI / 2 }); parts.push(G.paint(wr, ROPE));
    parts.push(strawTuft(sx * 0.63, 1.2, 0, 0, -sx * Math.PI / 2 + 0.0, 8, 0.13));
  }
  // chest target
  parts.push(targetDisc(1.1, -0.235));
  // head
  const isPumpkin = behavior === 'moving';
  if (isPumpkin) {
    const head = G.revolve([[0, 1.37], [0.12, 1.375, 1], [0.2, 1.43], [0.235, 1.53], [0.2, 1.65], [0.1, 1.72], [0, 1.71]], 20, (th, y, r) => r * (1 + 0.09 * Math.cos(th * 8)));
    G.paint(head, PUMPKIN); G.noiseTint(head, 5, 0.2, 8);
    G.bake(head, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.6 + 0.5 * (0.5 + 0.5 * Math.cos(Math.atan2(x, z) * 8)) * 0.6 + 0.35 * smoothstep(1.37, 1.7, y)); });
    parts.push(head);
    const stem = G.cone(0.04, 0.12, 6); G.xf(stem, { y: 1.7, rz: 0.2 }); G.paint(stem, 0x5a7a3a); parts.push(stem);
    const dark = (g) => G.paint(g, 0x2a1626);
    for (const sx of [-1, 1]) { const e = G.xf(G.cone(0.04, 0.07, 3), { x: sx * 0.085, y: 1.56, z: -0.218, rx: -Math.PI / 2, rz: sx * 0.4 }); parts.push(dark(e)); }
    for (let i = 0; i < 4; i++) { const m = G.xf(G.roundedBox(0.03, 0.03, 0.02, 0.005), { x: (i - 1.5) * 0.045, y: 1.46 + (i % 2) * 0.02, z: -0.215 }); parts.push(dark(m)); }
  } else {
    const head = G.revolve([[0, 1.36], [0.1, 1.37, 1], [0.17, 1.43], [0.195, 1.52], [0.17, 1.63], [0.1, 1.7], [0.03, 1.72], [0, 1.71]], 14, (th, y, r) => r * (1 + 0.05 * Math.sin(th * 3 + y * 9)));
    burlap(head, 12);
    parts.push(head);
    const knot = G.cone(0.06, 0.12, 6); G.xf(knot, { y: 1.69, rz: 0.15 }); burlap(knot, 14); parts.push(knot);
    parts.push(ropeRing(0.055, 1.72).applyMatrix4(new THREE.Matrix4().makeTranslation(0.0, 0, 0)));
    parts.push(stitchedFace(-0.185, 1.55, behavior === 'attacker' ? 'x' : ''));
  }
  // variant gear
  if (behavior === 'shielding') {
    const helmet = G.revolve([[0.15, 1.6], [0.17, 1.66], [0.15, 1.78], [0.11, 1.82], [0, 1.83]], 12);
    G.paint(helmet, IRON); G.bake(helmet, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.7 + 0.5 * smoothstep(1.6, 1.82, y)); });
    parts.push(helmet);
    const hr = G.xf(G.torus(0.168, 0.014, 12, 5), { y: 1.62 }); parts.push(G.paint(hr, 0x8a88ae));
    const slit = G.xf(G.roundedBox(0.16, 0.02, 0.02, 0.006), { y: 1.64, z: -0.175 }); parts.push(G.paint(slit, 0x15101f));
    // round wooden shield on the left arm (viewer's right of the dummy is -x? the dummy's left arm = +x)
    const shield = G.revolve([[0, 0], [0.33, 0.0, 1], [0.34, 0.015], [0.32, 0.04], [0.1, 0.06], [0.0, 0.085]], 18);
    shield.rotateX(-Math.PI / 2);
    G.paint(shield, WOOD); G.noiseTint(shield, 7, 0.3, 4);
    G.bake(shield, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.85 + 0.2 * Math.sin(x * 60) * 0.5); const rr = Math.hypot(x, y); if (rr > 0.31) c.set(0x3a3a58); if (rr < 0.075) c.set(0x8a88ae); });
    G.xf(shield, { x: -0.42, y: 1.1, z: -0.27 });
    parts.push(shield);
    const boss = G.xf(G.sphere(0.07, 8, 6), { x: -0.42, y: 1.1, z: -0.34, sz: 0.5 }); parts.push(G.paint(boss, 0xa09ec8));
    const strap = G.xf(G.roundedBox(0.07, 0.62, 0.02, 0.005), { x: -0.42, y: 1.1, z: -0.265 }); parts.push(G.paint(strap, 0x3a3a58));
  }
  if (behavior === 'attacker') {
    const hat = G.revolve([[0.0, 1.69], [0.2, 1.7, 1], [0.205, 1.715], [0.15, 1.73], [0.12, 1.74]], 12);
    G.paint(hat, 0x5a3a8a); parts.push(hat);
    const cone = G.revolve([[0.13, 1.73], [0.1, 1.9], [0.05, 2.05], [0, 2.14]], 10); G.bendX(cone, 1.85, 0.6, 0.8); G.paint(cone, 0x5a3a8a);
    G.bake(cone, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.7 + 0.5 * smoothstep(1.73, 2.1, y)); }); parts.push(cone);
    const bnd = G.xf(G.torus(0.132, 0.016, 12, 5), { y: 1.75 }); parts.push(G.paint(bnd, PALETTE.gold));
    // wand
    const wand = G.tube([[0.66, 1.18, 0], [0.64, 1.3, -0.12], [0.6, 1.44, -0.3]], 0.016, 0.011, 5, 6); G.paint(wand, WOOD_DARK); parts.push(wand);
    const hand = G.xf(G.sphere(0.05, 7, 5), { x: 0.66, y: 1.18 }); parts.push(G.paint(hand, STRAW));
  }
  return G.merge(parts);
}

function capeGeometry(behavior) {
  // hanging cloth patch behind the shoulders; stored flipped (y' = H - y) so the hem sways most with the toon shader
  const H = 1.5, rows = 5, cols = 6;
  const pos = [], idx = [], col = [], nor = [];
  const top = 1.34, bottom = 0.8;
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
    const u = c / cols - 0.5, v = r / rows;
    const y = lerp(top, bottom, v);
    const w = lerp(0.2, 0.36, v);
    const x = u * 2 * w;
    const z = 0.2 + 0.05 * Math.cos(u * Math.PI) + v * 0.08 + 0.02 * Math.sin(c * 2.1 + r);
    pos.push(x, H - y, z); nor.push(0, 0, 1);
    const k = 0.75 + 0.35 * Math.cos(c * 2.1) * 0.4 + 0.2 * (1 - v);
    _c.set(behavior === 'attacker' ? 0x7a3fa6 : behavior === 'shielding' ? 0x2a7fa8 : behavior === 'moving' ? 0xc77a2a : 0xb8433a);
    col.push(_c.r * k, _c.g * k, _c.b * k);
    if (r === rows && c % 2 === 0) { col[col.length - 3] *= 0.7; }
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const a = r * (cols + 1) + c, b = a + 1, d = a + cols + 1, e = d + 1;
    idx.push(a, d, b, b, d, e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return { geo: G.prep(g), H };
}

function wheelGeometry() {
  const parts = [];
  const rim = G.revolve([[0.11, -0.035], [0.14, -0.035, 1], [0.14, 0.035, 1], [0.11, 0.035]], 12); G.paint(rim, WOOD_DARK); parts.push(rim);
  const hub = G.revolve([[0, -0.05], [0.04, -0.05, 1], [0.04, 0.05, 1], [0, 0.05]], 8); G.paint(hub, IRON); parts.push(hub);
  for (let i = 0; i < 4; i++) { const s = G.roundedBox(0.02, 0.05, 0.22, 0.006); G.xf(s, { ry: (i / 4) * Math.PI * 0 + 0, rx: 0 }); s.rotateY((i / 4) * Math.PI); G.paint(s, WOOD); parts.push(s); }
  const w = G.merge(parts);
  w.rotateZ(Math.PI / 2); // axis Y -> X
  return w;
}

function geoFor(behavior) {
  let s = GEO.get(behavior);
  if (!s) {
    s = { base: baseGeometry(behavior), body: bodyGeometry(behavior), cape: capeGeometry(behavior) };
    if (behavior === 'moving') s.wheel = wheelGeometry();
    if (behavior === 'attacker') s.gem = G.sphere(0.03, 8, 6);
    GEO.set(behavior, s);
  }
  return s;
}

const ease = (t) => t * t * (3 - 2 * t);

export function createDummy(mats, { behavior = 'static' } = {}) {
  const S = geoFor(behavior);
  const root = new THREE.Group();
  root.name = `dummy-${behavior}`;
  const toon = mats.toon({ vertexColors: true, rim: 0.4, rimColor: 0xffd8b0 });
  const cloth = mats.toon({ vertexColors: true, rim: 0.3, sway: 0.06, swayHeight: 0.8, side: THREE.DoubleSide });
  const mk = (g, m, cast = false) => { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.frustumCulled = true; return o; };
  const baseMesh = mk(S.base, toon, true);
  baseMesh.receiveShadow = true;
  root.add(baseMesh);
  const pivotY = behavior === 'moving' ? 0.26 : 0.28;
  const wob = new THREE.Group();            // wobble / topple pivot at the foot of the post
  wob.position.y = pivotY;
  root.add(wob);
  const bodyMesh = mk(S.body, toon, true);
  bodyMesh.position.y = -pivotY;
  wob.add(bodyMesh);
  const capeMesh = mk(S.cape.geo, cloth, false);
  capeMesh.scale.y = -1; capeMesh.position.y = S.cape.H - pivotY;
  wob.add(capeMesh);

  const wheels = [];
  if (behavior === 'moving') {
    const wm = toon;
    for (const sz of [-1, 1]) {
      const w = mk(S.wheel, wm); w.position.set(0, 0.14, sz * 0.26);
      // two wheels per axle: left/right share the same rotation, geometry is mirrored by offset
      const w2 = mk(S.wheel, wm); w2.position.set(0, 0, 0);
      const holder = new THREE.Group(); holder.position.set(0, 0.14, sz * 0.26);
      const a = mk(S.wheel, wm); a.position.x = 0.46;
      const b = mk(S.wheel, wm); b.position.x = -0.46;
      holder.add(a, b); root.add(holder); wheels.push(holder);
      void w; void w2;
    }
  }
  let gem = null, gemMat = null, tipAnchor = null;
  if (behavior === 'attacker') {
    tipAnchor = new THREE.Group(); tipAnchor.position.set(0.6, 1.44 - pivotY, -0.3);
    wob.add(tipAnchor);
    gemMat = mats.glow({ color: 0xc77dff, intensity: 3.4 });
    gem = mk(S.gem, gemMat); gem.frustumCulled = false;
    tipAnchor.add(gem);
    const chestGem = mk(S.gem, gemMat); chestGem.position.set(0, 1.28 - pivotY, -0.24); chestGem.scale.setScalar(0.9); chestGem.frustumCulled = false; wob.add(chestGem);
  } else {
    tipAnchor = new THREE.Group(); tipAnchor.position.set(0, 1.2 - pivotY, -0.3); wob.add(tipAnchor);
  }

  const st = { ax: 0, az: 0, vx: 0, vz: 0, state: 'alive', t: 0, topple: 0, wheelA: 0, lx: 0, lz: 0, lastInit: false, time: Math.random() * 10, hp: 1 };

  return {
    object: root,
    update(dt, { alive = true, hp01 = 1 } = {}) {
      st.time += dt; st.hp = hp01;
      if (!alive && st.state === 'alive') this.playDeath();
      else if (alive && (st.state === 'dead' || st.state === 'dying')) this.playRespawn();
      // spring wobble (about local x / z at the foot of the post)
      const k = 140, c = 7;
      st.vx += (-k * st.ax - c * st.vx) * dt; st.ax += st.vx * dt;
      st.vz += (-k * st.az - c * st.vz) * dt; st.az += st.vz * dt;
      let fall = 0, scale = 1;
      if (st.state === 'dying') {
        st.t += dt;
        const f = clamp(st.t / 0.55, 0, 1);
        fall = ease(f) * 1.5 + (f >= 1 ? Math.sin((st.t - 0.55) * 18) * 0.04 * Math.exp(-(st.t - 0.55) * 6) : 0);
        if (st.t > 0.9) st.state = 'dead';
      } else if (st.state === 'dead') fall = 1.5;
      else if (st.state === 'rising') {
        st.t += dt;
        const f = clamp(st.t / 0.45, 0, 1);
        fall = (1 - ease(f)) * 1.5;
        scale = 1 + Math.sin(f * Math.PI) * 0.08;
        if (f >= 1) { st.state = 'alive'; st.vx += 2.5; }
      }
      const lean = (1 - hp01) * 0.06;
      wob.rotation.set(st.ax - fall + Math.sin(st.time * 1.1) * 0.006, 0, st.az + lean);
      wob.scale.set(1, scale, 1);
      // wheel roll from actual motion
      if (wheels.length) {
        const p = root.position;
        if (!st.lastInit) { st.lx = p.x; st.lz = p.z; st.lastInit = true; }
        const dx = p.x - st.lx, dz = p.z - st.lz;
        st.lx = p.x; st.lz = p.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 1e-5) {
          const yaw = root.rotation.y;
          const along = dx * -Math.sin(yaw) + dz * -Math.cos(yaw);
          st.wheelA += (along >= 0 ? -1 : 1) * dist / 0.14;
          for (const w of wheels) w.rotation.x = st.wheelA;
        }
      }
      if (gem) { const s = 1 + 0.2 * Math.sin(st.time * 4); gem.scale.setScalar(s); }
    },
    playHit(dx = 0, dz = 0) {
      const l = Math.hypot(dx, dz) || 1;
      const yaw = root.rotation.y, cy = Math.cos(yaw), sy = Math.sin(yaw);
      const lx = (dx * cy - dz * sy) / l, lz = (dx * sy + dz * cy) / l;
      st.vx += lz * 3.2; st.vz += -lx * 3.2;
    },
    playDeath() { if (st.state === 'dying' || st.state === 'dead') return; st.state = 'dying'; st.t = 0; },
    playRespawn() { st.state = 'rising'; st.t = 0; st.ax = 0; st.az = 0; st.vx = 0; st.vz = 0; },
    getStaffTip(out) { return tipAnchor.getWorldPosition(out); },
    dispose() { if (root.parent) root.parent.remove(root); },
  };
}
