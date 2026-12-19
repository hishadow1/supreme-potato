// Ruined-temple floating island arena ("Small Magic" style). Built entirely from shared/arena-layout.js PROPS.
// Everything static is baked (vertex colours, AO, moss) and merged per material; animated bits are a handful of meshes.
import * as THREE from 'three';
import { ARENA, PROPS, DECOR_SEED, COLLIDERS } from '../../shared/arena-layout.js';
import { PALETTE, QUALITY } from '../../shared/constants.js';
import * as G from './geo.js';

const { TAU, clamp, lerp, smoothstep } = G;
const SC = { stone: new THREE.Color(0x7a82ab), warm: new THREE.Color(0xb3a28f), dark: new THREE.Color(PALETTE.stoneDark), moss: new THREE.Color(0x5f8f50), mossDark: new THREE.Color(0x38603c) };
const _t = new THREE.Color();
const _t2 = new THREE.Color();
const GOLD = PALETTE.gold;
const IRON = 0x34283f;

// Stone weathering: warm/cool base, painterly noise, moss on up-facing faces and at the foot, AO toward the ground.
function weather(g, seed, o = {}) {
  const { warm = 0.3, moss = 0.8, ao = 1.2, mossBase = 0.6, thr = 0.6, aoMin = 0.6 } = o;
  _t.copy(SC.stone).lerp(SC.warm, warm);
  const br = _t.r, bg = _t.g, bb = _t.b;
  const m1 = SC.moss, m2 = SC.mossDark;
  const p = g.attributes.position, nrm = g.attributes.normal, col = g.attributes.color;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), ny = nrm.getY(i);
    const nv = G.noise3(x * 1.1, y * 1.1, z * 1.1, seed) - 0.5;
    const k = 1 + nv * 0.4;
    let r = br * k * (1 + nv * 0.24), gg = bg * k, b = bb * k * (1 - nv * 0.24);
    if (moss > 0) {
      const mn = G.noise3(x * 2.3, y * 2.3, z * 2.3, seed + 3) * 0.7 + G.noise3(x * 5, y * 5, z * 5, seed + 4) * 0.3;
      const mk = smoothstep(thr, thr + 0.18, ny + (mn - 0.5) * 0.7) * moss;
      if (mk > 0) {
        const t = clamp(mn * 1.4 - 0.1 + ny * 0.3, 0, 1);
        r = lerp(r, lerp(m2.r, m1.r, t), mk); gg = lerp(gg, lerp(m2.g, m1.g, t), mk); b = lerp(b, lerp(m2.b, m1.b, t), mk);
      }
    }
    if (mossBase > 0 && y < 0.9) {
      const kb = (1 - smoothstep(0, 0.9, y)) * mossBase;
      const kk = smoothstep(0.35, 0.7, G.noise3(x * 3, y * 2, z * 3, seed + 9) + kb * 0.45) * kb * 0.85;
      r = lerp(r, m2.r, kk); gg = lerp(gg, m2.g, kk); b = lerp(b, m2.b, kk);
    }
    if (ao > 0) { const a = lerp(aoMin, 1, smoothstep(0, ao, y)); r *= a; gg *= a; b *= a; }
    col.setXYZ(i, r, gg, b);
  }
  return g;
}

function paintWood(g, seed, dark = 0.5) {
  _t.set(PALETTE.wood).lerp(_t2.set(PALETTE.woodDark), dark);
  G.paint(g, _t);
  G.noiseTint(g, 3, 0.25, seed);
  return g;
}

const gold = (g, k = 1) => { G.paint(g, GOLD); if (k !== 1) G.shadeY(g, -9, 9, k, k); return g; };
const iron = (g) => G.paint(g, IRON);

// ------------------------------------------------------------------------------------------------
// Props (local space: origin at ground centre, +Z = radial outward, +X = tangent)
// ------------------------------------------------------------------------------------------------
function buildPillar(add, p, d, rng) {
  const h = p.h, broken = p.kind === 'brokenPillar', seed = (p.variant || 0) * 13 + 1;
  const sg = d >= 1 ? 24 : 12;
  add('big', weather(G.xf(G.roundedBox(1.95, 0.4, 1.95, 0.08), { y: 0.2, ry: (rng() - 0.5) * 0.1 }), seed, { ao: 0.5, aoMin: 0.8, mossBase: 0.5, moss: 0.5, thr: 0.7 }));
  add('big', weather(G.xf(G.roundedBox(1.6, 0.26, 1.6, 0.06), { y: 0.53 }), seed + 1, { ao: 0.9, aoMin: 0.85, mossBase: 0.2, moss: 0.3 }));
  const top = broken ? h : h - 0.95;
  const prof = [[0, 0.66], [0.72, 0.66, 1], [0.76, 0.74], [0.7, 0.84], [0.64, 0.9, 1]];
  const y0 = 0.9;
  const n = Math.max(3, Math.round((top - y0) / 0.8));
  for (let i = 1; i <= n; i++) {
    const y = y0 + ((top - y0) * i) / n;
    if (broken && i === n) { prof.push([0.57, top - 0.6], [0.56, top - 0.3]); }
    prof.push([0.64 - 0.08 * (i / n), y]);
  }
  prof.push([0, top]);
  const shaft = G.revolve(prof, sg, (th, y, r) => {
    const fl = smoothstep(0.95, 1.3, y);
    let k = 1 - 0.06 * (0.5 + 0.5 * Math.cos(th * 8)) * fl;
    if (broken && y > top - 1.6) k *= 1 + 0.07 * (G.fbm3(Math.sin(th) * 2, y * 2, Math.cos(th) * 2, seed, 2) - 0.5);
    return r * k;
  });
  if (broken) {
    const pp = shaft.attributes.position;
    for (let i = 0; i < pp.count; i++) {
      const y = pp.getY(i);
      if (y > top - 0.65) {
        const x = pp.getX(i), z = pp.getZ(i);
        const jag = G.fbm3(x * 2.6 + seed, 0.7, z * 2.6, seed, 2) * 0.55 + x * 0.3;
        pp.setY(i, y - Math.max(0, jag + 0.1) * smoothstep(top - 0.65, top, y));
      }
    }
  }
  weather(shaft, seed + 2, { ao: 1.6, aoMin: 0.7, mossBase: 1.2 });
  G.bake(shaft, (x, y, z, nx, ny, nz, c) => {
    const fl = 0.5 + 0.5 * Math.cos(Math.atan2(x, z) * 8);
    c.multiplyScalar(0.86 + 0.14 * fl);
    if (broken && y > top - 0.9) c.lerp(_t.set(0xc9bfae), 0.25 * smoothstep(top - 0.9, top, y));
  });
  add('big', shaft);
  if (!broken) {
    const cy = h - 0.95;
    const cap = G.revolve([[0, cy], [0.56, cy, 1], [0.6, cy + 0.1], [0.7, cy + 0.28], [0.84, cy + 0.5], [0.88, cy + 0.6, 1], [0, cy + 0.6]], sg);
    add('big', weather(cap, seed + 5, { ao: 0, mossBase: 0, moss: 0.6 }));
    add('big', weather(G.xf(G.roundedBox(1.9, 0.26, 1.9, 0.06), { y: h - 0.13, ry: 0.04 }), seed + 6, { ao: 0, mossBase: 0, moss: 0.8 }));
    add('small', gold(G.xf(G.torus(0.61, 0.04, sg, 5), { y: cy + 0.04 })));
    add('small', gold(G.xf(G.torus(0.66, 0.03, sg, 5), { y: 0.96 })));
    add('glow', G.xf(G.torus(0.6, 0.02, sg, 4), { y: h - 1.75 }));
    add('glow', G.xf(G.torus(0.57, 0.014, sg, 4), { y: h - 1.55 }));
  } else {
    const rubble = d >= 1 ? 6 : 3;
    for (let i = 0; i < rubble; i++) {
      const a = rng() * TAU, rr = 1.05 + rng() * 0.8, s = 0.12 + rng() * 0.2;
      const r = G.rock(s, { detail: 0, amp: 0.3, seed: seed + i, sy: 0.7 });
      G.xf(r, { x: Math.sin(a) * rr, y: s * 0.5, z: Math.cos(a) * rr, ry: rng() * 6 });
      add('small', weather(r, seed + i, { ao: 0.3, mossBase: 0.4 }));
    }
  }
}

function lanternGroupGeoms(d) {
  const { cage, glass } = G.lanternGeoms(1, IRON, GOLD, d);
  G.shadeY(cage, -0.52, 0, 0.8, 1.1);
  return { cage, glass };
}

function chainGeom(len, links = 4) {
  const parts = [];
  const step = len / links;
  for (let i = 0; i < links; i++) {
    const t = G.xf(G.torus(0.03, 0.007, 8, 4), { y: -step * (i + 0.5), ry: i % 2 ? Math.PI / 2 : 0, rx: Math.PI / 2 });
    parts.push(iron(t));
  }
  return G.merge(parts);
}

function buildArch(add, p, d, rng, ctx) {
  const seed = (p.variant || 0) * 7 + 40;
  const spring = 3.55, Rm = 2.1, Ri = 1.54, Ro = 2.66, depth = 1.15;
  for (const sx of [-1, 1]) {
    const lx = sx * 2.1;
    add('big', weather(G.xf(G.roundedBox(1.55, 0.36, 1.55, 0.07), { x: lx, y: 0.18 }), seed, { ao: 0.6, mossBase: 1.4 }));
    for (let c = 0; c < 5; c++) {
      const w = 1.16 - c * 0.012, hh = c === 4 ? 0.62 : 0.68;
      const b = G.roundedBox(w, hh, 1.16, 0.05);
      G.xf(b, { x: lx + (rng() - 0.5) * 0.04, y: 0.36 + c * 0.68 + hh / 2, ry: (rng() - 0.5) * 0.05 });
      add('big', weather(b, seed + c, { warm: rng(), ao: 3.9, mossBase: 1.5, aoMin: 0.62 }));
    }
    add('big', weather(G.xf(G.roundedBox(1.42, 0.24, 1.42, 0.05), { x: lx, y: spring - 0.1 }), seed + 9, { ao: 0, mossBase: 0 }));
    // vine down the outer face of each leg
    if (d >= 1) {
      const pts = [];
      for (let i = 0; i < 6; i++) pts.push([lx + sx * (0.6 + rng() * 0.05), spring - 0.2 - i * 0.55, 0.45 + Math.sin(i * 1.7 + sx) * 0.1]);
      const vine = G.tube(pts, 0.035, 0.012, 5, 8);
      G.paint(vine, 0x3d6f35); add('detail', vine);
      for (let i = 0; i < 9; i++) {
        const leaf = G.rock(0.07 + rng() * 0.05, { detail: 0, amp: 0.1, sy: 0.25, seed: i });
        G.xf(leaf, { x: lx + sx * (0.62 + rng() * 0.12), y: spring - 0.3 - rng() * 2.8, z: 0.3 + rng() * 0.3, ry: rng() * 6, rz: rng() });
        G.paint(leaf, i % 3 ? PALETTE.moss : PALETTE.grass); add('detail', leaf);
      }
    }
  }
  const n = 11;
  for (let i = 0; i < n; i++) {
    const th = ((i + 0.5) / n) * Math.PI;
    const key = i === (n - 1) / 2;
    const tw = 2 * Rm * Math.sin(Math.PI / (2 * n)) * 0.96;
    const rad = key ? 1.28 : 1.12;
    const b = G.roundedBox(key ? tw * 1.12 : tw, rad, key ? depth + 0.14 : depth, 0.05);
    G.taper(b, -rad / 2, rad / 2, Ri / Rm, 1, Ro / Rm, 1);
    G.xf(b, { x: Math.cos(th) * Rm, y: spring + Math.sin(th) * Rm, rz: th - Math.PI / 2 });
    weather(b, seed + 20 + i, { warm: key ? 0.9 : rng(), ao: 0, mossBase: 0, moss: 1.1 });
    G.bake(b, (x, y, z, nx, ny, nz, c) => { if (key) c.lerp(_t.set(0xd8cdb8), 0.35); });
    add('big', b);
  }
  // gold trim + glowing rune diamond on keystone, both faces
  add('small', gold(G.xf(G.roundedBox(0.2, 0.12, depth + 0.3, 0.03), { y: spring + Ro + 0.03 })));
  const diamond = [[0, 0.2], [0.11, 0], [0, -0.2], [-0.11, 0]];
  for (const sz of [-1, 1]) {
    add('glow', G.xf(G.extrude(diamond, 0.02, 0), { y: spring + Rm, z: sz * (depth / 2 + 0.09), ry: sz < 0 ? Math.PI : 0 }));
    add('small', gold(G.xf(G.torus(0.17, 0.018, 4, 4), { y: spring + Rm, z: sz * (depth / 2 + 0.085), rx: Math.PI / 2, rz: Math.PI / 4 })));
  }
  // hanging vines from the intrados
  if (d >= 1) {
    for (let i = 0; i < 4; i++) {
      const th = 0.5 + rng() * 2.1;
      const x = Math.cos(th) * (Ri - 0.02), y = spring + Math.sin(th) * (Ri - 0.02), z = (rng() - 0.5) * 0.7;
      const len = 0.7 + rng() * 1.2;
      const v = G.tube([[x, y, z], [x + 0.03, y - len * 0.4, z + 0.04], [x - 0.02, y - len, z]], 0.025, 0.006, 5, 5);
      G.paint(v, 0x3d6f35); add('detail', v);
    }
  }
  // chain + lantern (animated group created by caller)
  const pivotY = spring + Ri - 0.12;
  ctx.archLanterns.push({ p, pivotY });
}

function buildCoverWall(add, p, d, rng) {
  const seed = (p.variant || 0) * 11 + 70;
  const rows = [0.5, 0.48, 0.47];
  let y = 0;
  for (let r = 0; r < rows.length; r++) {
    let x = -p.hw;
    let k = 0;
    while (x < p.hw - 0.05) {
      let len = 0.75 + rng() * 0.6;
      if (x + len > p.hw - 0.35) len = p.hw - x;
      const cx = x + len / 2;
      let hh = rows[r];
      let tilt = 0;
      if (r === 2 && Math.abs(cx) > 1.05) { hh -= 0.12 + rng() * 0.3; tilt = (rng() - 0.5) * 0.18; }
      const inset = (rng() - 0.5) * 0.08;
      const b = G.roundedBox(len - 0.04, hh - 0.025, p.hd * 2 - 0.03 + inset, 0.06);
      G.xf(b, { x: cx, y: y + hh / 2, rz: tilt, ry: (rng() - 0.5) * 0.05 });
      add('big', weather(b, seed + r * 7 + k, { warm: rng() * 0.55, ao: 1.45, aoMin: 0.65, mossBase: 1.2, moss: 1.2 }));
      x += len; k++;
    }
    y += rows[r];
  }
  for (let i = 0; i < 4; i++) {
    const s = 0.1 + rng() * 0.16;
    const r = G.rock(s, { detail: 0, seed: i + seed, sy: 0.7 });
    const sx = i < 2 ? -1 : 1;
    G.xf(r, { x: sx * (p.hw + 0.1 + rng() * 0.45), y: s * 0.45, z: (rng() - 0.5) * 0.9, ry: rng() * 6 });
    add('small', weather(r, seed + i, { ao: 0.3 }));
  }
  const diamond = [[0, 0.17], [0.1, 0], [0, -0.17], [-0.1, 0]];
  for (const sz of [-1, 1]) add('glow', G.xf(G.extrude(diamond, 0.015, 0), { x: sz * 0.15, y: 0.78, z: sz * (p.hd + 0.005), ry: sz < 0 ? Math.PI : 0 }));
  if (d >= 1) {
    for (let i = 0; i < 6; i++) {
      const tuft = G.cone(0.05, 0.12 + rng() * 0.08, 5);
      G.xf(tuft, { x: (rng() - 0.5) * p.hw * 1.8, y: 1.38 + rng() * 0.05, z: (rng() - 0.5) * 0.6, rz: (rng() - 0.5) * 0.5 });
      G.paint(tuft, PALETTE.grass); add('detail', tuft);
    }
  }
}

function buildBrazier(add, p, d, rng, ctx) {
  const seed = (p.variant || 0) * 5 + 90;
  const sg = d >= 1 ? 14 : 8;
  const base = G.revolve([[0, 0], [0.78, 0, 1], [0.8, 0.08], [0.72, 0.22, 1], [0.58, 0.3], [0.2, 0.34], [0, 0.34]], sg);
  add('big', weather(base, seed, { ao: 0.3, mossBase: 1 }));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.4;
    const leg = G.roundedBox(0.2, 1, 0.2, 0.04);
    G.xf(leg, { y: 0.5 });
    G.taper(leg, 0, 1, 1.25, 1.25, 0.85, 0.85);
    const lp = leg.attributes.position;
    for (let v = 0; v < lp.count; v++) lp.setZ(v, lp.getZ(v) - 0.24 * lp.getY(v));
    G.xf(leg, { sy: 0.82, ry: a, x: Math.sin(a) * 0.5, z: Math.cos(a) * 0.5, y: 0.3 });
    add('big', weather(leg, seed + i, { ao: 0.9, mossBase: 0.3, moss: 0.4 }));
  }
  const bowl = G.revolve([[0, 0.8], [0.28, 0.82], [0.46, 0.95], [0.6, 1.15], [0.64, 1.25, 1], [0.56, 1.25], [0.5, 1.12], [0.3, 0.98], [0, 0.95]], sg);
  add('big', weather(bowl, seed + 4, { ao: 1.1, aoMin: 0.55, mossBase: 0, moss: 0.2, warm: 0.7 }));
  add('small', gold(G.xf(G.torus(0.62, 0.035, sg, 5), { y: 1.2 })));
  add('small', gold(G.xf(G.torus(0.34, 0.03, sg, 5), { y: 0.88 })));
  const core = G.revolve([[0, 1.1], [0.5, 1.1], [0.44, 1.25], [0.28, 1.38], [0, 1.42]], 10);
  add('lava', core);
  ctx.flames.push({ x: p.x, z: p.z, rot: p.rot, y: 1.32, seed });
  ctx.brazierTops.push({ x: p.x, y: 1.35, z: p.z });
}

function buildStatue(add, p, d, rng, ctx) {
  const seed = (p.variant || 0) * 9 + 120;
  const sg = d >= 1 ? 20 : 10;
  add('big', weather(G.xf(G.roundedBox(2.0, 0.45, 2.0, 0.08), { y: 0.225 }), seed, { ao: 0.6, mossBase: 1.4 }));
  add('big', weather(G.xf(G.roundedBox(1.55, 0.8, 1.55, 0.07), { y: 0.85 }), seed + 1, { ao: 1.2, aoMin: 0.7 }));
  add('big', weather(G.xf(G.roundedBox(1.72, 0.18, 1.72, 0.05), { y: 1.34 }), seed + 2, { ao: 0, mossBase: 0 }));
  add('small', gold(G.xf(G.roundedBox(0.7, 0.2, 0.04, 0.015), { y: 0.85, z: 0.79 })));
  add('glow', G.xf(G.extrude([[0, 0.07], [0.06, 0], [0, -0.07], [-0.06, 0]], 0.01, 0), { y: 0.85, z: 0.81 }));
  const robe = G.revolve([[0, 1.43], [0.64, 1.43, 1], [0.66, 1.6], [0.56, 2.1], [0.44, 2.7], [0.42, 3.15], [0.5, 3.45], [0.4, 3.7], [0.18, 3.78], [0, 3.8]], sg, (th, y, r) => r * (1 + 0.075 * Math.cos(th * 6 + y * 1.3) * smoothstep(1.5, 2.2, y) * (1 - smoothstep(3.0, 3.6, y))));
  weather(robe, seed + 3, { ao: 2.2, aoMin: 0.7, mossBase: 0.8, thr: 0.45 });
  G.bake(robe, (x, y, z, nx, ny, nz, c) => { if (y > 3.3 && y < 3.55) c.lerp(_t.set(GOLD), 0.3); });
  add('big', robe);
  const hood = G.revolve([[0.14, 3.72], [0.3, 3.86], [0.36, 4.12], [0.31, 4.38], [0.17, 4.58], [0, 4.66]], 12);
  G.bendX(hood, 4.1, 0, -0.55);
  add('big', weather(hood, seed + 4, { ao: 0, mossBase: 0, moss: 1.3, warm: 0.6, thr: 0.4 }));
  add('small', G.paint(G.xf(G.sphere(0.2, 10, 8), { y: 4.08, z: 0.2, sy: 1.15, sx: 0.95 }), 0x120e24));
  for (const sx of [-1, 1]) add('glow', G.xf(G.roundedBox(0.07, 0.022, 0.02, 0.008), { x: sx * 0.085, y: 4.08, z: 0.385, rz: sx * 0.12 }));
  for (const sx of [-1, 1]) {
    const arm = G.tube([[sx * 0.44, 3.45, 0], [sx * 0.52, 3.1, 0.3], [sx * 0.26, 2.95, 0.66]], 0.14, 0.1, 8, 6);
    add('big', weather(arm, seed + 7 + sx, { ao: 0, mossBase: 0, moss: 1, warm: 0.4 }));
    const sleeve = G.cyl(0.1, 0.19, 0.3, 8); G.xf(sleeve, { x: sx * 0.26, y: 2.98, z: 0.66, rx: -Math.PI / 2 - 0.1 });
    add('big', weather(sleeve, seed + 9, { ao: 0, mossBase: 0, moss: 0.4 }));
    add('big', weather(G.xf(G.sphere(0.09, 8, 6), { x: sx * 0.22, y: 2.95, z: 0.78 }), seed + 11, { ao: 0, mossBase: 0 }));
  }
  const crystal = G.merge([G.xf(G.shard(0.2, 0.5, 6, 0.5), { y: 0.0 }), G.xf(G.shard(0.2, 0.5, 6, 0.5), { y: 0.0, rx: Math.PI })]);
  G.xf(crystal, { y: 3.0, z: 0.86, sy: 1.05 });
  add(p.variant % 2 ? 'crystalP' : 'crystalC', crystal);
  add('glow', G.xf(G.torus(0.34, 0.012, 20, 4), { y: 3.0, z: 0.86, rx: Math.PI / 2 }));
  if (d >= 1) {
    const v = G.tube([[0.4, 3.55, -0.1], [0.5, 3.0, -0.12], [0.46, 2.3, -0.1], [0.5, 1.7, 0]], 0.035, 0.012, 5, 8);
    G.paint(v, 0x3d6f35); add('detail', v);
    for (let i = 0; i < 6; i++) {
      const leaf = G.rock(0.08, { detail: 0, amp: 0.1, sy: 0.25, seed: i });
      G.xf(leaf, { x: 0.45 + rng() * 0.1, y: 1.8 + rng() * 1.6, z: -0.1 + rng() * 0.1, ry: rng() * 6 }); G.paint(leaf, PALETTE.moss); add('detail', leaf);
    }
  }
  ctx.crystals.push({ x: p.x, z: p.z, rot: p.rot, lx: 0, ly: 3.0, lz: 0.86, color: p.variant % 2 ? PALETTE.crystalPink : PALETTE.crystal });
}

function buildLanternPost(add, p, d, rng, ctx) {
  const seed = (p.variant || 0) * 3 + 160;
  add('big', weather(G.xf(G.roundedBox(0.62, 0.3, 0.62, 0.06), { y: 0.15 }), seed, { ao: 0.4 }));
  const post = G.revolve([[0, 0.3], [0.16, 0.3, 1], [0.14, 0.5], [0.12, 1.6], [0.11, 2.95], [0, 2.96]], 8, (th, y, r) => r * (1 + 0.05 * Math.sin(y * 3 + th * 2)));
  paintWood(post, seed, 0.4); G.shadeY(post, 0.3, 1.2, 0.6, 1);
  add('small', post);
  for (const y of [0.75, 1.5, 2.55]) add('small', iron(G.xf(G.torus(0.145, 0.025, 8, 4), { y })));
  add('small', gold(G.xf(G.sphere(0.085, 8, 6), { y: 3.0 })));
  const arm = G.tube([[0, 2.75, 0.04], [0, 3.02, 0.22], [0, 2.98, 0.6]], 0.05, 0.035, 5, 6);
  add('small', paintWood(arm, seed + 1, 0.3));
  add('small', iron(G.tube([[0, 2.2, 0.1], [0, 2.7, 0.35], [0, 2.92, 0.5]], 0.03, 0.022, 4, 4)));
  const lx = 0, ly = 2.97, lz = 0.62;
  const { cage, glass } = ctx.lantern;
  add('small', G.xf(cage.clone(), { x: lx, y: ly, z: lz }));
  add('glowW', G.xf(glass.clone(), { x: lx, y: ly, z: lz }));
  ctx.lanternSpots.push({ x: p.x, z: p.z, rot: p.rot, lx, ly: ly - 0.32, lz });
}

function buildCrystal(add, p, d, rng, ctx) {
  const seed = (p.variant || 0) * 17 + 200;
  const pink = !!p.pink;
  const bucket = pink ? 'crystalP' : 'crystalC';
  const base = G.rock(0.75, { detail: 1, amp: 0.3, seed, sy: 0.45 });
  G.xf(base, { y: 0.1 });
  weather(base, seed, { ao: 0.5, warm: 0.2, mossBase: 0.6 });
  add('small', base);
  const n = d >= 1 ? 7 : 4;
  for (let i = 0; i < n; i++) {
    const main = i === 0;
    const a = (i / n) * TAU + rng();
    const rr = main ? 0 : 0.28 + rng() * 0.22;
    const h = main ? 2.0 : 0.7 + rng() * 0.9;
    const s = G.shard(main ? 0.2 : 0.12 + rng() * 0.06, h, 6, 0.3);
    const lean = main ? 0.08 : 0.3 + rng() * 0.3;
    G.xf(s, { x: Math.sin(a) * rr, y: 0.12, z: Math.cos(a) * rr, rz: Math.cos(a) * lean, rx: -Math.sin(a) * lean });
    add(bucket, s);
  }
  ctx.crystals.push({ x: p.x, z: p.z, rot: p.rot, lx: 0, ly: 1.0, lz: 0, s: p.scale, color: pink ? PALETTE.crystalPink : PALETTE.crystal });
}

function buildStairs(add, p, d, rng, ctx) {
  const seed = (p.variant || 0) * 19 + 240;
  const steps = d >= 1 ? 8 : 6;
  const z0 = ARENA.ISLAND_RADIUS - 24.2; // local z of the island edge
  const depthStep = 0.66, drop = 0.46;
  for (let k = 0; k < steps; k++) {
    const top = -drop * (k + 1);
    const b = G.roundedBox(2.7 - k * 0.015, 0.95, depthStep + 0.05, 0.06);
    G.xf(b, { x: (rng() - 0.5) * 0.03, y: top - 0.475 + 0.04, z: z0 + depthStep * (k + 0.5), ry: (rng() - 0.5) * 0.03 });
    add('big', weather(b, seed + k, { warm: rng() * 0.6, ao: 0, mossBase: 0, moss: 0.7, thr: 0.58 }));
  }
  const len = steps * depthStep + 0.4;
  const slope = Math.atan2(drop, depthStep);
  for (const sx of [-1, 1]) {
    const b = G.roundedBox(0.3, 1.5, len / Math.cos(slope), 0.07);
    G.xf(b, { x: sx * 1.45, y: -drop * steps * 0.5 + 0.1, z: z0 + len * 0.5 - 0.1, rx: slope });
    add('big', weather(b, seed + 30 + sx, { ao: 0, mossBase: 0, moss: 1.2 }));
  }
  const endZ = z0 + steps * depthStep + 1.7, endY = -drop * steps;
  ctx.floatRocksFor.push({ x: p.x, z: p.z, rot: p.rot, lx: 0, ly: endY, lz: endZ, R: 2.5, seed });
}

// ------------------------------------------------------------------------------------------------
// Floor, island underside, rim, floating rocks, grass
// ------------------------------------------------------------------------------------------------
// Flagstone floor: polar rings of tiles; each tile = inset top grid + bevel strip. Colours (moss, wear, contact AO,
// gold/indigo inlay around the rune circle) are baked per vertex.
const RGB = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
function buildFloor(d, occluders) {
  const rng = G.makeRng(DECOR_SEED + 5);
  const rings = d >= 1
    ? [0, 1.7, 3.2, 4.2, 5.9, 7.6, 9.3, 11.0, 12.7, 14.4, 16.1, 17.8, 19.5, 21.2, 22.9, 24.4, 26]
    : [0, 3.2, 4.2, 7.6, 11.0, 14.4, 17.8, 21.2, 24.4, 26];
  const grid = d >= 2 ? 3 : d >= 1 ? 2 : 1;
  const W = grid + 1;
  const gap = 0.045, bevel = 0.07, drop = 0.06;
  const pos = [], col = [];
  const cStone = RGB(0x7a82ab), cWarm = RGB(0xb3a28f), cDark = RGB(PALETTE.stoneDark), cMoss = RGB(0x5f8f50), cMossD = RGB(0x38603c);
  const cIndigo = RGB(0x3d3a7a), cGold = RGB(GOLD), cEdge = RGB(0x2c2845);
  const occ = occluders.map((o) => ({ x: o.x, z: o.z, r: o.r, r2: o.r * o.r, k: o.k }));
  const out = [0, 0, 0];

  const colorAt = (x, z, br, bg, bb, edge, inlay) => {
    const r = Math.sqrt(x * x + z * z);
    const n = G.noise3(x * 0.7, 0.3, z * 0.7, 3);
    let cr = br * (0.86 + n * 0.3), cg = bg * (0.86 + n * 0.3), cb = bb * (0.86 + n * 0.3);
    let ao = 0;
    for (let i = 0; i < occ.length; i++) {
      const o = occ[i], dx = x - o.x, dz = z - o.z, d2 = dx * dx + dz * dz;
      if (d2 < o.r2) { const a = (1 - Math.sqrt(d2) / o.r) * o.k; if (a > ao) ao = a; }
    }
    if (!inlay) {
      const mm = (G.noise3(x * 0.32 + 17, 1.1, z * 0.32, 9) * 0.65 + G.noise3(x * 0.9, 1.1, z * 0.9, 10) * 0.35) + smoothstep(20.5, 25.5, r) * 0.2 + ao * 0.2 + edge * 0.08;
      const mk = smoothstep(0.6, 0.74, mm) * 0.7;
      if (mk > 0) {
        const t = G.noise3(x * 1.7, 0.2, z * 1.7, 4);
        cr = lerp(cr, lerp(cMossD[0], cMoss[0], t), mk); cg = lerp(cg, lerp(cMossD[1], cMoss[1], t), mk); cb = lerp(cb, lerp(cMossD[2], cMoss[2], t), mk);
      }
    } else { cr = lerp(cr, cIndigo[0], 0.8); cg = lerp(cg, cIndigo[1], 0.8); cb = lerp(cb, cIndigo[2], 0.8); }
    const ak = 1 - ao * 0.5;
    cr *= ak; cg *= ak; cb *= ak;
    if (edge > 0) { const e = edge * 0.55; cr = lerp(cr, cEdge[0], e); cg = lerp(cg, cEdge[1], e); cb = lerp(cb, cEdge[2], e); }
    out[0] = cr; out[1] = cg; out[2] = cb;
  };

  const LV = new Float32Array((W * W + W * 4) * 3), LC = new Float32Array((W * W + W * 4) * 3);
  const emit = (a, b, c) => {
    for (const i of [a, b, c]) { pos.push(LV[i * 3], LV[i * 3 + 1], LV[i * 3 + 2]); col.push(LC[i * 3], LC[i * 3 + 1], LC[i * 3 + 2]); }
  };
  const setV = (i, x, y, z, c0, c1, c2) => { LV[i * 3] = x; LV[i * 3 + 1] = y; LV[i * 3 + 2] = z; LC[i * 3] = c0; LC[i * 3 + 1] = c1; LC[i * 3 + 2] = c2; };
  const seq = [];
  for (let iu = 0; iu < grid; iu++) seq.push([iu, 0]);
  for (let iv = 0; iv < grid; iv++) seq.push([grid, iv]);
  for (let iu = grid; iu > 0; iu--) seq.push([iu, grid]);
  for (let iv = grid; iv > 0; iv--) seq.push([0, iv]);

  for (let ri = 0; ri < rings.length - 1; ri++) {
    const r0 = rings[ri], r1 = rings[ri + 1], rm = (r0 + r1) / 2;
    const isCenter = r0 === 0;
    const n = isCenter ? 6 : Math.max(5, Math.round((TAU * rm) / (d >= 1 ? 1.65 : 2.6)));
    const ws = [];
    let sum = 0;
    for (let i = 0; i < n; i++) { const w = 0.8 + rng() * 0.45; ws.push(w); sum += w; }
    let a = rng() * TAU;
    const inlay = r1 <= 4.2 + 1e-6;
    const outer = ri === rings.length - 2;
    for (let i = 0; i < n; i++) {
      const a0 = a, a1 = a + (ws[i] / sum) * TAU;
      a = a1;
      const th = 0.004 + rng() * 0.012;
      const wm = rng();
      let sr = lerp(cStone[0], cWarm[0], wm * 0.55), sg = lerp(cStone[1], cWarm[1], wm * 0.55), sb = lerp(cStone[2], cWarm[2], wm * 0.55);
      if (rng() < 0.18) { sr = lerp(sr, cDark[0], 0.25); sg = lerp(sg, cDark[1], 0.25); sb = lerp(sb, cDark[2], 0.25); }
      const rr0 = r0 + (isCenter ? 0 : gap * 0.5), rr1 = r1 - gap * 0.5;
      const ca0 = a0 + (isCenter ? 0 : gap / (2 * Math.max(rr0, 0.5))), ca1 = a1 - gap / (2 * rr1);
      const ir0 = isCenter ? 0 : rr0 + bevel, ir1 = rr1 - bevel;
      const ia0 = ca0 + (isCenter ? 0 : bevel / Math.max(ir0, 0.5)), ia1 = ca1 - bevel / ir1;
      for (let iv = 0; iv <= grid; iv++) for (let iu = 0; iu <= grid; iu++) {
        const rad = lerp(ir0, ir1, iv / grid), ang = lerp(ia0, ia1, iu / grid);
        const x = Math.sin(ang) * rad, z = Math.cos(ang) * rad;
        colorAt(x, z, sr, sg, sb, 0, inlay);
        setV(iv * W + iu, x, th, z, out[0], out[1], out[2]);
      }
      for (let iv = 0; iv < grid; iv++) for (let iu = 0; iu < grid; iu++) {
        const i00 = iv * W + iu, i10 = i00 + 1, i01 = i00 + W, i11 = i01 + 1;
        emit(i00, i01, i11); emit(i00, i11, i10);
      }
      const base = W * W;
      for (let s = 0; s < seq.length; s++) {
        const rad = lerp(rr0, rr1, seq[s][1] / grid), ang = lerp(ca0, ca1, seq[s][0] / grid);
        const x = Math.sin(ang) * rad, z = Math.cos(ang) * rad;
        colorAt(x, z, sr, sg, sb, 1, inlay);
        if (inlay) { setV(base + s, x, th - drop, z, cGold[0] * 0.85, cGold[1] * 0.85, cGold[2] * 0.85); } else setV(base + s, x, th - drop, z, out[0], out[1], out[2]);
      }
      for (let s = 0; s < seq.length; s++) {
        const s2 = (s + 1) % seq.length;
        const iA = seq[s][1] * W + seq[s][0], iB = seq[s2][1] * W + seq[s2][0];
        emit(iA, iB, base + s2); emit(iA, base + s2, base + s);
      }
      if (outer) {
        const t0 = [Math.sin(ca0) * rr1, th - drop, Math.cos(ca0) * rr1], t1 = [Math.sin(ca1) * rr1, th - drop, Math.cos(ca1) * rr1];
        const mossy = rng() < 0.55;
        const tc = mossy ? [lerp(sr * 0.65, cMoss[0], 0.55), lerp(sg * 0.65, cMoss[1], 0.55), lerp(sb * 0.65, cMoss[2], 0.55)] : [sr * 0.65, sg * 0.65, sb * 0.65];
        const mc = [0.07, 0.065, 0.1], bc = [0.04, 0.035, 0.07];
        const quadWall = (ya, yb, sa, sb2, ca, cb) => {
          const pA0 = [t0[0] * sa, ya, t0[2] * sa], pA1 = [t1[0] * sa, ya, t1[2] * sa], pB0 = [t0[0] * sb2, yb, t0[2] * sb2], pB1 = [t1[0] * sb2, yb, t1[2] * sb2];
          for (const [p0, p1, p2, c0, c1, c2] of [[pA0, pB0, pB1, ca, cb, cb], [pA0, pB1, pA1, ca, cb, ca]]) {
            pos.push(...p0, ...p1, ...p2); col.push(...c0, ...c1, ...c2);
          }
        };
        quadWall(th - drop, -0.4, 1, 1.006, tc, mc);
        quadWall(-0.4, -0.9, 1.006, 1.012, mc, bc);
      }
      if (!isCenter && d >= 1 && rng() < 0.07) {
        let px = Math.sin(lerp(ca0, ca1, 0.5)) * lerp(rr0, rr1, 0.3), pz = Math.cos(lerp(ca0, ca1, 0.5)) * lerp(rr0, rr1, 0.3);
        const dir0 = rng() * TAU;
        const cc = [0.05, 0.04, 0.09];
        for (let s = 0; s < 4; s++) {
          const dir = dir0 + (rng() - 0.5) * 1.1;
          const nx = px + Math.sin(dir) * 0.3, nz = pz + Math.cos(dir) * 0.3;
          const hw = 0.018 * (1 - s * 0.2), ox = Math.cos(dir) * hw, oz = -Math.sin(dir) * hw, y = th + 0.006;
          pos.push(px - ox, y, pz - oz, nx - ox, y, nz - oz, nx + ox, y, nz + oz, px - ox, y, pz - oz, nx + ox, y, nz + oz, px + ox, y, pz + oz);
          for (let k = 0; k < 6; k++) col.push(cc[0], cc[1], cc[2]);
          px = nx; pz = nz;
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  const mort = G.xf(G.disc(ARENA.ISLAND_RADIUS + 0.02, 40), { y: -0.16 });
  G.paint(mort, 0x2a2644);
  return G.merge([g, mort]);
}

function surfaceRadius(prof, y) {
  for (let i = 0; i < prof.length - 1; i++) {
    const a = prof[i], b = prof[i + 1];
    if (y <= a[1] && y >= b[1]) return lerp(a[0], b[0], (a[1] - y) / (a[1] - b[1] || 1));
  }
  return 0;
}

function buildUnderside(d, add) {
  const rng = G.makeRng(DECOR_SEED + 11);
  const prof = [[26.0, -0.85], [26.5, -1.7], [25.2, -3.2], [22.8, -5.2], [19.4, -7.8], [15.8, -10.8], [12.2, -14.0], [8.8, -17.4], [5.6, -20.8], [2.8, -24.2], [0, -27.5]];
  const segs = d >= 2 ? 48 : d >= 1 ? 36 : 22;
  const rings = prof.map((p) => [p[0], p[1]]);
  const g = G.prep(G.revolve(rings, segs, (th, y, r) => {
    const n = G.fbm3(Math.sin(th) * 1.6 + 3, y * 0.16, Math.cos(th) * 1.6, 21, 3);
    const lump = G.noise3(Math.sin(th) * 4, y * 0.5, Math.cos(th) * 4, 5);
    return r * lerp(1, 0.82 + n * 0.42 + (lump - 0.5) * 0.12, smoothstep(-0.9, -3.8, y));
  }), true);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y < -1.0) p.setY(i, y + (G.fbm3(p.getX(i) * 0.3, y * 0.3, p.getZ(i) * 0.3, 8, 2) - 0.5) * 1.5);
  }
  g.computeVertexNormals();
  const cEarth = new THREE.Color(PALETTE.earth), cStone = new THREE.Color(0x5b4f78), cDeep = new THREE.Color(0x2b2650), cBot = new THREE.Color(0x201c3e), cWarm = new THREE.Color(0x7a5a56);
  G.bake(g, (x, y, z, nx, ny, nz, c) => {
    const band = G.fbm3(x * 0.05, y * 0.35, z * 0.05, 31, 2);
    c.copy(cStone).lerp(cWarm, smoothstep(0.45, 0.7, band) * 0.6);
    c.lerp(cDeep, smoothstep(-4, -16, y));
    c.lerp(cBot, smoothstep(-16, -27, y) * 0.8);
    c.lerp(cEarth, smoothstep(-2.2, -0.9, y) * 0.8);
    const drip = G.fbm3(x * 0.9, y * 0.6, z * 0.9, 12, 2);
    c.lerp(SC.mossDark, smoothstep(-2.4, -1.0, y) * smoothstep(0.42, 0.62, drip) * 0.9);
    c.multiplyScalar(0.8 + 0.4 * smoothstep(-1, 1, ny));
  });
  G.faceJitter(g, 0.1, 5);
  add('under', g);
  // big lumps for a chunky silhouette
  const lumps = d >= 1 ? 22 : 10;
  for (let i = 0; i < lumps; i++) {
    const y = -2.5 - rng() * 18;
    const th = rng() * TAU;
    const r = surfaceRadius(prof, y) * 0.95;
    const s = 1.4 + rng() * 2.2 * (1 + y * 0.03);
    const lump = G.rock(s, { detail: 1, amp: 0.3, seed: i + 100, sy: 0.9 });
    G.xf(lump, { x: Math.sin(th) * r, y, z: Math.cos(th) * r });
    G.bake(lump, (x, yy, z, nx, ny, nz, c) => {
      c.copy(cStone).lerp(cWarm, G.noise3(x * 0.2, yy * 0.2, z * 0.2, 4) * 0.5);
      c.lerp(cDeep, smoothstep(-4, -16, y)); c.lerp(cBot, smoothstep(-16, -27, y) * 0.7);
      c.multiplyScalar(0.78 + 0.3 * smoothstep(-1, 1, ny));
    });
    G.faceJitter(lump, 0.1, i);
    add('under', lump);
  }
  // hanging roots
  const roots = d >= 1 ? 18 : 6;
  for (let i = 0; i < roots; i++) {
    const th = rng() * TAU;
    const y = -1.5 - rng() * 3.5;
    const r = surfaceRadius(prof, y) * 0.99;
    const len = 2.5 + rng() * 4.5;
    const sx = Math.sin(th), sz = Math.cos(th);
    const pts = [];
    for (let k = 0; k < 4; k++) {
      const t = k / 3;
      pts.push([sx * (r + t * 0.9) + Math.sin(k * 2 + i) * 0.25, y - t * len, sz * (r + t * 0.9) + Math.cos(k * 1.7 + i) * 0.25]);
    }
    const root = G.tube(pts, 0.11, 0.012, 5, 7);
    G.bake(root, (x, yy, z, nx, ny, nz, c) => { c.set(0x4a3326).lerp(_t.set(0x7a5a3a), smoothstep(y, y - len, yy)); });
    add('under', root);
    if (d >= 1) {
      for (let k = 0; k < 3; k++) {
        const t = 0.25 + k * 0.25;
        const leaf = G.rock(0.09, { detail: 0, amp: 0.1, sy: 0.25, seed: k });
        G.xf(leaf, { x: sx * (r + t * 0.9), y: y - t * len, z: sz * (r + t * 0.9), ry: rng() * 6, rz: rng() });
        G.paint(leaf, PALETTE.moss); add('under', leaf);
      }
    }
  }
  // glowing crystal veins poking out of the rock
  const veins = d >= 1 ? 16 : 8;
  const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), q = new THREE.Quaternion();
  for (let i = 0; i < veins; i++) {
    const y = -3 - rng() * 21;
    const th = rng() * TAU;
    const r = surfaceRadius(prof, y) * 0.9;
    const pink = rng() < 0.3;
    const cnt = 3 + Math.floor(rng() * 3);
    const bx = Math.sin(th) * r, bz = Math.cos(th) * r;
    for (let k = 0; k < cnt; k++) {
      dir.set(Math.sin(th) * (0.8 + rng() * 0.3) + (rng() - 0.5) * 0.7, -0.25 + (rng() - 0.5) * 0.7, Math.cos(th) * (0.8 + rng() * 0.3) + (rng() - 0.5) * 0.7).normalize();
      q.setFromUnitVectors(up, dir);
      const s = G.shard(0.14 + rng() * 0.12, 0.8 + rng() * 1.5 * (1 + (-y) * 0.03), 6, 0.3);
      s.applyQuaternion(q);
      G.xf(s, { x: bx + (rng() - 0.5) * 0.8, y: y + (rng() - 0.5) * 0.8, z: bz + (rng() - 0.5) * 0.8 });
      add(pink ? 'crystalP' : 'crystalC', s);
    }
  }
}

function buildRim(add, d, rng) {
  const slots = 36, R = 25.3;
  const L = (TAU * R) / slots;
  const exists = [];
  const broken = [];
  for (let i = 0; i < slots; i++) {
    const a = ((i + 0.5) / slots) * TAU;
    const card = Math.abs(((a + Math.PI / 4) % (Math.PI / 2)) - Math.PI / 4); // distance to nearest cardinal
    const nearStair = card < 0.17;
    exists.push(!nearStair && rng() > 0.26);
    broken.push(rng() < 0.4);
  }
  for (let i = 0; i < slots; i++) {
    if (!exists[i]) continue;
    const a = (i / slots) * TAU;
    const seed = 300 + i;
    const hh = broken[i] ? 0.45 + rng() * 0.25 : 0.95;
    const x = Math.sin(a) * R, z = Math.cos(a) * R;
    const post = G.roundedBox(0.36, hh, 0.36, 0.06);
    G.xf(post, { y: hh / 2, rz: broken[i] ? (rng() - 0.5) * 0.12 : 0 });
    weather(post, seed, { ao: 0.9, mossBase: 1.3, moss: 1.4 });
    G.xf(post, { x, z, ry: a });
    add('big', post);
    if (!broken[i]) {
      const cap = G.roundedBox(0.46, 0.12, 0.46, 0.04); G.xf(cap, { y: hh + 0.04 });
      weather(cap, seed + 1, { ao: 0, mossBase: 0, moss: 1.2 }); G.xf(cap, { x, z, ry: a });
      add('big', cap);
    }
    const nxt = (i + 1) % slots;
    if (exists[nxt] && !broken[i] && !broken[nxt]) {
      const am = ((i + 0.5) / slots) * TAU;
      const cx = Math.sin(am) * R * 0.998, cz = Math.cos(am) * R * 0.998;
      const rail = G.roundedBox(L * 0.93, 0.14, 0.2, 0.04); G.xf(rail, { y: 0.78 });
      weather(rail, seed + 2, { ao: 0, mossBase: 0, moss: 1.2 }); G.xf(rail, { x: cx, z: cz, ry: am });
      add('big', rail);
      if (d >= 1) {
        for (let k = 1; k <= 3; k++) {
          const bal = G.revolve([[0, 0], [0.08, 0, 1], [0.1, 0.12], [0.07, 0.3], [0.09, 0.5], [0.06, 0.62, 1], [0, 0.62]], 8);
          G.xf(bal, { x: (k / 4 - 0.5) * L * 0.9, y: 0.1 });
          weather(bal, seed + 5 + k, { ao: 0.5, mossBase: 0.6, moss: 0.5 });
          G.xf(bal, { x: cx, z: cz, ry: am });
          add('detail', bal);
        }
      }
    }
  }
}

function floatRockGeo(R, seed, { flatTop = false, palette = 0 } = {}) {
  const g = new THREE.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = G.fbm3(x * 1.5 + seed, y * 1.5, z * 1.5, seed, 3);
    const k = 0.8 + n * 0.46;
    if (y > 0) { y = flatTop ? y * 0.02 : y * 0.1 + (n - 0.5) * 0.05; }
    else {
      const t = -y;
      const n2 = G.noise3(x * 3.2 + seed, 1.3, z * 3.2, seed + 3);
      y = -t * 1.7 * (0.75 + n * 0.3 + n2 * 0.55 * smoothstep(0.25, 0.9, t));
      const taper = 1 - Math.pow(t, 0.9) * 0.82;
      x *= taper; z *= taper;
    }
    p.setXYZ(i, x * k * R, y * R * (y > 0 ? 1 : 0.9 + n * 0.2), z * k * R);
  }
  g.computeVertexNormals();
  const pg = G.prep(g);
  const top = [new THREE.Color(0x5f9f58), new THREE.Color(0xb86aa0), new THREE.Color(0x8fae52)][palette % 3];
  const dirt = new THREE.Color(0x8a6050), rockC = new THREE.Color(0x8a80b8), deep = new THREE.Color(0x4a4488);
  G.bake(pg, (x, y, z, nx, ny, nz, c) => {
    const t = clamp(-y / (R * 1.5), 0, 1);
    c.copy(rockC).lerp(deep, t * 0.9);
    c.lerp(dirt, smoothstep(0.55, 0.0, t + ny * 0.25) * 0.5 * (1 - t));
    const mossK = smoothstep(0.1, 0.55, ny + (G.fbm3(x * 0.8, y * 0.8, z * 0.8, seed, 2) - 0.5) * 0.4) * (1 - t);
    _t.copy(top).lerp(_t2.set(0x9ad060), G.noise3(x * 0.6, 0, z * 0.6, seed) * 0.6);
    c.lerp(_t, mossK);
    c.multiplyScalar(1.05 + 0.3 * smoothstep(-1, 1, ny));
    if (ny < 0) c.lerp(_t.set(0xb888b8), 0.25 * -ny);
  });
  G.faceJitter(pg, 0.12, seed);
  return pg;
}

function buildTree(add, x, y, z, s, kind, rng) {
  const trunk = G.tube([[x, y, z], [x + 0.05 * s, y + 0.5 * s, z], [x - 0.04 * s, y + 1.0 * s, z + 0.03 * s]], 0.09 * s, 0.05 * s, 5, 5);
  G.paint(trunk, 0x5a3a2c); G.shadeY(trunk, y, y + s, 0.7, 1.1);
  add('float', trunk);
  const pal = [[0x3f8a4c, 0x92cc5a], [0xd86a9c, 0xffc0dc], [0xc2702a, 0xf4b64a]][kind % 3];
  for (let i = 0; i < 3; i++) {
    const b = G.rock(0.45 * s * (1 - i * 0.12), { detail: 1, amp: 0.18, seed: i + kind, sy: 0.82 });
    G.xf(b, { x: x + (rng() - 0.5) * 0.35 * s, y: y + (1.1 + i * 0.28) * s, z: z + (rng() - 0.5) * 0.35 * s });
    G.gradY(b, y + 0.7 * s, y + 1.9 * s, pal[0], pal[1]);
    G.noiseTint(b, 2, 0.25, kind);
    G.faceJitter(b, 0.08, i);
    add('float', b);
  }
}

function buildFloating(add, d, avoid, rng, ctx) {
  const count = d >= 1 ? 14 : 9;
  const rocks = [];
  let tries = 0;
  while (rocks.length < count && tries++ < 200) {
    const a = rng() * TAU;
    const dist = 34 + rng() * 32;
    const y = -9 + rng() * 34;
    const R = 1.4 + rng() * 3.8;
    const card = Math.abs(((a + Math.PI / 4) % (Math.PI / 2)) - Math.PI / 4);
    if (card < 0.22 && dist < 41 && y < 3 && y > -10) continue;
    if (rocks.some((r) => Math.hypot(r.x - Math.sin(a) * dist, r.z - Math.cos(a) * dist, (r.y - y) * 1.2) < r.R + R + 4)) continue;
    rocks.push({ x: Math.sin(a) * dist, z: Math.cos(a) * dist, y, R, i: rocks.length });
  }
  ctx.floating = rocks;
  rocks.forEach((rk, i) => {
    const g = floatRockGeo(rk.R, i * 5 + 3, { palette: i });
    G.xf(g, { x: rk.x, y: rk.y, z: rk.z, ry: rng() * 6 });
    add(i % 2 ? 'floatB' : 'floatA', g);
    const addA = (name, geo) => add(i % 2 ? 'floatB' : 'floatA', geo);
    const topY = rk.y + 0.05 * rk.R;
    if (rk.R > 2.2 && rng() < 0.75) buildTree(addA, rk.x + (rng() - 0.5) * rk.R * 0.4, topY, rk.z + (rng() - 0.5) * rk.R * 0.4, 0.8 + rng() * 0.9, i, rng);
    if (rk.R > 3 && i % 3 === 0 && d >= 1) {
      const mini = (bucket, geo) => { if (bucket === 'glow') geo.dispose(); else addA(bucket, G.xf(geo, { x: rk.x + 0.6, y: topY, z: rk.z - 0.4, s: 1 })); };
      buildPillar(mini, { kind: 'brokenPillar', h: 2.4, variant: i }, 0, G.makeRng(i + 7));
    }
    if (rk.R > 2 && i % 2 === 0) {
      for (let k = 0; k < 3; k++) {
        const s = G.shard(0.07 + rng() * 0.05, 0.4 + rng() * 0.5, 6, 0.3);
        const a = rng() * TAU, rr = rk.R * 0.3 * rng();
        G.xf(s, { x: rk.x + Math.sin(a) * rr, y: topY, z: rk.z + Math.cos(a) * rr, rz: (rng() - 0.5) * 0.5 });
        G.paint(s, i % 4 === 0 ? 0xffb0e8 : 0x9fe8ff); add(i % 2 ? 'floatBg' : 'floatAg', s);
      }
    }
    // underside crystal
    if (i % 3 === 1) {
      const s = G.shard(0.15, 1.2, 6, 0.3); G.xf(s, { x: rk.x, y: rk.y - rk.R * 1.3, z: rk.z, rx: Math.PI });
      G.paint(s, 0x9fe8ff); add(i % 2 ? 'floatBg' : 'floatAg', s);
    }
    if (rk.R > 2.6 && i % 3 === 2) { // a little lantern on a post
      const lx = rk.x - rk.R * 0.35, lz = rk.z + rk.R * 0.2;
      const post = G.tube([[lx, topY, lz], [lx, topY + 0.5, lz], [lx + 0.08, topY + 0.9, lz]], 0.04, 0.03, 5, 4); G.paint(post, PALETTE.woodDark); addA('float', post);
      const orb = G.xf(G.sphere(0.13, 7, 5), { x: lx + 0.1, y: topY + 0.86, z: lz }); G.paint(orb, 0xffb35c); add(i % 2 ? 'floatBg' : 'floatAg', orb);
    }
  });
}

// Distant island silhouettes; small unfogged lights (windows, crystals) keep them readable through the haze.
function buildFar(add, d, rng) {
  const n = d >= 1 ? 6 : 3;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + rng() * 0.8;
    const dist = 105 + rng() * 55;
    const R = 9 + rng() * 14;
    const ox = Math.sin(a) * dist, oy = -10 + rng() * 40, oz = Math.cos(a) * dist;
    const g = floatRockGeo(R, 70 + i, { palette: i });
    G.bake(g, (x, y, z, nx, ny, nz, c) => { // hazy blue-violet with a faint warm top
      const lum = c.r * 0.3 + c.g * 0.5 + c.b * 0.2;
      c.setRGB(lum * 0.9 + 0.04, lum * 0.8 + 0.04, lum * 1.3 + 0.12);
      c.lerp(_t.set(0xc98ab0), smoothstep(0.4, 1, ny) * 0.35);
    });
    G.xf(g, { x: ox, y: oy, z: oz, ry: rng() * 6 });
    add('far', g);
    for (let k = 0; k < 5; k++) {
      const t = rng() * TAU, rr = R * 0.6 * Math.sqrt(rng());
      const orb = G.xf(G.sphere(R * 0.04, 5, 4), { x: ox + Math.cos(t) * rr, y: oy + 0.06 * R, z: oz + Math.sin(t) * rr });
      add('farGlow', G.paint(orb, k % 3 === 0 ? 0x9fe8ff : 0xffb35c));
    }
    const tower = G.shard(R * 0.05, R * 0.45, 6, 0.3); G.xf(tower, { x: ox, y: oy + 0.06 * R, z: oz });
    add('farGlow', G.paint(tower, i % 2 ? 0xff9fe0 : 0x9fe8ff));
  }
}

function buildWaterIsland(add, d, ctx, rng) {
  const a = 3.75, dist = 56, R = 7.5;
  const cx = Math.sin(a) * dist, cz = Math.cos(a) * dist, cy = -11;
  const g = floatRockGeo(R, 444, { flatTop: true, palette: 0 });
  G.xf(g, { x: cx, y: cy, z: cz, ry: 1.0 });
  add('float', g);
  const topY = cy + 0.03;
  // stone basin ring around the pool
  const poolR = 3.1;
  const nStones = d >= 1 ? 12 : 7;
  for (let i = 0; i < nStones; i++) {
    const t = (i / nStones) * TAU;
    const r = G.rock(0.62, { detail: 0, amp: 0.25, seed: i + 7, sy: 0.6 });
    G.xf(r, { x: cx + Math.sin(t) * (poolR + 0.2), y: topY + 0.12, z: cz + Math.cos(t) * (poolR + 0.2), ry: i });
    weather(r, i + 500, { ao: 0, mossBase: 0, moss: 1.2 });
    add('float', r);
  }
  buildTree(add2(add), cx - 3.5, topY, cz + 2.5, 1.6, 1, rng);
  buildTree(add2(add), cx + 4.2, topY, cz - 1.5, 1.2, 0, rng);
  ctx.water = { x: cx, y: topY + 0.14, z: cz, r: poolR - 0.1 };
  // waterfall toward the arena
  const toC = Math.atan2(-cx, -cz);
  const ex = cx + Math.sin(toC) * (poolR + 1.2), ez = cz + Math.cos(toC) * (poolR + 1.2);
  ctx.waterfall = { x: ex, y: cy, z: ez, yaw: toC, h: 20, w: 1.9 };
  const sp = G.roundedBox(0.7, 0.5, 1.4, 0.08); G.xf(sp, { x: ex - Math.sin(toC) * 0.4, y: cy + 0.2, z: ez - Math.cos(toC) * 0.4, ry: toC });
  weather(sp, 5, { ao: 0, mossBase: 0 }); add('float', sp);
  for (let i = 0; i < 6; i++) { // glowing flower-crystals by the pool
    const s = G.shard(0.06, 0.35 + rng() * 0.3, 6, 0.4);
    const t = rng() * TAU;
    G.xf(s, { x: cx + Math.sin(t) * (poolR + 0.8), y: topY, z: cz + Math.cos(t) * (poolR + 0.8) });
    add('crystalC', s);
  }
}
const add2 = (add) => (name, geo) => add('float', geo);

function bladeGeoms(detailBlades = 6) {
  const rng = G.makeRng(DECOR_SEED + 77);
  const parts = [];
  const dark = new THREE.Color(0x2f6a3a), mid = new THREE.Color(PALETTE.grass), tipC = new THREE.Color(0xc4e87a);
  for (let b = 0; b < detailBlades; b++) {
    const h = 0.16 + rng() * 0.2, w = 0.035 + rng() * 0.015, lean = 0.04 + rng() * 0.08;
    const yaw = (b / detailBlades) * TAU + rng() * 0.6, off = 0.03 + rng() * 0.06;
    const pos = [-w / 2, 0, 0, w / 2, 0, 0, -w * 0.42, h * 0.5, lean * 0.4, w * 0.42, h * 0.5, lean * 0.4, 0, h, lean];
    const cols = [dark, dark, mid, mid, tipC];
    const idx = [0, 1, 2, 1, 3, 2, 2, 3, 4];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const col = []; for (const c of cols) col.push(c.r, c.g, c.b);
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const nrm = []; for (let i = 0; i < 5; i++) nrm.push(0, 1, 0.2);
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setIndex(idx);
    G.xf(g, { ry: yaw, x: Math.sin(yaw) * off, z: Math.cos(yaw) * off });
    parts.push(G.prep(g));
  }
  return G.merge(parts);
}

function flowerGeom() {
  const parts = [];
  const stem = G.tube([[0, 0, 0], [0.01, 0.12, 0.01], [0, 0.22, 0.02]], 0.01, 0.007, 4, 3); G.paint(stem, 0x3f7a3a); parts.push(stem);
  const cup = G.revolve([[0, 0.2], [0.025, 0.205], [0.075, 0.245], [0.07, 0.255], [0.02, 0.23], [0, 0.225]], 5);
  G.xf(cup, { z: 0.02 }); G.paint(cup, 0xffffff); parts.push(cup);
  const cen = G.xf(G.sphere(0.022, 5, 3), { y: 0.232, z: 0.02 }); G.paint(cen, 0xffd060); parts.push(cen);
  return G.merge(parts);
}

function scatter(mats, tier, ctx) {
  const rng = G.makeRng(DECOR_SEED + 900);
  const maxGrass = 1500;
  const maxFlowers = 150;
  const grassGeo = bladeGeoms(6);
  const flowerGeo = flowerGeom();
  const gm = mats.toon({ vertexColors: true, rim: 0.1, sway: 0.08, swayHeight: 0.5, side: THREE.DoubleSide });
  const fm = mats.toon({ vertexColors: true, rim: 0.2, sway: 0.03, swayHeight: 0.3 });
  const grass = new THREE.InstancedMesh(grassGeo, gm, maxGrass);
  const flowers = new THREE.InstancedMesh(flowerGeo, fm, maxFlowers);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pv = new THREE.Vector3(), sv = new THREE.Vector3(), e = new THREE.Euler();
  const col = new THREE.Color();
  const blocked = (x, z, pad) => {
    if (Math.hypot(x, z) < ARENA.CENTER_RUNE_RADIUS + 0.5) return true;
    for (const c of COLLIDERS) {
      if (c.type === 'cyl') { if (Math.hypot(x - c.x, z - c.z) < c.r + pad) return true; }
      else {
        const dx = x - c.x, dz = z - c.z, cx = Math.cos(c.rot), sx = Math.sin(c.rot);
        const lx = dx * cx - dz * sx, lz = dx * sx + dz * cx;
        if (Math.abs(lx) < c.hw + pad && Math.abs(lz) < c.hd + pad) return true;
      }
    }
    return false;
  };
  const pick = (n, mesh, pad, scaleFn, colFn) => {
    let placed = 0, guard = 0;
    while (placed < n && guard++ < n * 12) {
      const r = Math.sqrt(rng()) * 25.2;
      const keep = 0.25 + 0.75 * smoothstep(6, 24, r);
      if (rng() > keep) continue;
      const a = rng() * TAU;
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      if (blocked(x, z, pad)) continue;
      const s = scaleFn();
      e.set(0, rng() * TAU, 0); q.setFromEuler(e);
      m.compose(pv.set(x, 0.02, z), q, sv.set(s, s * (0.8 + rng() * 0.5), s));
      mesh.setMatrixAt(placed, m);
      mesh.setColorAt(placed, colFn(col));
      placed++;
    }
    mesh.userData.placed = placed;
    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };
  pick(maxGrass, grass, 0.45, () => 0.7 + rng() * 0.7, (c) => c.setRGB(0.85 + rng() * 0.3, 0.9 + rng() * 0.2, 0.8 + rng() * 0.2));
  const fcols = [0xff8ad8, 0xffe28a, 0xbfa8ff, 0x8fe3ff, 0xffffff];
  pick(maxFlowers, flowers, 0.6, () => 0.9 + rng() * 0.6, (c) => c.set(fcols[Math.floor(rng() * fcols.length)]));
  grass.frustumCulled = false; flowers.frustumCulled = false;
  grass.receiveShadow = false;
  ctx.grass = grass; ctx.flowers = flowers;
  const apply = (t) => {
    const k = t && t.grass != null ? t.grass : 1;
    grass.count = Math.round(grass.userData.placed * clamp(k, 0, 1));
    flowers.count = t && (t.propDetail ?? 2) >= 2 ? flowers.userData.placed : Math.round(flowers.userData.placed * 0.4);
  };
  apply(tier);
  return [grass, flowers, apply];
}

// ------------------------------------------------------------------------------------------------
export function buildArena(mats, tier = QUALITY.high) {
  const root = new THREE.Group();
  root.name = 'arena';
  let S = null;

  const state = { tier };

  const build = (t) => {
    const d = t.propDetail ?? 2;
    const ctx = { archLanterns: [], flames: [], brazierTops: [], crystals: [], lanternSpots: [], floatRocksFor: [], lantern: null, grass: null, flowers: null, floating: [], water: null, waterfall: null };
    const batch = new G.Batch();
    const prof = globalThis.__RD_PROF ? [] : null;
    let lapT = performance.now();
    const lap = (l) => { if (prof) { const n = performance.now(); prof.push(l + ':' + Math.round(n - lapT)); lapT = n; } };
    const content = new THREE.Group();
    const owned = []; // geometries to dispose
    const matrix = new THREE.Matrix4();
    const mkAdd = (m) => (bucket, geo) => { if (m) geo.applyMatrix4(m); batch.add(bucket, geo); };

    // contact AO list for the floor
    const occ = [];
    for (const p of PROPS) {
      if (p.kind === 'pillar' || p.kind === 'brokenPillar') occ.push({ x: p.x, z: p.z, r: 2.6, k: 0.6 });
      else if (p.kind === 'statue') occ.push({ x: p.x, z: p.z, r: 2.6, k: 0.6 });
      else if (p.kind === 'brazier') occ.push({ x: p.x, z: p.z, r: 1.6, k: 0.5 });
      else if (p.kind === 'lanternPost') occ.push({ x: p.x, z: p.z, r: 0.9, k: 0.45 });
      else if (p.kind === 'crystal') occ.push({ x: p.x, z: p.z, r: 1.6, k: 0.35 });
      else if (p.kind === 'arch') {
        const tx = Math.cos(p.rot), tz = -Math.sin(p.rot);
        for (const s of [-1, 1]) occ.push({ x: p.x + tx * 2.1 * s, z: p.z + tz * 2.1 * s, r: 2.1, k: 0.6 });
      } else if (p.kind === 'coverWall') {
        const tx = Math.cos(p.rot), tz = -Math.sin(p.rot);
        for (const s of [-1.1, 0, 1.1]) occ.push({ x: p.x + tx * s, z: p.z + tz * s, r: 1.5, k: 0.45 });
      }
    }

    // props
    ctx.lantern = lanternGroupGeoms(d);
    let idx = 0;
    for (const p of PROPS) {
      const rng = G.makeRng(DECOR_SEED + 31 * ++idx);
      matrix.compose(new THREE.Vector3(p.x, 0, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.rot), new THREE.Vector3(p.scale || 1, p.scale || 1, p.scale || 1));
      const add = mkAdd(matrix.clone());
      switch (p.kind) {
        case 'pillar': case 'brokenPillar': buildPillar(add, p, d, rng); break;
        case 'arch': buildArch(add, p, d, rng, ctx); break;
        case 'coverWall': buildCoverWall(add, p, d, rng); break;
        case 'brazier': buildBrazier(add, p, d, rng, ctx); break;
        case 'statue': buildStatue(add, p, d, rng, ctx); break;
        case 'lanternPost': buildLanternPost(add, p, d, rng, ctx); break;
        case 'crystal': buildCrystal(add, p, d, rng, ctx); break;
        case 'stairs': buildStairs(add, p, d, rng, ctx); break;
        default: break;
      }
    }
    lap('props');
    const worldAdd = mkAdd(null);
    // stair end platforms (lower floating mini-rocks with a lantern crystal)
    ctx.floatRocksFor.forEach((f, i) => {
      const ca = Math.cos(f.rot), sa = Math.sin(f.rot);
      const x = f.x + sa * f.lz + ca * f.lx, z = f.z + ca * f.lz - sa * f.lx;
      const g = floatRockGeo(f.R, 900 + i, { flatTop: true, palette: i + 1 });
      G.xf(g, { x, y: f.ly - 0.05, z, ry: f.rot });
      worldAdd('float', g);
      const s = G.shard(0.12, 0.9, 6, 0.3); G.xf(s, { x, y: f.ly, z });
      worldAdd(i % 2 ? 'crystalP' : 'crystalC', s);
      ctx.crystals.push({ wx: x, wy: f.ly + 0.5, wz: z, color: i % 2 ? PALETTE.crystalPink : PALETTE.crystal });
    });

    const mkRng = G.makeRng(DECOR_SEED + 3);
    lap('stairs');
    buildRim(worldAdd, d, mkRng);
    lap('rim');
    buildUnderside(d, worldAdd);
    lap('under');
    buildFloating(worldAdd, d, [], G.makeRng(DECOR_SEED + 21), ctx);
    lap('floating');
    buildWaterIsland(worldAdd, d, ctx, G.makeRng(DECOR_SEED + 22));
    buildFar(worldAdd, d, G.makeRng(DECOR_SEED + 23));
    lap('water+far');

    const floorGeo = buildFloor(d, occ);
    lap('floor');

    const toon = mats.toon({ vertexColors: true, rim: 0.3 });
    const toonDetail = mats.toon({ vertexColors: true, rim: 0.2 });
    const toonFloat = mats.toon({ vertexColors: true, emissive: 0x4a3e8a, emissiveIntensity: 0.9, rim: 0.7, rimColor: 0xff9ab0 });
    const toonFar = mats.toon({ vertexColors: true, emissive: 0x5a4a9a, emissiveIntensity: 0.9, rim: 0.9, rimColor: 0xffa0b8 });
    const add = (g, material, opts) => { const m = G.mesh(g, material, opts); content.add(m); owned.push(g); return m; };

    add(floorGeo, toon, { receive: true, cull: false, name: 'floor' });
    for (const [bucket, name, opts] of [['under', 'under', { receive: false }], ['big', 'props', { cast: true, receive: true, cull: false }], ['small', 'small', { receive: true, cull: false }]]) {
      const g = batch.build(bucket);
      if (!g) continue;
      if (bucket === 'big') G.paintLight(g, 0.45, 0.8, 0.4, 0xffdcb0, 0x5a5ad0, 0.1);
      add(g, toon, { ...opts, name });
    }
    const detail = batch.build('detail');
    if (detail) add(detail, toonDetail, { name: 'detail', cull: false });
    ctx.floatMeshes = [];
    const floatS = batch.build('float');
    if (floatS) add(floatS, toonFloat, { name: 'float', cull: false });
    const glowVC = mats.glow({ color: 0xffffff, intensity: 2.2, vertexColors: true });
    [['floatA', 'floatAg', 0], ['floatB', 'floatBg', 2.1]].forEach(([k, kg, ph]) => {
      const g = batch.build(k);
      if (g) ctx.floatMeshes.push({ mesh: add(g, toonFloat, { name: k, cull: false }), ph });
      const gg = batch.build(kg);
      if (gg) ctx.floatMeshes.push({ mesh: add(gg, glowVC, { name: kg, cull: false }), ph });
    });
    const far = batch.build('far');
    if (far) add(far, toonFar, { name: 'far', cull: false });
    const farGlow = batch.build('farGlow');
    if (farGlow) add(farGlow, glowVC, { name: 'farGlow', cull: false });

    // glowing decor: rune rings/diamonds/statue eyes are cyan, lantern glass is warm (vertex colours)
    const glowParts = [];
    for (const g of batch.b.get('glow') || []) glowParts.push(G.paint(g, PALETTE.rune));
    for (const g of batch.b.get('glowW') || []) glowParts.push(G.paint(g, PALETTE.lanternGlow));
    batch.b.delete('glow'); batch.b.delete('glowW');
    if (glowParts.length) add(G.merge(glowParts), glowVC, { name: 'glow', cull: false });
    const cC = batch.build('crystalC');
    if (cC) add(cC, mats.crystal({ color: PALETTE.crystal, intensity: 1.6 }), { name: 'crystalC', cull: false });
    const cP = batch.build('crystalP');
    if (cP) add(cP, mats.crystal({ color: PALETTE.crystalPink, intensity: 1.6 }), { name: 'crystalP', cull: false });
    const lava = batch.build('lava');
    if (lava) add(lava, mats.lava({ color: 0xff7a2a }), { name: 'lava', cull: false });

    // central rune circle
    const runeR = ARENA.CENTER_RUNE_RADIUS;
    const runeGeo = G.plane(runeR * 2, runeR * 2); runeGeo.rotateX(-Math.PI / 2);
    const rune = add(runeGeo, mats.rune({ color: PALETTE.rune, intensity: 2 }), { name: 'runeCircle', cull: false });
    rune.position.y = 0.035; rune.renderOrder = 2;
    const runeGeo2 = G.plane(runeR * 1.25, runeR * 1.25); runeGeo2.rotateX(-Math.PI / 2);
    const rune2 = add(runeGeo2, mats.rune({ color: 0xffd9a8, intensity: 1.6 }), { name: 'runeInner', cull: false });
    rune2.position.y = 0.04; rune2.renderOrder = 3;

    // animated: flames, arch lanterns
    const flameGeo = (() => {
      const parts = [];
      const cA = new THREE.Color(0xff3a10), cB = new THREE.Color(0xff8a22), cC = new THREE.Color(0xffd870);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU, big = i === 0;
        const w = big ? 0.2 : 0.12;
        const tongue = G.revolve([[0, 0], [w, 0.06], [w * 1.1, 0.22], [w * 0.7, 0.5], [w * 0.3, 0.78], [0, big ? 1.05 : 0.7 + (i % 2) * 0.15]], 6);
        G.bendX(tongue, 0.25, 0.5 * Math.cos(a), 0.5 * Math.sin(a));
        G.bake(tongue, (x, y, z, nx, ny, nz, c) => { c.copy(cA).lerp(cB, smoothstep(0.0, 0.4, y)).lerp(cC, smoothstep(0.35, 0.95, y)); });
        G.xf(tongue, { x: big ? 0 : Math.sin(a) * 0.17, z: big ? 0 : Math.cos(a) * 0.17, s: big ? 1 : 0.9 });
        parts.push(tongue);
      }
      return G.merge(parts);
    })();
    owned.push(flameGeo);
    const flameMat = mats.glow({ color: 0xffffff, intensity: 1.5, opacity: 0.95, vertexColors: true });
    const flames = ctx.flames.map((f) => {
      const m = new THREE.Mesh(flameGeo, flameMat);
      m.position.set(f.x, f.y, f.z); m.frustumCulled = false;
      content.add(m);
      return { mesh: m, seed: f.seed };
    });
    const archGroups = ctx.archLanterns.map((a, i) => {
      const grp = new THREE.Group();
      const tx = Math.cos(a.p.rot), tz = -Math.sin(a.p.rot);
      void tx; void tz;
      grp.position.set(a.p.x, a.pivotY, a.p.z); grp.rotation.y = a.p.rot;
      const chain = chainGeom(0.34, 4);
      const lcage = G.xf(ctx.lantern.cage.clone(), { y: -0.34 });
      const cageAll = G.merge([chain, lcage]);
      const glass = G.xf(ctx.lantern.glass.clone(), { y: -0.34 });
      owned.push(cageAll, glass);
      grp.add(G.mesh(cageAll, toon, { cull: false }), G.mesh(glass, mats.glow({ color: PALETTE.lanternGlow, intensity: 2.4 }), { cull: false }));
      content.add(grp);
      return { grp, ph: i * 1.7 };
    });

    // water + waterfall
    if (ctx.water) {
      const wg = G.disc(ctx.water.r, 24);
      const wm = add(wg, mats.water({ color: 0x59c8e8 }), { name: 'pool', cull: false });
      wm.position.set(ctx.water.x, ctx.water.y, ctx.water.z);
      const wf = ctx.waterfall;
      const fg = G.plane(wf.w, wf.h);
      const fm = add(fg, mats.water({ color: 0x8be0f4 }), { name: 'waterfall', cull: false });
      fm.position.set(wf.x, wf.y - wf.h / 2 + 0.3, wf.z); fm.rotation.y = wf.yaw;
    }

    // grass + flowers
    lap('meshes');
    const [grass, flowers, applyGrass] = scatter(mats, t, ctx);
    lap('scatter');
    if (prof) console.log('arena build ms', prof.join(' '));
    content.add(grass, flowers);
    owned.push(grass.geometry, flowers.geometry);

    // data lists
    const lanternPositions = [];
    const toWorld = (rot, x, z, lx, lz) => ({ x: x + Math.sin(rot) * lz + Math.cos(rot) * lx, z: z + Math.cos(rot) * lz - Math.sin(rot) * lx });
    for (const l of ctx.lanternSpots) { const w = toWorld(l.rot, l.x, l.z, l.lx, l.lz); lanternPositions.push({ x: w.x, y: l.ly, z: w.z }); }
    for (const a of ctx.archLanterns) lanternPositions.push({ x: a.p.x, y: a.pivotY - 0.6, z: a.p.z });
    const crystalPositions = [];
    for (const c of ctx.crystals) {
      if (c.wx != null) { crystalPositions.push({ x: c.wx, y: c.wy, z: c.wz, color: c.color }); continue; }
      const w = toWorld(c.rot, c.x, c.z, c.lx, c.lz);
      crystalPositions.push({ x: w.x, y: c.ly * (c.s || 1), z: w.z, color: c.color });
    }
    const lights = [0, 2].map((i) => ({ x: ctx.brazierTops[i].x, y: ctx.brazierTops[i].y + 0.7, z: ctx.brazierTops[i].z, color: 0xff9a4a, intensity: 1.5, distance: 18 }));
    S = { content, owned, rune, rune2, flames, archGroups, ctx, lanternPositions, crystalPositions, applyGrass, brazierTops: ctx.brazierTops, lights, detail: d };
    return S;
  };

  const disposeContent = (s) => {
    root.remove(s.content);
    for (const g of s.owned) g.dispose();
  };

  S = build(tier);
  root.add(S.content);

  const api = {
    object: root,
    get lights() { return S.lights; },
    get brazierTops() { return S.brazierTops; },
    get lanternPositions() { return S.lanternPositions; },
    get crystalPositions() { return S.crystalPositions; },
    update(dt, time) {
      S.rune.rotation.y = time * 0.12;
      S.rune2.rotation.y = -time * 0.3;
      for (let i = 0; i < S.flames.length; i++) {
        const f = S.flames[i], s = f.seed;
        const k = 1 + 0.12 * Math.sin(time * 9 + s) + 0.08 * Math.sin(time * 15.3 + s * 2);
        f.mesh.scale.set(1 + 0.05 * Math.sin(time * 7 + s), k, 1 + 0.05 * Math.cos(time * 8 + s));
        f.mesh.rotation.y = time * 0.7 + s;
      }
      for (let i = 0; i < S.archGroups.length; i++) {
        const a = S.archGroups[i];
        a.grp.rotation.z = Math.sin(time * 1.1 + a.ph) * 0.05;
        a.grp.rotation.x = Math.cos(time * 0.8 + a.ph * 1.3) * 0.035;
      }
      const fm = S.ctx.floatMeshes;
      for (let i = 0; i < fm.length; i++) fm[i].mesh.position.y = Math.sin(time * 0.35 + fm[i].ph) * 0.35;
    },
    setQuality(t) {
      if (!t) return;
      if ((t.propDetail ?? 2) !== S.detail) {
        const old = S;
        disposeContent(old);
        S = build(t);
        root.add(S.content);
      } else S.applyGrass(t);
      state.tier = t;
    },
    dispose() { disposeContent(S); },
  };
  return api;
}
