import { THREE, loadGlb } from './load.mjs';
const m = await loadGlb(process.argv[2]); const sc = m.scene; const B = n => sc.getObjectByName('mixamorig' + n);
const mixer = new THREE.AnimationMixer(sc), v = new THREE.Vector3();
const [name, t0, t1] = [process.argv[3], +process.argv[4], +process.argv[5]];
const c = m.animations.find(a => a.name === name); mixer.clipAction(c).play();
const R = [];
for (let i = 0; i / 60 <= c.duration; i++) { const t = i / 60; mixer.setTime(t); sc.updateMatrixWorld(true);
  const y = n => B(n).getWorldPosition(v).y;
  R.push({ t, l: Math.min(y('LeftToeBase'), y('LeftFoot') - 0.06), r: Math.min(y('RightToeBase'), y('RightFoot') - 0.06), hip: y('Hips'), rh: y('RightHand'), lh: y('LeftHand') }); }
const fl = Math.min(...R.map(r => Math.min(r.l, r.r)));
for (const r of R) if (r.t >= t0 && r.t <= t1 && Math.round(r.t * 60) % 2 === 0) console.log([r.t, r.l - fl, r.r - fl, r.hip, r.rh, r.lh].map(x => x.toFixed(3)).join(' '));
