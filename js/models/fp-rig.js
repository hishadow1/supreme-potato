// First-person wizard rig: right hand + sleeve gripping a carved staff with a glowing crystal, and a left hand that
// rises with open fingers while drawing runes. View space: camera looks down -Z, +X right, +Y up (fov ~78).
// Add `rig.object` to the camera. Geometry is built once and shared; only crystal/core/halo materials are per-rig.
import * as THREE from 'three';
import * as G from './geo.js';
import { PALETTE, WIZARD_COLORS } from '../../shared/constants.js';
import { clamp, lerp, damp, smoothstep } from '../../shared/math.js';

const TAU = Math.PI * 2;
const WOOD = 0x8a5632, WOOD_DARK = 0x4a2a1a, LEATHER = 0x5b3a2c, GOLD = PALETTE.gold;
const ROBE = 0x3a459e, ROBE_UNUSED = WIZARD_COLORS[0].robe, TRIM = WIZARD_COLORS[0].trim;

// view-space layout
const GRIP = new THREE.Vector3(0.4, -0.4, -0.62);
const STAFF_ROT = new THREE.Euler(-1.0, 0, 0.1, 'XYZ');
const CRYSTAL_Y = 0.4;
const ELBOW_L = new THREE.Vector3(-0.8, -1.05, 0.3);
const REST_L = new THREE.Vector3(-0.3, -0.42, -0.6);

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _e = new THREE.Euler(), _c = new THREE.Color();
const FWD = new THREE.Vector3(0, 0, -1), UP = new THREE.Vector3(0, 1, 0);

let SHARED = null;

function skinPaint(g, y0 = -9, y1 = 9) {
  G.paint(g, PALETTE.skin);
  G.noiseTint(g, 18, 0.12, 4);
  G.bake(g, (x, y, z, nx, ny, nz, c) => {
    c.multiplyScalar(0.82 + 0.22 * smoothstep(-1, 1, ny));
    c.r *= 1.04; c.b *= 0.96;
  });
  void y0; void y1;
  return g;
}

function capsule(r, L, seg = 7, taper = 0.85) {
  const g = G.revolve([[0, 0], [r * 0.75, 0.003], [r, 0.012], [r * (0.5 + taper * 0.5), L * 0.9], [r * taper * 0.7, L - 0.003], [0, L]], seg);
  g.rotateX(-Math.PI / 2); // axis +Y -> -Z
  return g;
}

function buildShared() {
  const q = new THREE.Quaternion().setFromEuler(STAFF_ROT);
  const qi = q.clone().invert();
  const toLocal = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(qi);
  // frame in staff-local space: Y = staff axis, N = toward the camera (perpendicular), T = N x Y
  const Y = new THREE.Vector3(0, 1, 0);
  const N = toLocal(0.1, 0.1, 1);
  N.addScaledVector(Y, -N.dot(Y)).normalize();
  const T = new THREE.Vector3().crossVectors(Y, N).normalize();
  const arcPt = (R, phi, y) => [N.x * Math.cos(phi) * R + T.x * Math.sin(phi) * R, y + N.y * Math.cos(phi) * R + T.y * Math.sin(phi) * R, N.z * Math.cos(phi) * R + T.z * Math.sin(phi) * R];

  // ---------------------------------------------------------------- staff + right hand (staff-local, grip at origin)
  const parts = [];
  const shaft = G.revolve([[0, -0.6], [0.017, -0.6, 1], [0.0195, -0.3], [0.021, 0.0], [0.0185, 0.15], [0.0155, 0.27], [0, 0.27]], 10,
    (th, y, r) => r * (1 + 0.045 * Math.sin(y * 38 + th * 2) + 0.03 * Math.sin(y * 11 - th)));
  G.paint(shaft, WOOD);
  G.noiseTint(shaft, 14, 0.3, 7);
  G.bake(shaft, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.8 + 0.25 * Math.sin(Math.atan2(x, z) * 3 + y * 20) * 0.5 + 0.12); c.lerp(_c.set(WOOD_DARK), smoothstep(0, -0.5, y) * 0.5); });
  parts.push(shaft);
  const grip = G.revolve([[0, -0.115], [0.0215, -0.115, 1], [0.0235, -0.1], [0.0235, 0.1], [0.0215, 0.115], [0, 0.115]], 14,
    (th, y, r) => r * (1 + 0.1 * Math.sin(th + y * 175)));
  G.paint(grip, LEATHER);
  G.bake(grip, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.8 + 0.4 * (0.5 + 0.5 * Math.sin(Math.atan2(x, z) + y * 175))); });
  parts.push(grip);
  for (const y of [-0.12, 0.122]) { const r = G.xf(G.torus(0.0245, 0.0045, 12, 5), { y }); G.paint(r, GOLD); parts.push(r); }
  for (const y of [0.17, 0.185, -0.2, -0.22]) { const r = G.xf(G.torus(0.0195, 0.0035, 10, 4), { y }); G.paint(r, WOOD_DARK); parts.push(r); }
  const band = G.xf(G.torus(0.0185, 0.005, 12, 5), { y: 0.225 }); G.paint(band, GOLD); parts.push(band);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const stud = G.xf(G.sphere(0.0036, 5, 4), { x: Math.sin(a) * 0.0195, y: 0.2, z: Math.cos(a) * 0.0195 });
    G.paint(stud, GOLD); parts.push(stud);
  }
  const cup = G.revolve([[0.0, 0.25], [0.016, 0.25, 1], [0.024, 0.262], [0.036, 0.29], [0.042, 0.306, 1], [0.034, 0.3], [0.024, 0.285], [0, 0.28]], 12);
  G.paint(cup, WOOD); G.bake(cup, (x, y, z, nx, ny, nz, c) => { c.lerp(_c.set(WOOD_DARK), smoothstep(0.3, 0.25, y) * 0.5); if (y > 0.29) c.lerp(_c.set(GOLD), 0.8); });
  parts.push(cup);
  const claws = 5;
  for (let i = 0; i < claws; i++) {
    const a = (i / claws) * TAU + 0.3;
    const pts = [[0.03, 0.29], [0.05, 0.335], [0.056, 0.40], [0.043, 0.465], [0.02, 0.51]].map((p) => [Math.sin(a) * p[0], p[1], Math.cos(a) * p[0]]);
    const claw = G.tube(pts, 0.0095, 0.002, 5, 8);
    G.paint(claw, WOOD);
    G.bake(claw, (x, y, z, nx, ny, nz, c) => { c.lerp(_c.set(GOLD), smoothstep(0.43, 0.5, y)); c.multiplyScalar(0.85 + 0.25 * smoothstep(0.3, 0.5, y)); });
    parts.push(claw);
    const spur = G.xf(G.cone(0.006, 0.03, 4), { x: Math.sin(a) * 0.06, y: 0.37, z: Math.cos(a) * 0.06, rz: Math.cos(a) * 1.2, rx: -Math.sin(a) * 1.2 });
    G.paint(spur, GOLD); parts.push(spur);
  }
  const base = G.revolve([[0, 0.285], [0.016, 0.285], [0.012, 0.31], [0.0, 0.32]], 8); G.paint(base, GOLD); parts.push(base);

  // right hand: palm behind the staff (toward camera), fingers wrapping around it, thumb over the top
  const palm = G.roundedBox(0.07, 0.092, 0.034, 0.013);
  const m = new THREE.Matrix4().makeBasis(T, Y, N);
  palm.applyMatrix4(m); G.xf(palm, { x: N.x * 0.048, y: N.y * 0.048, z: N.z * 0.048 });
  skinPaint(palm); parts.push(palm);
  const fy = [0.034, 0.0115, -0.0115, -0.034];
  fy.forEach((y, i) => {
    const R = 0.034 - (i === 3 ? 0.001 : 0);
    const pts = [];
    for (let k = 0; k <= 8; k++) pts.push(arcPt(R, lerp(0.85, 5.5, k / 8), y));
    const f = G.tube(pts, 0.0112 - i * 0.0008, 0.0092 - i * 0.0008, 6, 16);
    skinPaint(f); G.bake(f, (x, yy, z, nx, ny, nz, c) => { c.multiplyScalar(0.9); });
    parts.push(f);
  });
  const thumbPts = []; for (let k = 0; k <= 6; k++) thumbPts.push(arcPt(0.036, lerp(-0.7, -2.4, k / 6), 0.056 + k * 0.001));
  const thumb = G.tube(thumbPts, 0.0125, 0.0095, 6, 10); skinPaint(thumb); parts.push(thumb);

  // forearm sleeve: bell cuff with gold trim, running away from the hand toward the (off screen) elbow
  const dArm = toLocal(0.2, -0.6, 0.72).normalize();
  const sleeve = G.revolve([[0.034, -0.012], [0.046, 0.0, 1], [0.052, 0.035], [0.07, 0.085], [0.082, 0.16], [0.078, 0.3], [0.072, 0.52], [0, 0.52]], 14,
    (th, y, r) => r * (1 + 0.055 * Math.cos(th * 5 + y * 9) * smoothstep(0.04, 0.2, y)));
  G.paint(sleeve, ROBE);
  G.bake(sleeve, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.7 + 0.5 * smoothstep(0, 0.2, y) * (1 - 0.35 * smoothstep(0.2, 0.52, y))); c.multiplyScalar(0.85 + 0.2 * smoothstep(-1, 1, ny)); if (y < 0.0) c.set(0x1a2050); });
  const trim = G.xf(G.torus(0.057, 0.006, 14, 5), { y: 0.02 }); G.paint(trim, TRIM);
  const trim2 = G.xf(G.torus(0.081, 0.005, 14, 4), { y: 0.088 }); G.paint(trim2, GOLD);
  const sl = G.merge([sleeve, trim, trim2]);
  _q.setFromUnitVectors(UP, dArm);
  sl.applyQuaternion(_q);
  G.xf(sl, { x: N.x * 0.05, y: N.y * 0.05, z: N.z * 0.05 });
  parts.push(sl);
  const staff = G.merge(parts);

  // ---------------------------------------------------------------- crystal (staff-local, centred at 0)
  const crystal = G.prep(G.revolve([[0, -0.075], [0.03, -0.03], [0.035, 0.02], [0.031, 0.045], [0, 0.1]], 6), true);
  crystal.computeVertexNormals();
  const core = G.sphere(0.017, 8, 6);
  const halo = G.plane(0.34, 0.34);

  // ---------------------------------------------------------------- left hand (wrist at origin, fingers -Z, palm normal -Y, thumb +X)
  const palmL = G.merge([
    (() => { const p = G.roundedBox(0.088, 0.028, 0.078, 0.011); G.xf(p, { z: -0.041 }); return skinPaint(p); })(),
    (() => { const w = G.cyl(0.027, 0.03, 0.04, 10); w.rotateX(Math.PI / 2); G.xf(w, { z: 0.032 }); return skinPaint(w); })(),
    ...[0.031, 0.0105, -0.0105, -0.031].map((x) => { const k = G.xf(G.sphere(0.0125, 6, 5), { x, y: 0.003, z: -0.079 }); return skinPaint(k); }),
  ]);
  const finger = (x, r, Lp, Ld) => {
    const p = G.xf(capsule(r, Lp), { x }); skinPaint(p);
    const d = G.xf(capsule(r * 0.9, Ld, 7, 0.8), { x, z: -Lp }); skinPaint(d);
    G.bake(d, (px, py, pz, nx, ny, nz, c) => { c.lerp(_c.set(0xf0b8a0), smoothstep(-Lp - Ld * 0.6, -Lp - Ld, pz) * 0.4); });
    return [p, d];
  };
  const a1 = finger(0.031, 0.0098, 0.036, 0.028), a2 = finger(0.0105, 0.0098, 0.036, 0.033);
  const b1 = finger(-0.0105, 0.0093, 0.034, 0.03), b2 = finger(-0.031, 0.0082, 0.032, 0.024);
  const fingerA0 = G.merge([a1[0], a2[0]]), fingerA1 = G.merge([a1[1].clone(), a2[1].clone()]);
  const fingerB0 = G.merge([b1[0], b2[0]]), fingerB1 = G.merge([b1[1].clone(), b2[1].clone()]);
  // distal parts are built at z=-Lp; move to joint-local space (child pivot at its own joint)
  G.xf(fingerA1, { z: 0.036 }); G.xf(fingerB1, { z: 0.034 });
  const tp = G.xf(capsule(0.0122, 0.036, 7, 0.9), {}); skinPaint(tp);
  const td = G.xf(capsule(0.0112, 0.03, 7, 0.8), { z: -0.036, rx: 0.15 }); skinPaint(td);
  const thumbL = G.merge([tp, td]);

  // left sleeve: unit length along -Z (scale.z = distance); open bell at the wrist end (z = -1)
  const bell = G.revolve([[0, 0], [0.034, 0.0, 1], [0.04, 0.3], [0.046, 0.6], [0.06, 0.82], [0.082, 0.925], [0.076, 0.985], [0.045, 1.0]], 14,
    (th, y, r) => r * (1 + 0.06 * Math.cos(th * 5 + y * 7) * smoothstep(0.1, 0.5, y)));
  G.paint(bell, ROBE);
  G.bake(bell, (x, y, z, nx, ny, nz, c) => { c.multiplyScalar(0.55 + 0.55 * smoothstep(0, 0.85, y)); c.multiplyScalar(0.85 + 0.2 * smoothstep(-1, 1, ny)); });
  const bt = G.xf(G.torus(0.088, 0.006, 14, 5), { y: 0.955 }); G.paint(bt, TRIM);
  const bt2 = G.xf(G.torus(0.07, 0.004, 14, 4), { y: 0.86 }); G.paint(bt2, GOLD);
  const sleeveL = G.merge([bell, bt, bt2]);
  sleeveL.rotateX(-Math.PI / 2);

  return { staff, crystal, core, halo, palmL, fingerA0, fingerA1, fingerB0, fingerB1, thumbL, sleeveL, grip: STAFF_ROT.clone() };
}

function setMatColor(mat, hex, intensity) {
  if (mat.uniforms && mat.uniforms.uColor) { mat.uniforms.uColor.value.set(hex); if (mat.uniforms.uIntensity) mat.uniforms.uIntensity.value = intensity; }
  else if (mat.color) { mat.color.set(hex).multiplyScalar(intensity); }
}

export class FirstPersonRig {
  constructor(mats) {
    if (!SHARED) SHARED = buildShared();
    const S = SHARED;
    this.mats = mats;
    this.object = new THREE.Group();
    this.object.name = 'fp-rig';
    const toon = mats.toon({ vertexColors: true, rim: 0.55, rimColor: 0xffc8a0 });
    const mk = (g, m, order = 0) => { const o = new THREE.Mesh(g, m); o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false; o.renderOrder = order; return o; };

    this.bob = new THREE.Group();
    this.object.add(this.bob);

    // right: staff + hand + sleeve (single mesh)
    this.staffRoot = new THREE.Group();
    this.staffRoot.position.copy(GRIP);
    this.bob.add(this.staffRoot);
    this.staffPivot = new THREE.Group();
    this.staffPivot.rotation.copy(STAFF_ROT);
    this.staffPivot.scale.setScalar(1.3);
    this.staffRoot.add(this.staffPivot);
    this.staffPivot.add(mk(S.staff, toon));

    this.anchor = new THREE.Group();
    this.anchor.position.y = CRYSTAL_Y;
    this.staffPivot.add(this.anchor);
    this.baseColor = 0x7fd8ff;
    this.flareColor = new THREE.Color(0xffffff);
    this.flare = 0;
    this.crystalMat = mats.crystal({ color: this.baseColor, intensity: 1.6 }).clone();
    this.coreMat = mats.glow({ color: this.baseColor, intensity: 3, unique: true });
    this.haloMat = mats.glow({ color: this.baseColor, intensity: 1.1, opacity: 0.55, map: mats.textures ? mats.textures.soft : null, unique: true });
    this.haloMat.depthWrite = false;
    this.crystal = mk(S.crystal, this.crystalMat, 2);
    this.core = mk(S.core, this.coreMat, 3);
    this.halo = mk(S.halo, this.haloMat, 4);
    this.anchor.add(this.crystal, this.core, this.halo);

    // left arm: sleeve scaled to reach the wrist target; hand with finger curl groups
    this.armL = new THREE.Group();
    this.armL.position.copy(ELBOW_L);
    this.armL.add(mk(S.sleeveL, toon));
    this.bob.add(this.armL);
    this.handL = new THREE.Group();
    this.bob.add(this.handL);
    this.handL.add(mk(S.palmL, toon));
    const piv = (z, x = 0) => { const g = new THREE.Group(); g.position.set(x, 0, z); return g; };
    this.fA0 = piv(-0.08); this.fA0.add(mk(S.fingerA0, toon)); this.handL.add(this.fA0);
    this.fA1 = piv(-0.036); this.fA1.add(mk(S.fingerA1, toon)); this.fA0.add(this.fA1);
    this.fB0 = piv(-0.08); this.fB0.add(mk(S.fingerB0, toon)); this.handL.add(this.fB0);
    this.fB1 = piv(-0.034); this.fB1.add(mk(S.fingerB1, toon)); this.fB0.add(this.fB1);
    this.thumb = piv(-0.018, 0.034); this.thumb.add(mk(S.thumbL, toon)); this.handL.add(this.thumb);
    this.handL.scale.setScalar(1.22);

    // animation state
    this.phase = 0; this.walk = 0; this.draw = 0; this.recoil = 0; this.recoilV = 0; this.hitK = 0; this.curlKick = 0;
    this.tx = REST_L.x; this.ty = REST_L.y; this.tz = REST_L.z;
    this.wrist = 0.3; this.curlA = -0.5; this.curlB = -0.55; this.curlT = -0.35; this.spread = 0;
    this.visible = true;
    this._time = 0;
    this.update(0, { move01: 0, drawing: false, drawX: 0, drawY: 0, time: 0 });
  }

  update(dt, { move01 = 0, drawing = false, drawX = 0, drawY = 0, time = this._time + dt } = {}) {
    this._time = time;
    const t = time;
    // blends
    this.draw = damp(this.draw, drawing ? 1 : 0, drawing ? 14 : 8, dt);
    this.walk = damp(this.walk, move01, 8, dt);
    this.phase += dt * (5.2 + 3.2 * this.walk) * (0.2 + this.walk);
    this.hitK = Math.max(0, this.hitK - dt * 4.5);
    this.flare = Math.max(0, this.flare - dt * 2.4);
    this.curlKick = Math.max(0, this.curlKick - dt * 5);
    // recoil spring
    this.recoilV += (-120 * this.recoil - 14 * this.recoilV) * dt;
    this.recoil += this.recoilV * dt;
    const rc = this.recoil, dw = this.draw, wk = this.walk;

    // body sway: breathing + walk bob + flinch
    const breath = Math.sin(t * 1.7);
    const bobX = Math.sin(this.phase) * 0.011 * wk + Math.sin(t * 0.8) * 0.0025;
    const bobY = (Math.abs(Math.sin(this.phase)) - 0.5) * -0.02 * wk + breath * 0.0035;
    this.bob.position.set(bobX, bobY - this.hitK * 0.03, this.hitK * 0.05);
    this.bob.rotation.set(this.hitK * 0.1 + Math.sin(this.phase * 2) * 0.004 * wk, Math.sin(this.phase) * 0.012 * wk, this.hitK * (Math.sin(t * 40) * 0.03) + Math.sin(t * 0.9) * 0.004 + Math.sin(this.phase) * 0.006 * wk);

    // staff: lowers a touch while drawing, thrusts forward on cast
    this.staffRoot.position.set(GRIP.x + dw * 0.02, GRIP.y - dw * 0.045 - rc * 0.02, GRIP.z - rc * 0.1 + dw * 0.02);
    this.staffPivot.rotation.set(STAFF_ROT.x + rc * 0.12 + dw * 0.18, STAFF_ROT.y, STAFF_ROT.z + dw * 0.1 - rc * 0.04);

    // crystal glow
    const bright = 1 + dw * 0.55 + this.flare * 2.2 + breath * 0.06;
    this.coreMat.color.set(this.baseColor).lerp(this.flareColor, clamp(this.flare, 0, 1)).multiplyScalar(2.6 * bright);
    this.haloMat.color.set(this.baseColor).lerp(this.flareColor, clamp(this.flare, 0, 1) * 0.8).multiplyScalar(0.9 * bright);
    this.haloMat.opacity = clamp(0.5 + dw * 0.2 + this.flare * 0.5, 0, 1);
    setMatColor(this.crystalMat, _c.set(this.baseColor).lerp(this.flareColor, clamp(this.flare * 0.6, 0, 1)).getHex(), 1.4 + dw * 0.5 + this.flare * 2.5);
    const hs = 1 + this.flare * 0.8 + dw * 0.15 + Math.sin(t * 3.1) * 0.05;
    this.halo.scale.set(hs, hs, 1);
    const cs = 1 + this.flare * 0.25;
    this.crystal.scale.setScalar(cs);
    this.crystal.rotation.y = t * 0.8;
    // keep the halo facing the camera (rig has ~no rotation): undo the parent chain rotation
    _q.copy(this.staffPivot.quaternion).premultiply(this.staffRoot.quaternion).premultiply(this.bob.quaternion).invert();
    this.halo.quaternion.copy(_q);

    // left hand target (view space): rests low-left, rises toward the drawing point
    const tx = lerp(REST_L.x, clamp(drawX, -1, 1) * 0.4, dw);
    const ty = lerp(REST_L.y, -0.03 + clamp(drawY, -1, 1) * 0.24, dw);
    const tz = lerp(REST_L.z, -0.68, dw);
    const k = 1 - Math.exp(-16 * dt);
    this.tx += (tx - this.tx) * k; this.ty += (ty - this.ty) * k; this.tz += (tz - this.tz) * k;
    const sway = Math.sin(t * 1.3) * 0.004 * (1 - dw) + Math.sin(t * 9) * 0.0015 * dw;
    _v.set(this.tx + sway, this.ty + Math.cos(t * 1.1) * 0.004 * (1 - dw), this.tz);
    _v2.copy(_v).sub(ELBOW_L);
    const dist = _v2.length();
    _v2.multiplyScalar(1 / dist);
    _q.setFromUnitVectors(FWD, _v2);
    this.armL.quaternion.copy(_q);
    this.armL.scale.set(1, 1, dist);
    this.handL.position.copy(_v);
    // wrist tilt + roll toward the drawing point
    const wristTarget = lerp(0.28, 1.05, dw) - this.curlKick * 0.15;
    this.wrist += (wristTarget - this.wrist) * k;
    _e.set(this.wrist, 0, -clamp(drawX, -1, 1) * 0.25 * dw, 'XYZ');
    _q2.setFromEuler(_e);
    this.handL.quaternion.copy(_q).multiply(_q2);
    // finger curl groups: relaxed -> open palm while drawing; brief fist on cast
    const ck = this.curlKick;
    const curlA = lerp(-0.55, 0.06, dw) - ck * 1.0, curlB = lerp(-0.62, 0.02, dw) - ck * 1.0, curlT = lerp(-0.3, 0.12, dw) - ck * 0.6;
    const spread = dw * 0.07;
    this.curlA += (curlA - this.curlA) * k; this.curlB += (curlB - this.curlB) * k; this.curlT += (curlT - this.curlT) * k;
    this.fA0.rotation.set(this.curlA, spread, 0); this.fA1.rotation.x = this.curlA * 1.25 - 0.05;
    this.fB0.rotation.set(this.curlB, -spread, 0); this.fB1.rotation.x = this.curlB * 1.25 - 0.05;
    this.thumb.rotation.set(this.curlT * 0.5, lerp(-0.2, -0.6 - 0.2, dw), lerp(0.1, 0.3, dw));
  }

  castRecoil(strength01 = 1, colorHex = 0xffffff) {
    const s = clamp(strength01, 0, 1.5);
    this.recoilV += 7 * s;
    this.flare = Math.min(1.2, this.flare + 0.7 + 0.3 * s);
    this.flareColor.set(colorHex);
    this.curlKick = Math.min(1, this.curlKick + 0.8);
  }

  hit() { this.hitK = 1; }

  setCrystalColor(hex) { this.baseColor = hex; }

  getCrystalWorldPosition(out) {
    this.object.updateWorldMatrix(true, false);
    this.bob.updateWorldMatrix(false, true);
    return this.anchor.getWorldPosition(out);
  }

  setVisible(v) { this.visible = !!v; this.object.visible = this.visible; }

  dispose() {
    this.crystalMat.dispose(); this.coreMat.dispose(); this.haloMat.dispose();
    if (this.object.parent) this.object.parent.remove(this.object);
  }
}
