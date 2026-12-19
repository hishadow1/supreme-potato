// Procedural modelling helpers for RUNE DUEL ("Small Magic" look).
// Convention: every geometry leaving this module has attributes position, normal, uv and color (rgb, linear),
// so any set of them can be merged into one draw call. Colour (AO, moss, gradients, painted highlights) is baked
// into the `color` attribute and rendered with mats.toon({ vertexColors: true }).
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/BufferGeometryUtils.js';
import { makeRng, clamp, lerp, smoothstep } from '../../shared/math.js';

export { makeRng, clamp, lerp, smoothstep };
export const TAU = Math.PI * 2;

const _c = new THREE.Color();
const _c2 = new THREE.Color();
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

// ---------------------------------------------------------------------------------------------
// Noise (deterministic value noise, position based so welded vertices stay consistent)
// ---------------------------------------------------------------------------------------------
function hash3(ix, iy, iz, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1274126177) + Math.imul(seed, 2147483629)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function noise3(x, y, z, seed = 0) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const a = lerp(hash3(ix, iy, iz, seed), hash3(ix + 1, iy, iz, seed), ux);
  const b = lerp(hash3(ix, iy + 1, iz, seed), hash3(ix + 1, iy + 1, iz, seed), ux);
  const c = lerp(hash3(ix, iy, iz + 1, seed), hash3(ix + 1, iy, iz + 1, seed), ux);
  const d = lerp(hash3(ix, iy + 1, iz + 1, seed), hash3(ix + 1, iy + 1, iz + 1, seed), ux);
  return lerp(lerp(a, b, uy), lerp(c, d, uy), uz);
}

export function fbm3(x, y, z, seed = 0, oct = 3) {
  let a = 0, amp = 0.5, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) { a += amp * noise3(x * f, y * f, z * f, seed + i * 17); norm += amp; amp *= 0.5; f *= 2.03; }
  return a / norm;
}

export const noise2 = (x, z, seed = 0) => noise3(x, 0.5, z, seed);

// ---------------------------------------------------------------------------------------------
// Normalising + transforming
// ---------------------------------------------------------------------------------------------
/** Ensure position/normal/uv/color only (indexed geometry stays indexed; `flat` forces non-indexed). */
export function prep(g, flat = false) {
  if (g.index && flat) { const n = g.toNonIndexed(); g.dispose(); g = n; }
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  if (!g.attributes.color || g.attributes.color.itemSize !== 3) {
    const a = new Float32Array(count * 3).fill(1);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  }
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv' && k !== 'color') g.deleteAttribute(k);
  g.clearGroups();
  return g;
}

/** In-place affine transform: scale (s or sx/sy/sz), then Euler XYZ rotation, then translation. */
export function xf(g, o = {}) {
  const s = o.s ?? 1;
  _e.set(o.rx || 0, o.ry || 0, o.rz || 0, 'XYZ');
  _q.setFromEuler(_e);
  _m4.compose(_v.set(o.x || 0, o.y || 0, o.z || 0), _q, _s.set(o.sx ?? s, o.sy ?? s, o.sz ?? s));
  g.applyMatrix4(_m4);
  return g;
}

/** Clone + place (translation, yaw, uniform scale). */
export function place(g, x, y, z, ry = 0, s = 1) {
  return xf(g.clone(), { x, y, z, ry, s });
}

export function mat4(x, y, z, ry = 0, s = 1) {
  _e.set(0, ry, 0, 'XYZ'); _q.setFromEuler(_e);
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _q.clone(), new THREE.Vector3(s, s, s));
}

/** Merge a list of geometries (any mix) into one. Disposes inputs. */
export function merge(list, weld = false) {
  let prepped = list.map((g) => prep(g));
  if (prepped.some((g) => !g.index) && prepped.some((g) => g.index)) prepped = prepped.map((g) => (g.index ? prep(g, true) : g));
  let out = prepped.length === 1 ? prepped[0] : mergeGeometries(prepped, false);
  if (prepped.length > 1) for (const g of prepped) g.dispose();
  if (weld) { const w = mergeVertices(out, 1e-4); out.dispose(); out = w; }
  return out;
}

export function mesh(g, material, { cast = false, receive = false, cull = true, name = '' } = {}) {
  const m = new THREE.Mesh(g, material);
  m.castShadow = cast; m.receiveShadow = receive; m.frustumCulled = cull;
  if (name) m.name = name;
  return m;
}

/** Collects geometry into named buckets, merged per bucket on build(). */
export class Batch {
  constructor() { this.b = new Map(); }
  add(name, g, matrix = null) {
    if (matrix) g.applyMatrix4(matrix);
    let a = this.b.get(name);
    if (!a) { a = []; this.b.set(name, a); }
    a.push(g);
    return g;
  }
  count(name) { return (this.b.get(name) || []).length; }
  build(name, weld = false) {
    const a = this.b.get(name);
    if (!a || !a.length) return null;
    this.b.delete(name);
    return merge(a, weld);
  }
}

export function triCount(g) { return (g.index ? g.index.count : g.attributes.position.count) / 3; }

// ---------------------------------------------------------------------------------------------
// Vertex-colour baking
// ---------------------------------------------------------------------------------------------
export function paint(g, hex) {
  _c.set(hex);
  const col = g.attributes.color;
  for (let i = 0; i < col.count; i++) col.setXYZ(i, _c.r, _c.g, _c.b);
  return g;
}

/** fn(x,y,z,nx,ny,nz,c) mutates the THREE.Color c (current vertex colour). */
export function bake(g, fn) {
  const p = g.attributes.position, n = g.attributes.normal, col = g.attributes.color;
  for (let i = 0; i < p.count; i++) {
    _c.setRGB(col.getX(i), col.getY(i), col.getZ(i));
    fn(p.getX(i), p.getY(i), p.getZ(i), n.getX(i), n.getY(i), n.getZ(i), _c);
    col.setXYZ(i, _c.r, _c.g, _c.b);
  }
  return g;
}

/** Replace colour with a vertical gradient hexA (at y0) -> hexB (at y1). */
export function gradY(g, y0, y1, hexA, hexB) {
  const a = new THREE.Color(hexA), b = new THREE.Color(hexB);
  return bake(g, (x, y, z, nx, ny, nz, c) => c.copy(a).lerp(b, smoothstep(y0, y1, y)));
}

/** Multiply brightness: k0 at y0 -> k1 at y1 (baked ambient occlusion toward crevices / ground). */
export function shadeY(g, y0, y1, k0, k1) {
  return bake(g, (x, y, z, nx, ny, nz, c) => c.multiplyScalar(lerp(k0, k1, smoothstep(y0, y1, y))));
}

/** Blend current colour toward hex by amt. */
export function tint(g, hex, amt) {
  _c2.set(hex);
  return bake(g, (x, y, z, nx, ny, nz, c) => c.lerp(_c2, amt));
}

export function mulColor(g, hex) {
  _c2.set(hex);
  return bake(g, (x, y, z, nx, ny, nz, c) => c.multiply(_c2));
}

/** Hand-painted look: low-frequency colour/brightness variation (warm vs cool drift). */
export function noiseTint(g, scale = 1.5, amt = 0.2, seed = 0) {
  return bake(g, (x, y, z, nx, ny, nz, c) => {
    const n = fbm3(x * scale, y * scale, z * scale, seed, 2) - 0.5;
    const k = 1 + n * amt * 2;
    c.r *= k * (1 + n * amt * 0.6);
    c.g *= k;
    c.b *= k * (1 - n * amt * 0.6);
  });
}

/** Moss on up-facing surfaces (with noisy edge) and slow drip down side faces. */
export function mossTop(g, { moss = 0x5f9a4a, mossDark = 0x3c6b38, thr = 0.5, scale = 2.2, seed = 0, amt = 1, minY = -1e9 } = {}) {
  const m1 = new THREE.Color(moss), m2 = new THREE.Color(mossDark);
  return bake(g, (x, y, z, nx, ny, nz, c) => {
    if (y < minY) return;
    const n = fbm3(x * scale, y * scale, z * scale, seed, 3);
    const k = smoothstep(thr, thr + 0.18, ny + (n - 0.5) * 0.7) * amt;
    if (k <= 0) return;
    _c2.copy(m2).lerp(m1, clamp(n * 1.4 - 0.1 + ny * 0.3, 0, 1));
    c.lerp(_c2, k);
  });
}

/** Per-triangle brightness jitter (needs non-indexed geometry; run before welding). */
export function faceJitter(g, amt = 0.1, seed = 0) {
  const col = g.attributes.color;
  const rng = makeRng(seed + 99);
  for (let i = 0; i + 2 < col.count; i += 3) {
    const k = 1 + (rng() - 0.5) * 2 * amt;
    const w = (rng() - 0.5) * amt * 0.5;
    for (let j = 0; j < 3; j++) col.setXYZ(i + j, col.getX(i + j) * (k + w), col.getY(i + j) * k, col.getZ(i + j) * (k - w));
  }
  return g;
}

/** Painted key-light: warm tint facing (lx,ly,lz), cool tint away. Apply in world space. */
export function paintLight(g, lx, ly, lz, warmHex = 0xffd9a8, coolHex = 0x6a6ad0, amt = 0.16) {
  const len = Math.hypot(lx, ly, lz) || 1;
  lx /= len; ly /= len; lz /= len;
  const w = new THREE.Color(warmHex), cl = new THREE.Color(coolHex);
  return bake(g, (x, y, z, nx, ny, nz, c) => {
    const d = nx * lx + ny * ly + nz * lz;
    _c2.copy(d > 0 ? w : cl);
    const k = Math.abs(d) * amt;
    c.r *= 1 + (_c2.r - 0.5) * k * 2; c.g *= 1 + (_c2.g - 0.5) * k * 2; c.b *= 1 + (_c2.b - 0.5) * k * 2;
  });
}

// ---------------------------------------------------------------------------------------------
// Shapes (all return prepped geometries with white vertex colour)
// ---------------------------------------------------------------------------------------------
/** Box with beveled (rounded) edges, centred on the origin. r = bevel radius. */
export function roundedBox(w, h, d, r = 0.05) {
  r = Math.min(r, Math.min(w, h, d) * 0.45);
  const g = new THREE.BoxGeometry(w, h, d, 3, 3, 3);
  const p = g.attributes.position, n = g.attributes.normal;
  const hx = w / 2, hy = h / 2, hz = d / 2;
  const ix = hx - r, iy = hy - r, iz = hz - r;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const qx = Math.abs(x) > hx * 0.9 ? Math.sign(x) * hx : Math.sign(x) * (Math.abs(x) < 1e-6 ? 0 : ix);
    const qy = Math.abs(y) > hy * 0.9 ? Math.sign(y) * hy : Math.sign(y) * (Math.abs(y) < 1e-6 ? 0 : iy);
    const qz = Math.abs(z) > hz * 0.9 ? Math.sign(z) * hz : Math.sign(z) * (Math.abs(z) < 1e-6 ? 0 : iz);
    const cx = clamp(qx, -ix, ix), cy = clamp(qy, -iy, iy), cz = clamp(qz, -iz, iz);
    let dx = qx - cx, dy = qy - cy, dz = qz - cz;
    const l = Math.hypot(dx, dy, dz);
    if (l > 1e-6) { dx /= l; dy /= l; dz /= l; p.setXYZ(i, cx + dx * r, cy + dy * r, cz + dz * r); n.setXYZ(i, dx, dy, dz); }
    else p.setXYZ(i, qx, qy, qz);
  }
  return prep(g);
}

/** Scale x/z by y (a tapered box / cylinder / anything). In place. */
export function taper(g, y0, y1, sx0, sz0, sx1, sz1) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const t = clamp((p.getY(i) - y0) / (y1 - y0), 0, 1);
    p.setX(i, p.getX(i) * lerp(sx0, sx1, t));
    p.setZ(i, p.getZ(i) * lerp(sz0, sz1, t));
  }
  p.needsUpdate = true;
  return g;
}

/** Bend geometry around Z axis: x offset += k * y^2 (gentle curl, e.g. crooked hats, claws). */
export function bendX(g, y0, k, kz = 0) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const t = Math.max(0, p.getY(i) - y0);
    p.setX(i, p.getX(i) + k * t * t);
    p.setZ(i, p.getZ(i) + kz * t * t);
  }
  p.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

/**
 * Surface of revolution around Y. profile: [[r, y, sharp?], ...] bottom -> top (outside = +r).
 * `sharp` duplicates the ring so the crease stays hard. mod(theta, y, r) -> new radius (flutes, folds, noise).
 */
export function revolve(profile, segs = 16, mod = null) {
  const rings = [];
  for (let i = 0; i < profile.length; i++) {
    rings.push(profile[i]);
    if (profile[i][2] && i > 0 && i < profile.length - 1) { rings.push(profile[i]); }
  }
  const pos = new Float32Array(rings.length * segs * 3);
  const uv = new Float32Array(rings.length * segs * 2);
  for (let k = 0; k < rings.length; k++) {
    const [r, y] = rings[k];
    for (let s = 0; s < segs; s++) {
      const th = (s / segs) * TAU;
      const rr = mod ? mod(th, y, r) : r;
      const o = (k * segs + s) * 3;
      pos[o] = Math.sin(th) * rr; pos[o + 1] = y; pos[o + 2] = Math.cos(th) * rr;
      uv[(k * segs + s) * 2] = s / segs; uv[(k * segs + s) * 2 + 1] = y;
    }
  }
  const idx = [];
  // strips connect ring k -> k+1 except across a duplicated (sharp) ring pair
  for (let k = 0; k < rings.length - 1; k++) {
    if (rings[k] === rings[k + 1]) continue;
    for (let s = 0; s < segs; s++) {
      const s1 = (s + 1) % segs;
      const a = k * segs + s, b = k * segs + s1, c = (k + 1) * segs + s, d = (k + 1) * segs + s1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return prep(g);
}

/** Tapered tube through points [[x,y,z],...]; radius is r0..r1 along the length (or fn(t)). Rounded tip when r1 ~ 0. */
export function tube(pts, r0, r1, radial = 6, segs = 10) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])), false, 'catmullrom', 0.5);
  const frames = curve.computeFrenetFrames(segs, false);
  const pos = new Float32Array((segs + 1) * radial * 3);
  const rf = typeof r0 === 'function' ? r0 : (t) => lerp(r0, r1, t);
  const pt = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    curve.getPointAt(t, pt);
    const r = rf(t);
    const nrm = frames.normals[i], bn = frames.binormals[i];
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * TAU, ca = Math.cos(a) * r, sa = Math.sin(a) * r;
      const o = (i * radial + j) * 3;
      pos[o] = pt.x + nrm.x * ca + bn.x * sa;
      pos[o + 1] = pt.y + nrm.y * ca + bn.y * sa;
      pos[o + 2] = pt.z + nrm.z * ca + bn.z * sa;
    }
  }
  const idx = [];
  for (let i = 0; i < segs; i++) for (let j = 0; j < radial; j++) {
    const j1 = (j + 1) % radial;
    const a = i * radial + j, b = i * radial + j1, c = (i + 1) * radial + j, d = (i + 1) * radial + j1;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return prep(g);
}

/** Beveled extrusion of a 2D outline [[x,y],...] centred on z. */
export function extrude(outline, depth = 0.1, bevel = 0.02, curveSegments = 6) {
  const shape = new THREE.Shape(outline.map((p) => new THREE.Vector2(p[0], p[1])));
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments, steps: 1 });
  g.translate(0, 0, -depth / 2);
  return prep(g);
}

/** Noise-displaced faceted rock (centred). */
export function rock(radius = 1, { detail = 1, amp = 0.28, seed = 1, sx = 1, sy = 0.8, sz = 1, freq = 1.4, flatBottom = 0 } = {}) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + amp * (fbm3(x * freq + 5, y * freq + 5, z * freq + 5, seed, 3) * 2 - 1);
    x *= k * sx * radius; y *= k * sy * radius; z *= k * sz * radius;
    if (flatBottom && y < -flatBottom * radius) y = -flatBottom * radius;
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return prep(g);
}

/** Faceted hexagonal crystal shard, base at y=0, tip at y=h. */
export function shard(r = 0.2, h = 1, seg = 6, tipFrac = 0.3) {
  const g = revolve([[0, 0], [r * 0.9, 0.0, 1], [r, h * (1 - tipFrac) * 0.15, 0], [r * 0.85, h * (1 - tipFrac)], [0, h]], seg);
  const f = prep(g, true);
  f.computeVertexNormals(); // non-indexed => flat facets
  return f;
}

export function sphere(r = 1, w = 10, h = 8) { return prep(new THREE.SphereGeometry(r, w, h)); }
export function cyl(rTop, rBot, h, seg = 10, open = false) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  g.translate(0, h / 2, 0);
  return prep(g);
}
export function cone(r, h, seg = 8) { return cyl(0, r, h, seg); }
export function torus(R, r, seg = 12, tube = 6) { const g = new THREE.TorusGeometry(R, r, tube, seg); g.rotateX(Math.PI / 2); return prep(g); }
export function ring(rIn, rOut, seg = 24) { const g = new THREE.RingGeometry(rIn, rOut, seg); g.rotateX(-Math.PI / 2); return prep(g); }
export function disc(r, seg = 24) { const g = new THREE.CircleGeometry(r, seg); g.rotateX(-Math.PI / 2); return prep(g); }
export function plane(w, h) { return prep(new THREE.PlaneGeometry(w, h)); }

/** Cheap lantern: returns { cage, glass } geometries centred so the pivot (hanging ring top) is at y=0. */
export function lanternGeoms(scale = 1, ironHex = 0x3a2c3a, goldHex = 0xf2c46d, detail = 1) {
  const seg = detail > 0 ? 6 : 4;
  const parts = [];
  const top = revolve([[0, -0.07], [0.02, -0.07, 1], [0.05, -0.04], [0.05, 0], [0, 0]], 6); parts.push(paint(top, ironHex));
  const ringTop = xf(torus(0.045, 0.012, 8, 4), { y: -0.04, rx: Math.PI / 2 }); parts.push(paint(ringTop, goldHex));
  const roof = revolve([[0, -0.2], [0.18, -0.2, 1], [0.15, -0.17], [0, -0.1]], seg); parts.push(shadeY(paint(roof, ironHex), -0.2, -0.1, 0.75, 1.05));
  const base = revolve([[0, -0.52], [0.11, -0.52, 1], [0.13, -0.47], [0.15, -0.44, 1], [0.0, -0.44]], seg); parts.push(shadeY(paint(base, ironHex), -0.52, -0.44, 0.7, 1));
  const rim = xf(torus(0.15, 0.014, seg, 4), { y: -0.2 }); parts.push(paint(rim, goldHex));
  const rim2 = xf(torus(0.15, 0.014, seg, 4), { y: -0.44 }); parts.push(paint(rim2, goldHex));
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * TAU;
    const bar = xf(cyl(0.012, 0.012, 0.24, 4), { x: Math.sin(a) * 0.15, y: -0.44, z: Math.cos(a) * 0.15 });
    parts.push(paint(bar, ironHex));
  }
  const cage = merge(parts);
  const glass = merge([xf(revolve([[0, -0.44], [0.12, -0.43], [0.145, -0.33], [0.125, -0.24], [0, -0.215]], seg), {})]);
  xf(cage, { s: scale }); xf(glass, { s: scale });
  return { cage, glass };
}

export function disposeObject(root) {
  root.traverse((o) => { if (o.geometry && o.userData.ownGeometry !== false) o.geometry.dispose(); });
}
