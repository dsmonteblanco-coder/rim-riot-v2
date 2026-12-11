// Stage A: read the CMU takes (exact glTF semantics via three r160) and resample them onto the game's event table.
// Time warp = monotone cubic (Fritsch–Carlson) through event anchors, so the warp is C1 (no speed kinks at events).
import { THREE, loadGlb } from './load.mjs';
import fs from 'fs';
const m = await loadGlb(process.argv[2]); const sc = m.scene;
const bones = []; sc.traverse(o => { if (/^mixamorig/.test(o.name)) bones.push(o); });
const mixer = new THREE.AnimationMixer(sc);
function pchip(P) { // P: [[x,y]...] monotone
  const n = P.length, d = [], s = [];
  for (let i = 0; i < n - 1; i++) d.push((P[i + 1][1] - P[i][1]) / (P[i + 1][0] - P[i][0]));
  s[0] = d[0]; s[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) s[i] = d[i - 1] * d[i] <= 0 ? 0 : 3 * (d[i - 1] + d[i]) / ((2 * d[i] + d[i - 1]) / d[i - 1] + (d[i] + 2 * d[i - 1]) / d[i]);
  return x => { let i = 0; while (i < n - 2 && x > P[i + 1][0]) i++;
    const h = P[i + 1][0] - P[i][0], t = Math.min(1, Math.max(0, (x - P[i][0]) / h)), t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * P[i][1] + (t3 - 2 * t2 + t) * h * s[i] + (-2 * t3 + 3 * t2) * P[i + 1][1] + (t3 - t2) * h * s[i + 1]; };
}
const SPEC = {
  jump: { src: 'mc_jump_shot', A: [[0, 2.62], [0.47, 3.12], [0.70, 3.433], [0.95, 3.735], [1.50, 4.30]] },
  lay:  { src: 'mc_layup',     A: [[0, 2.20], [0.20, 2.40], [0.88, 3.08], [1.23, 3.44], [1.33, 3.80], [1.83, 4.30]] },   // release just past the wrist peak (3.40) eases the 0.1 s drop
  dunk: { src: 'mc_jump_2foot', A: [[0, 5.55], [0.67, 6.25], [0.88, 6.48], [0.96, 6.57], [1.20, 6.83], [1.65, 7.28]] },
  drib: { src: 'mc_dribble',   A: [[0, 1.30], [2.10, 3.40]] },   // 0.3 s pre-roll + the 1.8 s loop window
  reach: { src: 'mc_layup', A: [[0, 3.40], [1 / 60, 3.4001]] },
  slam:  { src: 'mc_layup', A: [[0, 3.56], [1 / 60, 3.5601]] },
};
const FPS = 60, out = { fps: FPS, bones: bones.map(b => b.name), clips: {} };
for (const [k, S] of Object.entries(SPEC)) {
  const clip = m.animations.find(a => a.name === S.src), act = mixer.clipAction(clip); act.play();
  const W = pchip(S.A), dur = S.A[S.A.length - 1][0], N = Math.round(dur * FPS) + 1, F = [];
  for (let i = 0; i < N; i++) { const t = Math.min(dur, i / FPS); mixer.setTime(W(t)); sc.updateMatrixWorld(true);
    const fr = { s: +W(t).toFixed(4), q: {}, hp: sc.getObjectByName('mixamorigHips').position.toArray() };
    for (const b of bones) fr.q[b.name] = b.quaternion.toArray(); F.push(fr); }
  act.stop(); mixer.uncacheAction(clip);
  out.clips[k] = { src: S.src, anchors: S.A, frames: F };
  console.log(k, S.src, 'frames', N, 'src', F[0].s, '→', F[N - 1].s);
}
out.srcRest = { hipsY: 1.136 };
fs.writeFileSync(process.argv[3], JSON.stringify(out));
