// Enemy / remote-player wizard: flowing swaying robe, crooked pointed hat, glowing eyes in a shadowed face, staff with
// crystal. Feet at the origin, faces -Z (the staff arm is on +X). 5 draw calls (+1 team ring when set).
// Geometry is cached per colour set and shared between instances; only crystal material is per instance.
import * as THREE from 'three';
import * as G from './geo.js';
import { PALETTE } from '../../shared/constants.js';
import { clamp, lerp, damp, smoothstep } from '../../shared/math.js';

const TAU = Math.PI * 2;
const HOVER = 0.14;
const HEM = 0.0;            // robe hem height in body space (body group floats HOVER above the ground)
const ROBE_TOP = 1.3;
const FLIP_H = 1.4;         // robe geometry is stored flipped (y' = FLIP_H - y) so the hem gets the strongest sway
const HEAD_Y = 1.45;
const BRIM_Y = 1.53;
const HAND = new THREE.Vector3(0.1, -0.34, -0.34);   // staff hand relative to the right shoulder pivot
const SHOULDER_R = new THREE.Vector3(0.29, 1.26, -0.02);
const CRYSTAL_LOCAL_Y = 0.93;                        // crystal height above the hand (arm pivot space)
const WOOD = 0x8a5632, WOOD_DARK = 0x4a2a1a, GOLD = PALETTE.gold, LEATHER = 0x4a3126;

const _c = new THREE.Color(), _c2 = new THREE.Color();
const _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

const GEO = new Map();   // colour key -> geometry set
let SHARED_CRYSTAL = null;

const hex = (h) => `${h >>> 0}`;
function skinFace(g) {
  G.paint(g, PALETTE.skin);
  G.bake(g, (x, y, z, nx, ny, nz, c) => {
    c.multiplyScalar(0.8 + 0.25 * smoothstep(-1, 1, ny));
    // deep shadow under the hat brim; only nose/cheek/chin catch light
    const sh = smoothstep(HEAD_Y - 0.02, HEAD_Y + 0.07, y);
    c.lerp(_c2.set(0x1b1230), clamp(sh * 0.9 + smoothstep(-0.3, -1, nz) * 0.0, 0, 0.95));
    if (nz > 0.3) c.lerp(_c2.set(0x1b1230), 0.55); // back of head (hair hidden): dark
  });
  return g;
}

function robeGeometry(robe, trim) {
  const hemY = HEM + 0.02;
  const prof = [[0, 0.52], [0.34, 0.45], [0.55, hemY + 0.04, 1], [0.585, hemY, 1], [0.575, 0.1], [0.5, 0.32], [0.42, 0.52], [0.34, 0.72], [0.275, 0.92], [0.25, 1.02], [0.262, 1.14], [0.27, 1.24], [0.235, ROBE_TOP], [0, ROBE_TOP]];
  const g = G.prep(G.revolve(prof, 22, (th, y, r) => {
    const folds = 1 + 0.07 * Math.cos(th * 7 + y * 1.4) * (1 - smoothstep(0.95, 1.25, y)) + 0.035 * Math.cos(th * 13 - y * 2.2);
    return r * folds;
  }));
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (y < 0.18) p.setY(i, y + 0.035 * Math.sin(Math.atan2(x, z) * 7 + 0.7) * (1 - y / 0.18));
  }
  const base = new THREE.Color(robe), tr = new THREE.Color(trim);
  G.bake(g, (x, y, z, nx, ny, nz, c) => {
    const th = Math.atan2(x, z);
    c.copy(base);
    const fold = 0.5 + 0.5 * Math.cos(th * 7 + y * 1.4);
    c.multiplyScalar(0.72 + 0.4 * fold * (1 - smoothstep(0.95, 1.25, y)) + 0.3 * smoothstep(0.1, 1.2, y));
    c.multiplyScalar(0.8 + 0.25 * smoothstep(-1, 1, ny));
    // gold hem band + thin upper stitch
    c.lerp(tr, (1 - smoothstep(0.09, 0.14, y)) * 0.95 * (ny > -0.35 ? 1 : 0));
    if (z < 0 && Math.abs(x) < 0.02 && y > 0.18) c.lerp(tr, 0.85);
    c.lerp(tr, (1 - smoothstep(0.0, 0.015, Math.abs(y - 0.3))) * 0.55);
    // bottom (inside) is dark
    if (ny < -0.35) c.set(0x120c24);
    // chest highlight
    c.multiplyScalar(1 + 0.12 * smoothstep(1.0, 1.25, y));
  });
  // flip: sway weight in the shared toon shader grows with local y
  const pos = g.attributes.position, nor = g.attributes.normal;
  for (let i = 0; i < pos.count; i++) { pos.setY(i, FLIP_H - pos.getY(i)); nor.setY(i, -nor.getY(i)); }
  const idx = g.index.array;
  for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  g.index.needsUpdate = true;
  return g;
}

function staffGeometry(trimHex) {
  const parts = [];
  const shaft = G.revolve([[0, -1.1], [0.022, -1.1, 1], [0.026, -0.4], [0.028, 0.1], [0.024, 0.5], [0.02, 0.72], [0, 0.72]], 8, (th, y, r) => r * (1 + 0.05 * Math.sin(y * 26 + th * 2)));
  G.paint(shaft, WOOD); G.noiseTint(shaft, 10, 0.3, 3);
  G.bake(shaft, (x, y, z, nx, ny, nz, c) => { c.lerp(_c2.set(WOOD_DARK), smoothstep(-0.4, -1.1, y) * 0.55); });
  parts.push(shaft);
  const grip = G.revolve([[0, -0.1], [0.031, -0.1, 1], [0.031, 0.1], [0, 0.1]], 8); G.paint(grip, LEATHER); parts.push(grip);
  for (const y of [-0.105, 0.105, 0.52]) { const t = G.xf(G.torus(0.031, 0.006, 10, 4), { y }); G.paint(t, trimHex); parts.push(t); }
  const cup = G.revolve([[0.0, 0.68], [0.022, 0.68, 1], [0.04, 0.72], [0.06, 0.78], [0.065, 0.8, 1], [0.05, 0.79], [0.03, 0.73], [0, 0.72]], 10);
  G.paint(cup, WOOD); G.bake(cup, (x, y, z, nx, ny, nz, c) => { if (y > 0.79) c.set(GOLD); }); parts.push(cup);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU + 0.3;
    const pts = [[0.05, 0.76], [0.08, 0.84], [0.085, 0.94], [0.062, 1.03], [0.03, 1.09]].map((p) => [Math.sin(a) * p[0], p[1], Math.cos(a) * p[0]]);
    const claw = G.tube(pts, 0.013, 0.003, 5, 7);
    G.paint(claw, WOOD); G.bake(claw, (x, y, z, nx, ny, nz, c) => { c.lerp(_c2.set(GOLD), smoothstep(0.95, 1.08, y)); });
    parts.push(claw);
  }
  return G.merge(parts);
}

function armGeometry(robe, trim) {
  const parts = [];
  const len = HAND.length();
  const dir = HAND.clone().normalize();
  const sleeve = G.revolve([[0.0, -0.02], [0.082, 0.0, 1], [0.074, 0.12], [0.066, 0.26], [0.085, 0.38], [0.108, 0.46], [0.1, len - 0.01], [0.055, len + 0.01], [0, len + 0.01]], 12,
    (th, y, r) => r * (1 + 0.06 * Math.cos(th * 4 + y * 10) * smoothstep(0.1, 0.4, y)));
  G.paint(sleeve, robe);
  G.bake(sleeve, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.7 + 0.45 * smoothstep(0, len, y)); c.multiplyScalar(0.85 + 0.2 * smoothstep(-1, 1, ny)); if (y > len - 0.012) c.set(0x150f2a); });
  const cuff = G.xf(G.torus(0.101, 0.012, 12, 5), { y: len - 0.015 }); G.paint(cuff, trim);
  const shoulderBall = G.sphere(0.085, 8, 6); G.paint(shoulderBall, robe); G.shadeY(shoulderBall, -0.085, 0.085, 0.85, 1.05);
  const arm = G.merge([sleeve, cuff]);
  _q.setFromUnitVectors(UP, dir);
  arm.applyQuaternion(_q);
  parts.push(arm, shoulderBall);
  // hand: fist around the staff
  const hand = [];
  const palm = G.xf(G.sphere(0.05, 8, 6), { sx: 1.05, sy: 1.0, sz: 1.2 }); hand.push(skinFace(palm));
  G.paint(palm, PALETTE.skin);
  for (let i = 0; i < 4; i++) {
    const y = 0.036 - i * 0.024;
    const f = G.xf(G.torus(0.04, 0.0115, 8, 5), { y, z: 0.0 }); G.paint(f, PALETTE.skin); G.shadeY(f, -0.1, 0.1, 0.85, 1);
    hand.push(f);
  }
  const th = G.xf(G.sphere(0.017, 5, 4), { x: -0.035, y: 0.06, z: -0.03, sy: 1.5 }); G.paint(th, PALETTE.skin); hand.push(th);
  const handG = G.merge(hand);
  G.xf(handG, { x: HAND.x, y: HAND.y, z: HAND.z });
  parts.push(handG);
  const staff = staffGeometry(trim);
  G.xf(staff, { x: HAND.x, y: HAND.y, z: HAND.z });
  parts.push(staff);
  return G.merge(parts);
}

function upperGeometry(robe, trim, hat, variant) {
  const parts = [];
  // mantle
  const mantle = G.revolve([[0.43, 1.12], [0.41, 1.18], [0.37, 1.28], [0.29, 1.36], [0.17, 1.41], [0.12, 1.43], [0, 1.43]], 18,
    (th, y, r) => r * (1 + 0.05 * Math.cos(th * 9) * (1 - smoothstep(1.12, 1.3, y))));
  G.paint(mantle, hat);
  G.bake(mantle, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.8 + 0.4 * smoothstep(1.1, 1.4, y)); c.lerp(_c2.set(trim), (1 - smoothstep(1.12, 1.16, y)) * 0.9); });
  parts.push(mantle);
  // belt + buckle
  const belt = G.revolve([[0.0, 0.99], [0.262, 0.98, 1], [0.268, 0.99], [0.268, 1.05], [0.262, 1.06, 1], [0, 1.06]], 18);
  G.paint(belt, LEATHER); parts.push(belt);
  const buckle = G.xf(G.roundedBox(0.09, 0.075, 0.022, 0.01), { y: 1.025, z: -0.272 }); G.paint(buckle, GOLD); parts.push(buckle);
  const tail = G.xf(G.roundedBox(0.04, 0.2, 0.014, 0.005), { x: 0.07, y: 0.9, z: -0.262 }); G.paint(tail, LEATHER); parts.push(tail);
  // head
  const head = G.xf(G.sphere(0.112, 12, 10), { y: HEAD_Y, sy: 1.1 });
  parts.push(skinFace(head));
  const nose = G.xf(G.cone(0.026, 0.08, 6), { y: HEAD_Y - 0.02, z: -0.1, rx: -Math.PI / 2 - 0.25 });
  parts.push(skinFace(nose));
  const neck = G.cyl(0.07, 0.08, 0.1, 8); G.xf(neck, { y: 1.32 }); G.paint(neck, 0x2a1d3a); parts.push(neck);
  if (variant === 0) {
    const beard = G.revolve([[0, 1.13], [0.04, 1.2], [0.07, 1.3], [0.09, 1.38], [0.07, 1.44], [0, 1.45]], 8);
    G.xf(beard, { z: -0.07, sx: 1.0, sz: 0.85 });
    G.paint(beard, 0xe6e2f2); G.bake(beard, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.8 + 0.3 * smoothstep(1.13, 1.4, y)); });
    parts.push(beard);
  } else if (variant === 1) {
    const stache = G.xf(G.torus(0.05, 0.012, 8, 4), { y: HEAD_Y - 0.045, z: -0.085, sy: 0.6, rx: Math.PI / 2 }); G.paint(stache, 0xcfc8d8); parts.push(stache);
  }
  // hat
  const brim = G.revolve([[0.1, BRIM_Y - 0.01], [0.3, BRIM_Y - 0.03], [0.43, BRIM_Y - 0.005, 1], [0.44, BRIM_Y + 0.012], [0.3, BRIM_Y + 0.045], [0.12, BRIM_Y + 0.07]], 18,
    (th, y, r) => r * (1 + 0.035 * Math.sin(th * 3 + 1)));
  G.paint(brim, hat);
  G.bake(brim, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.55 + 0.6 * smoothstep(0.1, 0.44, Math.hypot(x, z)) * (ny < -0.2 ? 0.4 : 1)); if (ny < -0.3) c.multiplyScalar(0.5); });
  G.xf(brim, { rz: 0.04, rx: -0.03 });
  parts.push(brim);
  const cone = G.revolve([[0.16, BRIM_Y + 0.05], [0.15, BRIM_Y + 0.14], [0.125, 1.8], [0.085, 1.95], [0.045, 2.05], [0.0, 2.12]], 14);
  G.bendX(cone, 1.72, 0.9, 1.3);
  G.paint(cone, hat);
  G.bake(cone, (x, y, z, nx, ny, nz, c) => {
    c.multiplyScalar(0.72 + 0.5 * smoothstep(BRIM_Y, 2.1, y));
    c.lerp(_c2.set(trim), (1 - smoothstep(0.0, 0.012, Math.abs(y - (BRIM_Y + 0.1)))) * 0.0);
    c.multiplyScalar(0.9 + 0.15 * Math.cos(Math.atan2(x, z) * 2));
  });
  parts.push(cone);
  const band = G.xf(G.torus(0.158, 0.02, 14, 5), { y: BRIM_Y + 0.105 }); G.paint(band, trim); parts.push(band);
  const hb = G.xf(G.roundedBox(0.07, 0.06, 0.02, 0.008), { y: BRIM_Y + 0.105, z: -0.165 }); G.paint(hb, GOLD); parts.push(hb);
  // left arm: relaxed at the side with a little hand
  const dirL = new THREE.Vector3(-0.08, -0.55, -0.22).normalize();
  const lsleeve = G.revolve([[0.0, -0.02], [0.075, 0.0, 1], [0.07, 0.15], [0.07, 0.28], [0.1, 0.4], [0.105, 0.48], [0.055, 0.5], [0, 0.5]], 12);
  G.paint(lsleeve, robe); G.bake(lsleeve, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.7 + 0.45 * smoothstep(0, 0.5, y)); });
  const lcuff = G.xf(G.torus(0.104, 0.011, 12, 5), { y: 0.485 }); G.paint(lcuff, trim);
  const larm = G.merge([lsleeve, lcuff]);
  _q.setFromUnitVectors(UP, dirL); larm.applyQuaternion(_q);
  G.xf(larm, { x: -0.3, y: 1.25, z: -0.02 });
  parts.push(larm);
  const lh = G.xf(G.sphere(0.042, 7, 6), { x: -0.3 + dirL.x * 0.54, y: 1.25 + dirL.y * 0.54, z: -0.02 + dirL.z * 0.54 }); skinFace(lh); G.paint(lh, PALETTE.skin); parts.push(lh);
  // upper body is merged in body space; belt gem glows separately (eyes mesh)
  return G.merge(parts);
}

function eyesGeometry() {
  const parts = [];
  for (const sx of [-1, 1]) {
    const e = G.xf(G.sphere(0.017, 6, 4), { x: sx * 0.043, y: HEAD_Y + 0.012, z: -0.098, sx: 1.5, sy: 0.7, sz: 0.5, rz: sx * 0.15 });
    parts.push(e);
  }
  const gem = G.xf(G.sphere(0.014, 6, 4), { y: 1.025, z: -0.286 });
  parts.push(gem);
  return G.merge(parts);
}

function crystalGeo() {
  if (!SHARED_CRYSTAL) {
    SHARED_CRYSTAL = G.prep(G.revolve([[0, -0.12], [0.05, -0.05], [0.058, 0.03], [0.05, 0.075], [0, 0.17]], 6), true);
    SHARED_CRYSTAL.computeVertexNormals();
  }
  return SHARED_CRYSTAL;
}

function geoFor(colors) {
  const key = `${hex(colors.robe)}|${hex(colors.trim)}|${hex(colors.hat)}`;
  let s = GEO.get(key);
  if (!s) {
    const variant = (colors.robe >>> 4) % 3;
    s = { robe: robeGeometry(colors.robe, colors.trim), upper: upperGeometry(colors.robe, colors.trim, colors.hat, variant), arm: armGeometry(colors.robe, colors.trim), eyes: eyesGeometry() };
    GEO.set(key, s);
  }
  return s;
}

let RING_GEO = null;

function setMatColor(mat, h, intensity) {
  if (mat.uniforms && mat.uniforms.uColor) { mat.uniforms.uColor.value.set(h); if (mat.uniforms.uIntensity) mat.uniforms.uIntensity.value = intensity; }
  else if (mat.color) mat.color.set(h).multiplyScalar(intensity);
}

const ease = (t) => t * t * (3 - 2 * t);

export function createWizard(mats, { robe = 0x3b4cc0, trim = 0xf2c46d, hat = 0x2c357f } = {}) {
  const S = geoFor({ robe, trim, hat });
  const root = new THREE.Group();
  root.name = 'wizard';
  const body = new THREE.Group();       // hover/lean/fall pivot, rotates about the feet
  root.add(body);
  const flo = new THREE.Group();        // hover offset
  flo.position.y = HOVER;
  body.add(flo);

  const toon = mats.toon({ vertexColors: true, rim: 0.5, rimColor: 0xffc8d8 });
  const toonCloth = mats.toon({ vertexColors: true, rim: 0.5, rimColor: 0xffc8d8, sway: 0.075, swayHeight: 1.2 });
  const mk = (g, m, cast = false) => { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.receiveShadow = false; o.frustumCulled = true; return o; };
  const robeMesh = mk(S.robe, toonCloth, true);
  robeMesh.scale.y = -1; robeMesh.position.y = FLIP_H;
  const upperMesh = mk(S.upper, toon, true);
  flo.add(robeMesh, upperMesh);
  const eyes = mk(S.eyes, mats.glow({ color: 0xa8f4ff, intensity: 3.2 }));
  eyes.frustumCulled = true;
  flo.add(eyes);

  const armPivot = new THREE.Group();
  armPivot.position.copy(SHOULDER_R);
  flo.add(armPivot);
  armPivot.add(mk(S.arm, toon, true));
  const anchor = new THREE.Group();
  anchor.position.set(HAND.x, HAND.y + CRYSTAL_LOCAL_Y, HAND.z);
  armPivot.add(anchor);
  const baseColor = 0x7fd8ff;
  const crystalMat = mats.crystal({ color: baseColor, intensity: 1.5 }).clone();
  const crystal = mk(crystalGeo(), crystalMat);
  crystal.frustumCulled = false;
  anchor.add(crystal);

  // team ring on the ground
  let ring = null;
  const setTeamColor = (h) => {
    if (h == null) { if (ring) ring.visible = false; return; }
    if (!ring) {
      if (!RING_GEO) RING_GEO = G.ring(0.52, 0.66, 28);
      ring = new THREE.Mesh(RING_GEO, mats.glow({ color: h, intensity: 1.8, opacity: 0.85 }));
      ring.position.y = 0.03; ring.frustumCulled = false; ring.renderOrder = 1;
      root.add(ring);
    }
    ring.material = mats.glow({ color: h, intensity: 1.8, opacity: 0.85 });
    ring.visible = true;
  };

  // ---- animation state
  const st = { t: Math.random() * 10, lean: 0, castT: 9, hitT: 9, state: 'alive', stateT: 0, flare: 0, raise: 0, yawLag: 0, hp: 1, lastAlive: true, flareColor: new THREE.Color(0xffffff), hitDir: 1 };

  const api = {
    object: root,
    update(dt, { speed = 0, casting = false, alive = true, hp01 = 1 } = {}) {
      st.t += dt; st.hp = hp01;
      // react to alive transitions only, so an explicit playDeath() is never undone by a stale alive=true frame
      if (!alive && st.lastAlive && st.state === 'alive') api.playDeath();
      else if (alive && !st.lastAlive && (st.state === 'dead' || st.state === 'dying')) api.playRespawn();
      st.lastAlive = alive;
      st.castT += dt; st.hitT += dt; st.flare = Math.max(0, st.flare - dt * 2.2);

      let scale = 1, sink = 0, fall = 0, hov = 1;
      if (st.state === 'dying') {
        st.stateT += dt;
        const k = clamp(st.stateT / 0.55, 0, 1);
        fall = ease(k) * 1.5;
        const s = clamp((st.stateT - 0.55) / 1.1, 0, 1);
        sink = ease(s) * 0.9; scale = 1 - ease(s) * 0.9; hov = 1 - k;
        if (st.stateT > 1.7) { st.state = 'dead'; root.visible = false; }
      } else if (st.state === 'dead') { return; }
      else if (st.state === 'rising') {
        st.stateT += dt;
        const k = clamp(st.stateT / 0.9, 0, 1);
        scale = 0.1 + ease(k) * 0.9; sink = (1 - ease(k)) * 0.9; fall = (1 - ease(clamp(k * 1.6, 0, 1))) * 1.5; hov = ease(k);
        if (k >= 1) st.state = 'alive';
      }

      // hover bob + lean into movement
      const sp = clamp(speed / 6.2, 0, 1);
      st.lean = damp(st.lean, sp, 7, dt);
      const bob = Math.sin(st.t * 2.2) * 0.045 + Math.sin(st.t * 3.7) * 0.012;
      flo.position.y = HOVER * hov + bob * hov;
      body.position.y = -sink;
      body.scale.setScalar(scale);
      const hit = st.hitT < 0.5 ? Math.exp(-st.hitT * 7) * Math.sin(st.hitT * 22) : 0;
      body.rotation.set(-st.lean * 0.16 + fall + hit * 0.22 * st.hitDir, hit * 0.1, Math.sin(st.t * 1.3) * 0.015 + hit * 0.08);
      body.position.z = st.hitT < 0.4 ? Math.exp(-st.hitT * 8) * 0.1 : 0;
      // staff arm: idle sway, raised while casting/charging, thrust on cast
      st.raise = damp(st.raise, casting ? 1 : 0, 10, dt);
      let rx = -0.06 + Math.sin(st.t * 1.9) * 0.025 - st.raise * 0.5 + st.lean * 0.12;
      let rz = -0.04 + Math.sin(st.t * 1.4) * 0.02;
      if (st.castT < 0.7) {
        const t = st.castT;
        const wind = smoothstep(0, 0.14, t), thrust = smoothstep(0.14, 0.26, t), back = smoothstep(0.34, 0.7, t);
        rx += -0.45 * wind - 0.85 * thrust * (1 - back) + 0.2 * thrust * (1 - back) * 0 - 0.0;
        rx += 0.45 * wind * back;
        rz += 0.15 * wind * (1 - back);
      }
      armPivot.rotation.set(rx, 0, rz);
      // crystal
      const hurt = 0.55 + 0.45 * hp01;
      const flare = clamp(st.flare, 0, 1);
      const col = _c.set(baseColor).lerp(st.flareColor, flare).getHex();
      setMatColor(crystalMat, col, (1.1 + 0.3 * Math.sin(st.t * 3)) * hurt + flare * 3 + st.raise * 0.5);
      crystal.rotation.y = st.t * 0.9;
      const cs = 1 + flare * 0.35;
      crystal.scale.set(cs, cs, cs);
    },
    playCast(colorHex = 0xffffff) { st.castT = 0; st.flare = 1; st.flareColor.set(colorHex); },
    playHit() { st.hitT = 0; st.hitDir = Math.random() < 0.5 ? 1 : -1; },
    playDeath() { if (st.state === 'dying' || st.state === 'dead') return; st.state = 'dying'; st.stateT = 0; st.flare = 0; },
    playRespawn() { root.visible = true; st.state = 'rising'; st.stateT = 0; },
    getStaffTip(out) { return anchor.getWorldPosition(out); },
    setTeamColor,
    dispose() {
      crystalMat.dispose();
      if (root.parent) root.parent.remove(root);
    },
  };
  return api;
}
