// Dev check: reports props that overlap and spawns that sit too close to colliders.
import { PROPS, COLLIDERS, SPAWNS } from '../shared/arena-layout.js';

const pts = PROPS.filter((p) => p.kind !== 'runeCircle' && p.kind !== 'stairs');
let issues = 0;
for (let i = 0; i < pts.length; i++) {
  for (let j = i + 1; j < pts.length; j++) {
    const a = pts[i], b = pts[j];
    const d = Math.hypot(a.x - b.x, a.z - b.z);
    if (d < 3) { issues++; console.log('props close:', a.kind, b.kind, d.toFixed(2)); }
  }
}
for (const s of SPAWNS) {
  for (const c of COLLIDERS) {
    const d = Math.hypot(s.x - c.x, s.z - c.z);
    if (d < 2.5) { issues++; console.log('spawn close to collider:', c.type, d.toFixed(2)); }
  }
}
console.log(`${PROPS.length} props, ${COLLIDERS.length} colliders, ${issues} layout issues`);
process.exit(issues ? 1 : 0);
