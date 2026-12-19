// Guide spirit for the tutorial: a warm glowing orb with a soft face, orbiting rings and sparkles. It always faces the
// camera (billboarded face), drifts toward setTarget() with a springy follow, bobs, and "talks" on pulse().
import * as THREE from 'three';
import * as G from './geo.js';
import { PALETTE } from '../../shared/constants.js';
import { clamp, lerp, smoothstep } from '../../shared/math.js';

const TAU = Math.PI * 2;

let SHARED = null;

function build() {
  const core = G.sphere(0.15, 16, 12);
  const halo = G.plane(1, 1);
  // face: eyes and mouth are flat quads (billboarded) just in front of the core, drawn with vertex colours
  const eyeParts = [];
  for (const sx of [-1, 1]) {
    const e = G.xf(G.sphere(0.024, 8, 6), { x: sx * 0.05, y: 0.025, z: 0.152, sx: 0.8, sy: 1.25, sz: 0.25 });
    G.paint(e, 0x241a46); eyeParts.push(e);
    const sh = G.xf(G.sphere(0.008, 5, 4), { x: sx * 0.05 + 0.006, y: 0.04, z: 0.158, sz: 0.3 });
    G.paint(sh, 0xffffff); eyeParts.push(sh);
  }
  const eyes = G.merge(eyeParts);
  const mouthParts = [];
  const smile = G.tube([[-0.036, -0.03, 0.15], [0, -0.052, 0.156], [0.036, -0.03, 0.15]], 0.006, 0.006, 5, 6);
  G.paint(smile, 0x241a46); mouthParts.push(smile);
  for (const sx of [-1, 1]) {
    const ch = G.xf(G.sphere(0.02, 6, 4), { x: sx * 0.085, y: -0.022, z: 0.135, sz: 0.2, sy: 0.7 });
    G.paint(ch, 0xff9fb8); mouthParts.push(ch);
  }
  const mouth = G.merge(mouthParts);
  const ringA = G.torus(0.27, 0.0065, 40, 5);
  const ringB = G.torus(0.34, 0.005, 40, 5);
  const sparkParts = [];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU;
    const r = 0.3 + (i % 3) * 0.04;
    const s = G.xf(G.sphere(0.011 + (i % 2) * 0.004, 5, 4), { x: Math.cos(a) * r, y: Math.sin(i * 1.7) * 0.07, z: Math.sin(a) * r });
    sparkParts.push(s);
  }
  const sparks = G.merge(sparkParts);
  return { core, halo, eyes, mouth, ringA, ringB, sparks };
}

export function createGuideOrb(mats) {
  if (!SHARED) SHARED = build();
  const S = SHARED;
  const root = new THREE.Group();
  root.name = 'guide-orb';
  const body = new THREE.Group();
  root.add(body);

  const coreMat = mats.glow({ color: 0xffd08a, intensity: 1.0, unique: true });
  const haloMat = mats.glow({ color: 0xffb35c, intensity: 1.2, opacity: 0.55, map: mats.textures ? mats.textures.soft : null, unique: true });
  haloMat.depthWrite = false;
  const halo2Mat = mats.glow({ color: PALETTE.rune, intensity: 0.8, opacity: 0.25, map: mats.textures ? mats.textures.soft : null, unique: true });
  halo2Mat.depthWrite = false;
  const faceMat = mats.glow({ color: 0xffffff, intensity: 1, additive: false, vertexColors: true, unique: true });
  const ringMat = mats.glow({ color: 0xffd9a8, intensity: 1.5, opacity: 0.9 });
  const sparkMat = mats.glow({ color: 0xfff3d0, intensity: 2.2 });

  const core = new THREE.Mesh(S.core, coreMat);
  body.add(core);
  const billboard = (mesh) => {
    mesh.onBeforeRender = (renderer, scene, camera) => { mesh.quaternion.copy(camera.quaternion); };
    return mesh;
  };
  const halo = billboard(new THREE.Mesh(S.halo, haloMat)); halo.scale.setScalar(1.1); halo.renderOrder = 5;
  const halo2 = billboard(new THREE.Mesh(S.halo, halo2Mat)); halo2.scale.setScalar(1.9); halo2.renderOrder = 4;
  body.add(halo, halo2);
  // face meshes are children of a group that faces the camera; the core is a sphere so any orientation matches
  const faceGroup = new THREE.Group();
  body.add(faceGroup);
  const eyes = new THREE.Mesh(S.eyes, faceMat);
  const mouth = new THREE.Mesh(S.mouth, faceMat);
  faceGroup.add(eyes, mouth);
  eyes.onBeforeRender = (renderer, scene, camera) => { faceGroup.quaternion.copy(camera.quaternion); };

  const gyroA = new THREE.Group(), gyroB = new THREE.Group();
  body.add(gyroA, gyroB);
  gyroA.add(new THREE.Mesh(S.ringA, ringMat));
  gyroB.add(new THREE.Mesh(S.ringB, ringMat));
  const sparks = new THREE.Mesh(S.sparks, sparkMat);
  body.add(sparks);
  body.traverse((o) => { o.frustumCulled = false; });

  const pos = new THREE.Vector3(), vel = new THREE.Vector3(), target = new THREE.Vector3();
  let init = false, talk = 0, flash = 0, blink = 0, nextBlink = 2, t = 0;

  return {
    object: root,
    update(dt, time) {
      t = time;
      if (!init) { init = true; pos.copy(root.position); target.copy(root.position); vel.set(0, 0, 0); }
      // springy follow
      const k = 16, c = 6.2;
      vel.x += ((target.x - pos.x) * k - vel.x * c) * dt;
      vel.y += ((target.y - pos.y) * k - vel.y * c) * dt;
      vel.z += ((target.z - pos.z) * k - vel.z * c) * dt;
      pos.addScaledVector(vel, dt);
      const bob = Math.sin(time * 2.1) * 0.07 + Math.sin(time * 3.3) * 0.02;
      root.position.set(pos.x + Math.sin(time * 1.2) * 0.03, pos.y + bob, pos.z + Math.cos(time * 0.9) * 0.03);
      const speed = vel.length();
      body.rotation.z = clamp(-vel.x * 0.05, -0.3, 0.3);
      body.rotation.x = clamp(vel.z * 0.05, -0.3, 0.3);

      talk = Math.max(0, talk - dt * 1.6); flash = Math.max(0, flash - dt * 2.4);
      blink -= dt; nextBlink -= dt;
      if (nextBlink <= 0) { blink = 0.14; nextBlink = 2 + Math.random() * 3; }
      const talkAmp = smoothstep(0, 0.25, talk);
      const pop = 1 + flash * 0.28 + Math.sin(time * 14) * 0.02 * talkAmp;
      core.scale.setScalar(pop);
      const glow = 1 + 0.12 * Math.sin(time * 3) + flash * 1.5 + talkAmp * 0.2;
      coreMat.color.set(0xffd08a).multiplyScalar(1.0 * glow);
      haloMat.color.set(0xffb35c).multiplyScalar(0.8 * glow);
      haloMat.opacity = clamp(0.32 + flash * 0.4, 0, 1);
      const hs = 1.1 + flash * 0.5 + Math.sin(time * 2.4) * 0.05;
      halo.scale.setScalar(hs); halo2.scale.setScalar(1.9 + flash * 0.7 + speed * 0.05);
      eyes.scale.y = blink > 0 ? 0.12 : 1;
      mouth.scale.y = talkAmp > 0 ? 1 + Math.abs(Math.sin(time * 18)) * 1.6 * talkAmp : 1;
      gyroA.rotation.set(time * 0.9, time * 0.4, 0.5);
      gyroB.rotation.set(0.9, -time * 0.7, time * 0.3);
      const rs = 1 + flash * 0.25;
      gyroA.scale.setScalar(rs); gyroB.scale.setScalar(rs);
      sparks.rotation.y = time * 1.3;
      sparks.rotation.z = Math.sin(time * 0.7) * 0.25;
    },
    pulse() { talk = 1.2; flash = 1; },
    setTarget(x, y, z) { target.set(x, y, z); if (!init) { pos.set(x, y, z); init = true; } },
    dispose() {
      coreMat.dispose(); haloMat.dispose(); halo2Mat.dispose(); faceMat.dispose();
      if (root.parent) root.parent.remove(root);
    },
  };
}
