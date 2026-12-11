import { THREE, loadGlb } from './load.mjs';
const m = await loadGlb(process.argv[2]);
const sc = m.scene; const B = n => sc.getObjectByName('mixamorig' + n);
const mixer = new THREE.AnimationMixer(sc), v = new THREE.Vector3();
const f = x => x.toFixed(2);
for (const c of m.animations) {
  if (!process.argv.slice(3).includes(c.name)) continue;
  const a = mixer.clipAction(c); a.play(); const R = [];
  for (let i = 0, t = 0; t <= c.duration + 1e-6; i++, t = i / 30) {
    mixer.setTime(t); sc.updateMatrixWorld(true);
    const g = n => B(n).getWorldPosition(v).clone();
    R.push({ t, h: g('Hips'), rh: g('RightHand'), lh: g('LeftHand'), lf: g('LeftFoot'), rf: g('RightFoot'), hd: g('Head') });
  }
  a.stop(); mixer.uncacheAction(c);
  const mins = k => R.filter((r, i) => i > 0 && i < R.length - 1 && r[k].y < R[i - 1][k].y && r[k].y <= R[i + 1][k].y).map(r => f(r.t) + '@' + f(r[k].y));
  const maxs = k => R.filter((r, i) => i > 1 && i < R.length - 2 && r[k].y > R[i - 2][k].y + 0.005 && r[k].y >= R[i + 2][k].y + 0.005 && r[k].y >= R[i-1][k].y && r[k].y >= R[i+1][k].y).map(r => f(r.t) + '@' + f(r[k].y));
  const fl = Math.min(...R.map(r => Math.min(r.lf.y, r.rf.y)));
  const air = R.filter(r => Math.min(r.lf.y, r.rf.y) > fl + 0.08).map(r => r.t);
  const spans = []; for (const t of air) { const s = spans[spans.length - 1]; if (s && t - s[1] < 0.05) s[1] = t; else spans.push([t, t]); }
  const hip = R.map(r => r.h);
  console.log(`== ${c.name} dur ${f(c.duration)} hipXZ range x ${f(Math.min(...hip.map(p => p.x)))}..${f(Math.max(...hip.map(p => p.x)))} z ${f(Math.min(...hip.map(p => p.z)))}..${f(Math.max(...hip.map(p => p.z)))} hipY ${f(Math.min(...hip.map(p => p.y)))}..${f(Math.max(...hip.map(p => p.y)))} floorFoot ${f(fl)}`);
  console.log('  RH min', mins('rh').join(' ')); console.log('  LH min', mins('lh').join(' '));
  console.log('  RH max', maxs('rh').join(' ')); console.log('  LH max', maxs('lh').join(' '));
  console.log('  hips max', maxs('h').join(' '), ' min', mins('h').join(' '));
  console.log('  airborne (both feet >8cm)', spans.map(s => f(s[0]) + '-' + f(s[1])).join(' '));
}
