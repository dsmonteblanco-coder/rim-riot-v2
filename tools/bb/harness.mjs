// In-game check: the real applyBb() + armClampClip() from game.js retarget hooper_bb.glb onto the hooper rig,
// then every clip is sampled at 120 Hz on the rig and measured: event timing, jitter/pops, foot slide, loop seam, chest.
import { THREE, loadGlb } from './load.mjs';
import fs from 'fs';
const [rigP, bbP, gameP, outP] = process.argv.slice(2);  // argv[6]: bb_report.json
const G = fs.readFileSync(gameP, 'utf8');
const a = G.indexOf('const ARMLIM'), b = G.indexOf('// Dribble clip time for a ball phase');
const { applyBb, BB } = new Function('THREE', G.slice(a, b) + '\nreturn { applyBb, BB, armClampClip };')(THREE);
const rig = await loadGlb(rigP), bb = await loadGlb(bbP);
const clips = {}; for (const c of rig.animations) clips[c.name] = c;
applyBb(rig.scene, bb, clips);
const sc = rig.scene, B = n => sc.getObjectByName('mixamorig' + n);
const mixer = new THREE.AnimationMixer(sc);
const HZ = 120, v = new THREE.Vector3();
const JOINTS = ['Hips', 'Head', 'RightHand', 'LeftHand', 'RightForeArm', 'LeftForeArm', 'RightFoot', 'LeftFoot', 'RightToeBase', 'LeftToeBase', 'RightLeg', 'LeftLeg'];
const BONES = []; sc.traverse(o => { if (/^mixamorig/.test(o.name) && !/Hand[A-Z]|_End|Toe_End/.test(o.name)) BONES.push(o); });
sc.updateMatrixWorld(true);
const rest = {}; for (const j of ['RightToeBase', 'LeftToeBase', 'RightFoot', 'LeftFoot']) rest[j] = B(j).getWorldPosition(v).y;
function sample(name) {
  for (const k in clips) mixer.clipAction(clips[k]).stop();
  const c = clips[name], act = mixer.clipAction(c); act.reset(); act.play();
  const N = Math.round(c.duration * HZ) + 1, S = [];
  for (let i = 0; i < N; i++) { const t = Math.min(c.duration - 1e-6, i / HZ); act.time = t; mixer.update(0); sc.updateMatrixWorld(true);
    const p = {}, q = {}; for (const j of JOINTS) p[j] = B(j).getWorldPosition(new THREE.Vector3());
    for (const o of BONES) q[o.name] = o.quaternion.clone();
    const nk = B('Neck').getWorldPosition(new THREE.Vector3()).sub(p.Hips);
    S.push({ t, p, q, chest: Math.atan2(nk.z, nk.y) * 57.2958 }); }
  act.stop(); return { c, S };
}
const r3 = x => +x.toFixed(3);
const lmin = (S, f) => S.map((s, i) => (i > 0 && i < S.length - 1 && f(s) < f(S[i - 1]) && f(s) <= f(S[i + 1])) ? r3(s.t) : null).filter(x => x != null);
const lmax = (S, f) => S.map((s, i) => (i > 0 && i < S.length - 1 && f(s) > f(S[i - 1]) && f(s) >= f(S[i + 1])) ? r3(s.t) : null).filter(x => x != null);
function jitter(S) {
  // velocity spikes: per bone, local angular speed per frame; pop = |w_i - (w_{i-1}+w_{i+1})/2| (deg at 120 Hz)
  let pop = { v: 0 }, maxW = { v: 0 };
  for (const o of BONES) { const n = o.name, w = [];
    for (let i = 1; i < S.length; i++) w.push(2 * Math.acos(Math.min(1, Math.abs(S[i].q[n].dot(S[i - 1].q[n])))) * 57.2958);
    for (let i = 1; i < w.length - 1; i++) { const d = Math.abs(w[i] - (w[i - 1] + w[i + 1]) / 2); if (d > pop.v) pop = { v: d, bone: n.replace('mixamorig', ''), t: r3(S[i].t) }; }
    for (let i = 0; i < w.length; i++) if (w[i] * HZ > maxW.v) maxW = { v: w[i] * HZ, bone: n.replace('mixamorig', ''), t: r3(S[i + 1].t) }; }
  // position jerk on the end effectors: high-frequency residual (signal minus 3-tap mean), mm RMS and max
  const hf = {};
  for (const j of ['RightHand', 'LeftHand', 'RightFoot', 'LeftFoot', 'Head']) { let ss = 0, mx = 0;
    for (let i = 1; i < S.length - 1; i++) { const m = S[i - 1].p[j].clone().add(S[i + 1].p[j]).multiplyScalar(0.5); const d = S[i].p[j].distanceTo(m) * 1000; ss += d * d; mx = Math.max(mx, d); }
    hf[j] = { rms_mm: r3(Math.sqrt(ss / (S.length - 2))), max_mm: r3(mx) }; }
  return { pop_deg: { ...pop, v: r3(pop.v) }, peak_ang_speed_dps: { ...maxW, v: Math.round(maxW.v) }, hf_residual: hf };
}
const REP = JSON.parse(fs.readFileSync(process.argv[6] || 'bb_report.json', 'utf8'));
function feet(S, driftUntil, name) {
  const base = name.replace(/_l$/, ''), mir = /_l$/.test(name), spans = {};
  for (const s of ['Left', 'Right']) { const src = mir ? (s === 'Left' ? 'Right' : 'Left') : s;
    spans[s] = ((REP.clips[base] || {}).feet || {})[src] ? REP.clips[base].feet[src].contacts : []; }
  const out = {};
  for (const s of ['Left', 'Right']) { const toe = s + 'ToeBase', ft = s + 'Foot', sl = []; let planted = 0;
    for (let i = 1; i < S.length; i++) {
      const clr = Math.min(S[i].p[toe].y - rest[toe], S[i].p[ft].y - rest[ft]), clr0 = Math.min(S[i - 1].p[toe].y - rest[toe], S[i - 1].p[ft].y - rest[ft]);
      const inSpan = spans[s].some(c => S[i].t >= c.t0 + 0.02 && S[i].t <= c.t1 - 0.02 && !c.drift_mps);
      if (inSpan) { planted++; const d = S[i].p[ft].clone().sub(S[i - 1].p[ft]); sl.push(Math.hypot(d.x, d.z) * HZ); } }
    sl.sort((x, y) => x - y);
    out[s] = { planted_frames: planted, slide_p95_mps: sl.length ? r3(sl[Math.floor(0.95 * (sl.length - 1))]) : 0, slide_max_mps: sl.length ? r3(sl[sl.length - 1]) : 0,
      min_clearance_mm: Math.round(Math.min(...S.map(x => Math.min(x.p[toe].y - rest[toe], x.p[ft].y - rest[ft]))) * 1000) }; }
  return out;
}
const air = S => { const c = S.map(s => Math.min(s.p.LeftToeBase.y - rest.LeftToeBase, s.p.RightToeBase.y - rest.RightToeBase, s.p.LeftFoot.y - rest.LeftFoot, s.p.RightFoot.y - rest.RightFoot));
  let take = null, land = null; for (let i = 1; i < S.length; i++) { if (take == null && c[i] > 0.03 && c[i - 1] <= 0.03) take = r3(S[i].t); if (take != null && land == null && c[i] <= 0.03 && c[i - 1] > 0.03) land = r3(S[i].t); } return { take, land }; };
const R = { clip_durations: {}, BB: { drib: BB.drib, xo: BB.xo, shot: BB.shot, dunk: BB.dunk, armClamp: BB.armClamp } };
for (const name of ['dribble', 'dribble_l', 'bb_xo', 'bb_xo_l', 'bb_jump', 'bb_jump_l', 'bb_lay', 'bb_lay_l', 'bb_dunk', 'bb_dunk_l']) {
  if (!clips[name]) { R[name] = 'MISSING'; continue; }
  const { c, S } = sample(name), L = /_l$/.test(name), hb = L ? 'LeftHand' : 'RightHand', ob = L ? 'RightHand' : 'LeftHand';
  const e = { dur: r3(c.duration), ...jitter(S) };
  if (/dribble/.test(name)) {
    e.hand_low_t = lmin(S, s => s.p[hb].y); e.hand_y = [r3(Math.min(...S.map(s => s.p[hb].y))), r3(Math.max(...S.map(s => s.p[hb].y)))];
    let seam = 0; for (const o of BONES) seam = Math.max(seam, 2 * Math.acos(Math.min(1, Math.abs(S[0].q[o.name].dot(S[S.length - 1].q[o.name])))) * 57.2958);
    const w = n => 2 * Math.acos(Math.min(1, Math.abs(S[n[0]].q.mixamorigRightForeArm.dot(S[n[1]].q.mixamorigRightForeArm)))) * 57.2958 * HZ;
    e.loop_seam_deg = r3(seam); e.seam_speed_dps = { end: Math.round(w([S.length - 2, S.length - 1])), start: Math.round(w([0, 1])) };
    e.chest_deg = [r3(Math.min(...S.map(s => s.chest))), r3(Math.max(...S.map(s => s.chest)))];
  } else if (/xo/.test(name)) {
    e.ballhand_low_t = lmin(S, s => s.p[hb].y); e.otherhand_low_t = lmin(S, s => s.p[ob].y); e.otherhand_high_t = lmax(S, s => s.p[ob].y);
    e.chest_deg = [r3(Math.min(...S.map(s => s.chest))), r3(Math.max(...S.map(s => s.chest)))];
  } else {
    e.events = air(S); e.hand_peak_t = lmax(S, s => s.p[hb].y).filter(t => t > 0.3); e.hand_peak_y = r3(Math.max(...S.map(s => s.p[hb].y)));
    e.feet = feet(S, 0, name);
  }
  R[name] = e;
}
fs.writeFileSync(outP, JSON.stringify(R, null, 1));
for (const k of Object.keys(R)) if (!/clip_durations|BB/.test(k)) console.log(k, JSON.stringify(R[k]));
console.log('armClamp', JSON.stringify(BB.armClamp && Object.fromEntries(Object.entries(BB.armClamp).filter(([k]) => /bb_|dribble/.test(k)))));
