// RIM RIOT — 5-on-5 full-court arcade basketball (Three.js r160). Original game; all teams/players fictional.
import * as THREE from 'three';
import { GLTFLoader } from './vendor/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from './vendor/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from './vendor/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from './vendor/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from './vendor/addons/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from './vendor/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from './vendor/addons/postprocessing/OutputPass.js';
import { Reflector } from './vendor/addons/objects/Reflector.js';
import * as RO from './roster.js';
import * as AU from './audio.js';

const $ = id => document.getElementById(id);
// r1: hosts with a strict Content-Security-Policy (connect-src without data:) refuse fetch() of a data: URI, so a .gltf with
// embedded base64 buffers failed to load ('LOAD ERROR'). Hand every data: URL to the loaders as a blob: URL instead.
{
  const _blobUrls = new Map();
  THREE.DefaultLoadingManager.setURLModifier(url => {
    if (typeof url !== 'string' || !url.startsWith('data:')) return url;
    let u = _blobUrls.get(url); if (u) return u;
    try {
      const comma = url.indexOf(','), head = url.slice(5, comma), b64 = /;base64/i.test(head);
      const mime = head.split(';')[0] || 'application/octet-stream', body = url.slice(comma + 1);
      let bytes;
      if (b64) { const s = atob(body); bytes = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i); }
      else bytes = new TextEncoder().encode(decodeURIComponent(body));
      u = URL.createObjectURL(new Blob([bytes], { type: mime })); _blobUrls.set(url, u); return u;
    } catch (e) { return url; }
  });
}
const IS_TOUCH = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
const IS_MOBILE = RO.isMobileClient();
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// hooper29: LITE = phone render path (no planar reflector, no shadow map → blob shadows, no clearcoat/sheen, capped DPR)
const LITE = IS_MOBILE || /[?&]lite=1/.test(location.search);
const USE_HUMAN_MODELS = new URLSearchParams(location.search).get('models') !== 'classic';
if (IS_TOUCH) document.body.classList.add('touchdev');
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
// hooper24: global game-feel pace. David: "the game pace is too fast". Player top speeds ×0.78,
// acceleration/braking ×0.84, AI decision cadence ×1.25, pass flight ×~1.25 slower.
const PACE_CPU = 0.90; // hooper35: CPU-team pace factor on top of PACE (ease)
const PACE = 0.86, PACE_USER = 1.0, PACE_ACC = 0.82, PACE_THINK = 1.25; // hooper35: NBA pace (user jog 4–5, sprint 7.5–8.8 m/s); AI 0.86 + CPU-defense ease below // AI vs human-controlled top-speed scale
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const _v1 = V3(), _v2 = V3(), _v3 = V3(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();

// court constants (meters)
const HL = 14.325, HW = 7.62, RIM_Y = 3.05, RIM_R = 0.229, BALL_R = 0.121, BOARD_X = HL - 1.22, RIM_X = HL - 1.575;
const THREE_R = 7.24, CORNER_Z = 6.7;
const HOOP = [V3(RIM_X, RIM_Y, 0), V3(-RIM_X, RIM_Y, 0)]; // team t attacks HOOP[t]
const G = 9.81;
function jumpSpeedForApex(h) { return Math.sqrt(Math.max(0, 2 * G * h)); }
// hooper10 difficulty: team 0 (the player's team) is favored; both teams get smarter defense.
const DIFF = {
  homeShot: 0.04,         // add to team-0 shotChance
  homeContest: 0.86,      // scale contest on team-0 shots
  homeWin: 1.08,          // scale green window for team 0
  homeGood: 1.06,         // scale good window for team 0
  homeGap: 0.20,          // extra on-ball cushion vs team 0
  stealMul: 0.22,         // AI steal attempt rate (both; prevents 25+ AI steal/foul swarms)
  stealVsHome: 0.80,      // extra cut vs team 0
  stealChHome: 0.62,      // success chance vs team 0
  blockMul: 0.82,
  blockVsHome: 0.70,
  blockDelayHome: 1.35,   // slower blocks vs team 0
  aiShove: 0              // SHOVE control is gone; AI no longer shoves
};
// r1 (refine-1): movement & contact feel in one place. MOVEMENT setting: 'balanced' (default) or 'snappy' (exact v4a feel).
// The v4a human response (90% of the stick velocity in ~0.11 s, 38 m/s²) out-ran the gait: the legs could not take
// steps that fast, so the feet skated and the body ran sideways through cuts. Balanced keeps it quick (~0.2 s) but
// lets the body turn first and the stride keep up.
const FEEL_PRESETS = {
  balanced: { userTau: 0.085, userAccCap: 21, userFaceK: 13, userFaceRate: 13, turnHoldErr: 1.05, turnHoldSpd: 2.6, locoK: 1 }, // locoK 1.6 measured worse (foot slip +20%)
  snappy:   { userTau: 0.048, userAccCap: 38, userFaceK: 0,  userFaceRate: 0,  turnHoldErr: 0,    turnHoldSpd: 0,   locoK: 1 },
};
const FEEL = {
  // contact (both presets): shoulder radius floor and scale — v4a 0.40 × 1.16 kept bodies ≥ 0.93 m apart (invisible walls)
  bodyR: 0.36, bodyK: 1.06, mateGap: 1.0, avoidOpp: 0.26, avoidMate: 0.48,
  ...FEEL_PRESETS.balanced,
};
function applyFeel(name) { Object.assign(FEEL, FEEL_PRESETS[name] || FEEL_PRESETS.balanced); }
// r1: test-harness metrics (overlap log, etc.) only when a test is driving the page — they cost a 45-pair scan per step.
const METRICS = !/[?&]metrics=0/.test(location.search) && ((typeof navigator !== 'undefined' && navigator.webdriver) || /[?&](metrics|debug)=1/.test(location.search));

// Human on the stick only. Autoplay (CPU vs CPU) must not inherit user windows / contest relief
// even though giveBall parks userIdx on the team-0 ball-handler. Do not use isAutoSkip() here —
// simulate() sets simLock and would accidentally strip the user's curve in scripted tests.
function isHumanUser(p) {
  if (!p || p.id !== game.userIdx) return false;
  if (game.autoplay || (typeof window !== 'undefined' && window.__autoplay)) return false;
  return true;
}
function autoplayCpu() { return !!(game.autoplay || (typeof window !== 'undefined' && window.__autoplay)); }

let options = RO.loadOptions();
AU.setEnabled(options.sound);
if (!FEEL_PRESETS[options.feel]) options.feel = 'balanced';
applyFeel(options.feel);
if (typeof window !== 'undefined' && window.__feelOverride) Object.assign(FEEL, window.__feelOverride); // test/tuning hook

// ------------------------------------------------------------------ renderer
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.06;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = !LITE; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const DPR = window.devicePixelRatio || 1;
let prMax = 1, pr = 1;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x030307);
scene.fog = new THREE.Fog(0x07060c, 24, 68);
const pmrem = new THREE.PMREMGenerator(renderer);
function makeArenaEnv() {
  const s = new THREE.Scene();
  s.add(new THREE.HemisphereLight(0xa8b8ef, 0x2a1810, 1.15));
  const dome = new THREE.Mesh(new THREE.SphereGeometry(22, 32, 16), new THREE.MeshBasicMaterial({ color: 0x07080e, side: THREE.BackSide }));
  s.add(dome);
  const lampM = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff3dc).multiplyScalar(10) });
  const lampG = new THREE.PlaneGeometry(2.4, 0.7);
  for (let i = -3; i <= 3; i++) for (const z of [-5, 5]) {
    const l = new THREE.Mesh(lampG, lampM); l.position.set(i * 4.2, 13, z); l.rotation.x = Math.PI / 2; s.add(l);
  }
  const fl = new THREE.Mesh(new THREE.CircleGeometry(16, 28), new THREE.MeshBasicMaterial({ color: 0x8a5c34 }));
  fl.rotation.x = -Math.PI / 2; fl.position.y = -5; s.add(fl);
  const tex = pmrem.fromScene(s, 0.025).texture;
  s.traverse(o => { if (o.geometry) o.geometry.dispose(); });
  return tex;
}
scene.environment = makeArenaEnv();
const camera = new THREE.PerspectiveCamera(36, innerWidth / innerHeight, 0.3, 140);
camera.position.set(0, 7, 17);

scene.add(new THREE.HemisphereLight(0xb7c7ff, 0x2e1c12, 0.36));
const key = new THREE.DirectionalLight(0xfff1dc, 2.55);
key.position.set(5.2, 21, 8.2); key.target.position.set(0, 0, 0);
key.castShadow = true; key.userData.baseI = 2.55;
Object.assign(key.shadow.camera, { left: -16, right: 16, top: 10, bottom: -10, near: 5, far: 45 });
key.shadow.bias = -0.00028; key.shadow.normalBias = 0.028; key.shadow.radius = 2.4;
scene.add(key, key.target);
const rimL = new THREE.DirectionalLight(0xa8c0ff, 0.85); rimL.position.set(-11, 11, -8); rimL.userData.baseI = 0.85; scene.add(rimL);
const bounceL = new THREE.DirectionalLight(0xffd4a0, 0.38); bounceL.position.set(0, -3, 6); scene.add(bounceL);
for (const x of [-9, 9]) { const s = new THREE.SpotLight(0xffe6c8, 140, 42, 0.72, 0.65, 1.55); s.position.set(x, 16, 4); s.target.position.set(x * 0.9, 0, 0); scene.add(s, s.target); }
const fireLight = new THREE.PointLight(0xff6a1a, 0, 7, 1.7); scene.add(fireLight);

const vigU = { uStr: { value: 0.52 } };
const vig = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: vigU, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
  fragmentShader: `varying vec2 vUv; uniform float uStr;
    void main(){ vec2 p = vUv - 0.5; float d = length(p * vec2(1.15, 1.0));
      float a = smoothstep(0.28, 0.92, d) * uStr; gl_FragColor = vec4(0.0, 0.0, 0.0, a); }`,
}));
vig.frustumCulled = false; vig.renderOrder = 1000; scene.add(vig);

const QTIERS = {
  // Sharp path: native-ish DPR, hardware MSAA, no bloom/shaft haze. AO is cheap contact blobs.
  high:   { prMax: 2,    pr0: 1.75, shadow: 1536, bloom: false, reflect: true,  shafts: false, vig: 0.16, blob: 0.26, bloomFloat: false, bloomSamples: 0, reflScale: 0.55, bloomDiv: 2, ao: true  },
  medium: { prMax: 2,    pr0: 2,    shadow: 1024, bloom: false, reflect: true,  shafts: false, vig: 0.1,  blob: 0.22, bloomFloat: false, bloomSamples: 0, reflScale: 0.5,  bloomDiv: 2, ao: false },
  low:    { prMax: 1.25, pr0: 1.15, shadow: 512,  bloom: false, reflect: false, shafts: false, vig: 0.06, blob: 0.18, bloomFloat: false, bloomSamples: 0, reflScale: 0.5,  bloomDiv: 2, ao: false },
};
// iPhone High stays conservative (no HalfFloat, no composer, no heavy AO) so Safari does not lose the context.
function qualitySettings(name) {
  const q = Object.assign({}, QTIERS[name] || QTIERS.medium);
  if (LITE) { q.shadow = 0; q.reflect = false; q.blob = 0.5; }
  if (IS_MOBILE && name === 'high') {
    q.prMax = Math.min(q.prMax, 1.75);
    q.pr0 = Math.min(q.pr0, 1.75);
    q.shadow = Math.min(q.shadow, 1024);
    q.bloom = false;
    q.bloomFloat = false;
    q.bloomSamples = 0;
    q.shafts = false;
    q.ao = false;
    q.reflScale = 0.35;
  }
  if (IS_MOBILE && name === 'medium') {
    q.prMax = Math.min(q.prMax, 1.5);
    q.pr0 = Math.min(q.pr0, 1.5);
  }
  if (IS_MOBILE && name === 'low') { q.prMax = Math.min(q.prMax, 1.2); q.pr0 = Math.min(q.pr0, 1.2); }
  return q;
}
let composer = null, bloom = null, reflector = null, shaftGroup = null, blobs = null, blobMat = null, userQ = options.quality, reflScale = 0.5, applyingQ = false;
function applyQuality() {
  if (applyingQ) return;
  applyingQ = true;
  try { applyQualityInner(); }
  catch (err) {
    console.warn('Quality init failed, falling back to Medium', err);
    if (options.quality !== 'medium') {
      options.quality = 'medium';
      try { RO.saveOptions(options); } catch (e) {}
      try { applyQualityInner(); } catch (e2) { console.warn('Medium quality also failed', e2); }
    }
  } finally { applyingQ = false; }
}
function applyQualityInner() {
  if (!QTIERS[options.quality]) options.quality = IS_MOBILE ? 'medium' : 'high';
  const q = qualitySettings(options.quality);
  prMax = Math.min(DPR, q.prMax); pr = Math.min(prMax, q.pr0);
  reflScale = q.reflScale;
  key.castShadow = q.shadow > 0; renderer.shadowMap.enabled = q.shadow > 0;
  key.shadow.mapSize.set(q.shadow, q.shadow);
  key.shadow.radius = q.shadow >= 2048 ? 2.2 : 1.8;
  if (key.shadow.map) { key.shadow.map.dispose(); key.shadow.map = null; }
  renderer.setPixelRatio(pr);
  // Bloom is disabled for sharpness. Drop any leftover composer so the backbuffer MSAA stays on.
  if (composer) { try { composer.dispose(); } catch (e) {} composer = null; bloom = null; }
  if (reflector) { reflector.visible = q.reflect; if (!q.reflect) { try { reflector.getRenderTarget().setSize(1, 1); } catch (e) {} } }
  if (shaftGroup) shaftGroup.visible = q.shafts;
  if (blobMat) blobMat.opacity = q.blob;
  vigU.uStr.value = q.vig;
  if (typeof syncOptionsUI === 'function') syncOptionsUI();
  onResize();
}
let _rsKey = '';
function onResize() {
  const w = innerWidth, h = innerHeight;
  const key2 = `${w}x${h}@${pr}`; const same = key2 === _rsKey; _rsKey = key2;
  if (!same) { renderer.setPixelRatio(pr); renderer.setSize(w, h, false); }
  camera.aspect = w / h; camera.fov = w / h > 1.6 ? 34 : 46; camera.updateProjectionMatrix();
  const q = qualitySettings(options.quality);
  if (composer && bloom) {
    composer.setPixelRatio(pr); composer.setSize(w, h);
    const div = q.bloomDiv || 2;
    bloom.resolution.set(w * pr / div, h * pr / div);
  }
  if (reflector && reflector.visible) {
    const rt = reflector.getRenderTarget();
    const scale = reflScale || 0.5;
    let rw = Math.round(w * pr * scale), rh = Math.round(h * pr * scale);
    if (IS_MOBILE && options.quality === 'high') { rw = Math.min(rw, 768); rh = Math.min(rh, 512); }
    rt.setSize(Math.max(64, rw), Math.max(64, rh));
  }
}
function restoreAfterContextLoss() {
  try {
    if (composer) { try { composer.dispose(); } catch (e) {} composer = null; bloom = null; }
    if (key.shadow.map) { key.shadow.map.dispose(); key.shadow.map = null; }
    options.quality = 'medium';
    try { RO.saveOptions(options); } catch (e) {}
    applyQuality();
  } catch (e) { console.warn('WebGL restore failed', e); }
}
canvas.addEventListener('webglcontextlost', ev => {
  ev.preventDefault();
  options.quality = 'medium';
  try { RO.saveOptions(options); } catch (e) {}
});
canvas.addEventListener('webglcontextrestored', () => { restoreAfterContextLoss(); });
addEventListener('resize', onResize);
addEventListener('orientationchange', () => setTimeout(onResize, 300));

// ------------------------------------------------------------------ textures
const tl = new THREE.TextureLoader();
function prepTex(t, srgb) {
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}
function woodTex(name, srgb, rx, ry) {
  const t = tl.load(`assets/tex/${name}.jpg`); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry);
  return prepTex(t, srgb);
}
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c); t.userData.canvas = c; return prepTex(t, srgb);
}

// ------------------------------------------------------------------ arena
let TEAMS = RO.applyMatchup(RO.loadTeams(), options);
const world = new THREE.Group(); scene.add(world);
const floorMat = new THREE.MeshPhysicalMaterial({
  map: woodTex('wood_c', true, 8, 5.2), normalMap: woodTex('wood_n', false, 8, 5.2), roughnessMap: woodTex('wood_r', false, 8, 5.2),
  roughness: 0.3, metalness: 0, normalScale: new THREE.Vector2(0.8, 0.8), envMapIntensity: 1.32, color: 0xfff6e8,
  clearcoat: 0.38, clearcoatRoughness: 0.22, reflectivity: 0.48,
});
const floor = new THREE.Mesh(new THREE.PlaneGeometry(36, 24), floorMat);
floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; world.add(floor);
const outer = new THREE.Mesh(new THREE.PlaneGeometry(120, 90), new THREE.MeshStandardMaterial({ color: 0x050508, roughness: 0.94 }));
outer.rotation.x = -Math.PI / 2; outer.position.y = -0.01; world.add(outer);

const OV_W = 32, OV_H = 18.6, PPM = 96;
let linesTex = null;
function drawCourt() {
  const W = OV_W * PPM, H = Math.round(OV_H * PPM);
  const T0 = TEAMS[0], T1 = TEAMS[1];
  // r1 court: a home court in the home franchise's colors (2K/broadcast look): solid painted keys, a painted out-of-bounds
  // border with the city and nickname, and the franchise badge at center court. Original badge (roster drawLogo), no real marks.
  const F0 = (RO.franchiseById && RO.franchiseById(T0.fid)) || { c1: T0.primary, c2: T0.secondary, city: T0.name, nick: '', abbr: T0.abbr || '', emblem: 'star' };
  const lum = h => { const c = new THREE.Color(h); return c.r * 0.3 + c.g * 0.59 + c.b * 0.11; };
  const paint = lum(F0.c1) > 0.82 ? F0.c2 : F0.c1, trim = lum(F0.c2) > 0.82 || Math.abs(lum(F0.c2) - lum(paint)) < 0.12 ? '#f3f3f3' : F0.c2;
  const border = (() => { const c = new THREE.Color(paint).multiplyScalar(lum(paint) > 0.45 ? 0.55 : 0.8); return '#' + c.getHexString(); })();
  const tex = canvasTex(W, H, (g) => {
    const X = x => (x / OV_W + 0.5) * W, Z = z => (z / OV_H + 0.5) * H, M = m => m * PPM;
    g.clearRect(0, 0, W, H);
    // apron: stained hardwood around the regulation floor
    const apron = g.createLinearGradient(0, 0, 0, H);
    apron.addColorStop(0, 'rgba(42, 18, 10, 0.72)');
    apron.addColorStop(0.5, 'rgba(28, 12, 8, 0.62)');
    apron.addColorStop(1, 'rgba(42, 18, 10, 0.72)');
    g.fillStyle = apron; g.fillRect(0, 0, W, H);
    g.globalAlpha = 0.07;
    for (let i = 0; i < 56; i++) { g.fillStyle = i % 2 ? '#000' : '#fff'; g.fillRect(0, i / 56 * H, W, H / 110); }
    g.globalAlpha = 1;
    // r1: painted out-of-bounds border (1.5 m) all round, in the home color, then cut the in-bounds floor so the maple shows
    { const B = 1.5; g.fillStyle = hexA(border, 0.93); g.fillRect(X(-HL - B), Z(-HW - B), M(HL * 2 + B * 2), M(HW * 2 + B * 2)); }
    g.clearRect(X(-HL), Z(-HW), M(HL * 2), M(HW * 2));
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = 'rgba(0,0,0,0.35)'; g.shadowBlur = M(0.05);
    // far sideline (the broadcast side): the city, twice, big; near sideline: the nickname
    g.fillStyle = 'rgba(255,255,255,0.92)'; g.font = `italic 900 ${M(0.86)}px Arial Black, Arial`;
    for (const x of [-7.2, 7.2]) g.fillText((F0.city || T0.name).toUpperCase(), X(x), Z(-HW) - M(0.74));
    g.fillStyle = hexA(trim, 0.95); g.font = `italic 900 ${M(0.8)}px Arial Black, Arial`;
    g.save(); g.translate(X(0), Z(HW) + M(0.74)); g.rotate(Math.PI); g.fillText((F0.nick || T0.name).toUpperCase(), 0, 0); g.restore();
    // baselines: nickname read from the court
    for (const s of [-1, 1]) { g.save(); g.translate(X(s * (HL + 0.75)), Z(0)); g.rotate(-s * Math.PI / 2); g.fillStyle = 'rgba(255,255,255,0.9)'; g.font = `italic 900 ${M(0.72)}px Arial Black, Arial`; g.fillText((F0.nick || 'RIM RIOT').toUpperCase(), 0, 0); g.restore(); }
    g.shadowBlur = 0;
    // painted keys — translucent so court grain reads through
    for (const s of [-1, 1]) {
      const bx = s * HL, len = 5.79, kw = 4.88;
      g.fillStyle = hexA(paint, 0.9); // r1: solid painted key in the home color (was 48% each team's kit color)
      g.fillRect(s > 0 ? X(bx - len) : X(bx), Z(-kw / 2), M(len), M(kw));
    }
    // center logo (fictional, not an NBA mark)
    g.save();
    g.translate(X(0), Z(0));
    // r1: center court = the home franchise badge, large, over a painted circle (like a broadcast home court)
    g.fillStyle = hexA(paint, 0.88); g.beginPath(); g.arc(0, 0, M(1.83), 0, Math.PI * 2); g.fill();
    if (RO.drawLogo && F0.id) {
      const S = Math.round(M(3.1)), lc = document.createElement('canvas'); lc.width = lc.height = S;
      RO.drawLogo(lc.getContext('2d'), F0, S);
      g.shadowColor = 'rgba(0,0,0,0.4)'; g.shadowBlur = M(0.08); g.drawImage(lc, -S / 2, -S / 2); g.shadowBlur = 0;
    } else {
      g.fillStyle = '#fff'; g.font = `italic 900 ${M(0.58)}px Arial Black, Arial`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('RIM', 0, M(-0.34)); g.fillText('RIOT', 0, M(0.36));
    }
    g.restore();
    // official-style 2-inch lines
    const line = (w, col, fn) => { g.strokeStyle = col; g.lineWidth = M(w); g.lineJoin = 'round'; g.lineCap = 'round'; g.beginPath(); fn(); g.stroke(); };
    g.lineJoin = 'round'; g.lineCap = 'round';
    // tight dark edge, then a crisp official-width (~2 in) white line
    g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = M(0.062);
    g.strokeRect(X(-HL), Z(-HW), M(HL * 2), M(HW * 2));
    g.strokeStyle = '#ffffff'; g.lineWidth = M(0.051);
    g.strokeRect(X(-HL), Z(-HW), M(HL * 2), M(HW * 2));
    g.beginPath(); g.moveTo(X(0), Z(-HW)); g.lineTo(X(0), Z(HW)); g.stroke();
    g.beginPath(); g.arc(X(0), Z(0), M(1.83), 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(X(0), Z(0), M(0.61), 0, Math.PI * 2); g.stroke();
    for (const s of [-1, 1]) {
      const bx = s * HL, rx = s * RIM_X, len = 5.79, kw = 4.88;
      g.strokeRect(s > 0 ? X(bx - len) : X(bx), Z(-kw / 2), M(len), M(kw));
      const ftx = bx - s * len;
      g.beginPath(); g.arc(X(ftx), Z(0), M(1.83), 0, Math.PI * 2); g.stroke();
      // three-point arc + corners (23'9" / 22' corners)
      const ang = Math.asin(CORNER_Z / THREE_R), cx = Math.sqrt(THREE_R ** 2 - CORNER_Z ** 2);
      g.beginPath(); g.moveTo(X(bx), Z(-CORNER_Z)); g.lineTo(X(rx - s * cx), Z(-CORNER_Z));
      if (s > 0) g.arc(X(rx), Z(0), M(THREE_R), Math.PI + ang, Math.PI - ang, true); else g.arc(X(rx), Z(0), M(THREE_R), -ang, ang, false);
      g.lineTo(X(bx), Z(CORNER_Z)); g.stroke();
      // 3-point hash ticks at the break
      for (const zz of [-CORNER_Z, CORNER_Z]) {
        g.beginPath(); g.moveTo(X(rx - s * cx), Z(zz)); g.lineTo(X(rx - s * cx + s * 0.22), Z(zz)); g.stroke();
      }
      // restricted area — 4 ft radius semicircle from the basket, lightly filled
      g.fillStyle = 'rgba(255,255,255,0.05)';
      g.beginPath();
      if (s > 0) g.arc(X(rx), Z(0), M(1.22), Math.PI / 2, Math.PI * 1.5); else g.arc(X(rx), Z(0), M(1.22), -Math.PI / 2, Math.PI / 2);
      g.fill();
      g.beginPath(); if (s > 0) g.arc(X(rx), Z(0), M(1.22), Math.PI / 2, Math.PI * 1.5); else g.arc(X(rx), Z(0), M(1.22), -Math.PI / 2, Math.PI / 2); g.stroke();
      // NBA lane hashes: 7' (the block), 8', 11', 14' from the baseline
      const hashes = [[2.13, 0.35], [2.44, 0.2], [3.35, 0.2], [4.27, 0.2]];
      for (const [d, lenH] of hashes) for (const zz of [-kw / 2, kw / 2]) {
        g.beginPath(); g.moveTo(X(bx - s * d), Z(zz)); g.lineTo(X(bx - s * d), Z(zz + Math.sign(zz) * lenH)); g.stroke();
      }
    }
  });
  if (typeof prepTex === "function") prepTex(tex, true); else tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  if (linesTex) { linesMat.map = tex; linesMat.needsUpdate = true; linesTex.dispose(); }
  linesTex = tex; return tex;
}
function hexA(hex, a) { const c = new THREE.Color(hex); return `rgba(${c.r * 255 | 0},${c.g * 255 | 0},${c.b * 255 | 0},${a})`; }
const linesMat = new THREE.MeshPhysicalMaterial({ transparent: true, roughness: 0.22, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, envMapIntensity: 1.08, clearcoat: 0.22, clearcoatRoughness: 0.35 });
linesMat.map = drawCourt();
const lines = new THREE.Mesh(new THREE.PlaneGeometry(OV_W, OV_H), linesMat);
lines.rotation.x = -Math.PI / 2; lines.position.y = 0.002; lines.receiveShadow = true; world.add(lines);

// planar reflection (High quality) — blurred, fresnel-weighted, additive over the glossy floor
const ReflShader = {
  name: 'FloorReflection',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uStrength: { value: 0.42 } },
  vertexShader: `uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vWorld;
    void main(){ vUv = textureMatrix * vec4(position,1.0); vec4 w = modelMatrix*vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uStrength; varying vec4 vUv; varying vec3 vWorld;
    void main(){ vec2 uv = vUv.xy / vUv.w;
      vec3 c = texture2D(tDiffuse, uv).rgb;
      vec3 V = normalize(cameraPosition - vWorld); float fr = 0.22 + 0.78 * pow(1.0 - clamp(V.y, 0.0, 1.0), 3.0);
      float edge = smoothstep(18.0, 15.0, abs(vWorld.x)) * smoothstep(11.0, 8.6, abs(vWorld.z));
      gl_FragColor = vec4(c * uStrength * fr * edge, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};
reflector = new Reflector(new THREE.PlaneGeometry(36, 22), { shader: ReflShader, textureWidth: 512, textureHeight: 256, multisample: 0, clipBias: 0.003 });
reflector.rotation.x = -Math.PI / 2; reflector.position.y = 0.004;
reflector.material.transparent = true; reflector.material.blending = THREE.AdditiveBlending; reflector.material.depthWrite = false;
reflector.renderOrder = 2; world.add(reflector);

// hoops
const hoopParts = [];
function boardTex() {
  return canvasTex(512, 300, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const grd = g.createLinearGradient(0, 0, w, h);
    grd.addColorStop(0, 'rgba(200, 230, 255, 0.14)');
    grd.addColorStop(0.45, 'rgba(255, 255, 255, 0.07)');
    grd.addColorStop(1, 'rgba(160, 200, 230, 0.16)');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    // inner and outer frame
    g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineWidth = 12; g.strokeRect(10, 10, w - 20, h - 20);
    g.lineWidth = 3; g.strokeRect(22, 22, w - 44, h - 44);
    // official 24" x 18" shooting square (bottom edge at rim height)
    const sw = w * (0.61 / 1.83), sh = h * (0.457 / 1.07);
    const sy = h - 18 - sh * 0.15 - sh;
    g.lineWidth = 8; g.strokeRect(w / 2 - sw / 2, sy, sw, sh);
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.font = 'italic 900 36px Arial Black, Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('RR', w / 2, h * 0.28);
  });
}
const glassMat = new THREE.MeshPhysicalMaterial({ map: boardTex(), transparent: true, roughness: 0.04, metalness: 0.08, envMapIntensity: 2.15, depthWrite: false, side: THREE.DoubleSide, clearcoat: 1, clearcoatRoughness: 0.06, opacity: 0.78 });
const rimMat = new THREE.MeshStandardMaterial({ color: 0xff3b0a, roughness: 0.18, metalness: 0.82, envMapIntensity: 1.4 });
const steelMat = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.28, metalness: 0.82, envMapIntensity: 1.1 });
const padMat = s => new THREE.MeshStandardMaterial({ color: new THREE.Color(s > 0 ? TEAMS[1].primary : TEAMS[0].primary), roughness: 0.7 });
const stanPad = new THREE.MeshStandardMaterial({ color: 0x17181d, roughness: 0.62, metalness: 0.05 }); // v4c: foam padding
const nets = [];
for (let h = 0; h < 2; h++) {
  const s = h === 0 ? 1 : -1, hp = HOOP[h], grp = new THREE.Group(); world.add(grp);
  const pm = padMat(s);
  // v4c: NBA-style stanchion (2K look): a dark padded base and one padded boom that rises behind the baseline and reaches
  // over to the backboard, beveled like foam padding, with a thin team-colour trim. Was team-coloured boxes (a white or
  // yellow tower with a stick arm). Built for the +x hoop and turned 180° for the other one. Footprint unchanged.
  const plate = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.06, 1.95), steelMat);
  plate.position.set(s * (HL + 2.15), 0.03, 0); grp.add(plate);
  const padX = (pts, depth, bev) => { const sh = new THREE.Shape(); pts.forEach(([u, y], i) => i ? sh.lineTo(u, y) : sh.moveTo(u, y));
    const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 2, curveSegments: 4 });
    g.translate(0, 0, -depth / 2); g.computeVertexNormals(); return g; };
  const base = new THREE.Mesh(padX([[-0.74, 0.06], [0.74, 0.06], [0.74, 1.06], [-0.66, 1.1]], 1.6, 0.06), stanPad);
  base.position.set(s * (HL + 2.15), 0, 0); base.rotation.y = s > 0 ? 0 : Math.PI; base.castShadow = true; grp.add(base);
  const pole = new THREE.Mesh(padX([[1.98, 1.0], [2.82, 1.0], [2.82, 3.66], [2.56, 4.0], [-0.84, 3.88], [-0.84, 3.38], [1.58, 3.27], [1.98, 2.88]], 0.52, 0.05), stanPad);
  pole.position.set(s * HL, 0, 0); pole.rotation.y = s > 0 ? 0 : Math.PI; pole.castShadow = true; grp.add(pole);
  const trim = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.07, 1.74), pm);   // team-colour band round the top of the base
  trim.position.set(s * (HL + 2.15), 1.02, 0); grp.add(trim);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.46, 0.34), steelMat);  // steel bracket from the boom to the board
  arm.position.set(s * (BOARD_X + s * 0.2), 3.6, 0); grp.add(arm);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.14, 1.90), steelMat);
  frame.position.set(s * (BOARD_X + s * 0.022), 2.9 + 0.535, 0); grp.add(frame);
  const board = new THREE.Mesh(new THREE.BoxGeometry(0.028, 1.07, 1.83), glassMat);
  board.position.set(s * BOARD_X, 2.9 + 0.535, 0); grp.add(board);
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.16, 1.90), stanPad);
  pad.position.set(s * BOARD_X, 2.90, 0); grp.add(pad);
  for (const z of [-0.955, 0.955]) {
    const sp = new THREE.Mesh(new THREE.BoxGeometry(0.07, 1.14, 0.08), stanPad);
    sp.position.set(s * BOARD_X, 2.9 + 0.535, z); grp.add(sp);
  }
  const rimG = new THREE.Group(); rimG.position.copy(hp); grp.add(rimG);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(RIM_R, 0.016, 10, 40), rimMat);
  rim.rotation.x = Math.PI / 2; rim.castShadow = true; rimG.add(rim);
  const brkL = Math.abs(BOARD_X - RIM_X) - RIM_R + 0.04; // v3y: from the ring's back edge to the board (it used to run through the hoop centre)
  const brk = new THREE.Mesh(new THREE.BoxGeometry(brkL, 0.045, 0.15), rimMat);
  brk.position.set(s * (RIM_R - 0.02 + brkL * 0.5), -0.01, 0); rimG.add(brk);
  nets.push(makeNet(hp)); hoopParts.push({ grp, base, pole, trim, pad, rimG, rim, brk, flex: 0, rattle: 0, s, board, frame, bx0: board.position.x, fx0: frame.position.x, px0: pad.position.x, bshake: 0 });
}
function makeNet(c) {
  const NR = 9, NS = 16, pts = [], cons = [];
  for (let k = 0; k < NR; k++) for (let s = 0; s < NS; s++) {
    const a = (s + 0.5 * (k % 2)) / NS * Math.PI * 2, r = lerp(RIM_R * 0.97, 0.13, Math.pow(k / (NR - 1), 0.8));
    const p = V3(c.x + Math.cos(a) * r, c.y - k * 0.075, c.z + Math.sin(a) * r);
    pts.push({ p, o: p.clone(), pin: k === 0, rest: p.clone() });
  }
  const id = (k, s) => k * NS + ((s % NS) + NS) % NS, segIdx = [];
  for (let k = 0; k < NR - 1; k++) for (let s = 0; s < NS; s++) {
    const a = id(k, s), b = id(k + 1, s), b2 = id(k + 1, k % 2 ? s + 1 : s - 1);
    cons.push([a, b, pts[a].p.distanceTo(pts[b].p)], [a, b2, pts[a].p.distanceTo(pts[b2].p)]); segIdx.push(a, b, a, b2);
  }
  for (let k = 1; k < NR; k++) for (let s = 0; s < NS; s++) { const a = id(k, s), b = id(k, s + 1); cons.push([a, b, pts[a].p.distanceTo(pts[b].p) * 1.0]); }
  const geo = new THREE.BufferGeometry(); const pos = new Float32Array(pts.length * 3); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(segIdx);
  const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92 }));
  line.frustumCulled = false; world.add(line);
  return { pts, cons, geo, pos, c, line };
}
function updateNets(dt, ball) {
  const g = -9.8 * dt * dt;
  for (const n of nets) {
    for (let qi = 0; qi < n.pts.length; qi++) { const q = n.pts[qi];
      if (q.pin) continue;
      const vx = (q.p.x - q.o.x) * 0.94, vy = (q.p.y - q.o.y) * 0.94, vz = (q.p.z - q.o.z) * 0.94;
      q.o.copy(q.p); q.p.x += vx + (q.rest.x - q.p.x) * 0.02; q.p.y += vy + g; q.p.z += vz + (q.rest.z - q.p.z) * 0.02;
    }
    const near = ball.pos.distanceToSquared(n.c) < 1.2;
    for (let it = 0; it < 4; it++) {
      for (let ci = 0, cn = n.cons.length; ci < cn; ci++) { // hooper35: indexed (array destructuring allocated per constraint per frame)
        const C = n.cons[ci], A = n.pts[C[0]], B = n.pts[C[1]], r = C[2]; _v1.subVectors(B.p, A.p); const d = _v1.length() || 1e-6, diff = (d - r) / d;
        if (diff < 0 && it > 1) continue; // ropes don't push
        if (A.pin) B.p.addScaledVector(_v1, -diff); else if (B.pin) A.p.addScaledVector(_v1, diff); else { A.p.addScaledVector(_v1, diff * 0.5); B.p.addScaledVector(_v1, -diff * 0.5); }
      }
      if (near) for (let qi = 0; qi < n.pts.length; qi++) { const q = n.pts[qi];
        if (q.pin) continue; _v1.subVectors(q.p, ball.pos); const d = _v1.length(), R = BALL_R + 0.012;
        if (d < R) { q.p.addScaledVector(_v1, (R - d) / (d || 1e-6)); }
      }
    }
    for (let i = 0; i < n.pts.length; i++) { const p = n.pts[i].p; n.pos[i * 3] = p.x; n.pos[i * 3 + 1] = p.y; n.pos[i * 3 + 2] = p.z; }
    n.geo.attributes.position.needsUpdate = true;
  }
}
function netKick(h, strength) {
  const n = nets[h];
  for (const q of n.pts) if (!q.pin) {
    const fall = 1 - Math.max(0, q.p.y - (RIM_Y - 0.55));
    q.o.y += strength * 0.028 * fall;
    const dx = q.p.x - n.c.x, dz = q.p.z - n.c.z;
    q.o.x -= dz * strength * 0.018;
    q.o.z += dx * strength * 0.018;
  }
}
// v3x: the rim is a damped spring (≈4.5 Hz, ζ≈0.16): a slam kicks it down, it springs back past rest and wobbles out.
function rimFlex(k, strength) {
  const h = hoopParts[k]; if (!h) return;
  h.fv = Math.min(30, (h.fv || 0) + strength * 26);
  h.rattle = Math.min(1, (h.rattle || 0) + strength * 0.85);
  h.bshake = Math.min(1, (h.bshake || 0) + strength * 0.55); // hooper36: the glass/stanchion shakes with the rim
}
// hooper36: subtle backboard shudder on a glass hit (visual only)
// v3y: clearance of a sphere (centre pt, radius r) to the live (flexed/tilted) rim torus; writes the push-out direction to out (unit)
const _rcm = new THREE.Matrix4(), _rcp = new THREE.Vector3();
let _rcLive = -1; // hoop index whose inverse matrix is cached for this pass (see rimClrBegin)
function rimClrBegin(k) { const h = hoopParts[k]; if (!h || !h.rimG) { _rcLive = -1; return; } h.rimG.updateMatrixWorld(true); _rcm.copy(h.rimG.matrixWorld).invert(); _rcLive = k; }
function rimClr(k, pt, r, out) {
  const h = hoopParts[k]; if (!h || !h.rimG) return 9;
  if (_rcLive !== k) { h.rimG.updateMatrixWorld(true); _rcm.copy(h.rimG.matrixWorld).invert(); }
  _rcp.copy(pt).applyMatrix4(_rcm);
  const rho = Math.hypot(_rcp.x, _rcp.z) || 1e-6, dr = rho - RIM_R, d = Math.hypot(dr, _rcp.y) || 1e-6;
  let best = d - 0.016 - r;
  if (out) out.set(_rcp.x / rho * dr / d, _rcp.y / d, _rcp.z / rho * dr / d).transformDirection(h.rimG.matrixWorld);
  // bracket (rim back edge -> board)
  const bA = h.s * (RIM_R - 0.02), bB = h.s * (BOARD_X - RIM_X), x0 = Math.min(bA, bB), x1 = Math.max(bA, bB);
  const qx = Math.max(x0, Math.min(x1, _rcp.x)), qy = Math.max(-0.0325, Math.min(0.0125, _rcp.y)), qz = Math.max(-0.075, Math.min(0.075, _rcp.z));
  const bd = Math.hypot(_rcp.x - qx, _rcp.y - qy, _rcp.z - qz) - r;
  if (bd < best) { best = bd; if (out) { out.set(_rcp.x - qx, _rcp.y - qy || 0.001, _rcp.z - qz); if (out.lengthSq() < 1e-8) out.set(0, 1, 0); out.normalize().transformDirection(h.rimG.matrixWorld); } }
  // backboard glass face
  if (pt.y > 2.9 - r && pt.y < 3.97 + r && Math.abs(pt.z) < 0.915 + r) { const gd = BOARD_X - 0.014 - h.s * pt.x - r; if (gd < best) { best = gd; if (out) out.set(-h.s, 0, 0); } }
  return best;
}
function rimHold(k, amt) { const h = hoopParts[k]; if (h) { h.hold = Math.max(h.hold || 0, amt); h.holdT = 0.08; } }
function boardShake(k, strength) { const h = hoopParts[k]; if (h) h.bshake = Math.min(1, (h.bshake || 0) + strength); }
function heatRim(k, amt = 1) {
  const h = hoopParts[k]; if (!h) return;
  if (!h.hotMat) {
    h.hotMat = rimMat.clone();
    if (h.rim) h.rim.material = h.hotMat;
    if (h.brk) h.brk.material = h.hotMat;
  }
  h.heat = Math.min(1, (h.heat || 0) + amt);
}
function updateHoops(dt) {
  for (let k = 0; k < hoopParts.length; k++) {
    const h = hoopParts[k];
    { const W = 28, Z = 0.16; h.holdT = Math.max(0, (h.holdT || 0) - dt); if (!h.holdT) h.hold = (h.hold || 0) * Math.exp(-10 * dt);
      const sub = dt > 0.02 ? 2 : 1, hh = dt / sub;
      for (let i = 0; i < sub; i++) { h.fv = (h.fv || 0) + (-W * W * ((h.flex || 0) - (h.hold || 0)) - 2 * Z * W * (h.fv || 0)) * hh; h.flex = clamp((h.flex || 0) + h.fv * hh, -0.45, 1.2); }
      if (h.hold > 0.05) h.bshake = Math.max(h.bshake || 0, 0.12); }
    h.rattle *= Math.exp(-10 * dt);
    h.bshake = (h.bshake || 0) * Math.exp(-7 * dt);
    if (h.board) { const off = h.bshake > 0.004 ? Math.sin(simTime * 57) * h.bshake * 0.010 : 0; h.board.position.x = h.bx0 + off; h.frame.position.x = h.fx0 + off; h.pad.position.x = h.px0 + off; }
    const tilt = h.flex * 0.18 + Math.sin(simTime * 48) * h.rattle * 0.03;
    if (h.rimG) {
      h.rimG.rotation.z = h.s * tilt;
      h.rimG.rotation.x = Math.sin(simTime * 62) * h.rattle * 0.02;
      h.rimG.position.y = RIM_Y - h.flex * 0.045;
      // v3x: the net's top ring rides the flexing rim (front of the rim dips, cords follow)
      const net = nets[k];
      if (net) { const sa = Math.sin(h.s * h.rimG.rotation.z), dy0 = RIM_Y - h.flex * 0.045 - net.c.y;
        for (let i = 0; i < net.pts.length; i++) { const q = net.pts[i]; if (!q.pin) continue; const ny = q.rest.y + dy0 + (q.rest.x - net.c.x) * sa * h.s; q.o.y = q.p.y; q.p.y = ny; } }
    }
    h.heat = (h.heat || 0) * Math.exp(-1.8 * dt);
    if (h.hotMat) {
      const u = h.heat;
      h.hotMat.emissive.setRGB(u * 1.5, u * 0.28, 0);
      h.hotMat.emissiveIntensity = u * 1.35;
    }
    const net = nets[k];
    if (net && net.line && net.line.material) {
      const u = h.heat || 0;
      net.line.material.color.setRGB(1, 1 - u * 0.55, 1 - u * 0.85);
    }
  }
}

// stands + crowd (instanced)
// v4c: seated fans built from low-poly parts (head + hair, neck, shoulders, torso, arms, thighs; shins + shoes in High) on
// stadium chairs. Was a capsule with a ball head standing on the risers (the "pill crowd"). One instanced draw for the fans,
// one for the chairs; skin / shirt / pants / hair colours are per-instance attributes, so the crowd matches the matchup.
// On big plays (uHype) fans stand and pump their arms (vertex shader, no CPU work).
const crowdU = { uTime: { value: 0 }, uHype: { value: 0 } };
const FAN_PART = { skin: 0, shirt: 1, pants: 2, hair: 3, shoes: 4 };
function fanParts(lite, legs) {
  // facing +z, origin = the seat surface; returns { part: [non-indexed geometries with aArm] }
  const P = { skin: [], shirt: [], pants: [], hair: [], shoes: [] };
  const put = (k, g, x, y, z, arm = 0, sz) => {
    if (sz) g.scale(sz[0], sz[1], sz[2]);
    g.translate(x, y, z); const n0 = g.index ? g.toNonIndexed() : g; const n = n0.attributes.position.count;
    n0.setAttribute('aArm', new THREE.BufferAttribute(new Float32Array(n).fill(arm), 1)); P[k].push(n0);
  };
  const seg = lite ? 5 : 7;
  put('pants', new THREE.BoxGeometry(0.36, 0.15, 0.44), 0, 0.075, 0.12);                                   // thighs
  put('shirt', new THREE.CylinderGeometry(0.168, 0.15, 0.47, seg), 0, 0.36, -0.01, 0, [1, 1, 0.62]);        // torso
  if (!lite) put('shirt', new THREE.BoxGeometry(0.42, 0.09, 0.19), 0, 0.6, -0.01);                           // shoulders
  for (const sx of [-1, 1]) {
    put('shirt', new THREE.BoxGeometry(0.085, 0.27, 0.095), sx * 0.226, 0.47, 0, sx);                       // upper arm
    put('skin', new THREE.BoxGeometry(0.075, 0.075, 0.27), sx * 0.21, 0.335, 0.12, sx);                     // forearm on the lap
    if (legs) {   // shins angle forward from the knee (feet out in front), so the pose reads as seated, not standing
      put('pants', new THREE.BoxGeometry(0.115, 0.42, 0.12).rotateX(-0.35), sx * 0.1, -0.197, 0.402);       // shin
      put('shoes', new THREE.BoxGeometry(0.115, 0.07, 0.21), sx * 0.1, -0.43, 0.52);                         // shoe
    }
  }
  if (!lite) put('skin', new THREE.CylinderGeometry(0.047, 0.052, 0.1, 6, 1, true), 0, 0.69, 0);           // neck
  put('skin', new THREE.SphereGeometry(0.103, lite ? 6 : 8, lite ? 4 : 6), 0, 0.81, 0.012, 0, [1, 1.13, 1.04]); // head
  put('hair', new THREE.SphereGeometry(0.11, lite ? 6 : 8, lite ? 2 : 3, 0, Math.PI * 2, 0, Math.PI * 0.52), 0, 0.826, -0.008, 0, [1, 1.08, 1.05]);
  // lean the upper body back a little against the chair (pivot at the hips)
  for (const k of ['shirt', 'skin', 'hair']) for (const g of P[k]) { g.translate(0, -0.13, 0.05); g.rotateX(-0.09); g.translate(0, 0.13, -0.05); }
  return P;
}
function chairGeo(lite) {
  const parts = [new THREE.BoxGeometry(0.46, 0.06, 0.42).translate(0, 0.4, 0.01), new THREE.BoxGeometry(0.46, 0.44, 0.05).translate(0, 0.64, -0.2)];
  if (!lite) parts.push(new THREE.BoxGeometry(0.05, 0.4, 0.38).translate(-0.21, 0.2, 0), new THREE.BoxGeometry(0.05, 0.4, 0.38).translate(0.21, 0.2, 0));
  return mergeGeometries(parts, false);
}
const SEAT_H = 0.43; // seat surface above the riser / floor
function buildStands() {
  const riserMat = new THREE.MeshStandardMaterial({ color: 0x0a0b0f, roughness: 0.9 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x14070a, roughness: 0.82 });
  const slots = []; // [x, floorY, z, ry, occupied, row]
  const addSection = (cx, cz, len, rows, dir, rot) => {
    for (let r = 0; r < rows; r++) {
      const off = 1.0 + r * 0.95, y = 0.35 + r * 0.5;
      const step = new THREE.Mesh(new THREE.BoxGeometry(len, y * 2, 0.95), r % 2 ? riserMat : seatMat);
      step.position.set(cx + dir[0] * off, y - 0.35 + 0.0, cz + dir[1] * off); step.rotation.y = rot; world.add(step);
      const n = Math.floor(len / 0.6);
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n - 0.5, lx = t * len;
        const x = cx + dir[0] * (off + 0.12) + Math.cos(rot) * lx, z = cz + dir[1] * (off + 0.12) - Math.sin(rot) * lx;
        const ry = rot + (dir[1] !== 0 ? (dir[1] < 0 ? 0 : Math.PI) : (dir[0] < 0 ? Math.PI / 2 : -Math.PI / 2));
        slots.push([x, y * 2 - 0.35, z, ry, Math.random() >= (LITE ? (r > 6 ? 0.45 : 0.2) : (r > 8 ? 0.3 : 0.1)), r]); // phones: upper rows thinner (a few px tall)
      }
    }
  };
  addSection(0, -(HW + 3.4), 38, 13, [0, -1], 0);
  addSection(HL + 4.6, 0, 24, 10, [1, 0], Math.PI / 2);
  addSection(-(HL + 4.6), 0, 24, 10, [-1, 0], Math.PI / 2);
  // courtside row (near side, on the floor, behind the camera)
  for (let i = 0; i < 40; i++) { const x = -15 + i * 0.75; if (Math.abs(x) < 1.5) continue; slots.push([x, 0, HW + 2.2, Math.PI, true, 0]); }
  const M4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = V3(), up = V3(0, 1, 0);
  // chairs (every slot, empty ones too)
  { const cg = chairGeo(LITE), cm = new THREE.MeshStandardMaterial({ color: new THREE.Color(TEAMS[0].primary).lerp(new THREE.Color(0x15161a), 0.88), roughness: 0.55, metalness: 0.1 });
    const im = new THREE.InstancedMesh(cg, cm, slots.length);
    slots.forEach(([x, y, z, ry], i) => { q.setFromAxisAngle(up, ry); M4.compose(_v2.set(x, y, z), q, sc.set(1, 1, 1)); im.setMatrixAt(i, M4); });
    im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere(); world.add(im); crowdChairs = im; }
  // fans
  const fans = slots.filter(sl => sl[4]), N = fans.length;
  const parts = fanParts(LITE, !LITE), list = [];
  for (const k in parts) for (const g of parts[k]) { const n = g.attributes.position.count; g.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(n).fill(FAN_PART[k]), 1)); list.push(g); }
  const geo = mergeGeometries(list, false);
  const iShirt = new Float32Array(N * 3), iSkin = new Float32Array(N * 3), iPants = new Float32Array(N * 3), iHair = new Float32Array(N * 3), rnd = new Float32Array(N);
  const c = new THREE.Color(), set = (arr, i, col, k) => { arr[i * 3] = col.r * k; arr[i * 3 + 1] = col.g * k; arr[i * 3 + 2] = col.b * k; };
  const PANTS = [0x1c2433, 0x111216, 0x2b3a55, 0x4a4136, 0x2a2a2e, 0x6b5a45], HAIR = [0x0d0a08, 0x1e140c, 0x3a2614, 0x6b4a2a, 0xb08a52, 0x7a7a7a];
  const im = new THREE.InstancedMesh(geo, null, N);
  for (let i = 0; i < N; i++) {
    const [x, y, z, ry, , row] = fans[i];
    const s = rand(0.93, 1.07); q.setFromAxisAngle(up, ry + rand(-0.12, 0.12)); M4.compose(_v2.set(x + rand(-0.04, 0.04), y + SEAT_H, z), q, sc.set(s, s, s)); im.setMatrixAt(i, M4);
    const dim = 1 - Math.min(row, 12) * 0.03;                       // upper rows a touch darker (the light falls off)
    const r = Math.random();
    c.set(r < 0.42 ? TEAMS[0].primary : r < 0.56 ? TEAMS[0].secondary : r < 0.68 ? TEAMS[1].primary : 0xffffff);
    if (r >= 0.68) c.setHSL(Math.random(), rand(0.05, 0.45), rand(0.12, 0.72));
    set(iShirt, i, c, dim);
    const skin = new THREE.Color(RO.SKIN_TONES[Math.random() * 6 | 0]); set(iSkin, i, skin, dim * 0.92);
    set(iPants, i, c.set(PANTS[Math.random() * PANTS.length | 0]), dim);
    set(iHair, i, Math.random() < 0.1 ? skin : c.set(HAIR[Math.random() * HAIR.length | 0]), dim * (Math.random() < 0.1 ? 0.92 : 1));
    rnd[i] = Math.random();
  }
  for (const [k, arr] of [['iShirt', iShirt], ['iSkin', iSkin], ['iPants', iPants], ['iHair', iHair]]) geo.setAttribute(k, new THREE.InstancedBufferAttribute(arr, 3));
  geo.setAttribute('aRand', new THREE.InstancedBufferAttribute(rnd, 1));
  const m = new THREE.MeshStandardMaterial({ roughness: 0.82, color: 0x7c7c7c }); // v4c: stands well under the court (2K: a lit stage in a dark house)
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, crowdU);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
      uniform float uTime; uniform float uHype; attribute float aRand; attribute float aPart; attribute float aArm;
      attribute vec3 iShirt; attribute vec3 iSkin; attribute vec3 iPants; attribute vec3 iHair; varying vec3 vFan;`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        float fanUp = step(0.64 - uHype * 0.52, fract(aRand * 13.7)) * smoothstep(0.06, 0.45, uHype);
        float fanRaise = fanUp * (0.62 + 0.38 * sin(uTime * (5.0 + aRand * 3.0) + aRand * 40.0));
        fanRaise = max(fanRaise, step(0.965, fract(aRand * 31.0)) * (0.5 + 0.5 * sin(uTime * 1.1 + aRand * 9.0)) * 0.75);
        float fanA = -2.65 * fanRaise, fanC = cos(fanA), fanS = sin(fanA);
        if (aArm != 0.0) objectNormal = vec3(objectNormal.x, objectNormal.y * fanC - objectNormal.z * fanS, objectNormal.y * fanS + objectNormal.z * fanC);`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        if (aArm != 0.0) { vec3 p0 = vec3(aArm * 0.226, 0.6, 0.0); vec3 r = transformed - p0;
          transformed = p0 + vec3(r.x + aArm * 0.05 * fanRaise, r.y * fanC - r.z * fanS, r.y * fanS + r.z * fanC); }
        float ph = uTime * (1.6 + aRand * 2.4) + aRand * 60.0;
        transformed.y += abs(sin(ph)) * (0.01 + uHype * 0.05) + fanUp * 0.3;
        vFan = aPart < 0.5 ? iSkin : (aPart < 1.5 ? iShirt : (aPart < 2.5 ? iPants : (aPart < 3.5 ? iHair : vec3(0.06))));`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vFan;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * vFan, opacity );');
  };
  im.material = m; im.instanceMatrix.needsUpdate = true; im.frustumCulled = true; im.computeBoundingSphere(); world.add(im); crowdFans = im;
}
let crowdFans = null, crowdChairs = null;
buildStands();

// arena shell, rafters, jumbotron, light shafts, contact shadows
const wallMat = new THREE.MeshStandardMaterial({ color: 0x08090d, roughness: 0.94 });
const backWall = new THREE.Mesh(new THREE.BoxGeometry(86, 22, 1.2), wallMat); backWall.position.set(0, 10, -(HW + 3.4 + 13 * 0.95 + 1.4)); world.add(backWall);
for (const s of [-1, 1]) { const w = new THREE.Mesh(new THREE.BoxGeometry(1.2, 22, 50), wallMat); w.position.set(s * (HL + 4.6 + 10 * 0.95 + 1.2), 10, -4); world.add(w); }
const roof = new THREE.Mesh(new THREE.BoxGeometry(90, 0.6, 60), new THREE.MeshStandardMaterial({ color: 0x0a0b10, roughness: 0.92 })); roof.position.set(0, 19.2, -4); world.add(roof);
const trussMat = new THREE.MeshStandardMaterial({ color: 0x2a2d36, roughness: 0.45, metalness: 0.7 });
for (let i = -4; i <= 4; i++) {
  const beam = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.18, 36), trussMat); beam.position.set(i * 5, 17.7, -2); world.add(beam);
  const cross = new THREE.Mesh(new THREE.BoxGeometry(44, 0.14, 0.18), trussMat); cross.position.set(0, 17.55, i * 3.2 - 2); world.add(cross);
}
const drawJumbo = (g, w, h) => {
  g.fillStyle = '#07080c'; g.fillRect(0, 0, w, h);
  const grd = g.createLinearGradient(0, 0, w, 0); grd.addColorStop(0, '#1a0500'); grd.addColorStop(0.5, '#3a1204'); grd.addColorStop(1, '#1a0500');
  g.fillStyle = grd; g.fillRect(20, 20, w - 40, h - 40);
  g.strokeStyle = '#ff9a3a'; g.lineWidth = 8; g.strokeRect(20, 20, w - 40, h - 40);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#fff'; g.font = 'italic 900 110px Arial Black, Arial'; g.fillText('RIM', w * 0.38, h * 0.52);
  g.fillStyle = '#ff7a18'; g.fillText('RIOT', w * 0.68, h * 0.52);
  g.fillStyle = '#ffd27a'; g.font = '700 28px Arial'; g.fillText(`${TEAMS[0].name.toUpperCase()}  ·  ${TEAMS[1].name.toUpperCase()}`, w / 2, h * 0.86);
};
const jtTex = canvasTex(1024, 256, drawJumbo);
const jumbo = new THREE.Mesh(new THREE.PlaneGeometry(16, 4), new THREE.MeshBasicMaterial({ map: jtTex, color: new THREE.Color(0xffffff).multiplyScalar(1.35) }));
jumbo.position.set(0, 13.6, -(HW + 3.4 + 13 * 0.95 + 0.55)); world.add(jumbo);
const jumboFrame = new THREE.Mesh(new THREE.BoxGeometry(16.4, 4.4, 0.35), new THREE.MeshStandardMaterial({ color: 0x1a1c22, metalness: 0.6, roughness: 0.4 }));
jumboFrame.position.copy(jumbo.position); jumboFrame.position.z -= 0.2; world.add(jumboFrame);

shaftGroup = new THREE.Group(); world.add(shaftGroup);
const shaftMat = new THREE.ShaderMaterial({
  uniforms: { uCol: { value: new THREE.Color(0xfff2d4) } },
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
  vertexShader: `varying float vAlong; void main(){ vAlong = (position.y + 7.5) / 15.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `varying float vAlong; uniform vec3 uCol;
    void main(){ float a = 0.028 * smoothstep(0.0, 0.25, vAlong) * pow(vAlong, 1.35); gl_FragColor = vec4(uCol * a, a); }`,
});
const shaftGeo = new THREE.ConeGeometry(2.4, 15, 12, 1, true);
for (let i = -3; i <= 3; i++) for (const z of [-5, 5]) {
  const sh = new THREE.Mesh(shaftGeo, shaftMat); sh.position.set(i * 4.5, 10.5, z); shaftGroup.add(sh);
}

// hooper29: soft radial contact-shadow texture (on phones these blobs ARE the player shadows — no shadow map).
const blobTex = canvasTex(64, 64, (g, w, h) => { const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.45, 'rgba(255,255,255,0.78)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); }, false);
blobMat = new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: blobTex, transparent: true, opacity: 0.22, depthWrite: false });
blobs = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2), blobMat, 11);
blobs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
blobs.frustumCulled = false; blobs.renderOrder = 1; world.add(blobs);
const _blobQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
const _blobM = new THREE.Matrix4(), _blobS = new THREE.Vector3();
function updateBlobs() {
  if (!blobs || !players.length) return;
  let i = 0;
  for (const p of players) {
    const sc = (p.radius || 0.36) * (LITE ? 1.55 : 1.05) * (1 + Math.min(p.g ? p.g.position.y : p.y, 2.2) * 0.28);
    const x = p.g ? p.g.position.x : p.pos.x, z = p.g ? p.g.position.z : p.pos.z;
    _blobM.compose(_v2.set(x, 0.007, z), _blobQ, _blobS.set(sc, sc, 1)); blobs.setMatrixAt(i++, _blobM);
  }
  const bp = ballMesh.position, bsc = (0.26 + Math.min(bp.y, 3.5) * 0.07) * (LITE ? 1.3 : 1);
  _blobM.compose(_v2.set(bp.x, 0.008, bp.z), _blobQ, _blobS.set(bsc, bsc, 1)); blobs.setMatrixAt(i++, _blobM);
  blobs.count = i; blobs.instanceMatrix.needsUpdate = true;
}

// LED ribbon boards (emissive, bloom) — scrolling
const drawLed = (g, w, h) => {
  const grd = g.createLinearGradient(0, 0, w, 0); grd.addColorStop(0, '#1a0400'); grd.addColorStop(0.5, '#2a0800'); grd.addColorStop(1, '#1a0400');
  g.fillStyle = grd; g.fillRect(0, 0, w, h); g.font = 'italic 900 40px Arial Black, Arial'; g.textBaseline = 'middle';
  const items = ['RIM RIOT', TEAMS[0].name.toUpperCase(), '★', TEAMS[1].name.toUpperCase(), 'ALL RIOT.'];
  // v3k: only whole items (the texture repeats, so a word cut at the right edge showed up as 'ALL RI RIM RIOT'); spread the
  // leftover width over the gaps so the seam gap matches the others.
  const run = []; let used = 0;
  for (let i = 0; i < 64; i++) { const t = items[i % items.length], tw = g.measureText(t).width; if (used + tw + 50 > w) break; run.push([t, tw]); used += tw + 50; }
  const gap = 50 + (w - used) / Math.max(1, run.length);
  let x = gap / 2; run.forEach(([t, tw], i) => { g.fillStyle = i % 2 ? '#ffd27a' : '#ff6a1a'; g.fillText(t, x, h / 2 + 2); x += tw + gap; });
};
const ledTex = canvasTex(1024, 64, drawLed);
// v2: re-draw the city-name boards after a team change (same canvases, no new textures)
function redrawBoards() {
  for (const [t, fn] of [[jtTex, drawJumbo], [ledTex, drawLed]]) { const c = t.userData.canvas; if (!c) continue; const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); fn(g, c.width, c.height); t.needsUpdate = true; }
}
ledTex.wrapS = THREE.RepeatWrapping; ledTex.repeat.set(3, 1);
const ledMat = new THREE.MeshBasicMaterial({ map: ledTex, color: 0xffffff });
ledMat.color.multiplyScalar(2.2); // HDR for bloom
const ledHouse = new THREE.MeshStandardMaterial({ color: 0x070708, roughness: 0.7, metalness: 0.15 });
// v4c: the far ribbon sits on the stands' front wall (0.55-1.5 m), so it reads over the courtside heads instead of behind them
const led = new THREE.Mesh(new THREE.PlaneGeometry(38, 0.86), ledMat); led.position.set(0, 1.08, -(HW + 3.3)); world.add(led);
const ledBack = new THREE.Mesh(new THREE.BoxGeometry(38.4, 1.5, 0.22), ledHouse); ledBack.position.set(0, 0.75, -(HW + 3.44)); world.add(ledBack);
const ledNear = new THREE.Mesh(new THREE.PlaneGeometry(36, 0.55), ledMat); ledNear.position.set(0, 0.32, HW + 1.85); ledNear.rotation.y = Math.PI; world.add(ledNear);
const ledNearH = new THREE.Mesh(new THREE.BoxGeometry(36.3, 0.7, 0.18), ledHouse); ledNearH.position.set(0, 0.32, HW + 1.96); world.add(ledNearH);
const ledUp = new THREE.Mesh(new THREE.PlaneGeometry(40, 0.9), ledMat); ledUp.position.set(0, 7.3, -(HW + 3.4 + 13 * 0.95 + 0.5)); world.add(ledUp);
// baseline LED / ad boards behind each hoop
for (const s of [-1, 1]) {
  const b = new THREE.Mesh(new THREE.PlaneGeometry(16, 0.9), ledMat);
  b.position.set(s * (HL + 3.05), 0.55, 0); b.rotation.y = -s * Math.PI / 2; world.add(b);
  const house = new THREE.Mesh(new THREE.BoxGeometry(16.3, 1.1, 0.22), ledHouse);
  house.position.set(s * (HL + 3.18), 0.55, 0); house.rotation.y = -s * Math.PI / 2; world.add(house);
}
// ceiling lights (visible as glow from high angles / reflections)
const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff4e0).multiplyScalar(4) });
for (let i = -3; i <= 3; i++) for (const z of [-5, 5]) { const l = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.08, 0.5), lampMat); l.position.set(i * 4.5, 18, z); world.add(l); }
// r1 COURTSIDE (2K / broadcast look): scorer's table with an LED front, both team benches with seated reserves in their
// kits, courtside fans past the benches, photographers kneeling on both baselines, LED panels on the stanchion pads.
// Everything is merged per material: ~6 draw calls in all. Jersey colors follow the matchup (updateCourtside()).
const courtside = { jersey: [], skin: null };
function buildCourtside() {
  const parts = { dark: [], seat: [], skin: [], fan: [], j0: [], j1: [], lens: [], hair: [] };
  const add = (key, geo, x, y, z, ry = 0, col) => {
    if (geo.index) geo = geo.toNonIndexed(); if (geo.attributes.aArm) geo.deleteAttribute('aArm');
    geo.rotateY(ry); geo.translate(x, y, z);
    if (col) { const c = new THREE.Color(col), n = geo.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } geo.setAttribute('color', new THREE.BufferAttribute(a, 3)); }
    parts[key].push(geo);
  };
  // seated person facing +ry (0 = facing +z, toward the court from the far side). v4c: the same low-poly fan as the stands
  // (was a capsule on stacked boxes, which read as figures standing on stools in front of the LED ribbon).
  const HAIRC = ['#0d0a08', '#1e140c', '#3a2614', '#6b4a2a', '#7a7a7a'];
  const seated = (x, z, ry, shirtKey, shirtCol, tall = 1) => {
    const P = fanParts(false, true), skin = RO.SKIN_TONES[(Math.random() * 6) | 0], hair = Math.random() < 0.12 ? skin : HAIRC[(Math.random() * 5) | 0];
    const put = (key, g, col) => { if (tall !== 1) g.scale(tall, tall, tall); add(key, g, x, 0.47 + (tall - 1) * 0.47, z, ry, col); };
    P.shirt.forEach(g => put(shirtKey, g, shirtCol)); P.skin.forEach(g => put('skin', g, skin));
    P.pants.forEach(g => put('dark', g)); P.shoes.forEach(g => put('dark', g)); P.hair.forEach(g => put('hair', g, hair));
  };
  const T = HW + 1.62; // far-side courtside line (bench / table)
  // scorer's table at midcourt
  add('dark', new THREE.BoxGeometry(4.4, 0.78, 0.62), 0, 0.39, -(T + 0.05));
  for (const x of [-1.5, -0.5, 0.5, 1.5]) seated(x, -(T + 0.62), 0, 'fan', ['#22252c', '#d9d9d9', '#3a3f4a', '#f3f3f3'][(Math.random() * 4) | 0]);
  // team benches: chairs + 5 seated reserves in each team's kit
  for (const [side, key] of [[-1, 'j0'], [1, 'j1']]) {
    for (let i = 0; i < 8; i++) {
      const x = side * (3.2 + i * 0.78);
      add('seat', new THREE.BoxGeometry(0.5, 0.08, 0.48), x, 0.46, -T, 0);
      add('seat', new THREE.BoxGeometry(0.52, 0.72, 0.09), x, 0.84, -T - 0.25, 0);
      if (i < 6 && i !== 2) seated(x, -T + 0.02, 0, key, null, 1.12);
    }
  }
  // courtside fans past the benches (far side) — reuse the crowd palette
  for (const s of [-1, 1]) for (let i = 0; i < 6; i++) {
    const x = s * (10.2 + i * 0.7); add('seat', new THREE.BoxGeometry(0.5, 0.08, 0.48), x, 0.46, -T, 0); add('seat', new THREE.BoxGeometry(0.52, 0.72, 0.09), x, 0.84, -T - 0.25, 0);
    seated(x, -T + 0.02, 0, 'fan', new THREE.Color().setHSL(Math.random(), rand(0.15, 0.6), rand(0.25, 0.7)).getStyle());
  }
  // photographers on low stools on both baselines, cameras up (v4c: the fan body; was a capsule on a box)
  for (const sd of [-1, 1]) for (const z of [-5.0, -3.6, -2.2, 2.2, 3.6, 5.0]) {
    if (Math.random() < 0.3) continue;
    const x = sd * (HL + 1.05), ry = sd > 0 ? -Math.PI / 2 : Math.PI / 2, fx = Math.sin(ry);
    add('dark', new THREE.CylinderGeometry(0.16, 0.18, 0.3, 8), x, 0.15, z);                                           // stool
    const P = fanParts(false, true), skin = RO.SKIN_TONES[(Math.random() * 6) | 0];
    const put = (key, g, col) => { g.scale(1, 0.92, 0.82); add(key, g, x, 0.31, z, ry, col); };
    P.shirt.forEach(g => put('fan', g, '#1b1d22')); P.skin.forEach(g => put('skin', g, skin));
    P.pants.forEach(g => put('dark', g)); P.shoes.forEach(g => put('dark', g)); P.hair.forEach(g => put('hair', g, '#15100c'));
    add('dark', new THREE.BoxGeometry(0.16, 0.13, 0.14), x + fx * 0.2, 1.06, z, ry);                                   // body
    const lens = new THREE.CylinderGeometry(0.045, 0.05, 0.3, 10); lens.rotateX(Math.PI / 2); add('lens', lens, x + fx * 0.4, 1.06, z, ry);
  }
  const mats = {
    dark: new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.85 }),
    seat: new THREE.MeshStandardMaterial({ color: 0x2c2f37, roughness: 0.5, metalness: 0.2 }),
    skin: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }),
    fan: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }),
    j0: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }),
    j1: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }),
    lens: new THREE.MeshStandardMaterial({ color: 0x0b0b0d, roughness: 0.25, metalness: 0.6 }),
    hair: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 }),
  };
  for (const k in parts) {
    if (!parts[k].length) continue;
    const g = parts[k].length === 1 ? parts[k][0] : mergeGeometries(parts[k].map(x => x.index ? x : x), false);
    if (!g) continue;
    const m = new THREE.Mesh(g, mats[k]); m.matrixAutoUpdate = false; m.updateMatrix(); world.add(m);
    if (k === 'j0' || k === 'j1') courtside.jersey[k === 'j0' ? 0 : 1] = mats[k];
  }
  // scorer's-table LED front + LED panels on the stanchion pads (a still slice of the scrolling board)
  const tabLed = new THREE.Mesh(new THREE.PlaneGeometry(4.3, 0.56), ledMat); tabLed.position.set(0, 0.42, -(T + 0.05) + 0.315); world.add(tabLed);
  const padTex = ledTex.clone(); padTex.repeat.set(0.55, 1); padTex.offset.x = 0.2; padTex.needsUpdate = true;
  const padLed = new THREE.MeshBasicMaterial({ map: padTex, color: new THREE.Color(0xffffff).multiplyScalar(2.0) });
  for (const h of hoopParts) {
    const bx = h.base.position.x, s = h.s;
    const front = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.95), padLed); front.position.set(bx - s * 0.815, 0.6, 0); front.rotation.y = s > 0 ? -Math.PI / 2 : Math.PI / 2; world.add(front);
    for (const zs of [-1, 1]) { const side = new THREE.Mesh(new THREE.PlaneGeometry(1.45, 0.95), padLed); side.position.set(bx, 0.62, zs * 0.875); side.rotation.y = zs > 0 ? 0 : Math.PI; world.add(side); }
  }
  updateCourtside();
}
function updateCourtside() {
  for (let t = 0; t < 2; t++) { const m = courtside.jersey[t]; if (m && TEAMS[t]) m.color.set(TEAMS[t].primary); }
}
buildCourtside();
// hooper29: merge static arena boxes by material (stands risers, walls, roof, truss, lamps, LED housings) → a handful of draw calls.
(function mergeStaticArena() {
  const groups = new Map();
  for (const o of world.children.slice()) {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || !o.geometry || o.geometry.type !== 'BoxGeometry' || o.castShadow || Array.isArray(o.material)) continue;
    const k = o.material.uuid; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(o);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const geos = list.map(o => { o.updateMatrix(); const g = o.geometry.clone(); g.applyMatrix4(o.matrix); return g; });
    const merged = mergeGeometries(geos, false); if (!merged) continue;
    const m = new THREE.Mesh(merged, list[0].material); m.receiveShadow = list[0].receiveShadow; m.matrixAutoUpdate = false; m.updateMatrix();
    for (const o of list) world.remove(o);
    geos.forEach(g => g.dispose()); world.add(m);
  }
})();
// hooper29: phones — the planar reflector is off, so the floor keeps its gloss from the arena env map (PMREM) instead:
// clearcoat (a 2nd specular lobe on every floor pixel) off, slightly glossier base + stronger env term.
if (LITE) {
  floorMat.clearcoat = 0; floorMat.roughness = 0.24; floorMat.envMapIntensity = 1.55;
  linesMat.clearcoat = 0;
  if (reflector) { reflector.visible = false; }
}
// r1 LIGHTING (broadcast look): a brighter, cleaner floor under a soft pool of light; the stands fall off darker around it.
// Cheap on phones: one additive floor quad, no extra lights.
renderer.toneMappingExposure = 1.15;
key.intensity = 2.85; key.userData.baseI = 2.85;
const courtPool = (() => {
  const t = canvasTex(256, 160, (g, w, h) => { const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    gr.addColorStop(0, 'rgba(255,247,234,1)'); gr.addColorStop(0.55, 'rgba(255,244,228,0.62)'); gr.addColorStop(1, 'rgba(255,240,220,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, h); }, true);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(36, 22.5), new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: LITE ? 0.16 : 0.11, blending: THREE.AdditiveBlending, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.006; m.renderOrder = 1; world.add(m); return m;
})();


// ------------------------------------------------------------------ players (hooper.glb by default; ?models=classic keeps the procedural X Bot)
let XBOT = null;
// hooper34: old-skeleton -> current-rig ratios for hooper_mocap.glb (hip height kH, leg length kL); set at load.
const MOCAP_RETARGET = { kH: 1, kL: 1 };
// hooper26 perf: remove animation tracks that never move and equal the bind value (see p7 loadRig).
function pruneStaticTracks(clips, root) {
  const bind = {};
  root.traverse(o => { if (o.name) bind[o.name] = o; });
  let before = 0, after = 0;
  const seen = new Set();
  for (const name of Object.keys(clips)) {
    const c = clips[name]; if (!c || seen.has(c)) continue; seen.add(c);
    before += c.tracks.length;
    c.tracks = c.tracks.filter(t => {
      const dot = t.name.lastIndexOf('.'); const node = bind[t.name.slice(0, dot)], prop = t.name.slice(dot + 1);
      if (!node) return true;
      const v = t.values, n = (prop === 'quaternion') ? 4 : 3;
      if (prop !== 'quaternion' && prop !== 'position' && prop !== 'scale') return true;
      if (prop === 'position' && /Hips$/.test(node.name)) return true; // root motion / bob stays
      const ref = prop === 'quaternion' ? [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w]
        : prop === 'position' ? [node.position.x, node.position.y, node.position.z] : [node.scale.x, node.scale.y, node.scale.z];
      const tol = prop === 'position' ? Math.max(1e-4, 1e-4 * Math.hypot(ref[0], ref[1], ref[2])) : 1e-4;
      for (let i = 0; i < v.length; i += n) {
        if (prop === 'quaternion') { const d = Math.abs(v[i] * ref[0] + v[i + 1] * ref[1] + v[i + 2] * ref[2] + v[i + 3] * ref[3]); if (d < 1 - 1e-7) return true; }
        else for (let k = 0; k < 3; k++) if (Math.abs(v[i + k] - ref[k]) > tol) return true;
      }
      return false;
    });
    after += c.tracks.length;
    if (typeof c.resetDuration === 'function' && c.tracks.length === 0) c.tracks = [];
  }
  if (typeof window !== 'undefined') window.__pruneStats = { before, after };
  return { before, after };
}
// Hooper (Mixamo) is the default. Procedural X Bot dressing is behind ?models=classic.
const HAIR_CODE = { bald: 0, buzz: 1, fade: 2, cornrows: 3, hightop: 1, afro: 1, dreads: 1, bun: 1 };
const BODY_VS_COMMON = `#include <common>
varying vec3 vBind;`;
const BODY_FS_COMMON = `#include <common>
varying vec3 vBind;
uniform vec3 uSkin, uJersey, uTrim, uShorts, uShoe, uHairCol, uSleeveCol, uAccent;
uniform vec4 uSleeve; uniform float uHairStyle; uniform float uBeard; uniform sampler2D uNumTex;`;
const BODY_FS_COLOR = `#include <color_fragment>
float pRough = 0.5; float isSkin = 0.0; float isJersey = 0.0;
{
  vec3 p = vBind; float ax = abs(p.x); float side = sign(p.x);
  vec3 col = uSkin * (0.96 + 0.04 * sin(p.y * 40.0)); isSkin = 1.0;
  if (p.y > 1.56) {
    float hairLine = 1.71 + max(p.z, 0.0) * 0.45;
    bool back = p.z < -0.03 && p.y > 1.64; bool top = p.y > hairLine;
    if (uHairStyle > 0.5 && (top || back)) {
      float h = 0.96;
      if (uHairStyle > 2.5) h = 0.55 + 0.45 * step(0.42, fract(p.x * 75.0));
      else if (uHairStyle > 1.5 && p.y < 1.75 && ax > 0.06) h = 0.55;
      col = mix(col, uHairCol, h); pRough = 0.9; isSkin = 0.0;
    }
    if (isSkin > 0.5) {
      float eye = exp(-pow((p.y - 1.685) * 38.0, 2.0) - pow((ax - 0.035) * 48.0, 2.0)) * step(0.04, p.z);
      col *= 1.0 - 0.22 * eye;
      float lip = exp(-pow((p.y - 1.618) * 55.0, 2.0) - pow(ax * 42.0, 2.0)) * step(0.06, p.z);
      col = mix(col, col * vec3(0.72, 0.42, 0.40), 0.55 * lip);
      if (uBeard > 0.5 && p.z > -0.04 && p.y < 1.665 && p.y > 1.56) {
        float jaw = smoothstep(1.665, 1.618, p.y) * smoothstep(-0.02, 0.07, p.z);
        float stip = 0.65 + 0.35 * step(0.45, fract(p.x * 110.0 + p.y * 90.0));
        col = mix(col, mix(col * 0.72, uHairCol, 0.72), jaw * (uBeard > 1.5 ? 0.82 : 0.42) * stip);
        if (uBeard > 1.5) { isSkin = mix(isSkin, 0.0, jaw * 0.55); pRough = mix(pRough, 0.88, jaw); }
      }
    }
  } else if (p.y > 1.02 && p.y < 1.47 && ax < 0.2) {
    bool armhole = p.y > 1.27 && ax > 0.138;
    bool neck = p.z > 0.0 && p.y > 1.37 && ax < 0.055 + (p.y - 1.37) * 0.9;
    bool neckB = p.z <= 0.0 && p.y > 1.435 && ax < 0.08;
    if (!(armhole || neck || neckB)) {
      col = uJersey; pRough = 0.48; isSkin = 0.0; isJersey = 1.0;
      float trim = 0.0;
      if (p.y > 1.25 && ax > 0.124) trim = 1.0;
      if (p.z > 0.0 && p.y > 1.355 && ax < 0.075 + (p.y - 1.37) * 0.9) trim = 1.0;
      if (p.y < 1.045) trim = 1.0;
      if (ax > 0.132 && abs(p.z) < 0.11) col = mix(col, uAccent, 0.92);
      col = mix(col, uTrim, trim);
      col *= 0.95 + 0.05 * step(0.5, fract((p.x + p.y) * 160.0)) * step(0.5, fract((p.x - p.y) * 160.0));
      vec2 uv;
      if (p.z > 0.035) { uv = vec2((p.x + 0.095) / 0.19, (p.y - 1.11) / 0.2);
        if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) col = mix(col, uTrim, texture2D(uNumTex, vec2(uv.x * 0.5, uv.y)).a); }
      else if (p.z < -0.035) { uv = vec2((-p.x + 0.13) / 0.26, (p.y - 1.06) / 0.36);
        if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) col = mix(col, uTrim, texture2D(uNumTex, vec2(0.5 + uv.x * 0.5, uv.y)).a); }
    }
  } else if (p.y > 0.58 && p.y <= 1.02 && ax < 0.235) {
    col = uShorts; pRough = 0.55; isSkin = 0.0;
    if (ax > 0.168 && abs(p.z) < 0.10 && p.y > 0.62 && p.y < 0.99) col = mix(col, uAccent, 0.9);
    if ((ax > 0.15 && abs(p.z - 0.01) < 0.028 && p.y > 0.62) || p.y < 0.612 || p.y > 0.99) col = uTrim;
  } else if (p.y <= 0.58) {
    if (p.y < 0.118) { col = uShoe; pRough = 0.28; isSkin = 0.0; if (p.y < 0.032) col = vec3(0.92); else if (p.y > 0.05 && p.y < 0.068) col = mix(uTrim, vec3(1.0), 0.2); }
    else if (p.y < 0.25) { col = vec3(0.92); pRough = 0.85; isSkin = 0.0; if (p.y > 0.225) col = uTrim; }
    else if (p.y > 0.38 && ((side > 0.0 && uSleeve.z > 0.5) || (side < 0.0 && uSleeve.w > 0.5))) { col = vec3(0.04); pRough = 0.45; isSkin = 0.0; }
  } else if (ax > 0.2 && p.y > 1.3 && p.y < 1.56) {
    bool hasS = (side > 0.0 && uSleeve.x > 0.5) || (side < 0.0 && uSleeve.y > 0.5);
    if (hasS && ax > 0.23 && ax < 0.63) { col = uSleeveCol; pRough = 0.45; isSkin = 0.0; }
    if (ax > 0.635 && ax < 0.675) { col = uTrim; pRough = 0.8; }
  }
  diffuseColor.rgb = col;
}`;
function styleSeed(pd) {
  const s = (pd && pd.name) || ''; let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return Math.abs(h);
}
function beardCode(pd) {
  if (pd.beard === 'none') return 0;
  if (pd.beard === 'stubble') return 1;
  if (pd.beard === 'goatee' || pd.beard === 'short' || pd.beard === 'full') return 2;
  return styleSeed(pd) % 5 === 0 ? 0 : (styleSeed(pd) % 5 < 3 ? 1 : 2);
}
function bodyMaterial(team, pd) {
  const T = TEAMS[team];
  const m = new THREE.MeshStandardMaterial({ roughness: 0.48, metalness: 0, envMapIntensity: 1.05 });
  const sl = pd.sleeve, kn = pd.knee;
  m.userData.u = {
    uSkin: { value: new THREE.Color(RO.SKIN_TONES[pd.skin] || RO.SKIN_TONES[2]) }, uJersey: { value: new THREE.Color(T.primary) },
    uTrim: { value: new THREE.Color(T.secondary) }, uShorts: { value: new THREE.Color(T.shorts || T.primary) }, uShoe: { value: new THREE.Color(pd.shoe) },
    uHairCol: { value: new THREE.Color(pd.hairColor) }, uAccent: { value: new THREE.Color(T.accent || T.secondary) }, uSleeveCol: { value: new THREE.Color(team ? '#0a0a0a' : T.secondary).lerp(new THREE.Color('#111'), team ? 0 : 0.0) },
    uSleeve: { value: new THREE.Vector4(sl === 'left' || sl === 'both' ? 1 : 0, sl === 'right' || sl === 'both' ? 1 : 0, kn === 'left' || kn === 'both' ? 1 : 0, kn === 'right' || kn === 'both' ? 1 : 0) },
    uHairStyle: { value: HAIR_CODE[pd.hair] ?? 1 }, uBeard: { value: beardCode(pd) }, uNumTex: { value: numberTex(pd.num, pd.name) },
  };
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, m.userData.u);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', BODY_VS_COMMON).replace('#include <begin_vertex>', `#include <begin_vertex>
      vBind = position; {
        vec3 p = position; float ax = abs(p.x); vec3 n = normalize(normal); float add = 0.0;
        if (p.y > 0.58 && p.y < 1.02 && ax < 0.235) {
          add += 0.028 + 0.018 * smoothstep(0.85, 0.62, p.y);
          if (p.y > 0.62 && p.y < 0.92) add += 0.016 * (1.0 - smoothstep(0.12, 0.22, ax));
        } else if (p.y >= 1.02 && p.y < 1.48 && ax < 0.22) {
          add += 0.016;
          if (p.z > 0.02 && p.y > 1.14 && p.y < 1.40 && ax < 0.16)
            transformed += vec3(0.0, 0.0, 0.032 * smoothstep(0.02, 0.08, p.z) * smoothstep(1.14, 1.24, p.y) * smoothstep(1.40, 1.30, p.y));
          if (p.z < -0.02 && p.y > 1.10 && p.y < 1.42) add += 0.012;
        } else if (p.y < 0.118) add += 0.012;
        if (p.y > 1.32 && p.y < 1.54 && ax > 0.10 && ax < 0.40)
          add += 0.040 * smoothstep(0.10, 0.20, ax) * smoothstep(0.40, 0.24, ax) * smoothstep(1.54, 1.42, p.y);
        if (ax > 0.22 && ax < 0.55 && p.y > 1.18 && p.y < 1.52)
          add += 0.028 * smoothstep(0.22, 0.30, ax) * smoothstep(0.55, 0.42, ax);
        if (ax > 0.55 && ax < 0.88 && p.y > 1.18 && p.y < 1.50) add += 0.016;
        if (p.y > 0.16 && p.y < 0.45 && ax < 0.18)
          add += 0.020 * smoothstep(0.16, 0.24, p.y) * smoothstep(0.45, 0.32, p.y);
        if (p.y > 1.47 && p.y < 1.62 && ax < 0.12) add += 0.012;
        if (p.y > 1.56 && p.y < 1.66 && ax > 0.03 && ax < 0.10 && p.z > 0.0) add += 0.012;
        transformed += n * add;
      }`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', BODY_FS_COMMON).replace('#include <color_fragment>', BODY_FS_COLOR)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = pRough;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec3 viewD = normalize(vViewPosition);
        float ndv = max(dot(normalize(vNormal), viewD), 0.0);
        float rim = pow(1.0 - ndv, 2.8);
        if (isSkin > 0.5) {
          totalEmissiveRadiance += uSkin * (0.08 + rim * 0.22) * vec3(1.0, 0.82, 0.7);
          roughnessFactor = mix(roughnessFactor, 0.42, 0.35);
        } else if (isJersey > 0.5) {
          totalEmissiveRadiance += diffuseColor.rgb * rim * 0.18;
        } else {
          totalEmissiveRadiance += diffuseColor.rgb * rim * 0.08;
        }
      `);
  };
  m.customProgramCacheKey = () => 'rrbody2';
  return m;
}
function xformGeo(geo, x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0) {
  const g = geo.clone();
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function hairMeshes(pd) {
  const out = [], hm = new THREE.MeshStandardMaterial({ color: new THREE.Color(pd.hairColor), roughness: 0.95 });
  const add = (geo, x, y, z, sx = 1, sy = 1, sz = 1, mat = hm) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.castShadow = true; out.push(m); return m; };
  switch (pd.hair) {
    case 'hightop': add(new THREE.CylinderGeometry(7.6, 8.6, 11, 18), 0, 23.5, 0.5, 1, 1, 1.28); break;
    case 'afro': add(new THREE.SphereGeometry(12, 18, 12), 0, 16.5, -1.2, 1.12, 0.95, 1.18); break;
    case 'bun': add(new THREE.SphereGeometry(4.4, 12, 8), 0, 19.5, -10); break;
    case 'dreads': {
      const g = new THREE.CylinderGeometry(1.2, 0.9, 15, 5); g.translate(0, -7.5, 0);
      for (let i = 0; i < 20; i++) {
        const a = -Math.PI * 0.72 + i / 19 * Math.PI * 1.44 + Math.PI;
        const m = add(g, Math.sin(a) * 8.2, 19 + rand(-1, 1), 1.5 + Math.cos(a) * 11.2);
        m.rotation.set(Math.cos(a) * 0.35, 0, -Math.sin(a) * 0.35);
      }
      add(new THREE.SphereGeometry(9.6, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), 0, 14, 0.6, 0.95, 0.9, 1.3);
      break;
    }
    case 'buzz': add(new THREE.SphereGeometry(9.4, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), 0, 16.2, 0.4, 1.02, 0.62, 1.08); break;
  }
  if (pd.headband) {
    const hb = new THREE.Mesh(new THREE.TorusGeometry(1, 0.14, 8, 28), new THREE.MeshStandardMaterial({ color: new THREE.Color(pd.headband), roughness: 0.6 }));
    hb.rotation.x = Math.PI / 2; hb.position.set(0, 13.6, 1.4); hb.scale.set(9.5, 13.4, 10); out.push(hb);
  }
  const skin = new THREE.Color(RO.SKIN_TONES[pd.skin] || RO.SKIN_TONES[2]);
  const skinM = new THREE.MeshStandardMaterial({ color: skin, roughness: 0.52, metalness: 0 });
  const lipM = new THREE.MeshStandardMaterial({ color: skin.clone().multiply(new THREE.Color(0xc07068)), roughness: 0.4 });
  const skinParts = [], lipParts = [], hairParts = [];
  const push = (arr, geo, x, y, z, sx, sy, sz, rx, ry, rz) => arr.push(xformGeo(geo, x, y, z, sx, sy, sz, rx, ry, rz));
  // brow ridge, cheeks, chin, jaw — read as a male head on the mannequin skull
  push(skinParts, new THREE.BoxGeometry(7.4, 1.35, 2.0, 2, 1, 2), 0, 12.35, 11.05, 1, 1, 1, 0.18, 0, 0);
  push(skinParts, new THREE.SphereGeometry(2.35, 14, 12), 0, 5.35, 10.15, 1.15, 0.95, 1.05);
  for (const sx of [-1, 1]) {
    push(skinParts, new THREE.SphereGeometry(2.4, 14, 12), sx * 4.35, 7.35, 8.15, 1.05, 1.15, 0.95);
    push(skinParts, new THREE.SphereGeometry(1.85, 14, 12), sx * 8.15, 10.15, 1.85, 0.42, 1.05, 0.72);
  }
  // nose
  push(skinParts, new THREE.BoxGeometry(1.55, 3.15, 2.35), 0, 9.15, 12.35, 1, 1, 1, 0.18, 0, 0);
  push(skinParts, new THREE.BoxGeometry(1.85, 1.15, 1.05), 0, 7.75, 13.15);
  // lips
  push(lipParts, new THREE.BoxGeometry(3.1, 0.55, 0.9), 0, 6.85, 12.05);
  push(lipParts, new THREE.BoxGeometry(2.7, 0.45, 0.75), 0, 6.25, 11.95);
  // beard geometry for heavier styles
  const bKind = pd.beard || (['none', 'stubble', 'stubble', 'goatee', 'short', 'full'][styleSeed(pd) % 6]);
  const beardM = new THREE.MeshStandardMaterial({ color: new THREE.Color(pd.hairColor).multiplyScalar(0.75), roughness: 0.92 });
  if (bKind === 'goatee' || bKind === 'short' || bKind === 'full') {
    push(hairParts, new THREE.BoxGeometry(2.2, 3.1, 1.6), 0, 4.6, 11.2);
    if (bKind !== 'goatee') {
      push(hairParts, new THREE.BoxGeometry(7.4, 2.4, 2.2), 0, 5.7, 9.6);
      for (const sx of [-1, 1]) push(hairParts, new THREE.BoxGeometry(1.6, 3.4, 2.8), sx * 5.3, 7.2, 7.8);
    }
    if (bKind === 'full') {
      push(hairParts, new THREE.BoxGeometry(6.6, 2.8, 2.4), 0, 6.4, 10.4);
      push(hairParts, new THREE.BoxGeometry(3.4, 1.0, 1.2), 0, 8.15, 12.5); // mustache
    }
  } else if (bKind === 'stubble' && styleSeed(pd) % 2 === 0) {
    push(hairParts, new THREE.BoxGeometry(3.0, 0.7, 1.0), 0, 8.05, 12.35); // light mustache
  }
  const mergeOrSkip = (arr, mat) => {
    if (!arr.length) return;
    const merged = mergeGeometries(arr, false);
    if (!merged) return;
    merged.computeVertexNormals();
    const mesh = new THREE.Mesh(merged, mat); mesh.castShadow = true; out.push(mesh);
  };
  mergeOrSkip(skinParts, skinM);
  mergeOrSkip(lipParts, lipM);
  mergeOrSkip(hairParts, beardM);
  const eyeW = new THREE.MeshStandardMaterial({ color: 0xf3f0ea, roughness: 0.32 });
  const eyeI = new THREE.MeshStandardMaterial({ color: 0x2a1c12, roughness: 0.16 });
  const eyeP = new THREE.MeshStandardMaterial({ color: 0x0a0806, roughness: 0.12 });
  const eyeH = new THREE.MeshBasicMaterial({ color: 0xffffff });
  for (const sx of [-1, 1]) {
    add(new THREE.SphereGeometry(1.12, 16, 14), sx * 3.05, 10.45, 10.85, 1.08, 0.88, 0.78, eyeW);
    add(new THREE.SphereGeometry(0.62, 14, 12), sx * 3.05, 10.42, 11.42, 1, 0.92, 0.62, eyeI);
    add(new THREE.SphereGeometry(0.28, 12, 10), sx * 3.05, 10.40, 11.72, 1, 1, 0.7, eyeP);
    add(new THREE.SphereGeometry(0.14, 8, 6), sx * 3.05 - 0.22, 10.62, 12.05, 1, 1, 0.6, eyeH);
  }
  const browM = new THREE.MeshStandardMaterial({ color: new THREE.Color(pd.hairColor).multiplyScalar(0.62), roughness: 0.9 });
  for (const sx of [-1, 1]) { const b = add(new THREE.BoxGeometry(2.85, 0.62, 0.85), sx * 3.15, 12.22, 11.55, 1, 1, 1, browM); b.rotation.z = sx * -0.16; }
  return out;
}
const SKIN_TEX = [];
const SKIN_TO_TEX = [0, 1, 2, 2, 3, 3];
const HAIR_REMAP = { cornrows: 'braids', hightop: 'twists', afro: 'crop', dreads: 'braids', bun: 'crop' };
// v2: per-tone multiplier on the 4 skin maps so the 6 roster tones read as 6 distinct complexions
const SKIN_MUL = [[1, 1, 1], [1, 1, 1], [1.08, 1.06, 1.05], [0.80, 0.78, 0.77], [1, 1, 1], [0.70, 0.68, 0.68]];
const HAIR_MESH = {
  bald: [],
  buzz: ['RR_Hair_crop'],
  fade: ['RR_Hair_crop', 'RR_Hair_fadebase'],
  crop: ['RR_Hair_crop'],
  braids: ['RR_Hair_fadebase'],
  short: ['RR_Hair_short'],
  twists: ['RR_Hair_twists'],
  // leftover long styles remap to short caps so a bad roster never shows long hair
  cornrows: ['RR_Hair_fadebase'],
  hightop: ['RR_Hair_twists'],
  afro: ['RR_Hair_crop'],
  dreads: ['RR_Hair_fadebase'],
  bun: ['RR_Hair_crop'],
};
const BEARD_MESH = {
  none: [], stubble: [], short: ['RR_Beard_short'], goatee: ['RR_Beard_short'], full: ['RR_Beard_full'],
};
function hash01(s, salt) {
  let h = 2166136261 ^ (salt || 0);
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 999;
}
function makeFeel(pd) {
  const n = (pd && pd.name) || String((pd && pd.num) || 0);
  const u = salt => hash01(n, salt);
  return {
    stride: 0.90 + u(11) * 0.20,
    armCarry: 0.80 + u(17) * 0.40,
    lean: 0.82 + u(23) * 0.40,
    idleSway: 0.65 + u(29) * 0.70,
    dribbleH: 0.80 + u(31) * 0.42,
    asym: (u(37) - 0.5) * 0.16,
    breathHz: 0.80 + u(41) * 0.50,
    gaitOff: u(43) * 0.22,
    look: 0.65 + u(47) * 0.55,
    hipSwing: 0.70 + u(53) * 0.55
  };
}
function beardStyle(pd) {
  let b = pd.beard;
  if (!b) {
    const v = hash01(pd.name || pd.num, 99);
    if (v < 0.28) b = 'none';
    else if (v < 0.52) b = 'stubble';
    else if (v < 0.72) b = 'short';
    else if (v < 0.86) b = 'short'; // no goatee mesh
    else b = 'full';
  }
  if (b === 'goatee') b = 'short';
  return b;
}
function applyFaceMorphs(model, pd) {
  const seed = pd.name || String(pd.num || 0);
  const keys = ['RR_Jaw', 'RR_Chin', 'RR_ChinOut', 'RR_NoseWide', 'RR_NoseCurve', 'RR_CheekL', 'RR_CheekR', 'RR_HeadShape'];
  model.traverse(o => {
    if (!o.isMesh || !o.morphTargetDictionary || !o.morphTargetInfluences) return;
    keys.forEach((k, i) => {
      const idx = o.morphTargetDictionary[k];
      if (idx == null) return;
      o.morphTargetInfluences[idx] = hash01(seed, i + 3) * 0.65;
    });
    const l = o.morphTargetDictionary.RR_CheekL, r = o.morphTargetDictionary.RR_CheekR;
    if (l != null && r != null) o.morphTargetInfluences[r] = o.morphTargetInfluences[l];
  });
}

function numberTex(num, name) {
  // hooper34: block digits. R = fill (trim colour), G = outline ring. Front number in u 0..0.5, back (name + number)
  // in u 0.5..1; the jersey's numUv attribute (see jerseyNumUv) maps each chest/back panel into those halves.
  const tex = canvasTex(2048, 1024, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.lineJoin = 'miter'; g.miterLimit = 3;
    const fit = (txt, cx, cy, bw, bh, ol) => {
      let px = bh * 1.45; g.font = `900 ${px}px "Arial Black", Arial, sans-serif`;
      let m = g.measureText(txt);
      const sc = Math.min(1, (bw - 2 * ol) / Math.max(1, m.width), (bh - 2 * ol) / Math.max(1, m.actualBoundingBoxAscent + m.actualBoundingBoxDescent));
      px *= sc; g.font = `900 ${px}px "Arial Black", Arial, sans-serif`; m = g.measureText(txt);
      const y = cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
      g.strokeStyle = '#00ff00'; g.lineWidth = ol * 2; g.strokeText(txt, cx, y);
      g.fillStyle = '#ff0000'; g.fillText(txt, cx, y);
    };
    const n = String(num);
    fit(n, w * 0.25, h * 0.50, w * 0.40, h * 0.70, 22);
    const last = (name.replace(/".*?"/g, '').trim().split(/\s+/).pop() || '').toUpperCase().slice(0, 12);
    if (last) fit(last, w * 0.75, h * 0.13, w * 0.44, h * 0.15, 6);
    fit(n, w * 0.75, h * 0.58, w * 0.42, h * 0.66, 20);
  }, false);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
// Per-vertex number UV from the rest pose: front panel -> u 0..0.5, back panel -> u 0.5..1. The glb's decal panels
// (COLOR_0 = black) give each side's centre and height; the digits are drawn on the jersey colour, not a box.
function jerseyNumUv(model, o) {
  const g = o.geometry; if (!g || g.attributes.numUv || !g.attributes.color) return;
  model.updateMatrixWorld(true);
  const n = g.attributes.position.count, c = g.attributes.color, v = new THREE.Vector3(), P = new Float32Array(n * 3);
  let zc = 0;
  for (let i = 0; i < n; i++) { o.getVertexPosition(i, v); o.localToWorld(v); model.worldToLocal(v); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; zc += v.z; }
  zc /= n;
  const toe = model.getObjectByName('mixamorigLeftToeBase'), foot = model.getObjectByName('mixamorigLeftFoot');
  let fwd = 1; if (toe && foot) { const a = toe.getWorldPosition(new THREE.Vector3()), b = foot.getWorldPosition(new THREE.Vector3()); model.worldToLocal(a); model.worldToLocal(b); fwd = a.z >= b.z ? 1 : -1; }
  // Placement from the garment itself: hem yB .. shoulder yT. Front digits centred on the chest, back name over number.
  let yB = 1e9, yT = -1e9, cx = 0;
  for (let i = 0; i < n; i++) { yB = Math.min(yB, P[i * 3 + 1]); yT = Math.max(yT, P[i * 3 + 1]); cx += P[i * 3]; }
  cx /= n; const L = Math.max(0.3, yT - yB);
  const F = { cy: yB + 0.655 * L, hy: 0.21 * L / 0.70 }, B = { cy: yB + 0.55 * L, hy: 0.27 * L / 0.66 };
  B.cy += (0.50 - 0.42) * B.hy; // canvas back number centre sits at v 0.42
  const nrm = g.attributes.normal, nq = new THREE.Vector3(), mq = new THREE.Matrix3();
  mq.getNormalMatrix(new THREE.Matrix4().copy(model.matrixWorld).invert().multiply(o.matrixWorld));
  const uv = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], front = (P[i * 3 + 2] - zc) * fwd > 0, Q = front ? F : B, k = 0.5 / Q.hy;
    // texture is 2:1, so 1 m spans k in u and 2k in v (square texels); viewer's right is +x from the front, -x from the back
    uv[i * 3] = front ? 0.25 + (x - cx) * k * fwd : 0.75 - (x - cx) * k * fwd;
    uv[i * 3 + 1] = 0.5 + (y - Q.cy) * 2 * k;
    // only surfaces that face the camera front/back take a decal (keeps the back name off the side seams)
    let face = 1; if (nrm) { nq.fromBufferAttribute(nrm, i).applyMatrix3(mq); face = Math.abs(nq.z) / Math.max(1e-6, nq.length()); }
    uv[i * 3 + 2] = face;
  }
  g.setAttribute('numUv', new THREE.BufferAttribute(uv, 3));
}
function cloneMat(m) {
  if (!m) return m;
  if (Array.isArray(m)) return m.map(cloneMat);
  const c = m.clone();
  if (c.map) prepTex(c.map, true);
  if (c.normalMap) prepTex(c.normalMap, false);
  if (c.roughnessMap) prepTex(c.roughnessMap, false);
  if (c.alphaMap) prepTex(c.alphaMap, false);
  c.envMapIntensity = c.envMapIntensity || 1.0;
  return c;
}
function kitMaterial(kind, team, pd) {
  const T = TEAMS[team];
  const base = kind === 'shorts' ? (T.shorts || T.primary) : T.primary;
  const m = new THREE.MeshPhysicalMaterial({
    roughness: kind === 'jersey' ? 0.50 : 0.56, metalness: 0, envMapIntensity: 1.18,
    vertexColors: true,
    sheen: 0.42, sheenColor: new THREE.Color(0xffffff), sheenRoughness: 0.48,
  });
  m.userData.u = {
    uBase: { value: new THREE.Color(base) },
    uTrim: { value: new THREE.Color(T.secondary) },
    uAccent: { value: new THREE.Color(T.accent || T.secondary) },
    uNumTex: { value: kind === 'jersey' ? numberTex(pd.num, pd.name) : null },
  };
  { // digit outline: the accent if it separates from both jersey and digit colours, else white / near-black
    const B = m.userData.u.uBase.value, Tr = m.userData.u.uTrim.value, Ac = m.userData.u.uAccent.value;
    const d = (a, b) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b), lum = c => c.r * 0.3 + c.g * 0.55 + c.b * 0.15;
    const ol = (d(Ac, B) > 0.45 && d(Ac, Tr) > 0.45) ? Ac.clone() : new THREE.Color(lum(B) > 0.6 && lum(Tr) > 0.45 ? 0x141414 : 0xffffff);
    m.userData.u.uOutline = { value: ol };
  }
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, m.userData.u);
    const useNum = kind === 'jersey' ? '1' : '0';
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vNumUv;' + (kind === 'jersey' ? '\nattribute vec3 numUv;\nvarying float vNumFace;' : ''))
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n  vNumUv = ' + (kind === 'jersey' ? 'numUv.xy;\n  vNumFace = numUv.z' : 'vec2(-1.0)') + ';')
      // v3w: the body's deltoid/chest skin sat 0–1 cm in front of the jersey at the armholes (different skin weights) →
      // sawtooth z-fight edge. The jersey wins the depth test within 3.5 cm (view-space bias; silhouette unchanged).
      .replace('#include <project_vertex>', '#include <project_vertex>' + (kind === 'jersey' ? '\n  gl_Position = projectionMatrix * (mvPosition + vec4(0.0, 0.0, 0.02, 0.0));' : ''));
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vNumUv;\n${kind === 'jersey' ? 'varying float vNumFace;' : ''}\nuniform vec3 uBase, uTrim, uAccent, uOutline;\nuniform sampler2D uNumTex;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        // COLOR_0: white = body of the garment, red = collar/arm trim, black = number panel (jersey colour too).
        vec3 col = uBase;
        col = mix(col, uAccent, clamp(vColor.g * (1.0 - vColor.r), 0.0, 1.0));
        col = mix(col, uTrim, clamp(vColor.r * (1.0 - vColor.g), 0.0, 1.0));
        ${kind === 'jersey' ? '' : '/*'}
        {
          vec2 uv = vNumUv;
          float inF = step(0.02, uv.x) * step(uv.x, 0.48);
          float inB = step(0.52, uv.x) * step(uv.x, 0.98);
          float inV = step(0.0, uv.y) * step(uv.y, 1.0);
          vec4 t = texture2D(uNumTex, uv);
          float m = max(inF, inB) * inV * smoothstep(0.55, 0.75, vNumFace);
          float fill = smoothstep(0.35, 0.65, t.r) * m, ring = smoothstep(0.35, 0.65, t.g) * m;
          col = mix(col, uOutline, ring);
          col = mix(col, uTrim, fill);
        }
        ${kind === 'jersey' ? '' : '*/'}
        diffuseColor.rgb = col;`);
  };
  m.customProgramCacheKey = () => 'rrkit36-' + kind;
  return m;
}
const SKIN_NORM = [];
const SKIN_ROUGH = [];
let STUBBLE_TEX = null;
function skinMaterial(pd) {
  const idx = SKIN_TO_TEX[Math.max(0, Math.min(5, pd.skin | 0))] ?? 2;
  const map = SKIN_TEX[idx] || null;
  const tone = new THREE.Color(RO.SKIN_TONES[pd.skin] || RO.SKIN_TONES[2]);
  const sheenCol = new THREE.Color(0xffc9a8).lerp(tone, 0.45);
  const m = new THREE.MeshPhysicalMaterial({
    map, color: new THREE.Color(...(SKIN_MUL[pd.skin | 0] || [1, 1, 1])).lerp(tone, 0.04),
    roughness: 1.0, metalness: 0, envMapIntensity: 0.82,
    normalMap: SKIN_NORM[idx] || null,
    roughnessMap: SKIN_ROUGH[idx] || null,
    normalScale: new THREE.Vector2(0.42, 0.42),
    sheen: 0.58, sheenColor: sheenCol, sheenRoughness: 0.42,
    clearcoat: 0.05, clearcoatRoughness: 0.62,
  });
  m.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      roughnessFactor = mix(0.48, 0.82, clamp(roughnessFactor, 0.0, 1.0));`);
  };
  const beard = beardStyle(pd);
  if (beard === 'stubble' && STUBBLE_TEX && map) {
    // darken the jaw slightly via a cheap color shift; stubble map is mixed in onBeforeCompile
    m.userData.stubble = STUBBLE_TEX;
    const prevSkin = m.onBeforeCompile;
    m.onBeforeCompile = sh => {
      if (prevSkin) prevSkin(sh);
      sh.uniforms.uStubble = { value: STUBBLE_TEX };
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uStubble;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          float stub = texture2D(uStubble, vMapUv).a;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.45, stub * 0.85);`);
    };
    m.customProgramCacheKey = () => 'rrskin15-stub';
  }
  return m;
}
function shoeMaterial(team, pd) {
  // hooper34: basketball sneaker read from the shoe's own bounding box (pattern space is the int16-normalised mesh,
  // not metres, so bands are fractions of the measured height / length): dark leather upper, white midsole, light
  // outsole, team-colour heel counter + side stripe + collar lining. Matte, no metal/clearcoat (that read as silver).
  const T = TEAMS[team];
  const accent = new THREE.Color(T.primary), trim = new THREE.Color(T.secondary);
  const lum = c => c.r * 0.3 + c.g * 0.55 + c.b * 0.15;
  const acc = lum(accent) > 0.12 ? accent : trim;
  const m = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, roughness: 0.62, metalness: 0.0, envMapIntensity: 0.75, vertexColors: false,
    sheen: 0.18, sheenColor: new THREE.Color(0xffffff), sheenRoughness: 0.6,
  });
  m.userData.u = { uAcc: { value: acc }, uShoeInv: { value: new THREE.Matrix4() }, uShoeBox: { value: new THREE.Vector4(-0.7161, 1.4322, -0.9906, 1.9906) } };
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, m.userData.u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vShoeP;\nuniform mat4 uShoeInv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vShoeP = (uShoeInv * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vShoeP;\nuniform vec3 uAcc;\nuniform vec4 uShoeBox;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float f = clamp((vShoeP.y - uShoeBox.x) / uShoeBox.y, 0.0, 1.0);   // 0 floor .. 1 collar top
        float u = clamp((vShoeP.z - uShoeBox.z) / uShoeBox.w, 0.0, 1.0);   // 0 heel .. 1 toe
        // ~23 cm mid-top: outsole ~0.8 cm, midsole to ~3 cm at the heel, ~2.4 cm under the toe (toe spring)
        float midTop = mix(0.135, 0.105, smoothstep(0.55, 0.95, u));
        float outsole = 1.0 - smoothstep(0.030, 0.042, f);
        float midsole = (1.0 - smoothstep(midTop - 0.008, midTop + 0.008, f)) * (1.0 - outsole);
        float upper = 1.0 - outsole - midsole;
        vec3 col = vec3(0.035, 0.035, 0.04);                                    // black leather upper
        float toeBox = smoothstep(0.80, 0.90, u) * (1.0 - smoothstep(0.30, 0.38, f));
        col = mix(col, vec3(0.16, 0.16, 0.17), toeBox * 0.7);                 // slightly lighter toe cap
        float heel = (1.0 - smoothstep(0.14, 0.20, u)) * smoothstep(midTop, midTop + 0.03, f) * (1.0 - smoothstep(0.62, 0.68, f));
        float d = f - (0.20 + 0.42 * (1.0 - u));                                // swoosh-like side stripe rising to the heel
        float stripe = (1.0 - smoothstep(0.025, 0.040, abs(d))) * smoothstep(0.25, 0.35, u) * (1.0 - smoothstep(0.82, 0.88, u));
        float hm = mix(0.76, 0.32, smoothstep(0.40, 0.88, u)); hm = mix(hm, 0.26, smoothstep(0.88, 1.0, u));
        float collar = smoothstep(hm - 0.05, hm - 0.025, f) * (1.0 - smoothstep(0.40, 0.50, u));
        col = mix(col, uAcc, clamp(heel + stripe + collar, 0.0, 1.0));
        col = mix(col, vec3(0.94, 0.94, 0.92), midsole);                     // white midsole
        col = mix(col, vec3(0.80, 0.78, 0.74), outsole);                     // light gum outsole
        diffuseColor.rgb = col;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.85, outsole + midsole * 0.4);`);
  };
  m.customProgramCacheKey = () => 'rrshoe-34';
  return m;
}

function findAttr(geo, names) {
  const keys = Object.keys(geo.attributes);
  for (const n of names) {
    if (geo.attributes[n]) return geo.attributes[n];
    const hit = keys.find(k => k.toLowerCase() === n.toLowerCase());
    if (hit) return geo.attributes[hit];
  }
  return null;
}
function ensureBindAttrs(geo) {
  if (!geo || geo.userData.rrBind) return geo;
  let pos = findAttr(geo, ['_BINDPOS', 'bindPos', '_bindpos']);
  let arm = findAttr(geo, ['_ARMW', 'armW', '_armw']);
  if (!pos) {
    const a = findAttr(geo, ['uv1', 'UV1']);
    const b = findAttr(geo, ['uv2', 'UV2']);
    if (a && b && a.count === b.count) {
      const n = a.count;
      const pa = new Float32Array(n * 3), wa = new Float32Array(n);
      const aa = a.array, ba = b.array, as = a.itemSize || 2, bs = b.itemSize || 2;
      for (let i = 0; i < n; i++) {
        pa[i * 3] = aa[i * as];
        pa[i * 3 + 1] = aa[i * as + 1];
        pa[i * 3 + 2] = ba[i * bs];
        wa[i] = ba[i * bs + 1];
      }
      pos = new THREE.BufferAttribute(pa, 3);
      arm = new THREE.BufferAttribute(wa, 1);
    }
  }
  if (pos) {
    geo.setAttribute('bindPos', pos);
    if (!geo.attributes._BINDPOS) geo.setAttribute('_BINDPOS', pos);
  }
  if (arm) {
    geo.setAttribute('armW', arm);
    if (!geo.attributes._ARMW) geo.setAttribute('_ARMW', arm);
  }
  geo.userData.rrBind = !!(pos && arm);
  return geo;
}

const HUMAN_KIT_VS = `#include <common>
attribute vec3 bindPos;
attribute float armW;
varying vec3 vBind;
varying float vArmW;`;
const HUMAN_KIT_FS = `#include <common>
varying vec3 vBind;
varying float vArmW;
uniform vec3 uJersey, uTrim, uShorts, uAccent;
uniform sampler2D uNumTex;
float kitCloth = 0.0;`;
const HUMAN_KIT_COLOR = `#include <color_fragment>
{ kitCloth = 0.0; }`

function humanBodyMaterial(team, pd) {
  const T = TEAMS[team];
  const idx = SKIN_TO_TEX[Math.max(0, Math.min(5, pd.skin | 0))] ?? 2;
  const map = SKIN_TEX[idx] || null;
  const tone = new THREE.Color(RO.SKIN_TONES[pd.skin] || RO.SKIN_TONES[2]);
  const sheenCol = new THREE.Color(0xffc9a8).lerp(tone, 0.45);
  const m = new THREE.MeshPhysicalMaterial({
    map,
    color: new THREE.Color(...(SKIN_MUL[pd.skin | 0] || [1, 1, 1])).lerp(tone, 0.04),
    roughness: 1.0, metalness: 0, envMapIntensity: 0.86,
    normalMap: SKIN_NORM[idx] || null,
    roughnessMap: SKIN_ROUGH[idx] || null,
    normalScale: new THREE.Vector2(0.72, 0.72),
    sheen: 0.70, sheenColor: sheenCol, sheenRoughness: 0.36,
    clearcoat: 0.14, clearcoatRoughness: 0.42,
  });
  m.userData.u = {
    uJersey: { value: new THREE.Color(T.primary) },
    uTrim: { value: new THREE.Color(T.secondary) },
    uShorts: { value: new THREE.Color(T.shorts || T.primary) },
    uAccent: { value: new THREE.Color(T.accent || T.secondary) },
    uNumTex: { value: numberTex(pd.num, pd.name) },
    // v2 facial hair as a texture layer on the shared body (no extra meshes): stubble / short / full by strength
    uStubble: { value: STUBBLE_TEX }, uBeardK: { value: STUBBLE_TEX ? ({ none: 0, stubble: 0.6, short: 0.95, full: 1.0 }[beardStyle(pd)] || 0) : 0 },
    uBeardCol: { value: new THREE.Color(pd.hairColor || '#1a1410').multiplyScalar(0.55) },
  };
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, m.userData.u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', HUMAN_KIT_VS)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      vBind = bindPos;
      vArmW = armW;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', HUMAN_KIT_FS + '\nuniform sampler2D uStubble; uniform float uBeardK; uniform vec3 uBeardCol;')
      .replace('#include <color_fragment>', HUMAN_KIT_COLOR)
      .replace('#include <map_fragment>', `#include <map_fragment>
        if (uBeardK > 0.0) { float stb = texture2D(uStubble, vMapUv).a; float bk = clamp(stb * (0.6 + uBeardK * 0.9), 0.0, 1.0) * uBeardK;
          diffuseColor.rgb = mix(diffuseColor.rgb, min(diffuseColor.rgb, uBeardCol + diffuseColor.rgb * 0.25), bk * 0.92); }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(mix(0.42, 0.78, clamp(roughnessFactor, 0.0, 1.0)), 0.56, kitCloth);`)
      // hooper24 skin: cheap subsurface-ish warm wrap on skin only (light bleeding into the terminator).
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.060, 0.026, 0.018) * (1.0 - kitCloth);`);
  };
  m.customProgramCacheKey = () => 'rrhumanbody31';
  return m;
}
function preferKitColor(mesh) {
  const g = mesh.geometry;
  if (!g) return;
  const c0 = g.attributes.color;
  const c1 = g.attributes.color1;
  if (!c1) return;
  let uniform = true;
  if (c0 && c0.array && c0.array.length) {
    const a = c0.array, n = c0.itemSize || 3;
    const r0 = a[0], g0 = a[1], b0 = a[2];
    for (let i = 0; i < a.length; i += n) {
      if (Math.abs(a[i] - r0) > 0.02 || Math.abs(a[i + 1] - g0) > 0.02 || Math.abs(a[i + 2] - b0) > 0.02) { uniform = false; break; }
    }
  }
  if (uniform) g.setAttribute('color', c1);
}
// v3w: jersey ↔ body skin fit (the GLB is meshopt-compressed, so this is the Blender "Data Transfer → vertex groups,
// nearest face-interpolated" step done once at load). Root cause of the jagged armholes: the jersey's own weights near the
// shoulders were stiffer than the body's (deltoid/clavicle/upper-arm), so with the arms down or overhead the body skin slid
// out through the jersey in a sawtooth. Each jersey vertex now takes the inverse-distance blend of its nearest body
// vertices' weights (top 4 bones), then one smoothing pass over jersey neighbours. Shared geometry → done once.
function fitJersey(model) {
  let body = null, jer = null;
  model.traverse(o => { if (o.isSkinnedMesh) { if (o.name === 'RR_Body') body = o; else if (o.name === 'RR_Jersey') jer = o; } });
  if (!body || !jer || jer.geometry.userData.fit || body.skeleton !== jer.skeleton && body.skeleton.bones.length !== jer.skeleton.bones.length) return;
  const gB = body.geometry, gJ = jer.geometry, pB = gB.attributes.position, pJ = gJ.attributes.position;
  const siB = gB.attributes.skinIndex, swB = gB.attributes.skinWeight, siJ = gJ.attributes.skinIndex, swJ = gJ.attributes.skinWeight;
  const v = new THREE.Vector3(), nB = pB.count, nJ = pJ.count, PB = new Float32Array(nB * 3), PJ = new Float32Array(nJ * 3);
  let y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < nB; i++) { v.fromBufferAttribute(pB, i).applyMatrix4(body.bindMatrix); PB[i * 3] = v.x; PB[i * 3 + 1] = v.y; PB[i * 3 + 2] = v.z; y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
  for (let i = 0; i < nJ; i++) { v.fromBufferAttribute(pJ, i).applyMatrix4(jer.bindMatrix); PJ[i * 3] = v.x; PJ[i * 3 + 1] = v.y; PJ[i * 3 + 2] = v.z; }
  const H = Math.max(1e-3, y1 - y0), cs = H / 60, key = (x, y, z) => (Math.floor(x / cs) * 73856093) ^ (Math.floor(y / cs) * 19349663) ^ (Math.floor(z / cs) * 83492791);
  const grid = new Map();
  for (let i = 0; i < nB; i++) { const k = key(PB[i * 3], PB[i * 3 + 1], PB[i * 3 + 2]); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i); }
  const bones = body.skeleton.bones, armToShoulder = {};
  bones.forEach((b, i) => { const mm = /(Left|Right)(Arm|ForeArm|Hand)$/.exec(b.name.replace(/^mixamorig:?/, '')); if (mm) { const si = bones.findIndex(o => o.name.replace(/^mixamorig:?/, '') === mm[1] + 'Shoulder'); if (si >= 0) armToShoulder[i] = si; } });
  const maxD = H * 0.05, W = new Float32Array(nJ * 4), I = new Uint16Array(nJ * 4);
  let moved = 0;
  for (let j = 0; j < nJ; j++) {
    const x = PJ[j * 3], y = PJ[j * 3 + 1], z = PJ[j * 3 + 2], cand = [];
    for (let r = 1; r <= 3 && cand.length < 6; r++) {
      cand.length = 0;
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
        const a = grid.get(key(x + dx * cs, y + dy * cs, z + dz * cs)); if (!a) continue;
        for (const i of a) { const ex = PB[i * 3] - x, ey = PB[i * 3 + 1] - y, ez = PB[i * 3 + 2] - z; cand.push([ex * ex + ey * ey + ez * ez, i]); }
      }
    }
    const acc = new Map();
    for (let q = 0; q < 4; q++) acc.set(siJ.getComponent(j, q), (acc.get(siJ.getComponent(j, q)) || 0)); // keep slots
    cand.sort((a, b) => a[0] - b[0]);
    const near = cand.slice(0, 6).filter(c => Math.sqrt(c[0]) < maxD);
    if (!near.length) { for (let q = 0; q < 4; q++) { I[j * 4 + q] = siJ.getComponent(j, q); W[j * 4 + q] = swJ.getComponent(j, q); } continue; }
    const m = new Map(); let tw = 0;
    for (const [d2, i] of near) { const w = 1 / (Math.sqrt(d2) + cs * 0.1); tw += w; for (let q = 0; q < 4; q++) { const b = siB.getComponent(i, q), bw = swB.getComponent(i, q); if (bw > 0) m.set(b, (m.get(b) || 0) + w * bw); } }
    // sleeveless jersey: the arm bones may only carry 25% (the cap rides the clavicle), the rest goes to the shoulder bone
    if (!/[?&]jfit=2/.test(location.search)) for (const [b, w] of [...m.entries()]) { const sh = armToShoulder[b]; if (sh != null && w > 0) { m.set(b, w * 0.25); m.set(sh, (m.get(sh) || 0) + w * 0.75); } }
    const top = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4); const s = top.reduce((a, e) => a + e[1], 0) || 1;
    for (let q = 0; q < 4; q++) { I[j * 4 + q] = top[q] ? top[q][0] : 0; W[j * 4 + q] = top[q] ? top[q][1] / s : 0; }
    moved++;
  }
  for (let j = 0; j < nJ; j++) for (let q = 0; q < 4; q++) { siJ.setComponent(j, q, I[j * 4 + q]); swJ.setComponent(j, q, W[j * 4 + q]); }
  siJ.needsUpdate = true; swJ.needsUpdate = true;
  gJ.userData.fit = { moved, n: nJ };
  if (typeof window !== 'undefined') window.__jerseyFit = gJ.userData.fit;
}
// v3w: the jersey's armhole/collar boundary was a sawtooth (faces cut from the body mesh) — straighten the open edge loops
// once at load: weld by position, find edges used by one triangle, Laplacian-smooth those boundary vertices along the loop.
function smoothJerseyEdge(model) {
  let jer = null; model.traverse(o => { if (o.isSkinnedMesh && o.name === 'RR_Jersey') jer = o; });
  if (!jer || jer.geometry.userData.edgeSmoothed) return;
  const g = jer.geometry, P = g.attributes.position, n = P.count, idx = g.index ? g.index.array : null; if (!idx) return;
  const kOf = i => Math.round(P.getX(i) * 1e4) + ',' + Math.round(P.getY(i) * 1e4) + ',' + Math.round(P.getZ(i) * 1e4);
  const wid = new Int32Array(n), keys = new Map(); let nw = 0;
  for (let i = 0; i < n; i++) { const k = kOf(i); let w = keys.get(k); if (w == null) keys.set(k, w = nw++); wid[i] = w; }
  const ec = new Map(), ek = (a, b) => a < b ? a * 1e6 + b : b * 1e6 + a;
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) { const a = wid[idx[t + e]], b = wid[idx[t + (e + 1) % 3]]; if (a !== b) { const k = ek(a, b); ec.set(k, (ec.get(k) || 0) + 1); } }
  const nb = new Map();
  for (const [k, c] of ec) if (c === 1) { const a = Math.floor(k / 1e6), b = k % 1e6; (nb.get(a) || nb.set(a, []).get(a)).push(b); (nb.get(b) || nb.set(b, []).get(b)).push(a); }
  const pos = new Float32Array(nw * 3), members = Array.from({ length: nw }, () => []);
  for (let i = 0; i < n; i++) { const w = wid[i]; members[w].push(i); pos[w * 3] = P.getX(i); pos[w * 3 + 1] = P.getY(i); pos[w * 3 + 2] = P.getZ(i); }
  let moved = 0;
  for (let it = 0; it < 4; it++) {
    const nxt = new Map();
    for (const [w, ns] of nb) { if (ns.length !== 2) continue; const a = ns[0], b = ns[1];
      nxt.set(w, [0, 1, 2].map(c => pos[w * 3 + c] * 0.5 + (pos[a * 3 + c] + pos[b * 3 + c]) * 0.25)); }
    for (const [w, v] of nxt) { pos[w * 3] = v[0]; pos[w * 3 + 1] = v[1]; pos[w * 3 + 2] = v[2]; }
  }
  for (const [w, ns] of nb) { if (ns.length !== 2) continue; for (const i of members[w]) { P.setXYZ(i, pos[w * 3], pos[w * 3 + 1], pos[w * 3 + 2]); moved++; } }
  P.needsUpdate = true; g.userData.edgeSmoothed = moved;
  if (typeof window !== 'undefined') window.__jerseyEdge = { boundary: nb.size, moved };
}
// v3w: armhole spikes — neighbouring jersey verts carried very different arm weights (sawtooth), so with the arms overhead
// the rim tore into spikes. Diffuse the skin weights over the welded mesh around the shoulders so adjacent verts move together.
function smoothJerseyWeights(model) {
  let jer = null; model.traverse(o => { if (o.isSkinnedMesh && o.name === 'RR_Jersey') jer = o; });
  if (!jer || jer.geometry.userData.wSmoothed) return;
  const g = jer.geometry, P = g.attributes.position, n = P.count, idx = g.index ? g.index.array : null; if (!idx) return;
  const SI = g.attributes.skinIndex, SW = g.attributes.skinWeight, bones = jer.skeleton.bones;
  const armish = new Set(); bones.forEach((b, i) => { if (/(Shoulder|Arm|ForeArm)$/.test(b.name.replace(/^mixamorig:?/, ''))) armish.add(i); });
  const kOf = i => Math.round(P.getX(i) * 1e4) + ',' + Math.round(P.getY(i) * 1e4) + ',' + Math.round(P.getZ(i) * 1e4);
  const wid = new Int32Array(n), keys = new Map(); let nw = 0;
  for (let i = 0; i < n; i++) { const k = kOf(i); let w = keys.get(k); if (w == null) keys.set(k, w = nw++); wid[i] = w; }
  const adj = Array.from({ length: nw }, () => new Set());
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) { const a = wid[idx[t + e]], b = wid[idx[t + (e + 1) % 3]]; if (a !== b) { adj[a].add(b); adj[b].add(a); } }
  let W = Array.from({ length: nw }, () => null), first = new Int32Array(nw).fill(-1);
  for (let i = 0; i < n; i++) { const w = wid[i]; if (first[w] >= 0) continue; first[w] = i; const m = new Map(); for (let q = 0; q < 4; q++) { const bw = SW.getComponent(i, q); if (bw > 0) m.set(SI.getComponent(i, q), (m.get(SI.getComponent(i, q)) || 0) + bw); } W[w] = m; }
  // region: verts with any shoulder/arm weight, grown by one ring
  const touch = w => { for (const b of W[w].keys()) if (armish.has(b)) return true; return false; };
  const reg = new Set(); for (let w = 0; w < nw; w++) if (touch(w)) { reg.add(w); for (const o of adj[w]) reg.add(o); }
  for (let it = 0; it < 8; it++) {
    const nx = new Map();
    for (const w of reg) { const m = new Map(); for (const [b, v] of W[w]) m.set(b, v * 0.5); const k = 0.5 / Math.max(1, adj[w].size);
      for (const o of adj[w]) for (const [b, v] of W[o]) m.set(b, (m.get(b) || 0) + v * k); nx.set(w, m); }
    for (const [w, m] of nx) W[w] = m;
  }
  let moved = 0;
  for (let i = 0; i < n; i++) { const w = wid[i]; if (!reg.has(w)) continue;
    const top = [...W[w].entries()].sort((a, b) => b[1] - a[1]).slice(0, 4), s = top.reduce((a, e) => a + e[1], 0) || 1;
    for (let q = 0; q < 4; q++) { SI.setComponent(i, q, top[q] ? top[q][0] : 0); SW.setComponent(i, q, top[q] ? top[q][1] / s : 0); } moved++; }
  SI.needsUpdate = true; SW.needsUpdate = true; g.userData.wSmoothed = moved;
  if (typeof window !== 'undefined') window.__jerseyW = { region: reg.size, moved };
}
function dressPlayer(model, team, pd) {
  if (typeof location !== "undefined" && /[?&]jws=1/.test(location.search)) try { smoothJerseyWeights(model); } catch (e) { console.warn('jerseyW', e); }
  if (typeof location !== 'undefined' && /[?&]jedge=1/.test(location.search)) try { smoothJerseyEdge(model); } catch (e) { console.warn('jerseyEdge', e); }
  if (typeof location !== 'undefined' && /[?&]jfit=[12]/.test(location.search)) try { fitJersey(model); } catch (e) { console.warn('fitJersey', e); }
  const T = TEAMS[team];
  const hairKey = HAIR_REMAP[pd.hair] || pd.hair;
  const wantHair = new Set(HAIR_MESH[hairKey] || HAIR_MESH.fade);
  const sl = pd.sleeve || 'none', kn = pd.knee || 'none';
  const hairCol = new THREE.Color(pd.hairColor || '#1a1410');
  model.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true; o.receiveShadow = true; o.frustumCulled = true;
    const n = o.name || '';
    const matName = (Array.isArray(o.material) ? '' : (o.material && o.material.name) || '') + ' ' + n;
    const isBody = n === 'RR_Body' || n.startsWith('RR_Body');
    const assignKit = (kind) => { preferKitColor(o); return kitMaterial(kind, team, pd); };
    const assignByName = (hint) => {
      const s = (hint || '').toLowerCase();
      if (s.includes('jersey')) return assignKit('jersey');
      if (s.includes('shorts')) return assignKit('shorts');
      if (s.includes('socks')) return new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.82, metalness: 0 });
      if (s.includes('skin') || s.includes('body')) return skinMaterial(pd);
      return null;
    };
    if (isBody) {
      ensureBindAttrs(o.geometry);
      o.material = humanBodyMaterial(team, pd);
    }
    else if (/RR_(Skin|Jersey|Shorts|Socks)/i.test(matName)) {
      if (Array.isArray(o.material)) {
        preferKitColor(o);
        o.material = o.material.map(m => assignByName((m && m.name) || n) || cloneMat(m));
      } else {
        o.material = assignByName(matName) || cloneMat(o.material);
      }
    }
    else if (n === 'RR_Jersey') { preferKitColor(o); o.material = kitMaterial('jersey', team, pd); }
    else if (n === 'RR_Shorts') { preferKitColor(o); o.material = kitMaterial('shorts', team, pd); }
    else if (n === 'RR_Shoes' || n.startsWith('RR_Shoes')) o.material = shoeMaterial(team, pd);
    else if (n === 'RR_Socks') o.material = new THREE.MeshPhysicalMaterial({ color: 0xf2f2f2, roughness: 0.78, metalness: 0, sheen: 0.25, sheenColor: new THREE.Color(0xffffff), sheenRoughness: 0.6, envMapIntensity: 0.55 });
    else if (n === 'RR_Sleeve_L' || n === 'RR_Sleeve_R') {
      const left = n.endsWith('_L');
      o.visible = sl === 'both' || sl === (left ? 'left' : 'right');
      o.material = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5, metalness: 0 });
    } else if (n === 'RR_Knee_L' || n === 'RR_Knee_R') {
      const left = n.endsWith('_L');
      o.visible = kn === 'both' || kn === (left ? 'left' : 'right');
      o.material = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.5, metalness: 0 });
    } else if (n.startsWith('RR_Hair_')) {
      o.visible = wantHair.has(n);
      const src = o.material;
      const hm = new THREE.MeshPhysicalMaterial({
        map: src && src.map || null,
        color: (src && src.map) ? hairCol.clone().lerp(new THREE.Color(1, 1, 1), 0.32) : hairCol.clone(),
        roughness: 0.56, metalness: 0, envMapIntensity: 0.7,
        sheen: 0.7, sheenColor: hairCol.clone().lerp(new THREE.Color(0xffffff), 0.35), sheenRoughness: 0.32,
        transparent: !!(src && src.map), alphaTest: 0.28, depthWrite: true, side: (src && src.side) || THREE.FrontSide,
      });
      if (hm.map) { prepTex(hm.map, true); hm.map.flipY = false; }
      if (hairKey === 'braids' && n === 'RR_Hair_fadebase') {
        // v2 cornrows: braided rows front-to-back on the scalp cap (procedural, object space; no new texture)
        hm.transparent = false; hm.alphaTest = 0; hm.map = null; hm.color = hairCol.clone(); hm.roughness = 0.5;
        hm.onBeforeCompile = sh => {
          sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCR;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvCR = position;');
          sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCR;').replace('#include <color_fragment>', `#include <color_fragment>
            float rowc = vCR.x * 7.5; float rid = floor(rowc + 0.5); float rf = abs(fract(rowc + 0.5) - 0.5) * 2.0;
            float knot = abs(fract(vCR.z * 9.0 + rid * 0.5) - 0.5) * 2.0;
            float braid = smoothstep(0.92, 0.55, rf) * (0.65 + 0.35 * smoothstep(0.95, 0.3, knot));
            diffuseColor.rgb = mix(diffuseColor.rgb * 0.35 + vec3(0.06, 0.035, 0.025), diffuseColor.rgb * (0.8 + 0.5 * braid), braid);`);
        };
        hm.customProgramCacheKey = () => 'rrcornrow1';
      }
      o.material = hm;
    } else if (n === 'RR_Brows' || n === 'RR_Lashes') {
      const lm = cloneMat(o.material);
      if (lm) {
        if (lm.map) prepTex(lm.map, true);
        lm.transparent = true;
        lm.alphaTest = 0.4;
        lm.depthWrite = true;
        lm.depthTest = true;
        lm.side = THREE.DoubleSide;
        if (n === 'RR_Brows') lm.color.copy(hairCol).lerp(new THREE.Color(1, 1, 1), 0.2);
        o.material = lm;
      }
    } else if (n.startsWith('RR_Beard_')) {
      o.visible = false; // v2: facial hair is the body texture layer (the meshes read as a neck collar)
      const bm = cloneMat(o.material);
      if (bm) { bm.color.copy(hairCol); bm.roughness = 0.92; o.material = bm; }
    } else if (n === 'RR_Eyes' || n === 'RR_Eye_L' || n === 'RR_Eye_R' || n === 'RR_Cornea' || n.startsWith('RR_Eye')) {
      const src = Array.isArray(o.material) ? o.material[0] : o.material;
      const map = src && src.map ? src.map : null;
      if (map) prepTex(map, true);
      o.material = new THREE.MeshPhysicalMaterial({
        map,
        color: 0xffffff,
        roughness: 0.15,
        metalness: 0,
        envMapIntensity: 0.8,
        clearcoat: 0.85,
        clearcoatRoughness: 0.08,
      });
    } else {
      o.material = cloneMat(o.material);
    }
  });
  applyFaceMorphs(model, pd);
}
function makeHeadband(pd) {
  if (!pd.headband) return null;
  const hb = new THREE.Mesh(
    new THREE.TorusGeometry(0.078, 0.011, 8, 28),
    new THREE.MeshStandardMaterial({ color: new THREE.Color(pd.headband), roughness: 0.6 })
  );
  // v2 bug pass: the band floated ~5 cm above the v2 short-hair / cornrow caps (read as a halo). Sit it on the brow,
  // front a touch lower than the back like a real headband.
  // v3j: y .20 was still the crown (Mixamo head bone sits at the skull base; brow ≈ +0.13) and r .102 read as a halo.
  hb.rotation.x = Math.PI / 2 + 0.02;
  hb.scale.set(1, 1.2, 1); // skull is deeper front-to-back than wide (torus local y = head depth after the 90° tilt)
  hb.position.set(0, 0.172, 0.035);
  hb.name = 'RR_Headband';
  hb.castShadow = true;
  return hb;
}

// hooper29: per-player render cost. (1) All ~19 skinned meshes of a player share ONE Skeleton when their bone lists and
// inverse-bind matrices match (they do — single glTF skin), so bones are computed/uploaded once per player per frame
// instead of 19×. (2) Phones: no shadow casting (blob shadows), teeth hidden (closed mouth, ~7k tris/player),
// clearcoat/sheen off (cheaper fragment shader), hidden variant meshes dropped from shadow lists.
// quantized (KHR_mesh_quantization, normalized int16/int8 or interleaved) attributes must be de-quantized to float before
// a transform is baked in (the shoes are int16 with a 0.157 dequant scale folded into their skin → clamped garbage otherwise).
function _floatAttr(g, name) {
  const at = g.attributes[name]; if (!at) return;
  if (!at.isInterleavedBufferAttribute && at.array instanceof Float32Array && !at.normalized) return;
  const n = at.count, sz = at.itemSize, out = new Float32Array(n * sz);
  for (let i = 0; i < n; i++) { out[i * sz] = at.getX(i); if (sz > 1) out[i * sz + 1] = at.getY(i); if (sz > 2) out[i * sz + 2] = at.getZ(i); if (sz > 3) out[i * sz + 3] = at.getW(i); }
  g.setAttribute(name, new THREE.BufferAttribute(out, sz));
}
const _skBake = new WeakMap(), _skM = new THREE.Matrix4(), _skC = new THREE.Matrix4();
// hooper34: the mid-top mesh is a straight-sided 23 cm block (read as a platform boot). Reshape it once per shared
// geometry in its own pattern space (y up, z heel->toe): keep the sole, slope the instep/laces down to a low toe box,
// taper the toe. Sole points, ankle height and the plant code all read the unchanged sole.
function shoeProfile(u) { // max height fraction along the shoe (0 heel .. 1 toe)
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  let h = 0.76 + (0.32 - 0.76) * sm(0.40, 0.88, u);
  return h + (0.26 - h) * sm(0.88, 1.0, u);
}
function warpShoeGeo(g, M) {
  const inv = g.userData.bakeInv, pa = g.attributes.position, v = new THREE.Vector3(), bb = new THREE.Box3();
  for (let i = 0; i < pa.count; i++) bb.expandByPoint(v.fromBufferAttribute(pa, i).applyMatrix4(inv));
  const H = Math.max(1e-4, bb.max.y - bb.min.y), Lz = Math.max(1e-4, bb.max.z - bb.min.z), cx = (bb.min.x + bb.max.x) / 2;
  g.userData.shoeBox = new THREE.Vector4(bb.min.y, H, bb.min.z, Lz);
  const S = 0.13, sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let i = 0; i < pa.count; i++) {
    v.fromBufferAttribute(pa, i).applyMatrix4(inv);
    const f = (v.y - bb.min.y) / H, u = (v.z - bb.min.z) / Lz, hm = shoeProfile(u);
    const f2 = f <= S ? f : S + (f - S) * (hm - S) / (1 - S);
    v.y = bb.min.y + f2 * H;
    v.x = cx + (v.x - cx) * (1 - 0.16 * sm(0.72, 1.0, u));
    v.applyMatrix4(M); pa.setXYZ(i, v.x, v.y, v.z);
  }
  pa.needsUpdate = true; g.computeVertexNormals(); g.computeBoundingSphere(); g.computeBoundingBox();
}
// hooper34: NBA-style shorts from the authored (thigh-hugging) mesh: small ease (0.3 cm front, ~0.8 cm back/sides),
// straight drape below mid-thigh (60% of the thigh taper given back -> no knee gather), gentle hem flare, hem just above
// the knee. Crotch/inner-thigh top stays on the authored mesh (no gap when the legs spread). Weights unchanged.
function warpShortsGeo(g, o, sk) {
  const J = n => { const i = sk.bones.findIndex(b => b.name === 'mixamorig' + n); if (i < 0) return null;
    return new THREE.Vector3().applyMatrix4(new THREE.Matrix4().copy(sk.boneInverses[i]).invert()).applyMatrix4(o.bindMatrixInverse); };
  const L = { U: J('LeftUpLeg'), K: J('LeftLeg'), F: J('LeftFoot'), T: J('LeftToeBase') }, R = { U: J('RightUpLeg'), K: J('RightLeg'), F: J('RightFoot'), T: J('RightToeBase') };
  if (!L.U || !L.K || !R.U || !R.K) return;
  const v = new THREE.Vector3(), w = new THREE.Vector3();
  for (const Q of [L, R]) {
    Q.d = new THREE.Vector3().subVectors(Q.K, Q.U); Q.len2 = Q.d.lengthSq(); Q.a = Q.d.clone().normalize();
    const fw = (Q.F && Q.T) ? new THREE.Vector3().subVectors(Q.T, Q.F) : new THREE.Vector3(0, 0, 1);
    Q.f = fw.addScaledVector(Q.a, -fw.dot(Q.a)).normalize(); Q.r = new THREE.Vector3().crossVectors(Q.a, Q.f);
  }
  const unit = Math.sqrt(L.len2) / 0.4977; // geometry units per metre
  const SMAX = 1.2;
  const polar = (Q, p) => { const s = w.subVectors(p, Q.U).dot(Q.d) / Q.len2; w.addScaledVector(Q.d, -s);
    return [s, Math.atan2(w.dot(Q.r), w.dot(Q.f)), w.length()]; };
  const pick = p => { const a = polar(L, p), b = polar(R, p); return a[2] <= b[2] ? [0, a] : [1, b]; };
  const pa = g.attributes.position, n = pa.count, side = new Int8Array(n), P = new Float32Array(n * 3), hem = [0, 0];
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(pa, i); const [sd, q] = pick(v); side[i] = sd; P[i * 3] = q[0]; P[i * 3 + 1] = q[1]; P[i * 3 + 2] = q[2]; hem[sd] = Math.max(hem[sd], q[0]); }
  // mean ring radius profile R(s) per leg (low-poly mesh: interpolate empty rows) -> how much the thigh tapers
  const NB = 24, Rs = [new Float32Array(NB), new Float32Array(NB)], Rn = [new Float32Array(NB), new Float32Array(NB)];
  for (let i = 0; i < n; i++) { const s = P[i * 3]; if (s < 0 || s >= SMAX) continue; const k = Math.floor(s / SMAX * NB); Rs[side[i]][k] += P[i * 3 + 2]; Rn[side[i]][k]++; }
  for (let sd = 0; sd < 2; sd++) { const A = Rs[sd], N = Rn[sd], ks = [];
    for (let k = 0; k < NB; k++) if (N[k]) { A[k] /= N[k]; ks.push(k); }
    for (let k = 0; k < NB; k++) if (!N[k] && ks.length) { let lo = -1, hi = -1; for (const j of ks) { if (j < k) lo = j; else if (hi < 0) hi = j; }
      A[k] = lo < 0 ? A[hi] : hi < 0 ? A[lo] : A[lo] + (A[hi] - A[lo]) * (k - lo) / (hi - lo); } }
  const Rof = (sd, s) => { const x = Math.max(0, Math.min(NB - 1.001, s / SMAX * NB - 0.5)), k = Math.floor(x); return Rs[sd][k] + (Rs[sd][k + 1] - Rs[sd][k]) * (x - k); };
  const S0 = 0.10, ST = 0.88, sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let i = 0; i < n; i++) {
    const sd = side[i], Q = sd ? R : L, s = P[i * 3], th = P[i * 3 + 1], r0 = P[i * 3 + 2];
    if (s <= S0) continue;
    const h0 = Math.max(S0 + 0.05, hem[sd]);
    const s2 = S0 + (s - S0) * (ST - S0) / (h0 - S0), t = Math.min(1, (s2 - S0) / (ST - S0));
    const back = 0.5 - 0.5 * Math.cos(th); // 0 front, 1 back
    const ease = (0.003 + 0.005 * Math.min(1, back * 1.6)) * unit + 0.006 * unit * sm(0.55, 1.0, t);
    // straight drape: give back 60% of the thigh's taper below mid-thigh (no knee gather, no bulb)
    const rT = r0 + ease + 0.6 * Math.max(0, Rof(sd, 0.45) - Rof(sd, s2)) * sm(0.45, 0.6, s2);
    const inner = Math.max(0, Math.sin(th) * (sd ? -1 : 1)); // toward the other leg (r axis points -x for both legs)
    const wgt = sm(S0, 0.30, s2) * (1 - 0.6 * inner * (1 - sm(0.25, 0.45, s2)));
    const rr = r0 + (rT - r0) * wgt;
    v.copy(Q.U).addScaledVector(Q.d, s2).addScaledVector(Q.f, Math.cos(th) * rr).addScaledVector(Q.r, Math.sin(th) * rr);
    pa.setXYZ(i, v.x, v.y, v.z);
  }
  pa.needsUpdate = true; g.computeVertexNormals(); g.computeBoundingSphere(); g.computeBoundingBox();
}
// hooper35: the MPFB→mixamorig retarget put the ForeArm joint at mid-humerus (upper arm 0.233 m vs forearm 0.385 m;
// real/NBA ≈ 0.56 : 0.44 of shoulder→wrist, pose-estimated NBA clips 0.31–0.33 : 0.27–0.30 of leg length), so every arm
// bent ~10 cm above the mesh's elbow. Slide the joint down the humerus line to the mesh elbow (bind matrices + rest
// locals) and hand the skin between the old and new joint to the upper arm. Hand/finger binds unchanged; arm clips are rotation-only.
function fixElbows(model, body) {
  if (!body || /[?&]noelbow=1/.test(location.search)) return;
  const sk = body.skeleton, BI = sk.boneInverses, g0 = body.geometry;
  const get = n => sk.bones.findIndex(b => b.name === 'mixamorig' + n);
  for (const side of ['Left', 'Right']) {
    const iS = get(side + 'Arm'), iE = get(side + 'ForeArm'), iH = get(side + 'Hand');
    if (iS < 0 || iE < 0 || iH < 0) continue;
    const key = '_h35elbow' + side;
    let J = BI[key];
    if (!J) {
      // Find the mesh elbow: the arm mesh is authored bent; its centerline is farthest from the shoulder→wrist chord at
      // the elbow. The old ForeArm joint sits on the humerus line short of it, so slide it along S→E to that depth.
      const S = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(BI[iS]).invert());
      const BwE = new THREE.Matrix4().copy(BI[iE]).invert(), E = new THREE.Vector3().setFromMatrixPosition(BwE);
      const H = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(BI[iH]).invert());
      const ax = H.clone().sub(S), L = ax.length(); ax.multiplyScalar(1 / L);
      const pa = g0.attributes.position, si = g0.attributes.skinIndex, sw = g0.attributes.skinWeight, v = new THREE.Vector3();
      const N = 24, C = []; for (let k = 0; k < N; k++) C.push([new THREE.Vector3(), 0]);
      for (let i = 0; i < pa.count; i++) {
        let ok = false; for (let k = 0; k < 4; k++) { const bb = si.getComponent(i, k); if ((bb === iS || bb === iE) && sw.getComponent(i, k) > 0.5) ok = true; }
        if (!ok) continue;
        v.fromBufferAttribute(pa, i).applyMatrix4(body.bindMatrix); const t = v.clone().sub(S).dot(ax) / L, k = Math.floor(t * N);
        if (k >= 0 && k < N) { C[k][0].add(v); C[k][1]++; }
      }
      let kBest = -1, dBest = 0;
      for (let k = 3; k < N - 3; k++) { if (C[k][1] < 6) continue; const c = C[k][0].clone().multiplyScalar(1 / C[k][1]); const d = c.sub(S); d.addScaledVector(ax, -d.dot(ax)); if (d.length() > dBest) { dBest = d.length(); kBest = k; } }
      const dSE = E.clone().sub(S), up = dSE.length(); dSE.multiplyScalar(1 / up);
      const tX = kBest >= 0 ? (kBest + 0.5) / N : 0.55;
      const u = Math.min(up + 0.75 * E.distanceTo(H), tX * L / Math.max(0.3, dSE.dot(ax)));
      if (u - up < 0.03 * L) { Object.defineProperty(BI, key, { value: { skip: true }, enumerable: false }); continue; }
      const X = S.clone().addScaledVector(dSE, u);
      BwE.setPosition(X); BI[iE] = BwE.clone().invert();
      J = { S, X, H, nB: dSE.clone().add(H.clone().sub(X).normalize()).normalize(), band: 0.025 * L };
      Object.defineProperty(BI, key, { value: J, enumerable: false });
    }
    if (J.skip) continue;
    // rest locals (per player clone): forearm offset in the upper-arm frame, hand offset in the new forearm frame
    sk.bones[iE].position.copy(J.X).applyMatrix4(BI[iS]);
    sk.bones[iH].position.copy(J.H).applyMatrix4(BI[iE]);
    // skin: forearm-weighted verts on the shoulder side of the elbow plane go to the upper arm (blend band); once per geometry
    model.traverse(o => {
      if (!o.isSkinnedMesh || o.skeleton !== sk) return;
      const g = o.geometry; g.userData._h35elbow = g.userData._h35elbow || {};
      if (g.userData._h35elbow[side]) return; g.userData._h35elbow[side] = true;
      const si = g.attributes.skinIndex, sw = g.attributes.skinWeight, pa = g.attributes.position, v = new THREE.Vector3();
      if (!si || !sw) return;
      for (let i = 0; i < pa.count; i++) {
        let kE = -1, kS = -1;
        for (let k = 0; k < 4; k++) { const bb = si.getComponent(i, k), w = sw.getComponent(i, k); if (w <= 0) continue; if (bb === iE) kE = k; else if (bb === iS) kS = k; }
        if (kE < 0) continue;
        v.fromBufferAttribute(pa, i).applyMatrix4(o.bindMatrix);
        const sd = v.sub(J.X).dot(J.nB); if (sd >= J.band) continue;
        const keep = sd <= -J.band ? 0 : (sd + J.band) / (2 * J.band); // 0 → all upper arm, 1 → all forearm
        const wE = sw.getComponent(i, kE), move = wE * (1 - keep * keep * (3 - 2 * keep));
        if (move <= 0) continue;
        if (kS >= 0) { sw.setComponent(i, kE, wE - move); sw.setComponent(i, kS, sw.getComponent(i, kS) + move); continue; }
        let kf = -1; for (let k = 0; k < 4; k++) if (k !== kE && sw.getComponent(i, k) <= 0) { kf = k; break; }
        if (move >= wE - 1e-4 || kf < 0) { si.setComponent(i, kE, move >= wE * 0.5 ? iS : iE); continue; }
        si.setComponent(i, kf, iS); sw.setComponent(i, kf, move); sw.setComponent(i, kE, wE - move);
      }
      si.needsUpdate = true; sw.needsUpdate = true;
    });
  }
}
function liteModel(model) {
  // Each glTF mesh has its own skin whose inverse-bind matrices differ from the body skin's by ONE constant matrix C
  // (verified: identical across all 65 bones). Bake B⁻¹·C·B into a (shared, cached) copy of the geometry once, then
  // point the mesh at the body's Skeleton → one bone-matrix update + bone-texture upload per player instead of ~19.
  let body = null; model.traverse(o => { if (o.isSkinnedMesh && o.name === 'RR_Body') body = o; });
  const s0 = body && body.skeleton;
  if (s0 && !/[?&]noskshare=1/.test(location.search)) model.traverse(o => {
    if (!o.isSkinnedMesh || o === body || !o.visible || !o.skeleton || o.skeleton === s0) return;
    const sk = o.skeleton; if (sk.bones.length !== s0.bones.length) return;
    for (let i = 0; i < sk.bones.length; i++) if (sk.bones[i] !== s0.bones[i]) return;
    _skC.copy(s0.boneInverses[0]).invert().multiply(sk.boneInverses[0]);
    for (let i = 1; i < sk.bones.length; i++) { _skM.copy(s0.boneInverses[i]).invert().multiply(sk.boneInverses[i]); for (let k = 0; k < 16; k++) if (Math.abs(_skM.elements[k] - _skC.elements[k]) > 1e-4) return; }
    let g = _skBake.get(o.geometry);
    if (!g) { const M = new THREE.Matrix4().copy(o.bindMatrix).invert().multiply(_skC).multiply(o.bindMatrix); g = o.geometry.clone(); _floatAttr(g, 'position'); _floatAttr(g, 'normal'); g.applyMatrix4(M); g.computeBoundingSphere(); g.computeBoundingBox(); g.userData.bakeInv = M.clone().invert(); if (/^RR_Shoes/.test(o.name)) warpShoeGeo(g, M); else if (o.name === 'RR_Shorts') warpShortsGeo(g, o, s0); _skBake.set(o.geometry, g); }
    o.geometry = g; o.skeleton = s0; o.boundingSphere = null; o.boundingBox = null;
    // shaders that pattern by object-space position (shoe upper/sole/trim) see the original coordinates
    if (!g.userData.shoeBox) { const bb = new THREE.Box3(), v = new THREE.Vector3(), pa = g.attributes.position; for (let i = 0; i < pa.count; i++) bb.expandByPoint(v.fromBufferAttribute(pa, i).applyMatrix4(g.userData.bakeInv)); g.userData.shoeBox = new THREE.Vector4(bb.min.y, Math.max(1e-4, bb.max.y - bb.min.y), bb.min.z, Math.max(1e-4, bb.max.z - bb.min.z)); }
    for (const m of (Array.isArray(o.material) ? o.material : [o.material])) if (m && m.userData && m.userData.u && m.userData.u.uShoeInv) { m.userData.u.uShoeInv.value.copy(g.userData.bakeInv); if (m.userData.u.uShoeBox) m.userData.u.uShoeBox.value.copy(g.userData.shoeBox); }
  });
  fixElbows(model, body);
  model.traverse(o => {
    if (!o.isMesh) return;
    if (!o.visible) o.castShadow = false;
    // hooper35: three renders a transparent DoubleSide material twice and flips material.needsUpdate each pass
    // (program re-check + allocations every frame). Brows/lashes/hair cards don't need back-to-front sorting.
    for (const m of (Array.isArray(o.material) ? o.material : [o.material])) if (m && m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
    if (!LITE) return;
    o.castShadow = false; o.receiveShadow = false;
    if (o.name === 'RR_Teeth') o.visible = false;
    for (const m of (Array.isArray(o.material) ? o.material : [o.material])) {
      if (m && m.isMeshPhysicalMaterial) { m.clearcoat = 0; m.sheen = 0; }
    }
    if (o.name === 'RR_Lashes') o.visible = false; // hooper35: sub-pixel on a phone; one draw call per player
  });
}
const players = [];
class Player {
  constructor(team, idx, pd) {
    this.team = team; this.idx = idx; this.pd = pd; this.id = team * 5 + idx;
    this.g = new THREE.Group(); world.add(this.g);
    this.pivot = new THREE.Group(); this.g.add(this.pivot);
    this.model = SkeletonUtils.clone(XBOT.scene); this.pivot.add(this.model);
    if (USE_HUMAN_MODELS) dressPlayer(this.model, team, pd);
    else {
      this.mat = bodyMaterial(team, pd);
      this.model.traverse(o => { if (o.isMesh) { o.material = this.mat; o.castShadow = true; o.receiveShadow = false; o.frustumCulled = true; } });
    }
    liteModel(this.model);
    if (USE_HUMAN_MODELS) this.model.traverse(o => { if (o.isSkinnedMesh && o.name === 'RR_Jersey') jerseyNumUv(this.model, o); });
    this.H = pd.height / 100; const s = this.H / (USE_HUMAN_MODELS ? 2.02 : 1.806), b = pd.bulk || 1;
    // hooper24: bulk widens the frame less uniformly (narrow waist); shoulders/arms come from bone proportions below.
    const bw = 1 + (b - 1) * 0.65;
    this.model.scale.set(s * bw, s, s * bw); this.scale = s; this.radius = 0.36 * b * (0.8 + s * 0.2);
    const B = n => this.model.getObjectByName('mixamorig' + n);
    this.bones = { hips: B('Hips'), spine: B('Spine'), spine2: B('Spine2'), head: B('Head'), neck: B('Neck'),
      rArm: B('RightArm'), rFore: B('RightForeArm'), rHand: B('RightHand'), lArm: B('LeftArm'), lFore: B('LeftForeArm'), lHand: B('LeftHand'),
      rUp: B('RightUpLeg'), rLeg: B('RightLeg'), rFoot: B('RightFoot'), lUp: B('LeftUpLeg'), lLeg: B('LeftLeg'), lFoot: B('LeftFoot') };
    if (USE_HUMAN_MODELS) { const hb = makeHeadband(pd); if (hb && this.bones.head) this.bones.head.add(hb); }
    else if (this.bones.head) { for (const m of hairMeshes(pd)) this.bones.head.add(m); }
    // hooper23: cache bind-pose arm locals before the mixer writes a retargeted clip.
    // standArms / swingLocoArms restore these so aimBone starts from a coherent A-pose,
    // not from the Mixamo idle that folds both arms through the torso.
    // v4a PERF: while posing (IK/foot-lock/arm passes call model.updateMatrixWorld(true) ~6-10x per player per frame) the 40
    // finger bones and the 22 meshes are skipped; render() refreshes them once per frame. getWorldPosition() is unaffected.
    this.model.traverse(o => { if (o === this.model) return; if (o.isMesh) { // v4a: meshes only — skipping finger-bone subtrees left the dunk hand IK reading stale palms (0.7 m hand pop at takeoff from 6.5 m)
      const um = o.updateMatrixWorld; o.updateMatrixWorld = function (f) { if (POSE_SKIP.on) return; return um.call(this, f); }; } });
    // v4a PERF: the 11 visible skinned meshes each had their own Skeleton (11× bone-matrix updates + 11 bone-texture uploads
    // per player per frame). Meshes bound to the same bones with the same inverse bind matrices now share one Skeleton.
    { const reps = []; let nShared = 0;
      const same = (a, b) => { if (a.bones.length !== b.bones.length) return false; for (let i = 0; i < a.bones.length; i++) { if (a.bones[i] !== b.bones[i]) return false; const x = a.boneInverses[i].elements, y = b.boneInverses[i].elements; for (let j = 0; j < 16; j++) if (Math.abs(x[j] - y[j]) > 1e-4) return false; } return true; };
      this.model.traverse(o => { if (!o.isSkinnedMesh || !o.skeleton) return; if (LITE && /RR_(Teeth|Lashes)$/.test(o.name)) o.visible = false; // v4a: sub-pixel on a phone at game distance
        const r = reps.find(s => s === o.skeleton || same(s, o.skeleton)); if (!r) { reps.push(o.skeleton); return; } if (r !== o.skeleton) { o.bind(r, o.bindMatrix); nShared++; } });
      this._skShared = nShared; this._skN = reps.length; }
    this._armBind = {};
    for (const k of ['rArm','rFore','rHand','lArm','lFore','lHand']) {
      if (this.bones[k]) this._armBind[k] = this.bones[k].quaternion.clone();
    }
    this._footBind = {};
    for (const k of ['lFoot','rFoot','lToe','rToe']) {
      if (this.bones[k]) this._footBind[k] = this.bones[k].position.clone();
    }
    // hooper33: close-up shoes read oversized on this rig. Scale the foot bones ~10% so the
    // MPFB rebuild: mid-top shoes are authored at world scale and rigid on the
    // foot bone. Do not shrink feet/toes at runtime (that detached the last pair).
    // hooper24 athletic proportions: broad shoulders (clavicle + shoulder width), long arms (wingspan
    // ≈ 1.05–1.08 × height), scaled by position (guards leaner, bigs broader). Bone offsets only — no
    // shear, the skinned mesh follows, and the kit mask uses bind positions so jerseys still fit.
    // MPFB rebuild: NBA proportions are authored on the mesh/rig. Runtime bone
    // offsets made the last body look boxy (puffy torso, thin limbs). Leave rest pose alone.
    if (USE_HUMAN_MODELS) {
      this.bodyProfile = { source: 'mpfb2' };
    }
    this.mixer = new THREE.AnimationMixer(this.model);
    this.act = {};
    const once = new Set(['jump', 'land', 'jump_lower', 'land_lower', 'cheer',
      'mc_start_run','mc_start_jog','mc_run_stop','mc_jog_stop','mc_walk_stop','mc_drive_start',
      'mc_walk_90_l','mc_walk_90_r','mc_jog_90_l','mc_jog_90_r','mc_run_90_l','mc_run_90_r',
      'mc_jog_veer_l','mc_jog_veer_r','mc_wide_turn_l','mc_wide_turn_r','mc_tight_turn_l','mc_tight_turn_r','mc_turn_180',
      'mc_crossover','mc_crossover_shoot','mc_dribble_shoot','mc_shoot','mc_free_throw','mc_jump_shot','mc_layup','mc_jump_2foot',
      'mc_dunk_tomahawk','mc_dunk_windmill','mc_dunk_360','mc_dunk_twohand',
      'mc_sidestep_r','mc_run_sidestep_l','mc_run_sidestep_r']);
    const names = XBOT.clips ? Object.keys(XBOT.clips) : [];
    for (const n of names) {
      const clip = XBOT.clips[n];
      if (!clip) continue;
      const a = this.mixer.clipAction(clip);
      if (once.has(n) || n.indexOf('_stop') !== -1 || n.indexOf('_start') !== -1 || n.indexOf('_shot') !== -1) {
        a.setLoop(THREE.LoopOnce, 0); a.clampWhenFinished = true;
      }
      a.play(); a.setEffectiveWeight(n === 'idle' ? 1 : 0);
      this.act[n] = a;
    }
    // hooper23: do not default to CMU mc_idle (broken T-pose→A-pose retarget).
    this.feel = makeFeel(pd);
    this.lookYaw = 0; this.lookPitch = 0;
    const go = this.feel.gaitOff;
    if (this.act.idle) this.act.idle.time = go * 3.1;
    if (this.act.run) this.act.run.time = go * 1.7;
    if (this.act.walk) this.act.walk.time = go * 2.3;
    if (this.act.sprint) this.act.sprint.time = go * 1.1;
    if (this.act.dribble) this.act.dribble.time = go * 1.9;
    this.pos = V3(); this.vel = V3(); this.y = 0; this.vy = 0; this.face = 0; this.turbo = 1;
    this.state = 'move'; this.st = 0; this.sd = {}; this.stun = 0; this.cool = 0; this.think = Math.random() * 0.3;
    this.pose = { dribble: 0, shoot: 0, dunk: 0, block: 0, reach: 0, def: 0, cheer: 0, ready: 0, cut: 0, reb: 0, miss: 0 }; this.poseT = {};
    this.hand = -1; this.dribT = Math.random(); this.target = V3(); this.wantTurbo = false; this.streak = 0; this.onFire = false; this.fireBaskets = 0; this.fireOpp = 0; this.landT = 0; this.stumbleT = 0;
    this.bodyLeanX = 0; this.bodyLeanZ = 0; this.planted = false; this.plantT = 0; this.mass = 1;
    this.torsoLag = 0; this.turnLead = 0; this.hipPivot = 0; this.backpedaling = false; this.sp = 0; this.startT = 0; this.settleT = 0; this.smAx = 0; this.smAz = 0;
    this.pivotOn = false; this.pivotAt = V3(); this.liveDribble = true; this.gathering = false; this.gatherSteps = 0; this.strideAcc = 0;
    this.fatigue = 0; this.fouls = 0; this.bumpT = 0;
    this.stats = { pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, dnk: 0 };
    const r = pd; this.r = { shoot: r.shoot / 100, speed: r.speed / 100, dunk: r.dunk / 100, def: r.defense / 100 };
    this.maxSpeed = 5.0 + this.r.speed * 2.6 - (b - 1) * 2;
  }
  get hasBall() { return ball.owner === this; }
  handPos(out, side = this.hand) { return (side < 0 ? this.bones.rHand : this.bones.lHand).getWorldPosition(out); }
  fwd(out) { return out.set(Math.sin(this.face), 0, Math.cos(this.face)); }
}
const up = V3(0, 1, 0);
const POSE_SKIP = { on: false };
const _crAx = V3(), _crQ1 = new THREE.Quaternion(), _crQ2 = new THREE.Quaternion(), _crQ3 = new THREE.Quaternion();
function aimBone(bone, child, dir, w) {
  if (w < 0.01 || !bone || !child || !bone.parent) return;
  const q0 = bone.quaternion;
  if (!Number.isFinite(q0.x) || !Number.isFinite(q0.y) || !Number.isFinite(q0.z) || !Number.isFinite(q0.w) || q0.lengthSq() < 1e-8) q0.set(0, 0, 0, 1);
  bone.getWorldPosition(_v1); child.getWorldPosition(_v2); _v2.sub(_v1);
  const ls = _v2.lengthSq(), ds = dir && dir.lengthSq ? dir.lengthSq() : 0;
  // NaN < 1e-8 is false, so a bad dir used to poison the quaternion permanently.
  if (!Number.isFinite(ls) || !Number.isFinite(ds) || ls < 1e-8 || ds < 1e-8) return;
  _v2.normalize();
  _q1.setFromUnitVectors(_v2, dir);
  bone.getWorldQuaternion(_q2); _q1.multiply(_q2);
  bone.parent.getWorldQuaternion(_q3); _q3.invert().multiply(_q1);
  if (!Number.isFinite(_q3.x) || !Number.isFinite(_q3.y) || !Number.isFinite(_q3.z) || !Number.isFinite(_q3.w)) return;
  if (bone.quaternion.dot(_q3) < 0) { _q3.x = -_q3.x; _q3.y = -_q3.y; _q3.z = -_q3.z; _q3.w = -_q3.w; }
  bone.quaternion.slerp(_q3, w); bone.updateMatrixWorld(true);
}
const _f = V3(), _r = V3(), _d1 = V3(), _d2 = V3(), _sv = V3(), _aU = V3(), _aF = V3(), _svF = V3(), _svT = V3(), _pole = V3(), _cross = V3();
function fixElbowPole(p, side, w) {
  if (w < 0.02) return;
  const A = side < 0 ? [p.bones.rArm, p.bones.rFore, p.bones.rHand] : [p.bones.lArm, p.bones.lFore, p.bones.lHand];
  if (!A[0] || !A[1] || !A[2] || !A[0].parent) return;
  A[0].updateMatrixWorld(true); A[1].updateMatrixWorld(true); A[2].updateMatrixWorld(true);
  A[0].getWorldPosition(_v1); A[1].getWorldPosition(_v2); A[2].getWorldPosition(_d1);
  p.fwd(_f); _r.set(-_f.z, 0, _f.x);
  // Mixamo elbows belong behind the shoulder, slightly out — not folded through the ribs.
  _pole.copy(_v1).addScaledVector(_r, (side < 0 ? 1 : -1) * 0.42).addScaledVector(_f, -0.62).addScaledVector(up, -0.12);
  _d2.subVectors(_d1, _v1);
  if (_d2.lengthSq() < 1e-6) return;
  _d2.normalize();
  _aU.subVectors(_v2, _v1); _aU.addScaledVector(_d2, -_aU.dot(_d2));
  _aF.subVectors(_pole, _v1); _aF.addScaledVector(_d2, -_aF.dot(_d2));
  if (_aU.lengthSq() < 1e-8 || _aF.lengthSq() < 1e-8) return;
  _aU.normalize(); _aF.normalize();
  const c = clamp(_aU.dot(_aF), -1, 1);
  _cross.crossVectors(_aU, _aF);
  const ang = Math.atan2(_cross.dot(_d2), c);
  if (Math.abs(ang) < 0.02) return;
  _q1.setFromAxisAngle(_d2, ang * w);
  A[0].getWorldQuaternion(_q2); _q1.multiply(_q2);
  A[0].parent.getWorldQuaternion(_q3); _q3.invert().multiply(_q1);
  if (A[0].quaternion.dot(_q3) < 0) { _q3.x = -_q3.x; _q3.y = -_q3.y; _q3.z = -_q3.z; _q3.w = -_q3.w; }
  A[0].quaternion.copy(_q3);
  A[0].updateMatrixWorld(true);
}
const _ikT = new THREE.Vector3();
function ikArm(p, side, target0, w) {
  if (w < 0.02) return;
  const target = _ikT.copy(target0); // v3y: callers pass the shared scratch _d1 as target; the old code overwrote it (the forearm then aimed at ~world origin)
  const A = side < 0 ? [p.bones.rArm, p.bones.rFore, p.bones.rHand] : [p.bones.lArm, p.bones.lFore, p.bones.lHand];
  if (!A[0] || !A[1] || !A[2]) return;
  A[0].updateMatrixWorld(true);
  A[0].getWorldPosition(_v1);
  _d1.subVectors(target, _v1);
  if (_d1.lengthSq() < 1e-6) return;
  _d1.normalize();
  aimBone(A[0], A[1], _d1, w);
  fixElbowPole(p, side, w);
  A[1].updateMatrixWorld(true);
  A[1].getWorldPosition(_v1);
  _d2.subVectors(target, _v1);
  if (_d2.lengthSq() < 1e-6) return;
  _d2.normalize();
  aimBone(A[1], A[2], _d2, w);
  A[2].updateMatrixWorld(true);
}
// v3z: anatomical two-bone arm IK. The elbow bends ONLY about its measured hinge axis (0..150 deg, never hyperextended), the forearm keeps
// its (clamped <=75 deg) pronation twist, bone lengths never stretch (reach is clamped short of straight), the shoulder->wrist line aims
// at the target and the elbow swivels toward a pole (out / down / slightly back), then the hand is limited (wrist <=50, twist <=20).
const IK_HINGE = { r: V3(-0.90, 0.43, 0).normalize(), l: V3(-0.97, -0.26, 0).normalize() };
const _k2S = V3(), _k2E = V3(), _k2W = V3(), _k2T = V3(), _k2c = V3(), _k2a = V3(), _k2d = V3(), _k2p = V3(), _k2u = V3(), _k2x = V3();
const _k2q = new THREE.Quaternion(), _k2qt = new THREE.Quaternion(), _k2qh = new THREE.Quaternion(), _k2qb = new THREE.Quaternion();
function _k2child(b, re) { if (!b) return null; if (!b._k2c) b._k2c = {}; if (b._k2c[re] === undefined) b._k2c[re] = b.children.find(o => re.test(o.name)) || null; return b._k2c[re]; }
// swing/twist split of q about unit axis ax; returns twist angle (rad) and leaves the twist quaternion in qt
function _k2twist(q, ax, qt) { const d = ax.x * q.x + ax.y * q.y + ax.z * q.z; qt.set(ax.x * d, ax.y * d, ax.z * d, q.w); if (qt.lengthSq() < 1e-12) { qt.identity(); return 0; } qt.normalize();
  let a = 2 * Math.atan2(Math.hypot(qt.x, qt.y, qt.z), qt.w); if (a > Math.PI) a -= 2 * Math.PI; if (qt.x * ax.x + qt.y * ax.y + qt.z * ax.z < 0) a = -a; return a; }
function _k2set(bone, qNew, w) { if (bone.quaternion.dot(qNew) < 0) { qNew.x = -qNew.x; qNew.y = -qNew.y; qNew.z = -qNew.z; qNew.w = -qNew.w; } bone.quaternion.slerp(qNew, w); bone.updateMatrixWorld(true); }
function ikArm2(p, side, target0, w, pole) {
  if (w < 0.02) return;
  const k = side < 0 ? 'r' : 'l', A = p.bones[k + 'Arm'], F = p.bones[k + 'Fore'], H = p.bones[k + 'Hand'], B = p._armBind;
  if (!A || !F || !H || !B || !B[k + 'Fore'] || !A.parent) return;
  const T = _k2T.copy(target0);
  A.updateMatrixWorld(true); A.getWorldPosition(_k2S); F.getWorldPosition(_k2E); H.getWorldPosition(_k2W);
  const L1 = _k2E.distanceTo(_k2S), L2 = _k2W.distanceTo(_k2E); if (L1 < 1e-3 || L2 < 1e-3) return;
  const d0 = T.distanceTo(_k2S), d = clamp(d0, Math.abs(L1 - L2) + 0.03, 0.985 * (L1 + L2));
  _k2short.subVectors(T, _k2S).multiplyScalar(d0 > d ? 1 - d / d0 : 0); // reach deficit (the body is moved instead of stretching the arm)
  const flex = clamp(Math.PI - Math.acos(clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1)), 0.12, 150 * Math.PI / 180);
  // forearm local = bind * hinge(flex) * twist(kept, clamped)
  const c = _k2c.copy(H.position).normalize(), a = _k2a.copy(IK_HINGE[k]); a.addScaledVector(c, -a.dot(c)).normalize();
  const bF = B[k + 'Fore']; _k2q.copy(bF).invert().multiply(F.quaternion);
  const tw = clamp(_k2twist(_k2q, c, _k2qt), -75 * Math.PI / 180, 75 * Math.PI / 180);
  _k2qt.setFromAxisAngle(c, tw); _k2qh.setFromAxisAngle(a, flex).multiply(_k2qt); _k2q.copy(bF).multiply(_k2qh);
  _k2set(F, _k2q, w);
  // aim shoulder->wrist at the (reach-clamped) target
  _k2d.subVectors(T, _k2S); if (_k2d.lengthSq() < 1e-8) return; _k2d.normalize();
  aimBone(A, H, _k2d, w);
  // swivel the elbow about the shoulder->wrist axis toward the pole direction
  if (pole) { A.getWorldPosition(_k2S); F.getWorldPosition(_k2E); H.getWorldPosition(_k2W);
    _k2d.subVectors(_k2W, _k2S); if (_k2d.lengthSq() > 1e-8) { _k2d.normalize();
      _k2u.subVectors(_k2E, _k2S); _k2u.addScaledVector(_k2d, -_k2u.dot(_k2d)); _k2p.copy(pole); _k2p.addScaledVector(_k2d, -_k2p.dot(_k2d));
      if (_k2u.lengthSq() > 1e-8 && _k2p.lengthSq() > 1e-8) { _k2u.normalize(); _k2p.normalize();
        const ang = Math.atan2(_k2x.crossVectors(_k2u, _k2p).dot(_k2d), clamp(_k2u.dot(_k2p), -1, 1));
        _k2q.setFromAxisAngle(_k2d, ang * w); A.getWorldQuaternion(_k2qb); _k2q.multiply(_k2qb); A.parent.getWorldQuaternion(_k2qt); _k2qt.invert().multiply(_k2q);
        if (A.quaternion.dot(_k2qt) < 0) { _k2qt.x = -_k2qt.x; _k2qt.y = -_k2qt.y; _k2qt.z = -_k2qt.z; _k2qt.w = -_k2qt.w; }
        A.quaternion.copy(_k2qt); A.updateMatrixWorld(true); } } }
}
// v3z: hand limits after IK. Optional finger direction (world); swing vs the forearm <=wMax deg, twist vs bind <=20 deg.
function armHand(p, side, fingerDir, w, wMax) {
  const k = side < 0 ? 'r' : 'l', F = p.bones[k + 'Fore'], H = p.bones[k + 'Hand'], B = p._armBind; if (!F || !H || !B || !B[k + 'Hand']) return;
  const m = _k2child(H, /Middle1$/); if (!m) return;
  H.updateMatrixWorld(true); F.getWorldPosition(_k2E); H.getWorldPosition(_k2W); _k2u.subVectors(_k2W, _k2E).normalize();
  if (fingerDir && w > 0.02) { _k2d.copy(fingerDir).normalize(); const lim = (wMax || 45) * Math.PI / 180, ang = Math.acos(clamp(_k2d.dot(_k2u), -1, 1));
    if (ang > lim) { _k2x.crossVectors(_k2u, _k2d); if (_k2x.lengthSq() > 1e-10) { _k2x.normalize(); _k2d.copy(_k2u).applyAxisAngle(_k2x, lim); } }
    aimBone(H, m, _k2d, w); }
  // clamp wrist swing (vs bind) and twist
  const c = _k2c.copy(m.position).normalize(), bH = B[k + 'Hand']; _k2q.copy(bH).invert().multiply(H.quaternion);
  const tw = _k2twist(_k2q, c, _k2qt), sw = _k2qh.copy(_k2q).multiply(_k2qb.copy(_k2qt).invert());
  let swA = 2 * Math.acos(clamp(Math.abs(sw.w), 0, 1)); const swL = 48 * Math.PI / 180, twL = 18 * Math.PI / 180;
  if (swA <= swL && Math.abs(tw) <= twL) return;
  if (sw.w < 0) { sw.x = -sw.x; sw.y = -sw.y; sw.z = -sw.z; sw.w = -sw.w; }
  if (swA > swL) { _k2x.set(sw.x, sw.y, sw.z); if (_k2x.lengthSq() > 1e-12) { _k2x.normalize(); sw.setFromAxisAngle(_k2x, swL); } }
  _k2qt.setFromAxisAngle(c, clamp(tw, -twL, twL)); _k2q.copy(bH).multiply(sw).multiply(_k2qt); H.quaternion.copy(_k2q); H.updateMatrixWorld(true);
}
// v3z: where the hands go after letting go of the rim (out front / to the side at about chest height, for balance on the fall)
function dunkBalanceTarget(p, side, out) { const k = side < 0 ? 'r' : 'l', A = p.bones[k + 'Arm']; if (!A) return out.set(0, 0, 0);
  A.getWorldPosition(out); p.fwd(_f); _r.set(-_f.z, 0, _f.x); return out.addScaledVector(_r, (side < 0 ? 1 : -1) * 0.32).addScaledVector(_f, -0.02).addScaledVector(up, -0.34); }
// v3z: after touchdown keep easing the arms from the balance pose into whatever owns them now (the take keeps its arms up)
function dunkArmFade(p, dt) { if (!(p._dkFade > 0)) return; p._dkFade -= dt; if (p.state === 'dunk' || p.y > 0.05) { p._dkFade = 0; return; }
  const u = clamp(p._dkFade / 0.28, 0, 1), w = u * u * (3 - 2 * u); if (w < 0.02) return;
  for (const s of [-1, 1]) { if (p.hasBall && s === (p.hand || -1)) continue; dunkBalanceTarget(p, s, _dpV2); ikArm2(p, s, _dpV2, w, dunkPole(p, s, _dpV)); } }
const _dpV2 = V3();
function dunkPole(p, side, out) { p.fwd(_f); _r.set(-_f.z, 0, _f.x); return out.copy(_r).multiplyScalar(side < 0 ? 1 : -1).addScaledVector(up, -0.6).addScaledVector(_f, -0.3); }
const _dpV = V3(), _k2short = V3();
function swingLocoArms(p, sides, wt) {
  const w = wt == null ? 1 : wt;
  if (w < 0.05) return;
  const b = p.bones; if (!b) return;
  resetArmChain(p, sides);
  const sp = p.sp || 0;
  const amp = clamp((sp - 0.6) / 4.2, 0.20, 1.0);
  // Contralateral: right arm forward when the left foot is ahead.
  let sw = 0;
  const lf = b.lAnkle || b.lFoot || b.lToe;
  const rf = b.rAnkle || b.rFoot || b.rToe;
  if (p._gph != null && sp > 0.35) {
    // phase 0 = left strike: left foot ahead, right arm forward
    sw = Math.cos((p._gph || 0) * Math.PI * 2); // hooper35: arms peak at foot strike (sin was 90° late -> ~50% opposition)
  } else if (lf && rf) {
    lf.updateMatrixWorld(true); rf.updateMatrixWorld(true);
    lf.getWorldPosition(_v1); rf.getWorldPosition(_v2);
    const fx = Math.sin(p.face), fz = Math.cos(p.face);
    const lF = (_v1.x - p.pos.x) * fx + (_v1.z - p.pos.z) * fz;
    const rF = (_v2.x - p.pos.x) * fx + (_v2.z - p.pos.z) * fz;
    sw = clamp((lF - rF) / 0.42, -1, 1);
  } else {
    sw = Math.sin(locoStridePhase(p) * Math.PI * 2);
  }
  const tfS = torsoFace(p);
  _f.set(Math.sin(tfS), 0, Math.cos(tfS));
  // Numeric right (fz, 0, -fx). Do not alias _r — aimBone/fixElbowPole reuse it.
  const rx = Math.cos(tfS), rz = -Math.sin(tfS);
  const sideV = (s, out) => {
    const k = s < 0 ? -1 : 1; // anatomical right is -X when face=0
    return (out || _sv).set(rx * k, 0, rz * k);
  };
  for (const s of sides) {
    const pump = s < 0 ? sw : -sw; // right (s=-1) follows +sw
    const sv = sideV(s, _sv);
    const defSwing = w < 0.99;
    // hooper23: keep the swing beside the ribs — cap forward/up so a hand never covers the face.
    const runSwing = !defSwing && sp >= 1.70;
    // hooper35: the crab look was these explicit lateral terms (upper arm 20° abducted, forearm 35° out of the
    // sagittal plane, elbow only ~47° bent). Run: upper arm swings fore/aft beside the ribs (~6° out), forearm at ~90°
    // to it in the sagittal plane, hand drifting slightly toward the midline on the front swing.
    if (runSwing) {
      const A = s < 0 ? [b.rArm, b.rFore, b.rHand] : [b.lArm, b.lFore, b.lHand];
      if (!A[0] || !A[1]) continue;
      const th = pump * (0.42 + 0.30 * amp); // shoulder flex(+)/extension(-), rad
      const u = _d2.copy(up).multiplyScalar(-Math.cos(th)).addScaledVector(_f, Math.sin(th)).addScaledVector(sv, 0.10).normalize();
      const bend = 1.45 + 0.12 * pump; // ~83–90° elbow
      const fdir = _v3.copy(up).multiplyScalar(-Math.cos(th + bend)).addScaledVector(_f, Math.sin(th + bend)).addScaledVector(sv, -0.10 * Math.max(0, pump)).normalize();
      aimBone(A[0], A[1], u, w);
      aimBone(A[1], A[2], fdir, w);
      continue;
    }
    const fwdAmt = pump * (defSwing ? (0.22 + 0.16 * amp) : (0.28 + 0.22 * amp));
    const downAmt = 0.90 - Math.abs(pump) * 0.10;
    const outAmt = defSwing ? (0.28 + 0.04 * amp) : (0.12 + 0.04 * amp);
    const u = _d2.copy(sv).multiplyScalar(outAmt).addScaledVector(up, -downAmt).addScaledVector(_f, fwdAmt).normalize();
    // ~90° elbow: forearm mostly forward (front swing) or down-forward (rear), beside the hip/chest — never up at the face.
    // At run, the rear forearm must actually go back or both hands stay in front and opposition reads as ~50%.
    const fFwd = defSwing ? (0.58 + pump * 0.22) : (0.72 + pump * 0.22);
    const fDown = Math.max(0.14, defSwing ? (0.42 - pump * 0.10) : (0.30 - pump * 0.12));
    const fOut = defSwing ? 0.48 : 0.14;
    const fdir = _v3.copy(sv).multiplyScalar(fOut).addScaledVector(up, -fDown).addScaledVector(_f, fFwd).normalize();
    const A = s < 0 ? [b.rArm, b.rFore, b.rHand] : [b.lArm, b.lFore, b.lHand];
    if (!A[0] || !A[1]) continue;
    aimBone(A[0], A[1], u, w);
    aimBone(A[1], A[2], fdir, w);
    if (defSwing) fixElbowPole(p, s, 0.7 * w);
  }
}
function _armRotateOut(arm, angY) {
  if (!arm || !arm.parent) return;
  _q1.setFromAxisAngle(_pole.set(0, 1, 0), angY);
  arm.getWorldQuaternion(_q2); _q1.multiply(_q2);
  arm.parent.getWorldQuaternion(_q3); _q3.invert().multiply(_q1);
  if (!Number.isFinite(_q3.x) || !Number.isFinite(_q3.w)) return;
  arm.quaternion.copy(_q3);
  arm.updateMatrixWorld(true);
}
function keepHandsOutside(p, sides) {
  // Lateral gate only (3 iters, arm-chain updates — no 12x full-model updateMatrixWorld).
  const b = p.bones; if (!b) return;
  const spine = b.spine2 || b.spine; if (!spine) return;
  const rx = Math.cos(p.face), rz = -Math.sin(p.face);
  const fx = Math.sin(p.face), fz = Math.cos(p.face);
  const MIN = 0.080;
  for (const s of sides) {
    const arm = s < 0 ? b.rArm : b.lArm;
    const hand = s < 0 ? b.rHand : b.lHand;
    const fore = s < 0 ? b.rFore : b.lFore;
    if (!arm || !hand || !arm.parent) continue;
    const want = s < 0 ? -1 : 1;
    for (let i = 0; i < 3; i++) {
      spine.getWorldPosition(_v1);
      hand.getWorldPosition(_v2);
      if (fore) fore.getWorldPosition(_v3); else _v3.copy(_v2);
      const latH = (_v2.x - _v1.x) * rx + (_v2.z - _v1.z) * rz;
      const latE = (_v3.x - _v1.x) * rx + (_v3.z - _v1.z) * rz;
      const ok = latH * want >= MIN && latE * want >= 0.10;
      if (ok) break;
      const fwd = (_v2.x - _v1.x) * fx + (_v2.z - _v1.z) * fz;
      const need = Math.max(MIN - latH * want, 0.10 - latE * want);
      arm.getWorldPosition(_d1);
      const rad = Math.hypot(_v2.x - _d1.x, _v2.z - _d1.z) || 0.25;
      const step = Math.min(0.45, Math.max(0.10, need / rad));
      _armRotateOut(arm, want * step * (fwd >= -0.02 ? 1 : -1));
      if (fore) fore.updateMatrixWorld(true);
    }
  }
}
function limbThroughFront(spine, hips, px, py, pz, rx, rz, fx, fz) {
  // Inside the rib/waist capsule (core or front). A hanging elbow out by the hip (|lat|>=0.16) is clear.
  const y0 = hips.y + 0.08, y1 = spine.y + 0.16;
  if (py < y0 || py > y1) return false;
  const lat = (px - spine.x) * rx + (pz - spine.z) * rz;
  const fwd = (px - spine.x) * fx + (pz - spine.z) * fz;
  if (Math.abs(lat) >= 0.16) return false;
  return fwd > -0.06 && fwd < 0.18;
}
const _ctQ = new THREE.Quaternion();
function clearArmThroughTorso(p, sides) {
  const b = p.bones; if (!b) return;
  const spine = b.spine2 || b.spine, hips = b.hips || spine;
  if (!spine || !hips) return;
  const rx = Math.cos(p.face), rz = -Math.sin(p.face);
  const fx = Math.sin(p.face), fz = Math.cos(p.face);
  for (const s of sides) {
    const arm = s < 0 ? b.rArm : b.lArm;
    const fore = s < 0 ? b.rFore : b.lFore;
    const hand = s < 0 ? b.rHand : b.lHand;
    if (!arm || !fore || !arm.parent) continue;
    const want = s < 0 ? -1 : 1;
    for (let i = 0; i < 3; i++) {
      spine.getWorldPosition(_v1); hips.getWorldPosition(_d1);
      fore.getWorldPosition(_v2);
      if (hand) hand.getWorldPosition(_v3); else _v3.copy(_v2);
      const mx = (_v2.x + _v3.x) * 0.5, my = (_v2.y + _v3.y) * 0.5, mz = (_v2.z + _v3.z) * 0.5;
      const hit = limbThroughFront(_v1, _d1, _v2.x, _v2.y, _v2.z, rx, rz, fx, fz)
        || limbThroughFront(_v1, _d1, mx, my, mz, rx, rz, fx, fz);
      const handFwd = hand ? ((_v3.x - _v1.x) * fx + (_v3.z - _v1.z) * fz) : 0;
      const handLat = hand ? ((_v3.x - _v1.x) * rx + (_v3.z - _v1.z) * rz) : 0;
      const handFrontMid = hand && handFwd > 0.10 && Math.abs(handLat) < 0.18;
      if (!hit && !handFrontMid) break;
      const qSave = _ctQ.copy(arm.quaternion);
      _armRotateOut(arm, want * 0.16);
      if (fore) fore.updateMatrixWorld(true);
      if (hand) {
        hand.getWorldPosition(_v3);
        const newFwd = (_v3.x - _v1.x) * fx + (_v3.z - _v1.z) * fz;
        // Don't let a correction swing the arm behind the hip / through the back.
        if (newFwd < -0.06 && newFwd < handFwd) {
          arm.quaternion.copy(qSave);
          arm.updateMatrixWorld(true);
          break;
        }
      }
    }
  }
  if (p.model) p.model.updateMatrixWorld(true);
}
function finalizeArms(p, sides) {
  keepHandsOutside(p, sides);
  clearArmThroughTorso(p, sides);
}
function softenArmGuard(p, sides, dt) {
  // Soft, joint-limited correction. Target is 0 most of the time so mocap arms stay intact.
  const b = p.bones; if (!b) return;
  const spine = b.spine2 || b.spine, hips = b.hips || spine;
  if (!spine || !hips) return;
  const rx = Math.cos(p.face), rz = -Math.sin(p.face);
  const fx = Math.sin(p.face), fz = Math.cos(p.face);
  p._armCorr = p._armCorr || { L: 0, R: 0 };
  const dtC = Math.max(0.001, Math.min(0.05, dt || 1/60));
  spine.getWorldPosition(_v1); hips.getWorldPosition(_d1);
  for (const s of sides) {
    const arm = s < 0 ? b.rArm : b.lArm;
    const fore = s < 0 ? b.rFore : b.lFore;
    const hand = s < 0 ? b.rHand : b.lHand;
    if (!arm || !hand) continue;
    const want = s < 0 ? -1 : 1; // anatomical right is -X when rx is +X (face=0)
    const key = s < 0 ? 'R' : 'L';
    hand.getWorldPosition(_v2);
    if (fore) fore.getWorldPosition(_v3); else _v3.copy(_v2);
    const latH = (_v2.x - _v1.x) * rx + (_v2.z - _v1.z) * rz;
    const midX = (_v2.x + _v3.x) * 0.5, midY = (_v2.y + _v3.y) * 0.5, midZ = (_v2.z + _v3.z) * 0.5;
    const through = (typeof limbThroughFront === 'function') && (
      limbThroughFront(_v1, _d1, _v3.x, _v3.y, _v3.z, rx, rz, fx, fz)
      || limbThroughFront(_v1, _d1, midX, midY, midZ, rx, rz, fx, fz)
    );
    const wrongSide = latH * want < 0.02;
    let target = 0;
    if (through || wrongSide) {
      const need = through ? 0.08 : Math.min(0.10, 0.06 - latH * want);
      target = want * need;
    }
    const cur = p._armCorr[key] || 0;
    // critically-damped-ish follow, capped so it can never snap
    const maxStep = 0.7 * dtC; // ~40 deg/s
    let next = cur + Math.max(-maxStep, Math.min(maxStep, target - cur));
    next = Math.max(-0.12, Math.min(0.12, next));
    if (Math.abs(next) < 0.002 && target === 0) next = 0;
    p._armCorr[key] = next;
    if (Math.abs(next) > 0.003) {
      _armRotateOut(arm, next);
      if (fore) fore.updateMatrixWorld(true);
    }
  }
}
function measureVisualArms(p) {
  const b = p && p.bones; if (!b) return null;
  const spine = b.spine2 || b.spine, hips = b.hips || spine;
  if (!spine) return null;
  const rx = Math.cos(p.face), rz = -Math.sin(p.face);
  const fx = Math.sin(p.face), fz = Math.cos(p.face);
  spine.getWorldPosition(_v1);
  if (hips) hips.getWorldPosition(_d1); else _d1.copy(_v1);
  const handOf = (s) => {
    const hand = s < 0 ? b.rHand : b.lHand;
    const fore = s < 0 ? b.rFore : b.lFore;
    if (!hand) return null;
    hand.getWorldPosition(_v2);
    if (fore) fore.getWorldPosition(_v3); else _v3.copy(_v2);
    const lat = (_v2.x - _v1.x) * rx + (_v2.z - _v1.z) * rz;
    const fwd = (_v2.x - _v1.x) * fx + (_v2.z - _v1.z) * fz;
    const ht = _v2.y - _v1.y;
    const mx = (_v2.x + _v3.x) * 0.5, my = (_v2.y + _v3.y) * 0.5, mz = (_v2.z + _v3.z) * 0.5;
    const inside = (px, py, pz) => limbThroughFront(_v1, _d1, px, py, pz, rx, rz, fx, fz);
    const through = inside(_v3.x, _v3.y, _v3.z) || inside(mx, my, mz);
    const midOld = lat * (s < 0 ? 1 : -1) < 0.065;
    return { lat, fwd, ht, through, midOld, x: _v2.x, y: _v2.y, z: _v2.z };
  };
  const L = handOf(1), R = handOf(-1);
  if (!L || !R) return null;
  const wristDist = Math.hypot(L.x - R.x, L.y - R.y, L.z - R.z);
  const bothFront = L.fwd > 0.08 && R.fwd > 0.08;
  const handsInFront = bothFront && Math.abs(L.lat) < 0.32 && Math.abs(R.lat) < 0.32;
  const foldedFront = bothFront && wristDist < 0.28 && Math.abs(L.lat) < 0.28 && Math.abs(R.lat) < 0.28;
  const throughTorso = !!(L.through || R.through);
  const midOld = !!(L.midOld || R.midOld);
  const visualCross = foldedFront || throughTorso || handsInFront;
  return { L, R, wristDist, bothFront, handsInFront, foldedFront, throughTorso, midOld, visualCross };
}
function _capTorsoHit(hips, spine, ax, al, px, py, pz, rad) {
  const wx = px - hips.x, wy = py - hips.y, wz = pz - hips.z;
  const t = Math.max(0, Math.min(al, wx * ax.x + wy * ax.y + wz * ax.z));
  const cx = hips.x + ax.x * t, cy = hips.y + ax.y * t, cz = hips.z + ax.z * t;
  const d = Math.hypot(px - cx, py - cy, pz - cz);
  return d < rad && t > 0.04 && t < al - 0.02;
}
function _seg2DCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (px, py, qx, qy, rx, ry) => (ry - py) * (qx - px) > (qy - py) * (rx - px);
  return (ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy)) &&
         (ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy));
}
function armCrossAllowed(p) {
  if (!p) return false;
  const xover = !!(p.move && (p.move.type === 'crossover' || p.move.type === 'legs' || p.move.type === 'behind'));
  return !!(p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop' || xover);
}
function measureArmIntegrity(p, opts) {
  // Hard geometric gate: arm capsules vs torso (front OR back), hand behind the back,
  // upper-arm elevation over ~60°, and front-crossed hands/wrists/forearms past midline.
  const b = p && p.bones; if (!b) return null;
  const spineB = b.spine2 || b.spine, hipsB = b.hips || spineB;
  if (!spineB || !hipsB) return null;
  const elevMax = (opts && opts.elevMax != null) ? opts.elevMax : 60;
  const behindEps = (opts && opts.behindEps != null) ? opts.behindEps : 0.08;
  const torsoR = (opts && opts.torsoR != null) ? opts.torsoR : 0.14;
  const crossEps = (opts && opts.crossEps != null) ? opts.crossEps : 0.03;
  // Basis = the facing the body was actually posed/rendered with (group yaw), not a p.face that sim sub-steps moved since.
  const tfM = (p.g && Number.isFinite(p.g.rotation.y)) ? p.g.rotation.y : (p.face + (p.spinOff || 0));
  const fx = Math.sin(tfM), fz = Math.cos(tfM);
  const rx = Math.cos(tfM), rz = -Math.sin(tfM);
  const hips = _d1, spine = _v1, arm = _v2, fore = _v3, hand = _d2;
  _wp(hipsB, hips);
  _wp(spineB, spine);
  // Shoulder midline & lateral axis (points R->L, +X at face=0) for crossed check.
  let midX = spine.x, midZ = spine.z, srx = rx, srz = rz;
  if (b.rArm && b.lArm) {
    _wp(b.rArm, arm); _wp(b.lArm, fore);
    midX = (arm.x + fore.x) * 0.5; midZ = (arm.z + fore.z) * 0.5;
    const sx = fore.x - arm.x, sz = fore.z - arm.z, sl = Math.hypot(sx, sz);
    if (sl > 0.08) { srx = sx / sl; srz = sz / sl; }
  }
  const ax = _f.set(spine.x - hips.x, spine.y - hips.y, spine.z - hips.z);
  const al = ax.length() || 1e-9; ax.multiplyScalar(1 / al);
  const down = _sv.set(0, -1, 0);
  const sideOf = (s, armB, foreB, handB) => {
    if (!armB || !handB) return null;
    _wp(armB, arm);
    _wp(foreB || handB, fore);
    _wp(handB, hand);
    const ux = fore.x - arm.x, uy = fore.y - arm.y, uz = fore.z - arm.z;
    const ul = Math.hypot(ux, uy, uz) || 1e-9;
    const elev = Math.acos(Math.max(-1, Math.min(1, (ux * down.x + uy * down.y + uz * down.z) / ul))) * 180 / Math.PI;
    const relx = hand.x - spine.x, relz = hand.z - spine.z;
    const fwd = relx * fx + relz * fz;
    const lat = relx * rx + relz * rz;
    // "Behind the back" = dorsal and near the spine, not a rear jog swing out by the hip.
    const behind = fwd < -behindEps && Math.abs(lat) < 0.14;
    const midF = { x: (fore.x + hand.x) * 0.5, y: (fore.y + hand.y) * 0.5, z: (fore.z + hand.z) * 0.5 };
    const hitOf = (px, py, pz) => {
      if (!_capTorsoHit(hips, spine, ax, al, px, py, pz, torsoR)) return false;
      const mf = (px - spine.x) * fx + (pz - spine.z) * fz;
      const ml = (px - spine.x) * rx + (pz - spine.z) * rz;
      return mf < 0.04 && mf > -0.12 && Math.abs(ml) < 0.10;
    };
    const through = hitOf(midF.x, midF.y, midF.z) || hitOf(fore.x, fore.y, fore.z) || hitOf(hand.x, hand.y, hand.z);
    const elevHi = elev > elevMax;
    const hLat = (hand.x - midX) * srx + (hand.z - midZ) * srz;
    const fLat = (fore.x - midX) * srx + (fore.z - midZ) * srz;
    const mLat = (midF.x - midX) * srx + (midF.z - midZ) * srz;
    const fFwd = (fore.x - spine.x) * fx + (fore.z - spine.z) * fz;
    // Right arm (s<0) belongs at hLat<=0; Left arm (s>0) belongs at hLat>=0.
    const crossed = s < 0 ? (hLat > crossEps || mLat > crossEps) : (hLat < -crossEps || mLat < -crossEps);
    return { elev: +elev.toFixed(2), fwd: +fwd.toFixed(3), lat: +hLat.toFixed(3), behind, through, elevHi, crossed,
      _fLat: fLat, _fY: fore.y, _hLat: hLat, _hY: hand.y, _fFwd: fFwd, _hFwd: fwd };
  };
  const L = sideOf(1, b.lArm, b.lFore, b.lHand);
  const R = sideOf(-1, b.rArm, b.rFore, b.rHand);
  if (!L || !R) return null;
  const bothFront = (R._hFwd > 0.02 || R._fFwd > 0.02) && (L._hFwd > 0.02 || L._fFwd > 0.02);
  const depthDiff = Math.abs((R._hFwd + R._fFwd) * 0.5 - (L._hFwd + L._fFwd) * 0.5);
  const foreCross = bothFront && depthDiff < 0.25 && _seg2DCross(R._fLat, R._fY, R._hLat, R._hY, L._fLat, L._fY, L._hLat, L._hY);
  const crossedRaw = !!(L.crossed || R.crossed || foreCross);
  const crossAllowed = armCrossAllowed(p);
  const crossed = (opts && opts.rawCross) ? crossedRaw : (crossedRaw && !crossAllowed);
  for (const k of ['_fLat','_fY','_hLat','_hY','_fFwd','_hFwd']) { delete L[k]; delete R[k]; }
  const fail = !!(L.behind || R.behind || L.through || R.through || L.elevHi || R.elevHi || crossed);
  return { L, R, fail, behind: !!(L.behind || R.behind), through: !!(L.through || R.through), elevHi: !!(L.elevHi || R.elevHi),
    foreCross, crossed, crossedRaw, crossAllowed };
}

// hooper24: the only moments an upper arm may sit above ~50° (shot, block, celebration,
// a real reach for a descending rebound, a hand-up contest on a live shooter).
function rebWindow(p) {
  // Timed two-hand reach only as the ball arrives in the catch window near the hoop —
  // not for the whole flight, and not on an on-ball closeout (that stays a one-hand contest).
  if (ball.owner || p.hasBall) return false;
  if (ball.state && ball.state !== 'air' && !ball.shot) return false;
  if (typeof contestWindow === 'function' && contestWindow(p)) return false;
  const sh = ball.shot;
  const hk = sh && (sh.hoop != null ? sh.hoop : sh.team);
  if (hk != null && typeof HOOP !== 'undefined' && HOOP[hk]) {
    const c = HOOP[hk];
    if (Math.hypot(p.pos.x - c.x, p.pos.z - c.z) > 3.4) return false;
  }
  const dx = ball.pos.x - p.pos.x, dz = ball.pos.z - p.pos.z, hd = Math.hypot(dx, dz);
  const handY = (p.y || 0) + (p.H || 2) * 1.18;
  if (hd > 1.25 || ball.pos.y < 1.15 || ball.pos.y > handY + 0.70) return false;
  if (ball.vel.y > 0.6) return false;
  const tDown = (ball.pos.y - handY) / Math.max(0.20, -ball.vel.y + 0.01);
  return tDown < 0.36;
}
function contestWindow(p) {
  if (p.hasBall) return false;
  const o = ball.owner;
  if (o && o.team !== p.team && (o.state === 'shoot' || o.state === 'dunk' || o.state === 'oop'))
    return Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z) < 2.6;
  // Brief closeout after release: one hand still tracks the ball, then comes down.
  if (ball.shot && ball.shot.team !== p.team && !ball.owner && (ball.shot.t || 0) < 0.45)
    return Math.hypot(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z) < 2.15;
  return false;
}
function armRaiseAllowed(p) {
  const t = typeof simTime === 'number' ? simTime : 0;
  const T = p.poseT || {};
  const ok = p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop' || (p.y || 0) > 0.04
    || (T.block || 0) > 0.05 || (T.cheer || 0) > 0.05 || ((p.cheerUntil || 0) > t)
    || rebWindow(p) || contestWindow(p);
  if (ok) p._raiseOkT = t;
  // Short recovery grace so the arm can blend back down (pose damp ~0.3s).
  return ok || (t - (p._raiseOkT == null ? -9 : p._raiseOkT)) < 0.45;
}
function resetArmChain(p, sides) {
  const bind = p._armBind, b = p.bones;
  if (!bind || !b) return;
  for (const s of sides) {
    const keys = s < 0 ? ['rArm','rFore','rHand'] : ['lArm','lFore','lHand'];
    for (const k of keys) {
      if (bind[k] && b[k]) b[k].quaternion.copy(bind[k]);
    }
  }
  if (p.model) p.model.updateMatrixWorld(true);
}
// hooper24: arm frames follow the rendered torso, not just p.face. Strafe/slide clips and idle turns yaw the
// chest up to ~45°; aiming "side"/"forward" from p.face then crossed a forearm through the chest.
const _tfA = new THREE.Vector3(), _tfB = new THREE.Vector3(), _fSave = new THREE.Vector3();
function torsoFace(p) {
  const b = p.bones; if (!b || !b.lArm || !b.rArm) return p.face;
  b.rArm.getWorldPosition(_tfA); b.lArm.getWorldPosition(_tfB);
  const rx = _tfA.x - _tfB.x, rz = _tfA.z - _tfB.z;
  if (rx * rx + rz * rz < 1e-6) return p.face;
  const tf = Math.atan2(rz, -rx), pf = p.face + (p.spinOff || 0);
  let d = tf - pf; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2;
  return pf + Math.max(-0.9, Math.min(0.9, d));
}
function standArms(p, sides, wt) {
  // Relaxed stance: arms hang BESIDE the thighs, slight elbow bend, slightly back — never in front of the belly.
  const w = wt == null ? 1 : wt;
  if (w < 0.05) return;
  const b = p.bones; if (!b) return;
  resetArmChain(p, sides);
  const tf = torsoFace(p);
  _f.set(Math.sin(tf), 0, Math.cos(tf));
  const rx = Math.cos(tf), rz = -Math.sin(tf);
  const sway = Math.sin((typeof simTime === 'number' ? simTime : 0) * 1.15 + (p.id || 0) * 0.7) * 0.02;
  for (const s of sides) {
    const k = s < 0 ? -1 : 1; // anatomical right is -X when face=0 (chest toward +Z)
    const sv = _sv.set(rx * k, 0, rz * k);
    const u = _d2.copy(sv).multiplyScalar(0.52 + sway * k)
      .addScaledVector(up, -0.84)
      .addScaledVector(_f, 0.02)
      .normalize();
    const fdir = _v3.copy(sv).multiplyScalar(0.30)
      .addScaledVector(up, -0.92)
      .addScaledVector(_f, 0.01)
      .normalize();
    const A = s < 0 ? [b.rArm, b.rFore, b.rHand] : [b.lArm, b.lFore, b.lHand];
    if (!A[0] || !A[1]) continue;
    aimBone(A[0], A[1], u, w);
    aimBone(A[1], A[2], fdir, w);
    // Do not fixElbowPole here: a behind-the-shoulder pole twists the forearm through the jersey.
  }
}
function applyBodyProportions(p) {
  const L = p._prop; if (!L) return;
  for (let i = 0; i < L.length; i++) L[i].bone.position.copy(L[i].pos);
}
function posePlayer(p, dt) {
  applyBodyProportions(p);
  // hooper24 stuck-arm safety net: a shot/dunk cancelled by a strip, foul, stun or turnover left poseT.shoot=1 on a
  // grounded 'move' player (arms ~130° for 5 s). Ease it out once the player is on the floor and no longer shooting.
  if (p.poseT && (p.y || 0) <= 0.02 && (p.landT || 0) <= 0) {
    if (p.state !== 'shoot' && p.poseT.shoot > 0) p.poseT.shoot = Math.max(0, p.poseT.shoot - dt * 5);
    if (p.state !== 'dunk' && p.state !== 'oop' && p.poseT.dunk > 0) p.poseT.dunk = Math.max(0, p.poseT.dunk - dt * 5);
  }
  if ((p.reachUntil || 0) && typeof simTime === 'number' && simTime >= p.reachUntil) { p.poseT.reach = 0; p.reachUntil = 0; }
  if ((p.cheerUntil || 0) && typeof simTime === 'number' && simTime >= p.cheerUntil) { p.poseT.cheer = 0; p.cheerUntil = 0; }
  if ((p.missUntil || 0) && typeof simTime === 'number' && simTime >= p.missUntil) { p.poseT.miss = 0; p.missUntil = 0; }
  const P = p.pose, T = p.poseT, b = p.bones;
  for (const k in P) P[k] = damp(P[k], T[k] || 0, 6, dt);
  p.model.updateMatrixWorld(true);
  p.fwd(_f); _r.set(-_f.z, 0, _f.x); // anatomical right (-X at face=0)
  const clipSpine0 = ['dribble', 'dribble_l', 'dribble_upper', 'dribble_l_upper', 'mc_dribble', 'mc_dribble_move', 'mc_dribble_back', 'mc_crossover', 'bb_xo', 'bb_xo_l', 'mc_jump_shot', 'bb_jump', 'bb_jump_l', 'bb_lay', 'bb_lay_l', 'bb_dunk', 'bb_dunk_l', 'mc_layup', 'mc_shoot'].some(n => p.act[n] && p.act[n].getEffectiveWeight() > 0.35);
  const lean = P.def * 0.16 + (clipSpine0 ? 0 : P.dribble * 0.22) + P.cut * 0.10 + P.ready * 0.06 - P.shoot * 0.05 + P.miss * 0.12 + (p.bodyLeanX || 0) * 0.22;
  if (!clipSpine0 && Math.abs(lean) > 0.01) { b.spine.rotateX(lean * 0.6); b.spine2.rotateX(lean * 0.4); b.spine.updateMatrixWorld(true); }
  // v2 graded crossover reaction pose: weight + hips + shoulders shift toward the fake (whole-body roll from the planted
  // feet + extra shoulder lean), hold on the planted wrong foot, then a delayed hip turn back (stumble: knee buckle).
  p._xoRoll = 0; p._xoPitch = 0; p._xoYaw = 0; p._xoDrop = 0;
  if (p.xo && p.xo.C) {
    const x = p.xo, C = x.C, t1 = C.shift, t2 = t1 + C.plant, t3 = t2 + Math.max(0.01, C.rec);
    const env = x.t < t1 ? smooth01(x.t / t1) : x.t < t2 ? 1 : 1 - smooth01((x.t - t2) / (t3 - t2));
    const turn = x.t < t2 ? 0 : Math.sin(Math.PI * clamp((x.t - t2) / (t3 - t2), 0, 1));
    const fwdC = x.fx * _f.x + x.fz * _f.z, rightC = x.fx * _r.x + x.fz * _r.z;
    p._xoRoll = C.lean * 0.45 * env * rightC; p._xoPitch = C.lean * 0.25 * env * fwdC;
    p._xoYaw = -Math.sign(rightC || 1) * turn * (x.kind === 'stumble' ? 0.55 : 0.38); // hips open back toward the ball side
    p._xoDrop = (x.kind === 'stumble' ? 0.07 : 0.03) * env;
    _crAx.set(x.fz, 0, -x.fx);
    for (const [bn, f] of [[b.spine, 0.45], [b.spine2, 0.55]]) {
      if (!bn || !bn.parent) continue;
      bn.parent.getWorldQuaternion(_crQ1); _crQ2.setFromAxisAngle(_crAx, C.lean * 0.8 * env * f);
      _crQ3.copy(_crQ1).invert().multiply(_crQ2).multiply(_crQ1); bn.quaternion.premultiply(_crQ3); bn.updateMatrixWorld(true);
    }
  }
  // v2 contact reaction (see contactReact): short world-space spine lean away from the hit + optional twist.
  if (p.cReact) {
    const cr = p.cReact, u = ((typeof simTime === 'number' ? simTime : 0) - cr.t0);
    if (u < 0 || u > cr.d) p.cReact = null;
    else {
      const e = u < 0.07 ? smooth01(u / 0.07) : 1 - smooth01((u - 0.07) / (cr.d - 0.07));
      _crAx.set(cr.uz, 0, -cr.ux); // rotate "up" toward (ux,uz)
      const ang = cr.amp * e;
      for (const [bn, f] of [[b.spine, 0.45], [b.spine2, 0.55]]) {
        if (!bn || !bn.parent) continue;
        bn.parent.getWorldQuaternion(_crQ1); _crQ2.setFromAxisAngle(_crAx, ang * f);
        _crQ3.copy(_crQ1).invert().multiply(_crQ2).multiply(_crQ1); bn.quaternion.premultiply(_crQ3);
        if (cr.yaw) { _crQ2.setFromAxisAngle(up, cr.yaw * e * f); _crQ3.copy(_crQ1).invert().multiply(_crQ2).multiply(_crQ1); bn.quaternion.premultiply(_crQ3); }
        bn.updateMatrixWorld(true);
      }
    }
  }
  // hooper33: contralateral hip / shoulder rotation with the stride (walk and run).
  if (p.state === 'move' && !p.sliding && (p.y || 0) < 0.04) {
    const spGait = Math.hypot(p.vel.x, p.vel.z);
    const gAmp = clamp((spGait - 0.35) / 4.8, 0, 1) * (1 - (P.def || 0) * 0.45);
    if (gAmp > 0.04 && p._gph != null) {
      const swG = Math.sin((p._gph || 0) * Math.PI * 2);
      if (b.hips) b.hips.rotateY(swG * 0.11 * gAmp);
      if (b.spine) b.spine.rotateY(-swG * 0.08 * gAmp);
      if (b.spine2) b.spine2.rotateY(-swG * 0.10 * gAmp);
    }
  }
  // Tasteful emotion: miss = shoulder drop / head dip; on-fire = a little more lift; FT focus looks at the rim.
  if (P.miss > 0.08) {
    const letDown = p._missKind === 'letdown';
    const fold = letDown ? 0.36 : 0.28;
    if (b.spine) b.spine.rotateX(fold * P.miss);
    if (b.spine2) b.spine2.rotateX((letDown ? 0.18 : 0.12) * P.miss);
    if (b.head) { b.head.rotateX((letDown ? 0.38 : 0.34) * P.miss); b.head.rotateY(Math.sin((typeof simTime === 'number' ? simTime : 0) * 8) * (letDown ? 0.06 : 0.14) * P.miss); }
    if (b.hips) b.hips.rotateX(0.10 * P.miss);
    // Shoulder drop: collapse the clavicle/shoulder line so it reads from a high camera.
    if (b.rArm) b.rArm.rotateZ((letDown ? 0.22 : 0.10) * P.miss);
    if (b.lArm) b.lArm.rotateZ((letDown ? -0.22 : -0.10) * P.miss);
  }
  if (p.onFire && p.state === 'move' && P.def < 0.2) {
    if (b.spine) b.spine.rotateX(-0.10);
    if (b.spine2) b.spine2.rotateX(-0.08);
    if (b.head) b.head.rotateX(-0.05);
    p.pivot.position.y += Math.abs(Math.sin((typeof simTime === 'number' ? simTime : 0) * 7.2)) * 0.035;
  }
  // Lower dribble / defensive stance (Harden / on-ball D hips). Don't fight the gather squat.
  if (p.state !== 'shoot' && p.state !== 'dunk' && p.state !== 'oop') {
    const hangDrop = (p.move && (p.move.type === 'crossover' || p.move.type === 'hesi') && p.move.t < p.move.D * 0.45) ? 0.05 : 0;
    const start = clamp((p.startT || 0) / 0.18, 0, 1);
    const feel = p.feel || makeFeel(p.pd);
    const sp0 = Math.hypot(p.vel.x, p.vel.z);
    // p5 keeps planted+settleT the whole time speed is low; don't stack those dips on a face-up stance.
    const movingPlant = sp0 > 0.50;
    const plantDip = (p.planted && movingPlant) ? (0.11 + (p.cutSharp || 0) * 0.07) : 0;
    const settle = movingPlant ? clamp((p.settleT || 0) / 0.22, 0, 1) : 0;
    const bpDip = p.backpedaling ? 0.08 : 0;
    const landDip = (p._landDur && (p.landT || 0) > 0)
      ? (() => { const u = 1 - p.landT / p._landDur, s = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }; return 0.17 * (u < 0.38 ? s(u / 0.38) : 1 - s((u - 0.38) / 0.62)); })() // v3z dunk landing: compress ~0.11 s, recover ~0.19 s
      : clamp((p.landT || 0) / 0.34, 0, 1) * 0.16;
    if (p._landDur && (p.landT || 0) <= 0) p._landDur = 0;
    // v3r D-STANCE: on-ball D gets a real NBA stance (~20 cm hips, wide base, bent knees). Help-side is a
    // milder bend (~9 cm). Sprint/recover above 2.5 m/s eases to an upright run. Dribble/offense stay as v3q.
    const possTeam = (typeof ball !== 'undefined' && ball && ball.owner) ? ball.owner.team : (typeof game !== 'undefined' ? game.poss : p.team);
    const isDef = !p.hasBall && p.state === 'move' && p.team !== possTeam;
    const helpW = isDef ? (1 - clamp(P.def, 0, 1)) : 0;
    const defRunUp = (p.sliding || p.backpedaling) ? 0 : clamp((sp0 - 2.5) / 1.2, 0, 1);
    const defDrop = (P.def * 0.20 + helpW * 0.09) * (1 - defRunUp);
    const idleDrop = (sp0 < 0.45 && P.dribble < 0.08 && p.state === 'move' && !isDef) ? 0.028 * feel.idleSway : 0;
    const drop = P.dribble * 0.025 * Math.min(feel.dribbleH, 1.15) + defDrop + (movingPlant ? P.cut * 0.06 : 0) + P.ready * 0.04 + P.reb * 0.08 + P.miss * (p._missKind === 'letdown' ? 0.16 : 0.12) + plantDip + bpDip + landDip + hangDrop + settle * 0.07 + start * 0.04 + idleDrop + (p._xoDrop || 0);
    p.pivot.position.y = damp(p.pivot.position.y, -drop, 8, dt);
    const dLean = (P.def * 0.04 + helpW * 0.08) * (1 - defRunUp);
    if (dLean > 0.01) {
      if (b.spine) b.spine.rotateX(dLean * 0.6);
      if (b.spine2) b.spine2.rotateX(dLean * 0.4);
    }
  }
  const hs = p.hand; // -1 right, +1 left
  const armSet = (side, upper, fore, w) => {
    const A = side < 0 ? [b.rArm, b.rFore, b.rHand] : [b.lArm, b.lFore, b.lHand];
    aimBone(A[0], A[1], upper, w); aimBone(A[1], A[2], fore, w);
  };
  const sideV = (s, out) => (out || _sv).copy(_r).multiplyScalar(s < 0 ? 1 : -1);
  // Defensive squat/base is below. Slide-clip or a single stance pose owns the arms later — no sine pulse here.
  // Shared squat + wide base from the same reference stances (low hips, bent knees).
  // Mixamo up-legs use rotateZ for both flare and squat on this rig.
  if (p.state !== 'shoot' && p.state !== 'dunk' && p.state !== 'oop') {
    const bpW = p.backpedaling ? 0.12 : 0;
    const sp0s = Math.hypot(p.vel.x, p.vel.z);
    // Narrow the stance from a walk on up so the gait isn't a splayed crab at any speed.
    const runNarrow = (p.sliding || p.backpedaling) ? 1 : clamp(1 - (sp0s - 0.70) / 1.05, 0, 1);
    const movingPlantS = sp0s > 0.50;
    const possTeamS = (typeof ball !== 'undefined' && ball && ball.owner) ? ball.owner.team : (typeof game !== 'undefined' ? game.poss : p.team);
    const isDefS = !p.hasBall && p.state === 'move' && p.team !== possTeamS;
    const helpWS = isDefS ? (1 - clamp(P.def, 0, 1)) : 0;
    const defRunUpS = (p.sliding || p.backpedaling) ? 0 : clamp((sp0s - 2.5) / 1.2, 0, 1);
    // v3r: on-ball squat/wide for a real D stance; help milder; upright above ~2.5 m/s. Offense terms stay v3q.
    const defSquat = (P.def * 0.16 + helpWS * 0.08) * (1 - defRunUpS);
    const defWide = (P.def * 0.20 + helpWS * 0.10) * (1 - defRunUpS);
    const squat = defSquat + (P.dribble * 0.04 + (movingPlantS ? P.cut * 0.10 : 0) + P.ready * 0.06 + P.reb * 0.16 + P.miss * 0.20 + bpW) * runNarrow;
    const wide = defWide + (P.dribble * 0.03 + (movingPlantS ? P.cut * 0.06 : 0) + P.ready * 0.04 + P.reb * 0.20 + bpW * 0.7) * runNarrow;
    if (squat > 0.02 || wide > 0.02) {
      if (b.rUp) b.rUp.rotateZ(-wide - squat * 0.35);
      if (b.lUp) b.lUp.rotateZ(wide + squat * 0.35);
      if (b.rLeg) b.rLeg.rotateZ(squat * 0.50);
      if (b.lLeg) b.lLeg.rotateZ(-squat * 0.50);
    }
  }
  // body lean / recover from dribble moves, plus accel / cut lean
  if (p.state === 'shoot' || p.state === 'stun' || p.state === 'dunk' || p.state === 'oop') {
    // shot/stun code owns the pivot pitch
  } else if (p.move && (p.move.type === 'crossover' || p.move.type === 'legs' || p.move.type === 'behind' || p.move.type === 'hesi' || p.move.type === 'pace')) {
    const u = clamp(p.move.t / p.move.D, 0, 1);
    const typ = p.move.type;
    if (typ === 'hesi' || typ === 'pace') {
      const hang = u < 0.52 ? (u / 0.52) : (1 - (u - 0.52) / 0.48);
      // Shoulder dip + head fake on the hang, then unwind into the burst.
      p.pivot.rotation.x = damp(p.pivot.rotation.x, 0.16 * hang + (p.bodyLeanX || 0) * 0.4, 10, dt);
      p.pivot.rotation.z = damp(p.pivot.rotation.z, 0.18 * hang * (p.hand < 0 ? 1 : -1), 10, dt);
      p.pivot.rotation.y = damp(p.pivot.rotation.y, 0.10 * hang * (p.hand < 0 ? 1 : -1), 10, dt);
      if (p.bones.head) p.bones.head.rotateY(0.22 * hang * (p.hand < 0 ? 1 : -1));
    } else {
      const lean = Math.sin(u * Math.PI);
      const side = (p.move.to < 0 ? -1 : 1);
      // hooper36: eased (was a direct set → the loco sway/turn-lead tilt snapped away on the first move frame: hips pop)
      p.pivot.rotation.z = damp(p.pivot.rotation.z, lean * (typ === 'crossover' ? 0.38 : 0.30) * side, 16, dt);
      p.pivot.rotation.y = damp(p.pivot.rotation.y, lean * 0.14 * side, 16, dt);
      p.pivot.rotation.x = damp(p.pivot.rotation.x, (p.bodyLeanX || 0) * 0.6 + (typ === 'crossover' && u < 0.4 ? 0.10 : 0), 10, dt);
    }
  } else {
    const wobble = p.stumbleT > 0 ? Math.sin(simTime * 18) * 0.12 : 0;
    const sp = Math.hypot(p.vel.x, p.vel.z);
    const phase = locoStridePhase(p);
    const feelL = p.feel || makeFeel(p.pd);
    const sway = Math.sin(phase * Math.PI * 2) * clamp(sp / 7, 0, 1) * 0.045 * feelL.hipSwing;
    {
      const spP = Math.hypot(p.vel.x, p.vel.z);
      // Steady run: athletic 8-12° lean, not a hunched 25-40° fold (gait-run toward camera).
      if (spP > 2.4 && !(p.startT > 0) && !p._mcTurn && !p.planted) {
        p.pivot.rotation.x = damp(p.pivot.rotation.x, clamp((p.bodyLeanX || 0) * 0.40 * feelL.lean, -0.10, 0.14), 8, dt);
      } else {
        p.pivot.rotation.x = damp(p.pivot.rotation.x, ((p.bodyLeanX || 0) * 0.55 * feelL.lean) + ((p.settleT || 0) > 0 && spP > 0.5 ? 0.06 : 0), 8, dt);
      }
    }
    // hooper36: defender reactions — bite = chest up / hips back on the hesi; late hips = a lean the wrong way (eased)
    const biteW = clamp((p.biteT || 0) / 0.2, 0, 1), hipsW = clamp((p.lateHipsT || 0) / 0.16, 0, 1);
    if (biteW > 0) p.pivot.rotation.x = damp(p.pivot.rotation.x, -0.12 * biteW, 12, dt);
    p.pivot.rotation.z = damp(p.pivot.rotation.z, ((p.bodyLeanZ || 0) * feelL.lean) + wobble + sway - 0.14 * hipsW * (p.biteDir || 0) + (p._xoRoll || 0), 12, dt);
    p.pivot.rotation.y = damp(p.pivot.rotation.y, (p.turnLead || 0) * 0.14 + (p._xoYaw || 0), 10, dt);
  }
  // Breathing, a looser spine/pelvis chain, and a little left/right asymmetry so the clip is not a rigid stamp.
  {
    const feelB = p.feel || makeFeel(p.pd);
    const br = Math.sin(simTime * feelB.breathHz * Math.PI * 2) * 0.016 * feelB.idleSway;
    const phaseB = locoStridePhase(p);
    const spB = Math.hypot(p.vel.x, p.vel.z);
    const counter = Math.sin(phaseB * Math.PI * 2) * 0.11 * feelB.hipSwing * clamp(spB / 5, 0.12, 1);
    const lead = p.turnLead || 0;
    const hp = p.hipPivot || 0;
    const busyShot = p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop';
    const clipSpine = ['dribble', 'dribble_l', 'dribble_upper', 'dribble_l_upper', 'mc_dribble', 'mc_dribble_move', 'mc_dribble_back', 'mc_crossover', 'bb_xo', 'bb_xo_l', 'mc_jump_shot', 'bb_jump', 'bb_jump_l', 'bb_lay', 'bb_lay_l', 'bb_dunk', 'bb_dunk_l', 'mc_layup'].some(n => p.act[n] && p.act[n].getEffectiveWeight() > 0.35);
    if (!busyShot) {
      if (b.hips) { b.hips.rotateY(-counter + hp); b.hips.rotateZ(feelB.asym * 0.10 + Math.sin(simTime * 0.7) * 0.025 * feelB.idleSway); }
      if (!clipSpine) {
        if (b.spine) { b.spine.rotateX(br); b.spine.rotateY(counter * 0.45 + lead * 0.42); }
        if (b.spine2) { b.spine2.rotateX(br * 0.85); b.spine2.rotateY(counter * 0.95 + lead * 0.58); }
      }
    } else if (b.spine) {
      b.spine.rotateX(br * 0.4);
    }
  }
  // Head looks at the hoop when shooting or holding, otherwise tracks the ball.
  if (b.head || b.neck) {
    const feelK = p.feel || makeFeel(p.pd);
    let tx, ty, tz;
    if (p._transTurn && (p._transTurn.mode === 'arc' || p._transTurn.phase === 'open')) {
      const ta = p._transTurn.targetA;
      tx = p.pos.x + Math.sin(ta) * 5; ty = 1.65; tz = p.pos.z + Math.cos(ta) * 5;
    } else if (p._ackUntil && typeof simTime === 'number' && simTime < p._ackUntil && p._ackId != null && typeof players !== 'undefined' && players[p._ackId]) {
      const ac = players[p._ackId];
      tx = ac.pos.x; ty = (ac.y || 0) + (ac.H || 2) * 0.92; tz = ac.pos.z;
    } else if (p.state === 'shoot' || p.state === 'dunk' || p.state === 'ft' || (p.hasBall && p.team === game.poss)) {
      const H = HOOP[p.team]; tx = H.x; ty = RIM_Y; tz = H.z;
    } else {
      tx = ball.pos.x; ty = Math.max(0.6, ball.pos.y); tz = ball.pos.z;
    }
    (b.head || b.neck).getWorldPosition(_v1);
    const dx = tx - _v1.x, dy = ty - _v1.y, dz = tz - _v1.z;
    const hy = Math.hypot(dx, dz) || 1e-4;
    p.fwd(_f); _r.set(-_f.z, 0, _f.x);
    const wantYaw = clamp(Math.atan2(-(_r.x * dx + _r.z * dz), _f.x * dx + _f.z * dz), -0.75, 0.75);
    const wantPitch = clamp(Math.atan2(dy, hy), -0.40, 0.45);
    const lk = 4.2 * feelK.look;
    p.lookYaw = damp(p.lookYaw || 0, wantYaw, lk, dt);
    p.lookPitch = damp(p.lookPitch || 0, wantPitch, lk, dt);
    if (b.neck) { b.neck.rotateY(p.lookYaw * 0.5); b.neck.rotateX(-p.lookPitch * 0.35); }
    if (b.head) { b.head.rotateY(p.lookYaw * 0.5); b.head.rotateX(-p.lookPitch * 0.65); }
  }
  // One owner per arm chain. Clips write arms first (mixer); procedural pose only runs
  // when that owner is a pose, never as a second pass over a live clip.
  const clipW = n => (p.act[n] ? (p.act[n].getEffectiveWeight() || 0) : 0);
  const clipDrib = clipW('dribble') + clipW('dribble_l') + clipW('dribble_upper') + clipW('dribble_l_upper') + clipW('bb_xo') + clipW('bb_xo_l') > 0.35; // v3t: Rohr crossover hands over to the dribble clip (no procedural snap)
  const clipSlide = clipW('slide_l') + clipW('slide_r') + clipW('mc_def_slide') + clipW('mc_def_slide_vid') + clipW('mc_def_ready') + clipW('mc_walk_back') > 0.35;
  const clipShot = clipW('mc_jump_shot') + clipW('mc_layup') + clipW('mc_shoot') + clipW('mc_jump_2foot') > 0.35;
  const bbShotClip = clipW('bb_jump') + clipW('bb_jump_l') + clipW('bb_lay') + clipW('bb_lay_l') > 0.35; // v3u: Rohr shot owns arms + legs
  const clipXoMc = clipW('mc_crossover') + clipW('bb_xo') + clipW('bb_xo_l') > 0.35; // v3t: Rohr crossover owns the arms
  // hooper23: Mixamo idle/walk and all CMU loco were retargeted from a T-pose bind onto
  // this A-pose/axis-mismatched rig (LOCAL copy, no rest-offset). Idle put a hand through
  // the back; jog raised both elbows to a chicken-wing. Do not treat those clips as
  // trusted arm owners — standArms / swingLocoArms own idle and jog. Run/sprint and
  // Mixamo slides are left as clip arms (hooper22 inspection found those acceptable).
  // Only sprint clips are trusted for arms (hooper22 defense/sprint looked OK). The Mixamo
  // `run` clip is already dominant by ~2.7 m/s and has the same broken T→A retarget as jog —
  // a hand folds up across the face. swingLocoArms owns walk + run.
  // hooper24: the Mixamo sprint clip had the same T→A retarget fault (hand to the chin, one
  // upper arm 70–110°). swingLocoArms owns every loco speed now.
  const clipLocoArms = false;
  const xover = !!(p.move && (p.move.type === 'crossover' || p.move.type === 'legs' || p.move.type === 'behind'));
  let armOwner = 'loco';
  const tNow = typeof simTime === 'number' ? simTime : 0;
  const cheerLive = (P.cheer > 0.12) || ((p.cheerUntil || 0) > tNow);
  const missLive = (P.miss > 0.16) || ((p.missUntil || 0) > tNow);
  const groundedReleased = (p.y || 0) < 0.12 && (!p.sd || p.sd.released || p.state === 'move');
  // hooper36: keep the shooting arms through the landing while the pose weight eases out (held follow-through, then the
  // arm settles onto the loco/stand arms) instead of swapping owners on touchdown (arm pop up to ~160°/frame).
  const shotHeld = P.shoot > 0.12 && p.state === 'move' && !!(p.sd && p.sd.released) && !p.hasBall;
  // a cheer/miss reaction takes the arms only once the follow-through has mostly eased (not mid-air at y<0.12)
  const shotLocked = (p.state === 'shoot' || (P.shoot > 0.12 && p.state !== 'move') || shotHeld) && !(groundedReleased && (cheerLive || missLive) && p.state === 'move' && P.shoot < 0.5);
  if (p.state === 'dunk' || p.state === 'oop' || (P.dunk > 0.12 && p.state !== 'move')) armOwner = 'dunk';
  else if (shotLocked) armOwner = 'shoot';
  else if (P.block > 0.05) armOwner = 'block'; // hooper28: hold the block owner until the arms are nearly down (no landing pop)
  else if (P.reach > 0.12) armOwner = 'reach';
  else if (cheerLive) armOwner = 'cheer';
  else if (missLive && (p.state === 'move' || groundedReleased)) armOwner = 'miss';
  else if (xover && P.dribble > 0.08) armOwner = 'xover';
  else if (P.ready > 0.12 && p.state === 'move') armOwner = 'ready';
  else if ((contestWindow(p) || (p._contest || 0) > 0.10) && p.state === 'move') armOwner = 'def';
  else if (P.reb > 0.12 && p.state === 'move') armOwner = 'reb';
  else if (clipDrib || (P.dribble > 0.12 && p.state === 'move' && p.liveDribble && !p.pivotOn)) armOwner = 'dribble';
  else if (P.def > 0.12 && p.state !== 'shoot' && p.state !== 'dunk') {
    // Moving defenders keep mocap loco arm swing. Only use the posed defensive arms
    // when we're in a stance/slide (or no loco clip is playing).
    const moving = Math.max(p.sp || 0, Math.hypot(p.vel.x || 0, p.vel.z || 0)) > 1.15;
    armOwner = (moving && !clipSlide) ? 'loco' : 'def';
  }
  else armOwner = 'loco';
  if (p._armOwner !== armOwner) { p._ownSwT = (typeof simTime === 'number' ? simTime : 0); p._ownSwFrom = p._armOwner; }
  p._armOwner = armOwner;

  if (armOwner === 'dribble' && !clipDrib && P.dribble > 0.10 && p.state === 'move') {
    resetArmChain(p, [hs]);
    // Fallback only when the Mixamo clip is missing — never layered over it.
    const ph = ((p.dribT % 1) + 1) % 1;
    const down = (ph < 0.11 || ph > 0.89) ? 0 : 1 - Math.pow(2 * ((ph - 0.11) / 0.78) - 1, 2);
    const dh = (p.feel || makeFeel(p.pd)).dribbleH;
    const sv = sideV(hs, _sv);
    const ov = sideV(-hs, _svF);
    armSet(hs, _d2.copy(sv).multiplyScalar(0.32).addScaledVector(up, -0.70 * dh - down * 0.50 * dh).addScaledVector(_f, 0.28 + down * 0.12).normalize(),
      sv.multiplyScalar(0.12).addScaledVector(up, -0.25 * dh - down * 0.90 * dh).addScaledVector(_f, 0.7).normalize(), P.dribble);
    fixElbowPole(p, hs, 0.7);
    armSet(-hs,
      _d2.copy(ov).multiplyScalar(0.80).addScaledVector(up, -0.70).addScaledVector(_f, 0.02).normalize(),
      _v3.copy(ov).multiplyScalar(0.42).addScaledVector(up, -0.88).addScaledVector(_f, 0.01).normalize(),
      P.dribble * 0.9);
  }

  if (armOwner === 'xover' && !clipXoMc) {
    resetArmChain(p, [-1, 1]);
    const u = clamp(p.move.t / p.move.D, 0, 1);
    const from = p.move.from, to = p.move.to;
    const svF = sideV(from, _svF), svT = sideV(to, _svT);
    const wFrom = p.move.type === 'behind' ? (u < 0.55 ? 1 : 1 - (u - 0.55) / 0.45) : (u < 0.5 ? 1 : Math.max(0, 1 - (u - 0.5) / 0.35));
    const wTo = p.move.type === 'behind' ? (u > 0.45 ? (u - 0.45) / 0.55 : 0) : (u > 0.45 ? (u - 0.45) / 0.4 : 0);
    armSet(from, _d2.copy(svF).multiplyScalar(0.25).addScaledVector(up, -1.05).addScaledVector(_f, 0.45).normalize(),
      svF.multiplyScalar(0.1).addScaledVector(up, -0.9).addScaledVector(_f, 0.55).normalize(), P.dribble * clamp(wFrom, 0, 1));
    fixElbowPole(p, from, P.dribble * clamp(wFrom, 0, 1));
    armSet(to, _d2.copy(svT).multiplyScalar(0.3).addScaledVector(up, -0.7).addScaledVector(_f, 0.35).normalize(),
      svT.multiplyScalar(0.15).addScaledVector(up, -0.55).addScaledVector(_f, 0.65).normalize(), P.dribble * clamp(wTo, 0, 1));
    fixElbowPole(p, to, P.dribble * clamp(wTo, 0, 1));
  }

  if (armOwner === 'ready') {
    const sv = sideV(hs, _sv);
    const ov = sideV(-hs, _svF);
    resetArmChain(p, [-1, 1]);
    armSet(hs,
      _d2.copy(sv).multiplyScalar(0.40).addScaledVector(up, -0.80).addScaledVector(_f, 0.26).normalize(),
      sv.multiplyScalar(0.12).addScaledVector(up, -0.22).addScaledVector(_f, 0.85).normalize(),
      P.ready);
    armSet(-hs,
      _d2.copy(ov).multiplyScalar(0.40).addScaledVector(up, -0.80).addScaledVector(_f, 0.28).normalize(),
      _v3.copy(ov).multiplyScalar(0.08).addScaledVector(up, -0.15).addScaledVector(_f, 0.85).normalize(),
      P.ready);
    if (b.rUp) b.rUp.rotateZ(-0.10 * P.ready);
    if (b.lUp) b.lUp.rotateZ(0.10 * P.ready);
  }

  if (P.cut > 0.04 && p.state === 'move') {
    if (b.spine) b.spine.rotateX(0.10 * P.cut);
    if (b.rUp) b.rUp.rotateZ(-0.12 * P.cut);
    if (b.lUp) b.lUp.rotateZ(0.12 * P.cut);
  }

  if (armOwner === 'reb') {
    // hooper24: arms only go up when the ball is actually coming down within reach (or in the air).
    // Otherwise a low box-out: elbows out ~40°, forearms up-forward. Before, all 10 players held
    // both arms straight up (~120°+) for the whole 2–4 s shot flight.
    const reachUp = (rebWindow(p) || (p.jumpWhy === 'reb' && (p.y || 0) > 0.04)) ? 1 : 0;
    p._rebUp = damp(p._rebUp || 0, reachUp, reachUp ? 10 : 5, dt);
    const ru = p._rebUp;
    resetArmChain(p, [-1, 1]);
    for (const s of [-1, 1]) {
      const sv = sideV(s, _sv);
      // Rest box-out: elbows out, hands at chest — not a Y/T. Reach-up only when ru is on.
      _d1.copy(sv).multiplyScalar(0.70).addScaledVector(up, -0.68).addScaledVector(_f, 0.22).normalize();
      _d2.copy(up).multiplyScalar(0.88).addScaledVector(sv, 0.40).addScaledVector(_f, 0.14).normalize();
      _d2.multiplyScalar(ru).addScaledVector(_d1, 1 - ru).normalize();
      _d1.copy(sv).multiplyScalar(0.28).addScaledVector(up, 0.02).addScaledVector(_f, 0.88).normalize();
      _v3.copy(up).multiplyScalar(0.58).addScaledVector(sv, 0.22).addScaledVector(_f, 0.12).normalize();
      _v3.multiplyScalar(ru).addScaledVector(_d1, 1 - ru).normalize();
      armSet(s, _d2, _v3, P.reb);
    }
    if (b.rUp) b.rUp.rotateZ(-0.12 * P.reb);
    if (b.lUp) b.lUp.rotateZ(0.12 * P.reb);
  }

  // Standing defense only (no slide clip): a still athletic stance, no robotic pulse.
  // When the slide clip is on, it is the sole arm owner.
  if (armOwner === 'def') {
    // hooper24 (also owns the arms over the slide clips — their arms had the same retarget fault): low athletic stance (upper arms ~38° out, forearms forward, palms active).
    // The old stance held both upper arms out at ~80–95° for the whole possession.
    // A single hand goes up only to contest a live shooter.
    const cont = contestWindow(p) ? 1 : 0;
    p._contest = damp(p._contest || 0, cont, cont ? 11 : 5, dt);
    resetArmChain(p, [-1, 1]);
    const tfD = torsoFace(p), dfx = Math.sin(tfD), dfz = Math.cos(tfD);
    _fSave.copy(_f); _f.set(dfx, 0, dfz);
    const bp = (typeof ball !== 'undefined' && ball && ball.pos) ? ball.pos : null;
    for (const s of [-1, 1]) {
      const kD = s < 0 ? -1 : 1;
      const sv = _sv.set(Math.cos(tfD) * kD, 0, -Math.sin(tfD) * kD);
      const c = s === -1 ? p._contest : 0; // shooting-side hand contests
      // Stance: both hands low-athletic. Contest: one hand tracks the ball, the other stays out in the passing lane.
      _d2.copy(sv).multiplyScalar(0.50).addScaledVector(up, -0.82).addScaledVector(_f, 0.22).normalize();
      if (c > 0.05 && bp) {
        _d1.set(bp.x - p.pos.x, bp.y - ((p.y || 0) + (p.H || 2) * 0.72), bp.z - p.pos.z);
        if (_d1.lengthSq() > 1e-6) _d1.normalize();
        else _d1.copy(up).multiplyScalar(0.90).addScaledVector(_f, 0.35).addScaledVector(sv, 0.10).normalize();
      } else {
        _d1.copy(up).multiplyScalar(0.88).addScaledVector(_f, 0.35).addScaledVector(sv, 0.12).normalize();
      }
      _d2.multiplyScalar(1 - c).addScaledVector(_d1, c).normalize();
      _v3.copy(sv).multiplyScalar(0.42).addScaledVector(up, -0.06).addScaledVector(_f, 0.78).normalize();
      _d1.copy(up).multiplyScalar(0.72).addScaledVector(_f, 0.42).addScaledVector(sv, 0.10).normalize();
      _v3.multiplyScalar(1 - c).addScaledVector(_d1, c).normalize();
      armSet(s, _d2, _v3, P.def);
    }
    _f.copy(_fSave);
  }

  // Jumpers always take the procedural shooting arms (elbow under, snap, follow-through).
  // mc_jump_shot retarget keeps the ball beside the head and never extends a follow-through;
  // clipShot used to suppress this pose, which is what read as "weird shooting arms."
  // Layups/floaters can still defer to mocap when the clip is driving.
  // hooper36: a layup clip that is fading out after the landing keeps the arms (mixer crossfade) — no switch to the
  // procedural layup pose at clip weight 0.35 (layup>land arm pop).
  if (armOwner === 'shoot' && !bbShotClip && (!(clipShot || (shotHeld && clipW('mc_layup') > 0.02)) || !(p.sd && (p.sd.kind === 'layup' || p.sd.kind === 'floater')))) {
    // hooper36: the shot pose blends over the loco/stand arms while its weight ramps (gather) or eases out (landing);
    // resetting to the bind pose under a low weight was the run→gather arm pop.
    if (P.shoot < 0.97 && p.state === 'shoot') { /* ramp-in: blend from the clip arms (dribble/loco) already on the bones */ }
    else if (P.shoot < 0.97) { if (Math.hypot(p.vel.x, p.vel.z) > 0.70 && (p.y || 0) < 0.05) swingLocoArms(p, [-1, 1], 1); else standArms(p, [-1, 1], 1); }
    else resetArmChain(p, [-1, 1]);
    const st = p.sd && p.sd.style, finish = p.sd && (p.sd.kind === 'layup' || p.sd.kind === 'floater');
    const gatherT = (p.sd && p.sd.gather) || 0.24;
    const u = p.sd ? clamp(p.sd.released ? 1 : (p.st / Math.max(0.2, p.sd.apex || 0.6)), 0, 1.15) : 1;
    const jumped = !!(p.sd && p.sd.jumped);
    const g = (!jumped && p.st < gatherT) ? clamp(p.st / gatherT, 0, 1) : 1;
    const carry = finish && !p.sd.released && (jumped ? u < 0.70 : true);
    const finger = st === 'finger' || st === 'reverse';
    // Two-step gather / one-foot takeoff: first plant is the shooting-hand foot, takeoff is the other foot, shooting-side knee drives up.
    if (finish && b.rUp && b.lUp && p.y < 0.55) {
      const tf = (p.sd && p.sd.takeoffFoot) || -hs; // +1 left, -1 right
      const step = (!jumped && g < 0.52) ? 1 : 2;
      const plant = (step === 1) ? hs : tf;
      const upLeg = plant < 0 ? b.rUp : b.lUp;
      const oth = plant < 0 ? b.lUp : b.rUp;
      const plantLeg = plant < 0 ? b.rLeg : b.lLeg;
      if (!jumped) {
        if (upLeg) upLeg.rotateZ((plant < 0 ? -1 : 1) * 0.16);
        if (plantLeg) plantLeg.rotateZ((plant < 0 ? 1 : -1) * 0.22);
        if (oth) oth.rotateZ((plant < 0 ? 1 : -1) * (step === 1 ? 0.22 : 0.10));
      } else {
        const drive = clamp((u - 0.02) / 0.5, 0, 1) * (p.sd.released ? 0.75 : 1);
        const knee = hs < 0 ? b.rUp : b.lUp;
        const take = tf < 0 ? b.rUp : b.lUp;
        const kLeg = hs < 0 ? b.rLeg : b.lLeg;
        if (knee) knee.rotateZ((hs < 0 ? 1 : -1) * 0.95 * drive);
        if (kLeg) kLeg.rotateZ((hs < 0 ? -1 : 1) * 0.55 * drive);
        if (take && take !== knee) take.rotateZ((tf < 0 ? -1 : 1) * 0.10 * drive);
      }
    }
    if (finish) {
      const stl = (p.sd && p.sd.style) || '';
      const leanAmt = jumped ? 0.16 : 0.10;
      if (stl === 'euro' && p.sd.euroSide) {
        const side = Math.sign(p.sd.euroSide.x * Math.cos(p.face) - p.sd.euroSide.z * Math.sin(p.face)) || 1;
        p.pivot.rotation.z = damp(p.pivot.rotation.z, side * leanAmt, 8, dt);
        p.pivot.rotation.x = damp(p.pivot.rotation.x, 0.10 * leanAmt, 8, dt);
      } else if (stl === 'reverse') {
        p.pivot.rotation.x = damp(p.pivot.rotation.x, -0.08, 8, dt);
        p.pivot.rotation.z = damp(p.pivot.rotation.z, ((p.pos.z > 0) ? -1 : 1) * 0.12, 8, dt);
      } else if (stl === 'floater' || p.sd.kind === 'floater') {
        p.pivot.rotation.x = damp(p.pivot.rotation.x, 0.10, 8, dt);
      } else if (stl === 'finger' || stl === 'runner') {
        p.pivot.rotation.x = damp(p.pivot.rotation.x, 0.14, 8, dt);
        p.pivot.rotation.z = damp(p.pivot.rotation.z, (hs < 0 ? 1 : -1) * 0.08, 8, dt);
      }
      if (carry || (!jumped && !p.sd.released)) {
        // Protect the ball with two hands through the gather and the first half of the rise.
        const upAmt = jumped ? lerp(0.35, 0.95, clamp(u / 0.7, 0, 1)) : lerp(0.10, 0.45, g);
        const close = jumped ? 0.18 : 0.28;
        for (const s of [-1, 1]) {
          const sv = sideV(s, _sv);
          armSet(s, _d2.copy(up).multiplyScalar(upAmt).addScaledVector(_f, 0.32).addScaledVector(sv, close).normalize(),
            _v3.copy(up).multiplyScalar(upAmt * 0.75).addScaledVector(_f, 0.18).addScaledVector(sv, -0.06).normalize(),
            P.shoot * (s === hs ? 1 : lerp(0.95, 0.35, jumped ? clamp((u - 0.55) / 0.25, 0, 1) : 0)));
          fixElbowPole(p, s, P.shoot * 0.6);
        }
      } else if (p.sd && !p.sd.released || p.sd.released) {
        const ext = p.sd && p.sd.released ? 1 : clamp((u - 0.55) / 0.4, 0, 1);
        const sv = sideV(hs, _sv);
        if (finger && ext > 0.15) {
          armSet(hs, _d2.copy(up).addScaledVector(_f, 0.50).addScaledVector(sv, 0.10).normalize(),
            _v3.copy(up).multiplyScalar(0.22).addScaledVector(_f, 0.80).addScaledVector(sv, 0.05).normalize(), P.shoot);
        } else {
          // Glass / euro / default: extend to a soft high release at the apex.
          armSet(hs, _d2.copy(up).addScaledVector(_f, 0.48 + ext * 0.22).addScaledVector(sv, 0.12).normalize(),
            _v3.copy(up).addScaledVector(_f, ext ? 0.42 : -0.10).normalize(), P.shoot);
        }
        fixElbowPole(p, hs, 0.7);
        const ov = sideV(-hs, _svF);
        armSet(-hs, _d2.copy(up).multiplyScalar(0.45).addScaledVector(_f, 0.25).addScaledVector(ov, 0.25).normalize(),
          _v3.copy(up).multiplyScalar(0.3).addScaledVector(_f, 0.15).normalize(), P.shoot * lerp(0.55, 0.15, ext));
      }
      // Reach the rim / glass after takeoff so the shooting hand, not a mid-point, owns the ball path.
      if (p.y > 0.08 && P.shoot > 0.3 && jumped) {
        const H = HOOP[p.team];
        const tgt = (p.sd.bank || st === 'glass') ? bankSquare(p) : V3(H.x, RIM_Y + (st === 'floater' ? 0.35 : 0.08), H.z);
        const w = clamp((p.st - gatherT) / 0.22, 0, 0.85);
        ikArm(p, hs, tgt, w);
      }
    } else {
      // Jump shot: dip/gather, set point above the forehead, elbow under the ball,
      // guide hand on the side, release near apex, wrist snap, held follow-through.
      const gatherU = p.sd && p.sd.gather ? (p.sd.gather / Math.max(0.22, p.sd.apex)) : 0.4;
      let rise = p.sd && p.sd.released ? 1 : clamp((u - gatherU * 0.35) / Math.max(0.22, 1 - gatherU * 0.35), 0, 1);
      const snap = p.sd && p.sd.released ? 1 : 0;
      let hold = snap ? 1 : 0; // follow-through stays up after release
      // Early/late is visual only — shot windows stay the same (sd.e / sd.m).
      const rushed = !!(p.sd && p.sd.released && (p.sd.e || 0) > (p.sd.good || 0.17) && (p.sd.m || 0) < 0.85);
      const fading = !!(p.sd && p.sd.released && (p.sd.e || 0) > (p.sd.good || 0.17) && (p.sd.m || 0) >= 0.85);
      const altered = !!(p.alteredFinish || (p.sd && p.sd.alteredFinish));
      if (rushed) { rise = Math.min(rise, 0.84); hold *= 0.50; }
      if (fading) { hold *= 0.32; rise = Math.min(rise, 0.92); }
      const sv = sideV(hs, _sv);
      const sidePush = altered ? 0.18 : 0;
      if (altered && b.spine) b.spine.rotateZ((hs < 0 ? -1 : 1) * 0.12);
      // Shooting arm: dip is lower/forward; set point is almost vertical (elbow under, not out).
      armSet(hs,
        _d2.copy(up).multiplyScalar(0.18 + rise * 0.90).addScaledVector(_f, 0.16 + hold * 0.38).addScaledVector(sv, 0.16 - rise * 0.08 + sidePush).normalize(),
        _v3.copy(up).multiplyScalar(0.08 + rise * 0.92).addScaledVector(_f, lerp(-0.28, fading ? 0.42 : 0.68, hold || rise * 0.10)).addScaledVector(sv, 0.02 * (1 - hold) + sidePush).normalize(),
        P.shoot);
      fixElbowPole(p, hs, 0.75);
      const hand = hs < 0 ? b.rHand : b.lHand;
      if (hand) hand.rotateZ((hs < 0 ? 1 : -1) * (0.22 + hold * 0.95));
      const peel = hold || clamp((rise - 0.70) / 0.28, 0, 1);
      const ov = sideV(-hs, _svF);
      // Guide hand stays on the side of the ball, then peels off and DOWN (not a second vertical arm).
      armSet(-hs,
        _d2.copy(up).multiplyScalar(0.38 + rise * 0.42 * (1 - peel) - peel * 0.55).addScaledVector(_f, 0.16).addScaledVector(ov, 0.40 + peel * 0.18).normalize(),
        _v3.copy(up).multiplyScalar(0.32 * (1 - peel) - peel * 0.35).addScaledVector(_f, 0.14 + peel * 0.08).addScaledVector(ov, 0.22).normalize(),
        P.shoot * lerp(0.9, 0.40, peel));
    }
  }

  if (armOwner === 'dunk') {
    const ph = p.sd && p.sd.phase;
    const gatherT = (p.sd && p.sd.gather) || 0.32;
    const g = ph === 'gather' ? clamp(p.st / Math.max(0.2, gatherT), 0, 1) : 1;
    const uFly = (ph === 'fly' || ph === 'hang' || ph === 'slam') ? 1 : (ph === 'gather' ? g : (ph === 'drop' ? 0.35 : 0));
    const two = !!(p.sd && p.sd.twoHand);
    const clipDunk = (p.sd && p.sd.bb && p._bbDunkOn) || clipW('mc_dunk_tomahawk') + clipW('mc_dunk_windmill') + clipW('mc_dunk_360') + clipW('mc_dunk_twohand') + clipW('bb_dunk') + clipW('bb_dunk_l') > 0.35;
    // Gather footwork: two-foot power, or one-foot takeoff for one-hand dunks.
    // Skip when a video-mocap dunk clip is driving the body (rim IK still runs below).
    if (!clipDunk) {
    resetArmChain(p, [-1, 1]);
    if (ph === 'gather' && b.rUp && b.lUp) {
      const tf = (p.sd && p.sd.takeoffFoot) || (two ? 0 : -hs);
      const step = g < 0.52 ? 1 : 2;
      if (two) {
        if (b.rUp) b.rUp.rotateZ(-0.18);
        if (b.lUp) b.lUp.rotateZ(0.18);
        if (b.rLeg) b.rLeg.rotateZ(0.28);
        if (b.lLeg) b.lLeg.rotateZ(-0.28);
      } else if (tf) {
        const plant = step === 1 ? -tf : tf;
        const upLeg = plant < 0 ? b.rUp : b.lUp;
        if (upLeg) upLeg.rotateZ((plant < 0 ? -1 : 1) * 0.18);
      }
    }
    if ((ph === 'fly' || ph === 'hang' || ph === 'gather') && p.y > 0.02) {
      const drive = ph === 'gather' ? 0.30 : 0.9;
      const knee = hs < 0 ? b.rUp : b.lUp;
      if (knee && !two) knee.rotateZ((hs < 0 ? 1 : -1) * 0.7 * drive);
    }
    // Arms: gather the ball up, then raise and hammer. IK owns the chain at the rim so we don't also pose-aim.
    const atRim = ph === 'hang' || ph === 'slam' || (ph === 'fly' && uFly);
    if (ph === 'gather' || (ph === 'fly' && p.st - (p.sd.fly0 || 0) < 0.16)) {
      const lift = lerp(0.15, 1, ph === 'gather' ? g : 1);
      for (const s of [-1, 1]) {
        if (s !== hs && !two) continue;
        const sv = sideV(s, _sv);
        armSet(s, _d2.copy(up).multiplyScalar(lift).addScaledVector(_f, 0.35).addScaledVector(sv, 0.10).normalize(),
          _v3.copy(up).multiplyScalar(lift).addScaledVector(_f, 0.28).normalize(), P.dunk);
        fixElbowPole(p, s, 0.55);
      }
    }
    } // end !clipDunk procedural gather/arms
    // Ball attach / rim reach stays even when mocap drives the body.
    if (p.state === 'dunk' && p.sd && p.sd.bb && (ph === 'fly' || ph === 'hang' || ph === 'slam' || ph === 'drop')) {
      // v3y: rim-aware path for the dunking wrist(s), in rim-relative polar coords (rho = distance from the hoop centre along the
      // player's side, yRel = height above the (flexed) rim plane): rise OUTSIDE the ring, crest above it, slide in over the
      // ring, then (after the ball is released down the cylinder) settle ON TOP of the front rim with the wrist outside the ring
      // and the forearm out front; on the drop the hand slides off the outside of the rim. All eased (smoothstep), no snaps.
      const H = HOOP[p.team], sd = p.sd, ss = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
      const ox = p.pos.x - H.x, oz = p.pos.z - H.z, ol = Math.hypot(ox, oz) || 1, ux = ox / ol, uz = oz / ol;
      const uF = (p.st - (sd.fly0 || 0)) / Math.max(0.2, sd.flyT || 0.5);
      const hp = hoopParts[p.team]; let fdy = 0;
      if (hp && hp.rimG) { hp.rimG.updateMatrixWorld(true); _d2.set(ux * RIM_R, 0, uz * RIM_R).applyMatrix4(hp.rimG.matrixWorld); fdy = _d2.y - RIM_Y; } // flexed front-rim height
      const lat0 = two ? 0.11 : 0;
      const ringR = lat => Math.sqrt(Math.max(0.0, RIM_R * RIM_R - lat * lat));
      let w, rho, yRel, kg = 0;
      const gripRho = ringR(lat0) + 0.095;
      if (ph === 'fly') { w = ss((uF - 0.05) / 0.70); rho = lerp(0.62, 0.06, ss((uF - 0.70) / 0.40)); yRel = lerp(0.10, 0.22, ss(uF / 0.70)); }
      else if (ph === 'drop') { if (sd._dropT0 == null) { sd._dropT0 = p.st; sd._yD0 = p.y; }
        const td = p.st - sd._dropT0; w = 1; kg = 1; sd._dq = ss((td - 0.04) / 0.30); rho = Math.max(gripRho + 0.12 * ss(td / 0.10), ol - 0.06); yRel = 0.05 - (sd._yD0 - p.y); } // v3z: let go — blended below toward the balance pose
      else { const tq = (p.st - (sd.st0 || p.st)) / 0.20, q = ss(tq / 0.70); w = 1; kg = ss(tq); rho = lerp(0.06, gripRho, q); yRel = lerp(0.22, 0.05, ss((tq - 0.55) / 0.45)); }
      for (const hand of two ? [hs, -hs] : [hs]) {
        _d1.set(H.x + ux * rho, RIM_Y + yRel + fdy * kg, H.z + uz * rho);
        if (two) _d1.addScaledVector(sideV(hand, _sv), lat0);
        if (ph === 'drop') { dunkBalanceTarget(p, hand, _v3); _d1.lerp(_v3, sd._dq || 0); }
        const wh = hand === hs ? w : w * 0.9;
        ikArm2(p, hand, _d1, wh, dunkPole(p, hand, _dpV));
        if (hand === hs) { if (!p._ikShort) p._ikShort = V3(); if (ph === 'drop' || (ph === 'fly' && uF < 0.45)) p._ikShort.set(0, 0, 0); else p._ikShort.copy(_k2short).multiplyScalar(wh); }
        // v3z: on the rim the palm sits on top of the front rim with the fingers hooked over it (pointing in and down)
        if (kg > 0.01 && ph !== 'drop') armHand(p, hand, _d2.set(-ux, -0.55, -uz), wh * kg, 45); else armHand(p, hand, null, 0, 45);
      }
      // v3z: one-hand dunks — the free arm goes up and OUT on its own side for balance (the mocap off-arm crossed over the face)
      if (!two) { const oh = -hs, k = oh < 0 ? 'r' : 'l', Ab = p.bones[k + 'Arm'];
        if (Ab) { Ab.getWorldPosition(_v3); p.fwd(_f); _r.set(-_f.z, 0, _f.x);
          _d1.copy(_v3).addScaledVector(sideV(oh, _sv), 0.34).addScaledVector(up, ph === 'drop' ? 0.05 : 0.22).addScaledVector(_f, 0.22);
          if (ph === 'drop') { dunkBalanceTarget(p, oh, _v3); _d1.lerp(_v3, sd._dq || 0); }
          ikArm2(p, oh, _d1, ph === 'drop' ? 1 : w * 0.85, dunkPole(p, oh, _dpV)); armHand(p, oh, null, 0, 45); } }
    } else if (p.state === 'dunk' && p.sd && (ph === 'fly' || ph === 'hang' || ph === 'slam')) {
      const H = HOOP[p.team];
      const w = ph === 'gather' ? 0.35 : (ph === 'fly' ? clamp((p.st - (p.sd.fly0 || 0)) / 0.18, 0.45, 1) : 1);
      _d1.set(H.x, RIM_Y + 0.04, H.z);
      ikArm(p, hs, _d1, w);
      if (two) { _d1.z += hs < 0 ? 0.07 : -0.07; ikArm(p, -hs, _d1, w * 0.9); }
    }
  }

  if (armOwner === 'block') {
    resetArmChain(p, [-1, 1]);
    // hooper28: the swat arm extends straight toward the ball (never below ~20° up, never across the midline);
    // the off arm goes up and out for balance. Chase-downs reach forward-up.
    const bp = (typeof ball !== 'undefined' && ball) ? ball.pos : null;
    let swat = 0;
    if (bp) {
      _d1.set(bp.x - p.g.position.x, 0, bp.z - p.g.position.z);
      swat = (_d1.dot(sideV(-1, _sv)) >= 0) ? -1 : 1;
    }
    for (const s of [-1, 1]) {
      const sv = sideV(s, _sv);
      if (s === swat && bp && Math.hypot(bp.x - p.g.position.x, bp.z - p.g.position.z) < 3.2) {
        _d2.set(bp.x - p.g.position.x, bp.y - (p.g.position.y + 1.45 * (p.scale || 1)), bp.z - p.g.position.z);
        if (_d2.lengthSq() < 1e-4) _d2.copy(up);
        _d2.normalize();
        const lat = _d2.dot(sv); if (lat < 0.02) _d2.addScaledVector(sv, 0.02 - lat);
        if (_d2.y < 0.35) _d2.y = 0.35;
        if (p.blockKind === 'chase') _d2.addScaledVector(_f, 0.25);
        _d2.normalize();
        armSet(s, _d2, _d2, P.block);
        fixElbowPole(p, s, 0.35);
      } else {
        armSet(s, _d2.copy(up).addScaledVector(sv, 0.30).addScaledVector(_f, 0.12).normalize(), _v3.copy(up).addScaledVector(sv, 0.16).addScaledVector(_f, 0.06).normalize(), P.block * (swat ? 0.85 : 1));
        fixElbowPole(p, s, 0.5);
      }
    }
  }
  if (armOwner === 'reach') {
    resetArmChain(p, [hs]);
    const sv = sideV(hs, _sv);
    armSet(hs, _d2.copy(_f).multiplyScalar(0.80).addScaledVector(up, -0.95).addScaledVector(sv, 0.24).normalize(), _v3.copy(_f).addScaledVector(up, -0.55).addScaledVector(sv, 0.14).normalize(), P.reach);
    fixElbowPole(p, hs, 0.55);
  }
  if (armOwner === 'cheer') {
    // 2K-style: one-arm fist pump or a point, never a both-arms-up T-pose.
    // Slightly bigger than the close-cam pass so the silhouette reads at broadcast height.
    resetArmChain(p, [-1, 1]);
    const style = p._cheerStyle || 'fist';
    const pump = 0.90 + 0.10 * Math.abs(Math.sin((typeof simTime === 'number' ? simTime : 0) * 7.5));
    const raise = hs;
    const ovS = -hs;
    if (style === 'point') {
      const ov = sideV(raise, _sv);
      armSet(raise,
        _d2.copy(up).multiplyScalar(0.62).addScaledVector(_f, 0.70).addScaledVector(ov, 0.16).normalize(),
        _v3.copy(up).multiplyScalar(0.08).addScaledVector(_f, 0.96).addScaledVector(ov, 0.06).normalize(),
        P.cheer);
      const ov2 = sideV(ovS, _svF);
      armSet(ovS,
        _d2.copy(ov2).multiplyScalar(0.55).addScaledVector(up, -0.72).addScaledVector(_f, 0.18).normalize(),
        _v3.copy(ov2).multiplyScalar(0.18).addScaledVector(up, -0.58).addScaledVector(_f, 0.22).normalize(),
        P.cheer * 0.85);
    } else {
      const sv = sideV(raise, _sv);
      armSet(raise,
        _d2.copy(up).multiplyScalar(0.82 + pump * 0.18).addScaledVector(_f, 0.16).addScaledVector(sv, 0.18).normalize(),
        _v3.copy(up).multiplyScalar(0.28 + pump * 0.18).addScaledVector(_f, 0.36).addScaledVector(sv, 0.08).normalize(),
        P.cheer);
      const ov = sideV(ovS, _svF);
      armSet(ovS,
        _d2.copy(ov).multiplyScalar(0.48).addScaledVector(up, -0.76).addScaledVector(_f, 0.18).normalize(),
        _v3.copy(ov).multiplyScalar(0.14).addScaledVector(up, -0.55).addScaledVector(_f, 0.26).normalize(),
        P.cheer * 0.9);
    }
  }
  if (armOwner === 'miss') {
    // v3f: out of a shot/dunk the reaction eases in from the landed arms (no snap to the bind pose + 0.9 weight in one
    // frame, which the arm gate then kicked: animprobe layup>land 78-114°/update).
    const missFromShot = p._ownSwFrom === 'shoot' || p._ownSwFrom === 'dunk';
    const mrw = missFromShot ? smooth01(clamp((tNow - (p._ownSwT || 0)) / 0.35, 0, 1)) : 1;
    if (!missFromShot) resetArmChain(p, [-1, 1]);
    const letDown = p._missKind === 'letdown';
    for (const s of [-1, 1]) {
      const sv = sideV(s, _sv);
      if (letDown) {
        // Opponent let-down: arms hang, shoulders dropped — a shorter, heavier silhouette from above.
        armSet(s,
          _d2.copy(sv).multiplyScalar(0.62).addScaledVector(up, -0.72).addScaledVector(_f, 0.08).normalize(),
          _v3.copy(sv).multiplyScalar(0.12).addScaledVector(up, -0.90).addScaledVector(_f, 0.04).normalize(),
          P.miss * mrw);
      } else {
        // Shooter miss: hands on hips + head (set above). Elbows out so it reads from a high camera.
        armSet(s,
          _d2.copy(sv).multiplyScalar(0.90).addScaledVector(up, -0.18).addScaledVector(_f, -0.08).normalize(),
          _v3.copy(sv).multiplyScalar(0.18).addScaledVector(up, -0.82).addScaledVector(_f, 0.10).normalize(),
          P.miss * mrw);
      }
    }
  }
  // Mocap clips already have natural arm motion. Do not overwrite them with
  // procedural IK or a per-frame clearance snap — that was the "weird, not natural" look.
  // v3s: retargeted mocap run/sprint arms play through (procedural swing only below a jog / on other owners).
  const mxLocoArms = MX2.loco && armOwner === 'loco' && !p.hasBall && (clipW('run') + clipW('sprint')) > 0.55 && (p.y || 0) < 0.14;
  const mocapArms = !!(clipLocoArms || mxLocoArms || bbShotClip || (clipShot && (p.sd && (p.sd.kind === 'layup' || p.sd.kind === 'floater'))) || clipXoMc
    || (armOwner === 'dunk' && (clipW('mc_dunk_tomahawk')+clipW('mc_dunk_windmill')+clipW('mc_dunk_360')+clipW('mc_dunk_twohand')+clipW('bb_dunk')+clipW('bb_dunk_l')) > 0.35));
  const holdingBall = !!(p.hasBall && (p.pivotOn || !p.liveDribble || (typeof game !== 'undefined' && (game.state === 'ft' || game.state === 'inbound')) || p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop'));
  const gestureArms = armOwner === 'shoot' || armOwner === 'dunk' || armOwner === 'xover' || holdingBall;
  const onGround = (p.y || 0) < 0.14;
  const spd = Math.max(p.sp || 0, Math.hypot(p.vel.x || 0, p.vel.z || 0));
  if (!mocapArms) {
    if (!gestureArms) {
      if (armOwner === 'loco') {
        if (spd <= 0.70) standArms(p, [-1, 1], 1);
        else swingLocoArms(p, [-1, 1], 1);
      } else if (armOwner === 'dribble') {
        // Dribble clips cross the off-arm across the belly; keep [-hs] procedural while clipDrib drives [hs].
        // v3t: the Rohr dribble's off-hand guard plays through when standing (procedural swing ramps in with speed) and
        // stays clip-owned while the crossover fades out (was a full-weight standArms snap at the move end).
        const offT = BB.on ? (1 - Math.min(1, clipW('bb_xo') + clipW('bb_xo_l'))) * clamp((spd - 0.4) / 0.6, 0, 1) : 1;
        const offW = p._offW = damp(p._offW == null ? offT : p._offW, offT, 6, dt);
        if (offW > 0.01) { if (spd > 0.70) swingLocoArms(p, [-hs], offW); else standArms(p, [-hs], 0.95 * offW); }
        // v3u: off-hand guard — upper arm out/forward, forearm across the front at waist-chest height (Rohr's off arm hangs)
        const gW = BB.on ? 0.9 * (1 - Math.min(1, clipW('bb_xo') + clipW('bb_xo_l'))) * (1 - clamp((spd - 1.2) / 1.6, 0, 1)) : 0;
        if (gW > 0.01) {
          const ov = sideV(-hs, _svF);
          armSet(-hs, _d2.copy(ov).multiplyScalar(0.50).addScaledVector(up, -0.72).addScaledVector(_f, 0.32).normalize(),
            _v3.copy(ov).multiplyScalar(0.10).addScaledVector(up, 0.12).addScaledVector(_f, 0.92).normalize(), gW);
          fixElbowPole(p, -hs, 0.5 * gW);
        }
      } else if (armOwner === 'reach') {
        if (spd > 0.70) swingLocoArms(p, [-hs], 0.95);
        else standArms(p, [-hs], 0.95);
      } else if (armOwner === 'def' && onGround && spd > 0.70 && !p.sliding && !clipSlide) {
        swingLocoArms(p, [-1, 1], 0.90);
      }
    } else if (holdingBall && armOwner !== 'shoot' && armOwner !== 'dunk' && armOwner !== 'xover') {
      standArms(p, [-hs], 1);
      // Ball-side arm cannot keep a leftover Mixamo/CMU clip: those put the elbow through the torso
      // (intermission/FT holder). Hold the ball in front of the hip, elbow out.
      resetArmChain(p, [hs]);
      const k = hs < 0 ? -1 : 1;
      const hx = Math.cos(p.face), hz = -Math.sin(p.face);
      const svH = _sv.set(hx * k, 0, hz * k);
      p.fwd(_f);
      armSet(hs,
        _d2.copy(svH).multiplyScalar(0.36).addScaledVector(up, -0.72).addScaledVector(_f, 0.42).normalize(),
        _v3.copy(svH).multiplyScalar(0.18).addScaledVector(up, -0.28).addScaledVector(_f, 0.85).normalize(),
        1);
    }
  }
  // v2 inbound: two-hand hold, chest / overhead wind-up and release follow-through (ball rides between the hands).
  if (p._ibArm) {
    const ia = p._ibArm;
    if (ia.ph === 'release') ia.t += dt;
    const relW = ia.ph === 'release' ? clamp(1 - (ia.t - 0.12) / 0.26, 0, 1) : 1;
    if (ia.ph === 'release' && relW <= 0) p._ibArm = null;
    else if (!(ia.ph !== 'release' && !(p.hasBall && game.state === 'inbound'))) {
      p.fwd(_f); _r.set(-_f.z, 0, _f.x);
      resetArmChain(p, [-1, 1]);
      const over = ia.kind === 'overhead';
      const wu = ia.ph === 'windup' ? smooth01(clamp(ia.t / 0.2, 0, 1)) : 0;
      const rl = ia.ph === 'release' ? smooth01(clamp(ia.t / 0.10, 0, 1)) : 0;
      for (const s of [-1, 1]) {
        const sv = sideV(s, _sv);
        // hold at the chest, elbows in
        _d2.copy(_f).multiplyScalar(0.34).addScaledVector(up, -0.86).addScaledVector(sv, 0.30);
        _v3.copy(_f).multiplyScalar(0.80).addScaledVector(up, 0.32).addScaledVector(sv, -0.48);
        if (wu > 0) {
          if (over) { _d2.lerp(_d1.copy(up).multiplyScalar(0.92).addScaledVector(_f, -0.10).addScaledVector(sv, 0.32), wu); _v3.lerp(_d1.copy(up).multiplyScalar(0.78).addScaledVector(_f, -0.42).addScaledVector(sv, -0.36), wu); }
          else { _d2.lerp(_d1.copy(_f).multiplyScalar(-0.08).addScaledVector(up, -0.80).addScaledVector(sv, 0.55), wu); _v3.lerp(_d1.copy(_f).multiplyScalar(0.72).addScaledVector(up, 0.46).addScaledVector(sv, -0.62), wu); }
        }
        if (ia.ph === 'release') {
          if (over) { _d2.copy(up).multiplyScalar(0.92).addScaledVector(_f, -0.10).addScaledVector(sv, 0.32).lerp(_d1.copy(_f).multiplyScalar(0.78).addScaledVector(up, 0.58).addScaledVector(sv, 0.16), rl); _v3.copy(up).multiplyScalar(0.78).addScaledVector(_f, -0.42).addScaledVector(sv, -0.36).lerp(_d1.copy(_f).multiplyScalar(0.95).addScaledVector(up, 0.28).addScaledVector(sv, -0.06), rl); }
          else { _d2.copy(_f).multiplyScalar(-0.08).addScaledVector(up, -0.80).addScaledVector(sv, 0.55).lerp(_d1.copy(_f).multiplyScalar(0.92).addScaledVector(up, -0.12).addScaledVector(sv, 0.14), rl); _v3.copy(_f).multiplyScalar(0.72).addScaledVector(up, 0.46).addScaledVector(sv, -0.62).lerp(_d1.copy(_f).multiplyScalar(1.0).addScaledVector(up, -0.05).addScaledVector(sv, -0.04), rl); }
        }
        armSet(s, _d2.normalize(), _v3.normalize(), relW);
        fixElbowPole(p, s, 0.5);
      }
    }
  }
  lockFeet(p, dt);
  // v3t: while the Rohr crossover fades into the dribble clip, keep the crossover's guard/gate exemption (the gate
  // switching on the frame the move ends kicked the crossing hand out of the torso core = 0.13 m hand pop).
  const xoFade = armOwner === 'dribble' && (clipW('bb_xo') + clipW('bb_xo_l')) > 0.05;
  if (armOwner !== 'shoot' && armOwner !== 'dunk' && armOwner !== 'xover' && !xoFade) {
    const sides = (holdingBall || armOwner === 'dribble' || armOwner === 'reach') ? [-hs] : [-1, 1];
    softenArmGuard(p, sides, dt);
  }
  if (onGround) uprightStanding(p, armOwner);
  smoothUpperBody(p, dt);
  if (armOwner !== 'shoot' && armOwner !== 'dunk' && armOwner !== 'xover' && armOwner !== 'oop' && !xoFade) gateArmThrough(p, armOwner);
}
// hooper24 hard gate: a forearm/hand inside the chest core (same test as QA's measureArmIntegrity) is rotated
// out at the shoulder, after smoothing, and the filter state is synced so it does not ease back in.
const _gQw = new THREE.Quaternion(), _gQp = new THREE.Quaternion(), _gQi = new THREE.Quaternion(), _gAx = new THREE.Vector3();
// hooper24: standing posture. Idle/ready/inbound players read 9–15° hunched (hips→neck) from the idle clip plus
// lean terms; a still, grounded, ball-less (or holding) player is pulled back to ~3° at the lower spine.
const _uV1 = new THREE.Vector3(), _uV2 = new THREE.Vector3();
function uprightStanding(p, armOwner) {
  const b = p.bones; if (!b || !b.hips || !b.neck || !b.spine) return;
  if (armOwner === 'dribble' || armOwner === 'shoot' || armOwner === 'dunk' || armOwner === 'block' || armOwner === 'xover') return;
  const sp = Math.hypot(p.vel.x, p.vel.z);
  const w = clamp(1 - (sp - 0.3) / 0.9, 0, 1); if (w <= 0) return;
  b.hips.getWorldPosition(_uV1); b.neck.getWorldPosition(_uV2);
  const fx = Math.sin(p.face), fz = Math.cos(p.face);
  const lean = Math.atan2((_uV2.x - _uV1.x) * fx + (_uV2.z - _uV1.z) * fz, _uV2.y - _uV1.y);
  const want = armOwner === 'def' ? 0.10 : 0.05; // defensive stance keeps a slight athletic tilt (~6°), not a 12–19° hunch
  if (lean <= want + 0.02) return;
  const corr = Math.min(0.22, (lean - want) * 0.9) * w;
  _gQw.setFromAxisAngle(_gAx.set(-Math.cos(p.face), 0, Math.sin(p.face)), corr);
  b.spine.parent.getWorldQuaternion(_gQp);
  b.spine.quaternion.premultiply(_gQi.copy(_gQp).invert().multiply(_gQw).multiply(_gQp));
  b.spine.updateMatrixWorld(true);
}
function gateArmThrough(p, armOwner) {
  const b = p.bones; if (!b) return;
  // v3f: the shoot owner is never gated; for 0.4 s after it hands off to a miss/cheer reaction the arms are rate-limited
  // from that ungated follow-through toward the designed reaction pose. Gating the in-between pose kicked the arms
  // 60-95° in one frame (elevation cap with a stale raise grace + behind/through pushes) — skip it in that window.
  if ((armOwner === 'miss' || armOwner === 'cheer') && (p._ownSwFrom === 'shoot' || p._ownSwFrom === 'dunk')
    && ((typeof simTime === 'number' ? simTime : 0) - (p._ownSwT || -9)) < 0.40) return;
  // Grounded arms (def/loco/ready/dribble/reb after the ball is secured) never sit above ~48° outside a raise window (a stun mid-slide held a 51–56° def arm).
  const capElev = armOwner !== 'block' && armOwner !== 'cheer' && armOwner !== 'reach' && !(typeof armRaiseAllowed === 'function' && armRaiseAllowed(p));
  // hooper26 perf: one measurement shared by both gates; re-measure only after an arm actually moved.
  if (p.model) p.model.updateMatrixWorld(true); // one full refresh instead of ~30 parent-chain walks below
  _miFast = true;
  let m0 = measureArmIntegrity(p, _gateOpts);
  if (!m0) { _miFast = false; return; }
  const tfG = (p.g && Number.isFinite(p.g.rotation.y)) ? p.g.rotation.y : (p.face + (p.spinOff || 0));
  if (capElev) for (const s of [-1, 1]) {
    const arm = s < 0 ? b.rArm : b.lArm; if (!arm) continue;
    for (let i = 0; i < 12; i++) {
      const m = i === 0 ? m0 : (m0 = measureArmIntegrity(p, _gateOpts)); if (!m) break;
      const side = s < 0 ? m.R : m.L; if (side.elev <= 48) break;
      const fore = s < 0 ? b.rFore : b.lFore; if (!fore) break;
      arm.getWorldPosition(_uV1); fore.getWorldPosition(_uV2); _uV2.sub(_uV1).normalize();
      _gAx.set(_uV2.x, _uV2.y, _uV2.z).cross(_uV1.set(0, -1, 0)); if (_gAx.lengthSq() < 1e-6) break; _gAx.normalize();
      arm.parent.getWorldQuaternion(_gQp);
      _gQw.setFromAxisAngle(_gAx, 0.12); // swing the upper arm down in its own plane
      arm.quaternion.premultiply(_gQi.copy(_gQp).invert().multiply(_gQw).multiply(_gQp));
      arm.updateMatrixWorld(true); m0 = null;
    }
    if (!m0) m0 = measureArmIntegrity(p, _gateOpts);
    if (!m0) { _miFast = false; return; }
  }
  for (const s of [-1, 1]) {
    const arm = s < 0 ? b.rArm : b.lArm; if (!arm) continue;
    let moved = false;
    for (let i = 0; i < 12; i++) {
      const m = (i === 0 && m0) ? m0 : measureArmIntegrity(p, _gateOpts); if (!m) break;
      const side = s < 0 ? m.R : m.L;
      const crossBad = !m.crossAllowed && (side.crossed || (m.foreCross && Math.abs(side.lat) < 0.16));
      if (!side.through && !side.behind && !crossBad) break;
      arm.parent.getWorldQuaternion(_gQp);
      if ((side.through || crossBad) && !side.behind) { // inside core or front-crossed → abduct + yaw outward to own side
        if (side.through || side.elev < 60) {
          _gQw.setFromAxisAngle(_gAx.set(Math.sin(tfG), 0, Math.cos(tfG)), (s < 0 ? -1 : 1) * 0.14);
          arm.quaternion.premultiply(_gQi.copy(_gQp).invert().multiply(_gQw).multiply(_gQp));
          arm.updateMatrixWorld(true); arm.parent.getWorldQuaternion(_gQp);
        }
        const fSgn = side.fwd >= -0.02 ? 1 : -1;
        _gQw.setFromAxisAngle(_gAx.set(0, 1, 0), (s < 0 ? -1 : 1) * fSgn * (i < 5 ? 0.16 : 0.22));
      } else { // behind the back → swing forward about the body's right axis
        _gQw.setFromAxisAngle(_gAx.set(-Math.cos(tfG), 0, Math.sin(tfG)), 0.20);
      }
      arm.quaternion.premultiply(_gQi.copy(_gQp).invert().multiply(_gQw).multiply(_gQp));
      arm.updateMatrixWorld(true); moved = true;
    }
    if (moved) { m0 = null; if (p._sm) { for (const k of (s < 0 ? _SM_R : _SM_L)) if (p._sm[k] && b[k]) p._sm[k].copy(b[k].quaternion); } }
  }
  _miFast = false;
}
const _SM_R = ['rArm', 'rFore', 'rHand'], _SM_L = ['lArm', 'lFore', 'lHand'], _gateOpts = { elevMax: 999 };
let _miFast = false;
// World position straight from matrixWorld (valid while the gate runs: posePlayer refreshed the model's matrices and
// every gate rotation calls updateMatrixWorld(true) on the arm subtree). Avoids getWorldPosition's parent-chain walk.
function _wp(bone, out) { return _miFast ? out.setFromMatrixPosition(bone.matrixWorld) : bone.getWorldPosition(out); }
// hooper24 smoothing: inertialization-lite filter on the final upper-body locals. Owner switches
// (def→reb, loco→ready, catch→shot) used to swap arm poses in one frame; now every upper-body bone
// eases toward its new pose (half-life ≈ 45 ms, ≈ 25 ms during shots/dunks so timing stays crisp).
const _smQ0 = new THREE.Quaternion();
const SMOOTH_BONES = ['spine', 'spine2', 'neck', 'head', 'rArm', 'rFore', 'rHand', 'lArm', 'lFore', 'lHand'];
function smoothUpperBody(p, dt) {
  const b = p.bones; if (!b) return;
  const fast = p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop' || (p.poseT && p.poseT.block > 0.3);
  // hooper36: an owner hand-off out of a shot/dunk (→ miss/cheer/loco reaction) eases over ~0.25 s instead of 45 ms
  const outOfShot = (p._ownSwFrom === 'shoot' || p._ownSwFrom === 'dunk') && p._armOwner !== 'shoot' && p._armOwner !== 'dunk' && p._armOwner !== 'block'
    && ((typeof simTime === 'number' ? simTime : 0) - (p._ownSwT || -9)) < 0.28;
  const K = outOfShot ? 9 : (fast ? 24 : 11);
  const reactOut = (p._ownSwFrom === 'shoot' || p._ownSwFrom === 'dunk') && (p._armOwner === 'miss' || p._armOwner === 'cheer')
    && ((typeof simTime === 'number' ? simTime : 0) - (p._ownSwT || -9)) < 0.40;
  const outRate = reactOut ? 8 : 0;
  const a = (dt > 0 && dt < 0.25) ? 1 - Math.exp(-K * dt) : 1;
  const sm = p._sm || (p._sm = {});
  for (const k of SMOOTH_BONES) {
    const bone = b[k]; if (!bone) continue;
    const prev = sm[k];
    if (!prev) { sm[k] = bone.quaternion.clone(); continue; }
    if (outRate > 0) _smQ0.copy(prev);
    if (a < 1) bone.quaternion.copy(prev.slerp(bone.quaternion, a));
    // v3a: out of a shot into a miss/cheer reaction the arm target is ~150°+ away (follow-through → hands on hips);
    // the K=9 ease still moved 60–80° in one update. Cap the turn rate (≈8 rad/s) for the 0.4 s hand-off window.
    if (outRate > 0 && dt > 0) { const qa = 2 * Math.acos(Math.min(1, Math.abs(_smQ0.dot(bone.quaternion)))), mx = outRate * dt; if (qa > mx) { bone.quaternion.copy(_smQ0.slerp(bone.quaternion, mx / qa)); prev.copy(bone.quaternion); } }
    prev.copy(bone.quaternion);
  }
  if (a < 1) { (b.spine || b.hips).updateMatrixWorld(true); }
  // v2s: landing out of a layup / shot / dunk. The clip → loco hand-off popped hips + legs (animprobe layup>land 91°/frame,
  // hands 60 cm in one frame). Ease the lower body + hips from the last landed pose over ~0.24 s (inertial blend).
  if (dt > 0 && dt < 0.25) {
    const now = typeof simTime === 'number' ? simTime : 0;
    if (p._stPrevS !== p.state) { if (p._stPrevS === 'shoot' || p._stPrevS === 'dunk' || p._stPrevS === 'oop') p._landBlendT = now; p._stPrevS = p.state; }
    const lb = p._lb || (p._lb = {});
    const on = (now - (p._landBlendT == null ? -9 : p._landBlendT)) < 0.24 && p.y <= 0.001;
    const a2 = 1 - Math.exp(-13 * dt);
    for (const k of LAND_BONES) {
      const bone = b[k]; if (!bone) continue;
      const prev = lb[k];
      if (!prev) { lb[k] = bone.quaternion.clone(); continue; }
      if (on) bone.quaternion.copy(prev.slerp(bone.quaternion, a2));
      prev.copy(bone.quaternion);
    }
    if (b.hips) { const hp = lb._hp || (lb._hp = b.hips.position.clone()); if (on) b.hips.position.lerpVectors(hp, b.hips.position, a2); hp.copy(b.hips.position); }
    if (on) b.hips.updateMatrixWorld(true);
  }
}
const LAND_BONES = ['hips', 'spine', 'lUp', 'lLeg', 'rUp', 'rLeg'];
// hooper32: animation-driven locomotion support.
// GAIT holds per-clip stride data MEASURED from the clips at boot (not guessed): cycle length, steps, left-strike phase,
// authored ground speed (stance-foot speed relative to the hips) per metre of leg, and pelvis hover (clip hips are pinned).
const GAIT = { ready: false, clips: {} };
// v3s: Mixamo clips retargeted on HOOPER-TPOSE (hooper_mx2.glb). Retarget is done at load in world space
// (GA = GT·WT⁻¹·WA, local = parentGA⁻¹·GA), so the T-pose bind vs the A-pose rig doesn't bend the arms; the left
// dribble is a world-space mirror. Hips: XZ stripped (in place), height mapped by leg-length ratio.
const MX2 = { on: false, loco: false, drib: null, info: null };
function applyMx2(rig, mx, clips) {
  const T = THREE;
  rig.updateMatrixWorld(true); mx.scene.updateMatrixWorld(true);
  const A = {}, S = {};
  rig.traverse(o => { if (/^mixamorig/.test(o.name)) A[o.name] = o; });
  mx.scene.traverse(o => { if (/^mixamorig/.test(o.name)) S[o.name] = o; });
  const names = Object.keys(A).filter(n => S[n]);
  if (names.length < 20 || !A.mixamorigHips || !S.mixamorigHips) throw new Error('mx2 rig mismatch ' + names.length);
  const wq = o => o.getWorldQuaternion(new T.Quaternion()), wp = o => o.getWorldPosition(new T.Vector3());
  const WA = {}, WT = {};
  for (const n of names) { WA[n] = wq(A[n]); WT[n] = wq(S[n]); }
  const WAroot = wq(A.mixamorigHips.parent);
  const legLen = M => ['mixamorigLeftLeg', 'mixamorigLeftFoot'].reduce((a, k) => a + (M[k] ? M[k].position.length() * M[k].parent.getWorldScale(new T.Vector3()).y : 0), 0);
  const kL = legLen(A) / Math.max(0.1, legLen(S));
  const hA = wp(A.mixamorigHips), hT = wp(S.mixamorigHips);
  const partner = n => n.indexOf('Left') !== -1 ? n.replace('Left', 'Right') : (n.indexOf('Right') !== -1 ? n.replace('Right', 'Left') : n);
  const mixer = new T.AnimationMixer(mx.scene);
  const mirQ = q => new T.Quaternion(q.x, -q.y, -q.z, q.w);
  const bake = (clip, name, mirror, keep) => {
    const act = mixer.clipAction(clip); act.reset(); act.setEffectiveWeight(1); act.play();
    const n0 = clip.tracks.find(t => /Hips\.quaternion$/.test(t.name));
    const times = n0 ? Array.from(n0.times) : [0];
    const outQ = {}, outP = [];
    for (const n of names) outQ[n] = [];
    const G = {}, Gm = {};
    let handY = [];
    for (const t of times) {
      mixer.setTime(t); mx.scene.updateMatrixWorld(true);
      for (const n of names) G[n] = wq(S[n]).multiply(WT[n].clone().invert()); // body-part delta from bind
      for (const n of names) {
        const src = mirror ? partner(n) : n;
        const d = mirror ? mirQ(G[src] || G[n]) : G[n];
        Gm[n] = d.clone().multiply(WA[n]); // target world orientation
      }
      for (const n of names) {
        const par = A[n].parent, pn = par && par.name;
        const PW = (pn && Gm[pn]) ? Gm[pn] : WAroot;
        const L = PW.clone().invert().multiply(Gm[n]);
        outQ[n].push(L.x, L.y, L.z, L.w);
      }
      const hp = wp(S.mixamorigHips);
      const y = hA.y + (hp.y - hT.y) * kL;
      const v = A.mixamorigHips.parent.worldToLocal(new T.Vector3(hA.x, y, hA.z));
      outP.push(v.x, v.y, v.z);
      const rh = S[mirror ? 'mixamorigLeftHand' : 'mixamorigRightHand'];
      if (rh) handY.push(wp(rh).y);
    }
    act.stop(); mixer.uncacheAction(clip);
    const tr = [];
    for (const n of names) if (!keep || keep(n)) tr.push(new T.QuaternionKeyframeTrack(n + '.quaternion', times, outQ[n]));
    if (!keep || keep('mixamorigHips')) tr.push(new T.VectorKeyframeTrack('mixamorigHips.position', times, outP));
    const c = new T.AnimationClip(name, times[times.length - 1], tr);
    c._handY = handY; c._times = times;
    return c;
  };
  const src = {}; for (const c of mx.animations) src[c.name] = c;
  if (!src.mx_run || !src.mx_sprint || !src.mx_dribble) throw new Error('mx2 clips missing');
  const UP = /(Spine|Neck|Head|Shoulder|Arm|Hand)/;
  const newRun = bake(src.mx_run, 'run'), newSprint = bake(src.mx_sprint, 'sprint');
  const dR = bake(src.mx_dribble, 'dribble_upper', false, n => UP.test(n));
  const dL = bake(src.mx_dribble, 'dribble_l_upper', true, n => UP.test(n));
  // Stationary dribble = mocap upper body over the idle's first-frame legs (the Mixamo dribble squats at ~90° knee;
  // David wants the handler upright — v3q). Held legs = no loop pop; posePlayer adds the slight athletic bend.
  const legHold = (name, upper) => {
    const tr = upper.tracks.slice();
    if (clips.idle) for (const t of clips.idle.tracks) {
      if (UP.test(t.name.split('.')[0])) continue;
      if (!/\.(quaternion|position)$/.test(t.name)) continue;
      const k = t.getValueSize(), v0 = Array.from(t.values.slice(0, k));
      const Ctor = /quaternion$/.test(t.name) ? T.QuaternionKeyframeTrack : T.VectorKeyframeTrack;
      tr.push(new Ctor(t.name, [0, upper.duration], v0.concat(v0)));
    }
    return new T.AnimationClip(name, upper.duration, tr);
  };
  // Hand-lowest frames → bounce sync (first contact + period) for the ball/hand phase lock.
  const hy = dR._handY, ts = dR._times, mins = [];
  for (let i = 1; i < hy.length - 1; i++) if (hy[i] <= hy[i - 1] && hy[i] < hy[i + 1]) mins.push(ts[i]);
  const per = mins.length >= 2 ? (mins[mins.length - 1] - mins[0]) / (mins.length - 1) : 0.7;
  MX2.drib = { t0: mins.length ? mins[0] : 11 / 30, per };
  clips.run_old = clips.run; clips.sprint_old = clips.sprint; clips.dribble_old = clips.dribble; clips.dribble_l_old = clips.dribble_l;
  // Mixamo 'Running Forward Quickly' / 'Standard Sprint' run at ~60° knee, hips ~73% of standing (hip/H .39-.45 in game
  // vs .56) = the crouch David rejected. Default keeps the v3r run legs; ?mxrun=1 swaps them in for A/B.
  MX2.loco = typeof location !== 'undefined' && /[?&]mxrun=1/.test(location.search);
  if (MX2.loco) { clips.run = newRun; clips.sprint = newSprint; }
  clips.dribble_upper = dR; clips.dribble_l_upper = dL;
  clips.dribble = legHold('dribble', dR); clips.dribble_l = legHold('dribble_l', dL);
  const LOWER_RE = /(Hips|UpLeg|Leg|Foot|Toe)(\.|$)/;
  if (MX2.loco) for (const n of ['run', 'sprint']) clips[n + '_lower'] = new T.AnimationClip(n + '_lower', clips[n].duration, clips[n].tracks.filter(t => LOWER_RE.test(t.name)));
  MX2.on = true; MX2.info = { kL: +kL.toFixed(3), bones: names.length, drib: MX2.drib, run: +newRun.duration.toFixed(3), sprint: +newSprint.duration.toFixed(3), loco: MX2.loco };
  if (typeof window !== 'undefined') window.__mx2 = MX2.info;
}
// v3t: Anderson Rohr 'Mocap Pack 09: Basketball' (Rokoko skeleton, bones renamed to mixamorig* in Blender, trimmed to
// a 2-bounce right-hand loop + one R→L crossover). Retarget is world-space like applyMx2 but rest-corrected: the Rokoko
// bind is a T-pose and ours an A-pose, so each bone's delta is applied after a swing C that maps our rest bone direction
// onto the source's (plus a yaw R0 aligning the two hips). Upper body only — legs stay on our upright clips (v3q/v3r).
// v3v: anatomical arm clamp on baked local tracks (root cause of the warped arms: the source hands carry 60–130° of roll
// and 80–100° of wrist bend vs our bind, and our rig has no twist bones → candy-wrapper at the wrist / folded hands).
// Per frame: hand roll moves into the forearm (pronation lives there), forearm roll ≤ ±75°, hand roll ≤ ±20°,
// wrist bend ≤ 50°, elbow flex 0–150° (no hyperextension). Hand world direction is kept where the limits allow.
const ARMLIM = { foreTw: 75, handTw: 20, wrist: 50, elbow: 150 };
function armClampClip(clip, A) {
  const T = THREE, D = Math.PI / 180, st = { n: 0, hT: 0, wr: 0, fT: 0 };
  const tr = {}; for (const t of clip.tracks) tr[t.name] = t;
  const axisOf = b => { const c = b.children.find(o => /^mixamorig/.test(o.name)); return c && c.position.lengthSq() > 1e-10 ? c.position.clone().normalize() : new T.Vector3(0, 1, 0); };
  const split = (q, ax) => { // q = swing·twist about ax
    const p = new T.Vector3(q.x, q.y, q.z), d = ax.dot(p);
    const tw = new T.Quaternion(ax.x * d, ax.y * d, ax.z * d, q.w); if (tw.lengthSq() < 1e-12) tw.identity(); else tw.normalize();
    const sw = q.clone().multiply(tw.clone().invert());
    let a = 2 * Math.atan2(Math.sqrt(tw.x * tw.x + tw.y * tw.y + tw.z * tw.z), tw.w); if (a > Math.PI) a -= 2 * Math.PI;
    if (tw.x * ax.x + tw.y * ax.y + tw.z * ax.z < 0) a = -a;
    return { sw, a };
  };
  const angOf = q => 2 * Math.acos(Math.min(1, Math.abs(q.w)));
  for (const S of ['Left', 'Right']) {
    const nF = 'mixamorig' + S + 'ForeArm', nH = 'mixamorig' + S + 'Hand';
    const tF = tr[nF + '.quaternion'], tH = tr[nH + '.quaternion'];
    if (!tF || !tH || !A[nF] || !A[nH] || tF.times.length !== tH.times.length) continue;
    const bF = A[nF].quaternion.clone(), bH = A[nH].quaternion.clone(), bFi = bF.clone().invert(), bHi = bH.clone().invert();
    const axF = axisOf(A[nF]), axH = axisOf(A[nH]);
    const axHinF = axH.clone().applyQuaternion(bH), sgn = Math.sign(axHinF.dot(axF)) || 1;
    const vF = tF.values, vH = tH.values, qF = new T.Quaternion(), qH = new T.Quaternion();
    for (let i = 0; i < vF.length; i += 4) {
      qF.fromArray(vF, i); qH.fromArray(vH, i);
      // 1) hand roll → forearm roll (about the forearm axis), forearm roll clamped
      const h0 = split(bHi.clone().multiply(qH), axH);
      const f0 = split(bFi.clone().multiply(qF), axF);
      const soft = (x, L) => L * Math.tanh(x / L); // soft limits (no velocity kink at the limit)
      const want = f0.a + sgn * h0.a, fa = soft(want, ARMLIM.foreTw * D);
      const R = new T.Quaternion().setFromAxisAngle(axF, fa - f0.a);
      // elbow flex ≤ 150°: scale the forearm swing
      let fsw = f0.sw.clone(); const fsa = angOf(fsw);
      if (fsa > ARMLIM.elbow * D) fsw = new T.Quaternion().slerp(fsw, (ARMLIM.elbow * D) / fsa);
      const qF2 = bF.clone().multiply(fsw).multiply(new T.Quaternion().setFromAxisAngle(axF, fa));
      // keep the hand's world orientation: qF·qH = qF2·qH2
      const qH2 = qF2.clone().invert().multiply(qF).multiply(qH);
      const h1 = split(bHi.clone().multiply(qH2), axH);
      const ha = soft(h1.a, ARMLIM.handTw * D);
      let hsw = h1.sw; const hsa = angOf(hsw);
      if (hsa > 1e-4) { hsw = new T.Quaternion().slerp(hsw, soft(hsa, ARMLIM.wrist * D) / hsa); if (hsa > ARMLIM.wrist * D) st.wr++; }
      if (Math.abs(h0.a) > ARMLIM.handTw * D) st.hT++; if (Math.abs(want) > ARMLIM.foreTw * D) st.fT++;
      const qH3 = bH.clone().multiply(hsw).multiply(new T.Quaternion().setFromAxisAngle(axH, ha));
      if (qF2.dot(qF) < 0) qF2.set(-qF2.x, -qF2.y, -qF2.z, -qF2.w); if (qH3.dot(qH) < 0) qH3.set(-qH3.x, -qH3.y, -qH3.z, -qH3.w);
      qF2.toArray(vF, i); qH3.toArray(vH, i); st.n++;
      void R;
    }
    // re-hemisphere for smooth slerp
    for (const v of [vF, vH]) for (let i = 4; i < v.length; i += 4) if (v[i] * v[i - 4] + v[i + 1] * v[i - 3] + v[i + 2] * v[i - 2] + v[i + 3] * v[i - 1] < 0) for (let k = 0; k < 4; k++) v[i + k] = -v[i + k];
  }
  return st;
}
const BB = { on: false, drib: null, xo: null, shot: null, info: null };
function applyBb(rig, bb, clips) {
  const T = THREE;
  rig.updateMatrixWorld(true); bb.scene.updateMatrixWorld(true);
  const A = {}, S = {};
  rig.traverse(o => { if (/^mixamorig/.test(o.name)) A[o.name] = o; });
  bb.scene.traverse(o => { if (/^mixamorig/.test(o.name)) S[o.name] = o; });
  const names = Object.keys(A).filter(n => S[n]);
  if (names.length < 20 || !A.mixamorigHips || !S.mixamorigHips) throw new Error('bb rig mismatch ' + names.length);
  const wq = o => o.getWorldQuaternion(new T.Quaternion()), wp = o => o.getWorldPosition(new T.Vector3());
  const WA = {}, WS = {};
  for (const n of names) { WA[n] = wq(A[n]); WS[n] = wq(S[n]); }
  const WAroot = wq(A.mixamorigHips.parent);
  const hv = M => { const v = wp(M.mixamorigLeftUpLeg).sub(wp(M.mixamorigRightUpLeg)); v.y = 0; return v.normalize(); };
  const R0 = new T.Quaternion().setFromUnitVectors(hv(S), hv(A)), R0i = R0.clone().invert();
  const C = {};
  // v3u: prefer the centre-line child (Hips→Spine, Spine2→Neck). The first child was a shoulder/upleg, so the rest swing
  // C for the trunk came from a sideways bone = a bogus chest rotation (the hunch).
  const childOf = n => { const cs = A[n].children.filter(o => S[o.name] && names.indexOf(o.name) !== -1); const c = cs.find(o => !/Left|Right/.test(o.name)) || cs[0]; return c ? c.name : null; };
  for (const n of names) { // parents first (traverse order)
    const c = childOf(n);
    if (c) {
      const dA = wp(A[c]).sub(wp(A[n])), dS = wp(S[c]).sub(wp(S[n])).applyQuaternion(R0);
      C[n] = (dA.lengthSq() > 1e-10 && dS.lengthSq() > 1e-10) ? new T.Quaternion().setFromUnitVectors(dA.normalize(), dS.normalize()) : new T.Quaternion();
    } else { const pn = A[n].parent && A[n].parent.name; C[n] = (pn && C[pn]) ? C[pn].clone() : new T.Quaternion(); }
  }
  const partner = n => n.indexOf('Left') !== -1 ? n.replace('Left', 'Right') : (n.indexOf('Right') !== -1 ? n.replace('Right', 'Left') : n);
  const mirQ = q => new T.Quaternion(q.x, -q.y, -q.z, q.w);
  const UP = /(Spine|Neck|Head|Shoulder|Arm|Hand)/;
  const mixer = new T.AnimationMixer(bb.scene);
  // v3u posture: a constant back-rotation of the trunk (motion kept), spread up the spine (rig X = lateral axis);
  // descendants ride along so the arms stay chest-relative.
  const SPF = { mixamorigSpine: 0.5, mixamorigSpine1: 0.8 };
  const isUnder = (n, anc) => { for (let o = A[n]; o; o = o.parent) if (o.name === anc) return true; return false; };
  const kL = (() => { const L = M => ['mixamorigLeftLeg', 'mixamorigLeftFoot'].reduce((a, k) => a + (M[k] ? M[k].position.length() * M[k].parent.getWorldScale(new T.Vector3()).y : 0), 0); return L(A) / Math.max(0.1, L(S)); })();
  const hA = wp(A.mixamorigHips);
  // v4b: standing hips-above-feet of both skeletons, taken from their rest poses before anything is baked
  const FEET = ['mixamorigLeftFoot', 'mixamorigRightFoot', 'mixamorigLeftToeBase', 'mixamorigRightToeBase'];
  const footA = Math.min(...FEET.filter(k => A[k]).map(k => wp(A[k]).y));
  const standS = wp(S.mixamorigHips).y - Math.min(...FEET.filter(k => S[k]).map(k => wp(S[k]).y));
  const bake = (clip, name, mirror, loopFix, chestT, headT, full, yawAt) => {
    const act = mixer.clipAction(clip); act.reset(); act.setEffectiveWeight(1); act.play();
    const n0 = clip.tracks.find(t => /Hips\.quaternion$/.test(t.name));
    const times = n0 ? Array.from(n0.times) : [0];
    const keep = full ? names.slice() : names.filter(n => UP.test(n));
    const outQ = {}; for (const n of keep) outQ[n] = [];
    const G = {}, frames = [], hipY = [], footY = [];
    for (const t of times) {
      mixer.setTime(t); bb.scene.updateMatrixWorld(true);
      for (const n of names) G[n] = R0.clone().multiply(wq(S[n])).multiply(WS[n].clone().invert()).multiply(R0i);
      const Gm = {};
      for (const n of names) {
        const d = mirror ? mirQ(G[partner(n)] || G[n]) : G[n];
        const c = mirror ? mirQ(C[partner(n)] || C[n]) : C[n];
        Gm[n] = d.clone().multiply(c).multiply(WA[n]);
      }
      frames.push(Gm); hipY.push(wp(S.mixamorigHips).y);
      footY.push(Math.min(...['mixamorigLeftFoot', 'mixamorigRightFoot', 'mixamorigLeftToeBase', 'mixamorigRightToeBase'].filter(k => S[k]).map(k => wp(S[k]).y)));
    }
    if (full && false) { // v3v: off — the takes are now baked onto the dribble armature in Blender (v3u's 180° hips offset is gone)
      // v3u: these takes carry a constant hips offset vs the bind (~180° about Z) → cancel the hips delta at the
      // first (standing) frame, then the heading at release below. Every bone gets the same world pre-rotation.
      const Q0 = frames[0].mixamorigHips.clone().multiply(WA.mixamorigHips.clone().invert()).invert();
      for (const Gm of frames) for (const n of names) Gm[n].premultiply(Q0);
    }
    if (full && yawAt != null) { // remove the actor's heading every frame (curved layup approach; the game owns facing)
      const Y = new T.Vector3(0, 1, 0), WAhi = WA.mixamorigHips.clone().invert();
      let prev = null;
      for (const Gm of frames) {
        const fv = new T.Vector3(0, 0, 1).applyQuaternion(WAhi).applyQuaternion(Gm.mixamorigHips);
        let yaw = Math.atan2(fv.x, fv.z);
        if (prev != null) { while (yaw - prev > Math.PI) yaw -= 2 * Math.PI; while (yaw - prev < -Math.PI) yaw += 2 * Math.PI; }
        prev = yaw;
        const Ry = new T.Quaternion().setFromAxisAngle(Y, -yaw);
        for (const n of names) Gm[n].premultiply(Ry);
      }
    }
    // chestT = back-rotation of the upper trunk (rad), calibrated in game: hips→neck pitch drops ~0.55° per degree.
    const cP = chestT ? -chestT : 0, hP = 0;
    const X = new T.Vector3(1, 0, 0);
    const fr = {}; for (const n of names) {
      let f = SPF[n] != null ? SPF[n] : (isUnder(n, 'mixamorigSpine2') ? 1 : 0);
      let h = n === 'mixamorigHead' ? 1 : (n === 'mixamorigNeck' ? 0.5 : 0);
      fr[n] = (f || h) ? new T.Quaternion().setFromAxisAngle(X, -(cP * f + hP * h)) : null;
    }
    for (const Gm of frames) {
      if (cP || hP) for (const n of names) if (fr[n]) Gm[n].premultiply(fr[n]);
      for (const n of keep) {
        const pn = A[n].parent && A[n].parent.name;
        const L = ((pn && Gm[pn]) ? Gm[pn] : WAroot).clone().invert().multiply(Gm[n]);
        outQ[n].push(L.x, L.y, L.z, L.w);
      }
    }
    (BB.post || (BB.post = {}))[name] = { chestFixDeg: +(cP * 57.3).toFixed(1) };
    act.stop(); mixer.uncacheAction(clip);
    let posTr = null;
    if (full) { // v3v: hips height = source hips-above-lowest-foot, scaled by the standing hip ratio. Grounded frames keep the
      // feet on the floor (the gather crouch comes from the take); airborne frames add only leg tuck — the game owns the arc.
      // v4b: reference stance = the source skeleton's rest pose (it was the first frame of the first take, so a take that
      // starts crouched floated every planted foot), and scale = rig / source standing hips-above-feet (it was hA.y / stand,
      // which treats the ankle joints as if they were on the floor; they stand ~0.2 m up). Planted feet now stay planted.
      if (BB.stand == null) BB.stand = Math.max(0.3, standS);
      const kH = (hA.y - footA) / BB.stand, pv = [];
      for (let i = 0; i < times.length; i++) {
        const dy = Math.min(0.02, (hipY[i] - footY[i]) - BB.stand) * kH;
        const v = A.mixamorigHips.parent.worldToLocal(new T.Vector3(hA.x, hA.y + dy, hA.z)); pv.push(v.x, v.y, v.z);
      }
      posTr = new T.VectorKeyframeTrack('mixamorigHips.position', times, pv);
    }
    const tr = [], q0 = new T.Quaternion(), q1 = new T.Quaternion(), e = new T.Quaternion(), I = new T.Quaternion(), q = new T.Quaternion();
    const Tn = times[times.length - 1] || 1;
    for (const n of keep) {
      const v = outQ[n];
      for (let i = 4; i < v.length; i += 4) if (v[i] * v[i - 4] + v[i + 1] * v[i - 3] + v[i + 2] * v[i - 2] + v[i + 3] * v[i - 1] < 0) for (let k = 0; k < 4; k++) v[i + k] = -v[i + k];
      if (loopFix) { // spread the loop-seam error over the clip: q'(t) = q(t)·slerp(I, q(T)⁻¹q(0), t/T)
        q0.fromArray(v, 0); q1.fromArray(v, v.length - 4); e.copy(q1).invert().multiply(q0);
        for (let i = 0; i < times.length; i++) { q.fromArray(v, i * 4).multiply(I.identity().slerp(e, times[i] / Tn)); q.toArray(v, i * 4); }
      }
      tr.push(new T.QuaternionKeyframeTrack(n + '.quaternion', times, v));
    }
    if (posTr) tr.push(posTr);
    return new T.AnimationClip(name, Tn, tr);
  };
  const src = {}; for (const c of bb.animations) src[c.name] = c;
  if (!src.bb_drib || !src.bb_xo) throw new Error('bb clips missing');
  const CH = 40 / 57.3, HD = 0, CHX = 35 / 57.3; // v3u: Rohr upper body leans ~30° at the chest on our rig → back to ~12° (athletic), head rides up with it
  const dR = bake(src.bb_drib, 'dribble_upper', false, true, CH, HD), dL = bake(src.bb_drib, 'dribble_l_upper', true, true, CH, HD);
  const legHold = (name, upper) => {
    const tr = upper.tracks.slice();
    if (clips.idle) for (const t of clips.idle.tracks) {
      if (UP.test(t.name.split('.')[0]) || !/\.(quaternion|position)$/.test(t.name)) continue;
      const k = t.getValueSize(), v0 = Array.from(t.values.slice(0, k));
      const Ctor = /quaternion$/.test(t.name) ? T.QuaternionKeyframeTrack : T.VectorKeyframeTrack;
      tr.push(new Ctor(t.name, [0, upper.duration], v0.concat(v0)));
    }
    return new T.AnimationClip(name, upper.duration, tr);
  };
  clips.dribble_upper = dR; clips.dribble_l_upper = dL;
  clips.dribble = legHold('dribble', dR); clips.dribble_l = legHold('dribble_l', dL);
  clips.bb_xo = bake(src.bb_xo, 'bb_xo', false, false, CHX, HD);   // right hand → left hand
  clips.bb_xo_l = bake(src.bb_xo, 'bb_xo_l', true, false, CHX, HD); // left hand → right hand
  // v3u: Rohr jump shot (18 @5.70 s) + layup (16 @4.15 s), full body in place; events measured in Blender (tools/rohr_shot2.py)
  if (src.bb_jump && src.bb_lay) {
    clips.bb_jump = bake(src.bb_jump, 'bb_jump', false, false, null, null, true, 0.70);
    clips.bb_jump_l = bake(src.bb_jump, 'bb_jump_l', true, false, null, null, true, 0.70);
    clips.bb_lay = bake(src.bb_lay, 'bb_lay', false, false, null, null, true, 1.23);
    clips.bb_lay_l = bake(src.bb_lay, 'bb_lay_l', true, false, null, null, true, 1.23);
    if (src.bb_dunk) { // v3v: Rohr Slam Dunk 01 (1.70–3.20 s): dip .47, takeoff .67, hand at the rim .88, touchdown 1.20
      clips.bb_dunk = bake(src.bb_dunk, 'bb_dunk', false, false, null, null, true, 0.88);
      clips.bb_dunk_l = bake(src.bb_dunk, 'bb_dunk_l', true, false, null, null, true, 0.88);
      BB.dunk = { start: 0.0, take: 0.67, rim: 0.88, hold: 0.96, land: 1.20, dur: clips.bb_dunk.duration };
    }
    BB.shot = { jump: { start: 0.0, take: 0.47, rel: 0.70, land: 0.95, dur: clips.bb_jump.duration },
                lay: { start: 0.20, take: 0.88, rel: 1.23, land: 1.33, dur: clips.bb_lay.duration } };
  }
  // hand-lowest (= release) times measured in Blender on the source clip (tools: /tmp/rohr_export.py, NOTES v3t)
  BB.drib = { contacts: [0, 0.9, dR.duration] };
  BB.xo = { release: 0.2, catch: 0.5833, lrel: 1.1167, dur: clips.bb_xo.duration };
  // v3v: anatomical clamp on every arm clip we own (Rohr + Mixamo mx2 + the older mc_* set)
  const AC = {}; if (!/[?&]armfix=0/.test(typeof location !== 'undefined' ? location.search : '')) for (const k of Object.keys(clips)) if (clips[k] && clips[k].tracks && /^(bb_|mc_|dribble|run|sprint|walk|jog|idle|shoot|dunk|layup)/.test(k)) { const r = armClampClip(clips[k], A); if (r.n) AC[k] = r; }
  BB.armClamp = AC;
  BB.on = true; BB.info = { post: BB.post, armClamp: AC, bones: names.length, drib: +dR.duration.toFixed(3), xo: +clips.bb_xo.duration.toFixed(3) };
  if (typeof window !== 'undefined') window.__bb = BB.info;
}
// Dribble clip time for a ball phase: the hand's release (clip hand-minimum) lands on ph = hold (ball leaves the hand).
function bbDribTime(dribT, hold) {
  const c = BB.drib.contacts, n = c.length - 1, x = dribT - hold, k0 = Math.floor(x), f = x - k0, k = ((k0 % n) + n) % n;
  return c[k] + f * (c[k + 1] - c[k]);
}
// Crossover clip time for move progress u (ball: release u=.10, floor u=.37, catch u=.64; ends at mid-hold).
function bbXoTime(u) {
  const X = BB.xo, mid = (X.catch + X.lrel) / 2;
  if (u < 0.10) return X.release - 0.12 + (u / 0.10) * 0.12;
  if (u < 0.64) return X.release + ((u - 0.10) / 0.54) * (X.catch - X.release);
  return Math.min(X.dur - 1e-4, X.catch + ((Math.min(u, 1) - 0.64) / 0.36) * (mid - X.catch));
}

const _gq1 = new THREE.Quaternion(), _gq2 = new THREE.Quaternion(), _gq3 = new THREE.Quaternion(), _gfq = new THREE.Quaternion();
const _gH = new THREE.Vector3(), _gK = new THREE.Vector3(), _gA = new THREE.Vector3(), _gT = new THREE.Vector3(), _gU = new THREE.Vector3(), _gV = new THREE.Vector3(), _gN = new THREE.Vector3();
function legLenOf(p) {
  const b = p.bones; b.lUp.getWorldPosition(_gH); b.lLeg.getWorldPosition(_gK); b.lFoot.getWorldPosition(_gA);
  return _gH.distanceTo(_gK) + _gK.distanceTo(_gA);
}
// hooper36: the shared Mixamo run/sprint loops hold the knee at 33-110° (never straighter than ~33°: crouch run; the
// lockFeet pelvis drop then lowered the hips ~8 cm). Bake once per keyframe: knee flexion remapped monotonically
// [clip min..max] → [14°..peak] (NBA reference: contact/late swing 10-20°, stance ~35-45°, sprint swing peak ~100-110°),
// thigh re-aimed so the ankle keeps its clip xz (same stride and plant spots; the foot just reaches lower → the
// pelvis rises). Keyframe-level, so the curve stays as smooth as the clip and lockFeet/measureGait see one clip.
const KNEE_W = { st: 0.5, sw: 1.0, band: 0.30 };
function reshapeRunKnees(p) {
  const b = p.bones, H = new THREE.Vector3(), K = new THREE.Vector3(), A = new THREE.Vector3(), U = new THREE.Vector3(), V = new THREE.Vector3(), N = new THREE.Vector3(), Q = new THREE.Quaternion();
  const done = new Set(), out = {};
  const legs = { L: [b.lUp, b.lLeg, b.lFoot], R: [b.rUp, b.rLeg, b.rFoot] };
  for (const [n, lo, hi] of [['run', 20, 102], ['sprint', 20, 108]]) {
    const act = p.act[n]; if (!act) continue;
    const clip = act.getClip(), tr = {};
    for (const s of ['L', 'R']) for (const j of [0, 1]) tr[s + j] = clip.tracks.find(t => t.name === legs[s][j].name + '.quaternion');
    const T = tr.L0 && tr.L0.times; if (!T) continue;
    if (!['L0', 'L1', 'R0', 'R1'].every(k => tr[k] && tr[k].times.length === T.length && !done.has(tr[k].values))) continue;
    const NK = T.length, D = clip.duration;
    for (const k in p.act) { const a = p.act[k]; a.stop(); a.enabled = false; a.setEffectiveWeight(0); }
    act.reset(); act.enabled = true; act.setEffectiveWeight(1); act.timeScale = 1; act.play();
    const pose = i => { act.time = Math.min(T[i], D - 1e-4); p.mixer.update(0); p.model.updateMatrixWorld(true); };
    const knee = s => { const [up, mid, end] = legs[s]; up.getWorldPosition(H); mid.getWorldPosition(K); end.getWorldPosition(A); U.subVectors(K, H); V.subVectors(A, K); return U.angleTo(V); };
    let mn = 1e9, mx = -1e9;
    for (let i = 0; i < NK; i++) { pose(i); for (const s of ['L', 'R']) { const k = knee(s); mn = Math.min(mn, k); mx = Math.max(mx, k); } }
    const r0 = lo * Math.PI / 180, r1 = hi * Math.PI / 180;
    // hooper36 gait fix: phase-weighted reshape. Ankle height per key (per leg) → stance keys (foot low) keep more of the
    // clip's own knee/plant timing (KW_ST), swing keys get the full straighten/peak (KW_SW). Smooth in height → no pops.
    const KW = (typeof window !== 'undefined' && window.__kneeW) || KNEE_W;
    const ah = { L: [], R: [] }; const ahMin = { L: 1e9, R: 1e9 }, ahMax = { L: -1e9, R: -1e9 };
    for (let i = 0; i < NK; i++) { pose(i); for (const s of ['L', 'R']) { legs[s][2].getWorldPosition(A); ah[s].push(A.y); ahMin[s] = Math.min(ahMin[s], A.y); ahMax[s] = Math.max(ahMax[s], A.y); } }
    // phase mode: inside each stance run (ankle in the low band) the weight dips to KW.st at mid-stance and returns to 1 at
    // initial contact and push-off (knee straight at both ends; mid-stance keeps the clip's flexion so the foot stays planted).
    const pw = { L: null, R: null };
    if (KW.mode === 'phase') for (const s of ['L', 'R']) {
      const low = ah[s].map(y => (y - ahMin[s]) / Math.max(1e-4, ahMax[s] - ahMin[s]) < KW.band), w = new Array(NK).fill(KW.sw);
      let st0 = low.findIndex(v => !v); if (st0 < 0) st0 = 0;
      for (let c = 0; c < NK;) { const i0 = (st0 + c) % NK; if (!low[i0]) { c++; continue; } let L = 0; while (L < NK && low[(i0 + L) % NK]) L++; for (let j = 0; j < L; j++) { const e = Math.abs(2 * (j + 0.5) / L - 1); w[(i0 + j) % NK] = KW.st + (KW.sw - KW.st) * Math.pow(e, KW.pow || 1.5); } c += L; }
      pw[s] = w;
    }
    const kw = (s, i) => { if (pw[s]) return pw[s][i]; const u = (ah[s][i] - ahMin[s]) / Math.max(1e-4, ahMax[s] - ahMin[s]); const e = clamp(u / KW.band, 0, 1); return KW.st + (KW.sw - KW.st) * e * e * (3 - 2 * e); };
    const outQ = { L0: [], L1: [], R0: [], R1: [] };
    for (let i = 0; i < NK; i++) {
      pose(i);
      for (const s of ['L', 'R']) {
        const [up, mid, end] = legs[s];
        end.getWorldPosition(A); const ax = A.x, az = A.z;
        const cur = knee(s); N.crossVectors(U, V);
        if (N.lengthSq() > 1e-8 && mx - mn > 0.2) {
          N.normalize();
          const tgt = cur + (r0 + (cur - mn) * (r1 - r0) / (mx - mn) - cur) * kw(s, i);
          rotateBoneWorld(mid, Q.setFromAxisAngle(N, tgt - cur));
          up.getWorldPosition(H); end.getWorldPosition(K);
          const L = K.distanceTo(H), dx = ax - H.x, dz = az - H.z, hz2 = dx * dx + dz * dz;
          if (L * L - hz2 > 0.04) { U.subVectors(K, H).normalize(); V.set(dx, -Math.sqrt(L * L - hz2), dz).normalize(); rotateBoneWorld(up, Q.setFromUnitVectors(U, V)); }
        }
        outQ[s + '0'].push(up.quaternion.clone()); outQ[s + '1'].push(mid.quaternion.clone());
      }
    }
    for (const k of ['L0', 'L1', 'R0', 'R1']) {
      const vals = tr[k].values, q = outQ[k];
      for (let i = 0; i < NK; i++) { if (i > 0 && q[i].dot(q[i - 1]) < 0) q[i].set(-q[i].x, -q[i].y, -q[i].z, -q[i].w); vals[i * 4] = q[i].x; vals[i * 4 + 1] = q[i].y; vals[i * 4 + 2] = q[i].z; vals[i * 4 + 3] = q[i].w; }
      done.add(vals);
    }
    out[n] = { minDeg: +(mn * 180 / Math.PI).toFixed(1), maxDeg: +(mx * 180 / Math.PI).toFixed(1) };
  }
  for (const k in p.act) { const a = p.act[k]; a.stop(); a.enabled = false; a.setEffectiveWeight(0); }
  if (typeof window !== 'undefined') window.__kneeBake = out;
}
function measureGait(p) {
  if (GAIT.ready || !p.mixer || !p.bones || !p.bones.lUp) return;
  GAIT.ready = true;
  const save = {}; for (const k in p.act) { const a = p.act[k]; save[k] = { en: a.enabled, w: a.getEffectiveWeight(), t: a.time, ts: a.timeScale, run: a.isScheduled() }; } // v3u: was isRunning() = false at timeScale 0 → the measured (user) player's bounce-synced dribble clips were stopped for good (arms hung at bind pose)
  const sg = { gp: p.g.position.clone(), gr: p.g.rotation.y, pp: p.pivot.position.clone(), pr: p.pivot.rotation.clone() };
  p.g.position.set(0, 0, 0); p.g.rotation.set(0, 0, 0); p.pivot.position.set(0, 0, 0); p.pivot.rotation.set(0, 0, 0);
  const V = new THREE.Vector3(), H = new THREE.Vector3();
  let idleMin = null;
  const legL = (() => { p.model.updateMatrixWorld(true); return legLenOf(p); })();
  try { reshapeRunKnees(p); } catch (e) { if (typeof console !== 'undefined') console.warn('reshapeRunKnees', e); }
  for (const n of ['idle', 'walk', 'run', 'sprint', 'slide_l', 'slide_r']) {
    const A = p.act[n]; if (!A) continue;
    for (const k in p.act) { const a = p.act[k]; a.stop(); a.enabled = false; a.setEffectiveWeight(0); }
    A.reset(); A.enabled = true; A.setEffectiveWeight(1); A.timeScale = 1; A.play();
    const D = A.getClip().duration, N = 96, rows = [];
    for (let i = 0; i <= N; i++) {
      A.time = (i / N) * D; p.mixer.update(0); p.model.updateMatrixWorld(true);
      p.bones.hips.getWorldPosition(H);
      p.bones.lFoot.getWorldPosition(V); const l = [V.x - H.x, V.y, V.z - H.z];
      p.bones.rFoot.getWorldPosition(V); const r = [V.x - H.x, V.y, V.z - H.z];
      rows.push({ l, r });
    }
    const minY = Math.min(...rows.map(q => Math.min(q.l[1], q.r[1])));
    let dist = 0, tt = 0, lower = rows[0].l[1] < rows[0].r[1] ? 'L' : 'R', steps = 0, lStrike = -1;
    for (let i = 1; i <= N; i++) {
      const p0 = rows[i - 1], p1 = rows[i];
      for (const k of ['l', 'r']) if (p0[k][1] < minY + 0.03 && p1[k][1] < minY + 0.03) { dist += Math.hypot(p1[k][0] - p0[k][0], p1[k][2] - p0[k][2]); tt += D / N; }
      const d = p1.l[1] - p1.r[1];
      if (lower === 'R' && d < -0.01) { lower = 'L'; steps++; if (lStrike < 0) lStrike = i / N; } else if (lower === 'L' && d > 0.01) { lower = 'R'; steps++; }
    }
    const k = Math.max(1, Math.round(steps / 2));
    const v = tt > 0 ? dist / tt : 0;
    if (n === 'idle') idleMin = minY;
    // contact curves (foot-plant markup) per foot over the cycle phase u = (t / cyc) mod 1, from each foot's own floor
    const NB = 32, cL = new Float32Array(NB), cR = new Float32Array(NB), cn = new Float32Array(NB);
    const mL = Math.min(...rows.map(q => q.l[1])), mR = Math.min(...rows.map(q => q.r[1]));
    for (let i = 0; i < N; i++) { const u = (((i / N) * k) % 1), bi = Math.min(NB - 1, Math.floor(u * NB)); cL[bi] += rows[i].l[1] < mL + 0.035 ? 1 : 0; cR[bi] += rows[i].r[1] < mR + 0.035 ? 1 : 0; cn[bi]++; }
    for (let i = 0; i < NB; i++) { if (cn[i]) { cL[i] /= cn[i]; cR[i] /= cn[i]; } else { cL[i] = cL[(i + NB - 1) % NB]; cR[i] = cR[(i + NB - 1) % NB]; } }
    GAIT.clips[n] = { dur: D, k, cyc: D / k, off: lStrike < 0 ? 0 : ((lStrike * k) % 1), vPerLeg: v / legL, LPerLeg: (v * D / k) / legL, minY, cL, cR };
  }
  for (const n in GAIT.clips) GAIT.clips[n].hoverPerLeg = Math.max(0, GAIT.clips[n].minY - (idleMin == null ? GAIT.clips[n].minY : idleMin)) / legL;
  for (const k in p.act) { const a = p.act[k], q = save[k]; a.stop(); a.enabled = q.en; a.setEffectiveWeight(q.w); a.timeScale = q.ts; if (q.run) a.play(); a.time = q.t; }
  p.g.position.copy(sg.gp); p.g.rotation.y = sg.gr; p.pivot.position.copy(sg.pp); p.pivot.rotation.copy(sg.pr);
  p.mixer.update(0);
  if (typeof window !== 'undefined') window.__gait = GAIT;
}
// Ankle height above the shoe sole, measured once from the skinned shoe vertices (feet flat at boot).
function measureAnk(p) {
  let sum = 0, n = 0; const v = new THREE.Vector3(), A = new THREE.Vector3();
  p.model.updateMatrixWorld(true);
  p.model.traverse(o => {
    if (!o.isSkinnedMesh || !/Shoes_(L|R)/.test(o.name || '')) return;
    const foot = /_L/.test(o.name) ? p.bones.lFoot : p.bones.rFoot; foot.getWorldPosition(A);
    const g = o.geometry.attributes.position; let mn = 1e9;
    o.updateWorldMatrix(true, false); // v4a: POSE_SKIP
    for (let i = 0; i < g.count; i += 3) { o.getVertexPosition(i, v); o.localToWorld(v); if (v.y < mn) mn = v.y; }
    if (mn < 1e8) { sum += A.y - mn; n++; }
  });
  // Bind-pose ankle-above-sole on official-armature + MPFB mid-tops (was 0.228 on the old hooper).
  const fb = 0.199 * (p.model.scale.y || 1);
  const r = n ? sum / n : fb;
  return (r > 0.14 && r < 0.32) ? r : fb;
}
// Lowest shoe vertices expressed in the foot bone's local frame → per-frame sole height under any foot pitch/roll.
const _fAxH = new THREE.Vector3(), _fQrH = new THREE.Quaternion();
function measureSolePts(p) {
  const out = { L: [], R: [] }, v = new THREE.Vector3();
  p.model.updateMatrixWorld(true);
  p.model.traverse(o => {
    if (!o.isSkinnedMesh || !/Shoes_(L|R)/.test(o.name || '')) return;
    const side = /_L/.test(o.name) ? 'L' : 'R', foot = side === 'L' ? p.bones.lFoot : p.bones.rFoot;
    const g = o.geometry.attributes.position, arr = [];
    o.updateWorldMatrix(true, false); // v4a: POSE_SKIP
    for (let i = 0; i < g.count; i += 2) { o.getVertexPosition(i, v); o.localToWorld(v); arr.push([v.y, v.x, v.z]); }
    arr.sort((a, b) => a[0] - b[0]);
    // spread: lowest 400 → pick heel-to-toe extremes + middle so roll is captured with few points
    const low = arr.slice(0, Math.min(400, arr.length)); if (!low.length) return;
    foot.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(foot.matrixWorld).invert();
    const pts = low.map(a => new THREE.Vector3(a[1], a[0], a[2]).applyMatrix4(inv));
    const ax = ['x', 'y', 'z']; const pick = new Set();
    for (const k of ax) { let mn = 0, mx = 0; pts.forEach((q, i) => { if (q[k] < pts[mn][k]) mn = i; if (q[k] > pts[mx][k]) mx = i; }); pick.add(mn); pick.add(mx); }
    for (let i = 0; i < Math.min(6, pts.length); i++) pick.add(Math.floor(i * (pts.length - 1) / 5));
    out[side] = [...pick].map(i => pts[i]);
    // hooper34: toe pivot for heel-lift = how far the sole reaches forward of the ankle (horizontal, facing dir), measured.
    const fx = Math.sin(p.face || 0), fz = Math.cos(p.face || 0); foot.getWorldPosition(v);
    let toe = 0; for (const a of low) toe = Math.max(toe, (a[1] - v.x) * fx + (a[2] - v.z) * fz);
    out.toe = Math.max(out.toe || 0, toe);
  });
  return (out.L.length && out.R.length) ? out : null;
}
function soleMinY(foot, pts) {
  let mn = 1e9; const e = foot.matrixWorld.elements;
  for (const q of pts) { const y = e[1] * q.x + e[5] * q.y + e[9] * q.z + e[13]; if (y < mn) mn = y; }
  return mn;
}
// hooper36: run/sprint knee curve. The Mixamo run/sprint loops keep the knee bent 35-55 deg through contact and late
// swing (crouch run; lockFeet then dropped the pelvis ~8 cm to reach the floor). Reference NBA clips (MediaPipe):
// contact/late swing ~10-20 deg, stance peak ~40, extension at push-off, swing peak ~90-110 at a sprint.
// Per-leg phase comes from the clip contact curve (strike = cp rising through 0.5); knee flex is eased toward the
// reference curve in the thigh-shin plane. Stance knees are re-solved by lockFeet IK afterwards (higher pelvis).
const _gkU = new THREE.Vector3(), _gkV = new THREE.Vector3(), _gkN = new THREE.Vector3(), _gkH = new THREE.Vector3(), _gkK = new THREE.Vector3(), _gkA = new THREE.Vector3(), _gkQ = new THREE.Quaternion();
function kneeRef(u, sf, peak) {
  if (u < sf) { const v = u / sf; return v < 0.4 ? 16 + 24 * smooth01(v / 0.4) : 40 - 18 * smooth01((v - 0.4) / 0.6); }
  const v = (u - sf) / Math.max(0.05, 1 - sf);
  if (v < 0.45) return 22 + (peak - 22) * smooth01(v / 0.45);
  if (v < 0.86) return peak + (13 - peak) * smooth01((v - 0.45) / 0.41);
  return 13 + 3 * ((v - 0.86) / 0.14);
}
function gaitKnee(p, dt) {
  const b = p.bones; if (!b || !b.lUp || !b.lLeg || !b.lFoot || !p.act) return;
  const G = p._gk || (p._gk = { L: { s: 0.13, o: 0.43, cp: 1 }, R: { s: 0.63, o: 0.93, cp: 1 }, w: 0 });
  const ew = n => (p.act[n] ? p.act[n].getEffectiveWeight() : 0);
  const loco = ew('run') + ew('run_lower') + ew('sprint') + ew('sprint_lower');
  const sprintW = ew('sprint') + ew('sprint_lower');
  const sp = p._gs != null ? p._gs : Math.hypot(p.vel.x, p.vel.z);
  const ok = p.y < 0.02 && p.state !== 'shoot' && p.state !== 'dunk' && p.state !== 'oop' && !p.sliding && !p.backpedaling && !p._mcTurn;
  const want = ok ? clamp(loco, 0, 1) * clamp((sp - 2.2) / 1.2, 0, 1) : 0;
  G.w = damp(G.w, want, want > G.w ? 6 : 10, dt);
  const ph = p._gph || 0, cp = p._cp || { L: 1, R: 1 };
  for (const s of ['L', 'R']) {
    const g = G[s], c = cp[s];
    if (c >= 0.5 && g.cp < 0.5) g.s = ph; else if (c < 0.5 && g.cp >= 0.5) g.o = ph;
    g.cp = c;
  }
  if (G.w < 0.01) return;
  const peak = 92 + 16 * clamp(sprintW / Math.max(0.05, loco), 0, 1) * clamp((sp - 4.0) / 2.0, 0, 1);
  p.model.updateMatrixWorld(true);
  for (const s of ['L', 'R']) {
    const g = G[s], up = s === 'L' ? b.lUp : b.rUp, mid = s === 'L' ? b.lLeg : b.rLeg, end = s === 'L' ? b.lFoot : b.rFoot;
    if (!up || !mid || !end) continue;
    // swing legs only (stance belongs to the clip + lockFeet IK); eased in after release so there is no knee pop
    const ftm = p._ft && p._ft[s] ? p._ft[s].m : 'free';
    const swingWant = (ftm === 'free' && cp[s] < 0.5 && !(p._ft[s] && p._ft[s].rel && p._ft[s].rel.t < 0.12)) ? 1 : 0;
    g.w2 = g.w2 == null ? 0 : (swingWant ? damp(g.w2, 1, 16, dt) : (ftm === 'lock' ? 0 : damp(g.w2, 0, 20, dt)));
    const ww = G.w * g.w2; if (ww < 0.01) continue;
    const sfRaw = (((g.o - g.s) % 1) + 1) % 1;
    g.sf = g.sf == null ? 0.3 : damp(g.sf, clamp(sfRaw, 0.15, 0.45), 4, dt);
    const u = (((ph - g.s) % 1) + 1) % 1;
    up.getWorldPosition(_gkH); mid.getWorldPosition(_gkK); end.getWorldPosition(_gkA);
    _gkU.subVectors(_gkK, _gkH); _gkV.subVectors(_gkA, _gkK);
    const cur = _gkU.angleTo(_gkV);
    _gkN.crossVectors(_gkU, _gkV);
    if (_gkN.lengthSq() < 1e-6 * _gkU.lengthSq() * _gkV.lengthSq()) continue;
    _gkN.normalize();
    let tgt = kneeRef(u, g.sf, peak) * Math.PI / 180;
    // early swing: only add flexion (the clip's own fast heel recovery keeps the toe off the floor), capped near peak
    if (u >= g.sf && (u - g.sf) / Math.max(0.05, 1 - g.sf) < 0.5) tgt = Math.min(Math.max(tgt, cur), (peak + 12) * Math.PI / 180);
    const d = (tgt - cur) * ww;
    if (Math.abs(d) < 1e-4) continue;
    rotateBoneWorld(mid, _gkQ.setFromAxisAngle(_gkN, d));
    // keep the ankle over the same floor spot (stride / foot lock unchanged): swing the thigh so the ankle's xz
    // matches the clip's; only the height changes (a straighter leg reaches lower instead of further ahead).
    end.getWorldPosition(_gkK);
    const L = _gkK.distanceTo(_gkH), dx = _gkA.x - _gkH.x, dz = _gkA.z - _gkH.z, hz2 = dx * dx + dz * dz;
    if (L * L - hz2 < 0.04) continue;
    _gkU.subVectors(_gkK, _gkH).normalize();
    _gkV.set(dx, -Math.sqrt(L * L - hz2), dz).normalize();
    rotateBoneWorld(up, _gkQ.setFromUnitVectors(_gkU, _gkV));
  }
}
function rotateBoneWorld(bone, q) {
  bone.getWorldQuaternion(_gq1); bone.parent.getWorldQuaternion(_gq2);
  _gq1.premultiply(q); bone.quaternion.copy(_gq2.invert().multiply(_gq1)); bone.updateMatrixWorld(true);
}
// Analytic two-bone IK (thigh/shin), knee stays in the animated bend plane; the foot keeps its animated world rotation.
function ikLeg(p, up, mid, end, T, ft) {
  end.getWorldQuaternion(_gfq);
  up.getWorldPosition(_gH); mid.getWorldPosition(_gK); end.getWorldPosition(_gA);
  const a = _gH.distanceTo(_gK), b = _gK.distanceTo(_gA);
  { const LU = p._ft && p._ft.landU; if (LU != null && LU < 1) { const e = smooth01(LU); T.set(lerp(_gA.x, T.x, e), lerp(_gA.y, T.y, e), lerp(_gA.z, T.z, e)); } }
  // hooper36: never snap the knee fully locked (~13° floor): an out-of-reach step target used to pop the knee to 5°
  const c = clamp(_gH.distanceTo(T), Math.abs(a - b) + 1e-3, (a + b) * 0.993);
  _gU.subVectors(_gH, _gK); _gV.subVectors(_gA, _gK);
  _gN.crossVectors(_gU, _gV);
  if (_gN.lengthSq() < 1e-8 * _gU.lengthSq() * _gV.lengthSq()) { if (ft.n) _gN.copy(ft.n); else { _gN.set(1, 0, 0).applyQuaternion(mid.getWorldQuaternion(_gq3)); } }
  _gN.normalize(); ft.n = (ft.n || new THREE.Vector3()).copy(_gN);
  const cur = _gU.angleTo(_gV), want = Math.acos(clamp((a * a + b * b - c * c) / (2 * a * b), -1, 1));
  if (Math.abs(want - cur) > 1e-4) rotateBoneWorld(mid, _gq3.setFromAxisAngle(_gN, want - cur));
  end.getWorldPosition(_gA);
  _gU.subVectors(_gA, _gH).normalize(); _gV.subVectors(T, _gH).normalize();
  rotateBoneWorld(up, _gq3.setFromUnitVectors(_gU, _gV));
  mid.getWorldQuaternion(_gq2); end.quaternion.copy(_gq2.invert().multiply(_gfq)); end.updateMatrixWorld(true);
  return a + b;
}
// Stance/step foot planner: a planted foot is pinned in world space (IK); it only moves by lifting (clip swing) or a
// procedural step (idle drift, turn in place, pushes, slide mismatch). Pelvis drops for clip hover / reach.
function lockFeet(p, dt) {
  const b = p.bones; if (!b || !b.lUp || !b.lLeg) return;
  for (const k of ['lFoot', 'rFoot']) if (b[k] && p._footBind && p._footBind[k]) b[k].position.copy(p._footBind[k]);
  if (!GAIT.ready) measureGait(p);
  const dtt = clamp(dt || 1 / 60, 1 / 240, 0.06);
  if (!p._ft) p._ft = { L: { m: 'free' }, R: { m: 'free' }, pel: 0, reach: 0, both: 0, rx: p.pos.x, rz: p.pos.z };
  const F = p._ft;
  const rootSp = Math.hypot(p.pos.x - F.rx, p.pos.z - F.rz) / dtt; F.rx = p.pos.x; F.rz = p.pos.z;
  const air = p.y > 0.02;
  // hooper36: landing blend — the foot IK eases in over ~0.1 s after a jump (was a one-frame tucked→planted leg snap)
  if (air) F.landU = 0; else if (F.landU != null && F.landU < 1) F.landU = Math.min(1, F.landU + dtt / 0.10);
  // ankle-above-sole: provisional at load, re-measured once the player stands in idle (feet flat in the clip)
  if (!p._ank) { p._ank = measureAnk(p); p._sole = measureSolePts(p); }
  if (!p._ankOk && !air && rootSp < 0.05 && p.act && p.act.idle && p.act.idle.getEffectiveWeight() > 0.7) { p.model.updateMatrixWorld(true); p._ank = measureAnk(p); p._sole = measureSolePts(p) || p._sole; p._ankOk = true; }
  const ank = p._ank;
  // Pelvis: clip hover (measured) + whatever the planted legs need to reach the floor.
  const legL = p._legL || (p._legL = (() => { p.model.updateMatrixWorld(true); return legLenOf(p); })());
  // heel-lift handles over-reach, so the extra reach drop stays small (big values = crouch-running)
  // F.lvl = the clip's own stance level (raw sole height before our pelvis drop), tracked as a running minimum of
  // both soles (fast down, slow up). Robust to clip hover, crouch pivots and procedural knee bends alike.
  const pelWant = air ? 0 : clamp(Math.max(0, F.lvl == null ? (p._hoverDrop || 0) : F.lvl) + Math.min(F.reach, 0.03), 0, 0.16);
  F.pel = damp(F.pel, pelWant, pelWant > F.pel ? 16 : 10, dtt);
  const hips = b.hips;
  if (hips && hips.parent) {
    // Mixer rewrites hips.position each update when a hips track is active; otherwise undo last frame's offset.
    if (F.hipSet != null && Math.abs(hips.position.y - F.hipSet.y) < 1e-7 && Math.abs(hips.position.x - F.hipSet.x) < 1e-7) hips.position.copy(F.hipBase);
    F.hipBase = (F.hipBase || new THREE.Vector3()).copy(hips.position);
    p.model.updateMatrixWorld(true);
    hips.getWorldPosition(_gT); _gU.copy(_gT); _gU.y -= F.pel;
    hips.parent.worldToLocal(_gT); hips.parent.worldToLocal(_gU);
    hips.position.add(_gU.sub(_gT));
    F.hipSet = (F.hipSet || new THREE.Vector3()).copy(hips.position);
  }
  p.model.updateMatrixWorld(true);
  if (air || p.state === 'dunk' || p.state === 'oop') { F.L.m = 'free'; F.R.m = 'free'; F.reach = 0; F.both = 0; return; }
  const legs = { L: [b.lUp, b.lLeg, b.lFoot], R: [b.rUp, b.rLeg, b.rFoot] };
  const A = {}, sole = {}, aV = {}, sOff = {};
  for (const s of ['L', 'R']) {
    legs[s][2].getWorldPosition(_gA); A[s] = _gA.clone();
    // sOff = ankle height at which the real shoe sole touches the floor for the clip's current foot rotation
    sOff[s] = p._sole ? clamp(A[s].y - soleMinY(legs[s][2], p._sole[s]), 0.04, 0.34) : ank; sole[s] = A[s].y - sOff[s];
    const f = F[s]; f.vx = f.px == null ? 0 : (A[s].x - f.px) / dtt; f.vz = f.px == null ? 0 : (A[s].z - f.pz) / dtt; aV[s] = Math.hypot(f.vx, f.vz); f.px = A[s].x; f.pz = A[s].z;
    if (f.m !== 'free' && f.lx != null && Math.hypot(f.lx - A[s].x, f.lz - A[s].z) > 1.2) f.m = 'free'; // teleport / reset
  }
  const bothLocked = F.L.m === 'lock' && F.R.m === 'lock';
  F.both = bothLocked && rootSp > 0.22 ? F.both + dtt : 0;
  const slack = p.sliding ? 0.12 : (p._transTurn ? 0.28 : (rootSp < 0.55 ? 0.22 : lerp(0.10, 0.15, clamp(rootSp / 2.5, 0, 1))));
  { const raw = Math.min(sole.L, sole.R) + F.pel; F.lvl = F.lvl == null ? raw : (raw < F.lvl ? damp(F.lvl, raw, 30, dtt) : damp(F.lvl, raw, rootSp < 1.8 ? 9 : 2.5, dtt)); }
  const lowered = F.pel - F.lvl; // soleRel = sole + lowered = raw sole above the stance level
  // Stride feedback: the clip's stance foot must be still in the world. Its velocity along travel tells how far the
  // shown stride (crouch, blends, procedural bends) is from the measured one → per-player multiplier used for cadence.
  { const vs = Math.hypot(p.vel.x, p.vel.z), st = (sole.L < sole.R) ? 'L' : 'R', so = Math.min(sole.L, sole.R) + lowered;
    if (vs > 0.45 && so < 0.04 && F[st].px != null && F[st].m === 'lock' && (!p._cp || p._cp[st] > 0.6)) {
      const vf = (F[st].vx * p.vel.x + F[st].vz * p.vel.z) / vs, key = p.sliding ? 'kS' : 'kA';
      const cur = F[key] || 1, want = clamp(cur * (vs - vf) / vs, 0.55, 1.7);
      F[key] = damp(cur, want, 2.5, dtt);
    } }
  let reach = 0;
  for (const s of ['L', 'R']) {
    const f = F[s], o = F[s === 'L' ? 'R' : 'L'], a = A[s];
    // swing ≈ 2× root speed in world, a stance foot ≈ 0 → speed separates them even when a crouch sinks the clip
    const soleRel = sole[s] + lowered;
    // clip contact curves decide stance vs swing (world foot speed is polluted by root yaw: turning orbits the feet)
    const cp = p._cp ? p._cp[s] : (aV[s] > 0.9 + 0.55 * rootSp ? 0 : 1);
    const swingAnim = cp < 0.35;
    const stanceAnim = cp > 0.5 && soleRel < 0.08;
    const lifted = (swingAnim && soleRel > 0.015) || soleRel > 0.12;
    const ankS = sOff[s];
    // free foot: authored height above its stance level, never through the floor.
    // Do not force a 4.5 cm swing clearance — that put both shoes in the air at walk/jog (floatSlow).
    // Only lift a swing foot if the other is already planted, and only at run speed, under the 3 cm contact test.
    const oRel = ((s === 'L' ? sole.R : sole.L) + lowered);
    const otherPlanted = o.m === 'lock' || oRel < 0.028;
    let tx = a.x, ty = Math.max(a.y, ankS + clamp(soleRel, 0, 0.06)), tz = a.z, ik = Math.abs(ty - a.y) > 0.002;
    { // swing toe clearance scales with the measured toe reach (2.2 cm was tuned on the old 0.172 m reach): same toe pitch margin
      const clr = 0.022 * clamp((p._sole && p._sole.toe > 0.10 ? p._sole.toe : 0.172) / 0.172, 1, 1.6);
      if (f.m === 'free' && swingAnim && otherPlanted && rootSp > 2.2 && soleRel < clr + 0.003) { ty = ankS + clr; ik = true; } }
    if (rootSp < 0.35) { ty = ankS - 0.010; ik = Math.abs(ty - a.y) > 0.002; }
    if (f.m === 'free') {
      if (f.rel && f.rel.t < 0.12) { f.rel.t += dtt; const u = smooth01(f.rel.t / 0.12); tx = lerp(f.rel.x, a.x, u); tz = lerp(f.rel.z, a.z, u); ik = true; }
      if (stanceAnim) { f.m = 'lock'; f.lx = tx; f.lz = tz; f.rel = null; }
    }
    if (f.m === 'lock') {
      const err = Math.hypot(f.lx - a.x, f.lz - a.z);
      legs[s][0].getWorldPosition(_gH);
      const need = Math.hypot(f.lx - _gH.x, ankS - _gH.y, f.lz - _gH.z);
      const over = need - legL * 0.985, Lmax = legL * 0.985, hzD = Math.hypot(f.lx - _gH.x, f.lz - _gH.z);
      // push-off: an over-reached support leg lifts its heel (ankle rises, toe stays) instead of dragging the foot
      const rise = over <= 0 ? 0 : (hzD < Lmax ? Math.max(0, _gH.y - Math.sqrt(Lmax * Lmax - hzD * hzD) - ankS) : 1);
      f.rise = 0;
      // toe-off: tiny mismatch → short blend; otherwise lift into a real step (never drag the shoe along the floor)
      if (lifted && err < 0.035) { f.m = 'free'; f.rel = { x: f.lx, z: f.lz, t: 0 }; tx = f.lx; tz = f.lz; ty = Math.max(a.y, ankS + clamp(soleRel, 0, 0.06)); ik = true; }
      else if (lifted && o.m !== 'step') { f.m = 'step'; f.fx = f.lx; f.fz = f.lz; f.t = 0; f.T = clamp(0.12 + err * 0.4, 0.12, 0.24); F.both = 0; f.gx = null; }
      else if (rise > 0.11 || err > 0.30 || o.m !== 'step' && (err > slack || rise > 0.06 || (F.both > 0.10 && err >= Math.hypot(o.lx - A[o === F.L ? 'L' : 'R'].x, o.lz - A[o === F.L ? 'L' : 'R'].z) && err > 0.02))) {
        f.m = 'step'; f.fx = f.lx; f.fz = f.lz; f.t = 0; f.T = clamp(0.15 + err * 0.5, 0.15, 0.28); F.both = 0; f.gx = null;
      } else { tx = f.lx; tz = f.lz; ty = ankS + rise - (rise > 0.004 ? 0 : 0.010); f.rise = rise; ik = true; reach = Math.max(reach, over); }
    }
    if (f.m === 'step') {
      f.t += dtt; const u = clamp(f.t / f.T, 0, 1), uh = clamp(u / 0.8, 0, 1), e = smooth01(uh);
      // lead the target with the root velocity so the planted spot lands under the body, not behind it
      const lead = (f.T - f.t) * 0.6;
      // horizontal travel finishes at 80% of the step; the landing spot is then frozen → vertical set-down, no skid
      if (uh < 1 || f.gx == null) { f.gx = a.x + p.vel.x * lead; f.gz = a.z + p.vel.z * lead; }
      tx = lerp(f.fx, f.gx, e); tz = lerp(f.fz, f.gz, e);
      // v3b: a walking re-step lifted the shoe 7.5 cm on a steep sqrt(sin) arc (marching; both soles off the floor most of
      // the step). At walk pace the arc is lower and rounder (≈4 cm, sin profile: low on the way out and on the set-down).
      { const wv = smooth01(clamp((Math.hypot(p.vel.x, p.vel.z) - 0.9) / 1.6, 0, 1)), sn = Math.sin(Math.PI * u);
        ty = Math.max(a.y, ankS + lerp(0.040, 0.075, wv) * Math.pow(sn, lerp(1, 0.5, wv))); } ik = true;
      // land only if the clip is in stance; mid-swing hand the foot back to the clip (it plants at its own strike)
      if (u >= 1) { if (stanceAnim) { f.m = 'lock'; f.lx = tx; f.lz = tz; } else { f.m = 'free'; f.rel = null; } f.gx = null; }
    }
    if (ik) {
      _gT.set(tx, ty, tz); ikLeg(p, legs[s][0], legs[s][1], legs[s][2], _gT, f);
      if (f.m === 'lock' && f.rise > 0.004) { // toe-down pitch matching the heel lift (pivot on the ball of the foot)
        const fx = Math.sin(p.face), fz = Math.cos(p.face);
        _fAxH.set(fz, 0, -fx); _fQrH.setFromAxisAngle(_fAxH, Math.asin(clamp(f.rise / ((p._sole && p._sole.toe > 0.10 && p._sole.toe < 0.32) ? p._sole.toe : 0.20), 0, 0.85))); // pivot = measured toe reach
        rotateBoneWorld(legs[s][2], _fQrH);
      }
    }
  }
  F.reach = damp(F.reach, clamp(reach, 0, 0.18), 12, dtt);
  // Idle: both shoes down and locked. Walk: if both soles would hover, pull only the lower foot down
  // in Y (keep lock xz, do not retarget a free foot's xz — that caused skate).
  // trans-180 / planted cuts: always pull the plant foot to the floor (the speed
  // gate used to leave both shoes hovering mid-turn).
  if (!air && p._mcTurn) {
    p.model.updateMatrixWorld(true);
    const yL = p._sole ? soleMinY(legs.L[2], p._sole.L) : (A.L.y - sOff.L);
    const yR = p._sole ? soleMinY(legs.R[2], p._sole.R) : (A.R.y - sOff.R);
    if (!p._mcPlant) p._mcPlant = (yL <= yR ? 'L' : 'R');
    const plant = p._mcPlant;
    const go = (p._mcTurnProg || 0) >= 0.55;
    const drop = (side, lock) => {
      const f = F[side];
      const tx = (f.m === 'lock' && f.lx != null) ? f.lx : A[side].x;
      const tz = (f.m === 'lock' && f.lz != null) ? f.lz : A[side].z;
      _gT.set(tx, sOff[side] - 0.032, tz);
      ikLeg(p, legs[side][0], legs[side][1], legs[side][2], _gT, f);
      if (lock) { f.m = 'lock'; f.lx = tx; f.lz = tz; }
    };
    const yP = plant === 'L' ? yL : yR;
    if (yP > 0.008) drop(plant, true);
    if (go) {
      const sw = plant === 'L' ? 'R' : 'L';
      if (F[sw].m === 'lock') F[sw].m = 'free';
    } else {
      const yS = plant === 'L' ? yR : yL;
      if (yS > 0.018) drop(plant === 'L' ? 'R' : 'L', true);
    }
  } else if (!air && rootSp < 1.70) {
    p.model.updateMatrixWorld(true);
    const yL = p._sole ? soleMinY(legs.L[2], p._sole.L) : (A.L.y - sOff.L);
    const yR = p._sole ? soleMinY(legs.R[2], p._sole.R) : (A.R.y - sOff.R);
    const dropY = (s, lockXz) => {
      const f = F[s];
      const tx = (f.m === 'lock' && f.lx != null) ? f.lx : A[s].x;
      const tz = (f.m === 'lock' && f.lz != null) ? f.lz : A[s].z;
      _gT.set(tx, sOff[s] - 0.010, tz);
      ikLeg(p, legs[s][0], legs[s][1], legs[s][2], _gT, f);
      if (lockXz && f.m === 'free') { f.m = 'lock'; f.lx = tx; f.lz = tz; }
    };
    if (rootSp < 0.35) {
      if (yL > 0.022) dropY('L', true);
      if (yR > 0.022) dropY('R', true);
    } else if (Math.min(yL, yR) >= 0.022) {
      // Walk/jog: never leave both shoes in the air (flight belongs to the run clip only).
      dropY(yL <= yR ? 'L' : 'R', rootSp < 1.35);
      p.model.updateMatrixWorld(true);
      const yL2 = p._sole ? soleMinY(legs.L[2], p._sole.L) : (A.L.y - sOff.L);
      const yR2 = p._sole ? soleMinY(legs.R[2], p._sole.R) : (A.R.y - sOff.R);
      if (Math.min(yL2, yR2) >= 0.022) dropY(yL2 <= yR2 ? 'R' : 'L', false);
    }
  }
}
function setActW(p, name, w, dt, k) {
  const a = p.act[name];
  if (!a) return;
  const ew = a.getEffectiveWeight();
  const cur = clamp(Number.isFinite(a.weight) ? a.weight : (Number.isFinite(ew) ? ew : 0), 0, 1);
  // v4a PERF: a clip fading to 0 used to stay enabled forever at ~1e-6 weight (every clip of every player was evaluated each
  // frame: slerps + ~20 MB/s of garbage). Below 0.003 on the way out it is disabled (zero weight, interpolants skipped).
  const nw = clamp(damp(cur, w, k || 5, dt), 0, 1);
  if (w <= 0 && nw < 0.003) { if (a.enabled || a.weight !== 0) { a.enabled = true; a.setEffectiveWeight(0); a.enabled = false; } return; }
  a.enabled = true;
  a.setEffectiveWeight(nw);
}
function locoStridePhase(p) {
  let best = null, bw = 0;
  for (const n of ['mc_walk', 'mc_jog', 'mc_run', 'mc_run_fast', 'walk', 'run', 'sprint', 'walk_lower', 'run_lower', 'sprint_lower']) {
    const a = p.act[n]; if (!a) continue;
    const w = Number.isFinite(a.weight) ? a.weight : a.getEffectiveWeight();
    if (w > bw) { bw = w; best = a; }
  }
  if (!best || bw < 0.05) return 0;
  const d = best.getClip().duration;
  return d > 1e-4 ? (((best.time / d) % 1) + 1) % 1 : 0;
}
function syncLocoPhase(p, names, dt) {
  let leader = null, lw = 0;
  for (const n of names) {
    const a = p.act[n]; if (!a) continue;
    const w = a.getEffectiveWeight();
    if (w > lw) { lw = w; leader = a; }
  }
  if (!leader || lw < 0.12) return;
  const ld = leader.getClip().duration; if (ld < 1e-4) return;
  const phase = (((leader.time / ld) % 1) + 1) % 1;
  for (const n of names) {
    const a = p.act[n]; if (!a || a === leader) continue;
    const w = a.getEffectiveWeight(); if (w < 0.04) continue;
    const d = a.getClip().duration; if (d < 1e-4) continue;
    const cur = (((a.time / d) % 1) + 1) % 1;
    let err = phase - cur; if (err > 0.5) err -= 1; if (err < -0.5) err += 1;
    a.time = (a.time + err * d * (1 - Math.exp(-14 * dt)) + d) % d;
  }
}
function locoWeight(sp, lo, peak, hi) {
  if (sp <= lo || sp >= hi) return 0;
  return sp < peak ? (sp - lo) / Math.max(1e-4, peak - lo) : (hi - sp) / Math.max(1e-4, hi - peak);
}

// Start offsets into long CMU takes so the first second is the actual move, not the walk-up.
// Times from hip-Y peaks (shots) and hip-yaw windows (turns) in hooper_mocap.glb.
const MC_CLIP_START = {
  mc_jump_shot: 2.90, // crouch 3.03s, apex 3.43s
  mc_layup: 2.80,     // crouch 2.93s, apex 3.43s
  mc_shoot: 3.70,     // apex 4.17s
  mc_turn_180: 3.05,  // heading starts ~3.03, plant just before
  mc_walk_90_l: 2.10,
  mc_walk_90_r: 1.65,
  mc_start_run: 1.05, // first step ~1.10s (skip the T-pose / idle hold)
  mc_start_jog: 0.60,
  mc_drive_start: 0.25,
  mc_dunk_tomahawk: 3.20,
  mc_dunk_windmill: 0.70,
  mc_dunk_360: 2.10,
  mc_dunk_twohand: 2.80
};
const MC_CLIP_RATE = {
  mc_dunk_tomahawk: 1.55,
  mc_dunk_windmill: 1.30,
  mc_dunk_360: 2.35,
  mc_dunk_twohand: 1.50,
  // 2K / real-NBA windows (2k-tune-before-after.md): 0.6s to jog, 0.9s to sprint,
  // stop in speed/0.4s with a 2-3 step slide, trans-180 ~0.8s including the plant.
  mc_start_run: 1.00,   // skip walk-up via MC_CLIP_START; 0.92s leftover ≈ sprint accel
  mc_start_jog: 1.33,   // onset→first cycle 0.80s → 0.60s
  mc_drive_start: 1.20,
  mc_run_stop: 1.50,    // 0.90s authored → 0.60s
  mc_jog_stop: 1.50,
  mc_walk_stop: 1.20,
  mc_turn_180: 2.15,    // yaw 3.05–5.30 (2.25s) → ~1.05s including plant
  mc_walk_90_l: 1.45,
  mc_walk_90_r: 1.45,
  mc_jog_90_l: 1.25,
  mc_jog_90_r: 1.25,
  mc_run_90_l: 1.35,
  mc_run_90_r: 1.35
};
// Exclusive end (clip time) so long CMU takes don't hold the body after the move.
const MC_CLIP_END = {
  mc_start_run: 1.97,
  mc_start_jog: 1.45,
  mc_drive_start: 1.50,
  mc_run_stop: 0.90,
  mc_jog_stop: 1.30,
  mc_walk_stop: 1.65,
  mc_turn_180: 5.30,      // h10 3.03, h90 5.13
  mc_walk_90_l: 3.10,     // h10 2.20, h90 2.90
  mc_walk_90_r: 2.50,     // h10 1.73, h90 2.30
  mc_jog_90_l: 1.15,
  mc_jog_90_r: 1.55,
  mc_run_90_l: 1.40,
  mc_run_90_r: 1.10
};
const MC_HEADING = {
  mc_turn_180: { dt: 0.033333, h: [0.0,-0.0135,-0.0277,-0.0416,-0.0544,-0.0654,-0.0741,-0.0802,-0.084,-0.0859,-0.0864,-0.0863,-0.0858,-0.0851,-0.084,-0.0821,-0.0786,-0.0731,-0.0657,-0.0568,-0.0467,-0.0362,-0.0258,-0.016,-0.0073,0.0,0.0058,0.0101,0.0127,0.0138,0.0132,0.0108,0.0061,-0.0012,-0.0115,-0.0248,-0.0411,-0.0597,-0.0798,-0.1006,-0.1211,-0.1407,-0.1587,-0.1744,-0.1876,-0.1982,-0.2062,-0.2118,-0.2152,-0.2164,-0.2157,-0.2129,-0.2081,-0.2011,-0.192,-0.1807,-0.1674,-0.1522,-0.1351,-0.1165,-0.0963,-0.075,-0.0531,-0.0312,-0.0099,0.0102,0.0287,0.0453,0.0597,0.0715,0.0806,0.0867,0.0897,0.0894,0.0854,0.0777,0.0659,0.05,0.03,0.0063,-0.0205,-0.0494,-0.0796,-0.1102,-0.1405,-0.1701,-0.1984,-0.2249,-0.2492,-0.2706,-0.2885,-0.3024,-0.3115,-0.3152,-0.313,-0.3047,-0.2902,-0.27,-0.2448,-0.2158,-0.1842,-0.1511,-0.1178,-0.0854,-0.0551,-0.0282,-0.0062,0.0094,0.0171,0.0154,0.0031,-0.021,-0.0573,-0.1064,-0.1682,-0.2419,-0.3264,-0.4199,-0.5202,-0.6249,-0.7315,-0.8379,-0.9423,-1.0433,-1.1399,-1.2317,-1.3186,-1.4008,-1.4789,-1.5535,-1.6253,-1.6947,-1.762,-1.8276,-1.8915,-1.9537,-2.0142,-2.0729,-2.1297,-2.1842,-2.2358,-2.2843,-2.3293,-2.3708,-2.4089,-2.444,-2.4769,-2.5085,-2.5395,-2.5709,-2.6034,-2.6374,-2.6733,-2.7108,-2.7497,-2.7896,-2.8298,-2.8695,-2.9078,-2.9438,-2.9767,-3.006,-3.0311,-3.0515,-3.0672,-3.0778,-3.0836,-3.0847,-3.0814,-3.0739,-3.0627,-3.0483,-3.0311,-3.0119,-2.991,-2.9692,-2.9471,-2.9253,-2.9042,-2.8838,-2.8641,-2.8451,-2.8266,-2.8089,-2.7924,-2.7774,-2.7647,-2.7552,-2.7497,-2.7492,-2.754,-2.7645,-2.7804,-2.8011,-2.8255,-2.8524,-2.8801,-2.9073,-2.9331,-2.9569,-2.978,-2.9961,-3.0114,-3.0239,-3.0339,-3.0416,-3.0471,-3.0503,-3.0513,-3.0503,-3.0476,-3.0436,-3.0387,-3.0334,-3.0282,-3.0235,-3.0196,-3.0167,-3.0147,-3.0137,-3.0136,-3.014,-3.0148,-3.0157] },
  mc_walk_90_l: { dt: 0.033333, h: [0.0,0.0027,0.0063,0.0102,0.0137,0.0165,0.0179,0.0176,0.0155,0.0115,0.0058,-0.0013,-0.0094,-0.018,-0.0263,-0.034,-0.0411,-0.0476,-0.0534,-0.0585,-0.0624,-0.0649,-0.0658,-0.0648,-0.062,-0.0576,-0.052,-0.0455,-0.0385,-0.0314,-0.0245,-0.0181,-0.0125,-0.0077,-0.0039,-0.0011,0.0005,0.001,0.0001,-0.002,-0.0054,-0.0099,-0.0153,-0.0216,-0.0281,-0.0347,-0.0412,-0.0473,-0.0529,-0.0579,-0.0622,-0.0657,-0.0681,-0.0692,-0.0688,-0.0663,-0.0616,-0.0542,-0.0437,-0.0297,-0.0118,0.0103,0.0372,0.0693,0.1072,0.1514,0.2022,0.26,0.325,0.3971,0.4759,0.5604,0.6496,0.7417,0.8348,0.9268,1.0154,1.0984,1.174,1.2406,1.2972,1.3434,1.3796,1.4067,1.4262,1.4399,1.4496,1.457,1.4635,1.4703,1.478,1.4868,1.4964,1.5067,1.5171,1.5272,1.5367,1.5453,1.5529,1.5596,1.5655,1.5709,1.5761,1.5814,1.5869,1.5925,1.5982,1.6039,1.6094,1.6145,1.6191,1.6228,1.6255,1.6271,1.6276,1.6274,1.6268,1.6261,1.6254,1.6249,1.6243,1.6236,1.6228,1.6219,1.6208,1.6195,1.6182,1.6167,1.6152,1.614] },
  mc_walk_90_r: { dt: 0.033333, h: [0.0,0.0001,0.0001,0.0001,0.0004,0.0012,0.0027,0.0052,0.0089,0.0137,0.0196,0.0264,0.034,0.0419,0.0499,0.0582,0.0666,0.0748,0.0827,0.0902,0.0969,0.1021,0.1053,0.106,0.1039,0.0988,0.091,0.0811,0.0697,0.0576,0.0454,0.0338,0.0233,0.0141,0.0062,-0.0005,-0.0063,-0.0116,-0.0169,-0.0222,-0.0279,-0.0338,-0.0401,-0.0468,-0.0541,-0.0624,-0.0719,-0.083,-0.0961,-0.1118,-0.1308,-0.1537,-0.1813,-0.2142,-0.2531,-0.2984,-0.3508,-0.4109,-0.4791,-0.5555,-0.6396,-0.7306,-0.8267,-0.9259,-1.0259,-1.124,-1.2176,-1.3044,-1.3825,-1.4506,-1.5081,-1.5553,-1.5929,-1.6224,-1.6452,-1.6627,-1.676,-1.6859,-1.6928,-1.6972,-1.6992,-1.6988,-1.6962,-1.6916,-1.6853,-1.6775,-1.6687,-1.6592,-1.6496,-1.6401,-1.631,-1.6225,-1.6145,-1.6072,-1.6006,-1.595,-1.5905,-1.5873,-1.5854,-1.5849,-1.5853,-1.5865,-1.5882] },
  mc_jog_90_l: { dt: 0.033333, h: [0.0,0.0022,0.0051,0.0092,0.0148,0.0226,0.0331,0.0471,0.0653,0.0886,0.1181,0.1548,0.1988,0.2495,0.3059,0.3663,0.4295,0.4944,0.5604,0.6272,0.6946,0.763,0.8328,0.9048,0.9796,1.0572,1.1369,1.217,1.2947,1.3669,1.4312,1.486,1.5306,1.565,1.5899,1.6067,1.617,1.6224,1.6248,1.6257] },
  mc_jog_90_r: { dt: 0.033333, h: [0.0,0.0033,0.0066,0.0088,0.0088,0.0057,-0.0012,-0.0123,-0.0277,-0.0469,-0.0695,-0.095,-0.1229,-0.1529,-0.1842,-0.2158,-0.247,-0.2771,-0.3059,-0.3337,-0.361,-0.3881,-0.4162,-0.4461,-0.4787,-0.5142,-0.5527,-0.5938,-0.637,-0.6817,-0.7272,-0.7729,-0.8185,-0.8644,-0.9111,-0.9596,-1.0111,-1.0656,-1.123,-1.1822,-1.2416,-1.2989,-1.3523,-1.4001,-1.4412,-1.4749,-1.5009,-1.5193,-1.5306,-1.536,-1.5365,-1.5338,-1.5294] },
  mc_run_90_l: { dt: 0.033333, h: [0.0,0.0019,0.0063,0.0152,0.0305,0.0535,0.0847,0.1232,0.1676,0.2159,0.2662,0.3171,0.3674,0.4164,0.4636,0.5093,0.5541,0.5992,0.6462,0.6962,0.7489,0.8031,0.8568,0.9074,0.9524,0.9904,1.0211,1.0456,1.0656,1.0831,1.1004,1.1201,1.1445,1.1754,1.2131,1.257,1.3051,1.3545,1.4019,1.4441,1.4789,1.5053,1.5237,1.5351,1.541] },
  mc_run_90_r: { dt: 0.033333, h: [0.0,-0.0154,-0.034,-0.0566,-0.0835,-0.1148,-0.1503,-0.1896,-0.2321,-0.2767,-0.3226,-0.3685,-0.4135,-0.4563,-0.4961,-0.5333,-0.5691,-0.6051,-0.6433,-0.6846,-0.7292,-0.7769,-0.8272,-0.8789,-0.9304,-0.9797,-1.0253,-1.0657,-1.1,-1.1275,-1.1485,-1.1638,-1.1745,-1.1814,-1.1854,-1.1872] },
  mc_jog_veer_l: { dt: 0.033333, h: [0.0,0.0157,0.0354,0.0592,0.087,0.1187,0.1536,0.1909,0.2296,0.2685,0.3069,0.3438,0.3786,0.4109,0.4405,0.4678,0.493,0.5169,0.5402,0.5636,0.5877,0.6126,0.6382,0.664,0.6895,0.7146,0.7389,0.7616,0.7821,0.7996,0.8137,0.824,0.83,0.8313,0.8277,0.8193,0.8069,0.7914,0.7739,0.7554,0.7373,0.7207,0.7063,0.6946,0.6854,0.6788] },
  mc_jog_veer_r: { dt: 0.033333, h: [0.0,-0.0055,-0.0137,-0.0256,-0.0419,-0.0633,-0.0904,-0.1236,-0.1632,-0.2088,-0.2597,-0.3149,-0.3731,-0.4324,-0.4907,-0.5459,-0.5964,-0.6407,-0.6778,-0.7071,-0.7288,-0.7435,-0.7527,-0.7579,-0.7606,-0.7625,-0.7648,-0.7685,-0.7742,-0.7819,-0.791,-0.801,-0.8113,-0.8212,-0.83,-0.8373,-0.8433] },
  mc_wide_turn_l: { dt: 0.033333, h: [0.0,-0.0128,-0.0254,-0.0361,-0.0434,-0.0461,-0.0437,-0.0361,-0.024,-0.0085,0.0089,0.0265,0.0425,0.0559,0.0661,0.0737,0.0801,0.0866,0.0948,0.1065,0.1228,0.1442,0.1709,0.2024,0.2379,0.2763,0.316,0.3556,0.3936,0.429,0.4609,0.4892,0.5137,0.5347,0.5529,0.5693,0.5848,0.6,0.6153,0.631,0.647,0.663,0.6786,0.6934] },
  mc_wide_turn_r: { dt: 0.033333, h: [0.0,-0.0079,-0.0177,-0.0296,-0.0436,-0.0595,-0.0774,-0.097,-0.1183,-0.1412,-0.166,-0.1929,-0.2221,-0.2534,-0.2862,-0.3195,-0.3517,-0.381,-0.4054,-0.4229,-0.4319,-0.4307,-0.4187,-0.3961,-0.364,-0.3249,-0.2816,-0.2378,-0.1966,-0.1609,-0.133,-0.1142,-0.1052,-0.1056,-0.1146,-0.1307,-0.152,-0.1759,-0.1997,-0.2211,-0.2379,-0.2491,-0.2546,-0.255,-0.2515,-0.246,-0.2406,-0.2379,-0.24,-0.2488,-0.2656,-0.2904,-0.3215,-0.356,-0.3899,-0.4195,-0.4413,-0.4531,-0.454,-0.444,-0.4242,-0.3968,-0.3651,-0.3324,-0.3019,-0.2762,-0.2569,-0.2443,-0.2377,-0.2356] },
  mc_tight_turn_l: { dt: 0.033333, h: [0.0,-0.0146,-0.0312,-0.0494,-0.0687,-0.088,-0.1059,-0.1206,-0.1302,-0.1329,-0.1275,-0.1128,-0.0879,-0.0523,-0.0068,0.047,0.106,0.1664,0.2243,0.2762,0.3196,0.3532,0.3772,0.3931,0.4028,0.4091,0.4147,0.4225,0.4346,0.4524,0.4758,0.5041,0.5355,0.5679,0.5995,0.6287,0.6544,0.6759] },
  mc_tight_turn_r: { dt: 0.033333, h: [0.0,-0.0098,-0.0203,-0.0305,-0.0403,-0.0498,-0.0599,-0.0722,-0.0886,-0.111,-0.1412,-0.1802,-0.2287,-0.2861,-0.3504,-0.4185,-0.4864,-0.5503,-0.6074,-0.656,-0.6965,-0.7304,-0.7596,-0.7857,-0.8097,-0.8324,-0.8547,-0.8775,-0.901,-0.9254,-0.9505,-0.9755,-1.0002,-1.024,-1.0473,-1.0701,-1.0927,-1.1148,-1.1356,-1.1539,-1.1686,-1.18] },
};

function headingAt(name, t) {
  const H = MC_HEADING[name]; if (!H || !H.h || !H.h.length) return 0;
  const u = t / H.dt;
  const i0 = Math.max(0, Math.min(H.h.length - 2, Math.floor(u)));
  const f = Math.max(0, Math.min(1, u - i0));
  return H.h[i0] * (1 - f) + H.h[i0 + 1] * f;
}
// Delta from MC_CLIP_START so a mid-clip window (turn_180 starts at 3.05s, h already -0.31)
// does not jump the root. L/R 90 clips already encode direction — do not mirror.
function headingSpan(name) {
  const t0 = MC_CLIP_START[name] || 0;
  const t1 = (MC_CLIP_END[name] != null) ? MC_CLIP_END[name] : t0 + 2;
  return headingAt(name, t1) - headingAt(name, t0);
}
function beginMcTurn(p, name, targetA) {
  p._mcTurnName = name;
  p._mcFace0 = p.face;
  p._mcTurnTarget = targetA;
  const need = angWrap(p.face, targetA) - p.face;
  const clipH = headingSpan(name);
  p._mcHeadSgn = 1;
  p._mcHeadScale = clamp(Math.abs(need) / Math.max(0.35, Math.abs(clipH || need)), 0.75, 1.35);
  p._mcTurnClock = MC_CLIP_START[name] || 0;
  p._mcPlant = null;
  p.planted = true;
  p.plantT = Math.max(p.plantT || 0, 0.28);
}
function tickMcTurnFacing(p, dt) {
  if (!p._mcTurn || !p._mcTurnName) return false;
  const name = p._mcTurnName;
  const a = p.act[name];
  if (a && Number.isFinite(a.time)) p._mcTurnClock = a.time;
  else p._mcTurnClock = (p._mcTurnClock || 0) + (dt || 0) * (MC_CLIP_RATE[name] || 1);
  const t0 = MC_CLIP_START[name] || 0;
  const span = headingSpan(name);
  const d = headingAt(name, p._mcTurnClock) - headingAt(name, t0);
  p.face = p._mcFace0 + d * (p._mcHeadScale || 1);
  const prog = Math.abs(span) > 1e-3 ? d / span : 1;
  p._mcTurnProg = prog;
  // Plant through the coil + first half of the heading; then first stride of the run-back.
  if (prog < 0.55) { p.planted = true; p.plantT = Math.max(p.plantT || 0, 0.16); }
  return true;
}

const MC_DUNK_CLIPS = {
  tomahawk: 'mc_dunk_tomahawk',
  windmill: 'mc_dunk_windmill',
  '360': 'mc_dunk_360',
  power: 'mc_dunk_twohand',
  reverse: 'mc_dunk_tomahawk'
};
function dunkClipName(p) {
  const style = (p.sd && p.sd.style) || 'power';
  const two = !!(p.sd && p.sd.twoHand);
  // mc_dunk_twohand failed in-game QA (twisted hang). Power dunks stay procedural.
  if (two && style === 'power') return null;
  const n = MC_DUNK_CLIPS[style];
  if (!n || n === 'mc_dunk_twohand') return null;
  return (p.act && p.act[n]) ? n : null;
}
function playOnce(p, name, flag) {
  const a = p.act[name];
  if (!a) return false;
  if (!p[flag]) {
    a.reset();
    a.time = MC_CLIP_START[name] || 0;
    a.timeScale = MC_CLIP_RATE[name] || 1;
    a.play();
    p[flag] = true;
  }
  const dur = a.getClip().duration;
  // hooper36: clamp to the real clip length. mc_start_run END 1.97 > its 1.967 s duration, so a finished (clamped)
  // start clip never reported done and held full weight for good after a turbo start (sprint legs ran under it).
  const end = Math.min((MC_CLIP_END[name] != null) ? MC_CLIP_END[name] : (dur - 0.04), dur - 0.02);
  return a.time < end && !a.paused;
}
function applyMocapBlend(p, dt, sp, air, wI, wW, wR, wS, wSL, wSR, dribbling, shooting, xover) {
  if (!p.act.mc_walk && !p.act.mc_run && !p.act.mc_idle) return;
  const want = (p.intent && Math.hypot(p.intent.x, p.intent.z)) || 0;
  let wantA = (want > 0.04 && p.intent) ? Math.atan2(p.intent.x, p.intent.z) : p.face;
  // The 0.065s stick filter eases a 180 reversal through 90°, so |intent-face| never
  // reaches 2.0. Use the raw stick (and vel vs want) so mc_turn_180 can actually start.
  if (p.id === game.userIdx && !game.autoplay && typeof touchStick !== 'undefined') {
    const sm = Math.hypot(touchStick[0] || 0, touchStick[1] || 0);
    if (sm > 0.70) {
      const rawA = Math.atan2(touchStick[0], touchStick[1]);
      let rawAng = rawA - p.face;
      while (rawAng > Math.PI) rawAng -= Math.PI * 2;
      while (rawAng < -Math.PI) rawAng += Math.PI * 2;
      if (Math.abs(rawAng) > 2.0) { wantA = rawA; }
    }
  }
  let ang = wantA - p.face;
  while (ang > Math.PI) ang -= Math.PI * 2;
  while (ang < -Math.PI) ang += Math.PI * 2;
  if (sp > 2.0 && want > 0.35) {
    const velA = Math.atan2(p.vel.x, p.vel.z);
    let vAng = wantA - velA;
    while (vAng > Math.PI) vAng -= Math.PI * 2;
    while (vAng < -Math.PI) vAng += Math.PI * 2;
    if (Math.abs(vAng) > Math.abs(ang)) ang = vAng;
  }
  // 90/180 mocap only from a jog or faster: the approved walk stays Mixamo + procedural.
  const turning = !air && want > 0.25 && Math.abs(ang) > 1.00 && sp > 2.0;
  const backpedal = !air && want > 0.20 && Math.cos(ang) < -0.35;
  // Start clips: only when the stick is past a walk (want>0.70) so the approved
  // light-stick walk cycle stays Mixamo. Keep playing after startT expires.
  const starting = !air && ((p.startT || 0) > 0.06 && want > 0.70 && sp < 4.5);
  const stopping = !air && sp > 2.0 && ((p.settleT || 0) > 0.08 || (want < 0.10 && sp > 2.2));

  // One-shot transitions take priority and briefly own the body.
  // hooper33: v2 retarget (CMU→Mixamo, heading-stripped, A-pose compensated) re-enables
  // start/stop/turn. Play through to MC_CLIP_END even after the trigger flag drops so a
  // 0.22s startT or a shrinking turn error cannot abort mid-clip.
  let trans = 0, transName = null;
  if ((starting || p._mcStart) && (p.act.mc_start_run || p.act.mc_start_jog)) {
    if (!p._mcStart) {
      transName = (sp > 2.4 || (p.intent && p.intent.turbo)) && p.act.mc_start_run ? 'mc_start_run' : (p.act.mc_start_jog ? 'mc_start_jog' : 'mc_start_run');
    } else transName = p._mcStartName || 'mc_start_run';
    if (playOnce(p, transName, '_mcStart')) { trans = 1; p._mcStartName = transName; }
    else { p._mcStart = false; p._mcStartName = null; }
  } else { p._mcStart = false; p._mcStartName = null; }
  // hooper34: stop clips are driven by the real deceleration. Only enter at <= STOP_MAX (above that the loco cycle
  // keeps stepping while the body sheds speed); clip phase = fraction of the entry speed shed (monotonic, with a slow
  // floor so a coast still finishes); speed regained (or stick/AI driving on) hands straight back to loco.
  const STOP_MAX = 3.0;
  // hooper35: below ~1 m/s the stop clip's settle steps lift the feet (most walk-band float); idle/walk plant them.
  if (p._mcStop && (sp > STOP_MAX + 0.25 || sp > (p._mcStopV0 || 0) + 0.25 || (!stopping && want > 0.55) || sp < 1.0)) { p._mcStop = false; p._mcStopName = null; p._mcStopV0 = null; }
  if (!trans && ((stopping && sp <= STOP_MAX) || p._mcStop) && (p.act.mc_run_stop || p.act.mc_walk_stop || p.act.mc_jog_stop)) {
    if (!p._mcStop) {
      transName = sp > 2.7 && p.act.mc_run_stop ? 'mc_run_stop' : (p.act.mc_jog_stop ? 'mc_jog_stop' : 'mc_run_stop');
      p._mcStopV0 = Math.max(sp, 0.8); p._mcStopU = 0;
    } else transName = p._mcStopName || 'mc_run_stop';
    if (playOnce(p, transName, '_mcStop')) {
      trans = 1; p._mcStopName = transName;
      const a = p.act[transName], t0 = MC_CLIP_START[transName] || 0;
      const t1 = (MC_CLIP_END[transName] != null) ? MC_CLIP_END[transName] : a.getClip().duration - 0.04;
      p._mcStopU = Math.max((p._mcStopU || 0) + dt * 0.35, clamp(1 - sp / p._mcStopV0, 0, 1));
      a.timeScale = 0; a.time = t0 + (t1 - t0) * Math.min(1, p._mcStopU);
    }
    else { p._mcStop = false; p._mcStopName = null; p._mcStopV0 = null; }
  } else if (!stopping && !p._mcStop) { p._mcStop = false; p._mcStopName = null; p._mcStopV0 = null; }
  if (!trans && ((turning && !dribbling) || p._mcTurn)) {
    if (!p._mcTurn) {
      const left = ang > 0;
      const big = Math.abs(ang) > 2.0;
      transName = big && p.act.mc_turn_180 ? 'mc_turn_180'
        : (sp > 3.5 ? (left ? 'mc_run_90_l' : 'mc_run_90_r')
          : (left ? 'mc_jog_90_l' : 'mc_jog_90_r'));
      if (p.act[transName]) beginMcTurn(p, transName, wantA);
    } else transName = p._mcTurnName;
    if (p.act[transName] && playOnce(p, transName, '_mcTurn')) { trans = 1; p._mcTurnName = transName; }
    else { p._mcTurn = false; p._mcTurnName = null; p._mcPlant = null; }
  } else if (!turning) { p._mcTurn = false; p._mcTurnName = null; p._mcPlant = null; }

  // Speed blendspace on mocap loops.
  let mI = wI, mW = wW, mJ = 0, mR = wR, mS = wS;
  // Split the old "run" band into jog + run when we have both.
  if (p.act.mc_jog) {
    mJ = locoWeight(sp, 1.35, 2.70, 4.60);
    mR = air ? mR : locoWeight(sp, 3.20, 5.20, 7.40);
    mS = (!air && (p.intent && p.intent.turbo || sp > 5.6)) ? locoWeight(sp, 5.00, 7.00, 14) : 0;
  }
  // Defense: slide / backpedal / ready.
  let mDef = 0, mSlide = 0, mBack = 0, mReady = 0;
  const defending = !air && ((p.pose && p.pose.def > 0.35) || p.sliding);
  // hooper24: CMU defensive clips (slide / ready / backpedal) use the broken retarget — their hips sit
  // 100–170° away from the Mixamo loco, so every blend flipped the pelvis in one frame. Mixamo strafe +
  // procedural def stance own defense now.
  if (false && defending && !dribbling && !shooting) {
    if (p.sliding && (p.act.mc_def_slide || p.act.mc_def_slide_long)) { mSlide = 1; }
    else if (backpedal && (p.act.mc_walk_back || p.act.mc_def_straight)) { mBack = 1; }
    else if (p.act.mc_def_ready && want < 0.35) { mReady = 1; }
  }

  // Dribble mocap: in-place clip when nearly still. While moving, keep jog/run legs and let
  // procedural (or upper-body) dribble own the arms — full-body mc_dribble_move with timeScale=0
  // froze the run cycle and left both arms reaching for the ball.
  let mDr = 0, mDrM = 0, mDrB = 0, mXo = 0;
  // hooper24: CMU crossover hips are 130°+ off the Mixamo lower-body layer → pelvis flip on blend; procedural xover owns it.
  if (false && xover && p.act.mc_crossover) {
    if (playOnce(p, 'mc_crossover', '_mcXo')) mXo = 1;
  } else { p._mcXo = false; }

  // Finishes: play the captured clip once; legs + body, hooper11 still owns ball attach / light aim.
  let mShot = 0, mLay = 0, mJmp = 0;
  const kind = (p.sd && (p.sd.kind || p.sd.type || p.sd.style)) || '';
  // v3u: Rohr jump shot / layup (full body, in place). Time is placed from the game's shot clock: gather → takeoff,
  // takeoff → release (wrist peak = ball release), then real time through the landing while the weight eases out.
  let bbShotW = 0;
  if (BB.shot && p.act.bb_jump) {
    const sd = p.sd, shootingNow = p.state === 'shoot' && sd && sd.kind !== 'ft';
    const layK = !!(sd && /layup|floater|euro|finger|bank|reverse/.test(String(sd.kind) + ' ' + String(sd.style || '')));
    // v3u: layup take collapses through the floor on our rig (its leg/hips channels are in another armature space) →
    // layups/floaters stay on the existing clip until that take is re-exported; the Rohr jump shot ships.
    if (shootingNow && !/floater|reverse/.test(String(sd.kind) + ' ' + String(sd.style || '')) && (!p._bbS || p._bbS.sd !== sd)) {
      const lay = layK; // v3v: layup take re-exported (correct armature space) → on
      p._bbS = { sd, nm: (lay ? 'bb_lay' : 'bb_jump') + (p.hand > 0 ? '_l' : ''), ev: lay ? BB.shot.lay : BB.shot.jump, t: 0 };
    }
    const S = p._bbS;
    if (S) {
      const a = p.act[S.nm], ev = S.ev, sd = S.sd;
      if (shootingNow && sd === p.sd) {
        const gT = Math.max(0.12, sd.gather || 0.28), rT = Math.max(gT + 0.08, sd.auto && sd.releaseAt ? sd.releaseAt : (sd.apex || 0.56) * 1.12);
        const st = p.st || 0;
        S.t = st < gT ? ev.start + (st / gT) * (ev.take - ev.start)
          : st < rT ? ev.take + ((st - gT) / (rT - gT)) * (ev.rel - ev.take)
          : ev.rel + (st - rT);
        S.t = Math.min(S.t, ev.land - 0.02 + Math.max(0, st - rT) * 0.25); // hold just above landing until we touch down
      } else S.t += dt; // landed: play the landing out
      a.timeScale = 0; a.time = Math.min(ev.dur - 1e-3, S.t);
      bbShotW = (shootingNow && S.sd === p.sd) ? 1 : 0; // only the shot that started it (a layup right after a jumper fades it out)
      for (const n of ['bb_jump', 'bb_jump_l', 'bb_lay', 'bb_lay_l']) setActW(p, n, n === S.nm ? bbShotW : 0, dt, bbShotW ? 12 : 6);
      if (!bbShotW && a.getEffectiveWeight() < 0.01) p._bbS = null;
    }
  }
  p._bbShotOn = bbShotW > 0;
  // v3v: Rohr dunk on the game's dunk timeline: gather → takeoff, fly → hand at the rim, hang holds, drop → touchdown.
  let bbDunkW = 0;
  if (BB.dunk && p.act.bb_dunk) {
    const sd = p.sd, dunking = (p.state === 'dunk') && sd && !/windmill|360/.test(String(sd.style || ''));
    if (dunking && (!p._bbD || p._bbD.sd !== sd)) p._bbD = { sd, nm: 'bb_dunk' + (p.hand > 0 ? '_l' : ''), t: 0, y0: 0 };
    const D = p._bbD;
    if (D) {
      const E = BB.dunk, a = p.act[D.nm], s = D.sd, ph = s.phase;
      if (dunking && s === p.sd) {
        if (ph === 'gather') D.t = E.start + clamp(p.st / Math.max(0.1, s.gather || 0.4), 0, 1) * (E.take - E.start);
        else if (ph === 'fly') D.t = E.take + clamp((p.st - (s.fly0 || 0)) / Math.max(0.15, s.flyT || 0.5), 0, 1) * (E.rim - E.take);
        else if (ph === 'slam' || ph === 'hang' || ph === 'catch') D.t = Math.min(E.hold, Math.max(D.t, E.rim) + dt * 0.35);
        else if (ph === 'drop') { if (!D.y0) D.y0 = Math.max(0.2, p.y || 0.2); D.t = Math.max(D.t, E.hold + (1 - clamp((p.y || 0) / D.y0, 0, 1)) * (E.land - E.hold)); }
      } else D.t += dt;
      a.timeScale = 0; a.time = Math.min(E.dur - 1e-3, D.t);
      bbDunkW = (dunking && s === p.sd) ? 1 : 0;
      for (const n of ['bb_dunk', 'bb_dunk_l']) setActW(p, n, n === D.nm ? bbDunkW : 0, dt, bbDunkW ? 7 : 14); // v3x: softer blend in/out // fast fade after touchdown (the take keeps the arms up)
      if (!bbDunkW && a.getEffectiveWeight() < 0.01) p._bbD = null;
    }
  }
  p._bbDunkOn = bbDunkW > 0;
  p._bbFull = p._bbShotOn || p._bbDunkOn;
  if (p.state === 'shoot' && !p._bbShotOn) {
    const isLay = /layup|floater|euro|finger|bank/.test(String(kind));
    if (p.sd && p.sd.kind === 'ft' && p.act.mc_free_throw) { if (playOnce(p, 'mc_free_throw', '_mcShot')) mShot = 1; }
    else if (isLay && p.act.mc_layup) { if (playOnce(p, 'mc_layup', '_mcShot')) mLay = 1; }
    else if (p.act.mc_jump_shot) { if (playOnce(p, 'mc_jump_shot', '_mcShot')) mShot = 1; }
    else if (p.act.mc_shoot) { if (playOnce(p, 'mc_shoot', '_mcShot')) mShot = 1; }
  } else { p._mcShot = false; }

  let mDunk = 0, dunkName = null;
  if (p.state === 'dunk' || p.state === 'oop') {
    dunkName = p._bbDunkOn ? null : dunkClipName(p);
    if (dunkName && p.act[dunkName] && playOnce(p, dunkName, '_mcDunk')) mDunk = 1;
  } else { p._mcDunk = false; }

  let special = trans + mSlide + mBack + mReady + mDr + mDrM + mDrB + mXo + mShot + mLay + mJmp + mDunk;
  if (special > 1) {
    const s = special;
    trans /= s; mSlide /= s; mBack /= s; mReady /= s; mDr /= s; mDrM /= s; mDrB /= s; mXo /= s; mShot /= s; mLay /= s; mJmp /= s; mDunk /= s;
    special = 1;
  }
  let keep = 1 - special;
  mI *= keep; mW *= keep; mJ *= keep; mR *= keep; mS *= keep;
  // hooper23: drop broken CMU full-body loco and the start/stop/turn clips that used the
  // same retarget (idle through-back, jog chicken-wing). Mixamo loco + procedural arms own those.
  // hooper33: keep CMU loco loops off (mc_walk heading wanders; Mixamo walk is approved).
  // Start/stop/turn clips are heading-stripped v2 retargets and are allowed through.
  mI = 0; mW = 0; mJ = 0; mR = 0; mS = 0;
  special = trans + mSlide + mBack + mReady + mDr + mDrM + mDrB + mXo + mShot + mLay + mJmp + mDunk;
  keep = 1 - special;
  let sum = mI + mW + mJ + mR + mS + special;
  if (sum > 0.001) { mI /= sum; mW /= sum; mJ /= sum; mR /= sum; mS /= sum; trans /= sum; mSlide /= sum; mBack /= sum; mReady /= sum; mDr /= sum; mDrM /= sum; mDrB /= sum; mXo /= sum; mShot /= sum; mLay /= sum; mJmp /= sum; mDunk /= sum; }

  // Fade Mixamo loco/dribble/slide down when mocap is driving that channel.
  const fadeMx = (mI + mW + mJ + mR + mS + trans + mSlide + mBack + mReady + mDr + mDrM + mDrB + mXo + mShot + mLay + mJmp + mDunk + bbShotW + bbDunkW) > 0.15;
  if (fadeMx) {
    setActW(p, 'idle', 0, dt, 6);
    setActW(p, 'walk', 0, dt, 6);
    setActW(p, 'run', 0, dt, 6);
    setActW(p, 'sprint', (mS > 0.05 && !p.act.mc_run_fast) ? mS : 0, dt, 6);
    setActW(p, 'idle_lower', 0, dt, 6);
    setActW(p, 'walk_lower', 0, dt, 6);
    setActW(p, 'run_lower', 0, dt, 6);
    setActW(p, 'sprint_lower', 0, dt, 6);
    if (mDr + mDrM + mDrB > 0.2) {
      setActW(p, 'dribble', 0, dt, 8);
      setActW(p, 'dribble_l', 0, dt, 8);
      setActW(p, 'dribble_upper', 0, dt, 8);
      setActW(p, 'dribble_l_upper', 0, dt, 8);
    }
    if (mSlide > 0.2) { setActW(p, 'slide_l', 0, dt, 6); setActW(p, 'slide_r', 0, dt, 6); }
  }

  setActW(p, 'mc_idle', mI, dt, 4);
  setActW(p, 'mc_walk', mW, dt, 4);
  setActW(p, 'mc_jog', mJ, dt, 4);
  setActW(p, 'mc_run', mR, dt, 4);
  setActW(p, 'mc_run2', 0, dt, 4);
  setActW(p, 'mc_run_fast', (p.act.mc_run_fast ? mS : 0), dt, 4);
  setActW(p, 'mc_start_run', transName === 'mc_start_run' ? trans : 0, dt, 8);
  setActW(p, 'mc_start_jog', transName === 'mc_start_jog' ? trans : 0, dt, 8);
  setActW(p, 'mc_run_stop', transName === 'mc_run_stop' ? trans : 0, dt, 8);
  setActW(p, 'mc_jog_stop', transName === 'mc_jog_stop' ? trans : 0, dt, 8);
  setActW(p, 'mc_walk_stop', transName === 'mc_walk_stop' ? trans : 0, dt, 8);
  for (const n of ['mc_walk_90_l','mc_walk_90_r','mc_jog_90_l','mc_jog_90_r','mc_run_90_l','mc_run_90_r','mc_jog_veer_l','mc_jog_veer_r','mc_wide_turn_l','mc_wide_turn_r','mc_tight_turn_l','mc_tight_turn_r','mc_turn_180']) {
    setActW(p, n, transName === n ? trans : 0, dt, 8);
  }
  setActW(p, 'mc_def_ready', mReady, dt, 5);
  setActW(p, 'mc_def_slide_vid', 0, dt, 5); // dropped: in-game QA showed stretched trail leg
  setActW(p, 'mc_def_slide', mSlide, dt, 5);
  setActW(p, 'mc_def_slide_long', 0, dt, 5);
  setActW(p, 'mc_walk_back', mBack, dt, 5);
  setActW(p, 'mc_def_straight', 0, dt, 5);
  setActW(p, 'mc_dribble', mDr, dt, 6);
  setActW(p, 'mc_dribble_move', mDrM, dt, 6);
  setActW(p, 'mc_dribble_back', mDrB, dt, 6);
  setActW(p, 'mc_crossover', mXo, dt, 8);
  setActW(p, 'mc_jump_shot', mShot, dt, p.state === 'shoot' ? 12 : 14); // hooper36: landing fade-out was k=30 (pop)
  setActW(p, 'mc_shoot', 0, dt, 7);
  if (shooting || p.state === 'shoot') {
    for (const n of ['dribble','dribble_l','dribble_upper','dribble_l_upper','mc_dribble','mc_dribble_move','mc_dribble_back','mc_dribble_upper']) {
      if (p.act[n] && (p.act[n].getEffectiveWeight() || 0) > 0.01) setActW(p, n, 0, dt, 7); // hooper36: was 22 (compounded with dribK → 65%/frame cut, gather hip pop)
    }
  }
  if (mShot > 0.15 && p.act.mc_jump_shot && p.sd) {
    const a = p.act.mc_jump_shot;
    const t0 = MC_CLIP_START.mc_jump_shot || 2.90, tApex = 3.43;
    const u = clamp(p.st / Math.max(0.2, p.sd.apex || 0.56), 0, 1.25);
    a.time = t0 + (tApex - t0) * u;
    a.timeScale = 0;
  }
  setActW(p, 'mc_layup', mLay, dt, 7);
  setActW(p, 'mc_jump_2foot', mJmp, dt, 7);
  for (const n of ['mc_dunk_tomahawk','mc_dunk_windmill','mc_dunk_360','mc_dunk_twohand']) {
    setActW(p, n, dunkName === n ? mDunk : 0, dt, 8);
  }

  // Stride time-scale so feet stay planted with travel speed.
  // hooper28: the plant/start/settle stride lock was a binary 1 -> 0.16 switch that froze the stride while the body
  // still travelled (skate) and popped the cadence. Now speed-aware (a plant at 5 m/s keeps stepping) and smoothed.
  const plTarget = (p.planted && (p.plantT || 0) > 0) ? Math.max(0.16, Math.min(1, sp / 3.0))
    : ((p.settleT || 0) > 0.06 ? Math.max(0.22, Math.min(1, sp / 2.4)) : ((p.startT || 0) > 0.05 ? Math.max(0.5, Math.min(1, sp / 1.8)) : 1));
  p._plL = p._plL == null ? plTarget : damp(p._plL, plTarget, 12, dt);
  const plantLock = p._plL;
  // CMU loops cover kL x their authored ground speed on the longer legs (stride scales with leg length).
  const stride = ((p.feel && p.feel.stride) || 1) * MOCAP_RETARGET.kL;
  if (p.act.mc_walk) p.act.mc_walk.timeScale = clamp(sp / 1.35, 0.35, 1.5) * plantLock / stride;
  if (p.act.mc_jog) p.act.mc_jog.timeScale = clamp(sp / 2.70, 0.55, 1.55) * plantLock / stride;
  if (p.act.mc_run) p.act.mc_run.timeScale = (air ? 0.15 : clamp(sp / 5.20, 0.7, 1.65)) * plantLock / stride;
  if (p.act.mc_run_fast) p.act.mc_run_fast.timeScale = (air ? 0.15 : clamp(sp / 6.4, 0.75, 1.7)) * plantLock / stride;
  if (!air) syncLocoPhase(p, ['mc_walk','mc_jog','mc_run','mc_run_fast'], dt);
}

function blendLocomotion(p, dt) {
  const sp = Math.hypot(p.vel.x, p.vel.z), air = p.y > 0.05 || (p.state === 'dunk' && p.sd && p.sd.phase !== 'gather');
  const turbo = !!(p.intent && p.intent.turbo) || !!(p.ai && p.ai.turbo);
  // Wider, phase-aligned overlaps: idle / walk / jog (walk+run) / run / sprint.
  const settling = !air && sp < 1.20 && (!(p.intent) || Math.hypot(p.intent.x, p.intent.z) < 0.08);
  // hooper32: bands keep each clip within ~0.6-1.6x of its measured stride speed (walk 0.93, run 2.37, sprint 3.40 m/s).
  // hooper32: gait + cadence follow the ACTUAL ground speed (pos delta). A player pinned by a screen/box-out keeps
  // vel but does not travel → legs must not run in place (treadmill) or the planner shuffles.
  { const gx = p._gsx, gz = p._gsz; p._gsx = p.pos.x; p._gsz = p.pos.z;
    let g = (gx == null || dt <= 1e-4) ? sp : Math.hypot(p.pos.x - gx, p.pos.z - gz) / dt; if (g > 12) g = sp;
    p._gs = p._gs == null ? g : damp(p._gs, g, 10, dt); }
  const spG = Math.min(sp, p._gs + 0.12);
  let wI = air ? 0.12 : (spG < 0.10 || settling && spG < 0.40 ? 1 : locoWeight(spG, 0.0, 0.0, 0.55));
  // hooper33: walk stays exclusive through ~1.5 m/s (measured walk clip 0.93 m/s). Run/flight
  // used to fade in at 1.15, so a "walk" at 1.5 m/s was half-run with both feet off the floor.
  let wW = air ? 0 : locoWeight(spG, 0.08, 1.00, 2.05);
  let wR = air ? 0.10 : locoWeight(spG, 1.60, 2.55, 4.40);
  let wS = (!air && p.act.sprint && (turbo || spG > 3.4)) ? locoWeight(spG, 3.10, 4.30, 14) : 0;
  if (settling) { wW *= clamp(sp / 0.9, 0, 1); wR = 0; wS = 0; if (sp < 0.55) { wI = 1; wW = 0; } }
  let sum = wI + wW + wR + wS;
  if (sum > 0.001) { wI /= sum; wW /= sum; wR /= sum; wS /= sum; }
  else { wI = air ? 0.2 : 1; }

  // Directional gait awareness: backpedal (reverse walk/run) & defensive/open-hip lateral strafe
  const fxB = Math.sin(p.face), fzB = Math.cos(p.face);
  const rxB = Math.cos(p.face), rzB = -Math.sin(p.face);
  const velF = p.vel.x * fxB + p.vel.z * fzB;
  const velS = p.vel.x * rxB + p.vel.z * rzB;
  const backpedal = !air && !p.sliding && (p.backpedaling || (velF < -0.45 && Math.abs(velF) > Math.abs(velS) * 0.78));
  if (backpedal) { wS = 0; }
  let wSL = 0, wSR = 0;
  // hooper31: slide clips only in a low-speed on-ball defensive shuffle. Never above ~2 m/s.
  if (!air && p.sliding && sp < 2.05 && (p.act.slide_l || p.act.slide_r)) {
    const latAmt = clamp((Math.abs(velS) / Math.max(0.4, sp) - 0.20) * 1.4, 0.35, 0.85);
    if (velS >= 0) wSR = latAmt; else wSL = latAmt;
    const keep = 1 - latAmt * 0.88;
    wI *= keep; wW *= keep; wR *= keep; wS *= keep;
    const s2 = wI + wW + wR + wS + wSL + wSR;
    if (s2 > 0.001) { wI /= s2; wW /= s2; wR /= s2; wS /= s2; wSL /= s2; wSR /= s2; }
  }

  let wD = 0, wDL = 0, wDU = 0, wDLU = 0;
  let wIl = 0, wWl = 0, wRl = 0, wSl = 0;
  const shooting = (p.pose && (p.pose.shoot > 0.35 || p.pose.dunk > 0.35)) || p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop';
  const xover = !!(p.move && (p.move.type === 'crossover' || p.move.type === 'legs' || p.move.type === 'behind'));
  // Loop the Mixamo dribble autonomously whenever the handler is on the floor with a live dribble
  // (stand, walk, run, or cut). Crossovers, gathers, and shots give the arms to procedural pose instead.
  const dribbling = !!(p.hasBall && p.liveDribble && !p.pivotOn && (p.act.dribble || p.act.dribble_upper || p.act.mc_dribble || p.act.mc_dribble_move) && !shooting && !xover && !air && (p.state === 'move' || p.state === 'stun'));
  // Full in-place dribble when stationary/slow; spine-up layer over loco legs when moving.
  const slow = dribbling ? clamp(1 - (sp - 0.55) / 1.05, 0, 1) : 0;
  if (dribbling) {
    let left = 0, right = 0;
    if (p.hand > 0) left = 1;
    else right = 1;
    wD = right * slow;
    wDL = left * slow;
    wDU = right * (1 - slow);
    wDLU = left * (1 - slow);
    const lower = 1 - slow;
    if (lower > 0.001) {
      wIl = wI * lower; wWl = wW * lower; wRl = wR * lower; wSl = wS * lower;
      wI *= slow; wW *= slow; wR *= slow; wS *= slow;
    }
    // Prefer a single dribble clip at low speed so full-body dribble and dribble_upper don't both write the arms.
    if (sp < 1.15) { wD += wDU; wDL += wDLU; wDU = 0; wDLU = 0; wI = 0; wW = 0; wR = 0; wS = 0; wIl = 0; wWl = 0; wRl = 0; wSl = 0; }
    else if (slow > 0.85 && sp < 0.55) { wI = 0; wW = 0; wR = 0; wS = 0; wIl = 0; wWl = 0; wRl = 0; wSl = 0; }
  } else if (xover && !shooting && !air) {
    // Loco legs only — crossover arm pose is the sole arm owner.
    wIl = wI; wWl = wW; wRl = wR; wSl = wS;
    wI = 0; wW = 0; wR = 0; wS = 0;
  }

  if (p.act.jump || p.act.jump_lower) {
    const want = air && (p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop' || (p.poseT && p.poseT.block > 0.4) || (p.pose && p.pose.block > 0.4));
    if (want && !p._jumpClip) {
      if (p.act.jump_lower) { p.act.jump_lower.reset(); p.act.jump_lower.play(); }
      else if (p.act.jump) { p.act.jump.reset(); p.act.jump.play(); }
      p._jumpClip = true;
    }
    if (!air) p._jumpClip = false;
    const useLower = !!(p.act.jump_lower);
    setActW(p, 'jump', (p._jumpClip && !useLower) ? 0.9 : 0, dt, 6);
    setActW(p, 'jump_lower', (p._jumpClip && useLower) ? 0.9 : 0, dt, 6);
  }
  if (p.act.land || p.act.land_lower) {
    const wantLand = ((p.stumbleT || 0) > 0.18) || ((p.landT || 0) > 0.08 && !air);
    if (wantLand && !p._landClip) {
      if (p.act.land_lower) { p.act.land_lower.reset(); p.act.land_lower.play(); }
      else if (p.act.land) { p.act.land.reset(); p.act.land.play(); }
      p._landClip = true;
    }
    if (!wantLand) p._landClip = false;
    const useLower = !!(p.act.land_lower);
    setActW(p, 'land', (p._landClip && !useLower) ? 0.85 : 0, dt, 6);
    setActW(p, 'land_lower', (p._landClip && useLower) ? 0.85 : 0, dt, 6);
  }
  if (p.act.cheer) {
    // hooper33: the Mixamo cheer clip is a both-arms-up T-pose. Procedural fist/point owns cheers.
    p._cheerClip = false;
    setActW(p, 'cheer', 0, dt, 8);
  }
  // When CMU mocap loco is present, snap Mixamo full-body idle/walk/run/sprint off.
  // Previously blendLocomotion wrote those weights and applyMocapBlend only faded them
  // later in the same frame, leaving Mixamo run at ~0.4 and fighting the mocap arms.
  const hasMcLoco = !!(p.act.mc_jog || p.act.mc_run || p.act.mc_walk || p.act.mc_run_fast || p.act.mc_idle);
  // hooper23: keep Mixamo idle/walk/run/sprint weights. CMU full-body loco is zeroed in
  // applyMocapBlend (broken retarget). Pass the Mixamo weights through for any leftover use.
  const mcWI = wI, mcWW = wW, mcWR = wR, mcWS = wS;
  // Crossfades ~0.2s (k≈5) so clip and layer changes don't snap; jump/land a touch quicker but still blended.
  // r1: the human changes speed ~2x faster than the AI; his gait clips cross-fade faster to match (else run legs at a stop).
  const lk = p._uResp ? FEEL.locoK : 1;
  setActW(p, 'idle', wI, dt, (settling ? 4.0 : 3.4) * lk);
  // Inertialization-style fade, half-life ≈ 0.12 s (research §4.3).
  setActW(p, 'walk', wW, dt, 4.2 * lk);
  setActW(p, 'run', wR, dt, 4.2 * lk);
  setActW(p, 'sprint', wS, dt, 3.8 * lk);
  setActW(p, 'idle_lower', wIl, dt, (settling ? 4.4 : 4.0) * lk);
  setActW(p, 'walk_lower', wWl, dt, 4.2 * lk);
  setActW(p, 'run_lower', wRl, dt, 4.2 * lk);
  setActW(p, 'sprint_lower', wSl, dt, 3.8 * lk);
  const dribK = (shooting || xover) ? 9 : 4.2;
  // v3t: Rohr crossover (upper body) placed by move progress; fade in with the dribble's fade-out rate and out with its
  // fade-in rate so the summed arm weight stays ~1 (no bind-pose dip = no pop at the hand switch).
  if (p.act.bb_xo) {
    const m = p.move, on = !!(BB.on && m && m.type === 'crossover' && !shooting && !air);
    if (on && p._bbXo !== m) { p._bbXo = m; p._bbXoN = m.from > 0 ? 'bb_xo_l' : 'bb_xo'; }
    const nm = p._bbXoN || 'bb_xo';
    for (const n of ['bb_xo', 'bb_xo_l']) {
      const a = p.act[n]; if (!a) continue;
      if (n === nm && p._bbXo) { a.timeScale = 0; if (on) a.time = bbXoTime(clamp(m.t / m.D, 0, 1)); }
      setActW(p, n, (on && n === nm) ? 1 : 0, dt, on ? 9 : 4.2);
    }
    if (!on && p._bbXo && p.act[nm].getEffectiveWeight() < 0.01) p._bbXo = null;
  }
  setActW(p, 'dribble', wD, dt, dribK);
  setActW(p, 'dribble_l', wDL, dt, dribK);
  setActW(p, 'dribble_upper', wDU, dt, dribK);
  setActW(p, 'dribble_l_upper', wDLU, dt, dribK);
  setActW(p, 'slide_l', wSL, dt, wSL > 0.02 ? 4 : 8);
  setActW(p, 'slide_r', wSR, dt, wSR > 0.02 ? 4 : 8);
  // hooper32: animation-driven gait phase. One phase (0 = left strike) advances by distance / blended measured cycle
  // length; every loco clip is placed at that phase (timeScale 0), so stance feet move at exactly ground speed.
  const gaitDir = backpedal ? -1 : 1;
  const legL = p._legL || (p.bones && p.bones.lUp ? (p._legL = legLenOf(p)) : 0.95);
  const GC = GAIT.clips;
  if (GAIT.ready && GC.walk && GC.run) {
    // Stride length the legs actually show = mixer-effective loco weights over EVERY action that poses the legs
    // (three.js normalises when the sum ≥ 1, else fills with bind pose) → stance foot speed == ground speed.
    if (!p._legActs) { p._legActs = []; for (const n in p.act) { const c = p.act[n].getClip && p.act[n].getClip(); if (c && c.tracks.some(t => /(Leg|Foot)\./.test(t.name))) p._legActs.push(p.act[n]); } }
    let legSum = 0; for (const a of p._legActs) if (a.enabled) legSum += a.getEffectiveWeight();
    const ew = n => (p.act[n] ? p.act[n].getEffectiveWeight() : 0);
    const gw = { walk: ew('walk') + ew('walk_lower'), run: ew('run') + ew('run_lower'), sprint: ew('sprint') + ew('sprint_lower') };
    const norm = Math.max(1, legSum);
    let Lb = 0, hov = 0, cad = 0, lw = 0;
    const kA = (p._ft && p._ft.kA) || 1;
    for (const n in gw) if (GC[n]) { Lb += (gw[n] / norm) * GC[n].LPerLeg * legL * kA; hov += (gw[n] / norm) * GC[n].hoverPerLeg * legL; cad += gw[n] / GC[n].cyc; lw += gw[n]; }
    p._hoverDrop = hov;
    // clamp cadence to what the gait supports (<=1.7x authored blend cadence); IK steps absorb the rest
    const moveW = lw / norm;
    if (!air && moveW > 0.03 && Lb > 1e-3) {
      const rate = Math.min(spG / Lb, 1.7 * cad / Math.max(1e-4, lw));
      p._gph = ((((p._gph || 0) + gaitDir * rate * dt) % 1) + 1) % 1;
    }
    const ph = p._gph || 0;
    const place = (name, base) => {
      const a = p.act[name], c = GC[base]; if (!a || !c) return;
      a.timeScale = 0;
      const ci = Math.floor((a.time || 0) / c.cyc) % c.k;
      a.time = Math.min(c.dur - 1e-4, (ci + ((ph + c.off) % 1)) * c.cyc);
    };
    for (const n of ['walk', 'run', 'sprint']) { place(n, n); place(n + '_lower', n); }
    // defensive slide: step-together cadence matched to lateral travel
    if (!air && (wSL > 0.02 || wSR > 0.02) && GC.slide_l) {
      const Ls = GC.slide_l.LPerLeg * legL * Math.max(0.15, (ew('slide_l') + ew('slide_r')) / norm) * ((p._ft && p._ft.kS) || 1);
      p._sph = ((((p._sph || 0) + (spG / Math.max(0.3, Ls)) * dt) % 1) + 1) % 1;
      for (const n of ['slide_l', 'slide_r']) { const a = p.act[n], c = GC[n]; if (!a || !c) continue; a.timeScale = 0; a.time = Math.min(c.dur - 1e-4, ((p._sph + c.off) % 1) * c.cyc); }
    }
    // clip contact probability per foot (weighted contact curves; any other leg-posing action counts as planted)
    { let nL = 0, nR = 0, den = 0;
      const add = (w, c, ph) => { if (w < 0.01 || !c || !c.cL) return; const bi = Math.min(31, Math.floor((((ph + c.off) % 1 + 1) % 1) * 32)); nL += w * c.cL[bi]; nR += w * c.cR[bi]; den += w; };
      add(gw.walk, GC.walk, p._gph || 0);
      // Walk speed: ignore run/sprint flight gaps so lockFeet sees real double-support contact.
      if (spG >= 1.50) { add(gw.run, GC.run, p._gph || 0); add(gw.sprint, GC.sprint, p._gph || 0); }
      add(ew('slide_l'), GC.slide_l, p._sph || 0); add(ew('slide_r'), GC.slide_r, p._sph || 0);
      const rest = Math.max(0, legSum - den); nL += rest; nR += rest; den += rest;
      p._cp = den > 0.05 ? { L: nL / den, R: nR / den } : { L: 1, R: 1 }; }
  } else {
    const cycle = 1.6;
    for (const n of ['run', 'run_lower', 'sprint', 'sprint_lower', 'walk', 'walk_lower']) if (p.act[n]) p.act[n].timeScale = (air ? 0.12 : clamp(sp / cycle, 0.55, 1.85)) * gaitDir;
  }
  // Phase-sync the dribble to the ball bounce (hand is lowest when dribT fractional part is 0.5).
  // Baked clip: first bounce at frame 11 / 30 fps, three bounces over 2.1s (period 0.7s).
  if (dribbling) {
    // Bounce-sync only the clips that are actually weighted. Never freeze a full-body
    // move/run clip at timeScale=0 — that was the running-dribble arm/leg freeze.
    const DS = (MX2.on && MX2.drib) ? MX2.drib : { t0: 11 / 30, per: 0.7 };
    const holdF = 0.31; // v3t: fixed release phase (rate-driven hold shifted the target every frame = arm jitter)
    const tWant = (BB.on && BB.drib) ? bbDribTime(p.dribT, holdF) : DS.t0 + (p.dribT - 0.5) * DS.per;
    for (const n of ['dribble', 'dribble_l', 'dribble_upper', 'dribble_l_upper', 'mc_dribble', 'mc_dribble_back', 'mc_dribble_upper']) {
      const a = p.act[n]; if (!a) continue;
      const dur = a.getClip().duration;
      if (dur <= 1e-4) continue;
      const target = ((tWant % dur) + dur) % dur;
      // v3t: an action fading in starts on the ball phase (was: stale time chased in mid-blend = hand sweep after a crossover)
      if ((a.getEffectiveWeight() || 0) < 0.3) { a.time = target; a.timeScale = 0; continue; }
      let err = target - a.time;
      if (err > dur * 0.5) err -= dur;
      if (err < -dur * 0.5) err += dur;
      a.time = (a.time + err * (1 - Math.exp(-12 * dt)) + dur) % dur;
      a.timeScale = 0;
    }
  }
  // Speed-sync strafe clips to lateral travel so feet don't skate (clip ref ≈ 1.06 m/s).

  applyMocapBlend(p, dt, sp, air, mcWI, mcWW, mcWR, mcWS, wSL, wSR, dribbling, shooting, xover);
  p.mixer.update(dt);
}
// v3x: dunk smoothing — the Rohr take's arm swing is compressed into the gather and the IK/hang targets change fast,
// so during a dunk (plus a short tail) the torso/arm bone rotations are low-passed (≈45 ms) → no single-frame hand pops.
function dunkSmooth(p, dt) {
  const B = p.bones; if (!B || !dt) return;
  const on = p.state === 'dunk';
  if (on) p._dsTail = 0.30; else p._dsTail = Math.max(0, (p._dsTail || 0) - dt);
  if (!on && !p._dsTail) { p._dsq = null; return; }
  if (!p._dsb) { const g = n => p.model && p.model.getObjectByName('mixamorig' + n);
    p._dsb = [B.spine, B.spine2, B.neck, g('RightShoulder'), B.rArm, B.rFore, B.rHand, g('LeftShoulder'), B.lArm, B.lFore, B.lHand].filter(Boolean); }
  const bs = p._dsb;
  if (!p._dsq) { p._dsq = bs.map(b => b.quaternion.clone()); if (B.hips) p._dsHp = B.hips.position.clone(), p._dsHq = B.hips.quaternion.clone(); return; }
  // v4a: softer arm filter for the first ~0.3 s of the flight (the takeoff arm swing stepped the hand 15-18 cm a frame
  // relative to the body); full rate again by the reach/hang so the rim timing is unchanged.
  const ph = on && p.sd ? p.sd.phase : null;
  if (ph === 'fly') p._dsFly = (p._dsFly || 0) + dt; else p._dsFly = ph === 'gather' ? 0 : 9;
  const rate = p._dsFly < 0.45 ? lerp(5.5, 13, clamp(p._dsFly / 0.45, 0, 1)) : 13;
  let a = 1 - Math.exp(-dt * rate);
  if (!on) a = a + (1 - a) * (1 - p._dsTail / 0.30); // fade the filter out over the tail
  for (let i = 0; i < bs.length; i++) { const q = p._dsq[i]; q.slerp(bs[i].quaternion, a); bs[i].quaternion.copy(q); }
  // v4a: the gather->fly clip switch also snaps the hips (crouch -> extension); ease it over the takeoff only.
  if (B.hips && p._dsHp) { const ah = p._dsFly < 0.25 ? 1 - Math.exp(-dt * lerp(9, 30, clamp(p._dsFly / 0.25, 0, 1))) : 1;
    p._dsHp.lerp(B.hips.position, ah); p._dsHq.slerp(B.hips.quaternion, ah); B.hips.position.copy(p._dsHp); B.hips.quaternion.copy(p._dsHq); }
  if (p.g) p.g.updateMatrixWorld(true);
}
// v3y: final clearance pass (after the filter): if the wrist / forearm / palm of a dunking hand would touch the rim ring, rim bracket
// or glass, re-aim that arm at a point pushed out along the clearance gradient. Weight grows with the violation (continuous, no snap).
const _dcAx = new THREE.Vector3();
function dunkClear(p) {
  if (p.state !== 'dunk' || !p.sd || !p.sd.bb || p.sd.phase === 'gather') return;
  if (!p._dcl) { p._dcl = {}; for (const h of [-1, 1]) { const hb = h < 0 ? p.bones.rHand : p.bones.lHand, fingers = [], knuck = [];
      if (hb) hb.traverse(o => { if (o === hb) return; if (/(Thumb|Index|Middle|Ring|Pinky)1$/.test(o.name)) knuck.push(o); else if (/(Thumb|Index|Middle|Ring|Pinky)[2-4]$/.test(o.name)) fingers.push(o); });
      // skinned arm vertices (dominant bone = this forearm/hand/finger), thinned to ~150 per hand, for the mesh-level clearance pass
      const verts = [], side = h < 0 ? 'Right' : 'Left';
      p.model.traverse(o => { if (!o.isSkinnedMesh || !o.geometry.attributes.skinIndex || /jersey|short/i.test(o.name)) return;
        const si = o.geometry.attributes.skinIndex, sw = o.geometry.attributes.skinWeight, bn = o.skeleton.bones, c = [];
        for (let i = 0; i < si.count; i++) { let best = 0, bw = -1; for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
          if (bw > 0.5 && bn[best] && bn[best].name.indexOf(side) >= 0 && /(ForeArm|Hand)/.test(bn[best].name)) c.push(i); }
        const st = Math.max(1, Math.floor(c.length / 150)), idx = []; for (let i = 0; i < c.length; i += st) idx.push(c[i]); if (idx.length) verts.push([o, idx]); });
      p._dcl[h] = { fore: h < 0 ? p.bones.rFore : p.bones.lFore, hand: hb, fingers, knuck, verts }; } }
  rimClrBegin(p.team);
  for (const hand of [-1, 1]) {
    const D = p._dcl[hand]; if (!D.fore || !D.hand) continue;
    for (let it = 0; it < 6; it++) {
      D.hand.updateMatrixWorld(true); D.hand.getWorldPosition(_v2); D.fore.getWorldPosition(_v3); let worst = 9, gx = 0, gy = 0, gz = 0, px = 0, py = 0, pz = 0;
      // f = how much of a push at the wrist moves this probe (the wrist moves 1:1, the mid-forearm about half)
      const chk = (pt, r, f) => { let c = rimClr(p.team, pt, r, _sv), x = _sv.x, y = _sv.y, z = _sv.z;
        if (_rcp.y < 0.01 && _rcp.y > -0.6) { const rh = Math.hypot(_rcp.x, _rcp.z) || 1e-6, cn = rh - RIM_R - r * 0.4; if (cn < c) { c = cn; if (rh > 0.05) { x = _rcp.x / rh; z = _rcp.z / rh; } else { x = -Math.sign(hoopParts[p.team].s); z = 0; } y = 0; } } // inside the net volume below the rim
        c = (c - 0.014) / f + 0.014; if (c < worst) { worst = c; gx = x; gy = y; gz = z; px = pt.x; py = pt.y; pz = pt.z; } };
      for (const t of [1, 0.8, 0.6, 0.4, 0.2]) { _v1.copy(_v3).lerp(_v2, t); chk(_v1, 0.048, Math.max(0.35, t)); }
      for (const o of D.knuck) { o.getWorldPosition(_v1); chk(_v1, 0.030, 1); }
      for (const o of D.fingers) { o.getWorldPosition(_v1); chk(_v1, 0.016, 1); }
      for (const [mo, idx] of D.verts) { mo.updateWorldMatrix(true, false); mo.skeleton.update(); for (const i of idx) { mo.getVertexPosition(i, _v1); _v1.applyMatrix4(mo.matrixWorld); chk(_v1, 0.006, 1); } }
      if (worst >= 0.014) break;
      const wgt = clamp((0.014 - worst) / 0.02, 0.6, 1), dd = Math.min(0.25, 0.024 - worst);
      _d1.set(_v2.x + gx * dd, _v2.y + gy * dd, _v2.z + gz * dd); ikArm2(p, hand, _d1, wgt, dunkPole(p, hand, _dpV));
    }
    armHand(p, hand, null, 0, 45); // v3z: re-apply the wrist/hand-twist limits after the smoothing + clearance passes
  }
  _rcLive = -1;
}
function animatePlayer(p, dt) {
  blendLocomotion(p, dt);
  p.g.position.set(p.pos.x, p.y, p.pos.z); p.g.rotation.y = p.face;
  posePlayer(p, dt); dunkSmooth(p, dt); dunkClear(p); dunkArmFade(p, dt);
}

// ------------------------------------------------------------------ ball
const ballTex = canvasTex(1024, 512, (g, w, h) => {
  const grd = g.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, '#e07a32'); grd.addColorStop(0.5, '#c65318'); grd.addColorStop(1, '#a84312');
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) {
    const n = Math.random(); g.fillStyle = n < 0.5 ? 'rgba(80,25,8,0.28)' : 'rgba(255,190,130,0.16)';
    g.beginPath(); g.arc(x + 1, y + 1, n < 0.7 ? 1.1 : 0.6, 0, 7); g.fill();
  }
  g.strokeStyle = '#140a06'; g.lineWidth = 10; g.lineCap = 'round';
  g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
  for (const x of [w * 0.25, w * 0.75]) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
  for (const x0 of [0, w / 2]) { g.beginPath(); for (let y = 0; y <= h; y += 2) { const x = x0 + w * 0.25 + Math.sin(y / h * Math.PI) * w * 0.17 * (x0 ? -1 : 1); y ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }
  g.strokeStyle = 'rgba(255,210,160,0.18)'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, h / 2 - 7); g.lineTo(w, h / 2 - 7); g.stroke();
});
const ballU = { uFire: { value: 0 }, uTime: { value: 0 } };
const ballMat = new THREE.MeshStandardMaterial({ map: ballTex, roughness: 0.5, metalness: 0.04, bumpMap: ballTex, bumpScale: 0.85, envMapIntensity: 0.7 });
ballMat.onBeforeCompile = sh => {
  Object.assign(sh.uniforms, ballU);
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uFire; uniform float uTime;')
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      if (uFire > 0.0) { vec3 n = normalize(vNormal); float f = sin(n.x * 9.0 + uTime * 13.0) * sin(n.y * 11.0 - uTime * 17.0) * sin(n.z * 7.0 + uTime * 9.0);
        float fl = clamp(0.55 + 0.45 * f, 0.0, 1.0); totalEmissiveRadiance += uFire * mix(vec3(0.9, 0.16, 0.0), vec3(1.7, 0.7, 0.08), fl) * (0.5 + 0.5 * fl); }`);
};
const ballMesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 36, 26), ballMat);
ballMesh.castShadow = true; world.add(ballMesh);
const ball = { pos: V3(0, 1, 0), prev: V3(0, 1, 0), vel: V3(), owner: null, state: 'held', shot: null, pass: null, lastTeam: 0, restrict: -1, restrictT: 0, spin: V3(), dunk: null, groundHits: 0 };

// ------------------------------------------------------------------ GPU particles (fire, embers, smoke, sparks)
const PN = 1400;
const pGeo = new THREE.BufferGeometry();
const pA = { start: new Float32Array(PN * 3), vel: new Float32Array(PN * 3), info: new Float32Array(PN * 4) }; // birth, life, size, type
for (let i = 0; i < PN; i++) { pA.info[i * 4] = -99; pA.info[i * 4 + 1] = 1; }
pGeo.setAttribute('position', new THREE.BufferAttribute(pA.start, 3));
pGeo.setAttribute('aVel', new THREE.BufferAttribute(pA.vel, 3));
pGeo.setAttribute('aInfo', new THREE.BufferAttribute(pA.info, 4));
const pU = { uTime: { value: 0 }, uScale: { value: 400 } };
const pMat = new THREE.ShaderMaterial({
  uniforms: pU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `uniform float uTime; uniform float uScale; attribute vec3 aVel; attribute vec4 aInfo; varying float vAge; varying float vType;
    void main(){ float age = (uTime - aInfo.x) / max(aInfo.y, 0.001); vAge = age; vType = aInfo.w;
      if (age < 0.0 || age > 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
      float t = uTime - aInfo.x; vec3 p = position + aVel * t;
      if (aInfo.w < 0.5) p.y += 1.6 * t * t; else if (aInfo.w < 1.5) p.y += 0.5 * t * t; else if (aInfo.w > 2.5) p.y -= 4.0 * t * t;
      vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
      float sz = aInfo.z * (aInfo.w < 0.5 ? (1.0 - age * 0.7) : aInfo.w < 2.5 && aInfo.w > 1.5 ? (0.5 + age) : (1.0 - age));
      gl_PointSize = sz * uScale / -mv.z; }`,
  fragmentShader: `varying float vAge; varying float vType;
    void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); if (d > 0.5) discard; float s = smoothstep(0.5, 0.0, d);
      vec3 col; float a;
      if (vType < 0.5) { col = mix(vec3(2.6, 1.3, 0.3), mix(vec3(2.2, 0.5, 0.04), vec3(0.7, 0.06, 0.0), smoothstep(0.45, 1.0, vAge)), smoothstep(0.0, 0.3, vAge)); a = s * (1.0 - vAge); }
      else if (vType < 1.5) { col = vec3(2.2, 0.8, 0.12) * (1.0 - vAge * 0.6); a = smoothstep(0.5, 0.15, d) * (1.0 - vAge); }
      else if (vType < 2.5) { col = vec3(0.10, 0.08, 0.07); a = s * 0.35 * (1.0 - vAge); }
      else { col = vec3(2.6, 2.4, 2.0); a = smoothstep(0.5, 0.1, d) * (1.0 - vAge); }
      gl_FragColor = vec4(col * a, a); }`,
});
const pPoints = new THREE.Points(pGeo, pMat); pPoints.frustumCulled = false; pPoints.renderOrder = 5; world.add(pPoints);
let pHead = 0, pDirty = false, simTime = 0;
function emit(x, y, z, vx, vy, vz, life, size, type) {
  const i = pHead; pHead = (pHead + 1) % PN;
  pA.start[i * 3] = x; pA.start[i * 3 + 1] = y; pA.start[i * 3 + 2] = z;
  pA.vel[i * 3] = vx; pA.vel[i * 3 + 1] = vy; pA.vel[i * 3 + 2] = vz;
  pA.info[i * 4] = simTime; pA.info[i * 4 + 1] = life; pA.info[i * 4 + 2] = size; pA.info[i * 4 + 3] = type; pDirty = true;
}
// hooper29: upload only the slots written since the last flush (was the full 1400-particle buffers every frame on fire).
let pFlushFrom = 0;
function flushParticles() {
  if (!pDirty) return; pDirty = false;
  const a0 = pFlushFrom, a1 = pHead; pFlushFrom = pHead;
  const ranges = a1 > a0 ? [[a0, a1 - a0]] : [[a0, PN - a0], [0, a1]];
  for (const [k, n] of [['position', 3], ['aVel', 3], ['aInfo', 4]]) {
    const at = pGeo.attributes[k];
    if (at.clearUpdateRanges) { at.clearUpdateRanges(); for (const [st, c] of ranges) if (c > 0) at.addUpdateRange(st * n, c * n); }
    at.needsUpdate = true;
  }
}
function fireBurst(c, n = 70) {
  for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, r = Math.random() * 0.22;
    emit(c.x + Math.cos(a) * r, c.y - 0.1, c.z + Math.sin(a) * r, Math.cos(a) * rand(0.5, 2.6), rand(-4.2, -0.4), Math.sin(a) * rand(0.5, 2.6), rand(0.4, 0.95), rand(0.22, 0.5), 0); }
  for (let i = 0; i < 55; i++) emit(c.x, c.y - 0.2, c.z, rand(-3.4, 3.4), rand(-2, 3.4), rand(-3.4, 3.4), rand(0.6, 1.4), rand(0.03, 0.08), 1);
  for (let i = 0; i < 18; i++) emit(c.x, c.y, c.z, rand(-1.2, 1.2), rand(-1, 0.2), rand(-1.2, 1.2), rand(0.5, 1.0), rand(0.2, 0.4), 2);
  sparks(c, 28);
}
function sparks(c, n = 20) { for (let i = 0; i < n; i++) emit(c.x, c.y, c.z, rand(-3.5, 3.5), rand(0.2, 5), rand(-3.5, 3.5), rand(0.25, 0.55), rand(0.03, 0.07), 3); }
function landDust(p) {
  const x = p.pos.x, z = p.pos.z;
  for (let i = 0; i < 10; i++) { const a = Math.random() * 6.283, r = rand(0.15, 0.7);
    emit(x, 0.03, z, Math.cos(a) * r, rand(0.05, 0.35), Math.sin(a) * r, rand(0.28, 0.55), rand(0.12, 0.28), 2); }
}
const _fireLast = V3(), _fireP = V3(); let _fireHad = false;
function emitBallFire(dt, at) {
  // hooper28: flames sit on the RENDERED ball (not the sim point) and the ember trail is laid along the
  // segment the ball covered since the last frame, so fast passes/shots leave a continuous ribbon instead of dots.
  const rate = (options.quality === 'low' ? 200 : options.quality === 'medium' ? 320 : 420) * (LITE ? 0.6 : 1);
  const p = at || ball.pos, v = ball.vel;
  if (!_fireHad || _fireLast.distanceToSquared(p) > 9) _fireLast.copy(p);
  const seg = _fireLast.distanceTo(p);
  const n = Math.min(LITE ? 18 : 40, Math.ceil(dt * rate + seg * (LITE ? 12 : 22)));
  for (let i = 0; i < n; i++) {
    const f = (i + Math.random()) / n; _fireP.lerpVectors(_fireLast, p, f);
    const a = Math.random() * 6.283, b = Math.random() * 3.14, r = BALL_R * rand(0.4, 1.1);
    const age = 1 - f; // older samples start smaller / shorter-lived so the trail tapers behind the ball
    emit(_fireP.x + Math.cos(a) * Math.sin(b) * r, _fireP.y + Math.cos(b) * r, _fireP.z + Math.sin(a) * Math.sin(b) * r,
      -v.x * 0.16 + rand(-0.3, 0.3), -v.y * 0.08 + rand(0.5, 1.5), -v.z * 0.16 + rand(-0.3, 0.3),
      rand(0.26, 0.55) * (1 - age * 0.35), rand(0.22, 0.48) * (1 - age * 0.3), 0);
  }
  // embers: small bright sparks shed along the path, falling slowly
  const ne = Math.random() < dt * 40 + seg * 3 ? 2 : 0;
  for (let k = 0; k < ne; k++) { _fireP.lerpVectors(_fireLast, p, Math.random());
    emit(_fireP.x, _fireP.y, _fireP.z, rand(-0.6, 0.6) - v.x * 0.06, rand(0.3, 1.4), rand(-0.6, 0.6) - v.z * 0.06, rand(0.6, 1.3), rand(0.04, 0.08), 1); }
  if (Math.random() < dt * 8) emit(p.x, p.y + 0.15, p.z, rand(-0.2, 0.2), rand(0.5, 1.0), rand(-0.2, 0.2), rand(0.8, 1.3), rand(0.26, 0.46), 2);
  _fireLast.copy(p); _fireHad = true;
}

// ------------------------------------------------------------------ game state
const game = { state: 'menu', clock: 180, shotClock: 24, score: [0, 0], poss: 0, possT: 0, userIdx: 0, timeScale: 1, slowT: 0, shake: 0, hype: 0, over: false, sudden: false, target: 21, quarter: 1, overtime: false, arrow: 1, periodPending: false, breakKind: null, breakT: 0, events: [], aiLog: [], fps: 0, replay: null, pendingReplay: null, lightPulse: 0 };
const opp = t => 1 - t;
// hooper29: cached per-team lists (was a fresh players.filter() per call — hundreds of arrays per sim step from the AI/
// spacing loops → steady GC churn). Callers never mutate the result in place (they .slice()/.filter() before sorting).
const _teamC = [[], []]; let _teamK0 = null, _teamK9 = null, _teamN = -1;
const teamOf = t => {
  if (players.length !== _teamN || players[0] !== _teamK0 || players[players.length - 1] !== _teamK9) {
    _teamN = players.length; _teamK0 = players[0]; _teamK9 = players[players.length - 1];
    _teamC[0] = players.filter(p => p.team === 0); _teamC[1] = players.filter(p => p.team === 1);
  }
  return _teamC[t] || [];
};
const dist2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const hoopDist = p => dist2(p.pos, HOOP[p.team]);
const attackSign = t => HOOP[t].x > 0 ? 1 : -1;
const user = () => players[game.userIdx];
function isThree(p) {
  const H = HOOP[p.team], d = dist2(p.pos, H);
  if (Math.abs(p.pos.z) > CORNER_Z - 0.05 && Math.abs(p.pos.x) > Math.abs(H.x) - 2.8) return true;
  return d > THREE_R + 0.05;
}
let callTimer = 0;
// hooper28 (David 22:37/22:38): no pop-up text for gameplay events (blocks, steals, dunks, and-ones, streaks, fire...).
// The only event callout is the spoken "He's on fire!" line. Game-flow / referee banners and the play-name chip stay.
const CALLOUT_OK = /^(END OF|START OF|OVERTIME|SUDDEN DEATH|SHOT CLOCK|5 SECONDS|INBOUNDS|TRAVEL|FINAL|HALFTIME|FREE THROWS|3 FREE THROWS|[A-Z -]*FOUL|<span style="font-size:\.45em">PLAY:)/;
const callLog = [];
function callout(txt, sub = '', ms = 1300) {
  if (!txt) return;
  const okT = CALLOUT_OK.test(String(txt));
  if (callLog.length < 400) callLog.push([typeof simTime === 'number' ? +simTime.toFixed(2) : 0, String(txt).replace(/<[^>]+>/g, ''), okT ? 1 : 0]);
  if (!okT) return;
  // v4c: routine dead-ball notes (inbounds) go to the top ticker only, like a broadcast lower third; the big centre
  // callout over the court is kept for moments (fouls, end of quarter, free throws...). INBOUNDS showed twice at once.
  if (/^INBOUNDS/.test(String(txt))) { if (typeof pushPbp === 'function') pushPbp([txt, sub].filter(Boolean).join(' — '), 0.55); return; }
  const el = $('callout'); if (!el) return;
  el.innerHTML = txt + (sub ? `<small>${sub}</small>` : '');
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(callTimer);
  callTimer = setTimeout(() => el.classList.remove('show'), ms);
  if (typeof pushPbp === 'function') {
    const line = [txt, sub].filter(Boolean).join(' — ');
    pushPbp(line, ms >= 1400 ? 1 : 0.55);
  }
}
function pulseLights(amt = 1) { game.lightPulse = Math.max(game.lightPulse || 0, amt); }
function extinguishFire(p) {
  if (!p || !p.onFire) return;
  p.onFire = false; p.fireOpp = 0;
  showFireBadge(false, 'FIRE OUT'); AU.fireLoop(false);
  callout('FIRE OUT', lastName(p), 900);
}
function igniteFire(p) {
  if (!p || p.onFire) return;
  p.onFire = true; p.fireOpp = 0; p.fireBaskets = 0;
  showFireBadge(true); AU.sfx('fire'); AU.voice('onfire');
  callout("HE'S ON FIRE!", lastName(p), 1800);
  pulseLights(1);
  if (typeof AU.crowdBurst === 'function') AU.crowdBurst(1.2, p.team);
}
function lastName(p) { return (p.pd.name.match(/"(.+?)"/) || [])[1] || p.pd.name.split(/\s+/).pop(); }
function showFireBadge(on, text) {
  return; // hooper28: no "ON FIRE"/"FIRE OUT" text badge — the flaming ball + spoken line carry it.
  const el = $('firebadge'); if (!el) return;
  el.textContent = on ? 'ON FIRE' : (text || 'FIRE OUT');
  el.classList.toggle('hidden', false);
  el.classList.toggle('on', !!on);
  el.classList.toggle('out', !on);
  clearTimeout(showFireBadge._t);
  showFireBadge._t = setTimeout(() => { el.classList.add('hidden'); el.classList.remove('on', 'out'); }, on ? 2200 : 1100);
}
function showShotCard(timing, cover, tq, cq, extra) {
  const el = $('shotfb'); if (!el) return;
  const a = $('sftiming'), b = $('sfcover'), ch = $('sfchance'), arc = $('sfarc');
  if (a) { a.textContent = 'Timing: ' + timing; a.className = tq || ''; }
  if (b) { b.textContent = 'Coverage: ' + cover; b.className = cq || ''; }
  if (ch) {
    const pct = extra && Number.isFinite(extra.chance) ? Math.round(clamp(extra.chance, 0, 1) * 100) : null;
    ch.textContent = pct == null ? '' : ('Look: ' + pct + '%');
    ch.className = cq || '';
  }
  if (arc) {
    const c = extra && extra.contest != null ? extra.contest : 0;
    const ang = ((extra && extra.from) || 0) * 180 / Math.PI;
    const span = 40 + c * 100;
    arc.style.setProperty('--arc', span + 'deg');
    arc.style.setProperty('--rot', ang + 'deg');
    arc.style.color = c < 0.3 ? 'rgba(255,255,255,.9)' : c < 0.6 ? `hsl(28,90%,${70 - c * 20}%)` : `hsl(8,90%,${60 - c * 10}%)`;
    arc.style.opacity = String(0.35 + c * 0.6);
    arc.classList.toggle('hot', c >= 0.55);
  }
  el.classList.remove('hidden');
  clearTimeout(showShotCard._t);
  showShotCard._t = setTimeout(() => el.classList.add('hidden'), 1500);
}
const POP_EVENT = /^(NUTMEG|DENIED|NO LANE)$/;
function playPop(txt, ms = 900) {
  if (!txt || POP_EVENT.test(String(txt))) { if (txt && callLog.length < 400) callLog.push([typeof simTime === 'number' ? +simTime.toFixed(2) : 0, String(txt), 0]); return; }
  const el = $('playpop'); if (!el) return;
  el.textContent = txt; el.classList.remove('hidden');
  clearTimeout(playPop._t);
  playPop._t = setTimeout(() => el.classList.add('hidden'), ms);
}

function clearDunkCam() {
  game.dunkCam = null;
  if (game.pendingReplay && typeof startDunkReplay === 'function') {
    const who = game.pendingReplay; game.pendingReplay = null;
    startDunkReplay(who);
  } else if (!game.replay) game.timeScale = 1;
}
function noteMiss(p) {
  if (!p) return;
  p.streak = 0;
  p.threeStreak = 0;
  if (p.onFire) extinguishFire(p);
  if (typeof startMissReact === 'function') startMissReact(p, 0.85, 'frust');
}
function noteTurnover(p) {
  if (!p) return;
  p.streak = 0;
}

function launchVel(out, from, to, T) { out.subVectors(to, from).divideScalar(T); out.y += 0.5 * G * T; return out; }
function launchAtAngle(out, from, to, deg) {
  const hx = to.x - from.x, hz = to.z - from.z;
  const hd = Math.hypot(hx, hz) || 0.01;
  const dy = to.y - from.y;
  const th = deg * Math.PI / 180, c = Math.cos(th), si = Math.sin(th);
  const den = 2 * c * c * (hd * Math.tan(th) - dy);
  const v2 = den > 0.15 ? (G * hd * hd) / den : 0;
  if (!(v2 > 16)) return launchVel(out, from, to, 1.05);
  const v = Math.sqrt(v2);
  return out.set((hx / hd) * v * c, v * si, (hz / hd) * v * c);
}
function flashMake(ok) {
  const el = $('makeflash'); if (!el) return;
  el.classList.remove('show', 'miss');
  void el.offsetWidth;
  el.classList.add('show');
  if (!ok) el.classList.add('miss');
  clearTimeout(flashMake._t);
  flashMake._t = setTimeout(() => el.classList.remove('show', 'miss'), 240);
}

function giveBall(p, how) {
  if (game.state === 'ft' && how !== 'ft' && how !== 'sideline') return;
  const prevTeam = ball.owner ? ball.owner.team : ball.lastTeam;
  const prevOwner = ball.owner;
  const sh = ball.shot;
  const pa = ball.pass;
  if (sh && sh.shooter && sh.shooter !== p) noteMiss(sh.shooter);
  if (how !== 'ft' && how !== 'sideline' && typeof concludeMissedShot === 'function' && game.pendingFoul && game.pendingFoul.shooting) {
    concludeMissedShot();
    return;
  }
  else if (how === 'steal' || how === 'viol') noteTurnover(prevOwner || (pa && pa.from) || null);
  ball.owner = p; ball.state = 'held'; ball.shot = null; ball.pass = null; ball.lastTeam = p.team; ball.lastTouch = p; ball.restrict = -1; ball.groundHits = 0;
  // hooper26: a hand-off to a far player (restart, inbound, violation) put the ball in his hands one frame late, so it
  // rendered a frame at the old spot and then jumped. Place it at the new owner's chest now; the hold logic refines it.
  if (Math.hypot(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z) > (how === 'pass' ? 1.8 : 1.2)) { // v2o: a reached pass catch lerps in (catchFrom)
    ball.pos.set(p.pos.x + Math.sin(p.face) * 0.32, (p.y || 0) + 1.05, p.pos.z + Math.cos(p.face) * 0.32); ball.vel.set(0, 0, 0);
    if (ball.prev) ball.prev.copy(ball.pos); if (ball.prevR) ball.prevR.copy(ball.pos);
  }
  p.holdT = 0; p.dribT = 0; p.hand = p.hand || -1;
  const csp = Math.hypot(p.vel.x, p.vel.z);
  p.gathering = false; p.gatherSteps = 0; p.strideAcc = 0;
  p.move = null; p.spinOff = 0;
  if (how === 'pass' || how === 'rebound' || how === 'loose') {
    p.pivotOn = csp < 1.0;
    p.liveDribble = !p.pivotOn;
    if (p.pivotOn) { (p.pivotAt || (p.pivotAt = V3())).copy(p.pos); }
    p.catchDur = how === 'pass' ? 0.16 : 0.12;
    p.catchT = p.catchDur;
    const cf = (p.catchFrom || (p.catchFrom = V3())).copy(ball.prev || ball.pos);
    const cd = Math.hypot(cf.x - p.pos.x, cf.z - p.pos.z);
    if (cd > 2.2) { const k = 1.4 / cd; cf.x = p.pos.x + (cf.x - p.pos.x) * k; cf.z = p.pos.z + (cf.z - p.pos.z) * k; }
  } else if (how === 'start' || how === 'inbound') { p.pivotOn = false; p.liveDribble = true; p.catchT = 0; }
  else if (how === 'ft' || how === 'sideline') { p.pivotOn = true; p.liveDribble = false; p.catchT = 0; (p.pivotAt || (p.pivotAt = V3())).copy(p.pos); }
  else { p.catchT = 0; }
  if (game.poss !== p.team || how === 'steal' || how === 'rebound') {
    if (game.poss !== p.team) {
      game.poss = p.team; game.possT = 0; game.shotClock = 24;
      if (game.state === 'play' && typeof onPossessionFlip === 'function') onPossessionFlip(p.team);
    }
    else if (how === 'rebound') game.shotClock = Math.max(game.shotClock, 14);
  }
  // control follows the ball on offense; optional auto-switch on defense
  if (p.team === 0) game.userIdx = p.id;
  else if (options.autoSwitch) switchToNearest(p);
  if (how === 'rebound') p.stats.reb++;
  if (typeof maybePutback === 'function') maybePutback(p, how);
}
function switchToNearest(target) {
  let best = null, bd = 1e9; for (const q of teamOf(0)) { const d = dist2(q.pos, target.pos); if (d < bd && q.stun <= 0) { bd = d; best = q; } }
  if (best) game.userIdx = best.id;
}
function cycleUser() {
  const list = teamOf(0).slice().sort((a, b) => dist2(a.pos, ball.pos) - dist2(b.pos, ball.pos));
  let i = list.findIndex(q => q.id === game.userIdx); const next = list[(i + 1) % list.length];
  if (next) { game.userIdx = next.id; AU.sfx('pass', 0.4); }
}

// ------------------------------------------------------------------ shots
function shotWindows(p, c, fat) {
  // Every player shares a forgiving baseline. Shot rating only nudges ±10%.
  const rate = lerp(0.90, 1.10, clamp(p.r.shoot, 0, 1));
  let win = 0.118 * rate * lerp(1, 0.84, clamp(c || 0, 0, 1)) * lerp(1, 0.90, fat || 0);
  let good = 0.275 * rate * lerp(1, 0.87, clamp(c || 0, 0, 1)) * lerp(1, 0.92, fat || 0);
  if (p.team === 0 && !autoplayCpu()) { win *= (DIFF.homeWin || 1); good *= (DIFF.homeGood || 1); }
  // User-only widen (~1.65× / 1.55×). Never applied in autoplay, even if userIdx follows the ball.
  if (isHumanUser(p)) { win *= 1.65; good *= 1.55; }
  if (p.onFire) { win *= 1.22; good *= 1.12; }
  const floorWin = isHumanUser(p) ? 0.145 : 0.090;
  const floorGood = isHumanUser(p) ? 0.320 : 0.210;
  return { win: Math.max(floorWin, win), good: Math.max(floorGood, good), rate };
}
function callTravel(p, why) {
  if (!p || !p.hasBall || (p.cool || 0) > 0) return;
  p.cool = 1.1; p.pivotOn = false; p.gathering = false; p.liveDribble = false;
  AU.sfx('whistle'); playPop('TRAVEL', 1100);
  callout('TRAVEL', why || 'walked the pivot', 1100);
  noteTurnover(p);
  const d = teamOf(opp(p.team)).filter(q => q.stun <= 0).sort((a, b) => dist2(a.pos, p.pos) - dist2(b.pos, p.pos))[0];
  // hooper26: dead ball + sideline inbound (was an instant hand-off that teleported the ball up to 17 m).
  if (typeof queueInbound === 'function' && game.state === 'play') { ball.owner = null; ball.state = 'air'; ball.shot = null; ball.pass = null; ball.vel.set(0, 0, 0); queueInbound(opp(p.team), 'sideline', { near: { x: p.pos.x, z: p.pos.z } }); }
  else if (d) giveBall(d, 'viol');
  else { ball.owner = null; ball.state = 'air'; ball.shot = null; ball.pass = null; game.poss = opp(p.team); game.possT = 0; game.shotClock = 24; }
  if (game.state === 'play') { p.state = 'stun'; p.stun = 0.5; p.st = 0; p.sd = { away: V3(0, 0, 1), why: 'travel', fromY: p.y || 0 }; }
  if (p.id === game.userIdx) $('meter').classList.add('hidden');
}
function staminaOf(p) { return clamp(1 - (p.fatigue || 0), 0, 1); }
function coverTier(c) {
  if (c < 0.08) return { name: 'Wide Open', n: 0, cq: 'good' };
  if (c < 0.18) return { name: 'Open', n: 1, cq: 'good' };
  if (c < 0.30) return { name: 'Semi-Open', n: 2, cq: 'good' };
  if (c < 0.42) return { name: 'Light Contest', n: 3, cq: 'mid' };
  if (c < 0.55) return { name: 'Contested', n: 4, cq: 'mid' };
  if (c < 0.68) return { name: 'Heavy Contest', n: 5, cq: 'bad' };
  if (c < 0.82) return { name: 'Tight', n: 6, cq: 'bad' };
  return { name: 'Smothered', n: 7, cq: 'bad' };
}
function contest(p) {
  const H = HOOP[p.team]; let c = 0, from = 0;
  for (const d of teamOf(opp(p.team))) {
    const dd = dist2(d.pos, p.pos); if (dd > 2.2) continue;
    // Judge contest at this moment, and only fully count a defender who is in front of the shooter (no "ghost" side contests).
    const front = ((d.pos.x - p.pos.x) * (H.x - p.pos.x) + (d.pos.z - p.pos.z) * (H.z - p.pos.z)) > 0;
    if (!front && dd > 1.15) continue;
    const tired = lerp(1, 0.72, d.fatigue || 0);
    const hands = (d.y > 0.2 || (d.poseT && d.poseT.block > 0.3) || d.intense) ? 1.2 : ((d.poseT && d.poseT.def > 0.5) ? 1.0 : 0.62);
    const jump = d.y > 0.35 ? 1.35 : d.y > 0.15 ? 1.15 : 1;
    const v = (2.2 - dd) / 2.2 * (front ? 1 : 0.22) * (0.6 + d.r.def * 0.5) * hands * jump * tired * clamp(d.H / p.H, 0.85, 1.2);
    if (v > c) { c = v; from = Math.atan2(d.pos.z - p.pos.z, d.pos.x - p.pos.x); }
  }
  p._contestFrom = from;
  return clamp(c, 0, 1);
}
function shotChance(p, kind, q) {
  if (kind === 'ft') {
    const rate = p.r.shoot || 0.5;
    if (isHumanUser(p)) return clamp(0.84 + rate * 0.10 + (q === 'perfect' ? 0.08 : q === 'bad' ? -0.16 : 0), 0.66, 0.97);
    return clamp(0.58 + rate * 0.22 + (q === 'perfect' ? 0.06 : q === 'bad' ? -0.16 : 0), 0.45, 0.82);
  }
  const d = hoopDist(p);
  let c = contest(p) * (kind === 'fade' ? 0.5 : kind === 'stepback' ? 0.7 : 1);
  if (p.team === 0 && !autoplayCpu()) c *= (DIFF.homeContest || 1);
  // Halve defender-proximity / contest penalty for the human user only. Blocks are unchanged.
  if (isHumanUser(p)) c *= 0.50;
  const fat = (p.fatigue || 0) * 0.28 + (1 - staminaOf(p)) * 0.04 + (1 - (p.turbo == null ? 1 : p.turbo)) * 0.05;
  let pr;
  const st = p.sd && p.sd.style;
  if (kind === 'layup') {
    // hooper24: AI rim finishes a touch lower (slower pace = fewer bricks from turnovers, so efficiency rose). Human unchanged.
    pr = (isHumanUser(p) ? 0.8 : 0.66) + p.r.dunk * 0.12 - c * 0.52 + (isHumanUser(p) ? 0.05 : 0);
    if (st === 'finger') pr += 0.05;
    if (st === 'reverse') pr -= 0.06;
    if (st === 'euro') pr -= 0.03;
    if (st === 'glass') pr += 0.03;
  } else if (kind === 'floater') pr = 0.52 + p.r.shoot * 0.3 - c * 0.30;
  else if (kind === 'dunk') pr = (isHumanUser(p) ? 0.70 : 0.58) + p.r.dunk * 0.24 - c * 0.55;
  else {
    pr = 0.8 - 0.046 * d + (p.r.shoot - 0.7) * 0.7 - c * 0.50;
    if (kind === 'pullup') pr -= 0.03; if (kind === 'fade') pr -= 0.07; if (kind === 'stepback') pr -= 0.04;
    if (isThree(p) && d > 8.5) pr -= (d - 8.5) * 0.055;
    if (q === 'perfect') pr = Math.max(pr + 0.35, 0.55 + p.r.shoot * 0.4 - c * 0.20);
    else if (q === 'good') pr += 0.06;
    else if (q === 'bad') {
      // Smooth e-based falloff instead of a hard -0.25 cliff. User curve is gentler.
      const ev = (p.sd && p.sd.e != null) ? p.sd.e : 0.45;
      const gw = (p.sd && p.sd.good) || 0.28;
      const tt = clamp((ev - gw) / Math.max(0.08, gw * 0.95), 0, 1);
      const s = tt * tt * (3 - 2 * tt);
      pr -= (isHumanUser(p) ? 0.11 : 0.25) * s + (isHumanUser(p) ? 0.03 : 0) * tt;
    }
    if (c < 0.16 && (q === 'perfect' || q === 'good')) pr += 0.05 * p.r.shoot;
  }
  pr -= fat;
  if (p.team === 0 && !autoplayCpu()) pr += (DIFF.homeShot || 0);
  if (p.onFire) pr += autoplayCpu() ? 0.12 : 0.32;
  if (autoplayCpu()) {
    const lead = game.score[p.team] - game.score[opp(p.team)];
    if (lead >= 6) pr -= Math.min(0.14, (lead - 4) * 0.016);
    if (lead <= -6) pr += Math.min(0.08, (-lead - 4) * 0.012);
  }
  // CPU (and autoplay) make-rate: keep the human curve untouched; nudge CPU toward NBA zone rates
  // so half-court jumpers are real and uncontested rims are not automatic 80%+ game-winners.
  if (!isHumanUser(p)) {
    const humanHomeAi = !autoplayCpu() && p.team === 0; // user's teammates stay a bit generous
    if (kind === 'layup' || kind === 'dunk') {
      // hooper24: slower pace scoring target (high teens–20s) — CPU rim finishes are no longer near-automatic.
      if (!humanHomeAi) pr = lerp(pr, kind === 'dunk' ? 0.42 : 0.38, 0.65);
    } else if (kind !== 'ft') {
      const three = !!(isThree(p) && kind !== 'layup' && kind !== 'floater');
      const open = c < 0.18;
      // Auto AI releases at apex ("perfect"), which used to stack a +0.35 before this
      // remap and left live mid/threes at 60–80%. Pin CPU jumpers to NBA zone rates.
      const nba = three
        ? (open ? 0.30 : clamp(0.24 - c * 0.16, 0.08, 0.30))
        : (kind === 'floater' ? (open ? 0.37 : 0.27) : (open ? 0.38 : clamp(0.31 - c * 0.18, 0.12, 0.38)));
      const adj = (q === 'perfect' ? 0.05 : q === 'bad' ? -0.12 : 0) + (humanHomeAi ? 0.04 : 0);
      pr = clamp(nba + adj, 0.08, 0.58);
    }
  }
  return clamp(pr, 0.03, 0.97);
}
function wantBank(p, kind) {
  if (kind === 'fade' || kind === 'dunk' || kind === 'floater') return false;
  if (p.sd && (p.sd.style === 'finger' || p.sd.style === 'floater')) return false;
  if (p.sd && (p.sd.style === 'glass' || p.sd.bank)) return true;
  const H = HOOP[p.team], dx = Math.abs(p.pos.x - H.x), dz = Math.abs(p.pos.z);
  if (kind === 'layup' && dz > 0.85 && dx < 3.2) return true;
  if (dx > 1.7 && dx < 5.6 && dz > 1.7 && dz < 4.6) return Math.random() < 0.42 + p.r.shoot * 0.12;
  return false;
}
function dunkRange(p) { return 2.4 + p.r.dunk * 3.4 + (p.onFire ? 2 : 0); }
// The inner backboard square is 24" x 18" (0.61 x 0.46 m). Aim the upper corner on the shooter's side.
function bankSquare(p) {
  const H = HOOP[p.team], s = Math.sign(H.x) || 1;
  const side = Math.sign(p.pos.z) || (Math.random() < 0.5 ? 1 : -1);
  return V3(s * (BOARD_X - 0.02), RIM_Y + 0.28, clamp(side * 0.20 + p.pos.z * 0.04, -0.28, 0.28));
}
function pickFinish(p, turbo) {
  if (typeof window !== 'undefined' && window.__forceFinishStyle) {
    const raw = window.__forceFinishStyle;
    if (raw === 'floater') return { kind: 'floater', style: 'floater', twoHand: true, bank: false };
    if (raw === 'dunk' || raw === 'power' || raw === 'tomahawk' || raw === 'twohand' || raw === '360' || raw === 'windmill') {
      window.__forceDunkStyle = window.__forceDunkStyle || (raw === 'dunk' ? 'power' : raw);
    } else {
      return { kind: 'layup', style: raw, twoHand: raw !== 'finger' && raw !== 'runner', bank: raw === 'glass' };
    }
  }
  if (typeof window !== 'undefined' && window.__forceDunkStyle) {
    const raw = window.__forceDunkStyle;
    const style = raw === 'twohand' ? 'power' : raw;
    const twoHand = style === 'power' || raw === 'twohand';
    return { kind: 'dunk', style, twoHand, bank: false };
  }
  const d = hoopDist(p), sp = Math.hypot(p.vel.x, p.vel.z), H = HOOP[p.team];
  const toward = ((H.x - p.pos.x) * p.vel.x + (H.z - p.pos.z) * p.vel.z) / Math.max(d, 0.01);
  const dx = Math.abs(p.pos.x - H.x), dz = Math.abs(p.pos.z - H.z);
  const c = contest(p);
  const ath = p.r.dunk * 0.7 + (1 - clamp((p.H - 1.91) * 2.2, 0, 0.25)) * 0.3 + (p.onFire ? 0.15 : 0);
  const wantDunk = d < dunkRange(p) && d > 0.85 && toward > 1.8 && sp > 3.0 && p.r.dunk > 0.32 && dz < 2.6 && (turbo || p.onFire || (sp > 5.0 && p.r.dunk > 0.52 && c < 0.70));
  if (wantDunk) {
    let style = 'power';
    if (p.r.dunk > 0.85 && d > 4.5 && sp > 5.5) style = Math.random() < 0.5 ? '360' : 'windmill';
    else if (dz > 1.55 && p.r.dunk > 0.62) style = 'reverse';
    else if (sp > 5.1 && ath > 0.7) style = Math.random() < 0.55 ? 'tomahawk' : 'windmill';
    else if (c > 0.45 || p.onFire) style = 'tomahawk';
    const twoHand = style === 'power' || (style !== 'tomahawk' && style !== 'windmill' && (sp < 4.6 || ath < 0.62));
    return { kind: 'dunk', style, twoHand, bank: false };
  }
  // Floater: lane, a bit further out, often into a tall contest.
  if (d >= 2.7 && d < 5.2 && toward > 1.6 && (c > 0.32 || dz > 1.4 || sp > 3.2) && dx > 1.4) {
    return { kind: 'floater', style: 'floater', twoHand: true, bank: false };
  }
  if (d < 3.6 || (d < 4.2 && toward > 1.2)) {
    let style = 'finger';
    const baseline = dz > 1.45 && dx < 2.6;
    const past = Math.sign(H.x) * (p.pos.x - H.x) > -0.15 && baseline;
    const glass = dz > 0.7 && dz < 3.2 && dx > 0.9 && dx < 3.3 && !past;
    const euro = c > 0.28 && sp > 3.3 && d < 4.0 && dz < 3.2;
    if (past || (baseline && sp > 2.8)) style = 'reverse';
    else if (euro) style = 'euro';
    else if (glass) style = 'glass';
    else style = (d < 1.7 || c < 0.22) ? 'finger' : (glass ? 'glass' : 'finger');
    return { kind: 'layup', style, twoHand: style !== 'finger', bank: style === 'glass' || (style === 'reverse' && dz > 1.0) };
  }
  return null;
}
function wantsShootKind(p, turbo) {
  const fin = pickFinish(p, turbo);
  if (fin) return fin.kind;
  const d = hoopDist(p), sp = Math.hypot(p.vel.x, p.vel.z), H = HOOP[p.team];
  const toward = ((H.x - p.pos.x) * p.vel.x + (H.z - p.pos.z) * p.vel.z) / Math.max(d, 0.01);
  if (p.lastMove === 'stepback' && simTime - p.lastMoveT < 0.7) return 'stepback';
  if (toward < -1.6) return 'fade';
  if (sp > 2.8) return 'pullup';
  return 'standing';
}
function startShot(p, kind) {
  if (kind === 'ft') {
    if (!p.hasBall) return;
    p.state = 'shoot'; p.st = 0;
    const PG = G;
    const gather = 0.42;
    const apexH = 0.10;
    const jumpV = jumpSpeedForApex(apexH);
    const sw = shotWindows(p, 0, p.fatigue || 0);
    const user = isHumanUser(p);
    const win = sw.win * (user ? 1.50 : 0.88);
    const good = sw.good * (user ? 1.40 : 0.92);
    p.sd = { kind: 'ft', style: null, gather, jumpV, jumpStop: false, apex: gather + jumpV / PG, released: false, three: false, m: 0, auto: !user, win, good, contest0: 0, bank: false, twoHand: true, takeoffFoot: -p.hand, kneeSide: p.hand };
    if (p.sd.auto) {
      const early = clamp(0.02 + gauss() * 0.02, 0, 0.05);
      p.sd.releaseAt = Math.max(gather + 0.06, p.sd.apex - early);
    }
    if (user) $('meter').classList.remove('hidden');
    p.poseT.shoot = 1; p.poseT.dribble = 0;
    p.liveDribble = false; p.gathering = true; p.gatherSteps = 0; p.strideAcc = 0;
    const H = HOOP[p.team];
    p.sd.face = Math.atan2(H.x - p.pos.x, H.z - p.pos.z);
    p.sd.drift = V3(0, 0, 0);
    return;
  }
  if (p.state !== 'move' || !p.hasBall) return;
  if (kind === 'dunk') return startDunk(p);
  p.state = 'shoot'; p.st = 0;
  const spd0 = Math.hypot(p.vel.x, p.vel.z);
  const fin = (kind === 'layup' || kind === 'floater' || kind === 'dunk') ? pickFinish(p, !!(p.intent && p.intent.turbo) || p.onFire) : null;
  const style = (fin && fin.kind === kind) ? fin.style : (kind === 'floater' ? 'floater' : (kind === 'layup' ? 'finger' : null));
  const PG = G;
  const sizeHop = clamp(0.95 + (1.98 - p.H) * 0.35, 0.86, 1.06);
  // COM rise from REALISM-RESEARCH.md (g=9.8): jumper 0.30–0.50 (typ ~0.44), floater 0.25–0.40, layup 0.45–0.70.
  let apexH;
  if (kind === 'layup') apexH = clamp((0.52 + p.r.dunk * 0.14) * sizeHop + clamp(spd0 * 0.010, 0, 0.05), 0.45, 0.70);
  else if (kind === 'floater') apexH = clamp((0.30 + p.r.shoot * 0.08) * sizeHop, 0.25, 0.40);
  else apexH = clamp(0.43 + (p.r.shoot - 0.5) * 0.10, 0.32, 0.50);
  let jumpV = jumpSpeedForApex(apexH);
  let gather = kind === 'layup' ? (style === 'euro' ? 0.50 : 0.42) : kind === 'pullup' ? 0.26 : kind === 'floater' ? 0.24 : 0.28;
  const jumpStop = spd0 > 2.0 && kind !== 'layup' && kind !== 'floater';
  if (jumpStop) gather += 0.04;
  const c0 = contest(p);
  const fat0 = p.fatigue || 0;
  const sw = shotWindows(p, c0, fat0);
  let win = sw.win, good = sw.good;
  const H = HOOP[p.team];
  p.sd = { kind, style, gather, jumpV, jumpStop, apex: gather + jumpV / PG, released: false, three: isThree(p) && kind !== 'layup' && kind !== 'floater', m: 0, auto: !isHumanUser(p) || kind === 'layup' || kind === 'floater', win, good, contest0: c0, bank: !!(fin && fin.bank) || (style === 'glass'), twoHand: !!(fin && fin.twoHand) || kind === 'floater', takeoffFoot: -p.hand, kneeSide: p.hand };
  if (p.sd.auto) {
    if (kind === 'layup') p.sd.releaseAt = p.sd.apex * (style === 'floater' ? 0.78 : 0.92);
    else if (kind === 'floater') p.sd.releaseAt = p.sd.apex * 0.72;
    else {
      // 0–80 ms before apex (REALISM-RESEARCH §5.2). User late-hold still uses the 1.12× fallback.
      const early = clamp(0.040 + gauss() * 0.025, 0.0, 0.08);
      p.sd.releaseAt = Math.max(gather + 0.08, p.sd.apex - early);
    }
  }
  if (isHumanUser(p) && !p.sd.auto) $('meter').classList.remove('hidden');
  p.poseT.shoot = 1; p.poseT.dribble = 0;
  p.liveDribble = false; p.gathering = true; p.gatherSteps = spd0 > 1.6 ? 1 : 0; p.strideAcc = 0;
  p.sd.face = Math.atan2(H.x - p.pos.x, H.z - p.pos.z);
  const toH = V3(H.x - p.pos.x, 0, H.z - p.pos.z); const dist = Math.max(0.2, toH.length()); toH.multiplyScalar(1 / dist);
  if (kind === 'fade' || kind === 'stepback') { p.fwd(_v1); p.sd.drift = V3(-(H.x - p.pos.x), 0, -(H.z - p.pos.z)).normalize().multiplyScalar(kind === 'fade' ? 1.6 : 0.6); }
  else if (kind === 'layup' || kind === 'floater') {
    const Tair = jumpV / PG;
    const keep = kind === 'floater' ? 0.48 : (style === 'euro' ? 0.86 : 0.80);
    const takeoffSp = clamp(spd0 * keep + 0.25, kind === 'floater' ? 1.0 : 1.6, kind === 'floater' ? 3.4 : 5.4);
    let aim = toH.clone();
    if (style === 'reverse') {
      const side = Math.sign(p.pos.z - H.z) || 1;
      aim = V3(H.x + Math.sign(H.x) * 0.05, 0, H.z - side * 0.42).sub(V3(p.pos.x, 0, p.pos.z)); aim.y = 0; if (aim.lengthSq() > 1e-6) aim.normalize(); else aim = toH;
    }
    const travel = Math.min(dist - (style === 'reverse' ? 0.15 : 0.40), takeoffSp * (gather + Tair * 0.9));
    p.sd.drift = aim.multiplyScalar(clamp(travel / Math.max(0.22, gather + Tair * 0.85), 1.1, takeoffSp));
    const rt = V3(-toH.z, 0, toH.x);
    if (rt.dot(V3(p.vel.x, 0, p.vel.z)) < 0) rt.negate();
    p.sd.euroSide = rt.normalize();
  } else {
    p.fwd(_v1);
    const fwdHop = 0.50;
    p.sd.drift = p.vel.clone().multiplyScalar(kind === 'pullup' ? 0.28 : 0.16);
    p.sd.drift.x += _v1.x * fwdHop; p.sd.drift.z += _v1.z * fwdHop;
  }
}
function gauss() { return (Math.random() + Math.random() + Math.random() - 1.5) * 1.15; }
function releaseShot(p) {
  const sd = p.sd; if (sd.released) return; sd.released = true;
  const m = clamp(p.st / sd.apex, 0, 1.4) * 0.85; sd.m = m;
  let q = 'good'; const e = Math.abs(m - 0.85); sd.e = e;
  const win = sd.win || 0.065, goodW = sd.good || 0.17;
  if (sd.kind === 'layup' || sd.kind === 'floater') q = 'good'; else if (e < win) q = 'perfect'; else if (e > goodW) q = 'bad';
  const pr = shotChance(p, sd.kind, q), make = (typeof window !== 'undefined' && window.__forceMake != null) ? !!window.__forceMake : Math.random() < pr;
  p.fatigue = Math.min(1, (p.fatigue || 0) + (sd.kind === 'layup' ? 0.05 : 0.1));
  if (p.id === game.userIdx && !sd.auto) {
    const early = m < 0.85;
    const timing = q === 'perfect' ? 'Excellent' : q === 'bad' ? (early ? 'Very Early' : 'Very Late') : (early ? 'Slightly Early' : 'Slightly Late');
    const c = contest(p);
    const tier = coverTier(c);
    showShotCard(timing, tier.name, q === 'perfect' ? 'perfect' : q === 'bad' ? 'bad' : 'good', tier.cq, { contest: c, from: p._contestFrom || 0, chance: pr });
    const lbl = q === 'perfect' ? 'GREEN!' : q === 'bad' ? (early ? 'EARLY' : 'LATE') : (early ? 'SLIGHTLY EARLY' : 'SLIGHTLY LATE');
    flashMeter(lbl, q);
    AU.sfx('release', q === 'perfect' ? 1 : 0.75);
    if (q === 'perfect') AU.sfx('perfect');
  } else {
    AU.sfx('release', 0.55);
  }
  // Headless / unposed frames leave Mixamo hands at a stale world position, so a
  // make=true jumper launched from that origin never reaches the rim. Prefer the
  // posed hand when it is actually on the shooter; otherwise use a kinematic release.
  if (p.bones && p.bones.rHand) {
    p.bones.rHand.getWorldPosition(_v2);
    const hd = Math.hypot(_v2.x - p.pos.x, _v2.z - p.pos.z);
    if (!(hd < 1.15 && _v2.y > (p.y || 0) + 1.15)) {
      const dx = HOOP[p.team].x - p.pos.x, dz = HOOP[p.team].z - p.pos.z, dl = Math.hypot(dx, dz) || 1;
      ball.pos.set(p.pos.x + dx / dl * 0.22, (p.y || 0) + (p.H || 2) * 0.92 + 0.12, p.pos.z + dz / dl * 0.22);
    } else if (Math.hypot(ball.pos.x - _v2.x, ball.pos.y - _v2.y, ball.pos.z - _v2.z) < 0.45 && ball.pos.y > (p.y || 0) + 1.0) {
      // v4a: launch from where the ball is drawn in the hands (it used to snap to the hand bone + 4 cm: a 17-58 cm
      // one-frame jump on layups right at release).
    } else {
      ball.pos.copy(_v2);
      ball.pos.y += 0.04;
    }
  }
  const H = HOOP[p.team]; const dir = _v1.set(H.x - ball.pos.x, 0, H.z - ball.pos.z).normalize().clone(), perp = V3(-dir.z, 0, dir.x);
  const bank = wantBank(p, sd.kind);
  const tgt = H.clone();
  const st = sd.style;
  if (bank) {
    const sq = bankSquare(p);
    tgt.copy(sq);
    if (make) { tgt.y += rand(-0.02, 0.03); tgt.z += rand(-0.03, 0.03); }
    else { tgt.y += rand(-0.10, 0.22); tgt.z += (Math.random() < 0.5 ? -1 : 1) * rand(0.18, 0.42); tgt.x += Math.sign(H.x) * rand(-0.02, 0.04); }
  } else if (make) {
    if (st === 'finger' || st === 'reverse') tgt.addScaledVector(dir, st === 'reverse' ? 0.02 : -0.04).addScaledVector(perp, rand(-0.04, 0.04));
    else tgt.addScaledVector(dir, rand(-0.05, 0.07)).addScaledVector(perp, rand(-0.07, 0.07));
  } else {
    const r = Math.random();
    if (r < 0.4) tgt.addScaledVector(dir, -rand(0.38, 0.58));
    else if (r < 0.75) tgt.addScaledVector(dir, rand(0.42, 0.62));
    else tgt.addScaledVector(perp, (Math.random() < 0.5 ? -1 : 1) * rand(0.34, 0.52));
    tgt.y += rand(0.02, 0.14);
  }
  const d = dist2(ball.pos, H);
  const layupLike = sd.kind === 'layup' || sd.kind === 'floater';
  ball.owner = null; ball.state = 'air';
  if (layupLike) {
    const apexY = st === 'floater' || sd.kind === 'floater' ? 3.85 : (st === 'finger' ? 3.15 : 3.35);
    const vyNeed = Math.sqrt(Math.max(0.4, 2 * G * Math.max(0.15, apexY - ball.pos.y)));
    const disc = vyNeed * vyNeed - 2 * G * (tgt.y - ball.pos.y);
    const Tarc = disc > 0 ? (vyNeed + Math.sqrt(disc)) / G : (st === 'finger' ? 0.36 + d * 0.05 : 0.42 + d * 0.06);
    launchVel(ball.vel, ball.pos, tgt, Tarc);
    ball.vel.y = vyNeed;
    ball.spin.set(perp.x, 0, perp.z).multiplyScalar(110 * Math.PI / 30); // backspin ~110 rpm layup/floater
  } else if (sd.kind === 'ft') {
    // Free-throw: 54–57° and high backspin (REALISM-RESEARCH §2.4).
    launchAtAngle(ball.vel, ball.pos, tgt, 55);
    ball.spin.set(perp.x, 0, perp.z).multiplyScalar(170 * Math.PI / 30); // backspin ~170 rpm
    if (!make) ball.spin.y += (Math.random() - 0.5) * 5;
  } else {
    // Mid-range 50–55°, threes a touch flatter 48–52° (Miller and Bartlett; research §2.4 / §5.2).
    launchAtAngle(ball.vel, ball.pos, tgt, sd.three ? 50 : 52);
    ball.spin.set(perp.x, 0, perp.z).multiplyScalar(140 * Math.PI / 30); // backspin 140 rpm = 14.66 rad/s
    if (!make) ball.spin.y += (Math.random() - 0.5) * 8;
  }
  ball.shot = { shooter: p, team: p.team, pts: sd.kind === 'ft' ? 1 : (sd.three ? 3 : 2), kind: sd.kind, t: 0, rim: false, make, hoop: p.team, blocked: false, bank };
  if (sd.kind === 'ft' && game.ft && game.ft.active) { game.ft.phase = 'flight'; game.ft.t = 0; }
  ball.lastTeam = p.team; p.holdT = 0;
}
let meterMsgT = 0;
function flashMeter(t, q) {
  const el = $('meter'), lbl = $('meterlbl');
  if (!el || !t) return;
  el.classList.remove('hidden');
  el.classList.toggle('perfect', q === 'perfect');
  el.classList.toggle('bad', q === 'bad');
  if (lbl) { lbl.textContent = t; lbl.className = q; }
  clearTimeout(flashMeter._t);
  flashMeter._t = setTimeout(() => {
    el.classList.add('hidden'); el.classList.remove('perfect', 'bad');
    if (lbl) { lbl.textContent = ''; lbl.className = ''; }
  }, 700);
}

function startDunk(p) {
  if (p.state !== 'move' || !p.hasBall) return;
  const H = HOOP[p.team], d = hoopDist(p);
  const dir = V3(H.x - p.pos.x, 0, H.z - p.pos.z); const dl = Math.max(0.2, dir.length()); dir.multiplyScalar(1 / dl);
  const sp = Math.hypot(p.vel.x, p.vel.z), cov = contest(p);
  const fin = pickFinish(p, !!(p.intent && p.intent.turbo) || p.onFire);
  let style = (fin && fin.kind === 'dunk') ? fin.style : 'power';
  if (typeof BB !== 'undefined' && BB.dunk && /windmill|360/.test(String(style))) style = 'power'; // v3x: the Rohr slam take drives every dunk (procedural windmill/360 popped the arms in the hang)
  const twoHand = fin ? !!fin.twoHand : (style === 'power');
  const PG = G;
  const BBD = typeof BB !== 'undefined' && !!BB.dunk;
  // v3x: true slam — shoulder sits ~1.61 m above the feet and the wrist ~0.58 m above the shoulder with the arm up-forward,
  // so the jump apex must reach ≈ rim + 0.16 − 2.19 m for the ball to be carried OVER the rim (≈3.25 m).
  const yEnd = BBD ? clamp(RIM_Y + 0.31 - 2.19 * (p.H / 1.98), 0.80, 1.24) : Math.max(0.28, RIM_Y + 0.10 - p.H * 1.20);
  let gather = BBD ? 0.44 : clamp(0.36 + clamp((sp - 3) / 8, 0, 1) * 0.10, 0.36, 0.50); // v3x: Rohr take plays near 1.3x, not 1.9x (no arm-swing pops)
  const end = V3(H.x, 0, H.z).addScaledVector(dir, style === 'reverse' ? 0.08 : (BBD ? -0.52 : -0.38)); // v3x: hips 0.52 m in front → the reaching hand is over the front of the cylinder at the apex
  const remain = Math.hypot(end.x - p.pos.x, end.z - p.pos.z);
  const keep = clamp(0.72 + p.r.dunk * 0.10, 0.7, 0.88);
  let flySp = clamp(sp * keep, 2.2, 6.2);
  let flyT = clamp(remain / Math.max(flySp, 2.2), 0.32, 0.80);
  // Typical dunk COM rise 0.50–0.75 m; athletic poster cap 0.80–0.95 m. Reach the rim via approach + reach, not a moon jump.
  // Typical dunk 0.50–0.75 m; 0.80–1.00 m only for highlight / elite athletic dunks.
  const apexCap = (p.onFire || p.r.dunk > 0.88)
    ? clamp(0.80 + (p.r.dunk - 0.80) * 1.0, 0.80, 1.00)
    : clamp(0.50 + p.r.dunk * 0.25, 0.50, 0.75);
  const vyMax = jumpSpeedForApex(BBD ? yEnd : apexCap);
  let vy = (yEnd + 0.5 * PG * flyT * flyT) / flyT;
  if (vy > vyMax) {
    const disc = vyMax * vyMax - 2 * PG * yEnd;
    if (disc > 0) {
      const tUp = (vyMax - Math.sqrt(disc)) / PG;
      const tDn = (vyMax + Math.sqrt(disc)) / PG;
      flyT = clamp(lerp(tUp, tDn, 0.30), 0.26, 0.70);
    } else {
      flyT = vyMax / PG;
    }
    vy = vyMax;
    const need = remain / Math.max(flyT, 0.22);
    flySp = clamp(need, 2.2, 6.4);
  }
  if (BBD) { vy = jumpSpeedForApex(yEnd); flyT = vy / PG; gather = clamp(remain / 6.2 - flyT, gather, 0.80); } // v3x: long take-offs gather longer instead of falling short of the rim
  flySp = clamp(remain / Math.max(0.3, flyT + gather), 1.2, 6.4); // v3w: gather + flight both travel at the drift speed → arrive at the rim at u=1 (was overshooting ~1.3 m past the hoop and throwing from behind)
  let pr = shotChance(p, 'dunk', 'good');
  if (p._dunkBtn && isHumanUser(p)) pr = 1; // v3x: DUNK-button dunks are a guaranteed make (EASY)
  const make = Math.random() < pr;
  p.state = 'dunk'; p.st = 0;
  p.sd = { start: p.pos.clone(), end, gather, flyT, yEnd, vy, style, twoHand, phase: 'gather', face: Math.atan2(dir.x, dir.z), blocked: false, make, takeoffFoot: twoHand ? 0 : -p.hand, kneeSide: p.hand, kind: 'dunk', contest0: cov, step1: false, step2: false, bb: BBD && style !== 'reverse' };
  if (style === 'reverse') p.sd.face += Math.PI * 0.55;
  p.poseT.dunk = 1; p.poseT.dribble = 0;
  p.liveDribble = false; p.gathering = true; p.gatherSteps = sp > 1.6 ? 1 : 0; p.strideAcc = 0;
  p.vel.x = dir.x * flySp; p.vel.z = dir.z * flySp;
  p.sd.drift = V3(dir.x * flySp, 0, dir.z * flySp);
  ball.shot = { shooter: p, team: p.team, pts: 2, kind: 'dunk', t: 0, rim: false, make, hoop: p.team, blocked: false };
  AU.sfx('whoosh', 0.8); game.dunkCam = p;
  if (d > 4.2) callout(d > 6 ? 'FROM THE FREE THROW LINE!' : 'TAKING OFF!', '', 900);
}
function dunkContestCheck(p) {
  const s = p.sd; if (!s || s.blocked || !ball.shot || ball.shot.blocked) return;
  const H = HOOP[p.team];
  for (const d of teamOf(opp(p.team))) {
    if (d.stun > 0) continue;
    const jumping = d.y > 0.15 || (d.poseT && d.poseT.block > 0.3);
    if (!jumping) continue;
    const hd = Math.hypot(d.pos.x - p.pos.x, d.pos.z - p.pos.z);
    if (hd > 1.15) continue;
    const reach = d.y + d.H * 1.22;
    if (reach < RIM_Y - 0.25) continue;
    const ch = 0.18 + d.r.def * 0.45 + (s.contest0 || 0) * 0.2 - p.r.dunk * 0.2;
    if (Math.random() < clamp(ch, 0.08, 0.72)) {
      s.blocked = true; s.make = false;
      if (ball.shot) { ball.shot.blocked = true; ball.shot.make = false; }
      doBlock(d, p);
      s.phase = 'drop'; p.vy = Math.min(p.vy, 0.4); clearDunkCam();
      return;
    } else if (Math.random() < 0.4) {
      s.make = false; if (ball.shot) ball.shot.make = false;
    }
  }
}
function updateDunk(p, dt) {
  const s = p.sd; if (!s) return; p.st += dt;
  const PG = G;
  if (s.phase === 'gather') {
    const g = clamp(p.st / Math.max(0.2, s.gather || 0.32), 0, 1);
    if (s.drift) { p.vel.x = damp(p.vel.x, s.drift.x, 8, dt); p.vel.z = damp(p.vel.z, s.drift.z, 8, dt); }
    p.face = damp(p.face, angWrap(p.face, s.face), 10, dt);
    // hooper36: visible load — the crouch deepens into the last step (~22 cm at g≈0.6), back to 0 at takeoff (continuous)
    p.pivot.position.y = (p._bbFull ? 0 : 1) * -(0.14 + 0.14 * g) * Math.sin(g * Math.PI); // v3v: Rohr takes carry their own crouch
    if (!s.step1 && g > 0.28) { s.step1 = true; p.planted = true; p.plantT = 0.10; p.gatherSteps = Math.max(p.gatherSteps || 0, 1); }
    if (!s.step2 && g > 0.68) { s.step2 = true; p.planted = true; p.plantT = 0.12; p.gatherSteps = Math.max(p.gatherSteps || 0, 2); }
    p.pos.addScaledVector(p.vel, dt);
    if (p.st >= (s.gather || 0.32)) {
      s.phase = 'fly'; s.fly0 = p.st; p.y = 0.001; p.vy = s.vy || 5.2; p.planted = false; p.pivot.position.y = 0;
      if (s.drift) { p.vel.x = s.drift.x; p.vel.z = s.drift.z; }
    }
  } else if (s.phase === 'fly') {
    if (s.bb) { // v3y: arrive over the take-off point at the apex and stop there (no drifting through/under the hoop while the arm works)
      const uq = (p.st - (s.fly0 || 0)) / Math.max(0.2, s.flyT || 0.5), kb = clamp((uq - 0.45) / 0.35, 0, 1), tr = Math.max(0.07, (1.0 - uq) * (s.flyT || 0.5));
      const dvx = uq < 1 ? (s.end.x - p.pos.x) / tr : 0, dvz = uq < 1 ? (s.end.z - p.pos.z) / tr : 0, bl = kb * (1 - Math.exp(-14 * dt));
      p.vel.x += (dvx - p.vel.x) * bl; p.vel.z += (dvz - p.vel.z) * bl; if (uq >= 1) { p.vel.x *= Math.exp(-9 * dt); p.vel.z *= Math.exp(-9 * dt); } }
    p.vy -= PG * dt; p.y += p.vy * dt; p.pos.addScaledVector(p.vel, dt);
    const u = clamp((p.st - (s.fly0 || 0)) / Math.max(0.2, s.flyT || 0.5), 0, 1);
    p.face = s.face + (s.style === '360' ? u * Math.PI * 2 : 0);
    p.pivot.rotation.x = s.style === 'windmill' ? Math.sin(u * Math.PI) * 0.18 : -Math.sin(Math.min(1, u) * Math.PI) * 0.10;
    if (u > 0.50) dunkContestCheck(p);
    const H = HOOP[p.team];
    const hd = Math.hypot(p.pos.x - s.end.x, p.pos.z - s.end.z);
    const handY = p.y + p.H * 1.20;
    const uR = (p.st - (s.fly0 || 0)) / Math.max(0.2, s.flyT || 0.5);
    if (s.bb && p._ikShort && p._ikShort.lengthSq() > 1e-6) { const k = 1 - Math.exp(-14 * dt), sh = p._ikShort; s._rs = s._rs || 0; // v3z: short arm → bring the body to the rim (≤0.30 m), never stretch the arm
      if (s._rs < 0.30) { p.pos.x += sh.x * k; p.pos.z += sh.z * k; p.y += Math.max(0, sh.y) * k; s._rs += Math.hypot(sh.x, sh.y, sh.z) * k; } }
    if (s.bb) { if (!s.blocked && ((uR >= 0.90 && ball.pos.y > RIM_Y + 0.14 && Math.hypot(ball.pos.x - H.x, ball.pos.z - H.z) < 0.11) || uR >= 1.30)) { s.phase = 'slam'; s.st0 = p.st; s.yHang0 = p.y; slam(p); } }
    else if (!s.blocked && (u >= 1 || (hd < 0.38 && handY >= RIM_Y - 0.12 && p.vy <= 1.4))) { s.phase = 'slam'; s.st0 = p.st; slam(p); }
    if (p.y <= 0 && s.phase === 'fly') { p.y = 0; p.vy = 0; s.phase = 'drop'; s.st0 = p.st; }
  } else if (s.phase === 'catch') {
    if (p.st > 0.13) { if (ball.owner === p) { slam(p); p.st = 0; s.st0 = 0; } else { s.phase = 'drop'; p.vy = 0; } }
  } else if (s.phase === 'hang') {
    if (s.bb && p._ikShort && p._ikShort.lengthSq() > 1e-6) { const k = 1 - Math.exp(-14 * dt), sh = p._ikShort; s._rs = s._rs || 0;
      if (s._rs < 0.40) { p.pos.x += sh.x * k; p.pos.z += sh.z * k; s.yHang0 = (s.yHang0 || p.y) + Math.max(0, sh.y) * k; s._rs += Math.hypot(sh.x, sh.y, sh.z) * k; } }
    p.vel.x *= 1 - 6 * dt; p.vel.z *= 1 - 6 * dt;
    p.y = s.bb ? damp(p.y, Math.max(0.55, (s.yHang0 || p.y) - 0.16), 6, dt) : damp(p.y, s.yEnd || p.y, 10, dt);
    if (s.bb && typeof rimHold === 'function') rimHold(p.team, 0.55);
    if (s.bb) { const H = HOOP[p.team], ox = p.pos.x - H.x, oz = p.pos.z - H.z, ol = Math.hypot(ox, oz) || 1, tR = Math.min(ol, 0.44), k = 1 - Math.exp(-7 * dt);
      p.pos.x += (H.x + ox / ol * tR - p.pos.x) * k; p.pos.z += (H.z + oz / ol * tR - p.pos.z) * k; } // v3x: pull into the rim so the hanging hand can reach it
    // Brief rim-touch, not a 0.44s arcade hang. Drop under real gravity.
    if (p.st - s.st0 > (s.bb ? (s.twoHand ? 0.30 : 0.26) : (s.twoHand ? 0.34 : 0.24) + 0.18)) { s.phase = 'drop'; p.vy = s.bb ? -0.15 : -0.35; clearDunkCam(); } // v3z: bb hang 0.26-0.30 s, then let go // hooper36: +0.18 s hang (after the make is decided)
  } else if (s.phase === 'drop') {
    if (s.bb) { const H = HOOP[p.team], ox = p.pos.x - H.x, oz = p.pos.z - H.z, ol = Math.hypot(ox, oz) || 1, k = 1 - Math.exp(-5 * dt), tR = Math.max(ol, 0.70);
      p.pos.x += (H.x + ox / ol * tR - p.pos.x) * k; p.pos.z += (H.z + oz / ol * tR - p.pos.z) * k; } // v3y: land out front, never under/through the ring
    p.vy -= G * dt; p.y += p.vy * dt; p.vel.x *= 1 - 3 * dt; p.vel.z *= 1 - 3 * dt; p.pos.addScaledVector(p.vel, dt);
    p.pivot.rotation.x = damp(p.pivot.rotation.x, 0, 8, dt);
    if (p.y <= 0) {
      p.y = 0; p.vy = 0; p.state = 'move'; p.poseT.dunk = 0; if (p.pose) p.pose.dunk = 0;
      if (s.bb) { p._dkFade = 0.28; p.landT = 0.30; p._landDur = 0.30; p.vel.x = 0; p.vel.z = 0; p.planted = true; p.plantT = 0.22; } // v3z: quick two-foot absorb, feet planted (no slide)
      else { p.landT = 0.56; p.planted = true; p.plantT = 0.24; }
      landDust(p);
      if (s.make && !s.blocked && !s.bb && typeof startCelebrate === 'function') startCelebrate(p, 1.05); // v3z: bb dunks go straight back into play (no fist-pump hold)
    }
  }
}
function slam(p) {
  const H = HOOP[p.team], s = p.sd;
  const make = !s || s.make !== false;
  ball.owner = null; ball.state = 'air';
  // Release from the shooting hand along a short arc into the rim — never teleport the ball to the hoop.
  if (s && s.bb && make) { /* v3x: keep the held ball's own position/velocity */ }
  else { if (typeof p.handPos === 'function') p.handPos(_v1, (s && s.twoHand) ? 0 : (p.hand || -1));
  else _v1.set(p.pos.x, (p.y || 0) + p.H * 1.15, p.pos.z);
  ball.pos.copy(_v1); if (ball.prev) ball.prev.copy(ball.pos); }
  const T = 0.12;
  if (make) {
    // Short throw from the hand through the hoop center; skip rim bounce so the ball isn't deflected mid-arc.
    // v3w: the throw must come DOWN through the cylinder (the score check needs a downward rim-plane crossing).
    // Hand above the rim → flush it down through the centre; hand still below → a short up-and-in over the front
    // rim that drops through the centre (released from the hand, no teleport).
    const y0 = ball.pos.y;
    if (s && s.bb) {
      // v3x: release from where the ball already is with its own velocity (no teleport), then a C1 Hermite path that
      // whips it down through the centre of the cylinder; physics takes over below the rim with the end velocity.
      const v0 = ball.vel.clone(); if (v0.length() > 9) v0.setLength(9);
      { const dh = Math.hypot(H.x - ball.pos.x, H.z - ball.pos.z), vh = Math.hypot(v0.x, v0.z), cap = 2.6 * Math.max(dh, 0.05) / 0.17; if (vh > cap) { v0.x *= cap / vh; v0.z *= cap / vh; }
        const cx = (H.x - ball.pos.x) / (dh || 1), cz = (H.z - ball.pos.z) / (dh || 1), vin = v0.x * cx + v0.z * cz; if (vin < 0) { v0.x -= vin * cx; v0.z -= vin * cz; } } // v3y: no horizontal overshoot past the centre
      if (ball.pos.y < RIM_Y + 0.07) ball.pos.y = Math.min(RIM_Y + 0.07, ball.pos.y + 0.05); // must start above the rim plane
      ball._slam = { t: 0, T: 0.24, p0: ball.pos.clone(), v0, p1: V3(H.x, RIM_Y - 0.32, H.z), v1: V3(v0.x * 0.15, -5.2, v0.z * 0.15) };
      ball.vel.copy(v0);
    } else if (y0 > RIM_Y + 0.10) ball.vel.set((H.x - ball.pos.x) / T, (RIM_Y - 0.30 - y0) / T + 0.5 * G * T, (H.z - ball.pos.z) / T);
    else {
      // v3w: pick the lowest arc whose path clears the front rim (ball centre ≥ rim + 0.15 where it crosses r = 0.37 m)
          const hs = Math.hypot(H.x - ball.pos.x, H.z - ball.pos.z);
          let yA = Math.max(y0, RIM_Y) + 0.30, vy = 0, Tc = 1;
          for (let k = 0; k < 16; k++, yA += 0.06) {
            vy = Math.sqrt(2 * G * (yA - y0)); Tc = vy / G + Math.sqrt(2 * (yA - RIM_Y + 0.02) / G);
            if (hs <= 0.37) break;
            const tx = Tc * (hs - 0.37) / hs;
            if (y0 + vy * tx - 0.5 * G * tx * tx >= RIM_Y + 0.15) break;
          }
      ball.vel.set((H.x - ball.pos.x) / Tc, vy, (H.z - ball.pos.z) / Tc);
    }
    ball._slamThru = true;
  } else {
    const away = V3(p.pos.x - H.x, 0, p.pos.z - H.z); if (away.lengthSq() < 1e-4) away.set(0, 0, 1); away.normalize();
    // v3c: a missed slam from under/behind the rim kicked the ball toward the baseline and out of bounds; it caroms off
    // the rim back toward the floor (court side), like a back-rim clank.
    { const inSgn = -Math.sign(H.x) || 1; if (away.x * inSgn < 0.35) { away.x = inSgn * 0.75; away.z = clamp(away.z, -0.66, 0.66); away.normalize(); } }
    ball.vel.set(away.x * 3.2, 1.4, away.z * 3.2);
    if (ball.shot) { ball.shot.make = false; ball.shot.rim = true; }
  }
  s.phase = 'hang'; s.st0 = p.st; game.shake = make ? 0.35 : 0.18; game.timeScale = 1;
  AU.sfx(make ? 'slam' : 'rim', make ? 1 : 0.7); AU.sfx('rim', 0.6);
  netKick(p.team, make ? 3 : 1.1); if (typeof rimFlex === 'function') rimFlex(p.team, make ? 1.05 : 0.45);
  if (make) { p.stats.dnk++; sparks(H, 26); }
  p.fatigue = Math.min(1, (p.fatigue || 0) + 0.08);
}

// ------------------------------------------------------------------ passes / steals / shoves / moves
function bestPassTarget(p, dirHint) {
  let best = null, bs = -1e9;
  for (const q of teamOf(p.team)) {
    if (q === p || q.stun > 0 || q.state !== 'move') continue;
    const d = dist2(p.pos, q.pos); if (d < 1.2) continue;
    let open = 9; for (const o of teamOf(opp(p.team))) open = Math.min(open, dist2(o.pos, q.pos));
    let lane = 9; for (const o of teamOf(opp(p.team))) lane = Math.min(lane, segDist(o.pos, p.pos, q.pos));
    let s = Math.min(open, 4) * 1.0 + Math.min(lane, 2) * 1.2 - hoopDist(q) * 0.12 - d * 0.05;
    if (q.id === game.userIdx && p.team === 0 && game.callForBall) s += 6;
    if (dirHint && dirHint.lengthSq() > 0.1) { const dx = q.pos.x - p.pos.x, dz = q.pos.z - p.pos.z; s += ((dx * dirHint.x + dz * dirHint.z) / (d * dirHint.length())) * 4; }
    if (s > bs) { bs = s; best = q; }
  }
  return best;
}
function segDist(c, a, b) { const abx = b.x - a.x, abz = b.z - a.z, L = abx * abx + abz * abz || 1; const t = clamp(((c.x - a.x) * abx + (c.z - a.z) * abz) / L, 0, 1); return Math.hypot(a.x + abx * t - c.x, a.z + abz * t - c.z); }
function doPass(p, q, lob = false) {
  if (!q || !p.hasBall || p.state !== 'move') return false;
  // hooper24: per-possession pass count + who passed to whom (no ping-pong back to the passer).
  const ps0 = simTime - game.possT;
  if (game._ppStart == null || Math.abs(game._ppStart - ps0) > 0.3 || game._ppTeam !== p.team) { game._ppStart = ps0; game._ppTeam = p.team; game._pp = 0; }
  game._pp = (game._pp || 0) + 1;
  q._recvFrom = p; q._recvT = simTime;
  const d = dist2(p.pos, q.pos);
  ball.owner = null; ball.state = 'air'; ball.shot = null; ball.lastTeam = p.team;
  p.handPos(ball.pos); ball.prev.copy(ball.pos);
  if (lob) {
    const H = HOOP[q.team]; const dir = V3(q.pos.x - H.x, 0, q.pos.z - H.z); if (dir.lengthSq() < 0.01) dir.set(-attackSign(q.team), 0, 0); dir.normalize();
    const catchP = V3(H.x, RIM_Y + 0.55, H.z).addScaledVector(dir, 0.55);
    const T = clamp(0.75 + d * 0.035, 0.8, 1.15) * 1.12;
    launchVel(ball.vel, ball.pos, catchP, T);
    ball.pass = { from: p, to: q, lob: true, t: 0, T, catchP, checked: new Set() };
    q.state = 'oop'; q.st = 0; q.sd = { start: q.pos.clone(), catchP, T, face: Math.atan2(-dir.x, -dir.z), yEnd: Math.max(0.4, catchP.y - q.H * 1.22) };
    q.poseT.dunk = 1; AU.sfx('whoosh', 0.6);
  } else {
    const T = clamp(d / 12 + 0.10, 0.20, 1.05);
    const tgt = V3(q.pos.x + q.vel.x * T * 0.8, 1.15 * q.H * 0.62, q.pos.z + q.vel.z * T * 0.8);
    launchVel(ball.vel, ball.pos, tgt, T);
    ball.pass = { from: p, to: q, lob: false, t: 0, T, tgt, checked: new Set() };
  }
  p.poseT.reach = 1; p.reachUntil = simTime + 0.25;
  p.lastPassT = simTime; game.callForBall = false; AU.sfx('pass');
  return true;
}
function attemptSteal(d) {
  if (d.cool > 0 || d.state !== 'move' || d.stun > 0) return;
  d.cool = 0.7; d.poseT.reach = 1; d.reachUntil = simTime + 0.25;
  const h = ball.owner; if (!h || h.team === d.team) return;
  if ((h.ibSafeUntil || 0) > simTime) return; // hooper26: just caught an inbound
  const dd = dist2(d.pos, h.pos); if (dd > 1.55) return;
  h.fwd(_v1); const front = ((d.pos.x - h.pos.x) * _v1.x + (d.pos.z - h.pos.z) * _v1.z) > 0;
  let foulCh = 0.08 + (front ? 0 : 0.14) + (dd < 0.9 ? 0.05 : 0) - d.r.def * 0.04;
  // v2w EASY: the user's side gets a forgiving whistle — reach-ins on a shooter are let go, others ×0.3 (CPU points
  // were mostly free throws from the user team's reach-ins: 14–21 fouls/game vs CPU 1–3).
  { const uq = players[game.userIdx]; if (uq && d.team === uq.team) foulCh *= (typeof isActOfShooting === 'function' && isActOfShooting(h)) ? 0 : 0.3; }
  if (Math.random() < foulCh) { reachFoul(d, h); return; }
  let ch = 0.16 + d.r.def * 0.3 - h.r.speed * 0.12 + (front ? 0.05 : -0.06) - (dd - 0.8) * 0.15;
  if (h.state === 'move' && h.move) ch -= 0.25; if (h.state === 'shoot') ch += 0.1;
  // hooper28: timing — reaching while the ball is out of the hand (bounce / crossover in flight) pays, reaching at a
  // ball in the hand doesn't; lockdown strength adds a little. Cooldown + missed-reach fatigue stop spamming.
  { h.handPos(_v2); const exposed = _v2.distanceTo(ball.pos) > 0.28; ch += exposed ? 0.08 : -0.05; if (d.lockdown) ch += 0.06 * (d.lockS || 0); }
  ch *= lerp(0.55, 1, staminaOf(d));
  if (h.team === 0) ch *= (DIFF.stealChHome || 1);
  if (Math.random() < ch) {
    ball.owner = null; ball.state = 'air'; ball.shot = null; ball.pass = null;
    h.state = h.state === 'shoot' ? 'move' : h.state; h.poseT.shoot = 0; h.poseT.dribble = 0;
    ball.vel.set(d.pos.x - h.pos.x, 0, d.pos.z - h.pos.z).normalize().multiplyScalar(2.2); ball.vel.y = 1.6; ball.lastTeam = d.team;
    d.stats.stl++; AU.sfx('steal'); callout('STOLEN!', lastName(d)); game.hype = Math.min(1, game.hype + 0.4); if (typeof AU.crowdBurst === 'function') AU.crowdBurst(0.7, d.team);
    if (h.id === game.userIdx) $('meter').classList.add('hidden');
  } else {
    // Missed reach: tired or low-rated defenders pay for it.
    d.fatigue = Math.min(1, (d.fatigue || 0) + 0.06);
    if ((d.r.def < 0.5 || staminaOf(d) < 0.45) && Math.random() < 0.45) {
      d.stumbleT = Math.max(d.stumbleT || 0, 0.28);
      d.cool = Math.max(d.cool, 0.95);
    }
  }
}
function reachFoul(d, h) {
  d.cool = 1.35; d.stun = 0.42; d.state = 'stun'; d.st = 0;
  const away = V3(d.pos.x - h.pos.x, 0, d.pos.z - h.pos.z); if (away.lengthSq() < 1e-6) away.set(1, 0, 0); away.normalize();
  d.sd = { away, why: 'foul', fromY: d.y }; d.vel.copy(away).multiplyScalar(1.6);
  if (typeof callFoul === 'function') callFoul(d, h, 'reach');
  else {
    d.fouls = (d.fouls || 0) + 1;
    if (!game.teamFouls) game.teamFouls = [0, 0];
    game.teamFouls[d.team] = (game.teamFouls[d.team] || 0) + 1;
    AU.sfx('whistle'); playPop('REACH-IN FOUL', 1000);
  }
}
function attemptShove(p) {
  if (p.cool > 0 || p.stun > 0 || (p.turbo < 0.15 && !p.onFire)) return;
  p.cool = 1.1; let best = null, bd = 1.6; p.fwd(_v1);
  for (const o of teamOf(opp(p.team))) { const d = dist2(o.pos, p.pos); if (d < bd && o.state !== 'dunk') { bd = d; best = o; } }
  p.poseT.reach = 1; p.reachUntil = simTime + 0.25;
  if (!best) return;
  if (!p.onFire) p.turbo -= 0.15;
  const away = V3(best.pos.x - p.pos.x, 0, best.pos.z - p.pos.z).normalize();
  const strength = clamp(0.6 + (p.pd.bulk - best.pd.bulk) * 2 + (p.H - best.H) * 0.6, 0.35, 1.2);
  knockDown(best, away, 1.0 * strength + 0.3, 'shove');
  AU.sfx('shove'); game.shake = Math.max(game.shake, 0.12); callout('SHOVED!', '', 700);
}
function knockDown(o, away, t, why) {
  if (o.hasBall) { ball.owner = null; ball.state = 'air'; ball.shot = null; ball.vel.copy(away).multiplyScalar(1.5); ball.vel.y = 2.2; }
  if (o.state === 'shoot' && o.id === game.userIdx) $('meter').classList.add('hidden');
  if (o.state === 'dunk' || o.state === 'oop') { o.vy = 0; }
  o.state = 'stun'; o.stun = t; o.st = 0; o.sd = { away: away.clone(), why, fromY: o.y };
  o.vel.copy(away).multiplyScalar(why === 'ankles' ? 1.5 : 4.2); o.imps = null;
  for (const k in o.poseT) o.poseT[k] = 0;
}
// hooper28: velocity changes from moves / push-offs are spread over a short window with a smoothstep profile
// instead of landing in one 8 ms sub-step (root jerk spikes = the "choppy" snaps on crossovers/hesis/cuts).
function pushImpulse(p, vx, vz, dur = 0.14) {
  (p.imps || (p.imps = [])).push({ x: vx, z: vz, t: 0, d: Math.max(0.02, dur) });
}
function retargetVel(p, tx, tz, dur = 0.14) {
  // spread "set velocity to (tx,tz)" over dur (net of impulses still pending)
  let px = 0, pz = 0;
  for (const m of (p.imps || [])) { const f = 1 - smooth01(m.t / m.d); px += m.x * f; pz += m.z * f; }
  pushImpulse(p, tx - (p.vel.x + px), tz - (p.vel.z + pz), dur);
}
function smooth01(u) { u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * (3 - 2 * u); }
function applyImpulses(p, dt) {
  const L = p.imps; if (!L || !L.length) return;
  for (let i = L.length - 1; i >= 0; i--) {
    const m = L[i], a = smooth01(m.t / m.d); m.t += dt; const b = smooth01(m.t / m.d), f = b - a;
    p.vel.x += m.x * f; p.vel.z += m.z * f;
    if (m.t >= m.d) L.splice(i, 1);
  }
}
const MOVES = { crossover: 0.52, legs: 0.44, behind: 0.46, spin: 0.5, hesi: 0.50, stepback: 0.42, pace: 0.48 };
function startMove(p, type, side) {
  if (!p.hasBall || p.state !== 'move' || (p.move && p.moveT < MOVES[p.move.type] * 0.7)) return;
  const H = HOOP[p.team];
  if (type === 'crossover' && side === p.hand) type = Math.random() < 0.5 ? 'legs' : 'behind';
  const keepHand = (type === 'spin' || type === 'hesi' || type === 'stepback' || type === 'pace');
  p.move = { type, t: 0, D: MOVES[type] || 0.45, from: p.hand, to: keepHand ? p.hand : -p.hand, snapped: false, side: side || -p.hand, hang: type === 'crossover' || type === 'hesi' || type === 'pace', fromRel: (type !== 'spin' && ball.owner === p) ? { x: ball.pos.x - p.pos.x, y: ball.pos.y, z: ball.pos.z - p.pos.z } : null };
  p.moveT = 0; p.lastMove = type; p.lastMoveT = simTime;
  p.liveDribble = true; p.pivotOn = false;
  p.fwd(_v1); const rt = V3(-_v1.z, 0, _v1.x).negate(); // right = outside/push-off reference
  // Push-off comes from the outside foot (opposite the new hand / the original plant side).
  if (type === 'crossover' || type === 'legs' || type === 'behind') {
    p.planted = true; p.plantT = Math.max(p.plantT || 0, 0.10);
    const kx = (p.move.to < 0 ? 1 : -1) * (2.4 + p.r.speed * 1.4);
    pushImpulse(p, rt.x * kx, rt.z * kx, 0.16);
  }
  if (type === 'stepback') { const away = V3(p.pos.x - H.x, 0, p.pos.z - H.z); if (away.lengthSq() < 1e-4) away.set(-_v1.x, 0, -_v1.z); away.normalize(); retargetVel(p, away.x * 5.2, away.z * 5.2, 0.12); }
  // hesi / change of pace: the speed cap drops (stepPlayer) and the soft cap brakes the body down over ~0.2 s
  // (hooper28: was a one-step velocity multiply; an impulse here double-braked and reversed the player)
  AU.sfx('squeak'); p.stats.tricks = (p.stats.tricks || 0) + 1;
  p.fatigue = Math.min(1, (p.fatigue || 0) + 0.045);
}
// hooper36: believable defender reactions to a handler's move (no warps — only a speed cap + an eased body tilt).
// 'bite': the on-ball defender rises on the hesitation and recovers late; 'hips': a beat-late hip turn on a crossover /
// between-the-legs / behind-the-back / spin. A defender already stumbling (updateMove's crossover roll) is left alone.
// v2 graded crossover reaction. Phases: shift (weight + hips + shoulders lean toward the fake, a short real drift that way),
// plant (wrong foot planted, momentum dies — feet stay planted, no sliding), recover (delayed hip turn / crossover step
// back toward the ball; stumble adds a knee buckle and a slower first step; fall = ankle-breaker knockdown toward the fake).
const XO = { bite: { shift: 0.16, plant: 0.12, rec: 0.26, lean: 0.12, drift: 0.7 }, stumble: { shift: 0.18, plant: 0.16, rec: 0.50, lean: 0.22, drift: 1.1 }, fall: { shift: 0.18, plant: 0.10, rec: 0, lean: 0.26, drift: 1.2 } };
function xoStart(d, h, kind, fx, fz) {
  const C = XO[kind];
  d.xo = { kind, t: 0, fx, fz, h, C, side: 0 };
  const along = d.vel.x * fx + d.vel.z * fz;
  pushImpulse(d, fx * Math.max(0, C.drift - along), fz * Math.max(0, C.drift - along), C.shift);
  d.biteT = 0; d.lateHipsT = 0;
  const S = game._xo || (game._xo = {}); S[kind] = (S[kind] || 0) + 1;
}
function xoTick(d, dt) {
  const x = d.xo; if (!x) return 1;
  x.t += dt; const C = x.C, t1 = C.shift, t2 = t1 + C.plant, t3 = t2 + C.rec;
  if (d.state !== 'move' || d.stun > 0) { d.xo = null; return 1; }
  if (x.t < t1) return 1;
  if (x.t < t2) { // planted on the wrong foot: kill momentum over the plant (no skid)
    if (!x.planted) { x.planted = true; d.planted = true; d.plantT = Math.max(d.plantT || 0, C.plant + 0.04); }
    if (x.kind === 'fall' && !x.down) { x.down = true; d.xo = null; knockDown(d, V3(x.fx, 0, x.fz), 1.05, 'ankles'); return 1; }
    return 0.12;
  }
  if (x.t < t3) { const u = (x.t - t2) / Math.max(0.01, C.rec); return x.kind === 'stumble' ? 0.25 + 0.55 * u : 0.45 + 0.55 * u; }
  d.xo = null; return 1;
}
function moveReact(p, kind) {
  for (const d of teamOf(opp(p.team))) {
    if (d.state !== 'move' || d.stun > 0 || (d.stumbleT || 0) > 0 || d.xo) continue;
    if (d.id === game.userIdx && !game.autoplay) continue; // the human controls his own feet
    const dd = dist2(d.pos, p.pos); if (dd > (kind === 'bite' ? 2.6 : 2.2)) continue;
    const easy = d.team === 1 ? 1 : 0.6; // CPU defenders react a little more (keep it easy for the user)
    if (kind === 'bite') { d.biteT = 0.30 * easy + 0.05; d.biteDir = 0; }
    else { d.lateHipsT = 0.24 * easy + 0.04; d.biteDir = (p.move && p.move.to < 0 ? -1 : 1); }
  }
}
function updateMove(p, dt) {
  const m = p.move; if (!m) return;
  if (m.type === 'nutmeg') { updateNutmeg(p, dt); return; }
  m.t += dt; p.moveT = m.t; const u = m.t / m.D;
  if (m.type === 'spin') p.spinOff = Math.sin(clamp(u, 0, 1) * Math.PI * 0.5) * Math.PI * 2 * (m.side < 0 ? -1 : 1);
  if ((m.type === 'hesi' || m.type === 'pace') && u > 0.52 && !m.burst) { m.burst = true; p.fwd(_v1); const kb = (m.type === 'pace' ? 6.2 : 5.2) + p.r.speed * 2.5; pushImpulse(p, _v1.x * kb, _v1.z * kb, 0.18); moveReact(p, 'bite'); }
  if ((m.type === 'crossover' || m.type === 'legs' || m.type === 'behind') && u > 0.62 && !m.burst) {
    m.burst = true; p.fwd(_v1); const rt2 = V3(-_v1.z, 0, _v1.x).negate();
    const kf = 2.4 + p.r.speed * 1.6, kr = (m.to < 0 ? 1 : -1) * (1.1 + p.r.speed * 0.6);
    pushImpulse(p, _v1.x * kf + rt2.x * kr, _v1.z * kf + rt2.z * kr, 0.16);
  }
  if (!m.snapped && u > 0.5) {
    m.snapped = true; p.hand = m.to;
    // v2: graded defender reaction (bite → stumble → rare ankle-breaker), driven by timing and ratings. See xoReact.
    if (m.type !== 'spin' && m.type !== 'stepback') {
      p.fwd(_v1); const rt = V3(-_v1.z, 0, _v1.x); // anatomical right of the handler
      const fakeSide = (m.from < 0 ? -1 : 1); // the ball starts on m.from's side: the fake sells that way
      for (const d of teamOf(opp(p.team))) {
        const dd = dist2(d.pos, p.pos); if (dd > 2.4 || d.stun > 0 || d.state !== 'move' || d.xo) continue;
        if (d.id === game.userIdx && !game.autoplay) continue; // the human keeps his own feet
        const closing = ((p.pos.x - d.pos.x) * d.vel.x + (p.pos.z - d.pos.z) * d.vel.z) / Math.max(dd, 0.1);
        // fake direction in world (handler's right = -rt for hand -1 per sideV convention): sell toward the start hand's side
        const fx = rt.x * -fakeSide, fz = rt.z * -fakeSide;
        const leaning = (d.vel.x * fx + d.vel.z * fz) > 0.4 ? 0.14 : 0; // already drifting with the fake
        let g = 0.10 + p.r.speed * 0.30 + (p.r.handle != null ? p.r.handle : 0.6) * 0.12 - d.r.def * 0.38
          + (closing > 1.0 ? 0.20 : 0) + (dd < 1.3 ? 0.10 : 0) + leaning + (m.type === 'crossover' || m.type === 'hesi' ? 0.10 : 0)
          + (p.onFire ? 0.15 : 0) + (d.team === 1 ? 0.06 : -0.10) + (Math.random() - 0.5) * 0.45;
        const force = (typeof window !== 'undefined' && window.__xoForce) || null;
        const kind = force || (g > 0.86 ? 'fall' : g > 0.56 ? 'stumble' : g > 0.16 ? 'bite' : null);
        if (!kind) continue;
        xoStart(d, p, kind, fx, fz);
        if (kind === 'fall') { game.hype = Math.min(1, game.hype + 0.5); if (typeof AU.crowdBurst === 'function') AU.crowdBurst(0.8, p.team); }
        else if (kind === 'stumble') AU.sfx('squeak', 0.45);
        break;
      }
    }
  }
  if (m.snapped && !m.reacted && (m.type === 'crossover' || m.type === 'legs' || m.type === 'behind' || m.type === 'spin')) { m.reacted = true; moveReact(p, 'hips'); }
  if (u >= 1) { p.move = null; p.spinOff = 0; p.dribT = Math.floor(p.dribT || 0); }
}
// Trick list for later streetball moves. Only nutmeg ships in hooper14.
// Hand-keyed: And1 reference tapes under /workspace/nba-ref/and1/ were wide, multi-player,
// watermarked compilations — no clean isolated side-on nutmeg survived MediaPipe QA.
const TRICKS = {
  nutmeg: { dur: 0.92, cool: 1.85, label: 'NUTMEG' }
  // later: wrap, ankle-breaker, spin-through, behind-the-back combo, ...
};
function nearestOnBallDefender(p, maxD) {
  let best = null, bd = maxD || 2.05;
  for (const d of teamOf(opp(p.team))) {
    if (d.stun > 0 || d.state === 'stun' || d.y > 0.85) continue;
    const dd = dist2(d.pos, p.pos);
    if (dd < bd) { bd = dd; best = d; }
  }
  return best;
}
function startNutmeg(p) {
  if (!p || !p.hasBall || p.state !== 'move' || !p.liveDribble || p.pivotOn) return false;
  if ((p.trickCool || 0) > 0) return false;
  if (p.move && p.move.type === 'nutmeg') return false;
  const def = nearestOnBallDefender(p, 2.05);
  if (!def) { playPop('NO LANE', 500); return false; }
  p.fwd(_v1);
  const toDefX = def.pos.x - p.pos.x, toDefZ = def.pos.z - p.pos.z;
  const ahead = toDefX * _v1.x + toDefZ * _v1.z;
  if (ahead < 0.12) { playPop('NO LANE', 500); return false; }
  const side = (toDefX * -_v1.z + toDefZ * _v1.x) >= 0 ? 1 : -1;
  const dd = dist2(def.pos, p.pos);
  let ch = 0.74 + p.r.speed * 0.14 - def.r.def * 0.16 + (dd < 1.15 ? 0.06 : 0) + (p.onFire ? 0.10 : 0);
  ch = clamp(ch, 0.55, 0.92);
  const success = Math.random() < ch;
  const D = TRICKS.nutmeg.dur;
  p.move = { type: 'nutmeg', t: 0, D, from: p.hand, to: p.hand, snapped: false, side, def, success, handKeyed: true };
  p.moveT = 0; p.lastMove = 'nutmeg'; p.lastMoveT = simTime;
  p.liveDribble = true; p.pivotOn = false;
  p.trickCool = TRICKS.nutmeg.cool;
  p.stats.tricks = (p.stats.tricks || 0) + 1;
  p.fatigue = Math.min(1, (p.fatigue || 0) + 0.04);
  AU.sfx('squeak', 0.55);
  playPop(success ? 'NUTMEG' : 'DENIED', 700);
  def._nutmegFreeze = success ? 0.58 : 0.22;
  def.vel.x *= 0.15; def.vel.z *= 0.15;
  return true;
}
function updateNutmeg(p, dt) {
  const m = p.move; if (!m || m.type !== 'nutmeg') return;
  m.t += dt; p.moveT = m.t;
  const u = m.t / m.D;
  const def = m.def;
  p.fwd(_v1);
  const rx = -_v1.z, rz = _v1.x; // right; we'll scale by -side? side is lateral sign vs body
  if (u < 0.22) {
    p.planted = true; p.plantT = Math.max(p.plantT || 0, 0.08);
    p.vel.x *= Math.max(0, 1 - 4.5 * dt); p.vel.z *= Math.max(0, 1 - 4.5 * dt);
  } else if (u < 0.78) {
    p.planted = false;
    const fwd = (m.success ? 6.4 : 3.1) + p.r.speed * 1.5;
    const around = 1.05;
    const tx = (def ? def.pos.x : p.pos.x) + (-_v1.z) * m.side * around + _v1.x * (m.success ? 1.20 : 0.25);
    const tz = (def ? def.pos.z : p.pos.z) + _v1.x * m.side * around + _v1.z * (m.success ? 1.20 : 0.25);
    const dx = tx - p.pos.x, dz = tz - p.pos.z, L = Math.hypot(dx, dz) || 1;
    const sp = m.success ? fwd : fwd * 0.55;
    p.vel.x = damp(p.vel.x, dx / L * sp, 8, dt);
    p.vel.z = damp(p.vel.z, dz / L * sp, 8, dt);
  } else if (!m.snapped) {
    m.snapped = true;
    if (m.success) {
      if (def && def.stun <= 0) {
        def.stumbleT = Math.max(def.stumbleT || 0, 0.55);
        def.vel.x *= 0.08; def.vel.z *= 0.08;
        def.face = Math.atan2(p.pos.x - def.pos.x, p.pos.z - def.pos.z);
      }
      callout('NUTMEG!', `${lastName(p)} went through the legs`);
      AU.sfx('squeak', 0.7);
    } else {
      p.stumbleT = Math.max(p.stumbleT || 0, 0.28);
      p.vel.x *= 0.45; p.vel.z *= 0.45;
    }
  }
  if (u >= 1) { p.move = null; p.spinOff = 0; }
}
function nutmegBall(o, dt) {
  const m = o.move; if (!m || m.type !== 'nutmeg') return;
  const def = m.def;
  const u = clamp(m.t / m.D, 0, 1);
  o.fwd(_v1);
  o.handPos(_v2, o.hand);
  let tx, ty, tz;
  if (u < 0.18) {
    const s = u / 0.18;
    tx = lerp(_v2.x, o.pos.x + _v1.x * 0.35, s);
    tz = lerp(_v2.z, o.pos.z + _v1.z * 0.35, s);
    ty = lerp(_v2.y, 0.45, s);
  } else if (u < 0.62) {
    const v = (u - 0.18) / 0.44;
    const fx = def ? def.pos.x : o.pos.x + _v1.x * 0.9;
    const fz = def ? def.pos.z : o.pos.z + _v1.z * 0.9;
    if (v < 0.45) {
      const s = v / 0.45;
      tx = lerp(o.pos.x + _v1.x * 0.35, fx, s);
      tz = lerp(o.pos.z + _v1.z * 0.35, fz, s);
      ty = lerp(0.45, BALL_R + 0.02, Math.sin(s * Math.PI * 0.5));
    } else {
      const s = (v - 0.45) / 0.55;
      tx = lerp(fx, fx + _v1.x * 0.85, s);
      tz = lerp(fz, fz + _v1.z * 0.85, s);
      ty = BALL_R + 0.02 + Math.sin(s * Math.PI) * 0.42;
    }
  } else {
    const v = (u - 0.62) / 0.38;
    o.handPos(_v3, o.hand);
    const ox = (def ? def.pos.x : o.pos.x) + _v1.x * 0.85;
    const oz = (def ? def.pos.z : o.pos.z) + _v1.z * 0.85;
    tx = lerp(ox, _v3.x, v);
    tz = lerp(oz, _v3.z, v);
    ty = lerp(0.35, _v3.y, v);
  }
  if (!m.success && u > 0.40 && u < 0.72) {
    tx = lerp(tx, o.pos.x + _v1.x * 0.25, 0.40);
    tz = lerp(tz, o.pos.z + _v1.z * 0.25, 0.40);
    ty = Math.max(ty, 0.28);
  }
  ball.pos.x = damp(ball.pos.x, tx, 18, dt);
  ball.pos.y = damp(ball.pos.y, ty, 18, dt);
  ball.pos.z = damp(ball.pos.z, tz, 18, dt);
}


// ------------------------------------------------------------------ AI
const SPOTS = [[8.85, 0.15], [6.70, -5.35], [1.20, 6.62], [1.20, -6.62], [6.70, 5.35]]; // 5-out: top, R wing, L corner, R corner, L wing
const LANES = [[8.0, 0], [3.6, -4.2], [3.6, 4.2], [1.4, -0.8], [6.5, 3]];
const ISO = [[1.0, 6.8], [1.0, -6.8], [6.8, -5.6], [6.8, 5.6], [8.5, 0]];
function spotPos(team, s) { const sg = attackSign(team); return V3(sg * (HL - s[0]), 0, s[1]); }
function setTarget(p, v, turbo = false) { p.ai.t.copy(v); p.ai.turbo = turbo; }
// ---------------------------------------------------------------------------------------------
// hooper24 freelance offense: 2K-style motion sets run around the ball handler (both teams, and
// David's AI teammates). Each set = slot table (attack-relative [dist-from-baseline, z]) plus a
// repeating action timeline: basket/backdoor cuts, off-ball screens + curls, on-ball pick & roll
// or pop, corner lifts and relocation. It creates movement, not extra passes.
// hooper25: paint rectangle (19ft x 16ft: HL-5.79 = 8.535, |z| <= 2.44) helpers so sets/screens/cuts stay spaced.
const PAINT_X0 = HL - 5.79, PAINT_HALF_Z = 2.44;
function inPaintPt(team, x, z, pad = 0) {
  const sg = attackSign(team);
  return sg * x >= PAINT_X0 - pad && Math.abs(z) <= PAINT_HALF_Z + pad;
}
function pushOutOfPaint(team, v, pad = 0.55) {
  const sg = attackSign(team), dx = sg * v.x, az = Math.abs(v.z);
  if (dx < PAINT_X0 - pad || az > PAINT_HALF_Z + pad) return v;
  // Choose nearest escape: out the side (preferred for wing/corner players) or back above the FT line.
  const dTop = dx - (PAINT_X0 - pad);
  const dSide = (PAINT_HALF_Z + pad) - az;
  if ((dTop < dSide && dx < PAINT_X0 + 1.4) || (az < 0.30 && dx < PAINT_X0 + 2.6)) {
    v.x = clamp(sg * (PAINT_X0 - pad), -HL + 0.5, HL - 0.5);
  } else {
    const sz = Math.sign(v.z) || 1;
    v.z = clamp(sz * (PAINT_HALF_Z + pad), -HW + 0.4, HW - 0.4);
  }
  return v;
}
const FREELANCE = {
  motion5: { name: '5-OUT MOTION', slots: [[8.85, 0], [6.7, -5.35], [1.2, 6.62], [1.2, -6.62], [6.7, 5.35]], bigs: [], cycle: 8.6,
    seq: [[0.6, 'vcut'], [1.8, 'cut'], [3.8, 'offscreen'], [5.8, 'backdoor'], [7.4, 'lcut']] },
  four1: { name: '4-OUT 1-IN', slots: [[8.85, 0], [6.5, -5.6], [1.2, 6.62], [1.3, -6.62], [2.6, 3.0]], bigs: [4], cycle: 8.4,
    seq: [[0.6, 'vcut'], [1.4, 'flash'], [3.4, 'offscreen'], [5.4, 'cut'], [7.0, 'lift']] },
  spread: { name: 'SPREAD PICK & ROLL', slots: [[8.85, 0], [1.2, 6.62], [1.2, -6.62], [6.9, -5.6], [7.4, 3.3]], bigs: [4], cycle: 7.8,
    seq: [[1.0, 'onball'], [3.6, 'lift'], [5.8, 'reloc']] },
  horns: { name: 'HORNS', slots: [[8.85, 0], [6.1, 3.1], [6.1, -3.1], [1.2, 6.62], [1.2, -6.62]], bigs: [1, 2], cycle: 8.0,
    seq: [[1.0, 'onball'], [3.8, 'cut'], [5.4, 'lcut'], [6.6, 'reloc']] },
  // hooper28: Floppy — two shooters start outside the blocks, run off staggered big-man screens to wing + opposite corner
  floppy: { name: 'FLOPPY', slots: [[8.85, 0], [1.1, 2.8], [1.1, -2.8], [3.1, 3.5], [3.1, -3.5]], bigs: [3, 4], cycle: 8.4,
    seq: [[0.5, 'floppy'], [4.6, 'onball'], [6.6, 'reloc']] },
  // hooper28: Hammer — side pick & roll, the weak-side wing sets a baseline (hammer) screen for the corner shooter
  hammer: { name: 'HAMMER', slots: [[8.85, 0], [1.0, 6.6], [4.6, -6.2], [1.0, -6.6], [7.4, 3.3]], bigs: [4], cycle: 8.0,
    seq: [[0.8, 'onball'], [2.3, 'hammer'], [5.8, 'reloc']] },
};
const FL_KEYS = ['motion5', 'four1', 'spread', 'horns', 'floppy', 'hammer'];
const FL_OPEN = [[8.85, 0], [6.7, -5.35], [6.7, 5.35], [1.2, 6.62], [1.2, -6.62], [4.2, 6.6], [4.2, -6.6], [7.6, 4.4], [7.6, -4.4]];
let _flSeq = 0;
function flAI(q) { return !(q.id === game.userIdx && !game.autoplay); }
function flPickSet(team) {
  if (team === 0 && game.flPick && FREELANCE[game.flPick]) return game.flPick;
  const mates = teamOf(team), big = mates.slice().sort((a, b) => b.H - a.H)[0];
  const w = { motion5: 1.0, four1: 0.8, spread: 1.0, horns: 0.8, floppy: 0.7, hammer: 0.7 };
  if (big && big.r.dunk > 0.7) w.four1 += 0.6;
  if (big && big.r.shoot > 0.6) { w.horns += 0.5; w.spread += 0.3; }
  if ((game.shotClock || 24) < 10) { w.spread += 1.2; w.motion5 *= 0.5; }
  if (Math.abs(game.score[0] - game.score[1]) > 8) w.motion5 += 0.5;
  w[FL_KEYS[(team * 2 + game.quarter) % FL_KEYS.length]] += 0.4; // team/quarter flavour
  if (game.freelance && game._flLast && game._flLast[team]) w[game._flLast[team]] *= 0.35; // vary
  let tot = 0; for (const k of FL_KEYS) tot += w[k];
  let r = Math.random() * tot; for (const k of FL_KEYS) { r -= w[k]; if (r <= 0) return k; }
  return 'motion5';
}
function startFreelance(team, key) {
  const set = FREELANCE[key], owner = ball.owner, sg = Math.random() < 0.5 ? 1 : -1;
  const fl = { id: ++_flSeq, key, name: set.name, team, t: 0, k: 0, mirror: sg, slot: {}, ov: {}, possStart: simTime - game.possT };
  const mates = teamOf(team).filter(q => q !== owner);
  const bigs = mates.slice().sort((a, b) => b.H - a.H).slice(0, set.bigs.length);
  if (owner) fl.slot[owner.id] = 0;
  const free = [1, 2, 3, 4].filter(i => !set.bigs.includes(i));
  set.bigs.forEach((si, i) => { if (bigs[i]) fl.slot[bigs[i].id] = si; });
  for (const q of mates) {
    if (fl.slot[q.id] != null) continue;
    let best = -1, bd = 1e9;
    for (const si of free) { const d = dist2(q.pos, flSpotPos(fl, si)); if (d < bd) { bd = d; best = si; } }
    if (best < 0) best = free[0] || 1;
    fl.slot[q.id] = best; free.splice(free.indexOf(best), 1);
  }
  game.freelance = fl;
  game._flLast = game._flLast || {}; game._flLast[team] = key;
  if (typeof playPop === 'function') playPop(team === 0 ? set.name : 'CPU · ' + set.name, 1300);
}
function flSpot(fl, si) { const s = FREELANCE[fl.key].slots[si] || SPOTS[si]; return [s[0], s[1] * fl.mirror]; }
function flSpotPos(fl, si) { return spotPos(fl.team, flSpot(fl, si)); }
function flOffBall(fl) { const o = ball.owner; return teamOf(fl.team).filter(q => q !== o && q.state === 'move' && flAI(q)); }
function startClearOut(p) {
  const fl = game.freelance;
  const side = (p.pos.z >= 0 ? 1 : -1);
  // Pick an open perimeter corner/wing spot on the player's current side (never cross back through the paint).
  const cands = [[1.3, side * 6.5], [4.8, side * 6.2], [7.2, side * 4.9], [8.85, 0], [1.3, -side * 6.5]];
  let best = cands[0], bs = -1;
  for (const s of cands) {
    const v = spotPos(p.team, s);
    const sc = Math.min(...teamOf(p.team).filter(m => m !== p).map(m => dist2(m.pos, v)));
    if (sc > bs) { bs = sc; best = s; }
  }
  p._clearSpot = best;
  p._clearUntil = simTime + 2.8;
  if (fl && fl.team === p.team) fl.ov[p.id] = { s: best, until: simTime + 2.8 };
}
function paintOffBusy(team, exclude) {
  return teamOf(team).some(q => q !== exclude && (inPaintPt(team, q.pos.x, q.pos.z, 0.35) || q.cutT > 0 || (q._flDive && simTime < q._flDive)));
}
function flAction(fl, a) {
  const o = ball.owner; if (!o || o.team !== fl.team) return;
  const off = flOffBall(fl); if (!off.length) return;
  const set = FREELANCE[fl.key];
  const isBig = q => set.bigs.includes(fl.slot[q.id]);
  const ready = q => q.cutT <= 0 && !q._route && !(q._clearUntil && simTime < q._clearUntil) && !(q._flScr && simTime < q._flScr.until);
  const perim = off.filter(q => !isBig(q) && ready(q));
  const pick = arr => arr[(Math.random() * arr.length) | 0];
  if (a === 'cut' && perim.length) {
    // Only 1 offensive player in the paint at a time: wait if paint already occupied or someone is clearing out.
    if (paintOffBusy(fl.team, o) || off.some(q => q._clearUntil && simTime < q._clearUntil)) return;
    const outs = perim.filter(q => !inPaintPt(fl.team, q.pos.x, q.pos.z, 0.4));
    const pool = outs.length ? outs : perim;
    const c = pool.slice().sort((x, y) => dist2(y.pos, o.pos) - dist2(x.pos, o.pos))[0];
    c.cutT = 1.45 + Math.random() * 0.25; c._flBackdoor = false;
    const ring = perim.map(q => fl.slot[q.id]); const rot = ring.slice(1).concat(ring[0]);
    perim.forEach((q, i) => { fl.slot[q.id] = rot[i]; });
    fl.last = 'CUT';
  } else if (a === 'backdoor' && perim.length) {
    if (paintOffBusy(fl.team, o) || off.some(q => q._clearUntil && simTime < q._clearUntil)) return;
    const outs = perim.filter(q => !inPaintPt(fl.team, q.pos.x, q.pos.z, 0.6));
    if (!outs.length) return;
    const defs = teamOf(opp(fl.team));
    const deny = outs.filter(q => { const d = q._defBy || defs[q.idx]; return d && dist2(d.pos, o.pos) < dist2(q.pos, o.pos) - 0.2; });
    const c = deny[0] || pick(outs);
    c.cutT = 1.35; c._flBackdoor = true;
    // Rotate slot so after backdoor clears out it fills an opposite perimeter spot cleanly.
    const ring = perim.map(q => fl.slot[q.id]); const rot = ring.slice(1).concat(ring[0]);
    perim.forEach((q, i) => { fl.slot[q.id] = rot[i]; });
    fl.last = 'BACKDOOR';
  } else if (a === 'offscreen' && off.length >= 2) {
    if (off.some(q => q._route)) return;
    // Screens must be set away from the paint on a perimeter teammate who is outside the paint.
    const perimOut = perim.filter(q => !inPaintPt(fl.team, q.pos.x, q.pos.z, 0.8) && Math.abs(q.pos.z) > 2.6);
    const scrPool = off.filter(q => ready(q) && q.screen <= 0);
    const scr = scrPool.find(isBig) || scrPool.slice().sort((x, y) => y.H - x.H)[0];
    const rec = perimOut.filter(q => q !== scr).sort((x, y) => dist2(x.pos, o.pos) - dist2(y.pos, o.pos)).pop();
    if (!scr || !rec) return;
    scr._flScr = { for: rec, until: simTime + 1.3 };
    const side = rec.pos.z >= 0 ? 1 : -1;
    // Curl target cleanly outside the paint & elbow (wing 3-pt area, never [5.6, 2.8] on the key line).
    rec._flCurl = { from: simTime + 0.50, until: simTime + 2.4, s: [6.4, side * 4.6] };
    const s1 = fl.slot[scr.id], s2 = fl.slot[rec.id]; fl.slot[scr.id] = s2; fl.slot[rec.id] = s1;
    fl.last = 'OFF-BALL SCREEN';
  } else if (a === 'vcut' || a === 'lcut') {
    // V-cut: walk your man toward the rim, plant, explode back out to the catch spot. L-cut: up the lane line from
    // the block to the elbow, then a hard 90° out to the wing.
    const pool = perim.filter(q => !q._route);
    if (!pool.length) return;
    const fr = q => Math.min(...teamOf(fl.team).filter(m => m !== q).map(m => dist2(m.pos, q.pos)));
    const c = pool.slice().sort((x, y) => dist2(x.pos, o.pos) - dist2(y.pos, o.pos))[Math.min(1, pool.length - 1)];
    const sg = attackSign(fl.team), cx = HL - sg * c.pos.x, cz = c.pos.z; // court-relative [x from baseline, z]
    const side = cz >= 0 ? 1 : -1;
    let pts;
    if (a === 'vcut') {
      const dx = (3.4 - cx), dz = (side * 3.4 - cz), L = Math.hypot(dx, dz) || 1;
      const dip = [cx + dx / L * 2.0, cz + dz / L * 2.0], back = [cx - dx / L * 0.5, cz - dz / L * 0.5];
      const dv = spotPos(fl.team, dip);
      if (teamOf(fl.team).some(m => m !== c && dist2(m.pos, dv) < 3.2)) return;
      pts = [{ s: dip, turbo: false }, { s: back, turbo: true }];
    } else {
      const ev = spotPos(fl.team, [5.2, side * 3.3]);
      if (teamOf(fl.team).some(m => m !== c && dist2(m.pos, ev) < 3.2)) return;
      pts = [{ s: [1.4, side * 3.3], turbo: false }, { s: [5.2, side * 3.3], turbo: false }, { s: [6.4, side * 6.0], turbo: true }];
    }
    c._route = { pts, i: 0, until: simTime + 3.2, kind: a };
    fl.last = a === 'vcut' ? 'V-CUT' : 'L-CUT';
  } else if (a === 'floppy') {
    // Shooters split to opposite sides off stationary big screens at the block/elbow; after screening, bigs space out.
    const sh = off.filter(q => !isBig(q) && fl.slot[q.id] !== 0 && ready(q)), bg = off.filter(q => isBig(q) && ready(q));
    if (sh.length >= 2 && sh[0].pos.z < sh[1].pos.z) { const tmp = sh[0]; sh[0] = sh[1]; sh[1] = tmp; }
    const s0 = sh.length ? (sh[0].pos.z >= 0 ? 1 : -1) : fl.mirror;
    const usedBg = new Set();
    sh.slice(0, 2).forEach((q, i) => {
      const side = i === 0 ? s0 : -s0;
      const scr = bg.filter(b => !usedBg.has(b.id)).sort((a, b) => Math.abs(a.pos.z - side * 3.5) - Math.abs(b.pos.z - side * 3.5))[0];
      const scrSpot = [3.1, side * 3.5];
      if (scr) {
        usedBg.add(scr.id);
        scr._flScr = { for: q, pos: spotPos(fl.team, scrSpot), until: simTime + 1.45 };
        // After the 1.45s screen, big spaces cleanly out to the open corner/wing on the far side of the shooter.
        fl.ov[scr.id] = { s: i === 0 ? [1.3, side * 6.5] : [6.5, side * 5.0], until: simTime + 4.4 };
      }
      const fin = i === 0 ? [6.6, side * 5.3] : [1.2, side * 6.5];
      q._route = { pts: i === 0
        ? [{ s: [1.5, side * 3.3], turbo: false }, { s: [3.7, side * 4.4], turbo: true }, { s: fin, turbo: true }]
        : [{ s: [1.5, side * 3.8], turbo: false }, { s: fin, turbo: true }],
        i: 0, until: simTime + 3.2, kind: 'floppy' };
      fl.ov[q.id] = { s: fin, until: simTime + 4.4 };
    });
    fl.last = 'FLOPPY';
  } else if (a === 'hammer') {
    // weak-side wing screens the weak-corner defender; the corner shooter fades along the baseline behind it
    const hs = o.pos.z >= 0 ? 1 : -1;
    const wing = perim.filter(q => Math.sign(q.pos.z || 1) !== hs).sort((x, y) => Math.abs(y.pos.z) - Math.abs(x.pos.z));
    const corner = wing.slice().sort((x, y) => hoopDist(x) - hoopDist(y))[0], scr = wing.find(q => q !== corner);
    if (!corner || !scr) return;
    scr._flScr = { for: corner, pos: spotPos(fl.team, [2.2, -hs * 4.9]), until: simTime + 1.4 };
    fl.ov[scr.id] = { s: [5.4, -hs * 5.8], until: simTime + 3.8 };
    corner._route = { pts: [{ s: [1.6, -hs * 5.6], turbo: false }, { s: [0.8, -hs * 6.7], turbo: true }], i: 0, until: simTime + 3.0, kind: 'hammer' };
    fl.ov[corner.id] = { s: [0.8, -hs * 6.7], until: simTime + 3.8 };
    fl.last = 'HAMMER';
  } else if (a === 'onball') {
    if (off.some(q => q._route || (q._flScr && simTime < q._flScr.until))) return;
    if (hoopDist(o) < 5.0 || inPaintPt(fl.team, o.pos.x, o.pos.z, 0.8)) return; // screen away from paint
    const scr = off.filter(q => isBig(q) && ready(q)).sort((x, y) => dist2(x.pos, o.pos) - dist2(y.pos, o.pos))[0]
      || off.filter(ready).slice().sort((x, y) => y.H - x.H)[0];
    if (!scr || scr.screen > 0) return;
    scr.screen = 2.6; scr._flPop = (scr.r.shoot > 0.55 || paintOffBusy(fl.team, o)) ? simTime + 4.5 : 0;
    if (fl.key === 'horns' && !paintOffBusy(fl.team, o)) { const other = off.find(q => q !== scr && isBig(q)); if (other) other._flDive = simTime + 2.0; }
    fl.last = scr._flPop ? 'PICK & POP' : 'PICK & ROLL';
  } else if (a === 'flash') {
    const b = off.find(q => isBig(q) && ready(q));
    if (b) { fl.ov[b.id] = { s: [6.2, 2.9 * fl.mirror], until: simTime + 1.9 }; fl.last = 'FLASH'; }
  } else if (a === 'lift') {
    const c = perim.find(q => { const s = flSpot(fl, fl.slot[q.id]); return s[0] < 2; });
    if (c) { const s = flSpot(fl, fl.slot[c.id]); fl.ov[c.id] = { s: [4.6, Math.sign(s[1]) * 6.4], until: simTime + 2.6 }; fl.last = 'LIFT'; }
  } else if (a === 'reloc' && off.length) {
    // Most crowded off-ball man drifts to the most open perimeter spot on the floor.
    const crowd = q => Math.min(...teamOf(fl.team).filter(m => m !== q).map(m => dist2(m.pos, q.pos)));
    const c = off.filter(ready).slice().sort((x, y) => crowd(x) - crowd(y))[0];
    if (!c) return;
    let best = null, bs = -1;
    for (const s of FL_OPEN) {
      const v = spotPos(fl.team, s);
      const sc = Math.min(...teamOf(fl.team).filter(m => m !== c).map(m => dist2(m.pos, v)));
      if (sc > bs) { bs = sc; best = s; }
    }
    if (best) { fl.ov[c.id] = { s: best, until: simTime + 3.0 }; fl.last = 'RELOCATE'; }
  }
}
function freelanceTick(dt) {
  const o = ball.owner;
  let fl = game.freelance;
  if (fl) {
    const ps = simTime - game.possT;
    if (game.state !== 'play' || game.poss !== fl.team || Math.abs(ps - fl.possStart) > 0.3 || (o && o.team !== fl.team)) { game.freelance = fl = null; }
  }
  if (game.state !== 'play' || !o) return;
  if (!fl) {
    if (game.possT < 2.2 || Math.sign(o.pos.x || 1) !== attackSign(o.team) || Math.abs(o.pos.x) > HL - 0.2 || hoopDist(o) > 10.8) return;
    if (game._flKeyPoss === `${o.team}|${(simTime - game.possT).toFixed(1)}`) return;
    game._flKeyPoss = `${o.team}|${(simTime - game.possT).toFixed(1)}`;
    if (o.team === 0 && game.flPick === 'off') return;
    startFreelance(o.team, flPickSet(o.team)); fl = game.freelance;
    if (!fl) return;
  }
  if (fl.slot[o.id] == null) fl.slot[o.id] = 0;
  const set = FREELANCE[fl.key];
  const prevT = fl.t % set.cycle; fl.t += dt; const nowT = fl.t % set.cycle;
  for (const [at, a] of set.seq) if ((prevT < at && nowT >= at) || (nowT < prevT && at <= nowT)) flAction(fl, a);
}
// Off-ball target for p under the active freelance, or null. Returns {spot} or {pos, face, hold}.
function freelanceTarget(p, owner) {
  const fl = game.freelance; if (!fl || fl.team !== p.team || !owner || owner.team !== p.team) return null;
  if (p._flScr && simTime < p._flScr.until) {
    const r = p._flScr.for;
    if (p._flScr.pos) {
      const sp = p._flScr.pos.clone();
      pushOutOfPaint(p.team, sp, 0.70);
      sp.x = clamp(sp.x, -HL + 0.5, HL - 0.5); sp.z = clamp(sp.z, -HW + 0.4, HW - 0.4);
      return { pos: sp, face: r, screen: true };
    }
    const d = teamOf(opp(p.team)).find(q => q._man === r) || teamOf(opp(p.team))[r.idx];
    if (d && r.state === 'move') {
      const dir = V3(d.pos.x - r.pos.x, 0, d.pos.z - r.pos.z); if (dir.lengthSq() < 0.01) dir.set(1, 0, 0); dir.normalize();
      const sp = V3(r.pos.x, 0, r.pos.z).addScaledVector(dir, 1.25);
      pushOutOfPaint(p.team, sp, 0.70);
      sp.x = clamp(sp.x, -HL + 0.5, HL - 0.5); sp.z = clamp(sp.z, -HW + 0.4, HW - 0.4);
      return { pos: sp, face: r, screen: true };
    }
  }
  if (p._route) {
    const R = p._route;
    if (simTime > R.until || R.i >= R.pts.length || p.hasBall) p._route = null;
    else {
      const w = R.pts[R.i], wp = spotPos(p.team, w.s);
      if (dist2(p.pos, wp) < (R.i < R.pts.length - 1 ? 0.75 : 0.6)) { R.i++; if (R.i >= R.pts.length) { p._route = null; fl.ov[p.id] = { s: w.s, until: simTime + 2.8 }; return { spot: w.s }; } }
      const w2 = R.pts[Math.min(R.i, R.pts.length - 1)];
      return { spot: w2.s, turbo: !!w2.turbo, curl: true, route: R.kind };
    }
  }
  if (p._flCurl && simTime >= p._flCurl.from && simTime < p._flCurl.until) return { spot: p._flCurl.s, turbo: false, curl: true };
  if (p._flDive && simTime < p._flDive) return { spot: [1.5, 0.8 * fl.mirror], turbo: true, curl: true };
  const ov = fl.ov[p.id]; if (ov && simTime < ov.until) return { spot: ov.s };
  const si = fl.slot[p.id]; if (si == null) return null;
  return { spot: flSpot(fl, si) };
}

function assignMatchups() {
  // Unique man-to-man: keep last assignment when still valid, else closest unused.
  const offTeam = (ball.owner ? ball.owner.team : (typeof game !== 'undefined' ? game.poss : 0));
  for (let tm = 0; tm < 2; tm++) {
    const defs = teamOf(tm), opps = teamOf(opp(tm));
    if (tm === offTeam) { for (const d of defs) d._man = null; continue; }
    const used = new Set();
    for (const d of defs) {
      if (d._man && opps.includes(d._man) && !used.has(d._man.id)) used.add(d._man.id);
      else d._man = null;
    }
    const order = defs.slice().sort((a, b) => {
      const da = a._man ? -1 : dist2(a.pos, (ball.owner || a).pos);
      const db = b._man ? -1 : dist2(b.pos, (ball.owner || b).pos);
      return da - db;
    });
    for (const d of order) {
      if (d._man) continue;
      let best = null, bd = 1e9;
      for (const o of opps) {
        if (used.has(o.id)) continue;
        const dd = dist2(d.pos, o.pos);
        if (dd < bd) { bd = dd; best = o; }
      }
      if (best) { d._man = best; used.add(best.id); }
    }
  }
}
// hooper24 spacing pass (after aiThink): an off-ball attacker's destination keeps ≥3 m from every teammate's spot and
// position (≥3.6 m from the handler) — two shooters drifting to the same wing was the main pack3 source in the half court.
// Screeners, cutters and divers are exempt so the freelance actions still happen.
function spaceOffBall(p) {
  const o = ball.owner; if (!o || o.team !== p.team || o === p || game.state !== 'play') return;
  if ((p.screen > 0) || (p._flScr && simTime < p._flScr.until) || p.cutT > 0 || (p._flDive && simTime < p._flDive)) return;
  const clearing = !!(p._clearUntil && simTime < p._clearUntil);
  if (p.id === game.userIdx && !game.autoplay) return;
  const t = p.ai.t;
  for (let it = 0; it < 2; it++) {
    for (const q of teamOf(p.team)) {
      if (q === p) continue;
      const minD = q === o ? 3.6 : 3.0;
      // hooper35: at NBA pace a teammate's spot could sit in a running player's lane — also space from where he'll be in 0.6 s.
      const qs = Math.hypot(q.vel.x, q.vel.z);
      const ahead = qs > 3.0 ? _v2.set(q.pos.x + q.vel.x * 0.6, 0, q.pos.z + q.vel.z * 0.6) : null;
      for (const ref of [q.pos, q.ai.t, ahead]) {
        if (!ref || (q === o && ref === q.ai.t)) continue;
        let dx = t.x - ref.x, dz = t.z - ref.z; const d = Math.hypot(dx, dz);
        if (d >= minD) continue;
        if (d < 1e-3) { dx = 0; dz = (p.idx % 2 ? 1 : -1); } else { dx /= d; dz /= d; }
        t.x = clamp(ref.x + dx * minD, -HL + 0.5, HL - 0.5); t.z = clamp(ref.z + dz * minD, -HW + 0.4, HW - 0.4);
      }
    }
  }
  if (!clearing) pushOutOfPaint(p.team, t, 0.70);
  // Route around the paint if a perimeter player is moving cross-court so corners don't jog straight through the lane.
  const sg = attackSign(p.team);
  if (!inPaintPt(p.team, p.pos.x, p.pos.z, 0) && Math.abs(t.z - p.pos.z) > 4.2 && sg * p.pos.x > PAINT_X0 - 1.5 && sg * t.x > PAINT_X0 - 1.5) {
    t.x = sg * (PAINT_X0 - 1.5);
    t.z = clamp(p.pos.z + Math.sign(t.z - p.pos.z) * 3.0, -HW + 0.4, HW - 0.4);
    return;
  }
  // Route around a teammate standing on the path (slow pace made two attackers + their defenders cross in a 4-pack).
  const sx = t.x - p.pos.x, sz = t.z - p.pos.z, L = Math.hypot(sx, sz); if (L < 2.0) return;
  const ux = sx / L, uz = sz / L;
  for (const q of teamOf(p.team)) {
    if (q === p) continue;
    const rx = q.pos.x - p.pos.x, rz = q.pos.z - p.pos.z;
    const along = rx * ux + rz * uz; if (along < 0.4 || along > L - 0.4) continue;
    const perp = rx * -uz + rz * ux; if (Math.abs(perp) >= 2.0) continue;
    const side = (p._sobSide && (simTime - (p._sobSideT || 0)) < 1.5 && p._sobQ === q.id) ? p._sobSide : (perp >= 0 ? -1 : 1);
    p._sobSide = side; p._sobSideT = simTime; p._sobQ = q.id;
    t.x = clamp(q.pos.x + (-uz) * side * 2.5, -HL + 0.5, HL - 0.5);
    t.z = clamp(q.pos.z + ux * side * 2.5, -HW + 0.4, HW - 0.4);
    pushOutOfPaint(p.team, t, 0.70);
    break;
  }
}
// hooper24: help defenders don't stack — an off-ball defender keeps ≥2.4 m from teammates' spots (helper and on-ball exempt).
function spaceDefense(p) {
  const o = ball.owner; if (!o || o.team === p.team || game.state !== 'play' || p._helped || p._man === o) return;
  if (p.id === game.userIdx && !game.autoplay) return;
  const t = p.ai.t;
  for (const q of teamOf(p.team)) {
    if (q === p) continue;
    for (const ref of [q.pos, q.ai.t]) {
      let dx = t.x - ref.x, dz = t.z - ref.z; const d = Math.hypot(dx, dz);
      if (d >= 2.8) continue;
      if (d < 1e-3) { dx = 0; dz = (p.idx % 2 ? 1 : -1); } else { dx /= d; dz /= d; }
      t.x = clamp(ref.x + dx * 2.8, -HL + 0.4, HL - 0.4); t.z = clamp(ref.z + dz * 2.8, -HW + 0.4, HW - 0.4);
    }
  }
  const atk = opp(p.team);
  if (p._man && !inPaintPt(atk, p._man.pos.x, p._man.pos.z, 0.25)) pushOutOfPaint(atk, t, 0.25);
}
// hooper36: CPU defensive schemes (authentic mix instead of the old always-on full-court pickup).
// Base man-to-man; 2-3 / 3-2 zones by possession (the quarter tilts which zone); an occasional half-court trap; full-court
// pressure only situationally (some possessions after a make, late in a close game when trailing). Internal only:
// game._defScheme[team] = { kind, t0 } (no on-screen text). Team 0 (the user's side) stays man with a half-court pickup.
const DEF_ZONES = {
  z23: [[6.2, -2.4], [6.2, 2.4], [1.5, 0], [2.0, -3.7], [2.0, 3.7]],
  z32: [[7.2, 0], [5.4, -4.2], [5.4, 4.2], [1.9, -2.3], [1.9, 2.3]]
};
function defSchemeOf(team) {
  if (!game._defScheme) game._defScheme = [null, null];
  const offT = opp(team), key = (game._possN || 0);
  let S = game._defScheme[team];
  if (game._dsPoss !== game.poss || (game.possT || 0) < (game._dsPossT || 0) - 0.5) { game._possN = (game._possN || 0) + 1; game._dsPoss = game.poss; }
  game._dsPossT = game.possT || 0;
  if (S && S.key === game._possN) return S;
  let kind = 'man';
  if (team === 1 && !autoplayCpu()) {
    // own PRNG (does not shift the global Math.random stream the rest of the sim and the test seeds rely on)
    let sd = ((game._possN || 0) * 2654435761 + (game.quarter || 1) * 40503 + (game.score[0] || 0) * 977 + (game.score[1] || 0) * 131 + 0x9e3779b9) >>> 0;
    const rnd = () => { sd = (sd + 0x6D2B79F5) >>> 0; let t = sd; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const r = rnd(), late = game.quarter >= 4 && (game.clock || 0) < 75 && !game.overtime;
    const trailing = (game.score[team] || 0) < (game.score[offT] || 0);
    const afterMake = game._lastMadeTeam === team && simTime - (game._lastMadeT || -99) < 4;
    if (late && trailing && r < 0.55) kind = 'press';
    else if (afterMake && r < 0.20) kind = 'press';
    else {
      const q = game.quarter || 1, r2 = rnd();
      const zA = q % 2 ? 'z23' : 'z32', zB = q % 2 ? 'z32' : 'z23';
      kind = r2 < 0.60 ? 'man' : r2 < 0.78 ? zA : r2 < 0.87 ? zB : r2 < 0.95 ? 'trap' : 'man';
    }
  }
  S = game._defScheme[team] = { kind, key: game._possN, t0: simTime };
  const L = game._defLog || (game._defLog = {}); L[kind] = (L[kind] || 0) + 1;
  // zone spot assignment (greedy, once per possession)
  if (DEF_ZONES[kind]) {
    const own = HOOP[offT], sg = Math.sign(own.x || 1), mates = teamOf(team).slice(), used = new Set();
    DEF_ZONES[kind].forEach((sp, i) => { let best = null, bd = 1e9; for (const q of mates) { if (used.has(q)) continue; const d = Math.hypot(q.pos.x - (own.x - sg * sp[0]), q.pos.z - sp[1]); if (d < bd) { bd = d; best = q; } } if (best) { used.add(best); best._zoneI = i; } });
  }
  return S;
}
// hooper36: a defender holding a spot (zone spot / get-back pack) shades ~1.1 m off a sprinting cutter's lane instead of
// parking in it (hooper35's press skipped these spots; man/zone bodied every off-ball sprint). Same idea as the man trail.
function laneShade(p, tgt, opps) {
  for (const o of opps) {
    const ms = Math.hypot(o.vel.x, o.vel.z); if (ms < 3.2) continue;
    const vx = o.vel.x / ms, vz = o.vel.z / ms, rx = tgt.x - o.pos.x, rz = tgt.z - o.pos.z;
    const along = rx * vx + rz * vz; if (along < -0.6 || along > 5.0) continue;
    const lat = rx * -vz + rz * vx; if (Math.abs(lat) > 1.15) continue;
    const sd = ((p.pos.x - o.pos.x) * -vz + (p.pos.z - o.pos.z) * vx) >= 0 ? 1 : -1;
    const k = clamp((ms - 3.2) / 1.2, 0, 1), push = (1.15 - sd * lat) * k;
    if (push > 0) { tgt.x += -vz * sd * push; tgt.z += vx * sd * push; }
  }
  return tgt;
}
function zoneSpot(kind, i, own, h) {
  const sp = DEF_ZONES[kind][i], sg = Math.sign(own.x || 1);
  const bz = h ? clamp(h.pos.z, -6, 6) : 0, bo = h ? clamp(Math.abs(own.x - h.pos.x), 1, 9) : 5;
  const out = sp[0] + clamp((bo - 5.5) * 0.18, -0.6, 0.7), z = sp[1] + bz * 0.32;
  return V3(own.x - sg * out, 0, clamp(z, -HW + 0.6, HW - 0.6));
}
function aiThink(p) {
  const ai = p.ai; ai.face = null; ai.def = false;
  if (!(p.boxOut > 0) && (p.id !== game.userIdx || game.autoplay)) p.intense = false;
  const team = p.team, H = HOOP[team], own = HOOP[opp(team)];
  const owner = ball.owner, pt = owner ? owner.team : game.poss;
  // loose ball / rebounds
  if (!owner && !(ball.pass && !ball.pass.lob && ball.pass.to.team === team) && !(ball.pass && ball.pass.to === p)) {
    if (ball.shot) { autoBoxOut(p, ball.shot); return; }
    const mine = teamOf(team).filter(q => q.stun <= 0).sort((a, b) => dist2(a.pos, ball.pos) - dist2(b.pos, ball.pos));
    // hooper24: only one offensive crasher on a shot (others get back / space) — fewer putback loops and packs.
    const rank = mine.indexOf(p), n = ball.shot ? (ball.lastTeam === team ? (dist2(p.pos, ball.pos) < 2.2 ? 1 : 0) : 2) : 3;
    const skip = ball.restrict === team;
    if (!skip && rank >= 0 && rank < (ball.restrict >= 0 ? 1 : n)) {
      const lead = Math.hypot(ball.vel.x, ball.vel.z) > 2.5 ? 0.6 : 0.35; // v2p: lead a fast-rolling ball (chasers trailed it ~2 m for 4+ s)
      let tx = ball.pos.x + ball.vel.x * lead, tz = ball.pos.z + ball.vel.z * lead;
      if (ball.shot && !ball.shot.rim) { const hh = HOOP[ball.shot.hoop]; const ang = Math.atan2(p.pos.z - hh.z, p.pos.x - hh.x); tx = hh.x + Math.cos(ang) * 1.3; tz = hh.z + Math.sin(ang) * 1.3; }
      // Only the closest player crashes the ball; others ring around it so the pack doesn't stack.
      if (rank > 0) {
        const ang = (p.idx * 1.256) + rank * 2.1;
        const rad = 1.15 + rank * 0.45;
        tx += Math.cos(ang) * rad; tz += Math.sin(ang) * rad;
      }
      setTarget(p, _v1.set(clamp(tx, -HL, HL), 0, clamp(tz, -HW, HW)), true);
      if (p.y === 0 && p.state === 'move' && dist2(p.pos, ball.pos) < 1.3 && ball.pos.y > p.H * 1.2 && ball.pos.y < p.H * 1.3 + 1.5 && ball.vel.y < 1) jump(p, 'reb');
      return;
    }
  }
  if (pt === team) {
    if (owner === p) { if (p.id === game.userIdx && !game.autoplay) return; return handlerThink(p); }
    if (ball.pass && ball.pass.to === p && !ball.pass.lob) {
      const pa = ball.pass;
      // v2l: past the planned arrival the receiver goes and gets the ball (it was waiting on a stale target point)
      if (pa.t > (pa.T || 0.6) * 0.85) { setTarget(p, _v1.set(clamp(ball.pos.x + ball.vel.x * 0.25, -HL, HL), 0, clamp(ball.pos.z + ball.vel.z * 0.25, -HW, HW)), true); ai.turbo = true; }
      else setTarget(p, _v1.set(pa.tgt.x, 0, pa.tgt.z));
      return;
    }
    // off-ball offense: keep handler/freelance stable while a pass is in flight so teammates don't snap to SPOTS and back.
    const h = owner || (ball.pass && ball.pass.to && ball.pass.to.team === team ? ball.pass.to : null) || p;
    const flH = owner || (ball.pass && ball.pass.to && ball.pass.to.team === team ? ball.pass.to : null);
    let spot = SPOTS[p.idx], flT = null;
    if (flH && p.screen <= 0 && p.cutT <= 0) flT = freelanceTarget(p, flH);
    if (flT && flT.pos) { setTarget(p, flT.pos, false); ai.face = flT.face; return; }
    if (flT) { spot = flT.spot; if (flT.turbo) ai.turbo = true; }
    if (p._wasCut && p.cutT <= 0) { p._wasCut = false; startClearOut(p); }
    const clearing = !!(p._clearUntil && simTime < p._clearUntil);
    if (clearing && p._clearSpot) { spot = p._clearSpot; if (inPaintPt(team, p.pos.x, p.pos.z, 0.5)) ai.turbo = true; }
    let allowPaint = false;
    if (p.screen > 0 && owner) {
      const hd = teamOf(opp(team)).find(q => q._man === owner) || teamOf(opp(team))[owner.idx];
      const dir = V3(hd.pos.x - owner.pos.x, 0, hd.pos.z - owner.pos.z); if (dir.lengthSq() < 0.01) dir.set(1, 0, 0); dir.normalize();
      if (p.screen > 1.0) {
        const sp = V3(owner.pos.x, 0, owner.pos.z).addScaledVector(dir, 1.0);
        pushOutOfPaint(team, sp, 0.65);
        sp.x = clamp(sp.x, -HL + 0.5, HL - 0.5); sp.z = clamp(sp.z, -HW + 0.4, HW - 0.4);
        setTarget(p, sp); ai.face = owner; return;
      }
      const rolling = !(p._flPop && simTime < p._flPop) && !paintOffBusy(team, p);
      if (rolling) allowPaint = true;
      spot = rolling ? [1.7, (p.pos.z >= 0 ? 1 : -1) * 1.4] : [7.2, (p.pos.z >= 0 ? 1 : -1) * 3.4]; // roll (outside crowded paint) or pop
    } else if (game.play === 'iso' && !flT && !clearing) spot = ISO[p.idx];
    else if (typeof numbersAhead === 'function' && owner && game.possT < 4.5 && (numbersAhead(team) >= 2 || (p._fbUntil && simTime < p._fbUntil))) {
      if (numbersAhead(team) >= 2 && !(p._fbUntil && simTime < p._fbUntil)) p._fbUntil = simTime + 1.4;
      const mates = teamOf(team).slice().sort((a, b) => hoopDist(b) - hoopDist(a));
      if (p === mates[0]) { spot = [2.2, p.idx % 2 ? -5.0 : 5.0]; ai.turbo = true; }
      else { spot = LANES[p.idx]; ai.turbo = true; }
    } else if (game.possT < 2.4 && flH && Math.sign(flH.pos.x) !== attackSign(team)) { spot = LANES[p.idx]; ai.turbo = game.possT < 1.6; }
    if (p.cutT > 0) {
      p._wasCut = true;
      const side = (p.idx % 2 ? -1 : 1);
      spot = p._flBackdoor ? [1.6, (p.pos.z >= 0 ? 1 : -1) * 2.0] : [2.0, side * 1.8];
      if (!paintOffBusy(team, p)) allowPaint = true;
      // Finish the cut early once the player reaches the lane target so they immediately clear to the perimeter.
      if (dist2(p.pos, spotPos(team, spot)) < 1.05) { p.cutT = 0; p._wasCut = false; startClearOut(p); spot = p._clearSpot; allowPaint = false; ai.turbo = true; }
    }
    if (p._flDive && simTime < p._flDive && !paintOffBusy(team, p)) allowPaint = true;
    const flMove = !!(flT && flT.curl);
    const onRoute = !!(flT && flT.route);
    const tp = spotPos(team, spot);
    if (!allowPaint) pushOutOfPaint(team, tp, onRoute ? 0.35 : 0.70);
    if (h && h !== p && !flMove && !allowPaint && !onRoute && dist2(tp, h.pos) < 4.5) {
      // Push along perimeter/sideline away from handler, never across into the paint.
      const sz = Math.sign(tp.z - h.pos.z) || (Math.abs(tp.z) > 2 ? Math.sign(tp.z) : (p.idx % 2 ? 1 : -1));
      tp.z = clamp(h.pos.z + sz * 5.0, -HW + 0.4, HW - 0.4);
      pushOutOfPaint(team, tp, 0.70);
    }
    for (const q of teamOf(team)) {
      if (q === p || q === h || allowPaint || onRoute) continue;
      if (dist2(tp, q.pos) < 3.2) {
        const sz = Math.sign(tp.z - q.pos.z) || 1;
        const nz = tp.z + sz * 3.0;
        if (Math.abs(nz) <= HW - 0.4) tp.z = nz;
        else tp.x = clamp(tp.x + (Math.sign(tp.x - q.pos.x) || -attackSign(team)) * 2.4, -HL + 0.5, HL - 0.5);
        pushOutOfPaint(team, tp, 0.70);
      }
    }
    tp.x = clamp(tp.x, -HL + 0.5, HL - 0.5); tp.z = clamp(tp.z, -HW + 0.4, HW - 0.4);
    // If clearing out from the lane, keep moving until cleanly outside the paint & near perimeter target.
    if (p.cutT <= 0 && !clearing && dist2(p.pos, tp) < 1.25 && !inPaintPt(team, p.pos.x, p.pos.z, 0.2)) {
      // Settled in a spot: hold steady at tp (or relocate cleanly); don't toggle between tp and p.pos.
      if (Math.random() < (game.freelance ? 0.002 : 0.007)) {
        const lift = (Math.random() < 0.5 ? 1 : -1) * (0.7 + Math.random() * 1.4);
        tp.z = clamp(tp.z + lift, -HW + 0.4, HW - 0.4);
        pushOutOfPaint(team, tp, 0.70);
        setTarget(p, tp, false);
      } else if (dist2(p.pos, tp) < 0.75) {
        setTarget(p, tp, false);
      } else {
        setTarget(p, tp, false);
      }
    } else {
      setTarget(p, tp, !!(ai.turbo || p.cutT > 0 || (clearing && inPaintPt(team, p.pos.x, p.pos.z, 0.4))));
    }
    const cutting = teamOf(team).some(q => q !== p && (q.cutT > 0 || (q._clearUntil && simTime < q._clearUntil)));
    if (!game.freelance && !cutting && !paintOffBusy(team, p) && Math.random() < 0.010 * (game.play === 'motion' ? 2.2 : 1.0) && p.cutT <= 0) { p.cutT = 1.45 + Math.random() * 0.4; p._flBackdoor = false; }
    return;
  }
  // defense — stay between man and the hoop, close out to shooters, help the beaten man, recover.
  // Beatable vs team 0 when a human is playing: a little more space, fewer/later steals and blocks, no shoves.
  ai.def = true;
  const opps = teamOf(opp(team)), h = owner || (ball.pass && ball.pass.to);
  let man = p._man || opps[p.idx];
  const DS = defSchemeOf(team), scheme = DS.kind;
  // ball still in the offense's backcourt (or just over): no full-court pickup unless pressing
  const hBack = !!(h && h.team !== team && Math.sign(h.pos.x || 1) !== Math.sign(own.x || 1));
  const pressOn = scheme === 'press' && (game.possT || 0) < 9 && hBack;
  const zoneOn = !!(DEF_ZONES[scheme] && h && h.team !== team && !hBack && p._zoneI != null);
  if (zoneOn) {
    // zone: the defender whose shifted spot is nearest the ball plays it (closeouts/contests via the on-ball code);
    // everyone else holds his spot, shaded to the ball side (help + rotation come from the shift).
    let zo = null, zd = 1e9;
    for (const q of teamOf(team)) { if (q._zoneI == null || q.stun > 0) continue; const sp = zoneSpot(scheme, q._zoneI, own, h), d = Math.hypot(sp.x - h.pos.x, sp.z - h.pos.z) + Math.hypot(q.pos.x - h.pos.x, q.pos.z - h.pos.z) * 0.35; if (d < zd) { zd = d; zo = q; } }
    if (zo === p) man = h;
    else {
      const tz = zoneSpot(scheme, p._zoneI, own, h);
      if (p.id === game.userIdx && !game.autoplay) return;
      laneShade(p, tz, opps); ai.face = h; setTarget(p, tz, dist2(p.pos, tz) > 3.5);
      return;
    }
  }
  const toHoop = (from) => { const v = V3(own.x - from.x, 0, own.z - from.z); const L = v.length() || 1; return v.multiplyScalar(1 / L); };
  // Get back on a break — to YOUR man's side of the floor, outside the painted box.
  const transDef = (game.possT < 3.2) || (h && Math.sign(h.pos.x) !== attackSign(h.team) && game.possT < 4.5);
  if (transDef && !pressOn && !(scheme === 'press' && h && h.team === 0 && !autoplayCpu() && game.possT < 2.2)) {
    const alreadyHome = Math.sign(p.pos.x || 1) === Math.sign(own.x || 1) && dist2(p.pos, own) < 9.5;
    if (!alreadyHome) {
      const z = clamp((man ? man.pos.z : (p.idx - 2) * 2.0) * 0.85, -5.6, 5.6);
      const pack = V3(own.x - Math.sign(own.x || 1) * (4.6 + (p.idx % 3) * 0.55), 0, z);
      pushOutOfPaint(opp(team), pack, 0.25); laneShade(p, pack, opps);
      setTarget(p, pack, true);
      if (dist2(p.pos, own) > 8) return;
    }
  }
  let tgt;
  if (man === h) {
    const incoming = (man.holdT || 99) < 0.7;
    const spH = Math.hypot(man.vel.x, man.vel.z);
    const toward = ((own.x - man.pos.x) * man.vel.x + (own.z - man.pos.z) * man.vel.z);
    const drive = spH > 3.0 && toward > 1.2;
    // v2: arm's-length cushion (~1.1 m center to center), tight (0.95) once he picks up his dribble, sag (1.45) on a
    // quick drive so the defender gives ground and stays in front instead of getting run through.
    const held = (man.holdT || 0);
    const pickedUp = !man.liveDribble && held > 0.25;
    let gap = (p.intense ? 1.06 : 1.12) + (1 - p.r.def) * 0.12;
    if (pickedUp) gap = 0.95;
    if (drive) gap = 1.45;
    else if (held < 0.70 && !pickedUp) gap = Math.max(gap, 1.40); // stay off a fresh catch (catch-and-shoot stays open)
    if (man.team === 0 && !autoplayCpu()) gap += (DIFF.homeGap || 0);
    gap = clamp(gap, 0.92, 1.75);
    tgt = V3(man.pos.x, 0, man.pos.z).addScaledVector(toHoop(man.pos), gap);
    if (drive) tgt.addScaledVector(V3(man.vel.x, 0, man.vel.z).normalize(), 0.16);
    else tgt.addScaledVector(man.vel, 0.12); // hooper28: anticipate the handler's lateral move (stay in front, slide early)
    ai.face = man;
    // Close out late — don't sprint in on the catch. Drive recovery can still turbo.
    if (drive) { ai.turbo = true; p.intense = true; p.poseT.def = Math.max(p.poseT.def || 0, 0.7); }
  } else {
    const dBall = h ? dist2(man.pos, h.pos) : 4;
    const manRange = hoopDist(man);
    const shooter = manRange < 9.6 && manRange > 3.5 && dBall > 3.2;
    // hooper25: defenders stay attached to their man rather than collapsing into the paint.
    let gap = clamp(1.45 + dBall * 0.08, 1.45, 2.25);
    if (shooter) gap = Math.min(gap, 1.95);
    const weakCorner = !!(shooter && h && Math.abs(man.pos.z) > 5.2 && Math.sign(man.pos.z) !== Math.sign(h.pos.z || 1));
    if (weakCorner) gap = Math.min(2.15, Math.max(gap, 1.85));
    tgt = V3(man.pos.x, 0, man.pos.z).addScaledVector(toHoop(man.pos), gap);
    if (h) tgt.lerp(_v1.set(h.pos.x, 0, h.pos.z), (shooter || weakCorner) ? 0.02 : 0.04);
    { // hooper35: with NBA pace a defender kept up and parked in a running man's lane (bodied every cut). Trail on his
      // hip instead: ~1.1 m to the side of his path (the side the defender is already on), a little more cushion.
      const ms = Math.hypot(man.vel.x, man.vel.z);
      if (ms > 3.2) { const k = clamp((ms - 3.2) / 1.5, 0, 1), vx = man.vel.x / ms, vz = man.vel.z / ms;
        const sd = ((p.pos.x - man.pos.x) * -vz + (p.pos.z - man.pos.z) * vx) >= 0 ? 1 : -1;
        tgt.x += (-vz * sd * 1.1 - vx * 0.4) * k; tgt.z += (vx * sd * 1.1 - vz * 0.4) * k; } }
    const atkTeam = opp(team);
    const manInPaint = inPaintPt(atkTeam, man.pos.x, man.pos.z, 0.2);
    if (!manInPaint) pushOutOfPaint(atkTeam, tgt, 0.30);
    ai.face = h || man;
    const passArriving = !!(ball.pass && ball.pass.to === man && ((ball.pass.T || 0.4) - (ball.pass.t || 0)) < 0.18);
    const justCaught = !!(h === man && (man.holdT || 99) < 0.40);
    if (shooter && (passArriving || justCaught)) { ai.turbo = dist2(p.pos, man.pos) > 3.6; }
    // hooper28 closeout: sprint at the catch, then chop the feet over the last ~2.5 m with hands high (no fly-by)
    if (h === man && dist2(p.pos, man.pos) < 2.6 && (man.holdT || 0) < 1.2) { ai.turbo = false; p.intense = true; p.poseT.def = Math.max(p.poseT.def || 0, 0.8); }
    // Max 1 help defender across the team, only on a real paint touch/beaten driver.
    if (h) {
      const hd = teamOf(team).find(q => q._man === h) || teamOf(team)[h.idx];
      const hoopD = dist2(h.pos, own);
      const guarded = !!(hd && hd.stun <= 0 && dist2(hd.pos, h.pos) <= 1.55 && dist2(hd.pos, own) <= hoopD + 0.35);
      const paintTouch = hoopD < 4.5 && inPaintPt(atkTeam, h.pos.x, h.pos.z, 0.5);
      const beaten = !hd || hd.stun > 0 || hd.stumbleT > 0 || dist2(hd.pos, h.pos) > 2.4 || dist2(hd.pos, own) > hoopD + 0.25;
      const leaveShooter = shooter && dBall > 4.6 && manRange < 9.0;
      const helpers = teamOf(team).filter(q => q !== hd && q.stun <= 0).sort((a, b) => dist2(a.pos, h.pos) - dist2(b.pos, h.pos));
      const alreadyHelping = teamOf(team).some(q => q !== p && q._helped);
      const wantHelp = paintTouch && !guarded && beaten && !leaveShooter && !alreadyHelping;
      const deepPost = hoopD < 3.0 && (h.postUp || (Math.hypot(h.vel.x, h.vel.z) < 1.4 && hoopDist(h) < 3.2));
      const sidelineTrap = Math.abs(h.pos.z) > HW - 1.35 && Math.abs(h.pos.x) > 4;
      const vsUser = h.team === 0 && h.id === game.userIdx && !game.autoplay;
      const canDouble = (deepPost || sidelineTrap) && !vsUser && !alreadyHelping;
      const keepHelp = !!(p._helped && simTime < (p._helpUntil || 0) && hoopD < 5.5);
      const helpCool = simTime < (p._helpCoolUntil || 0);
      if ((keepHelp || (wantHelp && !helpCool)) && helpers[0] === p && !vsUser) {
        tgt = V3(h.pos.x, 0, h.pos.z).addScaledVector(toHoop(h.pos), 1.40);
        ai.face = h; ai.turbo = true; p.intense = true;
        if (!p._helped) p._helpUntil = simTime + 0.85;
        p._helped = 1;
      } else if ((keepHelp || (canDouble && !helpCool)) && helpers[0] === p && !leaveShooter) {
        tgt = V3(h.pos.x, 0, h.pos.z).addScaledVector(toHoop(h.pos), 1.25);
        ai.face = h; ai.turbo = true; p.intense = true;
        if (!p._helped) p._helpUntil = simTime + 0.85;
        p._helped = 2;
      } else if (p._helped) {
        ai.turbo = true; p._helped = 0; p._helpCoolUntil = simTime + 0.85;
      } else {
        p._helped = 0;
      }
      if (ball.pass && ball.pass.to === man && ball.pass.from && dist2(ball.pass.from.pos, own) < 5.5) ai.turbo = true;
    }
    // switch on a pick
    const screener = teamOf(opp(team)).find(q => q !== h && q.screen > 0.3 && dist2(q.pos, p.pos) < 1.9);
    if (screener && h) {
      tgt = V3(h.pos.x, 0, h.pos.z).addScaledVector(toHoop(h.pos), 1.30);
      ai.face = h; ai.turbo = true;
    }
  }
  // hooper28: fight over the top of a screen — if an attacker screening is between me and my target, route around
  // the screener's ball-side shoulder (the solid-screen collision still costs a step) instead of walking into him.
  if (tgt && man) {
    const scr = teamOf(opp(team)).find(q => q !== man && ((q.screen || 0) > 0.2 || (q._flScr && simTime < q._flScr.until)) && dist2(q.pos, p.pos) < 2.0);
    if (scr) {
      const tx = tgt.x - p.pos.x, tz = tgt.z - p.pos.z, L = Math.hypot(tx, tz);
      const sx = scr.pos.x - p.pos.x, sz = scr.pos.z - p.pos.z, al = L > 0.1 ? (sx * tx + sz * tz) / L : 0;
      if (L > 0.5 && al > 0 && al < L + 0.4) {
        const perp = L > 0.1 ? (sx * -tz + sz * tx) / L : 0;
        if (Math.abs(perp) < 1.0) {
          const bx = (h || man).pos.x - scr.pos.x, bz = (h || man).pos.z - scr.pos.z;
          let nx = -tz / L, nz = tx / L; if (nx * bx + nz * bz < 0) { nx = -nx; nz = -nz; }
          tgt = V3(scr.pos.x + nx * 1.05 + tx / L * 0.5, 0, scr.pos.z + nz * 1.05 + tz / L * 0.5);
          ai.turbo = true; p._fightT = 0.4;
        }
      }
    }
  }
  // half-court pickup: outside a press, the ball defender meets the handler around half court, the rest set up in
  // the half court (no 94-ft man pressure on every possession).
  if (tgt && !pressOn && hBack) {
    const sg = Math.sign(own.x || 1), lim = man === h ? 0.9 : 3.2 + (p.idx % 3) * 0.4;
    if (sg * tgt.x < lim) { tgt.x = sg * lim; if (man === h) { ai.turbo = false; } }
  }
  // late shot clock: a step tighter on the ball (pressure the shot clock, not a press)
  if (tgt && man === h && h && (game.shotClock || 24) < 6 && !hBack) tgt.lerp(_v1.set(h.pos.x, 0, h.pos.z), 0.10);
  // half-court trap: once the ball is over half court near a sideline, the nearest off-ball defender shows a soft trap
  if (scheme === 'trap' && h && h.team !== team && !hBack && man !== h && Math.abs(h.pos.z) > HW - 2.2 && Math.abs(Math.abs(h.pos.x) - 0) < 8.5 && simTime - DS.t0 < 14) {
    const nearest = teamOf(team).filter(q => q !== p && q.stun <= 0 && !(q._man === h || opps[q.idx] === h)).sort((a, b) => dist2(a.pos, h.pos) - dist2(b.pos, h.pos))[0];
    const meNearest = !nearest || dist2(p.pos, h.pos) <= dist2(nearest.pos, h.pos);
    if (meNearest && dist2(p.pos, h.pos) < 6.5) { tgt = V3(h.pos.x - Math.sign(h.pos.z) * 1.35, 0, h.pos.z - Math.sign(h.pos.z) * 0.9); ai.face = h; p.intense = true; }
  }
  const back = Math.sign(own.x) * (p.pos.x - (h ? h.pos.x : 0)) < -1.5;
  setTarget(p, tgt, !!(ai.turbo || back || dist2(p.pos, tgt) > 6.5));
  if (p.id === game.userIdx && !game.autoplay) return;
  // defensive actions (less cheap vs the player's team)
  if (h && owner === h) {
    const d = dist2(p.pos, h.pos);
    const vsHome = h.team === 0 && !autoplayCpu();
    const stealR = (0.016 + p.r.def * 0.028) * (DIFF.stealMul || 1) * (vsHome ? (DIFF.stealVsHome || 1) : 1);
    if (d < 1.35 && Math.random() < stealR) attemptSteal(p);
    if ((h.state === 'shoot' && !h.sd.released) || h.state === 'dunk') {
      let blockR = (0.35 + p.r.def * 0.4) * (DIFF.blockMul || 1) * (vsHome ? (DIFF.blockVsHome || 1) : 1);
      // AI think ticks ~6 Hz; the raw 0.35–0.75 rate made every CPU jumper a flying closeout.
      // Keep the human's existing easier block package; tone it down only on CPU shots.
      if (!isHumanUser(h)) blockR *= (h.state === 'dunk' ? 0.70 : 0.32);
      if (d < 2.3 && p.y === 0 && p.cool <= 0 && Math.random() < blockR) {
        if (h.state === 'shoot' && h.sd) {
          // hooper28: key the leap on the shooter's release so the hand peaks as the ball leaves (good D = tight timing)
          const tRel = (h.sd.auto ? (h.sd.releaseAt || h.sd.apex) : (h.sd.apex || 0.5)) - (h.st || 0);
          p.blockDelay = clamp(tRel - 0.34 + rand(-0.05, 0.09) * (1.35 - p.r.def), 0, 0.6) * (vsHome ? (DIFF.blockDelayHome || 1) : 1);
        } else p.blockDelay = rand(0.05, 0.22) * (1.3 - p.r.def) * (vsHome ? (DIFF.blockDelayHome || 1) : 1);
      }
    }
    if (DIFF.aiShove && d < 1.4 && h.state === 'move' && dist2(h.pos, own) < 5 && Math.random() < 0.006 && p.turbo > 0.4) attemptShove(p);
  }
}
function numbersAhead(team) {
  const sg = attackSign(team);
  let off = 0, defn = 0;
  // Must be clearly in the attacking half (2 m past midcourt). The old -1.5 m
  // threshold counted half-court traffic as a break and fed a 4-second dunk loop.
  for (const q of players) {
    if (q.pos.x * sg > 2.0) { if (q.team === team) off++; else defn++; }
  }
  return off - defn;
}
function lookQuality(p) {
  const kind = wantsShootKind(p, (p.ai && p.ai.turbo) || p.onFire);
  const c = contest(p);
  const tier = coverTier(c);
  const est = shotChance(p, kind, tier.cq);
  const clock = (typeof shotClockOff === 'function' && shotClockOff()) ? game.clock : game.shotClock;
  let q = est;
  if (clock > 14 && c > 0.25) q -= 0.16;
  if (clock > 10 && isThree(p) && (c > 0.22 || p.r.shoot < 0.70)) q -= 0.14;
  if (clock < 5) q += 0.10;
  if (clock < 2.2) q += 0.22;
  if (game.possT < 4 && c > 0.20 && clock > 16) q -= 0.22;
  return { kind, c, est, q, tier, clock };
}
function teammateLook(q) {
  const c = contest(q);
  const kind = hoopDist(q) < 3.6 ? 'layup' : 'standing';
  const tier = coverTier(c);
  const est = shotChance(q, kind, tier.cq);
  let open = 9;
  for (const o of teamOf(opp(q.team))) open = Math.min(open, dist2(o.pos, q.pos));
  let s = est + (open > 2.2 ? 0.08 : 0) + (q.cutT > 0 ? 0.10 : 0);
  if (isThree(q) && open > 2.0 && q.r.shoot > 0.62) s += 0.06;
  if (hoopDist(q) < 3.2 && open > 1.4) s += 0.12;
  return { open, c, est, q: s, kind };
}
function handlerThink(p) {
  const ai = p.ai, H = HOOP[p.team], d = hoopDist(p);
  p.think = (0.18 + Math.random() * 0.10) * PACE_THINK;
  if (!game.aiLog) game.aiLog = [];
  if (!game.play && !game.freelance && game.possT > 2.4 && Math.random() < 0.045) {
    game.play = 'pnr'; game.playT = 6.5;
    const q = teamOf(p.team).filter(t => t !== p).sort((a2, b2) => b2.H - a2.H)[0];
    if (q) q.screen = 2.8;
  }
  const defs = teamOf(opp(p.team));
  let dd = 9, lane = 9; for (const o of defs) { if (o.stun > 0) continue; dd = Math.min(dd, dist2(o.pos, p.pos)); lane = Math.min(lane, segDist(o.pos, p.pos, H) + (dist2(o.pos, H) > d + 0.5 ? 5 : 0)); }
  if (p.state !== 'move') return;
  if ((p.putback || 0) > 0 && hoopDist(p) < 3.0) {
    p.putback = 0;
    const d0 = hoopDist(p);
    if (d0 < dunkRange(p) && p.r.dunk > 0.4) startDunk(p);
    else startShot(p, d0 < 2.6 ? 'layup' : 'jump');
    p.ai.decision = 'putback';
    return;
  }
  // hooper28: triple threat on a perimeter catch — a jab step at the defender (sells the drive / backs him off),
  // then shoot, swing it, or jab-and-go (rip through, plant, explode past the lead foot).
  if (p.pivotOn && !p.liveDribble && !p._jabbed && p.holdT < 0.9 && d > 5.0 && dd < 2.4 && !(p.id === game.userIdx && !game.autoplay) && Math.random() < 0.55) {
    const a0 = Math.atan2(H.x - p.pos.x, H.z - p.pos.z) + (Math.random() < 0.5 ? -1 : 1) * rand(0.35, 0.75);
    p._jab = { a: a0, t0: simTime, until: simTime + 0.36, go: Math.random() < 0.42 }; p._jabbed = true;
    p.think = 0.40; p.ai.decision = 'jab'; return;
  }
  const userTeam = p.team === 0 && p.id !== game.userIdx;
  if (userTeam && game.callForBall) { const u = user(); if (u && u !== p) { if (game.callLob && hoopDist(u) < 7.5) doPass(p, u, true); else doPass(p, u); p.ai.decision = 'pass-user'; return; } }
  if (game.callForBall && p.team === 0 && p.id === game.userIdx) game.callForBall = false;

  const na = numbersAhead(p.team);
  const look = lookQuality(p);
  const clock = look.clock;

  const humanHome = !autoplayCpu() && p.team === 0; // user's teammates: a bit more aggressive, still not a 4s dunk loop
  let shootS = look.q;
  if (d < dunkRange(p) && lane > 0.85 && (p.turbo > 0.2 || p.onFire) && d > 1.0 && p.r.dunk > 0.45) {
    shootS += (na >= 2 ? 0.22 : (humanHome ? 0.14 : 0.06));
  }
  if (d < 2.4 && lane > 0.90) shootS += (na >= 2 || look.c < 0.14 ? 0.16 : (humanHome ? 0.12 : 0.02));
  // hooper24: 2K-style shot mix — open jumpers after the set has run, not only rim attacks.
  if (look.c < 0.20 && d > 4.5 && look.est > 0.30 && game.possT > (humanHome ? 5.0 : 7.0)) shootS += 0.10;
  if (na >= 2 && d > 6.5 && clock > 12) shootS -= 0.12;
  if (look.c < 0.16 && look.est > 0.50 && (clock < 14 || p.holdT > 1.1)) shootS += 0.12;
  if (p.holdT < 0.45 && clock > 12) shootS -= 0.10;
  // Walk it up. Early-clock heaves and instant paint attacks were the 4-second possession bug.
  if (clock > 10 && game.possT < (humanHome ? 6.0 : 9.0) && !(d < 2.0 && (na >= 2 || look.c < 0.12))) shootS -= 0.36;
  if (clock > 14 && d > 4.5 && look.c > 0.22) shootS -= 0.12;
  // Catch-and-shoot: fire while the closeout is still late (holdT < 0.7). Standing 9s then shooting is a brick.
  if ((p.holdT || 0) < 0.70 && look.c < 0.18 && look.est > 0.32 && d > 4.2 && game.possT > (humanHome ? 5.5 : 10.0)) shootS += 0.30;
  if (look.c < 0.14 && game.possT > (humanHome ? 7 : 10) && d > 4.5 && look.est > 0.32) shootS += 0.10;
  if (autoplayCpu()) {
    const margin = game.score[p.team] - game.score[p.team ^ 1];
    if (margin >= 12) shootS -= 0.08;
    else if (margin <= -12) shootS += 0.05;
  }

  let bestPass = null, passS = -1e9;
  for (const q of teamOf(p.team)) {
    if (q === p || q.stun > 0 || q.state !== 'move') continue;
    const dist = dist2(p.pos, q.pos); if (dist < 1.2) continue;
    let laneP = 9; for (const o of defs) laneP = Math.min(laneP, segDist(o.pos, p.pos, q.pos));
    if (laneP < 0.45 && dist > 4) continue;
    const tl = teammateLook(q);
    let s = tl.q + Math.min(laneP, 2) * 0.08 - dist * 0.03;
    if (q.id === game.userIdx && p.team === 0) s += 0.10 + (game.callForBall ? 6 : 0);
    // hooper24: only pass when it clearly improves the shot; never ping-pong back to the passer.
    const gain = tl.q - look.q;
    s += gain > 0.14 ? 0.22 : -0.30;
    if (q === p._recvFrom && simTime - (p._recvT || 0) < 5 && clock > 4 && !(q.id === game.userIdx && game.callForBall)) continue;
    if (q.cutT > 0 && hoopDist(q) < 4.5 && tl.open > 1.5 && q.r.dunk > 0.62) s += 0.16;
    if (s > passS) { passS = s; bestPass = q; }
  }

  // hooper24 CPU passing diet (2K-like 1–3 passes per possession): hold the ball, then pass only
  // for a clearly better look. Freelance off-ball movement creates the openings, not extra swings.
  if (bestPass) {
    const ps0 = simTime - game.possT;
    const pp = (game._ppStart != null && Math.abs(game._ppStart - ps0) <= 0.3 && game._ppTeam === p.team) ? (game._pp || 0) : 0;
    const cutterOpen = (bestPass.cutT > 0 && teammateLook(bestPass).q > look.q + 0.25) || (bestPass.id === game.userIdx && game.callForBall);
    if ((p.holdT || 0) < 1.8 && clock > 4 && !cutterOpen && dd > 0.75) passS -= 1.0;
    if (pp >= 1) passS -= 0.10 * pp;
    if (pp >= 2 && clock > 4 && !cutterOpen) passS -= 0.55;
    if (pp >= 3 && clock > 3) passS = -1e9; // hard cap: a 4th pass only in the last 3 s of the clock
  }
  let driveS = 0.12 + Math.min(lane, 3) * 0.10 - (dd < 1.05 ? 0.10 : 0);
  if ((p.holdT || 0) > 1.6) driveS += 0.10; // iso / attack after sizing up
  if (na >= 2) driveS += 0.14 + (na - 2) * 0.06;
  if (na >= 2 && game.possT < 6) driveS += 0.10;
  else if (na === 1 && game.possT < 5) driveS += (humanHome ? 0.12 : 0.05);
  if (d < 7 && lane > 1.3 && (game.possT > (humanHome ? 6 : 9) || na >= 2)) driveS += 0.10;
  if (d > 10 && na < 2) driveS -= 0.06;
  if (clock < 4) driveS -= 0.15;
  if (game.possT < (humanHome ? 6 : 9) && na < 2 && clock > 12) driveS -= (humanHome ? 0.04 : 0.12);
  // hooper24 scoring target: CPU works the freelance before a quick shot (no 3-second rim attacks every trip).
  if (!humanHome && na < 2 && game.possT < 12.5 && clock > 7 && !(d < 1.6 && look.c < 0.10)) { shootS -= (game.possT < 6 ? 0.34 : 0.22); driveS -= (game.possT < 6 ? 0.12 : 0.06); }

  let postS = -1;
  const isBig = (p.H > 2.05) || ((p.pd.bulk || 1) > 1.08);
  if (isBig && d < 4.5 && d > 1.6 && Math.abs(p.pos.z) < 3.2) postS = 0.28 + p.r.dunk * 0.15 - (dd < 1.2 ? 0.05 : 0);

  let relocS = 0.12;
  if (!humanHome && na < 2 && game.possT < 12.5 && clock > 7) relocS += 0.06; // keep the set moving instead of forcing a shot
  if (dd < 1.15 && look.q < 0.40) relocS = 0.22;
  if (na < 2 && clock > 10 && game.possT < (humanHome ? 6.0 : 10.0)) {
    driveS -= 0.06;
    relocS += 0.05;
  }

  const acts = [{ act: 'shoot', s: shootS }, { act: 'pass', s: passS }, { act: 'drive', s: driveS }, { act: 'post', s: postS }, { act: 'reloc', s: relocS }];
  acts.sort((a, b) => b.s - a.s);
  let choice = acts[0].act;
  if (clock < 2.0 && look.q > 0.12) choice = 'shoot';
  else if (clock < 3.0 && bestPass && passS > shootS + 0.05) choice = 'pass';
  else if (p.holdT > 7 && clock < 8) choice = (bestPass && passS > look.q) ? 'pass' : (look.q > 0.28 ? 'shoot' : 'drive');

  p.ai.decision = choice;
  p.ai.scores = { shoot: +shootS.toFixed(2), pass: +passS.toFixed(2), drive: +driveS.toFixed(2), look: +look.q.toFixed(2), na, c: +look.c.toFixed(2) };
  if (game.aiLog.length < 5000) game.aiLog.push({ t: simTime, id: p.id, team: p.team, act: choice, look: p.ai.scores.look, c: p.ai.scores.c, na, possT: +game.possT.toFixed(2) });

  if (choice === 'shoot') {
    const canDunk = d < dunkRange(p) && lane > 0.85 && (p.turbo > 0.2 || p.onFire) && d > 1.0 && p.r.dunk > 0.45
      && (na >= 2 || clock < 6 || look.c < 0.12 || (humanHome && look.c < 0.18) || (game.possT > 11 && lane > 1.2 && look.c < 0.16));
    if (canDunk) { startDunk(p); return; }
    if (d > 3.0 && game.possT < (humanHome ? 4.5 : 9.0) && clock > 10 && na < 2 && (p.holdT || 0) > 0.75) {
      if (bestPass && passS > look.q + 0.15 && doPass(p, bestPass)) return;
      setTarget(p, spotPos(p.team, [7.6, p.pos.z > 0 ? 3.5 : -3.5]), false);
      return;
    }
    startShot(p, look.kind); return;
  }
  if (choice === 'pass' && bestPass) {
    const tl = teammateLook(bestPass);
    const oop = bestPass.cutT > 0 && hoopDist(bestPass) < 4.5 && bestPass.r.dunk > 0.7 && tl.open > 1.5;
    if (doPass(p, bestPass, oop)) return;
  }
  if (choice === 'post') {
    p.postUp = true;
    setTarget(p, V3(H.x - attackSign(p.team) * 2.1, 0, clamp(p.pos.z, -2.4, 2.4)), false);
    return;
  }
  if (dd < 1.7 && !p.move && Math.random() < 0.10 + p.r.speed * 0.10) {
    const types = ['crossover', 'crossover', 'legs', 'behind', 'spin', 'hesi', 'stepback'];
    startMove(p, types[Math.random() * types.length | 0], -p.hand);
    return;
  }
  let near = null; for (const o of defs) if (!near || dist2(o.pos, p.pos) < dist2(near.pos, p.pos)) near = o;
  const to = V3(H.x - p.pos.x, 0, H.z - p.pos.z).normalize(); const side = V3(-to.z, 0, to.x);
  const sgn = near ? Math.sign((p.pos.x - near.pos.x) * side.x + (p.pos.z - near.pos.z) * side.z) || 1 : 1;
  if (choice === 'reloc' && d < 8 && p.r.shoot > 0.70) {
    setTarget(p, spotPos(p.team, [7.6, p.pos.z > 0 ? 3.5 : -3.5]), false);
    return;
  }
  if (na < 2 && game.possT < (humanHome ? 4.5 : 9.5) && clock > 10 && d > 5.0 && (p.holdT || 0) < 1.2) {
    setTarget(p, spotPos(p.team, [7.2, p.pos.z > 0 ? 4.0 : -4.0]), false);
    return;
  }
  const tgt = V3(p.pos.x, 0, p.pos.z).addScaledVector(to, (na >= 2 ? 4.2 : 2.0)).addScaledVector(side, sgn * (lane < 1.5 ? 2.2 : 0.5));
  if (na >= 2) tgt.copy(V3(p.pos.x, 0, p.pos.z).addScaledVector(to, 5.5).addScaledVector(side, sgn * 0.8));
  if (d < 6 && lane < 1.2 && p.r.shoot > 0.75 && na < 2) tgt.copy(spotPos(p.team, [7.6, p.pos.z > 0 ? 3.5 : -3.5]));
  setTarget(p, tgt, (na >= 2 || (lane > 2.2 && game.possT > (humanHome ? 9 : 11))) && p.turbo > 0.3);
}
function autoBoxOut(p, shot) {
  const hh = HOOP[shot.hoop];
  const isDef = shot.shooter && p.team !== shot.shooter.team;
  // hooper33: only players actually near the paint box out. Putting boxOut on all 10
  // forced armOwner==='reb' (elbows-out / arms-up) for the whole shot flight, including
  // mid-court closeouts and the shooter after landing.
  const nearPaint = hoopDist(p) < 4.2;
  if (nearPaint && p !== shot.shooter && !p.hasBall) p.boxOut = Math.max(p.boxOut || 0, 0.45);
  if (nearPaint) p.intense = true;
  if (!shot.rim) {
    if (isDef && p.idx <= 1 && hoopDist(p) > 4.0) {
      // hooper24: guards don't join the box-out scrum (pack3) — they hold the elbow-extended line for the outlet.
      setTarget(p, _v1.set(clamp(hh.x * 0.52, -HL + 1, HL - 1), 0, clamp((p.idx ? -1 : 1) * 3.6, -HW + 0.5, HW - 0.5)), false);
    } else if (isDef) {
      const man = teamOf(opp(p.team))[p.idx] || teamOf(opp(p.team))[0];
      const dx = hh.x - man.pos.x, dz = hh.z - man.pos.z, L = Math.hypot(dx, dz) || 1;
      setTarget(p, _v1.set(clamp(man.pos.x + dx / L * Math.min(1.35, L * 0.45), -HL, HL), 0, clamp(man.pos.z + dz / L * Math.min(1.35, L * 0.45), -HW, HW)), true);
    } else if (p === shot.shooter) {
      setTarget(p, _v1.set(hh.x * 0.75 + p.pos.x * 0.25, 0, clamp(p.pos.z, -HW + 0.4, HW - 0.4)));
    } else if (p.idx === 4 || (p.idx === 3 && p.r.dunk > 0.62)) {
      // hooper24: one or two crashers, wide apart (was every big + any leaper, 1.1 m apart).
      setTarget(p, _v1.set(hh.x * 0.84, 0, clamp(hh.z + (p.idx === 4 ? -1.6 : 1.6), -HW + 0.5, HW - 0.5)), true);
    } else {
      setTarget(p, _v1.set(clamp(hh.x * 0.55, -HL + 1, HL - 1), 0, clamp(p.pos.z, -HW + 0.4, HW - 0.4)));
    }
    return;
  }
  const mine = teamOf(p.team).filter(q => q.stun <= 0).sort((a, b) => dist2(a.pos, ball.pos) - dist2(b.pos, ball.pos));
  const rank = mine.indexOf(p);
  if (rank >= 0 && rank < 2) {
    setTarget(p, _v1.set(clamp(ball.pos.x + ball.vel.x * 0.35, -HL, HL), 0, clamp(ball.pos.z + ball.vel.z * 0.35, -HW, HW)), true);
    if (p.y === 0 && p.state === 'move' && dist2(p.pos, ball.pos) < 1.3 && ball.pos.y > p.H * 1.2 && ball.pos.y < p.H * 1.3 + 1.5 && ball.vel.y < 1) jump(p, 'reb');
  } else {
    // Offense backs out a step further than defense and the two lines are staggered, so nobody stacks on the same point.
    const isO = shot.shooter && p.team === shot.shooter.team;
    setTarget(p, _v1.set(clamp(hh.x * (isO ? 0.52 : 0.68), -HL + 1, HL - 1), 0, clamp((p.idx - 2) * 2.4 + (isO ? 1.2 : 0), -HW + 0.5, HW - 0.5)));
  }
}
function jump(p, why) {
  if (p.y > 0 || p.state !== 'move' || p.stun > 0) return;
  const h = clamp(0.58 + p.r.dunk * 0.18 + (p.H - 1.95) * 0.12 + (p.onFire ? 0.04 : 0), 0.55, 0.80);
  p.vy = jumpSpeedForApex(h); p.jumpWhy = why; p.y = 0.001;
  if (why === 'block') {
    p.poseT.block = 1;
    // hooper28: chase-down variant — a trailing defender running the same way as the shooter keeps his momentum
    const sh = (ball.shot && ball.shot.shooter) || (ball.owner && ball.owner.team !== p.team ? ball.owner : null);
    const spd = Math.hypot(p.vel.x, p.vel.z);
    let chase = false;
    if (sh && spd > 2.8) {
      const sv = Math.hypot(sh.vel.x, sh.vel.z), same = sv > 0.5 ? (p.vel.x * sh.vel.x + p.vel.z * sh.vel.z) / (spd * sv) : 0;
      const behind = ((p.pos.x - sh.pos.x) * sh.vel.x + (p.pos.z - sh.pos.z) * sh.vel.z) < 0;
      chase = same > 0.6 && behind;
    }
    p.blockKind = chase ? 'chase' : 'swat';
    // r1: the takeoff plant bleeds speed over ~0.1 s (was a one-step cut to 15% — a running shot-blocker froze in mid-air)
    const keep = chase ? 0.62 : 0.32;
    retargetVel(p, p.vel.x * keep, p.vel.z * keep, 0.10);
  }
}

function sprintCapOf(p) { const isBig = (p.H > 2.05) || ((p.pd.bulk || 1) > 1.08); return isBig ? 6.5 + p.r.speed * 1.3 : 7.5 + p.r.speed * 1.3; }
function inTransition(p) {
  if ((p.cutT || 0) > 0) return true;
  if (p._helped) return true;
  if (!ball.owner && !ball.shot) return true; // loose ball
  const owner = ball.owner;
  const atk = attackSign(owner ? owner.team : game.poss);
  if (owner && Math.sign(owner.pos.x) !== atk) return true; // still in the backcourt
  if (game.possT < 2.2 && owner && Math.abs(owner.pos.x) < 6.5) return true; // crossing mid
  return false;
}

// ------------------------------------------------------------------ simulation step
const STEP = 1 / 120;
const _dir = V3(), _des = V3();

// hooper30: speed-dependent natural yaw rate limit (rad/s).
// Slow/pivot allows ~250-285 deg/s; sprinting curves limit to ~135-170 deg/s.
function yawCurve(cs, isUser) {
  const u = clamp(cs / 4.8, 0, 1);
  return (isUser ? 1.12 : 1.0) * lerp(4.65, 2.35, Math.pow(u, 0.80));
}

function chooseTurnSide(p, targetA, preferBall) {
  let d = angWrap(p.face, targetA) - p.face;
  if (Math.abs(Math.abs(d) - Math.PI) < 0.45 && preferBall && ball) {
    // Near 180 deg, open hips toward the ball / center of court (real NBA vision)
    const toBallA = Math.atan2(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
    const db = angWrap(p.face, toBallA) - p.face;
    if (Math.abs(db) > 0.15) return db >= 0 ? 1 : -1;
  }
  return d >= 0 ? 1 : -1;
}

function startTransTurn(p, mode, targetA) {
  const cs = Math.hypot(p.vel.x, p.vel.z);
  const side = chooseTurnSide(p, targetA, true);
  if (mode === 'backpedal') {
    p._transTurn = {
      mode: 'backpedal', phase: 'backpedal', t: 0,
      bpDur: 0.20 + Math.random() * 0.08, // v2: NBA drop-step — short backpedal, open hips fast
      openDur: 0.40,
      targetA, side,
      decDone: false
    };
  } else {
    const decelDur = cs > 1.6 ? clamp(0.06 + cs * 0.012, 0.07, 0.12) : 0.06; // v2: plant-and-go, not a 0.25 s brake
    p._transTurn = {
      mode: 'arc', phase: 'decel', t: 0,
      decelDur, arcDur: 0.46,
      targetA, side,
      plantDone: false, step1: false, step2: false
    };
    p.planted = true;
    p.plantT = Math.max(p.plantT || 0, decelDur);
    if (cs > 2.2) AU.sfx('squeak', 0.42);
  }
}

function onPossessionFlip(newOffTeam) {
  const defTeam = opp(newOffTeam);
  const own = HOOP[newOffTeam]; // hoop the new defense must protect
  const defs = teamOf(defTeam).slice().sort((a, b) => dist2(a.pos, ball.pos) - dist2(b.pos, ball.pos));
  const nearId = defs[0] ? defs[0].id : -1;
  for (const p of defs) {
    if (!p || p.state !== 'move' || p.stun > 0 || p.y > 0.15) continue;
    if (p.id === game.userIdx && !game.autoplay && p.intent && p.intent.idle <= 0.35) continue;
    const retreatA = Math.atan2(own.x - p.pos.x, own.z - p.pos.z);
    const dBall = dist2(p.pos, ball.pos);
    const dOwn = dist2(p.pos, own);
    const diff = Math.abs(angWrap(p.face, retreatA) - p.face);
    const toBallA = Math.atan2(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
    const facingBall = Math.cos(angWrap(p.face, toBallA) - p.face) > 0.0;
    // Closest defender near the ball (or defender within 5m facing the ball): short backpedal -> open-hips turn
    if ((p.id === nearId && dBall < 6.8 && dOwn > 4.5) || (dBall < 4.8 && facingBall && dOwn > 4.5)) {
      startTransTurn(p, 'backpedal', retreatA);
    } else if (diff > 1.05 && dOwn > 6.0) {
      // Off-ball / perimeter player running back on defense: decel -> plant -> 2-3 step hip-led turn arc
      startTransTurn(p, 'arc', retreatA);
    }
  }
}

function stepPlayer(p, dt) {
  if (p.cool > 0) p.cool -= dt; if (p.cutT > 0) p.cutT -= dt; if (p.screen > 0) p.screen -= dt; if (p.boxOut > 0) p.boxOut -= dt; if (p.boxOut > 0) p.intense = true;
  if (p.blockDelay !== undefined && p.blockDelay !== null) { p.blockDelay -= dt; if (p.blockDelay <= 0) { p.blockDelay = null; jump(p, 'block'); } }
  if (p.hasBall) p.holdT += dt;
  if (p.state === 'stun') {
    p.stun -= dt; p.st += dt; p.vel.multiplyScalar(1 - 5 * dt); p.pos.addScaledVector(p.vel, dt);
    const fallT = p.sd.why === 'ankles' ? 0.9 : 1.3;
    const f = p.st < 0.25 ? p.st / 0.25 : p.stun < 0.3 ? p.stun / 0.3 : 1;
    p.pivot.rotation.x = -f * fallT; p.pivot.position.y = 0; p.face = Math.atan2(-p.sd.away.x, -p.sd.away.z);
    if (p.y > 0) { p.vy -= 16 * dt; p.y = Math.max(0, p.y + p.vy * dt); }
    if (p.stun <= 0) { p.state = 'move'; p.pivot.rotation.x = 0; p.stun = 0; }
    return;
  }
  if (p.state === 'dunk') { updateDunk(p, dt); return; }
  if (p.state === 'oop') {
    const s = p.sd; p.st += dt; const u = clamp(p.st / s.T, 0, 1);
    _v1.set(s.catchP.x, 0, s.catchP.z); p.pos.lerpVectors(s.start, _v1, u * u * (3 - 2 * u)); p.face = s.face;
    const jt = s.T - 0.5; p.y = p.st < jt ? 0 : s.yEnd * Math.sin(clamp((p.st - jt) / 0.5, 0, 1) * Math.PI * 0.5);
    if (p.st > s.T + 0.3) { p.state = 'dunk'; p.sd = { phase: 'drop' }; p.vy = 0; }
    return;
  }
  if (p.state === 'shoot') {
    const s = p.sd; p.st += dt; { const fT = angWrap(p.face, s.face), fN = damp(p.face, fT, 14, dt), fMax = 11 * dt; p.face = p.face + clamp(fN - p.face, -fMax, fMax); } // hooper36: turn-to-rim rate cap (was ~30°/frame at gather)
    const finish = s.kind === 'layup' || s.kind === 'floater';
    if (p.st < s.gather) {
      const g = p.st / s.gather;
      if (finish && s.drift) {
        p.vel.x = damp(p.vel.x, s.drift.x, 7, dt);
        p.vel.z = damp(p.vel.z, s.drift.z, 7, dt);
        if (s.style === 'euro' && s.euroSide && g < 0.55) {
          p.vel.x += s.euroSide.x * 5.5 * dt;
          p.vel.z += s.euroSide.z * 5.5 * dt;
        }
        if (s.style === 'euro' && s.euroSide && g >= 0.55) {
          p.vel.x -= s.euroSide.x * 3.2 * dt;
          p.vel.z -= s.euroSide.z * 3.2 * dt;
        }
      } else {
        p.vel.multiplyScalar(1 - (s.jumpStop ? 11 : 7) * dt);
      }
      p.pivot.position.y = (p._bbFull ? 0 : 1) * -(s.jumpStop ? 0.18 : 0.16) * Math.sin(g * Math.PI); // v3v: Rohr takes carry their own crouch
      if (finish) {
        if (!s.step1 && g > 0.28) { s.step1 = true; p.planted = true; p.plantT = 0.10; p.gatherSteps = Math.max(p.gatherSteps || 0, 1); if (s.style === 'euro' && s.euroSide) { p.vel.x += s.euroSide.x * 1.6; p.vel.z += s.euroSide.z * 1.6; } }
        if (!s.step2 && g > 0.68) { s.step2 = true; p.planted = true; p.plantT = 0.12; p.gatherSteps = Math.max(p.gatherSteps || 0, 2); }
        if ((p.gatherSteps || 0) >= 3 && !s.released) callTravel(p, 'extra gather step');
      } else if (!s.stepped && g > 0.35) { s.stepped = true; s.stepLeft = s.jumpStop ? 0.20 : 0.14; }
      // hooper36: the gather step glides over ~0.1 s instead of a one-frame 14-20 cm root jump
      if (s.stepLeft > 0) { p.fwd(_v1); const d = Math.min(s.stepLeft, (s.jumpStop ? 2.0 : 1.4) * dt); s.stepLeft -= d; p.pos.addScaledVector(_v1, d); }
    } else if (!s.jumped) { s.jumped = true; p.vy = s.jumpV; p.y = 0.001; p.vel.copy(s.drift); if (s.jumpStop) p.vel.multiplyScalar(0.45); p.pivot.position.y = 0; p.planted = false; }
    applyImpulses(p, dt);
    p.pos.addScaledVector(p.vel, dt);
    if (s.kind === 'fade') p.pivot.rotation.x = damp(p.pivot.rotation.x, -clamp(p.st * 0.6, 0, 0.22), 14, dt);
    else if (!finish && (s.contest0 || 0) > 0.45) {
      // hooper28: contested jumper — shooter leans back / fades a touch away from the hand in his face
      const cq = clamp((s.contest0 - 0.45) / 0.45, 0, 1);
      p.pivot.rotation.x = damp(p.pivot.rotation.x, -(0.05 + 0.11 * cq) * (s.jumped ? 1 : 0.3), 9, dt);
      if (s.jumped && !s._fadeK) { s._fadeK = true; p.fwd(_v1); pushImpulse(p, -_v1.x * (0.35 + 0.6 * cq), -_v1.z * (0.35 + 0.6 * cq), 0.12); }
    }
    if (s.jumped) { p.vy -= G * dt; p.y += p.vy * dt; }
    if (!s.released && p.hasBall && (s.auto ? p.st >= s.releaseAt : p.st > s.apex * 1.12)) releaseShot(p);
    if (s.jumped && p.y <= 0) { p.y = 0; p.vy = 0; p.state = 'move'; p.landT = finish ? 0.52 : (s.jumpStop ? 0.54 : 0.48); p.poseT.shoot = 0; p.planted = true; p.plantT = finish ? 0.22 : 0.18; landDust(p); if (!s.released && p.hasBall) { releaseShot(p); } }
    return;
  }
  // free movement — mass / force, not velocity snapping
  const inp = p.intent;
  let mx = inp.x, mz = inp.z;
  if (p.id !== game.userIdx || game.autoplay || (inp.idle > 0.35 && !p.hasBall)) {
    let ct = aiCommitTarget(p, dt);
    // v4a: off-ball detour — a player pinned against the paint/baseline crowd on the way to a far spot (glitch 'stuck':
    // dT 10-14 m, circling in place for 2+ s) runs up around the lane first.
    if (p._detour) { const dd = p._detour; if (simTime > dd.until || Math.hypot(dd.x - p.pos.x, dd.z - p.pos.z) < 0.7 || p.hasBall || p.ai.def) p._detour = null; else ct = dd; }
    _des.set(ct.x - p.pos.x, 0, ct.z - p.pos.z); const dl = _des.length();
    const f = clamp(dl / 1.8, 0, 1); if (dl > 0.05) _des.multiplyScalar(f / dl); else _des.set(0, 0, 0);
    mx = _des.x; mz = _des.z;
    if ((p._yieldT || 0) > simTime) { mx += p._yieldX; mz += p._yieldZ; const ml = Math.hypot(mx, mz); if (ml > 1) { mx /= ml; mz /= ml; } } // v2y: clear the user's lane
  }
  {
    const rawMx = mx, rawMz = mz, rawWant = Math.hypot(rawMx, rawMz);
    const steered = steerAvoid(p, mx, mz);
    const userLive = p.id === game.userIdx && !game.autoplay && inp.idle <= 0.35;
    if (userLive) {
      // v3i: fade the avoid-assist out at sprint pace — a 15% nudge at 5 m/s still bent his line ~5° and banked the body;
      // contact/collide handles real traffic.
      const keep = lerp(p.hasBall ? 0.90 : 0.85, 0.97, clamp((Math.hypot(p.vel.x, p.vel.z) - 3.2) / 1.6, 0, 1)); // hooper35: at NBA pace the 50% avoid-assist yanked the stick 5–7° off line 2.8 m out
      mx = mx * keep + steered[0] * (1 - keep);
      mz = mz * keep + steered[1] * (1 - keep);
    } else {
      mx = steered[0]; mz = steered[1];
      // hooper26/30: detect stalls/oscillations using raw intent (even if steerAvoid zeroed out in a cluster) and peel out cleanly.
      const tt = p._ct || p.ai.t;
      const dT = tt ? Math.hypot(tt.x - p.pos.x, tt.z - p.pos.z) : 0;
      if (p.id !== game.userIdx && p.stun <= 0 && !p.postUp && !(p.screen > 0) && !(p.boxOut > 0) && dT > 1.5) {
        if (p._stuckX == null) { p._stuckX = p.pos.x; p._stuckZ = p.pos.z; p._stuckT = 0; p._stuckX2 = p.pos.x; p._stuckZ2 = p.pos.z; p._stuckT2 = 0; p._stuckDT2 = dT; }
        p._stuckT += dt; p._stuckT2 += dt;
        const net2 = Math.hypot(p.pos.x - p._stuckX2, p.pos.z - p._stuckZ2);
        // Progress toward the target from the stall origin. A player can orbit a body
        // (dump: id 5 circled an opponent at ~1 m for 2 s, path length high, net 0.25 m)
        // so net2 stays above the 0.42 stall gate and peel never fires, while the
        // detector's 2 s net displacement is still < 0.35 m.
        const toTx = tt.x - p._stuckX2, toTz = tt.z - p._stuckZ2;
        const toL = Math.hypot(toTx, toTz) || 1;
        const prog = ((p.pos.x - p._stuckX2) * toTx + (p.pos.z - p._stuckZ2) * toTz) / toL;
        // Align with the glitch 2s / 0.35 m net window: only slide late, and never reset this
        // timer early (a 1.70s reset let them get shoved back before the detector sampled).
        // v3g: a defender reversing after a turnover (180° turn from a sprint) has prog < 0 for ~1.5 s but is
        // already driving back at the target; peeling then shoved him back (glitch wk dumps id 9/6/7: escape fired
        // right as vel toward target hit 3-4 m/s, undoing the recovery). Only peel while not closing on the target.
        const vTo = dT > 0.15 ? (p.vel.x * (tt.x - p.pos.x) + p.vel.z * (tt.z - p.pos.z)) / dT : 0;
        const longStall = p._stuckT2 >= 1.80 && (net2 < 0.42 || prog < 0.30) && vTo < 1.0;
        const trigger = (p._stuckT >= 0.42 && Math.hypot(p.pos.x - p._stuckX, p.pos.z - p._stuckZ) < 0.35)
          || longStall;
        if (trigger) {
          const rw = Math.max(rawWant, 1e-3);
          const ux = dT > 0.15 ? (tt.x - p.pos.x) / dT : rawMx / rw, uz = dT > 0.15 ? (tt.z - p.pos.z) / dT : rawMz / rw;
          // Pick cleanest escape vector among flanks and back-diagonals; prefer open floor and inward off the wall.
          const cands = [[-uz, ux], [uz, -ux], [-uz * 0.8 - ux * 0.6, ux * 0.8 - uz * 0.6], [uz * 0.8 - ux * 0.6, -ux * 0.8 - uz * 0.6], [-ux, -uz]];
          // v3g: the 'keep going the way we drifted' candidate only when that drift is not away from the target
          const awayOk = longStall && net2 > 0.08 && ((p.pos.x - p._stuckX2) * ux + (p.pos.z - p._stuckZ2) * uz) > -0.05 * net2;
          if (awayOk) cands.push([(p.pos.x - p._stuckX2) / net2, (p.pos.z - p._stuckZ2) / net2]);
          let bestIdx = 0, bestScore = -1e9;
          for (let ci = 0; ci < cands.length; ci++) {
            if (p._escLastT && (simTime - p._escLastT) < 1.6 && p._escIdx === ci && !longStall) continue;
            const px = cands[ci][0], pz = cands[ci][1];
            const tx = p.pos.x + px * 1.55, tz = p.pos.z + pz * 1.55;
            let minD = 9;
            for (const q of players) { if (q === p) continue; minD = Math.min(minD, Math.hypot(q.pos.x - tx, q.pos.z - tz)); }
            const wallPen = (Math.abs(tx) > HL - 0.9 || Math.abs(tz) > HW - 0.9) ? -4.0 : 0;
            const inW = ((Math.abs(p.pos.x) > HL - 1.6) ? -Math.sign(p.pos.x) * px : 0)
              + ((Math.abs(p.pos.z) > HW - 1.6) ? -Math.sign(p.pos.z) * pz : 0);
            const fwdBonus = (px * ux + pz * uz) * 0.25;
            const awayBonus = awayOk
              ? (px * (p.pos.x - p._stuckX2) + pz * (p.pos.z - p._stuckZ2)) / net2 * 1.4
              : 0;
            const sc = minD + wallPen + fwdBonus + inW * 2.0 + awayBonus;
            if (sc > bestScore) { bestScore = sc; bestIdx = ci; }
          }
          p._escIdx = bestIdx;
          p._escVec = cands[bestIdx];
          p._escLastT = simTime;
          p._escT = longStall ? 1.20 : 0.88; p.plantT = 0; p.planted = false; p._transTurn = null;
          if (longStall && dT > 2.5 && !p.ai.def && !p.hasBall && Math.abs(p.pos.x) > PAINT_X0 - 1.6) {
            const sgx = Math.sign(p.pos.x) || 1; p._detour = { x: sgx * (PAINT_X0 - 1.4), z: clamp(p.pos.z * 0.5 + tt.z * 0.5, -HW + 1.0, HW - 1.0), until: simTime + 1.8 };
            p._escT = 0.25;
          }
          const evx = p._escVec[0], evz = p._escVec[1];
          // r1: peel out over ~0.15 s instead of a one-step velocity snap (read as a sideways jerk)
          if (longStall) { retargetVel(p, evx * 2.4, evz * 2.4, 0.15); p.bumpT = 0; }
          else pushImpulse(p, evx * 1.4, evz * 1.4, 0.12);
          // Failsafe just before the 2s stuck gate: ease 0.48 m after collide so the pack cannot undo it
          // in the same step. Per-step 0.045 keeps 4 substeps (simulate 1/30) under the 0.55 m teleport cap.
          if (longStall) {
            p._unstuckSlide = { x: evx, z: evz, left: 0.48 };
            p._unstuckT = 0.36;
          }
          p._stuckT = 0; p._stuckX = p.pos.x; p._stuckZ = p.pos.z;
          if (longStall) { p._stuckT2 = 0; p._stuckX2 = p.pos.x; p._stuckZ2 = p.pos.z; p._stuckDT2 = dT; }
        } else {
          if (p._stuckT >= 0.42) { p._stuckT = 0; p._stuckX = p.pos.x; p._stuckZ = p.pos.z; }
          if (p._stuckT2 >= 2.05) { p._stuckT2 = 0; p._stuckX2 = p.pos.x; p._stuckZ2 = p.pos.z; p._stuckDT2 = dT; }
        }
      } else { p._stuckT = 0; p._stuckX = p.pos.x; p._stuckZ = p.pos.z; p._stuckT2 = 0; p._stuckX2 = p.pos.x; p._stuckZ2 = p.pos.z; p._stuckDT2 = dT; }
      if ((p._unstuckT || 0) > 0) { p._unstuckT -= dt; p._noSteer = true; }
      else p._noSteer = false;
      if ((p._escT || 0) > 0 && p._escVec) {
        p._escT -= dt;
        const rw = rawWant || 1, ux = rawMx / rw, uz = rawMz / rw;
        // First ~0.35s peel out sideways, then drive forward past the blocker so we don't drift back
        const past = p._escT < 0.52;
        mx = ux * (past ? 0.85 : 0.25) + p._escVec[0] * (past ? 0.65 : 1.15);
        mz = uz * (past ? 0.85 : 0.25) + p._escVec[1] * (past ? 0.65 : 1.15);
      }
    }
  }
  if (!Number.isFinite(p.face)) p.face = 0;
  if (!Number.isFinite(p.pos.x) || !Number.isFinite(p.pos.z)) { p.pos.set(0, 0, 0); if (p.vel) p.vel.set(0, 0, 0); }
  if (p.vel && (!Number.isFinite(p.vel.x) || !Number.isFinite(p.vel.z))) p.vel.set(0, 0, 0);
  if (!Number.isFinite(p.y) || !Number.isFinite(p.vy)) { p.y = 0; p.vy = 0; }
  const useTurbo = (p.id === game.userIdx && inp.idle <= 0.35 && !game.autoplay)
    ? !!(inp.turbo || (p.intent && p.intent.turbo))
    : !!(p.ai && p.ai.turbo && p.turbo > 0.1);
  const defendingNow = !p.hasBall && p.team !== (ball.owner ? ball.owner.team : game.poss);
  if (!p.hasBall) p.pivotOn = false;
  p.mass = 1.0 * clamp(0.90 + (p.H - 1.98) * 0.9 + ((p.pd.bulk || 1) - 1) * 0.8, 0.88, 1.14);
  const stam = 1 - (p.fatigue || 0);
  const sizeFirst = clamp(1.06 - (p.H - 1.91) * 0.55, 0.92, 1.07);
  let maxS = p.maxSpeed * (p.hasBall ? 0.93 : 1) * (p.postUp ? 0.55 : 1) * (p.onFire ? 1.04 : 1) * (0.78 + 0.22 * stam);
  if (p.intense) maxS *= 0.92;
  if (p.lockdown) maxS = Math.min(sprintCapOf(p) * 0.86, Math.max(maxS, 4.4 + p.r.def * 0.8)); // hooper28: lockdown slides can keep up with a drive
  // Jog 2.8–4.0; sprint caps from research §2.5 / §5.3: guards 7.5–8.8, bigs 6.5–7.8. User a touch snappier.
  const trans = inTransition(p);
  // v2: transition retreat — defenders (both teams, AI only) get back at a real sprint (~7 m/s), no jog cap / pace damping.
  const ownHr = HOOP[opp(p.team)];
  // v2n: sprint until ~3.5 m goal-side of the ball (was: only while still behind it → jogged once level with the dribbler)
  // v4a: also keep sprinting until back in our own half (was: stopped once 3.5 m ahead of the ball, then jogged)
  const retreatNow = !!(defendingNow && game.state === 'play' && p.state === 'move' && (game.possT || 0) < 6.0 && dist2(p.pos, ownHr) > 6.5
    && !(p.id === game.userIdx && !game.autoplay) && (dist2(p.pos, ownHr) > dist2(ball.pos, ownHr) - 3.5 || Math.sign(p.pos.x || 1) !== Math.sign(ownHr.x || 1)) && dist2(p.pos, ball.pos) > 2.5
    && dist2(p.ai.t, p.pos) > 1.2);
  p._retreat = retreatNow;
  const jogCap = 4.00 + p.r.speed * 1.00; // hooper35: real NBA jog ~4–5 m/s
  const isBig = (p.H > 2.05) || ((p.pd.bulk || 1) > 1.08);
  const sprintCap = (isBig ? 6.5 + p.r.speed * 1.3 : 7.5 + p.r.speed * 1.3) * ((p.id === game.userIdx) ? 1.03 : 1) * (p.hasBall ? 0.94 : 1); // hooper35: dribbling sprint a touch slower
  if (useTurbo && (p.turbo > 0.02 || p.onFire)) maxS = Math.min(Math.max(maxS, sprintCap * 0.92), sprintCap);
  else if (!trans) maxS = Math.min(maxS, jogCap);
  else maxS = Math.min(maxS, sprintCap * 0.85); // transition run, not a 9+ m/s burst
  if (p.move && (p.move.type === 'hesi' || p.move.type === 'pace') && !p.move.burst) maxS *= p.move.type === 'pace' ? 0.32 : 0.22;
  // hooper35: keep it easy at NBA pace — the CPU team runs a step slower than the user's AI teammates.
  { const uq = players[game.userIdx]; maxS *= (p.id === game.userIdx && !game.autoplay) ? PACE_USER : (uq && p.team !== uq.team ? PACE * PACE_CPU : PACE); }
  if (retreatNow) { const uq = players[game.userIdx], cpu = uq && p.team !== uq.team; maxS = Math.max(maxS, Math.min(sprintCap, 7.3) * (0.90 + 0.10 * stam)); } // v4a: honest get-back — the CPU sprints back as hard as the user's team (was 6.9)
  if (p.landT > 0) { p.landT -= dt; maxS *= lerp(1, 0.48, clamp(p.landT / 0.34, 0, 1)); }
  if (p.stumbleT > 0) { p.stumbleT -= dt; maxS *= 0.22; }
  if (p.biteT > 0) { p.biteT -= dt; maxS *= 0.5; }
  if (p.xo) maxS *= xoTick(p, dt); // v2 graded crossover reaction (speed envelope; pose in posePlayer)       // hooper36: bit on the hesi — rises, recovers a beat late
  if (p.lateHipsT > 0) { p.lateHipsT -= dt; maxS *= 0.66; } // hooper36: late hips on a good crossover
  if (p.bumpT > 0) { p.bumpT -= dt; maxS *= lerp(1, 0.55, clamp(p.bumpT / 0.28, 0, 1)); }
  if (p.bodyUpT > 0) p.bodyUpT = Math.max(0, p.bodyUpT - dt);
  const air = p.y > 0;
  const wantA = Math.atan2(mx, mz);
  const want = Math.min(1, Math.hypot(mx, mz));
  let cs = Math.hypot(p.vel.x, p.vel.z);
  // hooper30/31: plant-and-arc if the player is facing well away from travel / intent (offense or defense).
  const ownH = HOOP[opp(p.team)];
  const dOwnH0 = dist2(p.pos, ownH);
  const toOwnDot0 = (ownH.x - p.pos.x) * p.vel.x + (ownH.z - p.pos.z) * p.vel.z;
  const retreating0 = !!(defendingNow && dOwnH0 > 7.0 && cs > 1.4 && toOwnDot0 > cs * dOwnH0 * 0.45 && !(p._man === ball.owner && ball.owner && dist2(p.pos, ball.owner.pos) < 3.4));
  const man0 = ball.owner;
  const dBall0 = man0 ? dist2(p.pos, man0.pos) : dist2(p.pos, ball.pos);
  const closeStance0 = !!(defendingNow && man0 && dBall0 < 3.2 && cs < 2.3);
  if (p._mcTurn) p._transTurn = null;
  if (!air && !(p._escT > 0) && !p._transTurn && !p._mcTurn && p.state === 'move' && !p.move && !p.pivotOn && !p.sliding && !closeStance0
      && (p.id !== game.userIdx || game.autoplay || inp.idle > 0.35)) {
    const velA0 = cs > 0.35 ? Math.atan2(p.vel.x, p.vel.z) : p.face;
    const fdWant = want > 0.35 ? Math.cos(angWrap(p.face, wantA) - p.face) : 1;
    const fdVel = cs > 1.2 ? Math.cos(angWrap(p.face, velA0) - p.face) : 1;
    if ((fdWant < 0.25 && want > 0.35) || fdVel < 0.25) startTransTurn(p, 'arc', want > 0.35 ? wantA : velA0);
  }
  if (air || p.state !== 'move' || p.stun > 0 || (p.id === game.userIdx && !game.autoplay && inp.idle <= 0.35)) {
    p._transTurn = null;
  }
  const tt = p._transTurn;
  p.backpedaling = false;
  if (tt) {
    tt.t += dt;
    const ownH = HOOP[opp(p.team)];
    if (want > 0.25) tt.targetA = wantA;
    if (tt.mode === 'backpedal') {
      if (tt.phase === 'backpedal') {
        p.backpedaling = true;
        const dOwn = dist2(p.pos, ownH);
        const h = ball.owner || { pos: ball.pos };
        const dBall = dist2(p.pos, h.pos);
        // After short backpedal (0.38-0.52s) or if handler pulls away/upcourt, open hips into sprint arc
        if (tt.t >= tt.bpDur || (dBall > 7.5 && dOwn > 6.0) || dOwn < 4.5) {
          if (Math.abs(angWrap(p.face, tt.targetA) - p.face) > 0.75 && dOwn > 5.0) {
            tt.phase = 'open'; tt.t = 0;
            tt.side = chooseTurnSide(p, tt.targetA, true);
            p.planted = true; p.plantT = Math.max(p.plantT || 0, 0.14);
          } else {
            p._transTurn = null;
          }
        }
      } else if (tt.phase === 'open') {
        const err = Math.abs(angWrap(p.face, tt.targetA) - p.face);
        if (err < 0.26 || tt.t >= tt.openDur || want < 0.15) p._transTurn = null;
      }
    } else if (tt.mode === 'arc') {
      if (tt.phase === 'decel') {
        if (tt.t >= tt.decelDur || cs < 1.35) {
          tt.phase = 'arc'; tt.t = 0;
          p.planted = true; p.plantT = Math.max(p.plantT || 0, 0.12);
        }
      } else if (tt.phase === 'arc') {
        const err = Math.abs(angWrap(p.face, tt.targetA) - p.face);
        if (err < 0.16 || (tt.t >= tt.arcDur && (err < 0.7 || tt.t >= 0.85)) || want < 0.15) p._transTurn = null; // v3g: finish a big turn instead of re-planting
      }
    }
  }
  const faceAlign = want > 0.05 ? Math.cos(angWrap(p.face, wantA) - p.face) : 1;
  // Forward, lateral and backpedal caps differ (defense slides keep more lateral speed).
  let dirMax = maxS;
  if (faceAlign >= 0) dirMax = maxS * lerp(defendingNow ? 0.88 : 0.82, 1, faceAlign);
  else dirMax = maxS * lerp(defendingNow ? 0.88 : 0.82, defendingNow ? 0.72 : 0.62, -faceAlign);
  // hooper33: light stick is a heel-toe walk (~1.1 m/s), not a slowed jog. Mid stick jogs.
  // Full stick without turbo still uses the jog cap; turbo / transition keep run/sprint caps.
  // Previously the cap was always dirMax, so a 0.4 stick kept accelerating into flight gait.
  let spdCap = dirMax;
  if (!useTurbo && (!trans || isHumanUser(p)) && !retreatNow && !p.sliding && p.state === 'move') { // v2y: the human's light stick walks in transition too (it used to accelerate him to 4+ m/s)
    const WALK_TOP = 1.20, JOG_TOP = Math.min(dirMax, 3.40);
    const uW = clamp(want / 0.50, 0, 1);
    if (want <= 0.50) spdCap = lerp(0.50, WALK_TOP, 1 - (1 - uW) * (1 - uW));
    else if (want <= 0.82) spdCap = lerp(WALK_TOP, JOG_TOP, (want - 0.50) / 0.32);
    else spdCap = lerp(JOG_TOP, dirMax, (want - 0.82) / 0.18);
  }
  const lat = want > 0.05 ? Math.abs(Math.sin(angWrap(p.face, wantA) - p.face)) : 0;
  // hooper31: lateral slides only for an on-ball / near-ball defensive stance at low speed.
  // Above ~2.5 m/s, hip-flip into a forward run (no crab shuffle at jog/sprint).
  const onBallStance = !!(defendingNow && !air && !p._transTurn && !retreating0 && dBall0 < 3.2 && (p._man === man0 || dBall0 < 2.6));
  // v2: the man on the ball mirrors the handler with slides up to ~2.9 m/s, and on a straight-line retreat he opens his
  // hips ("opens the gate", facing set below) and slides on the diagonal instead of running backwards.
  const onBallMan = !!(onBallStance && man0 && p._man === man0 && man0.hasBall);
  const slideTop = onBallMan ? 2.9 : 2.35;
  const wantSlide = !!(onBallStance && cs > 0.35 && cs < slideTop && (lat > 0.45 || (onBallMan && faceAlign < -0.35 && cs > 1.0)));
  p._gateOpen = !!(wantSlide && onBallMan && faceAlign < -0.35);
  if (p.sliding && !wantSlide && cs >= slideTop && onBallStance) {
    p.planted = true; p.plantT = Math.max(p.plantT || 0, 0.10);
    const velA0 = cs > 0.25 ? Math.atan2(p.vel.x, p.vel.z) : p.face;
    p.hipPivot = clamp((angWrap(p.face, velA0) - p.face) * 0.20, -0.18, 0.18);
  }
  p.sliding = wantSlide;
  const movingMove = p.move && (p.move.type === 'stepback' || p.move.type === 'crossover' || p.move.type === 'legs' || p.move.type === 'behind') && p.moveT < p.move.D * 0.6;
  // Let a leftover plant from a dribble move expire so force integration does not re-brake mid-burst.
  if (movingMove && p.plantT > 0) { p.plantT -= dt; if (p.plantT <= 0) p.planted = false; }

  let jabNow = false;
  if (p._jab && p.hasBall && p.pivotOn && !p.liveDribble && !air && p.state === 'move' && !p.move && p.pivotAt) {
    if (simTime < p._jab.until) {
      jabNow = true;
      const u = clamp((simTime - p._jab.t0) / 0.36, 0, 1), out = Math.sin(u * Math.PI) * (p._jab.go && u > 0.5 ? 1 : 1);
      const cap = 0.27 * (p._jab.go && u > 0.5 ? 1 : out);
      const tx = p.pivotAt.x + Math.sin(p._jab.a) * cap, tz = p.pivotAt.z + Math.cos(p._jab.a) * cap;
      p.pos.x = damp(p.pos.x, tx, 16, dt); p.pos.z = damp(p.pos.z, tz, 16, dt);
      p.vel.x *= 0.5; p.vel.z *= 0.5;
      turnFace(p, Math.atan2(HOOP[p.team].x - p.pos.x, HOOP[p.team].z - p.pos.z), 8, dt, 6);
      p.planted = true; p.plantT = 0.12; p.bodyLeanX = 0.5 * out;
      mx = 0; mz = 0;
    } else {
      const j = p._jab; p._jab = null; p.bodyLeanX = 0;
      if (j.go) {
        // jab-and-go: rip through and explode off the plant foot in the jab direction
        p.liveDribble = true; p.pivotOn = false;
        pushImpulse(p, Math.sin(j.a) * (3.6 + p.r.speed * 1.4), Math.cos(j.a) * (3.6 + p.r.speed * 1.4), 0.18);
        if (p.ai && p.ai.t) p.ai.t.set(p.pos.x + Math.sin(j.a) * 4, 0, p.pos.z + Math.cos(j.a) * 4);
        p.think = 0.35;
      }
    }
  }
  if (!p.hasBall) { p._jabbed = false; p._jab = null; }
  // Pivot foot: stationary catch or a complete stop with the ball. Stick rotates; walking the pivot is a travel.
  if (p.hasBall && !air && p.state === 'move' && !p.move && !jabNow) {
    // A live dribble keeps going when you stand still (standing dribble). Pivot is for a stationary catch, not a gather-on-stop.
    if (p.liveDribble && want < 0.08 && cs < 0.55) {
      /* keep bouncing */
    }
    if (p.pivotOn && !p.liveDribble) {
      const jab = want >= 0.22 && want < 0.70;
      if (want >= 0.70 || (p.id !== game.userIdx && want > 0.35)) {
        p.liveDribble = true; p.pivotOn = false;
      } else {
        const dx = p.pos.x - (p.pivotAt ? p.pivotAt.x : p.pos.x), dz = p.pos.z - (p.pivotAt ? p.pivotAt.z : p.pos.z);
        const off = Math.hypot(dx, dz);
        if (jab) {
          const cap = 0.26;
          const ux = Math.sin(wantA), uz = Math.cos(wantA);
          const tx = p.pivotAt.x + ux * cap, tz = p.pivotAt.z + uz * cap;
          p.pos.x = damp(p.pos.x, tx, 8, dt);
          p.pos.z = damp(p.pos.z, tz, 8, dt);
          const ndx = p.pos.x - p.pivotAt.x, ndz = p.pos.z - p.pivotAt.z;
          const noff = Math.hypot(ndx, ndz);
          if (noff > cap) p.pos.set(p.pivotAt.x + ndx / noff * cap, 0, p.pivotAt.z + ndz / noff * cap);
          p.vel.x *= 0.55; p.vel.z *= 0.55;
          turnFace(p, wantA, 8, dt, 7.5);
        } else {
          p.pos.x = damp(p.pos.x, p.pivotAt.x, 14, dt);
          p.pos.z = damp(p.pos.z, p.pivotAt.z, 14, dt);
          p.vel.x *= 0.4; p.vel.z *= 0.4;
          if (want > 0.08) turnFace(p, wantA, 9, dt, 8);
        }
        if (off > 0.46) callTravel(p, 'moved the pivot foot');
        p.planted = true; p.plantT = 0.12;
        // skip force integration while locked
        mx = 0; mz = 0;
      }
    }
  }

  // Gather steps on a pickup / drive gather: two steps are legal, a third on the floor is a travel.
  if (p.gathering && p.hasBall && !air && p.state === 'shoot') {
    const stride = 0.78 + p.H * 0.08;
    p.strideAcc = (p.strideAcc || 0) + cs * dt;
    if (p.strideAcc >= stride) { p.strideAcc -= stride; p.gatherSteps = (p.gatherSteps || 0) + 1; }
    if ((p.gatherSteps || 0) >= 3 && p.y === 0 && p.sd && !p.sd.released && p.st < (p.sd.gather || 0.3) + 0.12) callTravel(p, 'extra gather step');
  }

  if (!air && !movingMove && !(p.pivotOn && !p.liveDribble)) {
    const vx = p.vel.x, vz = p.vel.z;
    cs = Math.hypot(vx, vz);
    // First steps are strong; force tapers toward the top end. a0 ~ 15 m/s² for a fresh guard.
    // User is slightly snappier than AI, but both are well under the old 15.2 m/s² first-step burst.
    const userMul = (p.id === game.userIdx) ? 1.18 : 1;
    // Peak first-step accel 5.5–7.5 m/s² (user at the high end); brake 4–8, a bit above sustained accel.
    const a0 = (p._retreat ? 1.42 : 1) * PACE_ACC * Math.min((p.id === game.userIdx) ? 7.5 : 7.0,
      (6.6 * userMul * (0.90 + p.r.speed * 0.12) * (0.80 + 0.20 * stam) * sizeFirst) / p.mass);
    const brake0 = PACE_ACC * (7.4 * (0.92 + 0.08 * stam)) / p.mass;
    if (want > 0.05) {
      const ux = Math.sin(wantA), uz = Math.cos(wantA);
      const along = vx * ux + vz * uz;
      const tx = vx - along * ux, tz = vz - along * uz; // residual
      let diff = 0;
      if (cs > 0.25) {
        const ca = Math.atan2(vx, vz);
        diff = angWrap(ca, wantA) - ca;
      }
      if (p.plantCool > 0) p.plantCool -= dt;
      if (p._transTurn && p._transTurn.mode === 'arc' && p._transTurn.phase === 'decel') {
        // Decelerate and plant outside foot before starting the 2-3 step turn arc
        p.planted = true;
        const ca = cs > 0.25 ? Math.atan2(p.vel.x, p.vel.z) : p.face;
        const targetSp = Math.min(cs, 2.6); // v2: was 1.45 (dead stop before the turn)
        const mag = cs > targetSp ? Math.max(targetSp, cs - brake0 * 1.95 * dt) : cs;
        const ang = ca + p._transTurn.side * 1.4 * dt;
        p.vel.set(Math.sin(ang) * mag, 0, Math.cos(ang) * mag);
      } else if (p._transTurn && ((p._transTurn.mode === 'arc' && p._transTurn.phase === 'arc') || (p._transTurn.mode === 'backpedal' && p._transTurn.phase === 'open'))) {
        // 2-3 step hip-led turn arc: carve a smooth curved path, accelerating gently through the turn
        const ttA = p._transTurn;
        const uArc = clamp(ttA.t / Math.max(0.1, ttA.mode === 'arc' ? ttA.arcDur : ttA.openDur), 0, 1);
        const ca = cs > 0.25 ? Math.atan2(p.vel.x, p.vel.z) : p.face;
        let dff = angWrap(ca, wantA) - ca;
        if (Math.abs(dff) > 2.35 && ttA.side) dff = ttA.side * Math.abs(dff);
        const arcYaw = yawCurve(cs, false) * 1.08;
        const stepDir = Math.abs(dff) > 0.15 ? clamp(dff, -arcYaw * dt, arcYaw * dt) : dff;
        const ang = ca + stepDir;
        // v2x: hold speed down until the hips are actually pointed home — at full arc speed a 180° flip traced a ~1 m loop and,
        // re-triggered after arcDur, transition turnarounds orbited for 2 s (the 'stuck' events right after a change of possession).
        const misAl = Math.abs(dff);
        // v3g: near-180 reversals plant and pivot nearly in place (glitch wk dumps: a 1.2-1.5 m/s carve still looped away from
        // the new target for ~1.4 s after a turnover) — bleed to ~0.7 m/s while the hips come round, then push off.
        const arcTarget = lerp(2.4, Math.min(maxS * 0.95, 6.6), smooth01(uArc)) * (misAl > 1.9 ? 0.3 : misAl > 1.3 ? 0.45 : misAl > 0.7 ? 0.78 : 1);
        const mag = cs < arcTarget ? Math.min(arcTarget, cs + a0 * 0.95 * dt) : Math.max(arcTarget, cs - brake0 * 1.2 * dt);
        p.vel.set(Math.sin(ang) * mag, 0, Math.cos(ang) * mag);
        // Brief foot plant on steps 1 & 2 of the turn arc
        p.planted = (uArc < 0.22 || (uArc > 0.48 && uArc < 0.66));
        p.plantT = p.planted ? 0.08 : 0;
        p.cutBoost = 0.08;
      } else {
        // Plant on a sharp cut (≥ ~45°, extra heavy above ~100° / 1.74 rad). Decelerate, plant, carve an arc, push off.
        const CUT_ANG = 0.785;
        if (Math.abs(diff) > CUT_ANG && cs > 1.55 && !p.planted && (p.plantCool || 0) <= 0 && !((p._escT || 0) > 0)) {
          const sharp = clamp((Math.abs(diff) - CUT_ANG) / 1.6, 0, 1);
          const verySharp = Math.abs(diff) > 1.74;
          p.planted = true;
          const aiOff = (p.id !== game.userIdx && !p.hasBall);
          p.plantT = aiOff
            ? lerp(0.14, verySharp ? 0.34 : 0.26, clamp(sharp * 0.80 + (cs - 1.6) / 7, 0, 1))
            : lerp(0.22, verySharp ? 0.46 : 0.40, clamp(sharp * 0.80 + (cs - 1.6) / 7, 0, 1));
          p.cutKeep = lerp(0.62, verySharp ? 0.22 : 0.30, sharp) * lerp(1, 0.85, clamp((cs - 2) / 7, 0, 1));
          p.cutSharp = sharp;
          p.cutBoost = p.plantT;
          p.outside = diff > 0 ? 1 : -1;
          if (cs > 2.4 && !p.sliding) AU.sfx('squeak', 0.5);
        }
        if (p.plantT > 0) {
          p.plantT -= dt;
          // During the plant, bleed speed toward cutKeep and carve an arc (never freeze dead and snap)
          const keep = p.cutKeep == null ? 0.55 : p.cutKeep;
          const sharp = p.cutSharp == null ? 0.5 : p.cutSharp;
          const tr = lerp(2.2, 3.7, sharp) * (p.sliding || defendingNow ? 1.08 : 1);
          const ca = cs > 0.2 ? Math.atan2(p.vel.x, p.vel.z) : wantA;
          const dff = angWrap(ca, wantA) - ca;
          const ang = ca + clamp(dff, -tr * dt, tr * dt);
          let mag = cs;
          const target = Math.max(0.85, dirMax * want * keep);
          mag = mag > target ? Math.max(target, mag - brake0 * 1.9 * dt) : mag;
          p.vel.set(Math.sin(ang) * mag, 0, Math.cos(ang) * mag);
          if (p.plantT <= 0) {
            p.planted = false;
            p.plantCool = 0.24;
            const sharpPo = p.cutSharp == null ? 0.5 : p.cutSharp;
            const po = 0.45 + sharpPo * 0.85 + p.r.speed * 0.32;
            let nx = p.vel.x + ux * po, nz = p.vel.z + uz * po;
            const cs2 = Math.hypot(nx, nz);
            const cap = Math.max(mag, (p.cutKeep == null ? 0.55 : p.cutKeep) * dirMax * 1.12);
            if (cs2 > cap) { nx *= cap / cs2; nz *= cap / cs2; }
            pushImpulse(p, nx - p.vel.x, nz - p.vel.z, 0.14);
            p.startT = Math.max(p.startT || 0, 0.22);
          }
        } else {
          p.planted = false;
          const isU = (p.id === game.userIdx && !game.autoplay);
          const aLat = (6.2 * userMul * (0.90 + 0.10 * stam)) / p.mass;
          const maxYaw = yawCurve(cs, isU);
          const yawCap = Math.min(maxYaw, cs > 0.55 ? aLat / cs : 8);
          if (cs < 1.15 && Math.abs(diff) > 0.65 && !((p._escT || 0) > 0)) {
            // Pivot-step turn arc at low speed — step out along a small arc, no in-place spin
            const yaw = isU ? 4.2 : 3.6;
            const ca0 = cs > 0.18 ? Math.atan2(p.vel.x, p.vel.z) : p.face;
            const dff0 = angWrap(ca0, wantA) - ca0;
            const ang = ca0 + clamp(dff0, -yaw * dt, yaw * dt);
            const mag = Math.min(Math.max(cs, want * 0.85), 1.25);
            p.vel.set(Math.sin(ang) * mag, 0, Math.cos(ang) * mag);
          } else {
            const taper = 1 - Math.pow(clamp(Math.max(along, 0) / Math.max(dirMax, 0.4), 0, 1), 1.35);
            const accel = a0 * taper * (useTurbo ? 0.92 : 1) * (defendingNow ? 1.06 : 1);
            if (cs < 1.15 && want > 0.45 && (p.startT || 0) <= 0) p.startT = isU ? 0.24 : 0.34;
            p.vel.x += ux * accel * dt * want;
            p.vel.z += uz * accel * dt * want;
            p.vel.x -= tx * Math.min(1, 3.2 * dt);
            p.vel.z -= tz * Math.min(1, 3.2 * dt);
            cs = Math.hypot(p.vel.x, p.vel.z);
            if (cs > 0.3 && want > 0.05) {
              const ca0 = Math.atan2(p.vel.x, p.vel.z);
              const dff0 = angWrap(ca0, wantA) - ca0;
              const ang = ca0 + clamp(dff0, -yawCap * dt, yawCap * dt);
              p.vel.set(Math.sin(ang) * cs, 0, Math.cos(ang) * cs);
            }
          }
          cs = Math.hypot(p.vel.x, p.vel.z);
          if (cs > spdCap) { const nc = Math.max(spdCap, cs - brake0 * ((p.move && (p.move.type === 'hesi' || p.move.type === 'pace') && !p.move.burst) ? 3.4 : 2.4) * dt); p.vel.x *= nc / cs; p.vel.z *= nc / cs; }
        }
      }
      if (p.cutBoost > 0) p.cutBoost -= dt;
    } else {
      if (!p.planted && cs > 2.6 && (p.plantCool || 0) <= 0) {
        p.planted = true; p.plantT = lerp(0.22, 0.40, clamp(cs / 9, 0, 1));
        p.plantCool = 0.9; p.settleT = Math.max(p.settleT || 0, 0.40); AU.sfx('squeak', 0.4);
      }
      if (p.plantCool > 0) p.plantCool -= dt;
      const WALK = 1.20;
      let decel;
      if (cs <= WALK) {
        // Settle over a step once below walk speed, not an instant stick.
        decel = Math.max(cs / 0.28, 5.2);
        p.settleT = Math.max(p.settleT || 0, 0.32);
        if (cs < 0.35) { p.planted = true; p.plantT = Math.max(p.plantT || 0, 0.14); }
      } else {
        // 2–4 steps / ~2.5–4.5 m from a sprint (research §2.5), not an instant stick.
        const stopT = lerp(0.70, 1.10, clamp((cs - WALK) / 6, 0, 1));
        decel = Math.min(brake0, Math.max(cs, 0.6) / stopT);
      }
      if (cs > 0.001) p.vel.multiplyScalar(Math.max(0, cs - decel * dt) / cs);
      if (Math.hypot(p.vel.x, p.vel.z) < 0.06) p.vel.set(0, 0, 0);
      if (p.plantT > 0) p.plantT -= dt; else p.planted = false;
    }
  } else if (p.move) { p.vel.multiplyScalar(1 - 2.2 * dt); }
  if (useTurbo && cs > 1 && !p.onFire) { p.turbo = Math.max(0, p.turbo - 0.32 * dt); p.fatigue = Math.min(1, (p.fatigue || 0) + 0.05 * dt); }
  else { p.turbo = Math.min(1, p.turbo + 0.17 * dt); p.fatigue = Math.max(0, (p.fatigue || 0) - 0.06 * dt); }
  if (p.onFire) { p.turbo = 1; p.fatigue = Math.max(0, (p.fatigue || 0) - 0.1 * dt); }
  // v4a RESPONSIVE: the human's locomotion tracks the stick directly — ~90% of the target velocity in ~0.11 s (start, stop,
  // change of direction), accel capped at 38 m/s²; full stick isn't held back while the body turns (dirMax face penalty). The AI keeps the physical accel model above.
  if (isHumanUser(p) && !game.autoplay && !air && p.state === 'move' && !p.move && !p._mcTurn && !(p.pivotOn && !p.liveDribble) && !((p.stumbleT || 0) > 0)) {
    const fsc = Math.max(dirMax, maxS * 0.94) / Math.max(0.1, dirMax), tsp = want > 0.05 ? (spdCap > 3.4 ? Math.min(maxS, (useTurbo || trans || retreatNow) && !(want <= 0.82) && spdCap >= dirMax - 1e-6 ? spdCap * fsc : lerp(Math.min(dirMax, 3.4), dirMax * fsc, clamp((want - 0.82) / 0.10, 0, 1))) : Math.min(spdCap, dirMax)) : 0, tspC0 = useTurbo ? tsp : Math.min(tsp, 6.0) /* v4a: snappier, not faster - no-turbo top speed stays a run */;
    // r1: plant-and-turn — while the hips are still far off the new direction, hold the speed down until they come round
    // (the body turns at FEEL.userFaceRate), so a cut or reversal reads as a plant instead of a sideways skate.
    let tspC = tspC0;
    if (FEEL.turnHoldErr > 0 && tspC > FEEL.turnHoldSpd && want > 0.05 && !p.sliding && !p.backpedaling) {
      const ferr = Math.abs(angWrap(p.face, wantA) - p.face);
      if (ferr > FEEL.turnHoldErr) tspC = lerp(tspC, FEEL.turnHoldSpd, clamp((ferr - FEEL.turnHoldErr) / 0.5, 0, 1));
    }
    const tvx = Math.sin(wantA) * tspC, tvz = Math.cos(wantA) * tspC;
    const k = 1 - Math.exp(-dt / FEEL.userTau); let dvx = (tvx - p.vel.x) * k, dvz = (tvz - p.vel.z) * k; const dm = Math.hypot(dvx, dvz), cap = FEEL.userAccCap * dt;
    if (dm > cap) { dvx *= cap / dm; dvz *= cap / dm; }
    p.vel.x += dvx; p.vel.z += dvz; if (tsp === 0 && Math.hypot(p.vel.x, p.vel.z) < 0.08) p.vel.set(0, 0, 0);
    p._uResp = true;
  } else p._uResp = false;
  applyImpulses(p, dt);
  // Clip-driven 180/90: plant foot stays down (no ice-skate), then first stride along the new facing.
  if (p._mcTurn && p._mcTurnName) {
    tickMcTurnFacing(p, dt);
    const prog = p._mcTurnProg || 0;
    const csM = Math.hypot(p.vel.x, p.vel.z);
    if (prog < 0.55) {
      const keep = Math.max(0, 1 - 9 * dt);
      p.vel.x *= keep; p.vel.z *= keep;
      if (Math.hypot(p.vel.x, p.vel.z) < 0.28) p.vel.set(0, 0, 0);
    } else {
      const u = clamp((prog - 0.55) / 0.45, 0, 1);
      const goal = Math.max(csM, lerp(1.2, 3.6, u));
      p.vel.set(Math.sin(p.face) * goal, 0, Math.cos(p.face) * goal);
    }
  }
  if (!(p.pivotOn && !p.liveDribble)) p.pos.addScaledVector(p.vel, dt);
  if (air) { p.vy -= G * dt; p.y += p.vy * dt; if (p.y <= 0) { p.y = 0; p.vy = 0; p.poseT.block = 0; p.landT = 0.34; landDust(p); } }
  cs = Math.hypot(p.vel.x, p.vel.z);

  // hooper31: don't sprint sideways — hold a jog until facing catches the velocity heading (~12 deg).
  const closeStance1 = !!(p.team !== (ball.owner ? ball.owner.team : game.poss) && ball.owner && dist2(p.pos, ball.owner.pos) < 3.2 && cs < 2.3);
  p._capHeld = false;
  if (!air && !p.sliding && !closeStance1 && !p._transTurn && !p.backpedaling && cs > 1.4 && p.state === 'move' && !p._uResp) { // v4a: not for the human (no speed hold while the body turns)
    const velA1 = Math.atan2(p.vel.x, p.vel.z);
    const ferr = Math.abs(angWrap(p.face, velA1) - p.face);
    if (ferr > 0.21) {
      const cap = lerp(2.45, 1.55, clamp((ferr - 0.21) / 0.70, 0, 1));
      if (cs > cap) { p.vel.x *= cap / cs; p.vel.z *= cap / cs; cs = cap; p._capHeld = true; }
    }
  }
  p.sp = cs;
  // facing — transition turnarounds, backpedal near ball, defensive stance, or velocity heading
  let fa = null;
  // v2y: a human walking with the stick faces where he walks unless he's near the play (≤4.5 m from the ball) — the AI look
  // target turned his body 20–40° off his line while he strolled far from the ball (crab-walk; gait walk-face gate).
  const userFar = isHumanUser(p) && inp.idle <= 0.35 && dist2(p.pos, ball.owner ? ball.owner.pos : ball.pos) > 4.5;
  const faceT = p.ai.face && !userFar && (p.id !== game.userIdx || inp.idle > 0.35 || cs < 2.2) ? p.ai.face : null;
  const man = ball.owner;
  const dOwnH = dOwnH0;
  const toOwnDot = (ownH.x - p.pos.x) * p.vel.x + (ownH.z - p.pos.z) * p.vel.z;
  const runningBack = !!(defendingNow && dOwnH > 7.0 && cs > 1.4 && toOwnDot > cs * dOwnH * 0.45 && !(p._man === man && man && dist2(p.pos, man.pos) < 3.4));
  const ttNow = p._transTurn;
  let faceRateLim = yawCurve(cs, p.id === game.userIdx && !game.autoplay) * (p._uResp ? 2.2 : 1); // v4a: the human's body turns with the snappier velocity
  let faceK = p.sliding ? 5.2 : (cs > 3.5 ? 4.8 : 6.0);
  if (p.postUp) {
    fa = Math.atan2(p.pos.x - HOOP[p.team].x, p.pos.z - HOOP[p.team].z);
  } else if (ttNow) {
    if (ttNow.mode === 'backpedal' && ttNow.phase === 'backpedal') {
      const look = man || { pos: ball.pos };
      fa = Math.atan2(look.pos.x - p.pos.x, look.pos.z - p.pos.z);
      faceRateLim = 4.2; faceK = 5.5;
    } else if (ttNow.mode === 'arc' && ttNow.phase === 'decel') {
      // Hips start opening toward target while decelerating/planting
      fa = ttNow.targetA;
      faceRateLim = 3.2; faceK = 4.6;
    } else {
      // 2-3 step hip-led turn arc: hips open cleanly toward targetA, then align onto curved velocity
      const rem = Math.abs(angWrap(p.face, ttNow.targetA) - p.face);
      fa = (rem > 0.45 || cs <= 1.2) ? ttNow.targetA : Math.atan2(p.vel.x, p.vel.z);
      faceRateLim = 4.35; faceK = 6.4;
    }
  } else if (p.sliding && man) {
    fa = Math.atan2(man.pos.x - p.pos.x, man.pos.z - p.pos.z);
    faceRateLim = 4.5;
    if (p._gateOpen && cs > 0.4) { // retreating straight back: turn the hips ~40° toward the side he is giving ground on
      const tmx = man.pos.x - p.pos.x, tmz = man.pos.z - p.pos.z, cr = tmx * p.vel.z - tmz * p.vel.x;
      const sg = Math.abs(cr) > 0.05 ? -Math.sign(cr) : (p._gateSg || 1); p._gateSg = sg;
      fa += sg * 0.70 * clamp((cs - 0.4) / 1.2, 0, 1);
    }
  } else if (cs > 2.0) {
    // Jog/sprint: body faces velocity. At most ~15 deg of look offset during a turn.
    const velA = Math.atan2(p.vel.x, p.vel.z);
    fa = velA;
    const ferr = Math.abs(angWrap(p.face, velA) - p.face);
    faceK = 7.4;
    faceRateLim = Math.max(yawCurve(cs, p.id === game.userIdx && !game.autoplay), ferr > 0.26 ? 5.6 : 4.4) * (p._uResp ? 1.8 : 1);
    if (p._uResp && FEEL.userFaceK > 0) { faceK = FEEL.userFaceK; faceRateLim = Math.max(faceRateLim, FEEL.userFaceRate); } // r1: the human's body points where he runs
  } else if (p._capHeld && !(p.id === game.userIdx && !game.autoplay)) {
    // v2n: the sideways-sprint cap held speed at 1.55 m/s while the facing logic below kept the body on the man/ball
    // (cs < 2.2) — a deadlock: transition defenders jogged back at 1.5 m/s facing the play. Open the hips to the run.
    fa = Math.atan2(p.vel.x, p.vel.z); faceK = 7.4; faceRateLim = 6.2;
  } else if (defendingNow && man && (p.sliding || (cs < 2.2 && (p._man === man || dist2(p.pos, man.pos) < 3.2)))) {
    fa = Math.atan2(man.pos.x - p.pos.x, man.pos.z - p.pos.z);
  } else if (faceT && cs < 2.2) {
    fa = Math.atan2(faceT.pos.x - p.pos.x, faceT.pos.z - p.pos.z);
  } else if (cs > 0.35) {
    fa = Math.atan2(p.vel.x, p.vel.z);
    if (p._uResp && FEEL.userFaceK > 0) { faceK = FEEL.userFaceK * 0.8; faceRateLim = Math.max(faceRateLim, FEEL.userFaceRate * 0.8); } // r1
  } else if (p.hasBall) {
    fa = Math.atan2(HOOP[p.team].x - p.pos.x, HOOP[p.team].z - p.pos.z);
  }
  if (p._mcTurn && p._mcTurnName) {
    tickMcTurnFacing(p, dt); // clock follows mixer time; safe if already ticked this step
  } else if (fa !== null) turnFace(p, fa, faceK, dt, faceRateLim);
  // Lean follows smoothed linear + centripetal curve acceleration (lean INTO turns).
  p.fwd(_f);
  const vx = p.vel.x, vz = p.vel.z;
  const rawAx = (vx - (p._vx0 || 0)) / Math.max(dt, 1e-3);
  const rawAz = (vz - (p._vz0 || 0)) / Math.max(dt, 1e-3);
  p._vx0 = vx; p._vz0 = vz;
  const aom = 10, ak = aom * aom, ac = 2 * aom, aden = 1 + ac * dt + ak * dt * dt;
  p._axV = ((p._axV || 0) + ak * (rawAx - (p.smAx || 0)) * dt) / aden;
  p._azV = ((p._azV || 0) + ak * (rawAz - (p.smAz || 0)) * dt) / aden;
  p.smAx = (p.smAx || 0) + p._axV * dt;
  p.smAz = (p.smAz || 0) + p._azV * dt;
  const accF = p.smAx * _f.x + p.smAz * _f.z;
  const accS = p.smAx * _f.z - p.smAz * _f.x;
  const faceStep = angWrap(p._face0 || p.face, p.face) - (p._face0 || p.face);
  p._face0 = p.face;
  const yawRateS = faceStep / Math.max(dt, 1e-3);
  const leanSpd = clamp(Math.hypot(vx, vz) / 1.4, 0, 1);
  const curveLeanZ = clamp(-cs * yawRateS * 0.022, -0.22, 0.22);
  let wantLeanX = clamp(clamp(accF * 0.042, -0.18, 0.22) * leanSpd + (p.planted && cs > 0.6 ? -0.14 : 0) + ((p.startT || 0) > 0 ? 0.12 * leanSpd : 0) + ((p.settleT || 0) > 0 ? 0.06 * leanSpd : 0) + (p.sliding ? 0.03 : 0), -0.22, 0.25);
  // Steady run: cap the forward fold so gait-run toward camera is athletic, not hunched.
  if (cs > 2.4 && !(p.startT > 0) && !p._mcTurn && !p.planted) wantLeanX = clamp(wantLeanX, -0.10, 0.10);
  const wantLeanZ = clamp(clamp(-accS * 0.038, -0.18, 0.18) * leanSpd + curveLeanZ, -0.26, 0.26);
  p.bodyLeanX = damp(p.bodyLeanX || 0, wantLeanX, 8, dt);
  p.bodyLeanZ = damp(p.bodyLeanZ || 0, wantLeanZ, 9, dt);
  // Upper-body lead & hip-led pivot: head/chest anticipate the turn direction; hips open cleanly through the arc.
  const leadGoalA = (ttNow && ttNow.mode === 'arc') ? ttNow.targetA : (fa !== null ? fa : p.face);
  const angErr = angWrap(p.face, leadGoalA) - p.face;
  let wantLead = (ttNow && ttNow.mode === 'backpedal' && ttNow.phase === 'backpedal')
    ? clamp(angErr * 0.25, -0.18, 0.18)
    : clamp(angErr * 0.42 + yawRateS * 0.032, -0.32, 0.32);
  let wantHipPivot = (ttNow && (ttNow.phase === 'arc' || ttNow.phase === 'open'))
    ? clamp(angErr * 0.22, -0.22, 0.22)
    : ((p.planted && Math.abs(angErr) > 0.4) ? clamp(angErr * 0.16, -0.18, 0.18) : 0);
  // hooper31: keep torso/hips aligned with travel during a jog/sprint (no sideways crab twist)
  if (cs > 2.0 && !ttNow && !p.sliding) {
    wantLead = clamp(wantLead, -0.14, 0.14);
    wantHipPivot = clamp(wantHipPivot, -0.08, 0.08);
  }
  p.turnLead = damp(p.turnLead || 0, wantLead, 11, dt);
  p.hipPivot = damp(p.hipPivot || 0, wantHipPivot, 10, dt);
  p.torsoLag = p.turnLead;
  if (p.startT > 0) p.startT -= dt;
  if (p.settleT > 0) p.settleT -= dt;
  if (p.trickCool > 0) p.trickCool -= dt;
  if ((p._nutmegFreeze || 0) > 0) {
    p._nutmegFreeze -= dt;
    p.vel.x *= 0.12; p.vel.z *= 0.12;
    if (p.intent) { p.intent.x = 0; p.intent.z = 0; p.intent.turbo = false; }
  }
  if (p.move) updateMove(p, dt);
  // poses
  const defending = p.team !== (ball.owner ? ball.owner.team : game.poss) && !air;
  const closeD = defending && ball.owner && dist2(p.pos, ball.owner.pos) < 2.35;
  const handsUp = p.intense || closeD || (ball.owner && ball.owner.state === 'shoot' && closeD);
  // hooper31: defensive squat/wide stance only in a low-speed on-ball / near-ball stance — not while jogging or sprinting.
  // v2: defensive squat only when actually guarding the ball (help / intense off-ball defenders stay upright)
  p.poseT.def = defending && closeD && (p.sliding || cs < 2.15) ? (handsUp ? 1 : 0.70) : 0;
  // Live dribble only — a pivot hold uses the upright triple-threat / ready stance instead.
  const live = !!(p.hasBall && p.liveDribble && !p.pivotOn && p.state === 'move');
  p.poseT.dribble = live ? 1 : 0;
  p.poseT.ready = (p.hasBall && p.pivotOn && !p.liveDribble && p.state === 'move' && !air) ? 1 : 0;
  p.poseT.cut = (!air && p.state === 'move' && ((p.planted && (p.plantT || 0) > 0) || (p.cutBoost || 0) > 0.02)) ? 1 : 0;
  if (p.state === 'shoot' || p.state === 'dunk') p.poseT.cut = 0;
  p.poseT.reb = ((p.boxOut || 0) > 0 && !p.hasBall) ? 1 : 0;
  updateLocoState(p, cs);
}
// hooper32: compact locomotion state used by blending, foot IK and tests.
function updateLocoState(p, cs) {
  let st = 'idle';
  if (p.pivotOn && !p.liveDribble) st = (p._jab ? 'pivot' : 'pivot');
  else if (p._transTurn && (p._transTurn.phase === 'open' || p._transTurn.phase === 'arc') && (p._transTurn.mode === 'backpedal' || cs > 2.2)) st = (p._transTurn.phase === 'open' ? 'hip-flip' : 'plant-turn');
  else if (p._transTurn) st = 'plant-turn';
  else if (p.backpedaling) st = 'backpedal';
  else if (p.sliding) st = 'slide';
  else if (p.planted && (p.settleT || 0) > 0.05 && cs < 1.6) st = 'stop-plant';
  else if (p.planted && (p.plantT || 0) > 0 && cs > 1.2) st = 'plant-turn';
  else if (cs < 0.30) st = 'idle';
  else if (cs < 1.6) st = 'walk';
  else if (cs < 3.6) st = 'jog';
  else st = 'sprint';
  p.loco = st;
}
// hooper24: eased + rate-capped facing (no instant rotation), frame-rate independent.
function turnFace(p, a, k, dt, maxRate) { const d = angWrap(p.face, a) - p.face; let s = d * (1 - Math.exp(-k * dt)); const m = maxRate * dt; if (s > m) s = m; else if (s < -m) s = -m; p.face += s; }
function angWrap(from, to) { let d = to - from; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return from + d; }
// hooper26: target commitment. Off-ball AI re-decides every ~0.2 s and the pick can flip between two far spots
// (reloc vs slot vs spacing push, or a matchup swap); players then jog back and forth in place. A far jump in the target
// only takes effect once it has been stable for 0.45 s; near updates and urgent roles (ball, pass, loose ball, on-ball D,
// screens, cuts, turbo) pass straight through.
function aiCommitTarget(p, dt) {
  const t = p.ai.t, c = p._ct || (p._ct = { x: t.x, z: t.z, px: t.x, pz: t.z, pend: 0, lockUntil: 0 });
  const nearLoose = !ball.owner && !ball.pass && dist2(p.pos, ball.pos) < 3.6;
  const transFlip = !!(p.ai.def && p.ai.turbo && Math.abs(t.x - c.x) > 3.5);
  const onBallUrg = !!(transFlip || (p.ai.def && ball.owner && ((p._man === ball.owner && dist2(p.pos, ball.owner.pos) < 5.2) || p._helped)));
  const urgent = p.hasBall || (ball.shot && !ball.owner) || nearLoose ||
    (ball.pass && (ball.pass.to === p || (p.ai.def && p._man === ball.pass.to))) || game.state !== 'play' ||
    onBallUrg || (p.screen || 0) > 0 || (p.cutT || 0) > 0 || (p.boxOut || 0) > 0;
  const jumpD = Math.hypot(t.x - c.x, t.z - c.z);
  // Target-pingpong is 4 far (>1.6 m) commits in 1.6 s. Always refuse a far flip inside
  // the lock window, including "urgent" freelance/shot/help, so A-B-A-B is impossible.
  // Transition sprints and dead-ball resets may still snap.
  if (jumpD > 1.6 && game.state === 'play' && !transFlip && simTime < (c.lockUntil || 0)) return c;
  if (urgent) {
    if (jumpD > 1.6 && !transFlip) c.lockUntil = Math.max(c.lockUntil || 0, simTime + 0.72);
    if (jumpD > 1.5 && !p.hasBall && !nearLoose && !onBallUrg) c.lockUntil = Math.max(c.lockUntil || 0, simTime + 1.45);
    c.x = t.x; c.z = t.z; c.px = t.x; c.pz = t.z; c.pend = 0; return c;
  }
  if (jumpD < 1.5 && simTime >= (c.lockUntil || 0)) { c.x = t.x; c.z = t.z; c.px = t.x; c.pz = t.z; c.pend = 0; return c; }
  if (simTime < (c.lockUntil || 0)) {
    // Allow tiny local adjustments (< 0.8 m), block far spot flips during lock window
    if (jumpD < 0.8) { c.x = t.x; c.z = t.z; }
    return c;
  }
  if (Math.hypot(t.x - c.px, t.z - c.pz) < 1.2) c.pend += dt; else { c.px = t.x; c.pz = t.z; c.pend = 0; }
  if (c.pend >= (p.ai.def ? 0.45 : 0.60)) { c.x = t.x; c.z = t.z; c.pend = 0; c.lockUntil = simTime + 1.65; }
  return c;
}
const _steerOut = [0, 0]; // hooper35: reused (was a fresh array per player per substep)
function steerAvoid(p, mx, mz) {
  if (p._noSteer) { _steerOut[0] = mx; _steerOut[1] = mz; return _steerOut; }
  const want = Math.hypot(mx, mz);
  if (want < 0.05) { _steerOut[0] = mx; _steerOut[1] = mz; return _steerOut; }
  const nx = mx / want, nz = mz / want, look = 2.85;
  let sx = mx, sz = mz;
  for (const q of players) {
    if (q === p || q.y > 1.7) continue;
    if ((q._yieldT || 0) > simTime && isHumanUser(p)) continue; // v2y: he's clearing the lane — don't also yank the user's stick
    const dx = q.pos.x - p.pos.x, dz = q.pos.z - p.pos.z, d = Math.sqrt(dx * dx + dz * dz);
    const rad = (p.radius + q.radius) * 1.0 + (p.team === q.team ? FEEL.avoidMate : FEEL.avoidOpp); // r1: was 0.70 / 0.42
    if (d < 0.04 || d > look + rad) continue;
    const ahead = dx * nx + dz * nz;
    if (ahead < -0.08) continue;
    const lat = dx * -nz + dz * nx;
    if (Math.abs(lat) > rad + 0.22 || ahead > look) continue;
    if (p.team !== q.team && ((q.screen || 0) > 0 || (p.screen || 0) > 0 || (q.boxOut || 0) > 0 || (p.boxOut || 0) > 0)) continue;
    const onBall = !!(p.ai && p.ai.def && q.hasBall && p.team !== q.team);
    // hooper26: lat is dot(q-p, perp), so lat>0 means q is in +perp; steer AWAY (-1) not into (+1) the obstacle!
    // Near a boundary wall, steer inward so players don't pin themselves against the sideline/baseline.
    let side = (Math.abs(lat) < 0.22) ? /* r1: wider hysteresis (was 0.14) — side flip-flop = AI weave/jitter */ ((p._stSide && (simTime - (p._stSideT || 0)) < 0.6) ? p._stSide : ((p.id & 1) ? -1 : 1)) : (lat >= 0 ? -1 : 1);
    if (Math.abs(lat) < 0.35 && (Math.abs(p.pos.z) > HW - 1.4 || Math.abs(p.pos.x) > HL - 1.4)) {
      const inw = (-nz * side) * (-p.pos.x) + (nx * side) * (-p.pos.z);
      if (inw < 0) side = -side;
    }
    p._stSide = side; p._stSideT = simTime;
    let w = clamp((rad + 0.28 - Math.abs(lat)) / Math.max(0.2, rad), 0, 1) * clamp(1 - ahead / (look + 0.25), 0.25, 1);
    if (onBall) w *= 0.40; // still steer off a full overlap, but allow a closeout
    const csP = Math.hypot(p.vel.x, p.vel.z);
    const boost = (!onBall && d < 1.35) ? (csP < 0.85 ? 1.75 : 1.42) : 1.12;
    sx += -nz * side * w * boost * want;
    sz += nx * side * w * boost * want;
  }
  _steerOut[0] = sx; _steerOut[1] = sz; return _steerOut;
}
function applyUnstuckSlides() {
  for (const p of players) {
    const s = p._unstuckSlide;
    if (!s || s.left <= 0) { if (s && s.left <= 0) p._unstuckSlide = null; continue; }
    const step = Math.min(0.045, s.left);
    const nx = p.pos.x + s.x * step, nz = p.pos.z + s.z * step;
    const xlim = HL - 0.4, zlim = HW - 0.4;
    // Never snap inward: only refuse a step that would go further out of the margin.
    if (!(Math.abs(nx) > xlim && Math.abs(nx) > Math.abs(p.pos.x))) p.pos.x = nx;
    if (!(Math.abs(nz) > zlim && Math.abs(nz) > Math.abs(p.pos.z))) p.pos.z = nz;
    s.left -= step;
  }
}
function collide() {
  const ITER = 6;
  const SKIN = 0.006;
  for (const p of players) p._colPen = 0;
  for (let it = 0; it < ITER; it++) {
  for (let i = 0; i < players.length; i++) for (let j = i + 1; j < players.length; j++) {
    const a = players[i], b = players[j];
    const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z, d = Math.sqrt(dx * dx + dz * dz) || 1e-6;
    if (d > 1.6) continue; // r1: nothing can touch past 1.6 m (cheap early-out; 6 passes x 45 pairs x 120 Hz)
    const solid = a.team !== b.team && (((a.screen || 0) > 0 || (b.screen || 0) > 0 || (a.boxOut || 0) > 0 || (b.boxOut || 0) > 0 || a.postUp || b.postUp));
    const mate = a.team === b.team;
    const shA = Math.max(a.radius, FEEL.bodyR) * FEEL.bodyK, shB = Math.max(b.radius, FEEL.bodyR) * FEEL.bodyK; // r1: was max(r,0.40)*1.16
    const R0 = shA + shB + SKIN;
    const unstick = (a._unstuckT || 0) > 0 || (b._unstuckT || 0) > 0;
    const R = (mate && !unstick) ? Math.max(R0, FEEL.mateGap) : R0; // r1: was 1.20
    if (d < R) {
      const nx = dx / d, nz = dz / d;
      const soft = mate && d >= (a.radius + b.radius + SKIN);
      // Continuous depenetration: solid screens/box-outs take a bigger correction so they don't tunnel.
      // Teammate space stays a gentle drift (never a snap).
      // hooper33: do not skip depenetration during _unstuckT. The orbit peel still
      // applies _unstuckSlide after collide; skipping here left official autoplay
      // overlap p95 at 0.3726 (gate 0.090) when several sideline peels fired together.
      const tunneled = !soft && a.prevPos && b.prevPos && Math.hypot(b.prevPos.x - a.prevPos.x, b.prevPos.z - a.prevPos.z) > R * 1.05 && d < R * 0.55;
      const penCap = soft ? 0.004 : (solid || tunneled ? 0.040 : 0.018);
      const pen = soft ? Math.min((R - d) * 0.28, penCap) : Math.min(R - d, penCap);
      let wa = 0.5, wb = 0.5;
      const fixed = q => q.state === 'dunk' || q.state === 'oop';
      if (fixed(a)) { wa = 0; wb = 1; } else if (fixed(b)) { wa = 1; wb = 0; }
      else if (soft && typeof isHumanUser === 'function' && isHumanUser(a)) { wa = 0.15; wb = 0.85; }
      else if (soft && typeof isHumanUser === 'function' && isHumanUser(b)) { wa = 0.85; wb = 0.15; }
      else {
        const ma = a.pd.bulk * a.H * (a.postUp ? 1.6 : 1) * (a.screen > 0 ? 3 : 1) * (a.y > 0.05 ? 5 : 1), mb = b.pd.bulk * b.H * (b.postUp ? 1.6 : 1) * (b.screen > 0 ? 3 : 1) * (b.y > 0.05 ? 5 : 1); // r1: airborne = heavy (no mid-air shove)
        wa = mb / (ma + mb); wb = 1 - wa;
      }
      // Keep the peeler's after-collide slide: push the other body, not the peeler.
      if (unstick && !solid && !fixed(a) && !fixed(b)) {
        const uA = (a._unstuckT || 0) > 0, uB = (b._unstuckT || 0) > 0;
        if (uA && !uB) { wa = 0; wb = 1; }
        else if (uB && !uA) { wa = 1; wb = 0; }
      }
      // Hard min-separation every frame; no user softening (that was letting capsules overlap).
      a.pos.x -= nx * pen * wa; a.pos.z -= nz * pen * wa;
      b.pos.x += nx * pen * wb; b.pos.z += nz * pen * wb;
      a._colPen = (a._colPen || 0) + pen * wa;
      b._colPen = (b._colPen || 0) + pen * wb;
      if (it === ITER - 1 && !soft && a.state !== 'stun' && b.state !== 'stun') {
        const rv = (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz;
        const tx = -nz, tz = nx;
        const rvt = (b.vel.x - a.vel.x) * tx + (b.vel.z - a.vel.z) * tz;
        if (rv < 0) {
          // Mass-weighted inelastic response: kill most of the closing speed, keep tangent, a small give — no hard bounce.
          const offBall = !a.hasBall && !b.hasBall && a.team !== b.team;
          let ck = solid ? 0.82 : 0.70;
          if (offBall && !solid) ck = (-rv) < 2.2 ? 0.55 : 0.68;
          const corr = rv * ck;
          a.vel.x += nx * corr * wa; a.vel.z += nz * corr * wa;
          b.vel.x -= nx * corr * wb; b.vel.z -= nz * corr * wb;
          if (!solid && Math.abs(rvt) < 1.5) {
            const s = (Math.abs(rvt) < 1e-3) ? ((a.id + b.id) & 1 ? 1 : -1) : Math.sign(rvt);
            const slip = 1.05 * (1 - Math.abs(rvt) / 1.5);
            a.vel.x += tx * s * slip * wa; a.vel.z += tz * s * slip * wa;
            b.vel.x -= tx * s * slip * wb; b.vel.z -= tz * s * slip * wb;
          }
        }
        if (a.team !== b.team && rv < -0.45) {
          const aBall = a.hasBall, bBall = b.hasBall;
          const driver = (aBall && !bBall) ? a : (bBall && !aBall) ? b : (Math.hypot(a.vel.x, a.vel.z) >= Math.hypot(b.vel.x, b.vel.z) ? a : b);
          const other = driver === a ? b : a;
          const hit = Math.min(1, (-rv) / 6);
          // Don't scale all speed — that was a hard stop. A brief bump is enough for contact feel.
          driver.bumpT = Math.max(driver.bumpT || 0, 0.10 + hit * 0.10);
          other.bumpT = Math.max(other.bumpT || 0, 0.06);
          if (hit > 0.55 && typeof startMissReact === 'function') startMissReact(other, 0.30);
        }
        const h = a.hasBall ? a : b.hasBall ? b : null;
        const def = h === a ? b : h === b ? a : null;
        if (h && def && def.team !== h.team && (h.bodyUpT || 0) <= 0) {
          const hx = HOOP[h.team].x - h.pos.x, hz = HOOP[h.team].z - h.pos.z;
          const inFront = ((def.pos.x - h.pos.x) * hx + (def.pos.z - h.pos.z) * hz) > 0;
          const planted = !!(def.intense || def.sliding || (def.poseT && def.poseT.def > 0.3) || def.y > 0.05 || Math.hypot(def.vel.x, def.vel.z) < 2.6);
          if (inFront && planted) {
            h.bodyUpT = 0.30;
            const press = 0.045 + def.r.def * 0.04 + ((def.pd.bulk || 1) - (h.pd.bulk || 1)) * 0.04;
            h.fatigue = Math.min(1, (h.fatigue || 0) + clamp(press, 0.03, 0.09));
            h.bumpT = Math.max(h.bumpT || 0, 0.22);
            def.bumpT = Math.max(def.bumpT || 0, 0.12);
            if (def.lockdown || def.ai && def.ai.def && def._man === h) {
              // hooper28 body-up: the driver loses speed and gets knocked off his line (sideways, away from the defender's chest)
              const k = def.lockdown ? 0.6 + (def.lockS || 0) * 0.6 : 0.35;
              const lx = -hz, lz = hx, Ll = Math.hypot(lx, lz) || 1, sgn = ((h.pos.x - def.pos.x) * lx + (h.pos.z - def.pos.z) * lz) >= 0 ? 1 : -1;
              pushImpulse(h, (lx / Ll) * sgn * 1.3 * k - h.vel.x * 0.35 * k, (lz / Ll) * sgn * 1.3 * k - h.vel.z * 0.35 * k, 0.16);
              h.bumpT = Math.max(h.bumpT, 0.22 + 0.14 * k);
            }
            const fumble = 0.018 * def.r.def * (h.fatigue || 0) * (1.15 - h.r.speed);
            if (h.fatigue > 0.58 && Math.random() < fumble) {
              ball.owner = null; ball.state = 'air'; ball.shot = null; ball.pass = null;
              ball.vel.set(def.pos.x - h.pos.x, 1.2, def.pos.z - h.pos.z).normalize().multiplyScalar(1.4);
              ball.vel.y = 1.2; ball.lastTeam = h.team;
              if (h.poseT) h.poseT.dribble = 0;
              callout('KNOCKED LOOSE!', '', 700);
            }
          }
        }
        if (typeof feelContactPair === 'function') feelContactPair(a, b, nx, nz, rv, rvt, solid);
        // hooper32 contact events (residual overlap is sampled after all iterations)
        const CX = game._cx || (game._cx = { overlap: [], tunnel: 0, bounce: 0, screenThrough: 0, n: 0 });
        if (METRICS && !soft && game.state === 'play') {
          CX.n++;
          if (tunneled) CX.tunnel++;
          const dvn = Math.abs((b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz - rv);
          if (dvn > 4.5) CX.bounce++;
          if (solid && (a.screen > 0 || b.screen > 0) && tunneled) CX.screenThrough++;
        }
      }
    }
  }
  } // end ITER
  if (typeof applyBoxOutSeals === 'function') applyBoxOutSeals();
  // hooper26: hard ground-speed cap after all contact impulses (slip/bump/seal) so nobody ever exceeds a sprint.
  for (const p of players) {
    if (p.state === 'dunk' || p.state === 'oop') continue;
    const v2 = p.vel.x * p.vel.x + p.vel.z * p.vel.z, cap = 9.4;
    if (v2 > cap * cap) { const k = cap / Math.sqrt(v2); p.vel.x *= k; p.vel.z *= k; }
  }
  for (const p of players) { p.pos.x = clamp(p.pos.x, -HL - 0.5, HL - 0.3 * 0 + 0.5); p.pos.z = clamp(p.pos.z, -HW - 0.5, HW + 0.5); if (p.hasBall) { p.pos.x = clamp(p.pos.x, -HL + 0.3, HL - 0.3); p.pos.z = clamp(p.pos.z, -HW + 0.3, HW - 0.3); } }
  if (METRICS && game.state === 'play') {
    const CX = game._cx || (game._cx = { overlap: [], tunnel: 0, bounce: 0, screenThrough: 0, n: 0 });
    for (let i = 0; i < players.length; i++) for (let j = i + 1; j < players.length; j++) {
      const a = players[i], b = players[j];
      if (a.team === b.team) continue;
      const shA = Math.max(a.radius, FEEL.bodyR) * FEEL.bodyK, shB = Math.max(b.radius, FEEL.bodyR) * FEEL.bodyK; // r1: was max(r,0.40)*1.16
      const R = shA + shB + 0.006;
      const d = Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
      if (d < R && CX.overlap.length < 80000) CX.overlap.push(R - d);
    }
  }
}

// r1: ball contact friction (hollow sphere, I = 2/3 m r²). n = unit contact normal pointing at the ball centre,
// vnIn = normal speed before the bounce (≤ 0). The tangential impulse removes contact-point slip, capped by Coulomb
// friction, and trades spin for speed the way a real ball does: backspin checks up off the floor and drops off the
// glass, topspin kicks forward. (v4a added spin with the wrong sign — a backspun miss shot forward on its bounce.)
const _bcN = V3(), _bcC = V3(), _bcP = V3();
function ballContactFriction(n, vnIn, mu) {
  // contact-point velocity: v + ω × (−r n)
  _bcC.copy(ball.spin).cross(_bcN.copy(n).multiplyScalar(-BALL_R)).add(ball.vel);
  _bcC.addScaledVector(n, -_bcC.dot(n)); // tangential slip
  const slip = _bcC.length(); if (slip < 1e-4) return;
  const maxP = mu * Math.abs(vnIn) * 1.8; // (1 + e) |vn|, e ≈ 0.8
  _bcP.copy(_bcC).multiplyScalar(-1 / 2.5); // impulse that stops the slip (effective mass 2/5 for a hollow sphere)
  const pl = _bcP.length(); if (pl > maxP) _bcP.multiplyScalar(maxP / pl);
  ball.vel.add(_bcP);
  // Δω = −(3 / 2r) (n × P)
  ball.spin.addScaledVector(_bcN.copy(n).cross(_bcP), -1.5 / BALL_R);
}
const _UP = V3(0, 1, 0);
function stepBall(dt) {
  ball.prev.copy(ball.pos);
  if (ball.restrictT > 0) { ball.restrictT -= dt; if (ball.restrictT <= 0) ball.restrict = -1; }
  const o = ball.owner;
  if (o) {
    if (o.move && o.move.type === 'nutmeg') { nutmegBall(o, dt); ball.vel.subVectors(ball.pos, ball.prev).divideScalar(dt); return; }
    if (o.state === 'shoot' && !o.sd.released) {
      const fin = o.sd && (o.sd.kind === 'layup' || o.sd.kind === 'floater');
      const isFT = o.sd && o.sd.kind === 'ft';
      // Layups / floaters / FTs: keep the ball in the shooting hand (two-hand only for the first half of a gather).
      const gatherT = (o.sd && o.sd.gather) || 0.24;
      const twoGather = (fin || isFT) && !!(o.sd && o.sd.twoHand) && (o.st < gatherT * 0.55);
      if ((fin || isFT) && !twoGather) {
        o.handPos(_v1, o.hand); o.fwd(_v3); _v1.addScaledVector(_v3, 0.04); _v1.y += 0.03;
        ball.pos.lerp(_v1, Math.min(1, dt * 28));
        if (ball.prev) ball.prev.copy(ball.pos);
      } else {
        // v3u: with the Rohr jump shot the shooting hand leads into the release (ball rides 70/30 toward it)
        const kS = o._bbShotOn ? 0.7 : 0.5, sh = o.hand < 0 ? o.bones.rHand : o.bones.lHand, gh = o.hand < 0 ? o.bones.lHand : o.bones.rHand;
        sh.getWorldPosition(_v1); gh.getWorldPosition(_v2); _v1.multiplyScalar(kS).addScaledVector(_v2, 1 - kS); o.fwd(_v3); _v1.addScaledVector(_v3, 0.05); _v1.y += 0.06; ball.pos.lerp(_v1, Math.min(1, dt * 30));
        if (ball.prev) ball.prev.copy(ball.pos);
      }
    }
    else if (o.state === 'dunk' || o.state === 'oop') { o.handPos(_v1, o.sd.twoHand ? o.hand : o.hand); _v1.y += 0.04;
      if (o.sd && o.sd.bb && o.sd.phase !== 'gather') { // v3y: carried ball sits in the palm (≈8 cm along the hand), blended in so it never pops
        const hb = o.hand < 0 ? o.bones.rHand : o.bones.lHand, m1 = hb && hb.children.find(c => /Middle1$/.test(c.name));
        if (m1) { m1.getWorldPosition(_v2); hb.getWorldPosition(_v3); _v2.sub(_v3); const L = _v2.length() || 1; _v2.multiplyScalar(0.085 / L);
          const kk = Math.min(1, (o.st - (o.sd.fly0 || 0)) / 0.18); _v1.y -= 0.04 * kk; _v1.addScaledVector(_v2, kk); _v1.y += 0.02 * kk; } }
      if (o.sd && o.sd.bb && o.sd.phase !== 'gather') { // v3y: the carried ball never intersects the rim ring (continuous push-out)
        for (let it = 0; it < 2; it++) { const c = rimClr(o.team, _v1, BALL_R, _v2); if (c < 0.012) _v1.addScaledVector(_v2, 0.012 - c); } }
      ball.pos.copy(_v1); }
    else dribbleBall(o, dt);
    // hooper26: held-ball continuity. Move starts/ends (legs, hesi, behind), dunk/shot gathers and re-grips used to
    // snap the ball 1–1.5 m in a frame. Cap its travel at 16 m/s (a hard dribble peaks ~12); it catches up in a few frames.
    {
      const dx = ball.pos.x - ball.prev.x, dy = ball.pos.y - ball.prev.y, dz = ball.pos.z - ball.prev.z, dl = Math.hypot(dx, dy, dz);
      const mx = ((o.catchT || 0) > 0 ? 22 : 16) * dt;
      if (dl > mx && dl < 6) { const k = mx / dl; ball.pos.set(ball.prev.x + dx * k, ball.prev.y + dy * k, ball.prev.z + dz * k); }
    }
    ball.vel.subVectors(ball.pos, ball.prev).divideScalar(dt);
    return;
  }
  const sub = 2, h = dt / sub;
  for (let s = 0; s < sub; s++) {
    const py = ball.pos.y;
    if (ball._slam && !ball.owner) { // v3x: scripted slam — C1 cubic Hermite from the hand's release state through the cylinder
      const S = ball._slam; S.t = Math.min(S.T, S.t + h); const t = S.t / S.T, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      // horizontal reaches the rim centre in the first half (ease-out, starting from the hand's velocity), the vertical
      // whip uses the whole window → the rim-plane crossing is always near the centre of the cylinder
      const Th = S.T * 0.72, th = Math.min(1, S.t / Th), u2 = th * th, u3 = u2 * th;
      const g00 = 2 * u3 - 3 * u2 + 1, g10 = u3 - 2 * u2 + th, g01 = -2 * u3 + 3 * u2;
      let nx = g00 * S.p0.x + g10 * Th * S.v0.x + g01 * S.p1.x;
      { const bl = BOARD_X - 0.014 - BALL_R - 0.004; if (S.p1.x > 0) nx = Math.min(nx, bl); else nx = Math.max(nx, -bl); } // v3y: never through the glass
      const ny = h00 * S.p0.y + h10 * S.T * S.v0.y + h01 * S.p1.y + h11 * S.T * S.v1.y;
      const nz = g00 * S.p0.z + g10 * Th * S.v0.z + g01 * S.p1.z;
      ball.vel.set((nx - ball.pos.x) / h, (ny - ball.pos.y) / h, (nz - ball.pos.z) / h); ball.pos.set(nx, ny, nz);
      if (S.t >= S.T) { ball.vel.set(0, S.v1.y, 0); ball._slam = null; }
    } else {
    ball.vel.y -= G * h;
    _v1.crossVectors(ball.spin, ball.vel).multiplyScalar(0.006 * h);
    ball.vel.add(_v1);
    ball.pos.addScaledVector(ball.vel, h);
    for (let k = 0; k < 2; k++) rimCollide(k);
    // v3x: net drag — a ball dropping through the cords loses a little speed (it visibly slows in the net, then falls out)
    for (let k = 0; k < 2; k++) { const c = HOOP[k], hr = Math.hypot(ball.pos.x - c.x, ball.pos.z - c.z);
      if (ball.pos.y < RIM_Y - 0.02 && ball.pos.y > RIM_Y - 0.62 && hr < RIM_R && ball.vel.y < 0) { const f = Math.exp(-3.2 * h); ball.vel.x *= f; ball.vel.z *= f; ball.vel.y *= Math.exp(-1.6 * h); } }
    }
    for (let k = 0; k < 2; k++) {
      const c = HOOP[k];
      if (py >= RIM_Y && ball.pos.y < RIM_Y && ball.vel.y < 0 && Math.hypot(ball.pos.x - c.x, ball.pos.z - c.z) < RIM_R - BALL_R * 0.88) {
        // Honor the make roll for CPU shots so efficiency tracks shotChance. The human user still keeps lucky drops.
        if (ball.shot && ball.shot.make === false && !(ball.shot.shooter && typeof isHumanUser === 'function' && isHumanUser(ball.shot.shooter))) {
          const dx = ball.pos.x - c.x, dz = ball.pos.z - c.z, hd = Math.hypot(dx, dz) || 1e-4;
          ball.vel.x += (dx / hd) * 2.2; ball.vel.z += (dz / hd) * 2.2;
          ball.vel.y = Math.abs(ball.vel.y) * 0.35;
          // r1: sound + rim/net motion so the rejected make reads as an in-and-out (it used to pop out of the cylinder silently)
          if (!ball.shot.rim || !ball.shot._ioN) { AU.sfx('rim', 0.6); if (typeof rimFlex === 'function') rimFlex(k, 0.35); netKick(k, 0.5); }
          ball.shot._ioN = (ball.shot._ioN || 0) + 1;
          ball.shot.rim = true;
        } else scored(k);
      }
    }
    if (ball.pos.y < BALL_R) {
      ball.pos.y = BALL_R;
      if (ball.vel.y < -0.5) { AU.sfx('bounce', clamp(-ball.vel.y / 6, 0.15, 1)); ball.groundHits++; }
      const vn0 = Math.min(0, ball.vel.y);
      ball.vel.y = Math.abs(ball.vel.y) < 0.55 ? 0 : -ball.vel.y * 0.81;
      ballContactFriction(_UP, vn0, 0.55); // r1: was vel += spin * 0.12 with the sign flipped
      if (ball.shot) ball.shot.ground = true;
    }
    if (ball.pos.y <= BALL_R + 0.001) {
      ball.vel.x *= 1 - 0.8 * h; ball.vel.z *= 1 - 0.8 * h;
      // r1: rolling — spin settles onto the rolling rate (it used to keep its flight spin: a rolling ball spun backwards)
      const k = 1 - Math.exp(-12 * h); ball.spin.x += (ball.vel.z / BALL_R - ball.spin.x) * k; ball.spin.z += (-ball.vel.x / BALL_R - ball.spin.z) * k; ball.spin.y *= 1 - k;
    }
  }
  if (ball.shot) ball.shot.t += dt;
  if (ball.pass) {
    // v2o: inbound passes are thrown to a moving cutter; a gentle in-flight correction (≤6 m/s² sideways) keeps the ball on
    // the receiver's chest if he gets bumped off his line, so throw-ins are caught clean instead of rolling loose.
    { const pa = ball.pass, r = pa.to;
      if (pa.inbound && r && !ball.owner && pa.t < (pa.T || 0.6) + 0.25) {
        const rem = Math.max(0.12, (pa.T || 0.6) - pa.t), a = 6 * dt;
        const ex = r.pos.x + r.vel.x * rem - (ball.pos.x + ball.vel.x * rem), ez = r.pos.z + r.vel.z * rem - (ball.pos.z + ball.vel.z * rem);
        ball.vel.x += clamp(ex / rem, -a, a); ball.vel.z += clamp(ez / rem, -a, a);
      } }
    ball.pass.t += dt;
    // v2l: a pass that missed its man used to stay "in flight" forever: the passing team never chased it (aiThink skips a
    // ball passed to a teammate) and only the defense could pick it up. After the window it becomes a plain loose ball.
    const pa = ball.pass;
    if (!ball.owner && !pa.lob && pa.t > (pa.T || 0.6) + (pa.inbound ? 1.2 : 0.55)) ball.pass = null;
  }
  ball.spin.multiplyScalar(1 - 0.4 * dt);
  // blocks — timing window around the release (early jumps whiff more, late can tip)
  if (ball.shot && !ball.shot.blocked && ball.shot.kind !== 'dunk' && ball.shot.t < 0.55) {
    for (const d of teamOf(opp(ball.shot.team))) {
      if (d.stun > 0) continue;
      const jumping = d.y > 0.12 || (d.poseT && d.poseT.block > 0.3);
      if (!jumping) continue;
      d.bones.rHand.getWorldPosition(_v1); d.bones.lHand.getWorldPosition(_v2);
      const reach = 0.48 + d.r.def * 0.16;
      const hd = Math.min(_v1.distanceTo(ball.pos), _v2.distanceTo(ball.pos));
      if (hd > reach) continue;
      const tRel = ball.shot.t;
      if (typeof maybeBlockFoul === 'function' && maybeBlockFoul(d, ball.shot.shooter, hd, reach, tRel)) break;
      let ch = tRel < 0.07 ? 0.12 + d.r.def * 0.1 : tRel < 0.28 ? 0.55 + d.r.def * 0.35 : 0.22 + d.r.def * 0.2;
      ch *= clamp(1.15 - hd / reach, 0.2, 1);
      if (Math.random() < ch) {
        if (tRel > 0.3 && Math.random() < 0.45) {
          ball.vel.x += rand(-2.2, 2.2); ball.vel.z += rand(-2.2, 2.2); ball.vel.y *= 0.75;
          if (ball.shot) ball.shot.make = false;
          AU.sfx('board', 0.4);
        } else { doBlock(d, ball.shot.shooter); break; }
      }
    }
  }
  // pickups
  for (const p of players) {
    if (p.stun > 0 || p.state === 'shoot' || p.state === 'dunk' || p.state === 'stun') continue;
    if (p.state === 'oop' && !(ball.pass && ball.pass.to === p)) continue;
    if (ball.restrict === p.team) continue;
    let hd = Math.hypot(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
    if (typeof pickupBias === 'function') hd = pickupBias(p, hd);
    // v2: the intended receiver of an inbound pass has a bigger catch radius (clean catch, no rolling ball)
    const ibRecv = !!(ball.pass && ball.pass.inbound && ball.pass.to === p);
    const looseGrab = !ball.pass && (!ball.shot || ball.shot.rim || ball.shot.ground) && ball.pos.y < p.H * 1.15 ? 0.22 : 0; // v2p: scoop a bouncing loose ball
    if (hd > (ibRecv ? 1.4 : 0.62 + p.radius * 0.4 + looseGrab)) continue; // v2o: reach for it (giveBall lerps 'pass' catches up to 1.8 m, no chest-snap)
    const top = p.y + p.H * 1.3, bot = p.y + 0.02;
    if (ball.pos.y > top || ball.pos.y < bot) continue;
    const sh = ball.shot;
    if (sh && !sh.rim && !sh.ground) {
      const dh = Math.hypot(ball.pos.x - HOOP[sh.hoop].x, ball.pos.z - HOOP[sh.hoop].z);
      // Keep in-flight jumpers live until they reach the rim area or drop as a brick.
      // The old 0.25s + descending rule let anyone snatch a mid/three mid-arc, so make=true shots never rimmed.
      if (dh > 1.8 && ball.pos.y > 1.65) continue;
      if (ball.vel.y > 0 || (dh < 2.5 && ball.pos.y > RIM_Y - 0.4) || (sh.t < 0.25)) continue;
    }
    if (sh && sh.rim && ball.pos.y > RIM_Y - 0.15 && Math.hypot(ball.pos.x - HOOP[sh.hoop].x, ball.pos.z - HOOP[sh.hoop].z) < RIM_R + 0.15) continue;
    const pa = ball.pass;
    if (pa) {
      if (pa.from === p && pa.t < 0.35) continue;
      if (p.team !== pa.from.team) {
        if (pa.inbound) continue; // hooper26: no pick-offs on the throw-in (v2l: a missed inbound goes live once ball.pass clears at T+1.2 s)
        if (pa.checked.has(p.id)) continue; pa.checked.add(p.id);
        if (pa.lob || Math.random() > 0.1 + p.r.def * 0.22) continue;
        callout('PICKED OFF!', lastName(p)); p.stats.stl++; AU.sfx('steal'); giveBall(p, 'steal'); return;
      }
      if (pa.lob && pa.to === p) { catchOop(p); return; }
      if (pa.to === p || pa.t > 0.4) { if (pa.from !== p && p.team === pa.from.team) { p.lastPassFrom = pa.from; p.lastPassAt = simTime; } giveBall(p, 'pass'); return; }
      continue;
    }
    giveBall(p, ball.shot || ball.groundHits === 0 ? 'rebound' : 'loose'); return;
  }
  // concluded missed free throw (no score): last shot goes live, earlier shots reset
  if (game.ft && game.ft.active && ball.shot && ball.shot.kind === 'ft' && !ball.shot.make && (ball.shot.rim || ball.shot.ground) && ball.pos.y < RIM_Y - 0.2 && !ball.owner) {
    if (typeof onFTMiss === 'function') onFTMiss(ball.shot.shooter);
  }
  // out of bounds: live until the ball lands past the line (NBA), but never let it escape the arena
  let pastLine = Math.abs(ball.pos.x) > HL + 0.08 || Math.abs(ball.pos.z) > HW + 0.08;
  // hooper26: an inbound pass STARTS out of bounds at hand height (<1.4 m), so the OOB rule fired on its first step and
  // handed the ball to the other team, who then did the same: the inbound ping-pong David saw. Ignore OOB until the
  // throw-in has crossed into the court (or 2 s pass).
  if (ball.ibFlight) {
    if (!pastLine || ball.owner || (simTime - ball.ibFlight) > 2.0) ball.ibFlight = 0;
    pastLine = false;
  }
  const landed = ball.pos.y < 1.4;
  const escaped = Math.abs(ball.pos.x) > HL + 8 || Math.abs(ball.pos.z) > HW + 8 || ball.pos.y < -0.5 || ball.pos.y > 12;
  if ((pastLine && landed) || escaped) {
    if (game.state === 'ft' || game.state === 'inbound' || game._queuedInbound) {
      // v3c: a ball that is just out (bounced past the line while the inbound is being set) stops where it is; only a
      // ball that escaped the arena is brought back (the snap back in-bounds read as a 1.4 m ball teleport).
      if (escaped) ball.pos.set(clamp(ball.pos.x, -HL + 0.5, HL - 0.5), Math.max(BALL_R, ball.pos.y), clamp(ball.pos.z, -HW + 0.5, HW - 0.5));
      ball.vel.x = 0; ball.vel.z = 0; if (escaped) ball.vel.y = 0;
    } else if (typeof concludeMissedShot === 'function' && game.pendingFoul && game.pendingFoul.shooting) {
      concludeMissedShot();
    } else {
      const t = ball.restrict >= 0 ? opp(ball.restrict) : opp(ball.lastTeam);
      const near = { x: ball.pos.x, z: ball.pos.z };
      if (typeof queueInbound === 'function') queueInbound(t, 'sideline', { near });
      else {
        const list = teamOf(t).filter(q => q.state === 'move').sort((a, b) => dist2(a.pos, ball.pos) - dist2(b.pos, ball.pos));
        if (list[0]) { list[0].pos.x = clamp(ball.pos.x, -HL + 0.6, HL - 0.6); list[0].pos.z = clamp(ball.pos.z, -HW + 0.6, HW - 0.6); giveBall(list[0], 'inbound'); }
        else { ball.pos.set(0, 1.2, 0); ball.vel.set(0, 0, 0); }
      }
    }
  }
}
function rimCollide(k) {
  if (ball._slamThru) { if (ball.pos.y < RIM_Y - 0.15) ball._slamThru = false; else return; }
  const c = HOOP[k], R = RIM_R, rr = BALL_R + 0.016;
  let dx = ball.pos.x - c.x, dz = ball.pos.z - c.z, hd = Math.hypot(dx, dz); if (hd < 1e-4) { dx = 1e-4; dz = 0; hd = 1e-4; }
  if (Math.abs(ball.pos.y - c.y) < 0.32 && hd < R + 0.32) {
    _v1.set(c.x + dx / hd * R, c.y, c.z + dz / hd * R); _v2.subVectors(ball.pos, _v1); const dl = _v2.length();
    if (dl < rr) {
      _v2.divideScalar(dl || 1e-6); ball.pos.copy(_v1).addScaledVector(_v2, rr);
      const vn = ball.vel.dot(_v2);
      if (vn < 0) {
        const spinAmt = Math.hypot(ball.spin.x || 0, ball.spin.z || 0);
        const spinLoss = 0.06 * clamp(spinAmt / 18, 0, 1);
        const hard = (-vn) > 3.2;
        ball.vel.addScaledVector(_v2, -(1 + (hard ? 0.58 : 0.28)) * vn); ball.vel.multiplyScalar((hard ? 0.82 : 0.90) - spinLoss);
        ballContactFriction(_v2, vn, 0.35); // r1: was spin += n × vn * 0.4 (no slip model)
        ball.vel.y -= Math.min(1.2, Math.max(0, ball.spin.length() * 0.02));
        if (ball.shot && ball.shot.make && hd < R + 0.04) {
          ball.vel.x -= (dx / hd) * 1.15; ball.vel.z -= (dz / hd) * 1.15;
          ball.vel.y = Math.min(ball.vel.y, -0.7);
        }
        AU.sfx('rim', clamp(-vn / 4, 0.2, 1)); netKick(k, hard ? 0.85 : 0.28);
        if (typeof rimFlex === 'function') rimFlex(k, clamp(-vn / 8, 0.15, 0.75));
        if (ball.shot) ball.shot.rim = true;
      }
    }
  }
  // backboard (front face)
  const s = Math.sign(c.x), fx = s * (BOARD_X - 0.015 - BALL_R);
  if (Math.abs(ball.pos.z) < 0.915 + BALL_R * 0.5 && ball.pos.y > 2.9 - BALL_R && ball.pos.y < 3.97 + BALL_R && s * ball.pos.x > s * fx && s * ball.pos.x < s * fx + 0.3) {
    ball.pos.x = fx;
    if (s * ball.vel.x > 0) {
      const vnB = -Math.abs(ball.vel.x);
      ball.vel.x *= -0.64;
      _v3.set(-s, 0, 0); ballContactFriction(_v3, vnB, 0.30); // r1: glass friction (backspin drops, was vel.y *= 0.9 + ad-hoc spin)
      AU.sfx('board', 0.7);
      if (typeof rimFlex === 'function') rimFlex(k, 0.12);
      if (typeof boardShake === 'function') boardShake(k, clamp(Math.abs(ball.vel.x) / 6, 0.25, 0.8));
      if (ball.shot) {
        if (ball.shot.bank && !ball.shot.rim) {
          // Physical bounce off the glass, then a modest redirect toward the hoop on a make.
          // r1: ball.vel is already the bounce off the glass. v4a reflected it a second time here, so missed banks flew back
          // INTO the board and hit it twice (two board sounds, dead drop).
          const incoming = ball.vel.clone();
          if (ball.shot.make) {
            const toRim = V3(c.x - ball.pos.x, c.y - 0.02 - ball.pos.y, c.z - ball.pos.z);
            const T = 0.22;
            launchVel(_v3, ball.pos, V3(c.x, c.y - 0.02, c.z), T);
            if (s * _v3.x > 0) _v3.x = -Math.abs(_v3.x);
            ball.vel.lerpVectors(incoming, _v3, 0.72);
          } else {
            ball.vel.copy(incoming);
            ball.vel.z += (Math.random() < 0.5 ? -1 : 1) * rand(0.4, 1.4);
            ball.vel.y += rand(-0.4, 0.8);
          }
        }
        ball.shot.rim = true;
      }
    }
  }
  // net drag
  if (ball.pos.y < RIM_Y && ball.pos.y > RIM_Y - 0.5 && hd < RIM_R) { ball.vel.x *= 0.985; ball.vel.z *= 0.985; ball.vel.x -= dx * 0.6; ball.vel.z -= dz * 0.6; }
}
function doBlock(d, shooter) {
  const H = HOOP[shooter.team];
  // hooper28: deflection follows the blocking hand. Swat = driven down/out away from the rim (it bounces once);
  // chase-down = pinned up toward the glass and drops near the rim. No on-screen text (David 22:37).
  d.bones.rHand.getWorldPosition(_v1); d.bones.lHand.getWorldPosition(_v2);
  const hand = _v1.distanceToSquared(ball.pos) < _v2.distanceToSquared(ball.pos) ? _v1 : _v2;
  const away = V3(ball.pos.x - H.x, 0, ball.pos.z - H.z); if (away.lengthSq() < 1e-4) away.set(-Math.sign(H.x || 1), 0, 0); away.normalize();
  const push = V3(ball.pos.x - d.pos.x, 0, ball.pos.z - d.pos.z); if (push.lengthSq() < 1e-4) push.copy(away); push.normalize();
  ball.owner = null; ball.state = 'air';
  if (d.blockKind === 'chase') {
    const toH = V3(H.x - ball.pos.x, 0, H.z - ball.pos.z); const L = Math.max(0.3, toH.length()); toH.multiplyScalar(1 / L);
    ball.vel.set(toH.x * Math.min(3.2, L * 1.6) + d.vel.x * 0.25, rand(1.6, 2.8), toH.z * Math.min(3.2, L * 1.6) + d.vel.z * 0.25);
    ball.spin.set(rand(-6, 6), rand(-3, 3), rand(-6, 6));
  } else {
    const dir = V3().addScaledVector(away, 0.6).addScaledVector(push, 0.4); dir.y = 0; dir.normalize();
    const sp = rand(4.8, 7.6) * (0.85 + d.r.def * 0.25);
    ball.vel.set(dir.x * sp + rand(-0.8, 0.8), rand(-2.6, 0.6) + (hand.y < ball.pos.y ? 1.2 : 0), dir.z * sp + rand(-0.8, 0.8));
    ball.spin.set(-dir.z * 14, rand(-4, 4), dir.x * 14);
  }
  if (ball.shot) { ball.shot.blocked = true; ball.shot.make = false; if (ball.shot.shooter) noteMiss(ball.shot.shooter); }
  ball.shot = null; ball.lastTeam = d.team; d.stats.blk++;
  d.blockHitT = 0.25;
  AU.sfx('slam', 0.5); game.shake = 0.2; game.hype = Math.min(1, game.hype + 0.6);
  if (typeof AU.crowdBurst === 'function') AU.crowdBurst(0.9, d.team);
  if (shooter.state === 'shoot') shooter.sd.released = true;
  if (window.__rr) (window.__rr.blockLog || (window.__rr.blockLog = [])).push({ t: +simTime.toFixed(2), by: d.id, kind: d.blockKind || 'swat', v: [+ball.vel.x.toFixed(2), +ball.vel.y.toFixed(2), +ball.vel.z.toFixed(2)] });
}
function catchOop(p) {
  if (ball.pass && ball.pass.from) { p.lastPassFrom = ball.pass.from; p.lastPassAt = simTime; }
  ball.owner = p; ball.state = 'held'; ball.pass = null; ball.lastTeam = p.team;
  p.state = 'dunk'; p.st = 0; p.sd = { phase: 'catch', st0: 0, twoHand: true };
  ball.shot = { shooter: p, team: p.team, pts: 2, kind: 'oop', t: 0, rim: false, make: true, hoop: p.team };
  callout('ALLEY-OOP!', lastName(p));
}
function scored(k) {
  const team = k, sh = ball.shot;
  // Free throw make: 1 point, stay in the FT state until the set is over.
  if (game.ft && game.ft.active && sh && sh.kind === 'ft') {
    game.score[team] += 1;
    const ftShooter = sh.shooter || game.ft.shooter;
    if (ftShooter) ftShooter.stats.pts += 1;
    if (window.__rr && window.__rr.events) window.__rr.events.push({ t: +simTime.toFixed(1), team, pts: 1, kind: 'ft', by: ftShooter ? ftShooter.pd.name : null });
    netKick(k, 1.25); game.hype = Math.min(1, game.hype + 0.16);
    AU.sfx('swish'); flashMake(true);
    if (typeof AU.crowdBurst === 'function') AU.crowdBurst(0.28, team);
    updateScoreHUD();
    if (typeof onFTScored === 'function') onFTScored(ftShooter);
    if (game.sudden) endGame();
    return;
  }
  let shooter = sh && sh.team === team ? sh.shooter : null;
  if (!shooter) {
    const touch = ball.lastTouch;
    if (touch && touch.team === team) shooter = touch;
    else {
      const near = teamOf(team).slice().sort((a, b) => dist2(a.pos, ball.pos) - dist2(b.pos, ball.pos));
      shooter = near[0] || null;
    }
  }
  const pts = sh ? sh.pts : 2;
  game._lastMadeTeam = team; game._lastMadeT = simTime;
  game.score[team] += pts; (window.__rr && window.__rr.events.push({ t: +simTime.toFixed(1), team, pts, kind: sh ? sh.kind : 'tip', by: shooter ? shooter.pd.name : null }));
  const andOnePending = !!(game.pendingFoul && game.pendingFoul.shooting && shooter && game.pendingFoul.off === shooter);
  ball.shot = null; ball.pass = null;
  ball.restrict = team; ball.restrictT = 0.4; game.poss = opp(team); game.possT = 0; game.shotClock = 24; ball.lastTeam = team;
  // hooper36: a clean swish snaps the net harder (whip); rim-in makes ripple less. Visual only.
  netKick(k, sh && (sh.kind === 'dunk' || sh.kind === 'oop') ? 3 : (sh && sh.rim ? 0.90 : 2.05));
  const kind0 = sh ? sh.kind : 'tip';
  game.hype = Math.min(1, game.hype + (typeof scoreHype === 'function' ? scoreHype(pts, kind0) : ((kind0 === 'dunk' || pts === 3) ? 0.50 : 0.26)));
  if (sh && !sh.rim && sh.kind !== 'dunk' && sh.kind !== 'oop') AU.sfx('swish');
  if (sh && sh.kind !== 'dunk' && sh.kind !== 'oop') flashMake(true);
  if (typeof AU.crowdBurst === 'function') AU.crowdBurst(typeof scoreCrowdBurst === 'function' ? scoreCrowdBurst(pts, kind0) : ((kind0 === 'dunk' || pts === 3) ? 0.95 : 0.42), team);
  if (shooter) {
    shooter.stats.pts += pts;
    if (shooter.lastPassFrom && simTime - shooter.lastPassAt < 3.5) shooter.lastPassFrom.stats.ast++;
    shooter.lastPassFrom = null;
    // Fire ends when the other team scores (any basket).
    for (const q of teamOf(opp(team))) {
      q.streak = 0; q.threeStreak = 0;
      if (q.onFire) extinguishFire(q);
    }
    shooter.streak = (shooter.streak || 0) + 1;
    if (pts === 3) shooter.threeStreak = (shooter.threeStreak || 0) + 1;
    else shooter.threeStreak = 0;
    // Only spoken line in the game: same player makes 3 shots in a row.
    if (!shooter.onFire && (shooter.streak || 0) >= 3) igniteFire(shooter); // hooper28: any 3 straight makes (David 22:38)
    const kind = sh ? sh.kind : 'tip';
    if (kind === 'dunk' || kind === 'oop') {
      callout(kind === 'oop' ? 'ALLEY-OOP!' : 'SLAM!', lastName(shooter), 1100);
      pulseLights(1);
      if (typeof maybeStartDunkReplay === 'function') maybeStartDunkReplay(shooter);
    } else if (pts === 3) {
      callout('FROM DOWNTOWN!', lastName(shooter) + ' · 3 PTS', 1300);
      pulseLights(0.85);
    } else {
      callout(`${pts}!`, lastName(shooter), 900);
    }
    if (shooter.onFire) { fireBurst(HOOP[k], 90); if (typeof heatRim === 'function') heatRim(k, 1); }
    else if (typeof heatRim === 'function') heatRim(k, pts === 3 || kind === 'dunk' ? 0.45 : 0.28);
    const winner = typeof isWinnerBasket === 'function' && isWinnerBasket(team);
    if (typeof reactToScore === 'function') reactToScore(shooter, pts, kind, { andOne: andOnePending, winner });
    // hooper36: big plays (dunk, and-one, clutch three) — crowd swell + crowd motion (hype) + a light broadcast shake.
    // No on-screen text (only the 'He's on fire!' line is spoken).
    { const clutch = pts === 3 && game.quarter >= 4 && (game.clock || 99) < 60 && Math.abs(game.score[0] - game.score[1]) <= 6;
      if (kind === 'dunk' || kind === 'oop' || andOnePending || clutch || winner) {
        game.hype = Math.min(1, game.hype + 0.25);
        if (typeof AU.crowdBurst === 'function') AU.crowdBurst(1.1, team);
        game.shake = Math.max(game.shake || 0, kind === 'dunk' || kind === 'oop' ? 0.35 : 0.16);
      } }
    if (winner && typeof maybeStartDunkReplay === 'function') maybeStartDunkReplay(shooter);
  }
  if (typeof pushPbp === 'function') pushPbp(typeof pbpScoreLine === 'function' ? pbpScoreLine(shooter, pts, sh ? sh.kind : 'tip', andOnePending) : (pts + '!'), pts === 3 || (sh && (sh.kind === 'dunk' || sh.kind === 'oop')) ? 1 : 0.75);
  if (typeof noteLeadChange === 'function') noteLeadChange(team, pts);
  updateScoreHUD();
  if (game.sudden) { endGame(); return; }
  if (andOnePending && typeof resolvePendingFoul === 'function') {
    if (typeof maybeStartDunkReplay === 'function' && sh && (sh.kind === 'dunk' || sh.kind === 'oop')) maybeStartDunkReplay(shooter);
    resolvePendingFoul(true);
  } else if (typeof queueInbound === 'function') {
    queueInbound(opp(team), 'baseline', { hoop: k, afterMake: true });
  }
}

// ------------------------------------------------------------------ dribbling
const _dbA = V3(), _dbB = V3(), _dbM = V3();
let dribLead = 0;
function dribbleBall(o, dt) {
  o.fwd(_f); _r.set(-_f.z, 0, _f.x).negate();
  const sp = Math.hypot(o.vel.x, o.vel.z), m = o.move;
  const handAt = (side, out) => { o.handPos(out, side); out.y -= 0.035; return out; };
  if ((o.catchT || 0) > 0) {
    o.catchT = Math.max(0, o.catchT - dt);
    const dur = o.catchDur || 0.16;
    const u = clamp(1 - o.catchT / dur, 0, 1);
    const e = u * (1 + u - u * u); // v3p: Hermite (start slope 1, end slope 0) — the ball keeps moving into the catch and settles in the hand (smoothstep stopped it dead first); peak speed 1.33·d/dur < smoothstep's 1.5
    handAt(o.hand, _dbA);
    if (o.catchFrom) ball.pos.lerpVectors(o.catchFrom, _dbA, e);
    else ball.pos.copy(_dbA);
    return;
  }
  const render = dt === 0; // hooper28: render-time re-solve from the current pose (no state advance, no sfx)
  if (m && m.type !== 'hesi' && m.type !== 'stepback' && m.type !== 'pace') {
    const u = clamp(m.t / m.D, 0, 1);
    if (!render) o._dbHadMv = true;
    const A = handAt(m.from, _dbA), B = m.type === 'spin' ? A : handAt(m.to, _dbB), F = _dbM;
    // hooper28: one continuous path hand -> (floor) -> other hand. The ball accelerates into the floor and
    // decelerates into the receiving hand (V-bounce), no piecewise copy/lerp seams, so it never jumps between hands.
    const s0 = 0.10, s1 = m.type === 'crossover' ? 0.64 : 0.86;
    if (m.fromRel && u < s0) {
      const e0 = clamp(u / s0, 0, 1); const sm = e0 * e0 * (3 - 2 * e0);
      _v3.set(o.pos.x + m.fromRel.x, m.fromRel.y, o.pos.z + m.fromRel.z);
      ball.pos.lerpVectors(_v3, A, sm);
      return;
    }
    if (m.type === 'spin') { ball.pos.copy(A); return; } // v3p: spin blends in from fromRel like the other moves (was a hard hand snap)
    const s = clamp((u - s0) / (s1 - s0), 0, 1);
    if (m.type === 'behind') {
      // wrap behind the hips: quadratic Bezier through F (no bounce)
      F.set(o.pos.x, 0.62 * o.scale, o.pos.z).addScaledVector(_f, -0.34).addScaledVector(o.vel, 0.05);
      const e = s * s * s * (s * (s * 6 - 15) + 10);
      const cx = 2 * F.x - (A.x + B.x) / 2, cy = 2 * F.y - (A.y + B.y) / 2, cz = 2 * F.z - (A.z + B.z) / 2;
      const a = (1 - e) * (1 - e), b = 2 * (1 - e) * e, c = e * e;
      ball.pos.set(a * A.x + b * cx + c * B.x, a * A.y + b * cy + c * B.y, a * A.z + b * cz + c * B.z);
      return;
    }
    if (m.type === 'crossover') F.set(o.pos.x, BALL_R, o.pos.z).addScaledVector(_f, 0.30 + sp * 0.03).addScaledVector(o.vel, 0.07);
    else F.set(o.pos.x, BALL_R, o.pos.z).addScaledVector(_f, 0.10).addScaledVector(o.vel, 0.06); // legs
    if (s < 0.5) { const k = Math.pow(s * 2, 1.55); ball.pos.lerpVectors(A, F, k); }
    else { const k = 1 - Math.pow(1 - (s - 0.5) * 2, 1.55); ball.pos.lerpVectors(F, B, k); }
    if (!render && !m.bounced && s >= 0.5) { m.bounced = true; AU.sfx('dribble'); }
    return;
  }
  // Base cadence 1.4-1.85 bounces/s; while moving, the dribble phase-locks to the stride (one bounce per stride
  // cycle, floor contact on a foot strike) so the bounce reads as part of the run instead of a separate metronome.
  const sprinting = !!(o.intent && o.intent.turbo && o.turbo > 0.02) || o.onFire;
  let rate = clamp(1.40 + (sprinting ? 0.35 : 0) + sp * 0.03, 1.35, 1.85);
  if (!render) {
    const sPh = typeof locoStridePhase === 'function' ? locoStridePhase(o) : 0;
    if (o._sPh == null) o._sPh = sPh;
    let dP = sPh - o._sPh; if (dP < -0.5) dP += 1; if (dP > 0.5) dP -= 1; o._sPh = sPh;
    o._sRate = damp(o._sRate == null ? rate : o._sRate, clamp(dP / dt, 0, 3), 3, dt);
    const lock = clamp((sp - 1.0) / 1.5, 0, 1) * (o.planted ? 0.5 : 1);
    if (lock > 0.01 && o._sRate > 0.9) {
      let e = (sPh + 0.5) - (o.dribT % 1); e -= Math.round(e);
      rate = lerp(rate, clamp(o._sRate, 1.2, 2.3), lock) + clamp(e * 2.5, -0.45, 0.45) * lock;
    }
    o._dRate = rate;
  } else if (o._dRate) rate = o._dRate;
  // v3p: a crossover/legs/behind/spin ends with the ball in the receiving hand → resume the dribble at mid-hold so the
  // ball doesn't reappear mid-bounce (afterMove pop).
  if (!render) { if (o._dbHadMv && o.dribT != null) o.dribT = Math.floor(o.dribT) + 1; o._dbHadMv = false; }
  const prev = o.dribT % 1;
  if (!render) o.dribT += dt * rate;
  let ph = (o.dribT + (render ? dribLead * rate : 0)) % 1; if (ph < 0) ph += 1;
  if (!render && prev < 0.5 && ph >= 0.5) AU.sfx('dribble', 0.65 + clamp(sp / 8, 0, 0.25));
  handAt(o.hand, _v1);
  const sideOff = (o.hand < 0 ? 0.28 : -0.28) * o.scale;
  // sprint-dribble: the ball is pushed out ahead of the body
  const push = sprinting ? 0.22 + sp * 0.075 : 0.2 + sp * 0.045;
  _v2.set(o.pos.x, BALL_R, o.pos.z).addScaledVector(_r, sideOff * (sprinting ? 0.8 : 1)).addScaledVector(_f, push).addScaledVector(o.vel, 0.05);
  const leave = clamp(0.25 * rate, 0.35, 0.55); // fraction of the cycle the ball is in the air (~0.25s)
  const hold = (1 - leave) / 2;
  const held = ph < hold || ph > 1 - hold;
  if (held) ball.pos.copy(_v1);
  else {
    // hooper28: V-bounce — fastest at the floor, decelerating into the hand (was a parabola in the lerp weight,
    // which stopped the ball dead at the floor and floated it at the hand).
    const u = (ph - hold) / leave;
    const sV = 1 - Math.abs(2 * u - 1);
    const k = sV * (0.32 + 0.68 * sV); // v3p: softer release/catch at the hand (slope 0.64 vs 1.1 → smaller velocity kink at contact)
    ball.pos.lerpVectors(_v1, _v2, k);
  }
}

function lockMeter(on, v) {
  // text-free HUD bar (bottom centre, clear of the stick and buttons)
  let el = document.getElementById('lockmeter');
  if (!el) {
    if (!on) return;
    el = document.createElement('div'); el.id = 'lockmeter';
    el.style.cssText = 'position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom) + 10px);width:110px;height:7px;margin-left:-55px;border-radius:4px;background:rgba(0,0,0,.45);box-shadow:0 0 0 1px rgba(255,255,255,.35);pointer-events:none;z-index:30;transition:opacity .2s';
    const f = document.createElement('div'); f.style.cssText = 'height:100%;width:0;border-radius:4px;background:linear-gradient(90deg,#36c2ff,#7dffb0)'; el.appendChild(f);
    document.body.appendChild(el);
  }
  el.style.opacity = on ? '1' : '0';
  el.firstChild.style.width = Math.round(clamp(v, 0, 1) * 100) + '%';
}
// ------------------------------------------------------------------ input
const inp = { mx: 0, mz: 0, turbo: false, lastMove: 0, idleT: 9, post: false, intense: false };
let touchContest = false, trickDownAt = 0;
const actions = [];
const act = (a, arg) => actions.push([a, arg]);
const LAYOUT_KEY = 'rimriot.layout.v6';
const DEF_LAYOUT = { scale: 1, pos: { shoot: [12, 12], pass: [114, 18], turbo: [18, 118], move: [108, 108], swipe: [18, 200], trick: [198, 112], dunk: [198, 24] } };
let layout = (() => { try { return Object.assign(JSON.parse(JSON.stringify(DEF_LAYOUT)), JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}')); } catch (e) { return JSON.parse(JSON.stringify(DEF_LAYOUT)); } })();
function applyLayout() {
  const touch = $('touch');
  const def = !!(touch && touch.classList.contains('def'));
  const editing = document.body.classList.contains('editing');
  document.querySelectorAll('#touch .ctl').forEach(el => {
    // On defense the old SHOVE slot (b-move) is hidden and SPRINT fills that hole so the cluster stays tight.
    if (el.dataset.id === 'move' && def && !editing) { el.style.display = 'none'; return; }
    if (el.dataset.id === 'trick' && def && !editing) { el.style.display = 'none'; return; }
    if (el.dataset.id === 'dunk' && def && !editing) { el.style.display = 'none'; return; }
    el.style.display = '';
    let p = layout.pos[el.dataset.id] || DEF_LAYOUT.pos[el.dataset.id];
    if (def && !editing && el.dataset.id === 'turbo') p = layout.pos.move || DEF_LAYOUT.pos.move;
    el.style.right = `calc(env(safe-area-inset-right) + ${p[0]}px)`; el.style.bottom = `calc(env(safe-area-inset-bottom) + ${p[1]}px)`;
    el.style.transform = `scale(${layout.scale})`;
  });
}
applyLayout();
// floating joystick
const stick = { id: null, ox: 0, oy: 0, t0: 0, moved: false, hist: [] };
let _stickR = 0; addEventListener('resize', () => { _stickR = 0; });
// cached: offsetWidth forces a synchronous layout, and this ran on every touchmove
function stickRadius() { if (_stickR) return _stickR; const b = $('stickbase'); const w = b ? b.offsetWidth : 0; const r = w ? Math.max(28, w * 0.48) : Math.max(28, innerHeight * 0.09); if (w) _stickR = r; return r; }
function placeStick(x, y) { const b = $('stickbase'); b.style.left = x + 'px'; b.style.top = y + 'px'; }
placeStick(Math.max(60, innerWidth * 0.14), innerHeight - Math.max(56, innerHeight * 0.16));
// hooper24: re-home the idle stick on resize/rotation (it kept the old viewport's spot and could sit off-screen).
addEventListener('resize', () => { const b = $('stickbase'); if (b && (b.classList.contains('idle') || !b.style.left)) placeStick(Math.max(60, innerWidth * 0.14), innerHeight - Math.max(56, innerHeight * 0.16)); });
function beginStick(id, x, y) {
  AU.unlock();
  if (stick.id !== null && stick.id !== id) return false;
  stick.id = id; stick.ox = x; stick.oy = y; stick.t0 = performance.now(); stick.moved = false;
  placeStick(x, y); $('stickbase').classList.remove('idle');
  return true;
}
function moveStick(id, x, y) {
  if (id !== stick.id) return;
  const SR = stickRadius();
  let dx = x - stick.ox, dy = y - stick.oy; const d = Math.hypot(dx, dy);
  if (d > SR * 1.6) { stick.ox = x - dx / d * SR * 1.6; stick.oy = y - dy / d * SR * 1.6; placeStick(stick.ox, stick.oy); dx = x - stick.ox; dy = y - stick.oy; }
  const mag = Math.hypot(dx, dy), m = Math.min(1, mag / Math.max(1e-6, SR)), a = Math.atan2(dy, dx);
  if (mag > 8) stick.moved = true;
  const k = $('stickknob'); const kd = Math.min(mag, SR); k.style.transform = `translate(${Math.cos(a) * kd}px,${Math.sin(a) * kd}px)`;
  const dz = 0.12, mm = m < dz ? 0 : (m - dz) / (1 - dz);
  setStick(Math.cos(a) * mm, Math.sin(a) * mm);
}
function endStickAt(id, x, y) {
  if (id !== stick.id) return;
  const now = performance.now();
  const tapped = !stick.moved && now - stick.t0 < 260;
  stick.id = null; setStick(0, 0);
  $('stickknob').style.transform = ''; $('stickbase').classList.add('idle');
  if (tapped) {
    const u = user();
    if (u && u.hasBall && stick.lastTap && now - stick.lastTap < 300) {
      let near = false, bd = 64;
      for (const q of teamOf(0)) {
        if (q.id === game.userIdx) continue;
        q.head = q.head || V3(); q.bones.head.getWorldPosition(_v1); _v1.y -= 0.5; _v1.project(camera);
        const sx = (_v1.x + 1) / 2 * innerWidth, sy = (1 - _v1.y) / 2 * innerHeight;
        if (Math.hypot(sx - x, sy - y) < bd) { near = true; break; }
      }
      if (!near) { act('move', ['behind']); stick.lastTap = 0; return; }
    }
    stick.lastTap = now;
    tapSelect(x, y);
  }
}
const stickOpts = { passive: false };
$('leftzone').addEventListener('pointerdown', e => {
  e.preventDefault();
  if (!beginStick(e.pointerId, e.clientX, e.clientY)) return;
  try { $('leftzone').setPointerCapture(e.pointerId); } catch (err) {}
}, stickOpts);
$('leftzone').addEventListener('pointermove', e => {
  if (e.pointerId !== stick.id) return;
  e.preventDefault();
  moveStick(e.pointerId, e.clientX, e.clientY);
}, stickOpts);
const endStick = e => { if (e.pointerId !== stick.id) return; e.preventDefault(); endStickAt(e.pointerId, e.clientX, e.clientY); };
$('leftzone').addEventListener('pointerup', endStick, stickOpts);
$('leftzone').addEventListener('pointercancel', endStick, stickOpts);
$('leftzone').addEventListener('lostpointercapture', e => { if (e.pointerId === stick.id) endStickAt(e.pointerId, e.clientX, e.clientY); });
// Touch fallback (iOS quirks with pointer capture / identifier). Ignored when a pointer stick is live.
$('leftzone').addEventListener('touchstart', e => {
  if (stick.id !== null) return;
  const t = e.changedTouches[0]; if (!t) return;
  e.preventDefault();
  beginStick('t' + t.identifier, t.clientX, t.clientY);
}, stickOpts);
$('leftzone').addEventListener('touchmove', e => {
  if (stick.id == null || typeof stick.id !== 'string' || stick.id[0] !== 't') return;
  e.preventDefault();
  for (const t of e.changedTouches) {
    if (stick.id === 't' + t.identifier) { moveStick(stick.id, t.clientX, t.clientY); break; }
  }
}, stickOpts);
const endTouch = e => {
  if (stick.id == null || typeof stick.id !== 'string' || stick.id[0] !== 't') return;
  for (const t of e.changedTouches) {
    if (stick.id === 't' + t.identifier) { e.preventDefault(); endStickAt(stick.id, t.clientX, t.clientY); break; }
  }
};
$('leftzone').addEventListener('touchend', endTouch, stickOpts);
$('leftzone').addEventListener('touchcancel', endTouch, stickOpts);
let touchStick = [0, 0];
function setStick(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) { x = 0; y = 0; }
  const now = performance.now();
  stick.hist.push([now, x, y]); while (stick.hist.length && now - stick.hist[0][0] > 200) stick.hist.shift();
  const u = user();
  const mag = Math.hypot(x, y);
  if (u && u.hasBall && u.state === 'move' && !u.move) {
    const sp = Math.hypot(u.vel.x, u.vel.z);
    if (mag > 0.72) { if (!stick.highT) stick.highT = now; }
    else {
      // hooper28: change of pace = a quick flick (high for 40–220 ms, then back). Releasing a HELD stick is a stop,
      // not a burst (it used to fire 'pace' on every release at speed and launch the player forward).
      if (stick.highT && now - stick.highT > 40 && now - stick.highT < 220 && mag < 0.22 && sp > 3.2 && now - (stick.lastFlick || 0) > 280) {
        act('move', ['pace']); stick.lastFlick = now;
      }
      stick.highT = 0;
    }
  } else { stick.highT = 0; }
  // Ignore the setStick(0,0) from releasing the stick so a held direction is not treated as a flick.
  if (u && u.hasBall && u.state === 'move' && !u.move && mag > 0.28 && stick.hist.length > 3 && now - (stick.lastFlick || 0) > 280) {
    const win = stick.hist.filter(h => now - h[0] < 140);
    if (win.length >= 3) {
      const mags = win.map(h => Math.hypot(h[1], h[2]));
      const mx = Math.max(...mags), mn = Math.min(...mags);
      const iMin = mags.indexOf(mn), iMax = mags.lastIndexOf(mx);
      const last = mags[mags.length - 1];
      const pM = win[iMax], pF = win[0], pFm = Math.hypot(pF[1], pF[2]);
      // v4a: a hesi pulse goes back out the SAME way; a swipe through the centre to the other side is a direction change.
      const sameWay = pFm < 0.3 || (pF[1] * pM[1] + pF[2] * pM[2]) / (pFm * Math.max(1e-3, Math.hypot(pM[1], pM[2]))) > 0.35;
      const pulse = iMax > iMin && mx > 0.86 && mn < 0.42 && last < mx - 0.18 && last > 0.25 && sameWay;
      const first = win[0], fx = first[1], fy = first[2];
      const rev = Math.hypot(fx, fy) > 0.7 && mag > 0.7 && (fx * x + fy * y) < -0.2;
      let wind = 0;
      for (let i = 1; i < stick.hist.length; i++) {
        const a0 = Math.atan2(stick.hist[i - 1][2], stick.hist[i - 1][1]);
        const a1 = Math.atan2(stick.hist[i][2], stick.hist[i][1]);
        let d = a1 - a0; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
        // v4a: a straight swipe back through the centre flips the angle ~180° in one sample — that's a change of
        // direction, not a spin (it fired a 0.45 s spin move on every hard reversal). Count only real circling.
        if (Math.hypot(stick.hist[i - 1][1], stick.hist[i - 1][2]) < 0.45 || Math.hypot(stick.hist[i][1], stick.hist[i][2]) < 0.45 || Math.abs(d) > 1.3) continue;
        wind += d;
      }
      const spinning = Math.abs(wind) > 2.1 && mx > 0.7;
      if (pulse || spinning) { // v4a: a plain stick reversal (rev) no longer fires a hesi/step-back/crossover — it's a direction change (moves stay on the swipe zone, MOVE/TRICK buttons, pulse and circle gestures)
        const px = pulse ? win[iMax][1] : x, py = pulse ? win[iMax][2] : y;
        flickMove(px, py, spinning ? wind : 0);
        stick.hist.length = 0;
      }
    }
  }
  touchStick = [x, y];
}
function flickMove(x, y, wind) {
  const u = user(); if (!u || !u.hasBall) return;
  if (nowSafe() - (stick.lastFlick || 0) < 280) return;
  stick.lastFlick = nowSafe();
  if (wind && Math.abs(wind) > 2.1) return act('move', ['spin', wind > 0 ? 1 : -1]);
  const H = HOOP[u.team], toH = V3(H.x - u.pos.x, 0, H.z - u.pos.z).normalize(), wd = V3(x, 0, y).normalize();
  const along = wd.dot(toH);
  u.fwd(_f); _r.set(-_f.z, 0, _f.x).negate();
  const lat = wd.dot(_r);
  // Diagonal-back flick: between the legs. Straight back stays a step-back.
  if (along < -0.20 && Math.abs(lat) > 0.40) return act('move', ['legs', lat > 0 ? 1 : -1]);
  if (along < -0.55) return act('move', ['stepback']);
  if (along > 0.62) return act('move', ['hesi']);
  act('move', ['crossover', lat > 0 ? -1 : 1]);
}
function nowSafe() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
// swipe zone
const sw = { id: null, x: 0, y: 0, t: 0, lastTap: 0 };
$('swipezone').addEventListener('pointerdown', e => { if (document.body.classList.contains('editing')) return; e.preventDefault(); AU.unlock(); sw.id = e.pointerId; sw.x = e.clientX; sw.y = e.clientY; sw.t = performance.now(); $('swipezone').setPointerCapture(e.pointerId); });
$('swipezone').addEventListener('pointerup', e => {
  if (e.pointerId !== sw.id) return; sw.id = null;
  const dx = e.clientX - sw.x, dy = e.clientY - sw.y, d = Math.hypot(dx, dy), now = performance.now();
  if (d < 22) { if (now - sw.lastTap < 320) act('move', ['behind']); else act('move', ['crossover']); sw.lastTap = now; return; }
  if (now - sw.t > 600) return;
  if (Math.abs(dx) > Math.abs(dy)) flickMoveScreen(dx > 0 ? 1 : -1); else act('move', [dy < 0 ? 'hesi' : 'legs']);
});
function flickMoveScreen(sx) { const u = user(); if (!u) return; u.fwd(_f); _r.set(-_f.z, 0, _f.x).negate(); act('move', ['crossover', (_r.x * sx) > 0 ? -1 : 1]); }
// buttons
function bindBtn(id, down, up) {
  const el = $(id); if (!el) return;
  el.addEventListener('pointerdown', e => { if (document.body.classList.contains('editing')) return; e.preventDefault(); AU.unlock(); el.classList.add('down'); el.setPointerCapture(e.pointerId); down && down(); });
  const u = e => { if (!el.classList.contains('down')) return; el.classList.remove('down'); up && up(); };
  el.addEventListener('pointerup', u); el.addEventListener('pointercancel', u);
}
let touchTurbo = false;
bindBtn('b-shoot', () => act('shootDown'), () => act('shootUp'));
bindBtn('b-pass', () => act('pass'));
bindBtn('b-turbo', () => touchTurbo = true, () => touchTurbo = false);
bindBtn('b-trick', () => { AU.unlock(); act('trick'); });
bindBtn('b-dunk', () => { AU.unlock(); act('dunk'); });
bindBtn('b-move', () => {
  const v = user();
  if (v && v.hasBall) act('move', ['crossover']);
  else if (v && (ball.owner ? ball.owner.team : game.poss) === v.team) act('trick'); // CUT, not a shove
});
canvas.addEventListener('pointerdown', e => { AU.unlock(); if (typeof skipReplay === 'function' && skipReplay()) return; if (game.state === 'play') tapSelect(e.clientX, e.clientY); });
function tapSelect(x, y) {
  let best = null, bd = 64;
  for (const p of teamOf(0)) { p.head = p.head || V3(); p.bones.head.getWorldPosition(_v1); _v1.y -= 0.5; _v1.project(camera);
    const sx = (_v1.x + 1) / 2 * innerWidth, sy = (1 - _v1.y) / 2 * innerHeight, d = Math.hypot(sx - x, sy - y); if (d < bd) { bd = d; best = p; } }
  if (best && best.id !== game.userIdx) { game.userIdx = best.id; AU.sfx('pass', 0.4); }
}
// keyboard
const keys = new Set();
addEventListener('keydown', e => {
  if (typeof skipReplay === 'function' && game.replay && e.code !== 'F5') { skipReplay(); }
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.repeat) return; keys.add(e.code); AU.unlock();
  const k = e.code;
  if (k === 'Escape') act('pause');
  if (game.state !== 'play') return;
  if (k === 'KeyJ') act('shootDown'); if (k === 'KeyK') act('pass');
  if (k === 'KeyU' || k === 'KeyI') act('bounce'); if (k === 'KeyL' || k === 'KeyT') act('trick'); if (k === 'Space') { act('switch'); e.preventDefault(); }
  if (k === 'KeyQ') flickMoveScreen(-1); if (k === 'KeyE') flickMoveScreen(1); if (k === 'KeyR') act('move', ['stepback']); if (k === 'KeyF') act('move', ['hesi']);
  if (k === 'KeyC') act('screen'); if (k === 'Digit1') act('play', 'iso'); if (k === 'Digit2') act('play', 'pnr'); if (k === 'Digit3') act('play', 'motion'); if (k === 'Digit4') act('play', 'push');
});
addEventListener('keyup', e => { keys.delete(e.code); if (e.code === 'KeyJ') act('shootUp'); });
addEventListener('blur', () => keys.clear());

// gamepad
const pad = { idx: null, prev: [], ps: false, rs: { on: false, t0: 0, dir: [0, 0], ang: 0, lastA: null, shooting: false }, lb: false };
const GLYPH = { xbox: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT'], ps: ['✕', '○', '□', '△', 'L1', 'R1', 'L2', 'R2'] };
const gl = i => (pad.ps ? GLYPH.ps : GLYPH.xbox)[i];
addEventListener('gamepadconnected', e => { pad.idx = e.gamepad.index; pad.ps = /playstation|dualshock|dualsense|054c|sony/i.test(e.gamepad.id); onPadChange(); });
addEventListener('gamepaddisconnected', e => { if (pad.idx === e.gamepad.index) { pad.idx = null; onPadChange(); } });
function onPadChange() {
  const on = pad.idx !== null; document.body.classList.toggle('pad', on);
  $('padstatus').textContent = on ? `Controller connected (${pad.ps ? 'PlayStation' : 'Xbox/MFi'} layout) — press ${gl(0)} or Start to play` : '';
  if (game.state === 'play') { $('touch').classList.toggle('hidden', on || !IS_TOUCH); $('padhint').classList.toggle('hidden', !on); }
  buildControlsTable();
}
function pollPad(dt) {
  if (pad.idx === null) return null;
  const g = (navigator.getGamepads ? navigator.getGamepads() : [])[pad.idx]; if (!g) return null;
  const B = i => g.buttons[i] && (g.buttons[i].pressed || g.buttons[i].value > 0.5);
  const pressed = i => B(i) && !pad.prev[i], released = i => !B(i) && pad.prev[i];
  const dz = (x, y) => { const m = Math.hypot(x, y); if (m < 0.18) return [0, 0]; const k = (m - 0.18) / 0.82 / m; return [x * k, y * k]; };
  const [lx, ly] = dz(g.axes[0] || 0, g.axes[1] || 0), [rx, ry] = dz(g.axes[2] || 0, g.axes[3] || 0);
  if (game.state !== 'play') { if (pressed(0) || pressed(9)) { if (game.state === 'menu' || game.state === 'over') startGame(); else if (game.state === 'pause') act('pause'); } for (let i = 0; i < g.buttons.length; i++) pad.prev[i] = B(i); return null; }
  const u = user(), withBall = u && u.hasBall, offense = (ball.owner ? ball.owner.team : game.poss) === 0;
  pad.lb = B(4);
  if (pressed(9)) act('pause');
  if (withBall && pad.lb) {
    const mates = teamOf(0).filter(q => q !== u); const map = [0, 1, 2, 3];
    for (let k = 0; k < 4; k++) if (pressed(map[k]) && mates[k]) act('passTo', mates[k]);
  } else if (withBall) {
    if (pressed(2)) act('shootDown'); if (released(2)) act('shootUp');
    if (pressed(0)) act('pass'); if (pressed(3)) act('bounce'); if (pressed(1)) act(B(7) ? 'move' : 'bounce', B(7) ? ['spin'] : undefined);
    if (pressed(5)) act('screen');
  } else if (offense) {
    if (pressed(0)) act('pass'); if (pressed(3)) act('pass'); if (pressed(2)) act('shootDown'); if (pressed(1)) act('trick'); if (pressed(4)) act('switch');
  } else {
    if (pressed(0)) act('switchClosest'); if (pressed(2)) act('pass'); if (pressed(3)) act('shootDown'); if (pressed(4)) act('switch');
  }
  if (pressed(12)) act('play', 'iso'); if (pressed(13)) act('play', 'pnr'); if (pressed(14)) act('play', 'motion'); if (pressed(15)) act('play', 'push');
  // right stick: flick = dribble move, hold = jump shot
  const rm = Math.hypot(rx, ry), rs = pad.rs, now = performance.now();
  if (!rs.on && rm > 0.75) { rs.on = true; rs.t0 = now; rs.dir = [rx, ry]; rs.ang = 0; rs.lastA = Math.atan2(ry, rx); rs.shooting = false; }
  else if (rs.on && rm > 0.5) {
    const a = Math.atan2(ry, rx); let d = a - rs.lastA; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; rs.ang += d; rs.lastA = a;
    if (Math.abs(rs.ang) > 4.2 && !rs.shooting) { act('move', ['spin']); rs.ang = 0; rs.t0 = now + 1e6; }
    if (!rs.shooting && now - rs.t0 > 230 && withBall) { rs.shooting = true; act('shootDown'); }
  } else if (rs.on && rm < 0.3) {
    rs.on = false;
    if (rs.shooting) act('shootUp');
    else if (now - rs.t0 < 230 && withBall) { const [x, y] = rs.dir; if (Math.abs(x) > Math.abs(y)) flickMoveScreen(x > 0 ? 1 : -1); else act('move', [y < 0 ? 'hesi' : (Math.random() < 0.5 ? 'stepback' : 'legs')]); }
  }
  for (let i = 0; i < g.buttons.length; i++) pad.prev[i] = B(i);
  return { x: lx, z: ly, turbo: B(7), post: withBall && B(6), intense: !offense && B(6) };
}

function applyInput(dt) {
  if (game.replay && typeof skipReplay === 'function' && typeof input !== 'undefined' && input && (input.shoot || input.pass || input.cut || input.trick)) { skipReplay(); }
  if (game.state === 'ft') { if (typeof applyFTInput === 'function') applyFTInput(); return; }
  if (game.state === 'inbound') { if (typeof applyInboundInput === 'function') applyInboundInput(); return; }
  const u = user(); if (!u) return;
  const gp = pollPad(dt);
  let x = Number.isFinite(touchStick[0]) ? touchStick[0] : 0, z = Number.isFinite(touchStick[1]) ? touchStick[1] : 0, turbo = touchTurbo;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1; if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) z -= 1; if (keys.has('KeyS') || keys.has('ArrowDown')) z += 1;
  if (keys.has('ShiftLeft') || keys.has('ShiftRight') || window.__forceTurbo) turbo = true;
  let post = keys.has('KeyZ') && u.hasBall, intense = (keys.has('KeyZ') || touchContest) && !u.hasBall;
  if (gp) { if (Math.hypot(gp.x, gp.z) > Math.hypot(x, z)) { x = gp.x; z = gp.z; } turbo = turbo || gp.turbo; post = post || gp.post; intense = intense || gp.intense; }
  if (u.autoDunk > 0) { // v3w DUNK button drive: steer at the rim with turbo, dunk in range, layup if cut off / out of time
    if (!u.hasBall || u.state !== 'move' || game.state !== 'play') u.autoDunk = 0;
    else {
      u.autoDunk -= dt;
      const H = HOOP[u.team], dx = H.x - u.pos.x, dz = H.z - u.pos.z, dl = Math.hypot(dx, dz) || 1;
      if (Math.hypot(x, z) < 0.5) { x = dx / dl; z = dz / dl; } turbo = true;
      const d = hoopDist(u);
      const wall = players.some(q => q.team !== u.team && Math.hypot(q.pos.x - u.pos.x, q.pos.z - u.pos.z) < 1.0 && ((q.pos.x - u.pos.x) * dx + (q.pos.z - u.pos.z) * dz) / dl > 0.2);
      if (d > 0.85 && d < Math.min(dunkRange(u), 3.6)) { u.autoDunk = 0; u._dunkBtn = true; startDunk(u); u._dunkBtn = false; }
      else if (u.autoDunk <= 0 || (wall && d < 4.5)) { u.autoDunk = 0; if (d < 4.5) startShot(u, 'layup'); }
    }
  }
  const m = Math.hypot(x, z); if (m > 1) { x /= m; z /= m; }
  // hooper28 stick response (2K-style): radial deadzone + response curve, then the INTENT direction is blended
  // toward the stick with a ~0.065 s time constant (95% in ~0.2 s: a 90° cut arcs, a reversal plants and turns)
  // and the magnitude follows a critically damped spring (starts ~0.15 s, releases ~0.12 s). A fresh press from
  // rest takes the stick direction immediately so first steps stay responsive.
  const filt = stick.filt || (stick.filt = { a: 0, m: 0, vm: 0 });
  if (filt.a == null) { filt.a = 0; filt.m = 0; filt.vm = 0; }
  const DZ = 0.10;
  const mc = m < DZ ? 0 : Math.pow((m - DZ) / (1 - DZ), 1.25);
  if (mc > 0.01) {
    const ta = Math.atan2(x, z);
    if (filt.m < 0.08) filt.a = ta;
    else {
      let d = ta - filt.a; d -= Math.round(d / (Math.PI * 2)) * Math.PI * 2;
      // A slammed 180 must plant-and-go, not lerp through a 90 that steals mc_turn_180.
      if (Math.abs(d) > 2.0) filt.a = ta;
      else filt.a += d * (1 - Math.exp(-dt / 0.035)); // v4a: was 0.065 s (sluggish cuts)
    }
  }
  const om = mc > filt.m ? 42 : 48; // v4a: was 20/26 (≈0.19 s to 90%); now ≈0.09 s
  const kk = om * om, cc = 2 * om, den = 1 + cc * dt + kk * dt * dt;
  filt.vm = (filt.vm + kk * (mc - filt.m) * dt) / den; filt.m += filt.vm * dt;
  if (filt.m < 0.004 && mc === 0) { filt.m = 0; filt.vm = 0; }
  filt.m = clamp(filt.m, 0, 1);
  let fx = Math.sin(filt.a) * filt.m, fz = Math.cos(filt.a) * filt.m;
  filt.x = fx; filt.z = fz;
  // hooper28 lockdown D (2K-style): hold LOCK-IN / SPRINT within 3 m of the ball handler -> low stance, hands up,
  // smooth slides that mirror the handler with a ~0.12 s delay. Assist is strong with the stick idle and still lets
  // the stick steer. Strength builds while in front and drives body-up and reach-steal bonuses.
  {
    const h = ball.owner, LH = stick.lockHist || (stick.lockHist = []);
    let lock = false;
    if (h && h.team !== u.team && !u.hasBall && u.state === 'move' && game.state === 'play' && !game.autoplay) {
      const dd = dist2(u.pos, h.pos);
      if ((intense || turbo) && dd < 3.0) lock = true;
    }
    if (h) { LH.push([simTime, h.pos.x, h.pos.z, h.vel.x, h.vel.z]); while (LH.length > 2 && simTime - LH[1][0] > 0.12) LH.shift(); }
    if (lock) {
      const own = HOOP[h.team], hs = LH[0] || [0, h.pos.x, h.pos.z, h.vel.x, h.vel.z];
      let dx = own.x - hs[1], dz = own.z - hs[2]; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
      const gap = 1.22 + (1 - u.r.def) * 0.12;
      const tx = hs[1] + dx * gap + hs[3] * 0.10, tz = hs[2] + dz * gap + hs[4] * 0.10;
      let ax = (tx - u.pos.x) * 1.4, az = (tz - u.pos.z) * 1.4; const am = Math.hypot(ax, az); if (am > 1) { ax /= am; az /= am; }
      const w = Math.hypot(fx, fz) < 0.15 ? 0.85 : 0.45;
      fx = lerp(fx, ax, w); fz = lerp(fz, az, w);
      const inFront = ((u.pos.x - h.pos.x) * dx + (u.pos.z - h.pos.z) * dz) > 0.4 && dist2(u.pos, h.pos) < 1.9;
      u.lockS = damp(u.lockS || 0, inFront ? 1 : 0.2, inFront ? 1.6 : 3.5, dt);
      intense = true; turbo = false;
    } else u.lockS = damp(u.lockS || 0, 0, 4, dt);
    u.lockdown = lock;
    lockMeter(lock, u.lockS || 0);
  }
  inp.turbo = turbo; inp.idleT = m > 0.05 ? 0 : inp.idleT + dt;
  for (const p of players) { p.postUp = false; p.intent.x = 0; p.intent.z = 0; p.intent.turbo = false; p.intent.idle = 9; }
  u.intent.x = fx; u.intent.z = fz; u.intent.turbo = turbo; u.intent.idle = inp.idleT; u.postUp = post;
  // Don't wipe AI closeout / box-out stance; only drive the user from the lock-in button.
  if (!game.autoplay) u.intense = intense || (u.boxOut > 0);
  // actions
  while (actions.length) {
    const [a, arg] = actions.shift(); const v = user();
    const offense = (ball.owner ? ball.owner.team : game.poss) === 0;
    switch (a) {
      case 'pause': togglePause(); break;
      case 'shootDown':
        if (v.hasBall && v.state === 'move') {
          startShot(v, wantsShootKind(v, turbo || v.onFire));
        } else if (offense) jump(v, 'reb'); else jump(v, 'block');
        break;
      case 'shootUp':
        if (v.state === 'shoot' && !v.sd.released && !v.sd.auto && v.hasBall) {
          // iOS / touch queues the pointerup late; rewind the shot clock so a release at the visual apex still greens.
          const lat = !IS_TOUCH ? 0 : (IS_IOS ? 0.062 : 0.040);
          v.st = Math.max(0, v.st - lat);
          releaseShot(v);
        }
        break;
      case 'pass':
        if (v.hasBall) doPass(v, bestPassTarget(v, V3(x, 0, z)));
        else if (offense) { game.callForBall = true; game.callLob = false; callout('<span style="font-size:.4em">CALLING FOR IT</span>', '', 500); }
        else attemptSteal(v);
        break;
      case 'passTo': if (v.hasBall) doPass(v, arg); break;
      case 'lob':
        // LOB face button is gone; leftover binds just pass.
        if (v.hasBall) doPass(v, bestPassTarget(v, V3(x, 0, z)));
        else if (offense) { game.callForBall = true; game.callLob = false; callout('<span style="font-size:.4em">CALLING FOR IT</span>', '', 500); }
        else attemptSteal(v);
        break;
      case 'bounce': if (v.hasBall) { const q = bestPassTarget(v, V3(x, 0, z)); if (doPass(v, q)) bouncify(v, q); } break;
      case 'trick':
        if (v.hasBall && v.liveDribble && !v.pivotOn) startNutmeg(v);
        else if (v.hasBall) startMove(v, Math.hypot(v.vel.x, v.vel.z) > 2 ? 'spin' : 'behind', -v.hand);
        else if ((ball.owner ? ball.owner.team : game.poss) === v.team) { v.cutT = 1.8; }
        break;
      case 'dunk': // v3w DUNK button: in range → dunk now; else drive at the rim (turbo) and finish when in range
        if (v.hasBall && v.state === 'move' && offense) {
          const d = hoopDist(v);
          if (d > 0.85 && d < Math.min(dunkRange(v), 3.6)) { v._dunkBtn = true; startDunk(v); v._dunkBtn = false; v.autoDunk = 0; }
          else if (d < 11) { v.autoDunk = 2.6; playPop('DRIVE', 500); }
          else if (typeof playPop === 'function') playPop('TOO FAR', 500);
        }
        break;
      case 'move': if (v.hasBall) startMove(v, arg[0], arg[1]); break;
      case 'switch': cycleUser(); break;
      case 'switchClosest': if (ball.owner) switchToNearest(ball.owner); else switchToNearest({ pos: ball.pos }); break;
      case 'screen': if (v.hasBall) { const q = teamOf(0).filter(t => t !== v).sort((a2, b2) => dist2(a2.pos, v.pos) - dist2(b2.pos, v.pos))[0]; if (q) { q.screen = 2.8; playPop('SET PICK', 700); const ch = $('pickchoice'); if (ch) { ch.classList.remove('hidden'); clearTimeout(ch._t); ch._t = setTimeout(() => ch.classList.add('hidden'), 2500); } } } break;
      case 'pickroll': { const q = teamOf(0).find(t => t.screen > 0); if (q) { q.cutT = 2.2; q.screen = Math.max(q.screen, 1.2); playPop('ROLL', 700); } const ch = $('pickchoice'); if (ch) ch.classList.add('hidden'); } break;
      case 'pickfade': { const q = teamOf(0).find(t => t.screen > 0); if (q) { q.cutT = 0; q.holdT = 0.8; playPop('FADE', 700); } const ch = $('pickchoice'); if (ch) ch.classList.add('hidden'); } break;
      case 'boxout': if (v) { v.intense = true; v.boxOut = 1.2; playPop('BOX OUT', 600); } break;
      case 'play': game.play = arg; game.playT = 9; callout(`<span style="font-size:.45em">PLAY: ${({ iso: 'ISOLATION', pnr: 'PICK & ROLL', motion: 'MOTION CUTS', push: 'PUSH THE PACE' })[arg]}</span>`, '', 900);
        if (arg === 'pnr' && ball.owner && ball.owner.team === 0) { const q = teamOf(0).filter(t => t !== ball.owner).sort((a2, b2) => b2.H - a2.H)[0]; q.screen = 2.8; }
        if (arg === 'motion') for (const q of teamOf(0)) if (!q.hasBall && Math.random() < 0.5) q.cutT = 1.6;
        break;
    }
  }
}
function bouncify(p, q) {
  const pa = ball.pass; if (!pa) return; const T = pa.T * 1.15;
  const mid = V3().lerpVectors(ball.pos, pa.tgt, 0.55); mid.y = BALL_R;
  launchVel(ball.vel, ball.pos, mid, T * 0.55); pa.bounce = true; pa.checked = new Set(teamOf(opp(p.team)).filter(() => Math.random() < 0.4).map(o => o.id));
}
function togglePause() {
  _visHold = false;
  const live = (typeof isLiveState === 'function') ? isLiveState(game.state) : (game.state === 'play');
  if (live) {
    game._pauseFrom = game.state;
    game.state = 'pause';
    $('pause').classList.remove('hidden');
  } else if (game.state === 'pause') {
    game.state = game._pauseFrom || 'play';
    game._pauseFrom = null;
    $('pause').classList.add('hidden');
    last = performance.now();
  }
}
// Tab hide: freeze play without flashing the pause card; resume only if we auto-paused.
let _visHold = false;
document.addEventListener('visibilitychange', () => {
  if (typeof game === 'undefined') return;
  if (document.hidden) {
    if ((typeof isLiveState === 'function' ? isLiveState(game.state) : game.state === 'play')) {
      game._pauseFrom = game.state; game.state = 'pause'; _visHold = true;
    }
  } else if (_visHold && game.state === 'pause') {
    game.state = game._pauseFrom || 'play'; game._pauseFrom = null; _visHold = false;
    if (typeof last !== 'undefined') last = performance.now();
  }
});

// ------------------------------------------------------------------ HUD
function updateScoreHUD() {
  for (const t of [0, 1]) {
    $('sc' + t).textContent = game.score[t]; $('tn' + t).textContent = TEAMS[t].abbr || TEAMS[t].name.slice(0, 5).toUpperCase();
    $('sw' + t).style.background = TEAMS[t].primary;
    const el = $('sb' + t);
    el.classList.toggle('fire', teamOf(t).some(p => p.onFire));
    el.classList.toggle('poss', (ball.owner ? ball.owner.team : game.poss) === t);
    el.classList.toggle('bonus-on', typeof inBonus === 'function' && inBonus(t));
  }
}
const iconEls = [];
// hooper26 perf: cached DOM writes (only when the value changes).
function _hset(el, prop, v) { if (!el) return; const k = '_hc_' + prop; if (el[k] !== v) { el[prop] = v; el[k] = v; } }
function _hsty(el, prop, v) { if (!el) return; const k = '_hs_' + prop; if (el[k] !== v) { el.style[prop] = v; el[k] = v; } }
function hudFrame() {
  const c = Math.max(0, game.clock); _hset($('clock'), 'textContent', game.sudden ? 'SUDDEN' : `${Math.floor(c / 60)}:${String(Math.floor(c % 60)).padStart(2, '0')}`);
  const per = $('period');
  if (per) _hset(per, 'textContent', (typeof periodLabel === 'function') ? periodLabel() : (game.sudden ? 'SD' : (game.overtime ? 'OT' : ('Q' + (game.quarter || 1)))));
  const u = user(); if (!u) return;
  _hset($('mename'), 'innerHTML', `${u.onFire ? '🔥 ' : ''}#${u.pd.num} ${lastName(u).toUpperCase()} <span style="color:#999">${u.pd.arch}</span>`);
  const stam = 1 - (u.fatigue || 0);
  const sf = $('staminafill');
  if (sf) { _hsty(sf, 'width', (stam * 100).toFixed(1) + '%'); sf.classList.toggle('low', stam < 0.45); sf.classList.toggle('fire', u.onFire); }
  _hsty($('turbofill'), 'width', (u.turbo * 100).toFixed(1) + '%'); $('turbofill').classList.toggle('fire', u.onFire);
  if (u.state === 'shoot' && !u.sd.released && !u.sd.auto) {
    const apex = Math.max(0.2, u.sd.apex || 0.55);
    const span = apex * 1.08;
    const mv = clamp(u.st / span, 0, 1);
    $('meterfill').style.height = (mv * 100) + '%';
    const win = u.sd.win || 0.085, goodW = u.sd.good || 0.20;
    const e = Math.abs(u.st - apex);
    $('meterfill').style.background = e < win ? '#3fe07a' : e < goodW ? '#ffd27a' : '#fff';
    const zone = $('meterzone'), tick = $('metertick'), meter = $('meter');
    if (zone) {
      zone.style.height = ((2 * win / span) * 100).toFixed(1) + '%';
      zone.style.bottom = (((apex - win) / span) * 100).toFixed(1) + '%';
    }
    if (tick) tick.style.bottom = ((apex / span) * 100).toFixed(1) + '%';
    if (meter && u.bones && u.bones.head) {
      u.bones.head.getWorldPosition(_v1); _v1.y += 0.2; _v1.project(camera);
      const px = (_v1.x + 1) / 2 * innerWidth, py = (1 - _v1.y) / 2 * innerHeight;
      meter.style.left = Math.round(clamp(px + 52, 16, innerWidth - 40)) + 'px';
      meter.style.top = Math.round(clamp(py - 70, 8, innerHeight - 150)) + 'px';
      meter.style.transform = 'none';
    }
  }
  const scEl = $('shotclock');
  if (scEl) {
    const dead = game.state === 'ft' || game.state === 'inbound';
    const off = dead || ((typeof shotClockOff === 'function') ? shotClockOff() : !!(game.sudden || game.clock < 24));
    scEl.classList.toggle('off', off);
    if (off) {
      _hset(scEl, 'textContent', '');
      scEl.classList.remove('warn');
    } else {
      const sc = Math.max(0, Math.ceil(game.shotClock));
      _hset(scEl, 'textContent', String(sc));
      scEl.classList.toggle('warn', sc <= 5);
    }
  }
  const possTeam = ball.owner ? ball.owner.team : game.poss;
  const sb0 = $('sb0'), sb1 = $('sb1');
  if (sb0) sb0.classList.toggle('poss', possTeam === 0);
  if (sb1) sb1.classList.toggle('poss', possTeam === 1);
  const offense = (ball.owner ? ball.owner.team : game.poss) === 0;
  const tb = $('touch');
  const wasDef = tb.classList.contains('def');
  tb.classList.toggle('def', !offense); tb.classList.toggle('offball', !u.hasBall && offense);
  const setLbl = (id, s) => { const el = $(id); if (el && el.firstChild && el._lbl !== s) { el.firstChild.textContent = s; el._lbl = s; } };
  setLbl('b-shoot', u.hasBall ? 'SHOOT' : offense ? 'JUMP' : 'BLOCK');
  setLbl('b-pass', u.hasBall ? 'PASS' : offense ? 'CALL' : 'STEAL');
  setLbl('b-turbo', 'SPRINT');
  setLbl('b-move', u.hasBall ? 'CROSS' : 'CUT');
  const canTrick = !!(u.hasBall && u.liveDribble && !u.pivotOn && u.state === 'move' && (u.trickCool || 0) <= 0);
  const touch = $('touch');
  if (touch) touch.classList.toggle('can-trick', canTrick);
  const bt = $('b-trick');
  if (bt) { bt.classList.toggle('cooling', (u.trickCool || 0) > 0); setLbl('b-trick', 'TRICK'); }
  if (wasDef !== !offense) applyLayout();
  // markers above heads (user arrow + icon pass glyphs)
  let n = 0;
  const put = (p, html, cls) => {
    let el = iconEls[n]; if (!el) { el = document.createElement('div'); $('icons').appendChild(el); iconEls.push(el); } n++;
    p.bones.head.getWorldPosition(_v1); _v1.y += 0.42; _v1.project(camera);
    // hooper26 perf: only touch the DOM when something changed (innerHTML/className/left every frame cost ~6% of the frame).
    if (el._c !== cls) { el.className = cls; el._c = cls; }
    if (el._h !== html) { el.innerHTML = html; el._h = html; }
    if (el._d !== '') { el.style.display = ''; el._d = ''; }
    const lx = Math.round((_v1.x + 1) / 2 * innerWidth), ty = Math.round((1 - _v1.y) / 2 * innerHeight);
    if (el._x !== lx || el._y !== ty) { el.style.transform = `translate3d(${lx}px,${ty}px,0) translate(-50%,-100%)`; el._x = lx; el._y = ty; }
  };
  put(u, '', 'me');
  if (pad.idx !== null && pad.lb && u.hasBall) teamOf(0).filter(q => q !== u).forEach((q, k) => put(q, gl(k), 'ic'));
  for (let i = n; i < iconEls.length; i++) if (iconEls[i]._d !== 'none') { iconEls[i].style.display = 'none'; iconEls[i]._d = 'none'; }
  if (pad.idx !== null) {
    const ph = $('padhint'), phHtml = u.hasBall ? `<b>${gl(2)}</b>Shoot <b>${gl(0)}</b>Pass <b>${gl(3)}</b>Bounce <b>${gl(1)}</b>Bounce <b>${gl(7)}</b>Sprint <b>RS</b>Moves <b>${gl(4)}</b>Icon pass`
      : offense ? `<b>${gl(0)}</b>Call <b>${gl(2)}</b>Jump <b>${gl(4)}</b>Switch` : `<b>${gl(2)}</b>Steal <b>${gl(3)}</b>Block <b>${gl(0)}</b>Closest <b>${gl(6)}</b>Lock-in D <b>${gl(4)}</b>Switch`;
    if (ph._h !== phHtml) { ph.innerHTML = phHtml; ph._h = phHtml; }
  }
}
function buildControlsTable() {
  const G = i => `<span class="glyph">${gl(i)}</span>`;
  const rows = [
    ['Move', 'Left thumb (floating stick)', 'WASD / Arrows', 'Left stick'],
    ['Sprint', 'SPRINT (hold). Uses the stamina bar under your name', 'Shift', G(7)],
    ['Jump shot (hold, release when the meter hits the green at the top)', 'SHOOT', 'J', `${G(2)} or hold Right stick`],
    ['Dunk / layup / floater', 'SHOOT near the rim — the finish follows your speed and angle', 'Shift + J', `${G(7)} + ${G(2)}`],
    ['Pass', 'PASS (aim with stick)', 'K', G(0)],
    ['Bounce pass', '—', 'U / I', G(3)],
    ['Icon pass', '—', '—', `hold ${G(4)} + face button`],
    ['Dribble moves', 'Flick left/right: crossover. Flick diagonally back: between the legs. Flick straight back: step-back. Flick toward the hoop: hesitate. Hold the stick then let go while moving: change of pace. Double-tap: behind the back. A circular swipe spins. CROSS and SWIPE still work.', 'Q / E crossover, F hesi, R step-back, L spin', 'Flick or rotate Right stick'],
    ['Post up', '—', 'Z (hold, with ball)', `${G(6)} (hold)`],
    ['Call screen', '—', 'C', G(5)],
    ['Plays: Iso / Pick&Roll / Motion / Push', '—', '1 / 2 / 3 / 4', 'D-pad ↑ ↓ ← →'],
    ['Switch player', 'Tap a teammate', 'Space', G(4)],
    ['Call for ball (off ball)', 'PASS', 'K', G(0)],
    ['DEFENSE: Steal', 'STEAL', 'K', G(2)],
    ['DEFENSE: Block / rebound', 'BLOCK', 'J', G(3)],
    ['DEFENSE: Switch to closest', 'Tap a teammate / auto', 'Space', G(0)],
    ['DEFENSE: Lock-in defense', '—', 'Z (hold)', `${G(6)} (hold)`],
    ['DEFENSE: Box out', 'Automatic when a shot goes up', 'Automatic', 'Automatic'],
    ['Pause', 'II', 'Esc', 'Start / Options'],
  ];
  $('ctltable').innerHTML = `<table><tr><th>ACTION</th><th>TOUCH</th><th>KEYBOARD</th><th>CONTROLLER (${pad.ps ? 'PlayStation' : 'Xbox / MFi'})</th></tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`;
}
buildControlsTable();

// ------------------------------------------------------------------ camera (2K-mobile-style broadcast, plus Close / Behind presets)
const cam = { lookX: 0, lookY: 1.42, lookZ: 0, x: 0, y: 7.9, z: HW + 14.8, zoom: 1, tilt: 0, sh: V3(),
  vx: 0, vy: 0, vz: 0, vZoom: 0, vTilt: 0, vZ: 0, vLookX: 0, vLookY: 0, vLeadX: 0, vLeadZ: 0, leadX: 0, leadZ: 0,
  transT: 0, poss: 0, mode: 'broadcast' };
function springCrit(cur, velKey, target, dt, freq) {
  // hooper28: exact critically damped step (frame-rate independent; explicit Euler wobbled under iPhone dt jitter)
  const w = (freq || 2.1) * Math.PI * 2;
  // v3n SMOOTH: the target goes through a short first-order pre-filter (τ ≈ 1/(1.6w) ≈ 50 ms) so a target step (handler
  // change, inbound catch, possession flip) no longer kicks the camera's acceleration in one frame (3rd-order follow).
  const tk = velKey + '_t'; let tf = cam[tk];
  if (tf == null || !Number.isFinite(tf) || Math.abs(tf - target) > 25) tf = target;
  else tf += (target - tf) * (1 - Math.exp(-1.6 * w * dt));
  cam[tk] = tf; target = tf;
  const v = cam[velKey] || 0, e = cur - target, ex = Math.exp(-w * dt), tmp = (v + w * e) * dt;
  cam[velKey] = (v - w * tmp) * ex;
  return target + (e + tmp) * ex;
}
const _look = V3(), _foc = V3();
function resetCamSprings() {
  cam.x = 0; cam.y = 7.9; cam.z = HW + 14.8; cam.lookX = 0; cam.lookY = 1.45; cam.lookZ = 0;
  cam.zoom = 1; cam.tilt = 0; cam.leadX = 0; cam.leadZ = 0; cam.transT = 0;
  cam.vx = cam.vy = cam.vz = cam.vZoom = cam.vTilt = cam.vZ = cam.vLookX = cam.vLookY = cam.vLeadX = cam.vLeadZ = 0;
  for (const k in cam) if (k.endsWith('_t')) cam[k] = null;
}
function updateCamera(dt) {
  if (window.__camOverride) return window.__camOverride(camera, dt);
  if (!Number.isFinite(cam.x) || !Number.isFinite(cam.lookX) || !Number.isFinite(cam.leadX) || Math.abs(cam.x) > 80 || Math.abs(cam.lookX) > 40 || (camera.fov && camera.fov < 5)) resetCamSprings();
  const mode = (options.camera === 'close' || options.camera === 'behind' || options.camera === 'park') ? options.camera : 'broadcast';
  if (cam.mode !== mode) { cam.mode = mode; cam.transT = Math.max(cam.transT, 0.4); }
  const h = ball.owner, dunker = game.dunkCam;
  const pt = h ? h.team : game.poss;
  if (cam.poss !== pt) { cam.poss = pt; cam.transT = Math.max(cam.transT, 0.75); }
  if (cam.transT > 0) cam.transT = Math.max(0, cam.transT - dt);
  const trans = cam.transT > 0;
  const s = attackSign(pt);
  // hooper28: follow the ball handler's drawn root (not the dribbled ball, whose bounce/crossovers made the
  // broadcast camera shimmy side to side); loose/passed/shot balls are still followed directly.
  _foc.copy(dunker ? dunker.g.position : (h && h.g ? h.g.position : ballMesh.position));
  if (h && !dunker) _foc.y = Math.max(_foc.y, 1.1);
  const hoop = HOOP[pt];
  const distH = h ? Math.hypot(h.pos.x - hoop.x, h.pos.z - hoop.z) : Math.hypot(_foc.x - hoop.x, _foc.z - hoop.z);
  const inPaint = distH < 5.2;
  const inFront = h && Math.sign(h.pos.x) === s && Math.abs(h.pos.x) > 2;
  let hoopMix = 0;
  if (mode !== 'behind' && mode !== 'park') {
    hoopMix = inFront ? clamp((10 - distH) / 14, 0.08, 0.28) : 0.06;
    if (h && h.state === 'shoot') hoopMix = Math.max(hoopMix, 0.16);
    if (dunker) hoopMix = 0.22;
  }
  _foc.x = lerp(_foc.x, hoop.x, hoopMix);
  _foc.z = lerp(_foc.z, hoop.z, hoopMix * 0.7);
  const sp = h ? Math.hypot(h.vel.x, h.vel.z) : Math.hypot(ball.vel.x, ball.vel.z);
  const passing = !!(ball.pass && !ball.owner);
  const settle = (h && !dunker) ? clamp(1 - sp / 1.35, 0, 1) : 0;
  cam.leadX = springCrit(cam.leadX, 'vLeadX', (h ? h.vel.x : ball.vel.x) * (passing ? 0.22 : 0.46) * (1 - 0.70 * settle), dt, trans ? 1.1 : 2.15);
  cam.leadZ = springCrit(cam.leadZ, 'vLeadZ', (h ? h.vel.z : ball.vel.z) * 0.12 * (1 - 0.55 * settle), dt, trans ? 1.1 : 2.3);
  let zT = 1.0;
  if (game.state !== 'play') zT = 1.06;
  else if (dunker) zT = 0.78;
  else if (h && h.state === 'shoot') zT = 0.90;
  else if (inPaint && sp > 3.0) zT = 0.86;
  else if (inFront && distH < 8 && sp > 3.2) zT = 0.88;
  else if (sp > 5.5 && game.possT < 4.5) zT = 1.08;
  if (settle > 0.45) zT = Math.max(zT, lerp(zT, 1.04, (settle - 0.45) / 0.55));
  if (mode === 'close') zT *= 0.82;
  if (trans) zT = Math.max(zT, 1.02);
  cam.zoom = springCrit(cam.zoom, 'vZoom', zT, dt, dunker ? 2.6 : (trans ? 1.15 : 1.5));
  cam.lookX = springCrit(cam.lookX, 'vLookX', clamp(_foc.x + cam.leadX, -11.2, 11.2), dt, trans ? 1.15 : 2.0);
  cam.lookZ = springCrit(cam.lookZ, 'vZ', _foc.z * (mode === 'close' ? 0.45 : 0.28) + cam.leadZ, dt, trans ? 1.2 : 1.7);
  cam.lookY = springCrit(cam.lookY, 'vLookY', dunker ? 2.2 : (mode === 'close' ? 1.55 : 1.45), dt, 1.6);
  cam.tilt = springCrit(cam.tilt, 'vTilt', mode === 'behind' ? 0 : s * (inFront ? 1.15 : 0.55), dt, trans ? 0.7 : 0.95);
  game.shake = Math.max(0, game.shake - dt);
  const sk = game.shake * 0.22;
  cam.sh.set(Math.sin(simTime * 31) * sk, Math.cos(simTime * 27) * sk * 0.6, 0);

  if (mode === 'behind') {
    const u = user() || h;
    const face = u ? u.face : 0;
    const bx = Math.sin(face), bz = Math.cos(face);
    const dist = 5.6 + (cam.zoom - 1) * 2;
    const tx = (u ? u.pos.x : _foc.x) - bx * dist;
    const tz = (u ? u.pos.z : _foc.z) - bz * dist;
    const ty = 2.55 + ((u && u.y) || 0) * 0.4;
    cam.x = springCrit(cam.x, 'vx', tx, dt, trans ? 1.2 : 2.2);
    cam.y = springCrit(cam.y, 'vy', ty, dt, 1.8);
    cam.z = springCrit(cam.z, 'vz', tz, dt, trans ? 1.2 : 2.2);
    camera.fov = 50;
    camera.updateProjectionMatrix();
    camera.position.set(cam.x + cam.sh.x, cam.y + cam.sh.y, cam.z);
    const lx = (u ? u.pos.x : _foc.x) + bx * 3.2;
    const lz = (u ? u.pos.z : _foc.z) + bz * 3.2;
    _look.set(lerp(lx, hoop.x, 0.18), 1.4 + ((u && u.y) || 0) * 0.3, lerp(lz, hoop.z, 0.18));
    camera.lookAt(_look);
    return;
  }

  if (mode === 'park') {
    // r1 PARK cam (pickup-game look): high on the court's long axis behind the offense, looking down the floor at the
    // attacking rim, so the whole half court reads like a playground run. Swings to the other end on a change of possession.
    const D = 13.6 + (cam.zoom - 1) * 4;
    let tx = hoop.x - s * D;
    tx = s > 0 ? Math.min(tx, _foc.x - s * 6.5) : Math.max(tx, _foc.x - s * 6.5); // stay behind the ball in transition
    const tz = _foc.z * 0.42 + cam.leadZ;
    const ty = 7.4 + (cam.zoom - 1) * 2.5;
    cam.x = springCrit(cam.x, 'vx', tx, dt, trans ? 0.9 : 1.6);
    cam.y = springCrit(cam.y, 'vy', ty, dt, 1.4);
    cam.z = springCrit(cam.z, 'vz', tz, dt, trans ? 1.0 : 1.6);
    const hfovP = 58 * cam.zoom;
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hfovP / 2)) / Math.max(innerWidth / innerHeight, 1.15)));
    camera.updateProjectionMatrix();
    camera.position.set(cam.x + cam.sh.x, cam.y + cam.sh.y, cam.z);
    cam.lookX = springCrit(cam.lookX, 'vLookX', lerp(_foc.x, hoop.x, 0.45), dt, trans ? 1.0 : 1.7);
    _look.set(cam.lookX, dunker ? 2.1 : 1.35, lerp(cam.z, _foc.z, 0.6));
    camera.lookAt(_look);
    return;
  }
  const y0 = mode === 'close' ? 5.6 : 7.9;
  const z0 = mode === 'close' ? HW + 10.2 : HW + 14.8;
  const hfov = (mode === 'close' ? 40 : 33) * cam.zoom;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hfov / 2)) / Math.max(innerWidth / innerHeight, 1.15)));
  camera.updateProjectionMatrix();
  camera.position.set(
    cam.lookX - cam.tilt * (mode === 'close' ? 0.55 : 0.85) + cam.sh.x,
    y0 + (cam.zoom - 1) * (mode === 'close' ? 1.4 : 2.0) + cam.sh.y,
    z0 + (cam.zoom - 1) * (mode === 'close' ? 2.2 : 3.2)
  );
  _look.set(cam.lookX + cam.tilt * 0.35, cam.lookY, cam.lookZ);
  if (game.replay && game.replay.shooter) {
    const rp = game.replay.shooter;
    const hoop = HOOP[rp.team];
    const side = Math.sign(camera.position.z) || 1;
    const tR = Math.min(1, game.replay.t / 0.35);
    const tx = lerp(rp.pos.x, hoop.x, 0.42);
    const ty = 3.15;
    const tz = hoop.z + side * 8.2;
    const k = 0.18 + 0.22 * tR; camera.position.x = lerp(camera.position.x, tx, k); camera.position.y = lerp(camera.position.y, ty, k); camera.position.z = lerp(camera.position.z, tz, k);
    _look.set(lerp(rp.pos.x, hoop.x, 0.55), 2.15 + (rp.y || 0) * 0.3, lerp(rp.pos.z, hoop.z, 0.4));
    camera.fov = lerp(camera.fov, 38, 0.2);
    camera.updateProjectionMatrix();
  }
  camera.lookAt(_look);
}
function setReplayBug(on) {
  const el = $('replaybug'); if (!el) return;
  el.classList.toggle('hidden', !on);
}
function skipReplay() {
  if (!game.replay) return false;
  game.replay = null; game.pendingReplay = null;
  if (!game.dunkCam) game.timeScale = 1;
  setReplayBug(false);
  if (typeof flushInbound === 'function') flushInbound();
  return true;
}
function startDunkReplay(shooter) {
  if (!shooter || game.replay || game.state === 'menu') return;
  if (shooter.sd && shooter.sd.bb) { game.timeScale = 1; return; } // v3z: no post-dunk slow-mo — the drop/landing plays at real speed
  game.replay = { t: 0, D: 1.7, shooter };
  game.timeScale = 0.42;
  setReplayBug(true);
}
function maybeStartDunkReplay(shooter) {
  if (!shooter) return;
  if (typeof isAutoSkip === 'function' && isAutoSkip()) return;
  if (game.dunkCam) game.pendingReplay = shooter;
  else startDunkReplay(shooter);
}
function tickReplay(rdt) {
  if (!game.replay) return;
  game.replay.t += rdt;
  if (game.replay.t >= game.replay.D) skipReplay();
}

// ------------------------------------------------------------------ game lifecycle
function buildTeams() {
  for (const p of players) { world.remove(p.g); p.model.traverse(o => { const u = o.isMesh && o.material && o.material.userData && o.material.userData.u; const tex = u && u.uNumTex && u.uNumTex.value; if (tex && tex.dispose) tex.dispose(); }); }
  players.length = 0;
  for (let t = 0; t < 2; t++) for (let i = 0; i < 5; i++) {
    const p = new Player(t, i, TEAMS[t].players[i]);
    p.intent = { x: 0, z: 0, turbo: false, idle: 9 }; p.ai = { t: V3(), turbo: false, face: null };
    p.prevPos = V3(); p.prevY = 0; p.prevFace = 0; players.push(p);
  }
  // ring under user
  if (!userRing) {
    userRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.52, 40), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffd27a).multiplyScalar(2), transparent: true, opacity: 0.85, depthWrite: false }));
    userRing.rotation.x = -Math.PI / 2; world.add(userRing);
    handRing = new THREE.Mesh(new THREE.RingGeometry(0.38, 0.44, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false }));
    handRing.rotation.x = -Math.PI / 2; world.add(handRing);
  }
  // refresh team-colored props
  drawCourt(); if (typeof updateCourtside === 'function') updateCourtside(); hoopParts.forEach((hp, h) => { const c = new THREE.Color(h === 0 ? TEAMS[1].primary : TEAMS[0].primary); if (hp.trim) hp.trim.material.color.copy(c); });
  $('matchup').textContent = `${TEAMS[0].name.toUpperCase()} vs ${TEAMS[1].name.toUpperCase()}`;
}
let userRing = null, handRing = null;
function resetPositions(opts) {
  const keep = !!(opts && opts.keep);
  const possTeam = (opts && opts.poss != null) ? opts.poss : 0;
  const how = (opts && opts.how) || (keep ? 'inbound' : 'start');
  for (const p of players) {
    const s = attackSign(p.team);
    const sp = p.team === 0 ? [[-6.5, 0], [-3, -5], [-3, 5], [-1.5, -2], [-1, 2.5]][p.idx] : [[-1, 0.5], [1.5, -4.5], [3, 5], [4.5, -2], [6.5, 1]][p.idx];
    p.pos.set(sp[0], 0, sp[1]); p.vel.set(0, 0, 0); p.y = 0; p.vy = 0; p.state = 'move'; p.stun = 0; p.move = null; p.pivotOn = false; p.liveDribble = true; p.gathering = false; p.gatherSteps = 0; p.pivot.rotation.set(0, 0, 0); p.pivot.position.set(0, 0, 0);
    p.face = Math.atan2(s, 0); p.turbo = 1; p.holdT = 0; p.cutT = 0; p.screen = 0; p.bumpT = 0; p._footLock = null;
    p.plantT = 0; p.planted = false; p.landT = 0; p.stumbleT = 0; p.boxOut = 0; p._escT = 0; p._stuckT = 0; p._stuckX = null; p._ct = null;
    if (!keep) {
      p.streak = 0; p.threeStreak = 0; p.onFire = false; p.fireOpp = 0; p.fatigue = 0; p.fouls = 0;
      p.stats = { pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, dnk: 0 };
    }
    for (const k in p.poseT) p.poseT[k] = 0;
    p.cheerUntil = 0; p.missUntil = 0; p.reachUntil = 0;
    if (!keep) { for (const k in p.pose) p.pose[k] = 0; p._sm = null; p._armCorr = null; }
    p.prevPos.copy(p.pos); p.prevFace = p.face; p.imps = null; p._route = null;
    if (p.g) { p.g.position.set(p.pos.x, p.y, p.pos.z); p.g.rotation.y = p.face; if (p.model) p.model.updateMatrixWorld(true); }
  }
  const pg = teamOf(possTeam)[0] || players.find(q => q.team === possTeam) || players[0];
  ball.pos.set(pg.pos.x, 1, pg.pos.z); ball.prev.copy(ball.pos); ball.vel.set(0, 0, 0);
  ball.shot = null; ball.pass = null; ball.state = 'held';
  giveBall(pg, how); game.userIdx = (pg && pg.team === 0) ? pg.id : 0;
  game.poss = possTeam; game.possT = 0; game.shotClock = 24;
}
function isAutoSkip() { return !!(simLock || game.autoplay || window.__autoplay); }
function periodLabel() {
  if (game.sudden) return 'SD';
  if (game.overtime) return 'OT';
  return 'Q' + (game.quarter || 1);
}
function shotClockOff() { return !!(game.sudden || game.clock < 24); }
function showHalftime(on) {
  const el = $('halftime'); if (!el) return;
  if (on) {
    const sc = $('htscore');
    if (sc) sc.textContent = `${TEAMS[0].abbr} ${game.score[0]}  —  ${game.score[1]} ${TEAMS[1].abbr}`;
    el.classList.remove('hidden');
  } else el.classList.add('hidden');
}
// v3o SMOOTH: broadcast dip-to-black for period breaks and the menu→tip cut. The scene (not the HUD/scorebug) fades to
// black over the last 0.45 s of a break, players/ball/camera are reset while black, then it fades back in (0.5 s), so the
// quarter-start reposition is never seen as a teleport. Autoplay/sim harnesses skip breaks and never dip.
let _dipEl = null, _dipOut = 0, _dipDur = 0.5, _dipLast = -1;
function dipSet(o) {
  if (!_dipEl) { _dipEl = document.createElement('div'); _dipEl.id = 'dip'; _dipEl.style.cssText = 'position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;z-index:4'; document.body.appendChild(_dipEl); }
  o = Math.round(clamp(o, 0, 1) * 100) / 100; if (o !== _dipLast) { _dipLast = o; _dipEl.style.opacity = String(o); }
}
function dipFadeIn(dur) { _dipDur = dur; _dipOut = dur; dipSet(1); for (let i = 0; i < 30; i++) updateCamera(0.2); }
function tickDip(dt) { if (_dipOut > 0) { _dipOut = Math.max(0, _dipOut - dt); const u = _dipOut / _dipDur; dipSet(u * u * (3 - 2 * u)); } }
function tickBreak(dt) {
  game.breakT = (game.breakT || 0) - dt;
  if (!isAutoSkip()) { const u = clamp(1 - (game.breakT - 0.05) / 0.45, 0, 1); dipSet(u * u * (3 - 2 * u)); }
  if (game.breakT <= 0 || isAutoSkip()) finishBreak();
}
function beginBreak(kind, dur) {
  game.breakKind = kind;
  if (isAutoSkip()) { finishBreak(); return; }
  game.state = 'break';
  game.breakT = dur;
  showHalftime(kind === 'halftime');
}
function finishBreak() {
  const dip = !isAutoSkip() && game.state === 'break';
  finishBreak0();
  if (dip) dipFadeIn(0.5);
}
function finishBreak0() {
  showHalftime(false);
  const kind = game.breakKind;
  game.breakKind = null;
  game.periodPending = false;
  game._endingPeriod = false;
  if (kind === 'sudden') {
    game.sudden = true; game.overtime = true; game.state = 'play'; game.clock = 0; game.shotClock = 24;
    resetPositions({ keep: true, poss: game.arrow, how: 'inbound' });
    game.arrow = opp(game.arrow);
    callout('SUDDEN DEATH', 'next bucket wins', 1600);
    updateScoreHUD();
    return;
  }
  if (kind === 'ot') {
    game.overtime = true; game.quarter = 5; game.clock = 60; game.shotClock = 24; game.sudden = false;
    game.state = 'play'; game.teamFouls = [0, 0]; game.ft = null; game.inbound = null; game.pendingFoul = null; game._queuedInbound = null;
    resetPositions({ keep: true, poss: game.arrow, how: 'inbound' });
    if (typeof startInbound === 'function') { ball.owner = null; startInbound(game.arrow, 'sideline'); }
    game.arrow = opp(game.arrow);
    callout('OVERTIME', '1:00', 1400);
    updateScoreHUD();
    return;
  }
  // Next quarter (after Q1–Q3).
  game.quarter = (game.quarter || 1) + 1;
  game.clock = 180; game.shotClock = 24; game.state = 'play'; game.teamFouls = [0, 0]; game.ft = null; game.inbound = null; game.pendingFoul = null; game._queuedInbound = null;
  resetPositions({ keep: true, poss: game.arrow, how: 'inbound' });
  // hooper26: quarters 2–4 start with a real sideline inbound at midcourt (was: ball appears in the PG's hands).
  if (typeof startInbound === 'function') { ball.owner = null; startInbound(game.arrow, 'sideline'); }
  game.arrow = opp(game.arrow);
  callout('START OF Q' + game.quarter, '', 900);
  updateScoreHUD();
}
function periodInFlight() {
  if (game.state === 'ft' || (game.ft && game.ft.active)) return true;
  if (ball.shot && (ball.state === 'air' || (ball.owner && (ball.owner.state === 'shoot' || ball.owner.state === 'dunk' || ball.owner.state === 'oop')))) return true;
  for (const p of players) {
    if (p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop') return true;
  }
  return false;
}
function endPeriod() {
  if (game._endingPeriod || game.state === 'over') return;
  game._endingPeriod = true;
  game.clock = 0;
  game.periodPending = false;
  game.dunkCam = null; game.timeScale = 1;
  if (typeof skipReplay === 'function') skipReplay();
  AU.sfx('buzzer');
  const q = game.quarter || 1;
  if (!game.overtime && q < 4) {
    callout('END OF Q' + q, '', 1400);
    beginBreak(q === 2 ? 'halftime' : 'quarter', q === 2 ? 2.6 : 1.6);
  } else if (!game.overtime && q === 4) {
    if (game.score[0] === game.score[1]) {
      callout('END OF Q4', 'OVERTIME', 1400);
      beginBreak('ot', 1.8);
    } else {
      callout('END OF Q4', 'FINAL', 1400);
      endGame();
    }
  } else if (game.overtime && !game.sudden) {
    if (game.score[0] === game.score[1]) {
      callout('END OF OT', 'SUDDEN DEATH', 1500);
      beginBreak('sudden', 1.4);
    } else {
      callout('END OF OT', 'FINAL', 1400);
      endGame();
    }
  }
  game._endingPeriod = false;
}
// v2y: off-ball AI traffic gives the sprinting human a lane. Teammates (and opponents who aren't his man, when he is
// off the ball) inside a 3 m x 1.1 m corridor ahead of him drift sideways out of it instead of being bulldozed — the
// glancing body-on-body shoves were jerking his line (gait lat-bob) and read as players walking into each other.
function yieldToUser(dt) {
  if (game.state !== 'play') return;
  const u = players[game.userIdx]; if (!u || !isHumanUser(u) || u.state !== 'move') return;
  const us = Math.hypot(u.vel.x, u.vel.z); if (us < 2.8) return;
  const fx = u.vel.x / us, fz = u.vel.z / us;
  for (const p of players) {
    if (p === u || p.hasBall || p.state !== 'move' || (p.screen || 0) > 0 || (p.boxOut || 0) > 0 || p.postUp) continue;
    if (p.team !== u.team && (u.hasBall || p._man === u)) continue;
    const dx = p.pos.x - u.pos.x, dz = p.pos.z - u.pos.z;
    const ah = dx * fx + dz * fz; if (ah < 0.2 || ah > 3.0) continue;
    const lat = dx * -fz + dz * fx; if (Math.abs(lat) > 1.1) continue;
    const s = lat >= 0 ? 1 : -1, k = (1 - Math.abs(lat) / 1.1) * (1 - ah / 3.2);
    p._yieldX = -fz * s * (0.45 + 0.75 * k); p._yieldZ = fx * s * (0.45 + 0.75 * k); p._yieldT = simTime + 0.12; // read by stepPlayer's AI intent
  }
}
function startGame() {
  AU.unlock();
  ['menu', 'over', 'pause', 'controls'].forEach(id => $(id).classList.add('hidden'));
  game.autoplay = !!window.__autoplay; game.aiLog = []; game.score = [0, 0]; game.clock = 180; game.shotClock = 24; game.sudden = false; game.overtime = false; game.quarter = 1; game.arrow = 1; game.periodPending = false; game.breakKind = null; game.breakT = 0; game.state = 'play'; game.possT = 0; game.poss = 0; game.play = null; game.freelance = null; game.timeScale = 1; game.dunkCam = null; game.replay = null; game.pendingReplay = null; game.lightPulse = 0; game.teamFouls = [0, 0]; game.ft = null; game.inbound = null; game.pendingFoul = null; game._queuedInbound = null; game.foulLock = 0; game.pbp = []; game._pauseFrom = null; setReplayBug(false);
  const pbpEl = $('pbp'); if (pbpEl) { pbpEl.textContent = ''; pbpEl.classList.remove('on', 'big'); }
  showHalftime(false);
  resetPositions({ keep: false, poss: 0, how: 'start' }); updateScoreHUD();
  dipFadeIn(0.6); // v3o: menu → tip-off fades in from black with the camera already framed
  $('hud').classList.remove('hidden');
  document.body.classList.add('playok');
  $('touch').classList.toggle('hidden', !IS_TOUCH || pad.idx !== null); $('padhint').classList.toggle('hidden', pad.idx === null);
  if ($('target')) $('target').textContent = '4 × 3:00';
  if ($('period')) $('period').textContent = 'Q1';
  AU.crowd(0.35);
  warmupRender();
  last = performance.now(); acc = 0;
}
function warmupRender() {
  try {
    for (const p of players) {
      if (!p.act) continue;
      for (const n of Object.keys(p.act)) {
        const a = p.act[n]; if (!a) continue;
        const w = a.getEffectiveWeight();
        a.enabled = true; a.setEffectiveWeight(1); a.time = Math.min(0.12, a.getClip() ? a.getClip().duration * 0.25 : 0.1);
      }
      if (p.mixer) p.mixer.update(0.08);
      for (const n of Object.keys(p.act)) { const a = p.act[n]; if (a) a.setEffectiveWeight(n === 'idle' ? 1 : 0); }
    }
    if (renderer && scene && camera) {
      // hooper26: compile every program up front, including objects that start hidden (fire, replay, FX), so the first
      // dunk / fire / replay does not stall on a shader compile mid-game.
      const hidden = []; scene.traverse(o => { if (o.visible === false) { hidden.push(o); o.visible = true; } });
      try { renderer.compile(scene, camera); } finally { for (const o of hidden) o.visible = false; }
    }
    renderer.render(scene, camera);
  } catch (e) { /* warmup is best-effort */ }
}
function endGame() {
  if (game.state === 'over') return;
  game.state = 'over'; AU.sfx('buzzer'); AU.fireLoop(false); skipReplay(); $('meter').classList.add('hidden'); if ($('firebadge')) $('firebadge').classList.add('hidden');
  const w = game.score[0] > game.score[1] ? 0 : 1;
  $('overtitle').textContent = `${TEAMS[w].name.toUpperCase()} WIN!`;
  $('overscore').textContent = `${TEAMS[0].abbr} ${game.score[0]} — ${game.score[1]} ${TEAMS[1].abbr}`;
  const jerseyTint = t => { const c = new THREE.Color(TEAMS[t].primary); return (c.r * 0.3 + c.g * 0.5 + c.b * 0.2) < 0.35 ? new THREE.Color(TEAMS[t].secondary || '#fff').getStyle() : TEAMS[t].primary; };
  const rows = players.slice().sort((a, b) => b.stats.pts - a.stats.pts).map(p => `<tr><td style="color:${jerseyTint(p.team)}">${TEAMS[p.team].abbr}</td><td>#${p.pd.num} ${p.pd.name}</td><td>${p.stats.pts}</td><td>${p.stats.reb}</td><td>${p.stats.ast}</td><td>${p.stats.stl}</td><td>${p.stats.blk}</td><td>${p.stats.dnk}</td></tr>`).join('');
  $('board').innerHTML = `<tr><th></th><th>PLAYER</th><th>PTS</th><th>REB</th><th>AST</th><th>STL</th><th>BLK</th><th>DNK</th></tr>${rows}`;
  setTimeout(() => { $('over').classList.remove('hidden'); $('touch').classList.add('hidden'); }, 1600);
}
function step(dt) {
  simTime += dt; game.possT += dt;
  if (typeof tickReactions === 'function') tickReactions();
  if (game.foulLock > 0) game.foulLock = Math.max(0, game.foulLock - dt);
  for (const p of players) if ((p.putback || 0) > 0) p.putback = Math.max(0, p.putback - dt);
  if (game.playT > 0) { game.playT -= dt; if (game.playT <= 0) game.play = null; }
  if (typeof freelanceTick === 'function') freelanceTick(dt);
  if (game.state === 'play') {
    if (!game.sudden && !game.periodPending) game.clock -= dt;
    if (!game.sudden && game.clock <= 0) {
      game.clock = 0;
      if (periodInFlight()) game.periodPending = true;
      else endPeriod();
    }
    if (game.periodPending) {
      game._pendingT = (game._pendingT || 0) + dt;
      if (!periodInFlight() || game._pendingT > 2.8) endPeriod();
    } else game._pendingT = 0;
    if (!shotClockOff() && !(ball.shot && ball.shot.rim) && !game.sudden) game.shotClock -= dt;
    if (!shotClockOff() && game.shotClock <= 0) {
      game.shotClock = 0;
      const o = ball.owner;
      if (o && o.team === game.poss && !ball.shot && !ball.pass && o.state !== 'shoot' && o.state !== 'dunk' && o.state !== 'oop') {
        callout('SHOT CLOCK', 'VIOLATION', 1000);
        const d = teamOf(opp(o.team)).filter(q => q.stun <= 0).sort((a, b) => dist2(a.pos, o.pos) - dist2(b.pos, o.pos))[0];
        // hooper26: violation = dead ball + inbound for the defense (was an instant giveBall that teleported the ball).
        if (typeof queueInbound === 'function') { if (typeof noteTurnover === 'function') noteTurnover(o); ball.owner = null; ball.vel.set(0, 0, 0); queueInbound(opp(o.team), 'sideline', { near: { x: o.pos.x, z: o.pos.z } }); }
        else if (d) giveBall(d, 'steal');
        else { ball.owner = null; game.poss = opp(game.poss); game.possT = 0; game.shotClock = 24; }
      }
    }
  }
  for (const p of players) { p.prevPos.copy(p.pos); p.prevY = p.y; p.prevFace = p.face; }
  ball.prevR = ball.prevR || V3(); ball.prevR.copy(ball.pos);
  if (typeof assignMatchups === 'function') assignMatchups();
  // v4a TRANSITION D: a change of possession re-thinks everyone within ~0.05-0.17 s (it used to wait for each player's next
  // 0.23-0.38 s think tick, then jog before the retreat sprint kicked in).
  { const pt = ball.owner ? ball.owner.team : game.poss; if (pt !== game._thinkPoss) { game._thinkPoss = pt; game._possN = (game._possN || 0) + 1; for (const p of players) p.think = Math.min(p.think, (p.team !== pt ? 0.05 : 0.08) + 0.025 * (p.idx || 0)); } }
  for (const p of players) { p.think -= dt; if (p.think <= 0) { const def = p.team !== (ball.owner ? ball.owner.team : game.poss); p.think = ((def ? 0.15 : 0.18) + Math.random() * 0.12) * PACE_THINK; if (def && p.team === 1) p.think += 0.04; aiThink(p); if (!def) spaceOffBall(p); else spaceDefense(p); } }
  if (typeof yieldToUser === 'function') yieldToUser(dt);
  for (const p of players) stepPlayer(p, dt);
  if (game.state !== 'play') return;
  // hooper35: at NBA pace off-ball players overrun the end/side lines; ease them back in bounds (≤2.5 m/s) so a
  // catch past the line isn't a 0.6–0.8 m snap by the ball-holder bounds clamp.
  for (const p of players) {
    if (p.hasBall || p.state === 'dunk' || p.state === 'oop') continue;
    const xl = HL - 0.3, zl = HW - 0.3, mv = 2.5 * dt;
    if (p.pos.x > xl) { p.pos.x = Math.max(xl, p.pos.x - mv); if (p.vel.x > 0) p.vel.x = 0; } else if (p.pos.x < -xl) { p.pos.x = Math.min(-xl, p.pos.x + mv); if (p.vel.x < 0) p.vel.x = 0; }
    if (p.pos.z > zl) { p.pos.z = Math.max(zl, p.pos.z - mv); if (p.vel.z > 0) p.vel.z = 0; } else if (p.pos.z < -zl) { p.pos.z = Math.min(-zl, p.pos.z + mv); if (p.vel.z < 0) p.vel.z = 0; }
  }
  collide();
  if (typeof applyUnstuckSlides === 'function') applyUnstuckSlides();
  if (game.state !== 'play') return;
  stepBall(dt);
  if (typeof ballWatchdog === 'function') ballWatchdog(dt);
}

const _rbSave = V3(), _rbPos = V3(), _rbPrev = V3(); let _rbHad = false;
const _rbJ = new THREE.Vector3(), _rbOffV = new THREE.Vector3(); let _rbOffT = 0.12, _rbOffA = 0, _rbOffH = 0, _rbLastO = null;
function renderBall(alpha, rdt) {
  const o = ball.owner;
  const prevR = ball.prevR || ball.pos;
  let solved = false;
  if (o && o.state !== 'shoot' && o.state !== 'dunk' && o.state !== 'oop' && !(o.move && o.move.type === 'nutmeg') && o.g && game.state === 'play') {
    dribLead = alpha * STEP;
    _rbSave.copy(ball.pos); _rbPos.copy(o.pos); o.pos.set(o.g.position.x, o.pos.y, o.g.position.z);
    const f0 = o.face; o.face = o.g.rotation.y - (o.spinOff || 0);
    try { dribbleBall(o, 0); solved = Number.isFinite(ball.pos.x) && ball.pos.distanceTo(_rbSave) < 0.8; } catch (e) { solved = false; }
    dribLead = 0;
    if (solved) ballMesh.position.copy(ball.pos);
    o.pos.copy(_rbPos); o.face = f0; ball.pos.copy(_rbSave);
  }
  if (!solved) ballMesh.position.lerpVectors(prevR, ball.pos, alpha);
  // v3m SMOOTH: ball render inertialization — when the drawn ball would jump further than its velocity allows (inbound
  // release from the hand, dead-ball hand-off to the inbounder, loose-ball owner changes), the old drawn spot is kept as
  // an offset that eases out (0.12 s for small pops, a 0.42 s toss arc for long hand-offs). Render-only; sim untouched.
  {
    if (_rbOffA > 0) _rbOffA = Math.max(0, _rbOffA - rdt);
    let u = _rbOffA > 0 ? _rbOffA / _rbOffT : 0, e = u * u * (3 - 2 * u);
    _rbJ.copy(ballMesh.position).addScaledVector(_rbOffV, e); _rbJ.y += _rbOffH * 4 * e * (1 - e);
    const vexp = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z) * Math.min(rdt, 0.05);
    const d = _rbHad ? _rbJ.distanceTo(_rbPrev) : 0;
    if (d > vexp + 0.25 && d < 30 && game.state !== 'menu' && (!o || o !== _rbLastO || game.state !== 'play')) {
      _rbOffV.copy(_rbPrev).sub(ballMesh.position); _rbOffT = d > 3 ? 0.42 : 0.12; _rbOffA = _rbOffT; _rbOffH = d > 3 ? Math.min(1.6, d * 0.12) : 0;
      _rbJ.copy(_rbPrev); game._rbInertN = (game._rbInertN || 0) + 1;
    }
    if (_rbOffA === 0) _rbOffV.set(0, 0, 0);
    ballMesh.position.copy(_rbJ); _rbLastO = o;
  }
  // render-side continuity: never let the drawn ball jump more than a hard dribble allows in one frame
  if (o && _rbHad) {
    const mx = Math.max(0.05, ((o.catchT || 0) > 0 ? 22 : 16) * Math.min(rdt, 0.05));
    const d = ballMesh.position.distanceTo(_rbPrev);
    if (d > mx && d < 6) ballMesh.position.lerpVectors(_rbPrev, ballMesh.position, mx / d);
  }
  _rbPrev.copy(ballMesh.position); _rbHad = true;
}
// ------------------------------------------------------------------ main loop
let last = performance.now(), acc = 0, fpsAcc = 0, fpsN = 0, prT = 0, frameMsAvg = 16.7, qDropWait = 0;
const fpsLog = [], frameMsLog = [];
// hooper29 frame pacing: vsync-snapped + EMA-smoothed dt (clamped), so a 16.2/17.1 ms rAF wobble doesn't alternate
// 2/3 sim sub-steps; the snapped remainder is carried so sim time never drifts from wall time. Optional steady 30 fps
// mode (render every other vsync) on devices that cannot hold 60 — chosen at dead balls only, with hysteresis.
let dtEma = 1 / 60, dtDebt = 0, vsyncP = 1 / 60, half = false, halfOdd = false, paceT = 0;
const _vs = new Float32Array(32); let _vsI = 0, _vsN = 0;
const _frus = new THREE.Frustum(), _frusM = new THREE.Matrix4(), _psph = new THREE.Sphere();
function smoothDt(realDt) {
  // hooper29: keep clamped realDt directly so the 120 Hz fixed-step accumulator + render interpolation
  // stays locked to each frame's true presentation interval (no EMA lag/lurch after dropped frames);
  // steady 30 fps fallback (half mode) still skips every other vsync cleanly.
  dtEma = Math.max(0.002, Math.min(0.05, realDt));
  return dtEma;
}
function frame(now) {
  requestAnimationFrame(frame);
  if (half && (halfOdd = !halfOdd)) return; // steady 30 fps: skip every other vsync entirely (no sim, no render)
  // hooper28: never a negative dt (the first rAF timestamp can predate the performance.now() taken at load; a
  // negative dt makes every exponential damp diverge)
  const realDt = (now - last) / 1000 || 0.016; const rdt = smoothDt(realDt); last = Math.max(last, now);
  if (realDt < 0.25) {
    fpsAcc += realDt; fpsN++;
    frameMsLog.push(realDt * 1000); if (frameMsLog.length > 240) frameMsLog.shift();
    if (fpsAcc >= 1) { game.fps = fpsN / fpsAcc; fpsLog.push(game.fps); if (fpsLog.length > 120) fpsLog.shift(); fpsAcc = 0; fpsN = 0; }
  }
  // hooper29: adaptive resolution is hysteresis-only and applied at DEAD BALLS only (inbound / FT / break) — never a
  // canvas resize or shader rebuild during live play. Shadow updates are no longer skipped on alternate frames
  // (that made every other frame cheaper → visible judder).
  const frameMs = Math.min(realDt, 0.2) * 1000 * (half ? 0.5 : 1);
  frameMsAvg = lerp(frameMsAvg, frameMs, 0.02); prT += rdt; paceT += rdt;
  if (prT > 6 && (game.state === 'inbound' || game.state === 'ft' || game.state === 'break') && !simLock) {
    const prFloor = (options.quality === 'low' || LITE) ? 0.8 : 1.0;
    if (frameMsAvg > 20.5 && pr > prFloor + 0.01) { pr = Math.max(prFloor, Math.round((pr - 0.25) * 4) / 4); onResize(); prT = 0; }
    // v3l SMOOTH: no 30 fps half-rate lock any more (it latched for the rest of the game on iPhone → choppy). A slow
    // device degrades resolution only (to 0.8 on LITE), and resolution comes back with hysteresis once frames are clean.
    else if (half) { half = false; paceT = 0; prT = 0; frameMsAvg = 16.7; }
    else if (frameMsAvg < 17.6 && prT > 12 && pr < prMax - 0.01) { pr = Math.min(prMax, pr + 0.25); onResize(); prT = 0; }
  }
  const T0 = performance.now(); let alpha = 1;
  if (simLock) { last = now; acc = 0; }
  else if (game.state === 'break') {
    acc += rdt; let n = 0;
    // v3o BUG: stop ticking once the break has finished (2+ sub-steps per frame called finishBreak repeatedly → Q1 jumped to Q3..Q7)
    while (acc >= STEP && n < 10 && game.state === 'break') { tickBreak(STEP); acc -= STEP; n++; }
    if (n === 10) acc = 0;
    alpha = acc / STEP;
  } else if (game.state === 'ft' || game.state === 'inbound') {
    applyInput(rdt);
    acc += rdt; let n = 0;
    while (acc >= STEP && n < 10) { tickDeadBall(STEP); acc -= STEP; n++; }
    if (n === 10) acc = 0;
    alpha = acc / STEP;
    tickReplay(rdt);
    if (typeof flushInbound === 'function') flushInbound();
  } else if (game.state === 'play' || game.state === 'over') {
    if (game.state === 'play') applyInput(rdt);
    acc += rdt * game.timeScale; let n = 0;
    while (acc >= STEP && n < 10) { step(STEP); acc -= STEP; n++; }
    if (n === 10) acc = 0;
    alpha = acc / STEP;
    if (!game.dunkCam && !game.replay) game.timeScale = damp(game.timeScale, 1, 4, rdt);
    tickReplay(rdt);
    if (typeof flushInbound === 'function') flushInbound();
  } else if (players.length && game.state === 'menu') {
    // menu attract mode: let AI play
    acc += rdt; let n = 0; while (acc >= STEP && n < 6) { step(STEP); acc -= STEP; n++; } if (n === 6) acc = 0; alpha = acc / STEP;
  }
  const T1 = performance.now(); const fdt = rdt * game.timeScale;
  tickDip(rdt);
  for (const p of players) {
    p.g.position.set(lerp(p.prevPos.x, p.pos.x, alpha), lerp(p.prevY, p.y, alpha), lerp(p.prevPos.z, p.pos.z, alpha));
  }
  _frusM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); _frus.setFromProjectionMatrix(_frusM);
  game._frameN = (game._frameN || 0) + 1;
  // v4a: POSE_SKIP (mesh matrixWorld skip in the pose loop) tried and left OFF: mesh-space readers (foot sole plant, dunk
  // clearance) went stale -> feet floated in the gait test and dunk hands popped.
  try {
  for (const p of players) {
    _psph.center.set(p.g.position.x, p.g.position.y + 1.0, p.g.position.z); _psph.radius = 1.6;
    const vis = _frus.intersectsSphere(_psph) || p === ball.owner || p.id === game.userIdx || simLock;
    p._animAcc = (p._animAcc || 0) + fdt;
    if (!vis && ((game._frameN + p.id) & 3) !== 0) { p._offscreen = true; continue; }
    const pdt = p._animAcc; p._animAcc = 0; p._offscreen = !vis;
    blendLocomotion(p, pdt);
    // hooper28: facing is interpolated by the same alpha as the root (was the latest sim facing → yaw stair-steps
    // that alternate with the number of sub-steps per frame).
    let df = p.face - (p.prevFace == null ? p.face : p.prevFace); df -= Math.round(df / (Math.PI * 2)) * Math.PI * 2;
    p.g.rotation.y = (Math.abs(df) < 1.2 ? p.face - df * (1 - alpha) : p.face) + (p.spinOff || 0);
    posePlayer(p, pdt); dunkSmooth(p, pdt); dunkClear(p); dunkArmFade(p, pdt);
  }
  } finally { POSE_SKIP.on = false; }
  const T2 = performance.now();
  // ball render — hooper28: the held/dribbled ball is re-solved from the hand pose drawn THIS frame at the
  // interpolated root (was the raw sim point computed from last frame's hand → the ball trailed/jittered vs the hand).
  renderBall(alpha, rdt);
  const bv = ball.vel;
  if (ball.spin && ball.spin.lengthSq() > 0.5 && !ball.owner) {
    _v1.copy(ball.spin);
    const w = _v1.length();
    if (w > 1e-4) { _v1.multiplyScalar(1 / w); ballMesh.rotateOnWorldAxis(_v1, w * fdt); }
  } else if (bv.lengthSq() > 0.01) {
    _v1.set(bv.z, 0, -bv.x).normalize();
    ballMesh.rotateOnWorldAxis(_v1, Math.hypot(bv.x, bv.z) / BALL_R * fdt * 0.7);
  }
  // fire
  // hooper28: the ball burns for as long as the hot player's team controls it (his dribbles, his passes, his
  // shots, a teammate's touch) and goes out only when the streak ends; flames ride the rendered ball.
  const hot = players.find(q => q.onFire);
  const fireOn = !!(hot && (ball.owner ? ball.owner.team === hot.team
    : ((ball.shot && ball.shot.shooter.team === hot.team) || (ball.lastTeam === hot.team && ball.fireT > 0))));
  if (ball.owner) ball.fireT = (hot && ball.owner.team === hot.team) ? 2.5 : 0; else if (ball.fireT > 0) ball.fireT -= rdt;
  ballU.uFire.value = damp(ballU.uFire.value, fireOn ? 1 : 0, 6, rdt); ballU.uTime.value = simTime;
  if (fireOn) emitBallFire(fdt, ballMesh.position); else _fireHad = false;
  fireLight.position.copy(ballMesh.position); fireLight.intensity = ballU.uFire.value * (3.2 + Math.sin(simTime * 31) * 0.7 + Math.sin(simTime * 17) * 0.45);
  AU.fireLoop(fireOn && game.state === 'play');
  if (typeof key !== 'undefined' && key) {
    const base = key.userData.baseI || 2.55;
    if (game.lightPulse > 0) game.lightPulse = Math.max(0, game.lightPulse - rdt * 1.85);
    key.intensity = base * (1 + (game.lightPulse || 0) * 0.62);
    if (typeof rimL !== 'undefined' && rimL) rimL.intensity = (rimL.userData.baseI || 0.85) * (1 + (game.lightPulse || 0) * 0.45);
  }
  // net, crowd, led, rings, contact shadows
  updateNets(Math.min(rdt, 1 / 30), { pos: ballMesh.position }); if (typeof updateHoops === 'function') updateHoops(Math.min(rdt, 1 / 30));
  if (typeof updateBlobs === 'function') updateBlobs();
  game.hype = Math.max(0, game.hype - rdt * 0.18); crowdU.uTime.value = simTime; crowdU.uHype.value = damp(crowdU.uHype.value, game.hype, 3, rdt);
  if (game.state === 'play' || game.state === 'ft' || game.state === 'inbound') AU.crowd(typeof crowdLevel === 'function' ? crowdLevel() : (game.state === 'ft' ? 0.2 : game.hype));
  ledTex.offset.x = (ledTex.offset.x + rdt * 0.04) % 1;
  const u = user();
  if (u && userRing) { userRing.visible = game.state === 'play' || game.state === 'ft' || game.state === 'inbound'; userRing.position.set(u.g.position.x, 0.012, u.g.position.z); userRing.material.opacity = 0.6 + Math.sin(simTime * 6) * 0.25; userRing.scale.setScalar(u.radius / 0.36); }
  if (handRing) { const h = ball.owner; handRing.visible = !!h && h !== u && (game.state === 'play' || game.state === 'ft' || game.state === 'inbound'); if (h) handRing.position.set(h.g.position.x, 0.011, h.g.position.z); }
  updateCamera(rdt);
  if (game.state === 'play' || game.state === 'ft' || game.state === 'inbound') hudFrame();
  pU.uTime.value = simTime; pU.uScale.value = renderer.domElement.height * 0.5 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  flushParticles();
  const T3 = performance.now();
  try {
    if (composer && options.quality === 'high') composer.render(); else renderer.render(scene, camera);
  } catch (err) {
    console.warn('Render failed, dropping to Medium', err);
    options.quality = 'medium';
    try { RO.saveOptions(options); } catch (e) {}
    try { if (typeof syncOptionsUI === 'function') syncOptionsUI(); renderer.render(scene, camera); } catch (e) {}
  }
  const T4 = performance.now(); prof.sim = lerp(prof.sim, T1 - T0, 0.1); prof.anim = lerp(prof.anim, T2 - T1, 0.1); prof.misc = lerp(prof.misc, T3 - T2, 0.1); prof.render = lerp(prof.render, T4 - T3, 0.1);
}
const prof = { sim: 0, anim: 0, misc: 0, render: 0 };
const fpsEl = /[?&]fps=1/.test(location.search) ? Object.assign(document.body.appendChild(document.createElement('div')), { id: 'fpsbox' }) : null;
if (fpsEl) setInterval(() => { fpsEl.textContent = `${(game.fps || 0).toFixed(0)} fps · res ${pr.toFixed(2)}x · ${options.quality} · js ${(prof.sim + prof.anim + prof.misc).toFixed(1)}ms`; }, 500);

// ------------------------------------------------------------------ menus & boot
function syncOptionsUI() {
  if (!QTIERS[options.quality]) options.quality = IS_MOBILE ? 'medium' : 'high';
  for (const id of ['opt-quality', 'opt-quality-pause']) { const el = $(id); if (el) el.value = options.quality; }
  $('opt-autoswitch').value = options.autoSwitch ? '1' : '0'; $('opt-sound').value = options.sound ? '1' : '0';
  if (!['broadcast', 'close', 'behind', 'park'].includes(options.camera)) options.camera = 'broadcast';
  for (const id of ['opt-camera', 'opt-camera-pause']) { const el = $(id); if (el) el.value = options.camera; }
  for (const id of ['opt-feel', 'opt-feel-pause']) { const el = $(id); if (el) el.value = options.feel || 'balanced'; }
  if (!options.kits) options.kits = ['home', 'home'];
  const k0 = $('opt-kit0'), k1 = $('opt-kit1');
  if (k0) k0.value = options.kits[0] === 'away' ? 'away' : 'home';
  if (k1) k1.value = options.kits[1] === 'away' ? 'away' : 'home';
}
function onKitChange() {
  options.kits = [($('opt-kit0') && $('opt-kit0').value) || 'home', ($('opt-kit1') && $('opt-kit1').value) || 'home'];
  RO.saveOptions(options);
  RO.applyMatchup(TEAMS, options); redrawBoards(); syncTeamLabels();
  if (XBOT) { buildTeams(); if (game.state !== 'play') resetPositions(); updateScoreHUD(); }
  else $('matchup').textContent = `${TEAMS[0].name.toUpperCase()} vs ${TEAMS[1].name.toUpperCase()}`;
}
syncOptionsUI();
function onQualityChange(e) { options.quality = e.target.value; userQ = options.quality; qDropWait = 0; RO.saveOptions(options); applyQuality(); }
$('opt-quality').onchange = onQualityChange;
$('opt-quality-pause').onchange = onQualityChange;
$('opt-autoswitch').onchange = e => { options.autoSwitch = e.target.value === '1'; RO.saveOptions(options); };
$('opt-sound').onchange = e => { options.sound = e.target.value === '1'; RO.saveOptions(options); AU.setEnabled(options.sound); };
function onCameraChange(e) { options.camera = e.target.value; RO.saveOptions(options); syncOptionsUI(); if (cam) cam.transT = Math.max(cam.transT, 0.4); }
if ($('opt-camera')) $('opt-camera').onchange = onCameraChange;
if ($('opt-camera-pause')) $('opt-camera-pause').onchange = onCameraChange;
function onFeelChange(e) { options.feel = FEEL_PRESETS[e.target.value] ? e.target.value : 'balanced'; RO.saveOptions(options); applyFeel(options.feel); syncOptionsUI(); }
for (const id of ['opt-feel', 'opt-feel-pause']) if ($(id)) $(id).onchange = onFeelChange;
$('opt-kit0').onchange = onKitChange; $('opt-kit1').onchange = onKitChange;
const playAnyway = () => document.body.classList.add('playok');
if ($('playanyway')) $('playanyway').addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); playAnyway(); AU.unlock(); }, { passive: false });
// v2: PLAY opens the team-select screen (30 cities); START applies the pair (tint-only kits) and tips off.
function syncTeamLabels() {
  const l0 = $('opt-kit0') && $('opt-kit0').parentElement, l1 = $('opt-kit1') && $('opt-kit1').parentElement;
  const lab = (el, t) => { if (!el) return; const tn = el.firstChild; if (tn && tn.nodeType === 3) tn.nodeValue = TEAMS[t].name.toUpperCase() + ' '; };
  lab(l0, 0); lab(l1, 1);
  for (const [id, t] of [['opt-kit0', 0], ['opt-kit1', 1]]) { const s = $(id); if (!s) continue; s.options[0].text = 'HOME'; s.options[1].text = 'AWAY (WHITE)'; if (TEAMS[t].fid === 'POR') { s.options[0].text = 'HOME (WHITE)'; s.options[1].text = 'AWAY (BLACK)'; } if (TEAMS[t].fid === 'LAL') { s.options[0].text = 'HOME (GOLD)'; s.options[1].text = 'AWAY (PURPLE)'; } }
  $('matchup').textContent = `${TEAMS[0].name.toUpperCase()} vs ${TEAMS[1].name.toUpperCase()}`;
}
function applyTeamsNow() { RO.applyMatchup(TEAMS, options); redrawBoards(); syncTeamLabels(); if (XBOT) { buildTeams(); resetPositions(); } updateScoreHUD(); }
syncTeamLabels();
$('play').onclick = () => { $('menu').classList.add('hidden'); RO.openTeamSelect(options, () => { applyTeamsNow(); startGame(); }, () => $('menu').classList.remove('hidden')); };
$('again').onclick = startGame;
$('tomenu').onclick = () => { $('over').classList.add('hidden'); $('hud').classList.add('hidden'); $('menu').classList.remove('hidden'); game.state = 'menu'; resetPositions(); };
$('resume').onclick = togglePause;
$('quit').onclick = () => { $('pause').classList.add('hidden'); $('hud').classList.add('hidden'); $('touch').classList.add('hidden'); $('menu').classList.remove('hidden'); game.state = 'menu'; AU.fireLoop(false); resetPositions(); };
$('pausebtn').addEventListener('pointerdown', e => { e.preventDefault(); togglePause(); });
// hooper24 freelance picker: one small HUD chip that cycles AUTO → 5-OUT → 4-OUT 1-IN → SPREAD PNR → HORNS.
const FL_PICKS = [['auto', 'PLAY: AUTO'], ['motion5', 'PLAY: 5-OUT'], ['four1', 'PLAY: 4-1'], ['spread', 'PLAY: PNR'], ['horns', 'PLAY: HORNS'], ['floppy', 'PLAY: FLOPPY'], ['hammer', 'PLAY: HAMMER']];
function cycleFreelancePick() {
  const i = (FL_PICKS.findIndex(x => x[0] === (game.flPick || 'auto')) + 1) % FL_PICKS.length;
  game.flPick = FL_PICKS[i][0] === 'auto' ? null : FL_PICKS[i][0];
  const el = $('flbtn'); if (el) el.textContent = FL_PICKS[i][1];
  const o = ball.owner;
  if (game.flPick && o && o.team === 0 && game.state === 'play' && Math.sign(o.pos.x || 1) === attackSign(0)) startFreelance(0, game.flPick);
  else if (typeof playPop === 'function') playPop(FL_PICKS[i][1], 900);
}
if ($('flbtn')) $('flbtn').addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); cycleFreelancePick(); });
$('rosterbtn').onclick = () => RO.openRosterEditor(t => { TEAMS = RO.applyMatchup(t, options); redrawBoards(); syncTeamLabels(); buildTeams(); resetPositions(); updateScoreHUD(); });
$('controlsbtn').onclick = () => { buildControlsTable(); $('controls').classList.remove('hidden'); };
$('ctlclose').onclick = () => $('controls').classList.add('hidden');
// touch layout editor
let drag = null;
$('layoutbtn').onclick = () => { document.body.classList.add('editing'); $('layout').classList.remove('hidden'); $('touch').classList.remove('hidden'); $('menu').classList.add('hidden'); $('lscale').value = layout.scale; };
$('lscale').oninput = e => { layout.scale = Number(e.target.value); applyLayout(); };
$('lreset').onclick = () => { layout = JSON.parse(JSON.stringify(DEF_LAYOUT)); $('lscale').value = 1; applyLayout(); };
$('lsave').onclick = () => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch (e) {} document.body.classList.remove('editing'); $('layout').classList.add('hidden'); $('touch').classList.add('hidden'); $('menu').classList.remove('hidden'); };
document.querySelectorAll('#touch .ctl').forEach(el => {
  el.addEventListener('pointerdown', e => { if (!document.body.classList.contains('editing')) return; e.preventDefault(); drag = { el, x: e.clientX, y: e.clientY, p: (layout.pos[el.dataset.id] || DEF_LAYOUT.pos[el.dataset.id]).slice() }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', e => { if (!drag || drag.el !== el) return; const p = [clamp(drag.p[0] - (e.clientX - drag.x), 0, innerWidth - 60), clamp(drag.p[1] - (e.clientY - drag.y), 0, innerHeight - 100)]; layout.pos[el.dataset.id] = p; applyLayout(); });
  el.addEventListener('pointerup', () => { drag = null; });
});
document.addEventListener('gesturestart', e => e.preventDefault());
document.addEventListener('touchmove', e => { if (!e.target.closest('#rbody') && !e.target.closest('#ctltable') && !e.target.closest('.ts-grid')) e.preventDefault(); }, { passive: false });
if (navigator.standalone || matchMedia('(display-mode: fullscreen)').matches) $('a2hs').style.display = 'none';
if (!IS_TOUCH) $('a2hs').style.display = 'none';

{
  const bootGame = (err) => {
    if (err || !XBOT) { $('play').textContent = 'LOAD ERROR'; console.error(err); return; }
    buildTeams(); resetPositions(); try { applyQuality(); } catch (e) { options.quality = 'medium'; try { RO.saveOptions(options); } catch (e2) {} applyQuality(); }
    // hooper29: precompile every program up front (players, fire ball shader, particles, rings) so the first
    // dunk / fire / replay doesn't stall on a shader link mid-play.
    try { const fi = fireLight.intensity; fireLight.intensity = 0; renderer.compile(scene, camera); fireLight.intensity = fi; } catch (e) {}
    $('play').disabled = false; $('play').textContent = 'PLAY'; game.autoplay = true;
    requestAnimationFrame(frame);
  };
  const loadRig = (url, useMeshopt, done) => {
    const loader = new GLTFLoader();
    if (useMeshopt) loader.setMeshoptDecoder(MeshoptDecoder);
    loader.load(url, g => {
      const clips = {}; for (const c of g.animations) clips[c.name] = c;
      const UPPER_RE = /(Spine|Neck|Head|LeftArm|RightArm|LeftForeArm|RightForeArm|LeftHand|RightHand|LeftShoulder|RightShoulder)(\.|$)/;
      const LOWER_RE = /(Hips|UpLeg|Leg|Foot|Toe)(\.|$)/;
      const maskClip = (clip, name, re) => new THREE.AnimationClip(name, clip.duration, clip.tracks.filter(tr => re.test(tr.name)));
      if (clips.dribble) clips.dribble_upper = maskClip(clips.dribble, 'dribble_upper', UPPER_RE);
      if (clips.dribble_l) clips.dribble_l_upper = maskClip(clips.dribble_l, 'dribble_l_upper', UPPER_RE);
      for (const n of ['idle', 'walk', 'run', 'sprint']) {
        if (clips[n]) clips[n + '_lower'] = maskClip(clips[n], n + '_lower', LOWER_RE);
      }
      if (clips.jump) clips.jump_lower = maskClip(clips.jump, 'jump_lower', LOWER_RE);
      if (clips.land) clips.land_lower = maskClip(clips.land, 'land_lower', LOWER_RE);
      XBOT = { scene: g.scene, clips };
      const finish = (err) => {
        // Derived lower/upper masks for mocap dribble / loco so we can layer like hooper11.
        const maskClip = (clip, name, re) => new THREE.AnimationClip(name, clip.duration, clip.tracks.filter(tr => re.test(tr.name)));
        const U = /(Spine|Neck|Head|LeftArm|RightArm|LeftForeArm|RightForeArm|LeftHand|RightHand|LeftShoulder|RightShoulder)(\.|$)/;
        const L = /(Hips|UpLeg|Leg|Foot|Toe)(\.|$)/;
        if (clips.mc_dribble) clips.mc_dribble_upper = maskClip(clips.mc_dribble, 'mc_dribble_upper', U);
        if (clips.mc_dribble_move) clips.mc_dribble_move_lower = maskClip(clips.mc_dribble_move, 'mc_dribble_move_lower', L);
        for (const n of ['mc_idle','mc_walk','mc_jog','mc_run','mc_run2','mc_run_fast','mc_walk_back','mc_walk_side']) {
          if (clips[n]) clips[n + '_lower'] = maskClip(clips[n], n + '_lower', L);
        }
        // hooper26 perf: drop animation tracks that are constant AND equal to the rig's bind value (Mixamo clips carry
        // 65 position + 65 scale tracks of constants). The PropertyMixer fills missing weight with the bind value, so the
        // pose is unchanged while the mixer evaluates ~1/3 of the interpolants.
        try { pruneStaticTracks(clips, g.scene); } catch (e) { console.warn('pruneStaticTracks', e); }
        done(err);
      };
      // hooper12: merge freely-licensed retargeted mocap clips (same Mixamo bone names).
      if (url.indexOf('hooper.glb') !== -1) {
        const l2 = new GLTFLoader();
        l2.load('assets/hooper_mocap.glb', m => {
          // hooper34: the CMU clips were baked on the old skeleton (Hips rest y 1.136, legs 0.865). The MPFB-warped rig
          // stands taller (Hips 1.194, legs 0.941), so the clips' absolute Hips translation sank every mocap pose ~5.5 cm
          // into the floor and bobbed the pelvis on every Mixamo<->mocap blend. Retarget the root by the ratio of the two
          // skeletons' rest hip heights (both stand on the floor at rest) and record the leg-length ratio for cadence.
          try {
            const hR = g.scene.getObjectByName('mixamorigHips'), hM = m.scene.getObjectByName('mixamorigHips');
            const legOf = sc => ['LeftLeg', 'LeftFoot'].reduce((a, n) => { const b = sc.getObjectByName('mixamorig' + n); return a + (b ? b.position.length() : 0); }, 0);
            const kH = (hR && hM && hM.position.y > 0.1) ? hR.position.y / hM.position.y : 1;
            const lM = legOf(m.scene), kL = lM > 0.1 ? legOf(g.scene) / lM : 1;
            MOCAP_RETARGET.kH = kH; MOCAP_RETARGET.kL = kL;
            if (Math.abs(kH - 1) > 1e-3) {
              const seen = new Set();
              for (const c of (m.animations || [])) for (const tr of c.tracks) {
                if (seen.has(tr) || !/^mixamorigHips\.position$/.test(tr.name)) continue;
                seen.add(tr); for (let i = 0; i < tr.values.length; i++) tr.values[i] *= kH;
              }
            }
          } catch (e) { console.warn('mocap retarget', e); }
          for (const c of (m.animations || [])) clips[c.name] = c;
          XBOT.clips = clips;
          // v3s: Mixamo run/sprint/dribble on our rig (hooper_mx2.glb). ?mx=0 keeps the v3r clips for A/B.
          if (/[?&]mx=0/.test(location.search)) { finish(null); return; }
          // v3t: dribble / crossover / shots / dunk (hooper_bb.glb). ?bb=0 keeps the v3s dribble for A/B.
          // v4b: loaded whether or not hooper_mx2.glb is there (a missing mx2 used to skip the bb clips too).
          const loadBb = () => {
            if (/[?&]bb=0/.test(location.search)) { finish(null); return; }
            new GLTFLoader().load('assets/hooper_bb.glb', y => {
              try { applyBb(g.scene, y, clips); } catch (e) { console.warn('bb', e); }
              finish(null);
            }, undefined, err => { console.warn('hooper_bb', err); finish(null); });
          };
          // v4b: hooper_bb supersedes everything mx2 did by default (its dribble + ball sync), and mx2's run/sprint only
          // ran with ?mxrun=1, so mx2 is opt-in now (?mx2=1 or ?mxrun=1) instead of a failed request on every load.
          if (!/[?&](mx2|mxrun)=1/.test(location.search)) { loadBb(); return; }
          new GLTFLoader().load('assets/hooper_mx2.glb', x => {
            try { applyMx2(g.scene, x, clips); } catch (e) { console.warn('mx2', e); }
            loadBb();
          }, undefined, err => { console.warn('hooper_mx2', err); loadBb(); });
        }, undefined, err => { console.warn('hooper_mocap', err); finish(null); });
      } else {
        finish(null);
      }
    }, undefined, err => done(err));
  };
  if (USE_HUMAN_MODELS) {
    const skinHi = options.quality === 'high';
    const skinFiles = ['light', 'tan', 'mid', 'dark'].map(k =>
      skinHi ? `assets/hooper_skin_${k}_2k.jpg` : `assets/hooper_skin_${k}.jpg`);
    const normFiles = ['light', 'tan', 'mid', 'dark'].map(k =>
      skinHi ? `assets/hooper_skin_${k}_n_2k.jpg` : `assets/hooper_skin_${k}_n.jpg`);
    const roughFiles = ['light', 'tan', 'mid', 'dark'].map(k =>
      skinHi ? `assets/hooper_skin_${k}_r_2k.jpg` : `assets/hooper_skin_${k}_r.jpg`);
    let pending = skinFiles.length + normFiles.length + roughFiles.length + 2, loadErr = null;
    const ready = () => {
      if (--pending > 0) return;
      bootGame(loadErr);
    };
    const loadMap = (url, arr, i, srgb) => {
      tl.load(url, tex => { prepTex(tex, srgb); tex.flipY = false; arr[i] = tex; ready(); }, undefined, err => { console.warn(url, err); ready(); });
    };
    skinFiles.forEach((url, i) => loadMap(url, SKIN_TEX, i, true));
    normFiles.forEach((url, i) => loadMap(url, SKIN_NORM, i, false));
    roughFiles.forEach((url, i) => loadMap(url, SKIN_ROUGH, i, false));
    tl.load('assets/hooper_stubble.png', tex => { prepTex(tex, false); tex.flipY = false; STUBBLE_TEX = tex; ready(); }, undefined, err => { console.warn(err); ready(); });
    loadRig('assets/hooper.glb', true, err => { loadErr = err; ready(); });
  } else {
    loadRig('assets/xbot.glb', false, bootGame);
  }
}

let simLock = 0;
function freeze(on) { if (on) { game.state = 'pause'; } else { game.state = 'play'; } }
function simulateUntil(fn, maxSec) {
  simLock++;
  try {
    const n = Math.round(maxSec / STEP);
    for (let i = 0; i < n && (typeof simActive === 'function' ? simActive() : (game.state === 'play' || game.state === 'break')); i++) {
      if (game.state === 'break') tickBreak(STEP);
      else if (game.state === 'ft' || game.state === 'inbound') { tickDeadBall(STEP); tickReplay(STEP); }
      else { step(STEP); if (typeof flushInbound === 'function') flushInbound(); }
      if (i % 4 === 3 || i === n - 1) for (const p of players) { p.g.position.set(p.pos.x, p.y, p.pos.z); p.g.rotation.y = p.face + (p.spinOff || 0); blendLocomotion(p, STEP * 4); posePlayer(p, STEP * 4); }
      if (fn()) return true;
    }
    return false;
  } finally { simLock--; }
}
function simulate(sec) {
  simLock++;
  try {
    const n = Math.round(sec / STEP);
    for (let i = 0; i < n && (typeof simActive === 'function' ? simActive() : (game.state === 'play' || game.state === 'break')); i++) {
      if (game.state === 'break') tickBreak(STEP);
      else if (game.state === 'ft' || game.state === 'inbound') { applyInput(STEP); tickDeadBall(STEP); tickReplay(STEP); }
      else { applyInput(STEP); step(STEP); if (typeof flushInbound === 'function') flushInbound(); }
      if (i % 4 === 3 || i === n - 1) for (const p of players) { p.g.position.set(p.pos.x, p.y, p.pos.z); p.g.rotation.y = p.face + (p.spinOff || 0); blendLocomotion(p, STEP * 4); posePlayer(p, STEP * 4); }
    }
  } finally { simLock--; }
}
(function bindAudioUnlock() {
  const go = () => { try { AU.unlock(); } catch (e) {} };
  const opts = { capture: true, passive: true };
  for (const ev of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'keydown', 'click'])
    document.addEventListener(ev, go, opts);
})();
window.__rr = { callLog, get touchStick() { return touchStick ? touchStick.slice() : [0, 0]; }, setStick, scored, togglePause, numbersAhead, lookQuality, teammateLook, handlerThink, keepHandsOutside, swingLocoArms, standArms, finalizeArms, clearArmThroughTorso, measureVisualArms, measureArmIntegrity, armRaiseAllowed, armCrossAllowed, rebWindow, contestWindow, freelanceTick, startFreelance, freelanceTarget, cycleFreelancePick, FREELANCE, assignMatchups, resetCamSprings, showShotCard, showFireBadge, updateScoreHUD, ballMesh, ballU, emitBallFire, flushParticles, fireLight, AU, snapCam: () => { for (let i = 0; i < 30; i++) updateCamera(0.2); }, prof, get composer() { return composer; }, scene, crowdU, simulate, simulateUntil, freeze, events: [], game, players, ball, THREE, camera, renderer, fpsLog, get pr() { return pr; }, get pace() { return { half, vsyncP, dtEma, lite: LITE, frameMsAvg }; }, get quality() { return options.quality; }, startGame, act, step, user, HOOP, startShot, startDunk, doPass, releaseShot, startMove, startNutmeg, posePlayer, blendLocomotion, animatePlayer, igniteFire, extinguishFire, startDunkReplay, skipReplay, callout, pulseLights,  wantsShootKind, coverTier, contest, shotChance, shotWindows, pickFinish, bankSquare, hudFrame, autoBoxOut, callTravel, attemptSteal, jump, giveBall, periodLabel, shotClockOff, tickBreak, endPeriod, resetPositions, frameMsLog, fpsLog, setOpt: (k, v) => { options[k] = v; if (k === 'sound' && AU && AU.setEnabled) AU.setEnabled(!!v); applyQuality(); }, applyKits: (kits) => { options.kits = kits; RO.saveOptions(options); applyTeamsNow(); }, setMatchup: (ids, kits) => { options.matchup = ids.slice(); if (kits) options.kits = kits; applyTeamsNow(); }, openTeamSelect: () => RO.openTeamSelect(options, () => { applyTeamsNow(); }, () => {}), get TEAMS() { return TEAMS; } };

// v3y debug: per-frame clearance of the dunker's hands/fingers/forearms/ball to the rim torus, rim bracket, backboard and the
// net (hand inside the cylinder below the rim plane). Negative = penetration. Returns the min clearance per group.
const _rp = { v: new THREE.Vector3(), w: new THREE.Vector3(), m: new THREE.Matrix4() };
function rimPen(p) {
  const hp = hoopParts[p.team]; if (!hp || !p.model) return null;
  hp.rimG.updateMatrixWorld(true); _rp.m.copy(hp.rimG.matrixWorld).invert();
  if (!p._pb) { const B = n => p.model.getObjectByName('mixamorig' + n); p._pb = {};
    for (const sd of ['Right', 'Left']) p._pb[sd] = { fore: B(sd + 'ForeArm'), hand: B(sd + 'Hand'), mid1: B(sd + 'HandMiddle1'), mid2: B(sd + 'HandMiddle2'), tips: ['Thumb4', 'Index4', 'Middle4', 'Ring4', 'Pinky4'].map(n => B(sd + 'Hand' + n)) }; }
  const s = hp.s, TUBE = 0.016, out = { rim: 9, brk: 9, board: 9, net: 9, ballRim: 9, who: '' };
  const probe = (name, wp, r, isBall) => {
    _rp.w.copy(wp).applyMatrix4(_rp.m); const x = _rp.w.x, y = _rp.w.y, z = _rp.w.z, rho = Math.hypot(x, z);
    const dr = Math.hypot(rho - RIM_R, y) - TUBE - r;
    if (isBall) { if (dr < out.ballRim) out.ballRim = dr; } else if (dr < out.rim) { out.rim = dr; out.who = name; }
    // bracket box (rim -> board, local x on the board side)
    const bA = s * (RIM_R - 0.02), bB = s * (BOARD_X - RIM_X), bx0 = Math.min(bA, bB), bx1 = Math.max(bA, bB);
    const qx = Math.max(bx0, Math.min(bx1, x)), qy = Math.max(-0.0325, Math.min(0.0125, y)), qz = Math.max(-0.075, Math.min(0.075, z));
    const db = Math.hypot(x - qx, y - qy, z - qz) - r; if (db < out.brk) { out.brk = db; out.whoBrk = name; }
    // backboard face (world), y 2.90..3.97, |z| < 0.915
    const wx = wp.x * s, face = BOARD_X - 0.014;
    if (wp.y > 2.9 - r && wp.y < 3.97 + r && Math.abs(wp.z) < 0.915 + r) { const dbd = face - wx - r; if (dbd < out.board) { out.board = dbd; out.whoBoard = name; } }
    if (!isBall && rho < RIM_R && y < -0.005 && y > -0.5) { const dn = -y; if (-dn < out.net) { out.net = -dn; out.whoNet = name; } } // hand-ish point inside the cylinder below the rim plane
  };
  for (const sd of ['Right', 'Left']) { const b = p._pb[sd]; if (!b.hand || !b.fore) continue;
    b.hand.getWorldPosition(_rp.v); probe(sd[0] + 'wrist', _rp.v, 0.045);
    const wr = _rp.v.clone(), el = b.fore.getWorldPosition(new THREE.Vector3());
    for (const t of [0.25, 0.5, 0.75]) probe(sd[0] + 'fore', el.clone().lerp(wr, t), 0.042);
    if (b.mid1) { probe(sd[0] + 'palm', wr.clone().lerp(b.mid1.getWorldPosition(new THREE.Vector3()), 0.6), 0.04); }
    if (b.mid2) probe(sd[0] + 'knuckle', b.mid2.getWorldPosition(new THREE.Vector3()), 0.02);
    for (let i = 0; i < b.tips.length; i++) if (b.tips[i]) probe(sd[0] + 'tip' + i, b.tips[i].getWorldPosition(new THREE.Vector3()), 0.011);
  }
  probe('ball', ball.pos, BALL_R, true);
  { const wx = ball.pos.x * s, face = BOARD_X - 0.014; if (ball.pos.y > 2.9 - BALL_R && ball.pos.y < 3.97 + BALL_R && Math.abs(ball.pos.z) < 0.915) out.ballBoard = face - wx - BALL_R; }
  return out;
}
window.__rr.rimPen = rimPen;
// v3y debug (mesh level): skinned vertices weighted to the forearm/hand/fingers vs the rim tube (r 0.016) and the net volume below the rim.
function rimPenMesh(p) {
  const hp = hoopParts[p.team]; if (!hp) return null;
  if (!p._pm) { p._pm = []; p.model.traverse(o => { if (!o.isSkinnedMesh || !o.geometry.attributes.skinIndex || /jersey|short/i.test(o.name)) return;
      const si = o.geometry.attributes.skinIndex, sw = o.geometry.attributes.skinWeight, bn = o.skeleton.bones, idx = [];
      for (let i = 0; i < si.count; i += 2) { let best = 0, bw = -1; for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
        if (bw > 0.5 && bn[best] && /(ForeArm|Hand)/.test(bn[best].name)) idx.push(i); }
      if (idx.length) p._pm.push([o, idx]); }); }
  hp.rimG.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(hp.rimG.matrixWorld).invert(), v = new THREE.Vector3();
  let rim = 9, net = 9, n = 0;
  for (const [o, idx] of p._pm) { o.updateWorldMatrix(true, false); /* v4a: POSE_SKIP leaves mesh matrixWorld stale in the pose loop */ o.skeleton.update(); for (const i of idx) { o.getVertexPosition(i, v); v.applyMatrix4(o.matrixWorld).applyMatrix4(inv); n++;
      const rho = Math.hypot(v.x, v.z), d = Math.hypot(rho - RIM_R, v.y) - 0.016; if (d < rim) rim = d;
      if (rho < RIM_R - 0.004 && v.y < -0.005 && v.y > -0.5) net = Math.min(net, v.y); } }
  return { rim, net, n };
}
window.__rr.rimPenMesh = rimPenMesh;
// v3z debug: anatomical arm angles vs bind. elbow = flex (deg, negative = hyperextension), offHinge = sideways bend (deg),
// foreTw/handTw/upTw = twist about the bone (deg), wrist = hand swing (deg), elev = upper-arm angle from straight down (deg).
const ARM_HINGE = { R: new THREE.Vector3(-0.90, 0.43, 0).normalize(), L: new THREE.Vector3(-0.97, -0.26, 0).normalize() };
function _swTw(q, ax) { const d = ax.x * q.x + ax.y * q.y + ax.z * q.z; const tw = new THREE.Quaternion(ax.x * d, ax.y * d, ax.z * d, q.w); if (tw.lengthSq() < 1e-12) tw.identity(); else tw.normalize();
  const sw = q.clone().multiply(tw.clone().invert()); let a = 2 * Math.atan2(Math.hypot(tw.x, tw.y, tw.z), tw.w); if (a > Math.PI) a -= 2 * Math.PI; if (tw.x * ax.x + tw.y * ax.y + tw.z * ax.z < 0) a = -a;
  const sa = 2 * Math.acos(Math.min(1, Math.abs(sw.w))), sg = sw.w < 0 ? -1 : 1, sax = new THREE.Vector3(sw.x * sg, sw.y * sg, sw.z * sg); if (sax.lengthSq() > 1e-12) sax.normalize();
  return { tw: a * 57.2958, sw: sa * 57.2958, ax: sax }; }
function armAngles(p) {
  const out = {}, D = 57.2958;
  for (const S of ['R', 'L']) { const k = S === 'R' ? 'r' : 'l', A = p.bones[k + 'Arm'], F = p.bones[k + 'Fore'], H = p.bones[k + 'Hand'], B = p._armBind; if (!A || !F || !H || !B) continue;
    const axOf = b => { const c = b.children.find(o => /^mixamorig/.test(o.name)); return c.position.clone().normalize(); };
    const f = _swTw(B[k + 'Fore'].clone().invert().multiply(F.quaternion), axOf(F)), h = _swTw(B[k + 'Hand'].clone().invert().multiply(H.quaternion), axOf(H)), u = _swTw(B[k + 'Arm'].clone().invert().multiply(A.quaternion), axOf(A));
    const hd = f.ax.dot(ARM_HINGE[S]), elbow = f.sw * (hd >= 0 ? 1 : -1), off = f.sw > 15 ? Math.acos(Math.min(1, Math.abs(hd))) * D : 0;
    const a = A.getWorldPosition(new THREE.Vector3()), e = F.getWorldPosition(new THREE.Vector3()); const ud = e.sub(a).normalize(); const elev = Math.acos(Math.max(-1, Math.min(1, -ud.y))) * D;
    out[S] = { elbow: +elbow.toFixed(1), offHinge: +off.toFixed(1), foreTw: +f.tw.toFixed(1), wrist: +h.sw.toFixed(1), handTw: +h.tw.toFixed(1), upTw: +u.tw.toFixed(1), elev: +elev.toFixed(1) }; }
  return out;
}
window.__rr.armAngles = armAngles;
// ======================================================================
// hooper18 — fouls, free throws, inbounds, play-by-play, contact helpers
// 2K/Live *feel* on a cheap capsule + procedural package. No new voice.
// ======================================================================
const BONUS_AT = 3;
const FT_DIST = 4.22; // meters from rim center (~NBA 15 ft from the backboard)
const INBOUND_T = 5;

function stripPbp(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
function pushPbp(line, energy) {
  if (!line) return;
  const text = stripPbp(line);
  if (!text) return;
  game.pbp = game.pbp || [];
  const last = game.pbp[0];
  if (last && last.line === text && simTime - last.t < 0.7) return;
  game.pbp.unshift({ t: simTime, line: text, energy: energy || 0 });
  if (game.pbp.length > 10) game.pbp.length = 10;
  // hooper28: suppress pop-up event text in #pbp (allow only referee/game-flow banners & PLAY: chip)
  if (typeof CALLOUT_OK !== 'undefined' && !CALLOUT_OK.test(text) && !/^PLAY:/.test(text)) return;
  const el = typeof $ === 'function' ? $('pbp') : null;
  if (!el) return;
  el.textContent = text;
  el.classList.remove('on', 'big');
  void el.offsetWidth;
  el.classList.add('on');
  if ((energy || 0) >= 1) el.classList.add('big');
  clearTimeout(pushPbp._t);
  pushPbp._t = setTimeout(() => { el.classList.remove('on', 'big'); }, energy >= 1 ? 2800 : 2200);
}
function pbpScoreLine(shooter, pts, kind, andOne) {
  const n = shooter ? lastName(shooter) : 'Tip';
  if (andOne) return `${n} finishes through contact. And-one.`;
  if (kind === 'dunk' || kind === 'oop') return kind === 'oop' ? `${n} throws it down on the alley-oop.` : `${n} slams it home.`;
  if (kind === 'ft') return `${n} knocks down the free throw.`;
  if (pts === 3) return `Bang. ${n} from downtown.`;
  if (kind === 'layup' || kind === 'floater' || kind === 'tip') return `${n} lays it in.`;
  return `${n} gets two.`;
}

function inBonus(team) { return (game.teamFouls && (game.teamFouls[team] || 0) >= BONUS_AT); }
function isActOfShooting(p) {
  return !!(p && (p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop' || (p.gathering && p.hasBall)));
}
function isDeadBallState(s) { return s === 'ft' || s === 'inbound'; }
function isLiveState(s) { return s === 'play' || s === 'ft' || s === 'inbound'; }
function simActive() { return game.state === 'play' || game.state === 'break' || game.state === 'ft' || game.state === 'inbound'; }

function foulChance(def, off, kind) {
  const userOff = off && off.id === game.userIdx;
  const userDef = def && def.id === game.userIdx;
  const uq = players[game.userIdx], userSideDef = !!(uq && def && def.team === uq.team);
  if (kind === 'shooting' || kind === 'block') {
    if (userOff) return 0.52;
    if (userDef) return 0.06;
    if (userSideDef) return 0.08; // v2w EASY: user's AI teammates rarely foul a shooter
    return 0.24;
  }
  if (kind === 'charge') {
    if (userOff) return 0.07;
    if (userDef) return 0.28;
    return 0.18;
  }
  if (kind === 'reach') return 1;
  return 0.15;
}

function callFoul(def, off, kind, opts) {
  opts = opts || {};
  if (!def || !off) return false;
  if (game.state !== 'play' && !opts.force) return false;
  if ((game.foulLock || 0) > 0 && !opts.force) return false;
  if (game.pendingFoul || (game.ft && game.ft.active) || game.inbound) return false;
  game.foulLock = 1.35;
  def.stun = Math.max(def.stun || 0, kind === 'reach' ? 0.55 : 0.7);
  def.stats.fouls = (def.stats.fouls || 0) + 1;
  if (!game.teamFouls) game.teamFouls = [0, 0];
  game.teamFouls[def.team] = (game.teamFouls[def.team] || 0) + 1;
  if (typeof AU !== 'undefined') { AU.sfx('whistle'); AU.sfx('bump', 0.65); }
  const bonus = inBonus(def.team);
  const shooting = kind === 'shooting' || kind === 'block' || (kind === 'reach' && isActOfShooting(off));
  const label = kind === 'reach' ? 'REACH-IN FOUL' : kind === 'charge' ? 'CHARGE' : kind === 'block' ? 'BLOCKING FOUL' : 'SHOOTING FOUL';
  callout(label, lastName(def) + (bonus && !shooting ? ' · BONUS' : ''), 1000);
  pushPbp(shooting
    ? `${lastName(def)} fouls ${lastName(off)} on the shot.`
    : (bonus ? `${lastName(def)} fouls. Bonus. Two shots.` : `${lastName(def)} fouls ${lastName(off)}.`), shooting ? 0.8 : 0.55);
  updateScoreHUD();

  const released = off.state === 'shoot' && off.sd && off.sd.released;
  const inAirShot = released || off.state === 'dunk' || (ball.shot && ball.shot.shooter === off && !ball.shot.rim);
  if (shooting && inAirShot && !opts.noPending) {
    const three = !!(off.sd && off.sd.three) || !!(ball.shot && ball.shot.pts === 3);
    game.pendingFoul = { def, off, kind, three, shooting: true, t: simTime };
    return true;
  }
  if (shooting) {
    if (off.state === 'shoot' && off.sd && !off.sd.released) { off.sd.released = true; off.state = 'move'; off.hasBall && (ball.owner = off); }
    const three = !!(off.sd && off.sd.three) || opts.three;
    startFreeThrows(off, three ? 3 : 2, { fromFoul: true });
    return true;
  }
  if (bonus) {
    startFreeThrows(off, 2, { fromFoul: true, bonus: true });
    return true;
  }
  queueInbound(off.team, 'sideline', { fromFoul: true, near: off.pos });
  return true;
}

function concludeMissedShot() {
  if (game.pendingFoul && game.pendingFoul.shooting) {
    ball.shot = null; ball.pass = null;
    resolvePendingFoul(false);
    return true;
  }
  return false;
}
function resolvePendingFoul(made) {
  const pf = game.pendingFoul;
  game.pendingFoul = null;
  if (!pf || !pf.off) return;
  if (made) startFreeThrows(pf.off, 1, { andOne: true, fromFoul: true });
  else startFreeThrows(pf.off, pf.three ? 3 : 2, { fromFoul: true });
}

function ftSpot(team) {
  const H = HOOP[team];
  const sx = Math.sign(H.x) || 1;
  return { x: H.x - sx * FT_DIST, z: 0, face: Math.atan2(H.x - (H.x - sx * FT_DIST), H.z) };
}
function laneSpots(team) {
  const H = HOOP[team];
  const sx = Math.sign(H.x) || 1;
  const z = 2.44;
  return {
    defIn: [{ x: H.x - sx * 1.20, z }, { x: H.x - sx * 1.20, z: -z }],
    offMid: [{ x: H.x - sx * 2.45, z }, { x: H.x - sx * 2.45, z: -z }],
    defElbow: [{ x: H.x - sx * 3.95, z }, { x: H.x - sx * 3.95, z: -z }]
  };
}

function relaxLineupPoses(except) {
  for (const p of players) {
    if (except && (p === except || (Array.isArray(except) && except.indexOf(p) >= 0))) continue;
    if (p.poseT) {
      p.poseT.reach = 0; p.poseT.block = 0; p.poseT.dunk = 0; p.poseT.shoot = 0;
      p.poseT.cheer = 0; p.poseT.dribble = 0; p.poseT.def = 0; p.poseT.ready = 0; p.poseT.reb = 0; p.poseT.miss = 0;
    }
    p.cheerUntil = 0; p.missUntil = 0;
    if (p.pose) {
      p.pose.reach = 0; p.pose.block = 0; p.pose.dunk = 0; p.pose.shoot = 0;
      p.pose.cheer = 0; p.pose.dribble = 0; p.pose.miss = 0;
    }
    if (p.state === 'shoot' || p.state === 'dunk' || p.state === 'oop' || p.state === 'stun') p.state = 'move';
    p.stun = 0;
  }
}
function startFreeThrows(shooter, nShots, opts) {
  opts = opts || {};
  if (!shooter || game.state === 'over' || game.state === 'menu') return;
  const n = Math.max(1, nShots | 0);
  game.inbound = null;
  game._queuedInbound = null;
  if (ball.shot && ball.shot.kind !== 'ft') ball.shot = null;
  ball.pass = null;
  if (typeof skipReplay === 'function' && isAutoSkip()) skipReplay();
  if (opts.andOne && !isAutoSkip() && typeof maybeStartDunkReplay === 'function' && (!game.replay)) {
    if (opts.replayShooter) maybeStartDunkReplay(opts.replayShooter);
  }
  game.ft = {
    active: true, shooter, team: shooter.team, hoop: shooter.team,
    shots: n, taken: 0, makes: 0, andOne: !!opts.andOne,
    phase: 'setup', t: 0, fromFoul: !!opts.fromFoul
  };
  game.state = 'ft';
  game.poss = shooter.team;
  const spot = ftSpot(shooter.team);
  const settle0 = (p, x, z, face) => {
    p.pos.x = x; p.pos.z = z; p.y = 0; p.vy = 0; p.vel.set(0, 0, 0);
    p.state = 'move'; p.stun = 0; p.face = face; p.prevFace = face;
    if (p.prevPos) p.prevPos.copy(p.pos);
    p._ft = null; p._footLock = null; p._footWOff = null;
    p.planted = true; p.plantT = 0.16; p.move = null; p._transTurn = null;
    if (p.g) { p.g.position.set(p.pos.x, 0, p.pos.z); p.g.rotation.y = face; }
    p._ftSpot = { x, z, face };
  };
  settle0(shooter, spot.x, spot.z, spot.face);
  giveBall(shooter, 'ft');
  if (ball.prev) ball.prev.copy(ball.pos);
  relaxLineupPoses(shooter);
  const lane = laneSpots(shooter.team);
  const defs = teamOf(opp(shooter.team)).filter(q => q !== shooter);
  const offs = teamOf(shooter.team).filter(q => q !== shooter);
  const settle = (p, x, z, face) => {
    p.pos.x = x; p.pos.z = z; p.y = 0; p.vy = 0; p.vel.set(0, 0, 0);
    p.state = 'move'; p.stun = 0; p.face = face; p.prevFace = face;
    if (p.prevPos) p.prevPos.copy(p.pos);
    p._ft = null; p._footLock = null; p._footWOff = null;
    p.planted = true; p.plantT = 0.12; p.move = null; p._transTurn = null;
    if (p.g) { p.g.position.set(p.pos.x, 0, p.pos.z); p.g.rotation.y = face; }
    p._ftSpot = { x, z, face };
  };
  const park = (list, spots) => {
    for (let i = 0; i < spots.length && i < list.length; i++) {
      const face = Math.atan2(HOOP[shooter.team].x - spots[i].x, HOOP[shooter.team].z - spots[i].z);
      settle(list[i], spots[i].x, spots[i].z, face);
    }
  };
  park(defs, lane.defIn.concat(lane.defElbow));
  park(offs, lane.offMid);
  const used = new Set([shooter, ...defs.slice(0, 4), ...offs.slice(0, 2)]);
  let backX = spot.x - Math.sign(HOOP[shooter.team].x || 1) * 3.2;
  let zi = -3;
  for (const p of players) {
    if (used.has(p)) continue;
    const face = Math.atan2(HOOP[shooter.team].x - backX, HOOP[shooter.team].z - zi);
    settle(p, backX, zi, face); zi += 2.4;
  }
  const remain = n + (opts.andOne ? ' (and-one)' : '');
  callout(opts.andOne ? 'AND-ONE' : (n === 3 ? '3 FREE THROWS' : 'FREE THROWS'), lastName(shooter) + ' · ' + n, 1100);
  pushPbp(opts.andOne ? `${lastName(shooter)} heads to the line for one.` : `${lastName(shooter)} at the line. ${n} shots.`, opts.andOne ? 1 : 0.7);
  updateScoreHUD();
}

function holdLane(dt) {
  if (!game.ft || !game.ft.active) return;
  const sh = game.ft.shooter;
  const spot = ftSpot(game.ft.team);
  const lastFlight = (game.ft.phase === 'flight' || (ball.shot && ball.shot.kind === 'ft')) && game.ft.taken >= game.ft.shots - 1;
  if (sh && sh.state !== 'shoot') {
    sh.pos.x = lerp(sh.pos.x, spot.x, clamp(dt * 8, 0, 1));
    sh.pos.z = lerp(sh.pos.z, spot.z, clamp(dt * 8, 0, 1));
    sh.vel.set(0, 0, 0); sh.y = 0; sh.vy = 0;
    sh.face = spot.face;
  }
  for (const p of players) {
    if (p === sh && sh.state === 'shoot') continue;
    if (lastFlight && p !== sh) continue; // last attempt: release rebounders
    if (p._ftSpot && p !== sh) {
      p.pos.x = lerp(p.pos.x, p._ftSpot.x, clamp(dt * 6, 0, 1));
      p.pos.z = lerp(p.pos.z, p._ftSpot.z, clamp(dt * 6, 0, 1));
      p.face = p._ftSpot.face;
    }
    p.vel.x *= Math.max(0, 1 - 8 * dt); p.vel.z *= Math.max(0, 1 - 8 * dt);
    if (p !== sh) { p.y = Math.max(0, p.y - 4 * dt); if (p.y <= 0) { p.y = 0; p.vy = 0; } }
  }
}

function beginNextFT() {
  const ft = game.ft; if (!ft) return;
  const sh = ft.shooter;
  const spot = ftSpot(ft.team);
  sh.pos.x = spot.x; sh.pos.z = spot.z; sh.y = 0; sh.vy = 0; sh.vel.set(0, 0, 0);
  sh.state = 'move'; sh.stun = 0; sh.face = spot.face; sh.prevFace = spot.face;
  if (sh.prevPos) sh.prevPos.copy(sh.pos);
  sh._ft = null; sh._footLock = null; sh._footWOff = null;
  sh.planted = true; sh.plantT = 0.16; sh.move = null;
  if (sh.g) { sh.g.position.set(sh.pos.x, 0, sh.pos.z); sh.g.rotation.y = spot.face; }
  giveBall(sh, 'ft');
  if (ball.prev) ball.prev.copy(ball.pos);
  ft.phase = 'shoot'; ft.t = 0;
}

function finishFreeThrows(lastMade) {
  const ft = game.ft;
  game.ft = null;
  if (!ft) { game.state = 'play'; return; }
  if (!game.sudden && game.clock <= 0) {
    game.state = 'play';
    if (typeof endPeriod === 'function') endPeriod();
    return;
  }
  game.state = 'play';
  if (lastMade) {
    queueInbound(opp(ft.team), 'baseline', { hoop: ft.hoop, afterFT: true });
  } else {
    // Last miss: live rebound. Defense already has inside position.
    game.state = 'play';
    ball.restrict = -1;
    game.poss = ft.team;
    pushPbp('No good. Live ball.', 0.6);
  }
  updateScoreHUD();
}

function onFTScored(shooter) {
  const ft = game.ft;
  if (!ft || !ft.active) return;
  ft.makes++;
  ft.taken++;
  ft.phase = 'setup';
  ft.t = 0;
  ball.shot = null; ball.pass = null;
  pushPbp(pbpScoreLine(shooter, 1, 'ft'), 0.7);
  if (shooter) {
    shooter.state = 'move'; shooter.poseT.shoot = 0; if (shooter.pose) shooter.pose.shoot = 0;
    shooter.planted = true; shooter.plantT = 0.16; shooter.landT = 0.28;
  }
  if (ft.taken >= ft.shots) finishFreeThrows(true);
  // else stay in 'setup' so tickFT can settle the line and start the next shot without a pose/ball snap
}

function onFTMiss(shooter) {
  const ft = game.ft;
  if (!ft || !ft.active) return;
  ft.taken++;
  if (ft.taken >= ft.shots) {
    // release the ball as a miss already in flight / or drop it to the rim area
    finishFreeThrows(false);
  } else {
    ft.phase = 'setup'; ft.t = 0;
    pushPbp(`${lastName(shooter)} misses. Still shooting.`, 0.45);
    if (shooter) {
      shooter.state = 'move'; shooter.poseT.shoot = 0; if (shooter.pose) shooter.pose.shoot = 0;
      shooter.planted = true; shooter.plantT = 0.16; shooter.landT = 0.22;
    }
  }
}

function tickFT(dt) {
  const ft = game.ft;
  if (!ft || !ft.active) { game.state = 'play'; return; }
  if (game.replay && isAutoSkip()) skipReplay();
  if (game.replay) return;
  ft.t += dt;
  if ((game.foulLock || 0) > 0) game.foulLock = Math.max(0, game.foulLock - dt);
  for (const p of players) { p.prevPos.copy(p.pos); p.prevY = p.y; p.prevFace = p.face; }
  holdLane(dt);
  const sh = ft.shooter;
  if (ft.phase === 'setup' && ft.t > (isAutoSkip() ? 0.35 : 0.55)) {
    if (sh && !sh.hasBall) giveBall(sh, 'ft');
    ft.phase = 'shoot'; ft.t = 0;
  }
  if (ft.phase === 'shoot' && sh && sh.hasBall && sh.state !== 'shoot') {
    const auto = isAutoSkip() || sh.id !== game.userIdx;
    if (auto && ft.t > (isAutoSkip() ? 0.45 : 0.8 + Math.random() * 0.4)) startShot(sh, 'ft');
    // user waits on SHOOT; after 6s auto-release so we never stall
    if (!auto && ft.t > 6.0) startShot(sh, 'ft');
  }
  if (sh && sh.state === 'shoot') {
    sh.st = (sh.st || 0) + dt;
    if (sh.sd && !sh.sd.released && sh.sd.auto && sh.st >= (sh.sd.releaseAt || sh.sd.apex)) releaseShot(sh);
    if (sh.sd && !sh.sd.released && sh.st > (sh.sd.apex || 0.7) * 1.25) releaseShot(sh);
  }
  stepBall(dt);
  // If the FT missed and the ball has hit rim or floor and this was the last shot, live rebound already via scored/miss hook
  if (ft.phase === 'flight' || (ball.shot && ball.shot.kind === 'ft')) {
    ft.phase = 'flight';
    if (ft.t > 3.5) {
      if (ball.shot && ball.shot.kind === 'ft' && ball.shot.make && typeof scored === 'function') scored(ball.shot.hoop);
      else if (typeof onFTMiss === 'function') onFTMiss(ft.shooter);
    }
  }
}

function applyFTInput() {
  const ft = game.ft; if (!ft || !ft.active) return;
  const sh = ft.shooter; if (!sh || sh.id !== game.userIdx) { actions.length = 0; return; }
  while (actions.length) {
    const [a] = actions.shift();
    if (a === 'pause') { togglePause(); break; }
    if (a === 'shootDown' && sh.hasBall && sh.state === 'move' && ft.phase === 'shoot') startShot(sh, 'ft');
    else if (a === 'shootUp' && sh.state === 'shoot' && sh.sd && !sh.sd.released && !sh.sd.auto && sh.hasBall) {
      const lat = !IS_TOUCH ? 0 : (IS_IOS ? 0.062 : 0.040);
      sh.st = Math.max(0, sh.st - lat);
      releaseShot(sh);
    }
  }
}

// ------------------------------------------------------------------ inbounds
function inboundSpot(where, opts) {
  opts = opts || {};
  if (opts.near && where === 'sideline') {
    const p = opts.near;
    if (Math.abs(p.x) / HL > Math.abs(p.z) / HW) {
      return { x: Math.sign(p.x || 1) * (HL + 0.55), z: clamp(p.z, -HW + 1.0, HW - 1.0), side: 'baseline' };
    }
    return { x: clamp(p.x, -HL + 1.0, HL - 1.0), z: Math.sign(p.z || 1) * (HW + 0.55), side: 'sideline' };
  }
  if (where === 'baseline' || opts.hoop != null) {
    const H = HOOP[opts.hoop != null ? opts.hoop : (game.poss ^ 1)];
    const sx = Math.sign(H.x) || 1;
    return { x: sx * (HL + 0.55), z: 0, side: 'baseline' };
  }
  // default sideline, midcourt on the far side
  return { x: 0, z: HW + 0.55, side: 'sideline' };
}

function queueInbound(team, where, opts) {
  opts = opts || {};
  if (game._queuedInbound && game._queuedInbound.opts && game._queuedInbound.opts.afterMake && !opts.afterMake) return;
  game._queuedInbound = { team, where, opts, t: 0 };
  flushInbound();
}
function flushInbound() {
  const q = game._queuedInbound;
  if (!q) return;
  // Let a live dunk finish (dunkCam) and a replay play out before cutting to the inbound.
  // Autoplay / sim still skip the replay, but the dunker has to land or we stall with no step().
  if (game.replay && isAutoSkip()) skipReplay();
  if (game.dunkCam && isAutoSkip()) {
    game._dunkCamWait = (game._dunkCamWait || 0) + STEP;
    if (game._dunkCamWait > 1.6) { if (typeof clearDunkCam === 'function') clearDunkCam(); else game.dunkCam = null; }
  } else game._dunkCamWait = 0;
  if (game.replay || game.dunkCam) return;
  // Don't cut to inbound mid-drop — wait until the dunker lands (failsafe 1.8s).
  const dunking = (typeof players !== 'undefined') && players.some(p => p.state === 'dunk' || p.state === 'oop');
  if (dunking) {
    game._dunkWait = (game._dunkWait || 0) + STEP;
    if (game._dunkWait < 1.8) return;
  } else game._dunkWait = 0;
  // After a make, hold a beat so celebrations are visible (clock is already stopped).
  if (q.opts && q.opts.afterMake) {
    q.t = (q.t || 0) + STEP;
    const hold = isAutoSkip() ? 0.32 : 0.70;
    if (q.t < hold) return;
  }
  startInbound(q.team, q.where, q.opts);
  game._queuedInbound = null;
}

function startInbound(team, where, opts) {
  opts = opts || {};
  if (game.state === 'over' || game.state === 'menu') return;
  game.ft = null;
  game.state = 'inbound';
  const spot = inboundSpot(where, opts);
  const S = { x: spot.x, z: spot.z };
  const list = teamOf(team).filter(q => q.stun <= 0 && q.state !== 'stun').sort((a, b) => dist2(a.pos, S) - dist2(b.pos, S));
  const from = list[0] || teamOf(team)[0];
  if (!from) return;
  // v2: nobody teleports. The inbounder walks to the spot and steps out of bounds; everyone else jogs to his spot.
  const bp0 = ball.pos.clone();
  from.y = 0; from.vy = 0; from.state = 'move'; from.stun = 0;
  giveBall(from, 'sideline');
  ball.shot = null; ball.pass = null; ball.ibFlight = 0;
  if (ball.owner !== from) ball.owner = from;
  // after a make / nearby dead ball: the ball stays live on the floor (falls, bounces) and he goes and picks it up
  let fetch = false;
  const bv0 = ball.vel.clone();
  if (Math.hypot(bp0.x - from.pos.x, bp0.z - from.pos.z) < 5.0 && bp0.y < 3.4 && Math.abs(bp0.x) < HL + 1.5 && Math.abs(bp0.z) < HW + 1.5) {
    fetch = true; ball.pos.copy(bp0); if (ball.prev) ball.prev.copy(bp0); ball.vel.set(bv0.x * 0.5, Math.min(bv0.y, 0), bv0.z * 0.5);
  } else ball.vel.set(0, 0, 0);
  relaxLineupPoses(null);
  const faceIn = Math.abs(spot.x) > HL ? Math.atan2(-Math.sign(spot.x), 0) : Math.atan2(0, -Math.sign(spot.z));
  from._ibTo = { x: spot.x, z: spot.z };
  // Spread receivers in-bounds; defense denies with a gap (softer vs the user). Targets are computed from the spot.
  const rec = teamOf(team).filter(q => q !== from);
  const sx = Math.sign(spot.x) || 1;
  const inboundDeep = Math.abs(spot.x) > HL;
  rec.forEach((q, i) => {
    const along = (i - (rec.length - 1) / 2) * 2.4;
    const T = {};
    if (inboundDeep) { T.x = clamp(spot.x - sx * (3.2 + (i % 2) * 2.2), -HL + 1.2, HL - 1.2); T.z = clamp(along, -HW + 1.0, HW - 1.0); }
    else { T.z = clamp(Math.sign(spot.z) * (HW - 2.2 - (i % 2) * 1.6), -HW + 1.0, HW - 1.0); T.x = clamp(along * 1.4, -HL + 1.2, HL - 1.2); }
    q._ibTo = T; q.y = 0; q.vy = 0; q.state = 'move';
  });
  const defs = teamOf(opp(team));
  const Hd = HOOP[team];
  defs.forEach((d, i) => {
    const t = rec[i % Math.max(1, rec.length)] || rec[0];
    if (!t) return;
    const gap = (t.id === game.userIdx) ? 1.9 : 1.55;
    const tx = t._ibTo.x, tz = t._ibTo.z;
    const hx = Hd.x - tx, hz = Hd.z - tz, hl = Math.hypot(hx, hz) || 1;
    const D = { x: clamp(tx + (hx / hl) * gap, -HL + 0.6, HL - 0.6), z: clamp(tz + (hz / hl) * gap, -HW + 0.6, HW - 0.6) };
    for (let k = 0; k < 4; k++) { // keep ≥1.3 m off every inbound lane (spot → receiver spot)
      let worst = null, wd = 1.3;
      for (const q of rec) { const sd = segDist(D, S, q._ibTo); if (sd < wd) { wd = sd; worst = q; } }
      if (!worst) break;
      const lx = worst._ibTo.x - S.x, lz = worst._ibTo.z - S.z, ll = Math.hypot(lx, lz) || 1;
      const nx = -lz / ll, nz = lx / ll, sd = ((D.x - S.x) * nx + (D.z - S.z) * nz) >= 0 ? 1 : -1;
      D.x = clamp(D.x + nx * sd * (1.35 - wd), -HL + 0.6, HL - 0.6); D.z = clamp(D.z + nz * sd * (1.35 - wd), -HW + 0.6, HW - 0.6);
    }
    d._ibTo = D; d.y = 0; d.vy = 0; d.state = 'move';
  });
  for (const q of players) { q.cutT = 0; q.screen = 0; q._clearUntil = 0; q._ct = null; q._route = null; q.imps = null; q._ibCut = 0; }
  // Primary receiver: best open target spot; V-cut: sell deep (vPoint), then cut back to the catch spot.
  let to0 = null, bs = -1e9;
  for (const q of rec) {
    let lane = 9; for (const d of defs) if (d._ibTo) lane = Math.min(lane, segDist(d._ibTo, S, q._ibTo));
    let sc = lane * 1.4 - dist2(S, q._ibTo) * 0.08 + (q.id === game.userIdx ? 0.55 : 0);
    if (sc > bs) { bs = sc; to0 = q; }
  }
  let catchAt = null, vPoint = null;
  if (to0) {
    const inX = inboundDeep ? -Math.sign(spot.x) : 0, inZ = inboundDeep ? 0 : -Math.sign(spot.z);
    const lx = -inZ, lz = inX, side = ((to0._ibTo.x - spot.x) * lx + (to0._ibTo.z - spot.z) * lz) >= 0 ? 1 : -1;
    catchAt = { x: clamp(spot.x + inX * 2.7 + lx * side * 1.5, -HL + 1.0, HL - 1.0), z: clamp(spot.z + inZ * 2.7 + lz * side * 1.5, -HW + 1.0, HW - 1.0) };
    vPoint = { x: clamp(catchAt.x + inX * 2.1 + lx * side * 0.9, -HL + 1.0, HL - 1.0), z: clamp(catchAt.z + inZ * 2.1 + lz * side * 0.9, -HW + 1.0, HW - 1.0) };
    to0._ibTo = { x: vPoint.x, z: vPoint.z };
  }
  game.inbound = { from, team, side: spot.side, t: 0, T: INBOUND_T, loc: spot, to: to0 || null, catchAt, vPoint, faceIn, phase: fetch ? 'fetch' : 'walk', pt: 0 };
  game.state = 'inbound';
  game.poss = team;
  game.shotClock = 24;
  ball.restrict = -1;
  callout('INBOUNDS', (isAutoSkip() ? '' : '5 seconds'), 800);
  pushPbp(spot.side === 'baseline' ? 'Baseline inbound.' : 'Sideline inbound. Five to get it in.', 0.45);
  updateScoreHUD();
}

// hooper26: dead-ball separation. Inbound placement could leave bodies overlapping; live play then shoved them 0.6 m
// in one frame. maxStep=1 resolves fully (placement is a cut); small maxStep drifts during the inbound tick.
function separateDeadBall(fixed, maxStep) {
  for (let it = 0; it < 8; it++) {
    let any = false;
    for (let i = 0; i < players.length; i++) for (let j = i + 1; j < players.length; j++) {
      const a = players[i], b = players[j];
      const R = a.team === b.team ? 1.25 : a.radius + b.radius + 0.12;
      let dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z; const d = Math.hypot(dx, dz);
      if (d >= R) continue;
      any = true;
      if (d < 1e-4) { dx = 1; dz = 0; } else { dx /= d; dz /= d; }
      const pen = Math.min(R - d, maxStep);
      const wa = a === fixed ? 0 : b === fixed ? 1 : 0.5, wb = 1 - wa;
      a.pos.x -= dx * pen * wa; a.pos.z -= dz * pen * wa; b.pos.x += dx * pen * wb; b.pos.z += dz * pen * wb;
      for (const q of [a, b]) if (q !== fixed) { q.pos.x = clamp(q.pos.x, -HL + 0.5, HL - 0.5); q.pos.z = clamp(q.pos.z, -HW + 0.5, HW - 0.5); }
    }
    if (!any) break;
  }
}
// v2: inbound pass. Chest pass (short) or two-hand overhead (long) out of the wind-up, released from between the hands.
function throwInbound(from, to, kind) {
  if (!from || !to) return;
  game.inbound = null;
  game.state = 'play';
  game.poss = from.team; game.possT = 0; game.shotClock = 24;
  if (from.state !== 'move') from.state = 'move';
  const M = ball.pos.clone();
  for (const q of players) q._ibTo = null;
  if (!doPass(from, to)) { // never leave the ball in limbo: hand it in directly
    giveBall(to, 'pass');
  } else if (ball.pass) {
    ball.pass.inbound = true; ball.ibFlight = simTime || 1e-3;
    ball.pos.copy(M); if (ball.prev) ball.prev.copy(M);
    if (kind === 'overhead' && ball.pass.tgt) ball.pass.tgt.y = Math.max(ball.pass.tgt.y, 1.35 * (to.scale || 1));
    if (ball.pass.tgt) launchVel(ball.vel, ball.pos, ball.pass.tgt, ball.pass.T);
    ball.pass.kind = kind || 'chest';
  }
  from._ibArm = { kind: kind || 'chest', ph: 'release', t: 0 };
  from.poseT.reach = 0; from.reachUntil = 0;
  to.ibSafeUntil = simTime + 1.4; // no instant reach-in on the catch (press never jumps the first pass)
  pushPbp(`${lastName(from)} inbounds to ${lastName(to)}.`, 0.4);
}

function bestInboundTarget(from) {
  const rec = teamOf(from.team).filter(q => q !== from && q.stun <= 0);
  let best = rec[0], bs = -1e9;
  for (const q of rec) {
    let lane = 9;
    for (const d of teamOf(opp(from.team))) lane = Math.min(lane, segDist(d.pos, from.pos, q.pos));
    let s = lane * 1.4 - dist2(from.pos, q.pos) * 0.08;
    if (q.id === game.userIdx) s += 0.55;
    if (s > bs) { bs = s; best = q; }
  }
  return best;
}

// eased dead-ball movement (walk/jog to a spot); sets vel so locomotion + foot plant animate it
function ibGlide(q, T, vmax, dt, faceA) {
  const dx = T.x - q.pos.x, dz = T.z - q.pos.z, d = Math.hypot(dx, dz);
  const sp = d > 0.05 ? Math.min(vmax, 0.6 + d * 3.2) * Math.min(1, d / 0.12) : 0;
  const k = 1 - Math.exp(-6 * dt);
  q.vel.x += ((d > 1e-4 ? dx / d : 0) * sp - q.vel.x) * k; q.vel.z += ((d > 1e-4 ? dz / d : 0) * sp - q.vel.z) * k;
  q.pos.x += q.vel.x * dt; q.pos.z += q.vel.z * dt;
  const cs = Math.hypot(q.vel.x, q.vel.z);
  if (cs > 1.1) turnFace(q, Math.atan2(q.vel.x, q.vel.z), 10, dt, 9); // v2y: plant-and-go to the spot (7/6 crabbed 50–70° for 0.3 s)
  else if (faceA != null) turnFace(q, faceA, 6, dt, 5);
  return d;
}

function tickInbound(dt) {
  const ib = game.inbound;
  if (!ib) {
    flushInbound();
    if (!game.inbound) {
      if (game._queuedInbound) return; // waiting on a dunk / and-one replay
      if (game.state === 'inbound') game.state = 'play';
    }
    return;
  }
  if (game.replay && isAutoSkip()) skipReplay();
  if (game.replay) return;
  ib.t += dt; ib.pt += dt;
  if ((game.foulLock || 0) > 0) game.foulLock = Math.max(0, game.foulLock - dt);
  const from = ib.from;
  for (const p of players) { p.prevPos.copy(p.pos); p.prevY = p.y; p.prevFace = p.face; }
  for (const p of players) { if (p !== from) { p.y = Math.max(0, p.y - 4 * dt); if (p.y <= 0) { p.y = 0; p.vy = 0; } } }
  const auto = isAutoSkip() || (from && from.id !== game.userIdx);
  const ballA = q => Math.atan2(ball.pos.x - q.pos.x, ball.pos.z - q.pos.z);
  // everyone but the inbounder and the cutting receiver jogs to his spot, then squares up to the ball
  for (const q of players) {
    if (q === from || (q === ib.to && ib.phase !== 'walk' && ib.phase !== 'fetch')) continue;
    // v2y: the human keeps his stick during the dead-ball setup (he used to be auto-jogged sideways to a spot mid-stride)
    if (isHumanUser(q) && q.intent && q.intent.idle <= 0.35) {
      const ix = q.intent.x, iz = q.intent.z, im = Math.min(1, Math.hypot(ix, iz));
      const vm = q.intent.turbo ? 6.0 : im <= 0.5 ? lerp(0.5, 1.2, im / 0.5) : lerp(1.2, 4.0, (im - 0.5) / 0.5);
      const tgt = { x: clamp(q.pos.x + (im > 0.02 ? ix / im : 0) * vm * 0.6, -HL + 0.4, HL - 0.4), z: clamp(q.pos.z + (im > 0.02 ? iz / im : 0) * vm * 0.6, -HW + 0.4, HW - 0.4) };
      ibGlide(q, tgt, vm, dt, im > 0.1 ? Math.atan2(ix, iz) : ballA(q));
    } else if (q._ibTo) ibGlide(q, q._ibTo, q.team === ib.team ? 4.4 : 4.6, dt, ballA(q));
    else { q.vel.x *= Math.max(0, 1 - 6 * dt); q.vel.z *= Math.max(0, 1 - 6 * dt); }
  }
  if (from) {
    from.y = 0; from.vy = 0;
    if (!from.hasBall && !ball.pass) { giveBall(from, 'sideline'); ball.shot = null; ball.pass = null; ball.ibFlight = 0; }
    if (ib.phase === 'fetch') {
      // dead ball rolls / bounces; he walks to it and scoops it up, then walks it out
      ball.vel.y -= G * dt; ball.pos.addScaledVector(ball.vel, dt);
      if (ball.pos.y < 0.12) { ball.pos.y = 0.12; ball.vel.y = Math.abs(ball.vel.y) > 0.8 ? -ball.vel.y * 0.55 : 0; ball.vel.x *= 0.86; ball.vel.z *= 0.86; }
      ball.vel.x *= Math.max(0, 1 - 0.8 * dt); ball.vel.z *= Math.max(0, 1 - 0.8 * dt);
      if (ball.prev) ball.prev.copy(ball.pos);
      const bx = ball.pos.x - from.pos.x, bz = ball.pos.z - from.pos.z, bd = Math.hypot(bx, bz) || 1;
      const d = ibGlide(from, { x: ball.pos.x - (bx / bd) * 0.42, z: ball.pos.z - (bz / bd) * 0.42 }, 4.0, dt, Math.atan2(bx, bz));
      if ((d < 0.22 && ball.pos.y < 1.6) || ib.t > 1.7) { ib.phase = 'walk'; ib.pick = 0; } // v4a: was 2.2 s
    } else if (ib.phase === 'walk') {
      const d0 = Math.hypot(ib.loc.x - from.pos.x, ib.loc.z - from.pos.z);
      const secured = !from.bones || !from.bones.lHand || (ib._hg != null && ib._hg < 0.25);
      const d = ibGlide(from, ib.loc, !secured && ib.t < 2.4 ? 2.0 : (ib.t > 2.4 ? 5.0 : (d0 > 3.5 ? 4.3 : 3.3)), dt, ib.faceIn); // v4a: brisker walk-out (was 1.2 m/s until 3.0 s)
      if (d < 0.16 || ib.t > 2.6) { ib.phase = 'set'; ib.pt = 0; }
    } else {
      // planted out of bounds at the spot, squared to the court
      ibGlide(from, ib.loc, 4.5, dt, null);
      turnFace(from, ib.to ? Math.atan2(ib.to.pos.x - from.pos.x, ib.to.pos.z - from.pos.z) : ib.faceIn, 6, dt, 5);
    }
    // the ball rides between his hands (two-hand hold), easing in from where it was picked up
    if (from.hasBall && !ball.pass && from.bones && from.bones.lHand && ib.phase !== 'fetch') {
      from.bones.lHand.getWorldPosition(_v1); from.bones.rHand.getWorldPosition(_v2);
      _v1.add(_v2).multiplyScalar(0.5); from.fwd(_v3); _v1.addScaledVector(_v3, 0.09); _v1.y += 0.02;
      if (!from._ibArm || from._ibArm.ph === 'release') from._ibArm = { kind: 'chest', ph: 'hold', t: 0 };
      const dd = ball.pos.distanceTo(_v1), mx = 6 * dt; ib._hg = dd;
      if (dd > mx) ball.pos.lerp(_v1, mx / dd); else ball.pos.copy(_v1);
      ball.vel.set(0, 0, 0); if (ball.prev) ball.prev.copy(ball.pos);
    }
  }
  separateDeadBall(from, 0.012);
  // receiver: V-cut — sell deep, plant, cut back to the ball
  const r = ib.to;
  if (r && r !== from && ib.catchAt && r.state === 'move' && ib.phase !== 'walk' && ib.phase !== 'fetch') {
    if (!r._ibCut) { const dV = ibGlide(r, ib.vPoint, 3.0, dt, ballA(r)); if (dV < 0.35 || ib.pt > 0.55) { r._ibCut = ib.t; } }
    else ibGlide(r, ib.catchAt, 4.8, dt, null);
    if (r._ibCut && Math.hypot(r.vel.x, r.vel.z) < 1.2) turnFace(r, ballA(r), 8, dt, 6);
  }
  // throw: after the cut starts (ball meets the receiver as he arrives); wind-up first
  const minSet = isAutoSkip() ? 0.30 : (from && from.id === game.userIdx ? 0.55 : 0.45);
  if (from && from.hasBall && ib.phase === 'set' && ib.pt >= minSet) {
    const cutting = r && r._ibCut && (ib.t - r._ibCut) > 0.15;
    const ready = cutting || ib.pt > 1.3 || ib.t > 3.0; // v4a: inbounds took up to 4.9 s (was 1.9 / 4.6 / 1.25 / 4.0)
    if (ready && (auto || ib.pt > 0.9 || ib.t > 3.0)) ib.phase = 'windup', ib.wt = 0;
  }
  if (from && from.hasBall && ib.phase === 'windup') {
    let to = ib.to;
    if (!to || to.stun > 0 || teamOf(opp(from.team)).some(d => segDist(d.pos, from.pos, to.pos) < 0.7)) to = bestInboundTarget(from);
    if (to !== ib.to) ib.to = to;
    const kind = to && dist2(from.pos, to.pos) > 6.5 ? 'overhead' : 'chest';
    from._ibArm = { kind, ph: 'windup', t: ib.wt };
    ib.wt += dt;
    if (ib.wt >= 0.20) { if (to) throwInbound(from, to, kind); else { game.inbound = null; game.state = 'play'; } }
  } else if (ib.t > 6.5) {
    // Failsafe: never stall a dead-ball inbound (missing owner, failed pass, leftover dunkCam).
    const to = from && bestInboundTarget(from);
    if (from && from.hasBall && to) throwInbound(from, to, 'chest');
    else { game.inbound = null; game.state = 'play'; }
  }
  if (!auto && from && from.hasBall && ib.t > 4.2 && ib.t < 4.3) callout('5 SECONDS', '', 500);
}

function applyInboundInput() {
  const ib = game.inbound; if (!ib) return;
  const from = ib.from; if (!from || from.id !== game.userIdx) { actions.length = 0; return; }
  while (actions.length) {
    const [a, arg] = actions.shift();
    if (a === 'pause') { togglePause(); break; }
    if ((a === 'pass' || a === 'passTo' || a === 'lob' || a === 'bounce') && from.hasBall) {
      if (ib.phase !== 'set' || ib.pt < 0.35) continue; // walk to the spot / let the receiver start his cut first
      if (a === 'passTo' && arg) ib.to = arg;
      ib.phase = 'windup'; ib.wt = 0;
    }
  }
}

function tickDeadBall(dt) {
  flushInbound();
  if (game.state === 'ft') tickFT(dt);
  else if (game.state === 'inbound') tickInbound(dt);
}

function maybePutback(p, how) {
  if (!p) return;
  p.putback = 0;
  if (how !== 'rebound' && how !== 'loose') return;
  const d = hoopDist(p);
  const offBoard = (how === 'rebound' && ball.lastTeam === p.team) || (how === 'loose' && ball.lastTeam === p.team);
  if (offBoard && d < 2.8) {
    p.pivotOn = false;
    p.liveDribble = true;
    // Automatic putbacks on every close ORB were a scoring loop in hooper18–19.
    // The human can still shoot immediately; this flag only auto-fires AI.
    let defNear = 9;
    for (const o of teamOf(opp(p.team))) defNear = Math.min(defNear, dist2(o.pos, p.pos));
    const go = defNear > 1.45 && Math.random() < (autoplayCpu() || p.team === 1 ? 0.05 : 0.55);
    if (go) p.putback = 1.0;
  }
}

function maybeBlockFoul(def, shooter, handDist, reach, tRel) {
  if (!def || !shooter || def.team === shooter.team) return false;
  if (game.state !== 'play') return false;
  if ((game.foulLock || 0) > 0 || game.pendingFoul) return false;
  const bodyClose = dist2(def.pos, shooter.pos) < (def.radius + shooter.radius + 0.28);
  const handClose = handDist < reach * 0.68;
  if (handClose) return false; // clean block path
  if (!bodyClose) return false;
  if (tRel != null && tRel < 0.12) return false;
  if (Math.random() < foulChance(def, shooter, 'block')) {
    callFoul(def, shooter, 'block');
    return true;
  }
  return false;
}

function feelContactPair(a, b, nx, nz, rv, rvt, solid) {
  if (typeof contactReact === 'function') contactReact(a, b, nx, nz, rv, rvt, solid);
  const h = a.hasBall ? a : b.hasBall ? b : null;
  const def = h === a ? b : h === b ? a : null;
  if (h && def && def.team !== h.team) {
    const hx = HOOP[h.team].x - h.pos.x, hz = HOOP[h.team].z - h.pos.z;
    const inFront = ((def.pos.x - h.pos.x) * hx + (def.pos.z - h.pos.z) * hz) > 0;
    const planted = !!(def.intense || def.sliding || (def.poseT && def.poseT.def > 0.3) || def.y > 0.05 || Math.hypot(def.vel.x, def.vel.z) < 2.6);
    const hSp = Math.hypot(h.vel.x, h.vel.z);
    if (!inFront) {
      // hip-to-hip ride: share a bit of tangent speed, don't pin the handler
      const ride = 0.28;
      h.vel.x = h.vel.x * (1 - ride) + def.vel.x * ride;
      h.vel.z = h.vel.z * (1 - ride) + def.vel.z * ride;
      h.bumpT = Math.max(h.bumpT || 0, 0.07);
      def.bumpT = Math.max(def.bumpT || 0, 0.07);
    } else if (!planted && hSp > 4.3 && rv < -0.6) {
      // blow-by: late defender gets a stumble, handler keeps most of their speed
      def.bumpT = Math.max(def.bumpT || 0, 0.16);
      def.vel.x -= nx * 0.9; def.vel.z -= nz * 0.9;
      h.bumpT = Math.min(h.bumpT || 0.08, 0.06);
    } else if (inFront && planted && def.y > 0.18 && isActOfShooting(h) && rv < -0.5) {
      maybeBlockFoul(def, h, 9, 1, 0.2);
    }
  }
  // mid-air impulse (both off the floor)
  if (a.y > 0.12 && b.y > 0.12 && a.team !== b.team) {
    const imp = 0.55;
    a.vel.x -= nx * imp; a.vel.z -= nz * imp;
    b.vel.x += nx * imp; b.vel.z += nz * imp;
    const sh = (a.state === 'shoot' || a.state === 'dunk') ? a : (b.state === 'shoot' || b.state === 'dunk') ? b : null;
    if (sh) {
      sh.alteredFinish = true;
      if (sh.sd) sh.sd.contest0 = Math.max(sh.sd.contest0 || 0, 0.72);
    }
  }
}

// v2 contact reaction layer (on top of collide; collide itself is untouched). Reads impact speed (closing velocity
// along the contact normal) and direction, then gives each body a short upper-body reaction (spine lean / twist,
// applied in posePlayer) plus a small velocity nudge so bodies glance off each other instead of sliding or sticking.
// kinds: bodyup (handler absorbs a planted defender), chest (defender / off-ball chest bump), stumble (late defender beaten
// on a drive), absorb (handler rides through), hip (hip-to-hip check), brush / shoulder (screen contact).
function setReact(p, kind, ux, uz, amp, d, yaw) {
  const now = simTime || 0;
  if ((p._crNext || 0) > now && p.cReact && (p.cReact.amp || 0) >= amp) return false;
  const ul = Math.hypot(ux, uz) || 1;
  p.cReact = { kind, t0: now, d, ux: ux / ul, uz: uz / ul, amp: Math.min(amp, 0.22), yaw: yaw || 0 };
  p._crNext = now + d * 0.85;
  const C = game._cr || (game._cr = { n: 0 }); C.n++; C[kind] = (C[kind] || 0) + 1;
  return true;
}
function crNudge(p, vx, vz, dur) {
  if (typeof isHumanUser === 'function' && isHumanUser(p)) { vx *= 0.35; vz *= 0.35; }
  const m = Math.hypot(vx, vz); if (m > 0.6) { vx *= 0.6 / m; vz *= 0.6 / m; }
  pushImpulse(p, vx, vz, dur || 0.16);
}
function contactReact(a, b, nx, nz, rv, rvt, solid) {
  if (game.state !== 'play' || a.team === b.team) return;
  if ((a.y || 0) > 0.1 || (b.y || 0) > 0.1 || a.state !== 'move' || b.state !== 'move') return;
  const imp = Math.max(0, -rv), tx = -nz, tz = nx;
  // sustained contact bookkeeping (anti-stick)
  const now = simTime || 0;
  for (const [p, q] of [[a, b], [b, a]]) { if (p._ctWith === q.id && now - (p._ctLast || 0) < 0.1) p._ctDur = (p._ctDur || 0) + (now - p._ctLast); else { p._ctWith = q.id; p._ctDur = 0; } p._ctLast = now; }
  const scr = (a.screen || 0) > 0 ? a : (b.screen || 0) > 0 ? b : null;
  if (scr) {
    const O = scr === a ? b : a, sg = scr === a ? 1 : -1; // n points a→b: away-from-screener for O is sg*n
    if (imp > 0.5 || Math.abs(rvt) > 0.8) {
      const k = Math.min(1, imp / 3);
      const oT = (O.vel.x * tx + O.vel.z * tz) >= 0 ? 1 : -1; // O keeps fighting around the screen on his side
      if (setReact(O, 'brush', sg * nx, sg * nz, 0.08 + 0.07 * k, 0.34, -oT * (0.16 + 0.10 * k))) crNudge(O, tx * oT * 0.55 + sg * nx * 0.2, tz * oT * 0.55 + sg * nz * 0.2, 0.18);
      setReact(scr, 'shoulder', -sg * nx, -sg * nz, 0.04 + 0.04 * k, 0.26, oT * 0.08);
    }
    return;
  }
  const h = a.hasBall ? a : b.hasBall ? b : null;
  if (h) {
    const def = h === a ? b : a, sgD = def === b ? 1 : -1; // direction h→def = sgD*n
    const hx = HOOP[h.team].x - h.pos.x, hz = HOOP[h.team].z - h.pos.z;
    const inFront = ((def.pos.x - h.pos.x) * hx + (def.pos.z - h.pos.z) * hz) > 0;
    const planted = !!(def.intense || def.sliding || (def.poseT && def.poseT.def > 0.3) || Math.hypot(def.vel.x, def.vel.z) < 2.6);
    const hSp = Math.hypot(h.vel.x, h.vel.z);
    if (!inFront || Math.abs(rvt) > Math.max(1.2, imp * 1.4)) {
      if (imp > 0.9 || Math.abs(rvt) > 1.8) { // hip-to-hip: both lean away a touch, handler keeps going
        setReact(h, 'hip', -sgD * nx, -sgD * nz, 0.06, 0.28, 0);
        setReact(def, 'hip', sgD * nx, sgD * nz, 0.07, 0.28, 0);
      }
    } else if (!planted && hSp > 4.0 && imp > 2.4) {
      const ux = h.vel.x / (hSp || 1), uz = h.vel.z / (hSp || 1);
      if (setReact(def, 'stumble', ux * 0.6 + sgD * nx, uz * 0.6 + sgD * nz, 0.17, 0.46, 0.18)) crNudge(def, sgD * nx * 0.45 + ux * 0.25, sgD * nz * 0.45 + uz * 0.25, 0.22);
      setReact(h, 'absorb', -sgD * nx, -sgD * nz, 0.05, 0.26, 0);
    } else if (imp > 1.1) {
      const k = Math.min(1, imp / 4);
      setReact(h, 'bodyup', -sgD * nx, -sgD * nz, 0.08 + 0.07 * k, 0.36, 0);
      setReact(def, 'chest', sgD * nx, sgD * nz, 0.05 + 0.05 * k, 0.30, 0);
    }
  } else if (imp > 1.7) {
    const k = Math.min(1, (imp - 1.2) / 3);
    if (setReact(a, 'chest', -nx, -nz, 0.05 + 0.06 * k, 0.30, 0)) crNudge(a, -nx * 0.25 * k, -nz * 0.25 * k, 0.14);
    if (setReact(b, 'chest', nx, nz, 0.05 + 0.06 * k, 0.30, 0)) crNudge(b, nx * 0.25 * k, nz * 0.25 * k, 0.14);
  }
  // anti-stick: two bodies leaning on each other for > 0.45 s with no tangent motion peel apart along the tangent
  if ((a._ctDur || 0) > 0.45 && Math.abs(rvt) < 0.5 && !a.hasBall && !b.hasBall) {
    const s = ((a.id + b.id) & 1) ? 1 : -1;
    crNudge(a, tx * s * 0.45, tz * s * 0.45, 0.2); crNudge(b, -tx * s * 0.45, -tz * s * 0.45, 0.2);
    a._ctDur = 0; b._ctDur = 0;
    const C = game._cr || (game._cr = { n: 0 }); C.peel = (C.peel || 0) + 1;
  }
}

// hooper26: ball watchdog. Any live ball with no owner that sits still for 1.5 s, stays loose for 4.5 s, or a
// shot/pass that never resolves gets resolved: drop it off the rim/board, hand it to a player who is right there, or
// stop play with an inbound for the team that did not touch it last. Counts are exposed for QA (must stay at 0 stalls).
function ballWatchdog(dt) {
  const w = game._bw || (game._bw = { still: 0, loose: 0, fired: [] });
  if (game.state !== 'play' || ball.owner || game.replay || game.dunkCam || game._queuedInbound) { w.still = 0; w.loose = 0; return; }
  const sp = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
  const flying = (ball.pass && ball.pass.t < (ball.pass.T || 0.6) + 1.2)
    || (ball.shot && !ball.shot.ground && ball.shot.t < 4.5 && (!ball.shot.rim || (ball.pos.y > 2.2 && sp > 1.2)));
  if (flying) { w.still = 0; w.loose = 0; return; }
  w.loose += dt; w.still = sp < 0.6 ? w.still + dt : 0;
  if (w.still < 1.5 && w.loose < 4.5) return;
  const oob = Math.abs(ball.pos.x) > HL + 0.08 || Math.abs(ball.pos.z) > HW + 0.08;
  // If a fast-bouncing shot just sailed out of bounds above the 1.4m line, resolve cleanly via OOB inbound without logging a stall.
  if (oob && sp > 1.0 && w.still < 1.5) {
    w.still = 0; w.loose = 0;
    const t = ball.restrict >= 0 ? opp(ball.restrict) : opp(ball.lastTeam);
    ball.shot = null; ball.pass = null; ball.vel.set(0, 0, 0);
    if (typeof queueInbound === 'function') queueInbound(t, 'sideline', { near: { x: ball.pos.x, z: ball.pos.z } });
    return;
  }
  const kind = w.still >= 1.5 ? 'still' : 'loose';
  let nd = 99, nid = -1; for (const p of players) { const d = Math.hypot(p.pos.x - ball.pos.x, p.pos.z - ball.pos.z); if (d < nd) { nd = d; nid = p.id; } }
  w.fired.push({ t: +simTime.toFixed(2), kind, x: +ball.pos.x.toFixed(2), y: +ball.pos.y.toFixed(2), z: +ball.pos.z.toFixed(2), v: +sp.toFixed(2), bs: ball.state,
    shot: ball.shot ? (ball.shot.kind + (ball.shot.rim ? '/rim' : '') + (ball.shot.ground ? '/gr' : '')) : null, pass: !!ball.pass, restrict: ball.restrict, near: nid, nd: +nd.toFixed(2), nst: nid >= 0 ? (players.find(q => q.id === nid) || {}).state : null });
  w.still = 0; w.loose = 0;
  if (game.pendingFoul && game.pendingFoul.shooting && typeof concludeMissedShot === 'function') { concludeMissedShot(); return; }
  ball.pass = null;
  // Stuck up high right at the rim / backboard: roll it off toward the court (never teleport from midcourt/OOB).
  const H = dist2(ball.pos, HOOP[0]) < dist2(ball.pos, HOOP[1]) ? HOOP[0] : HOOP[1];
  if (!oob && ball.pos.y > 2.2 && dist2(ball.pos, H) < 1.8 && sp < 1.5) {
    ball.pos.set(H.x - Math.sign(H.x) * 0.55, Math.min(ball.pos.y, RIM_Y + 0.25), H.z + (Math.random() - 0.5) * 0.3);
    ball.vel.set(-Math.sign(H.x) * 1.3, 0.6, (Math.random() - 0.5) * 1.0);
    if (ball.shot) { ball.shot.rim = true; ball.shot.make = false; }
    return;
  }
  if (!oob) {
    let best = null, bd = 1e9;
    for (const p of players) {
      if (p.stun > 0 || p.state !== 'move' || ball.restrict === p.team) continue;
      const d = Math.hypot(p.pos.x - ball.pos.x, p.pos.z - ball.pos.z); if (d < bd) { bd = d; best = p; }
    }
    if (best && bd < 2.2) { giveBall(best, 'loose'); return; }
  }
  const t = ball.restrict >= 0 ? opp(ball.restrict) : opp(ball.lastTeam);
  ball.shot = null; ball.vel.set(0, 0, 0);
  if (typeof queueInbound === 'function') queueInbound(t, 'sideline', { near: { x: ball.pos.x, z: ball.pos.z } });
}

function applyBoxOutSeals() {
  for (let i = 0; i < players.length; i++) {
    const a = players[i];
    if ((a.boxOut || 0) <= 0) continue;
    const H = ball.shot ? HOOP[ball.shot.hoop] : HOOP[a.team];
    for (let j = 0; j < players.length; j++) {
      if (i === j) continue;
      const b = players[j];
      if (a.team === b.team) continue;
      const d = dist2(a.pos, b.pos);
      if (d > a.radius + b.radius + 0.55) continue;
      const aIn = Math.hypot(a.pos.x - H.x, a.pos.z - H.z);
      const bIn = Math.hypot(b.pos.x - H.x, b.pos.z - H.z);
      if (aIn < bIn - 0.05) {
        // a has inside position: bump b away from the hoop
        // hooper26: was += 1.1 m/s per 120 Hz STEP (unbounded) → players got launched at 20–25 m/s ("teleports").
        // Now: ease the outward component up to 1.1 m/s, never beyond.
        const bx = b.pos.x - H.x, bz = b.pos.z - H.z, bl = Math.hypot(bx, bz) || 1, ox = bx / bl, oz = bz / bl;
        const vo = b.vel.x * ox + b.vel.z * oz;
        if (vo < 1.1) { const add = (1.1 - vo) * Math.min(1, 14 * STEP); b.vel.x += ox * add; b.vel.z += oz * add; }
        // Sealed, backed-in body: a small positional give away from the hoop, never a snap or velocity pump.
        const want = a.radius + b.radius + 0.10;
        if (d < want) {
          const px = b.pos.x - a.pos.x, pz = b.pos.z - a.pos.z, pl = Math.hypot(px, pz) || 1;
          const give = Math.min(0.016, want - d);
          b.pos.x += (px / pl) * give * 0.65 + ox * give * 0.35;
          b.pos.z += (pz / pl) * give * 0.65 + oz * give * 0.35;
        }
        b.bumpT = Math.max(b.bumpT || 0, 0.12);
        a.bumpT = Math.max(a.bumpT || 0, 0.06);
      }
    }
  }
}

function pickupBias(p, hd) {
  // Inside position / being boxed out makes a contested board harder from behind.
  if ((p.boxOut || 0) > 0) return hd * 0.86;
  for (const o of teamOf(opp(p.team))) {
    if ((o.boxOut || 0) > 0 && dist2(o.pos, p.pos) < 1.15) {
      const H = ball.shot ? HOOP[ball.shot.hoop] : HOOP[p.team];
      const oIn = Math.hypot(o.pos.x - H.x, o.pos.z - H.z);
      const pIn = Math.hypot(p.pos.x - H.x, p.pos.z - H.z);
      if (oIn < pIn) return hd * 1.22;
    }
  }
  return hd;
}

// Lead-change helper used from scored().
function noteLeadChange(team, pts) {
  const s = game.score;
  const prev0 = s[0] - (team === 0 ? pts : 0);
  const prev1 = s[1] - (team === 1 ? pts : 0);
  if (prev0 === prev1 && s[team] > s[team ^ 1]) {
    const name = (typeof TEAMS !== 'undefined' && TEAMS[team] && (TEAMS[team].abbr || TEAMS[team].name)) || (team === 0 ? 'HOME' : 'AWAY');
    pushPbp(`${name} takes the lead, ${s[0]}–${s[1]}.`, 1);
  } else if (prev0 !== prev1 && s[0] === s[1]) {
    pushPbp(`Tied at ${s[0]}.`, 0.9);
  }
}

if (typeof window !== 'undefined') {
  window.__rr = Object.assign(window.__rr || {}, {
    startInbound, startFreeThrows, callFoul, pushPbp, tickFT, tickInbound, tickDeadBall,
    BONUS_AT, FT_DIST, flushInbound, queueInbound, maybePutback, maybeBlockFoul,
    isLiveState, simActive, inBonus, ballWatchdog, applyFTInput, applyInboundInput, resolvePendingFoul, concludeMissedShot, relaxLineupPoses, standArms
  });
}

// ------------------------------------------------------------------ hooper19: celebrations, reactions, crowd bed, catch helpers
function crowdLevel() {
  if (typeof game === 'undefined') return 0.2;
  if (game.state === 'ft') return 0.20;
  if (game.state === 'inbound') return clamp(0.16 + (game.hype || 0) * 0.25, 0.12, 0.45);
  const margin = Math.abs((game.score[0] || 0) - (game.score[1] || 0));
  const late = !!(game.sudden || game.overtime || (game.quarter >= 4 && game.clock < 60));
  const close = margin <= 8;
  let base = 0.20 + (game.hype || 0) * 0.50;
  if (late && close) base += 0.28;
  else if (late) base += 0.10;
  else if (close && game.quarter >= 3) base += 0.06;
  // Blowouts should not stay topped-out on every mid-range make.
  if (margin >= 18 && !late) base *= 0.62;
  return clamp(base, 0.10, 0.95);
}
function scoreHype(pts, kind) {
  if (kind === 'dunk' || kind === 'oop' || pts === 3) return 0.50;
  return 0.26;
}
function scoreCrowdBurst(pts, kind) {
  if (kind === 'dunk' || kind === 'oop' || pts === 3) return 0.95;
  return 0.42;
}
function startCelebrate(p, dur, style) {
  if (!p || !p.poseT) return;
  let d = dur == null ? 1.05 : dur;
  if (p.onFire) d += 0.22;
  p.poseT.cheer = 1;
  p.poseT.miss = 0;
  p.poseT.dunk = 0;
  if (p.pose) { p.pose.dunk = 0; p.pose.cheer = Math.max(p.pose.cheer || 0, 0.85); }
  p.cheerUntil = (typeof simTime === 'number' ? simTime : 0) + d;
  p.missUntil = 0;
  p._cheerStyle = style || (p.onFire ? 'fist' : 'fist');
}
function startMissReact(p, dur, kind) {
  if (!p || !p.poseT) return;
  if (p.poseT.cheer > 0.4 || (p.cheerUntil || 0) > (typeof simTime === 'number' ? simTime : 0)) return;
  const d = dur == null ? 0.80 : dur;
  p.poseT.miss = 1;
  if (p.pose) p.pose.miss = Math.max(p.pose.miss || 0, 0.90);
  p.missUntil = (typeof simTime === 'number' ? simTime : 0) + d;
  p._missKind = kind || 'frust';
}
function tickReactions() {
  const t = typeof simTime === 'number' ? simTime : 0;
  if (typeof players === 'undefined') return;
  for (const p of players) {
    if ((p.cheerUntil || 0) && t >= p.cheerUntil) { if (p.poseT) p.poseT.cheer = 0; p.cheerUntil = 0; }
    if ((p.missUntil || 0) && t >= p.missUntil) { if (p.poseT) p.poseT.miss = 0; p.missUntil = 0; }
  }
}
function reactToScore(shooter, pts, kind, opts) {
  if (!shooter) return;
  const big = pts === 3 || kind === 'dunk' || kind === 'oop' || !!(opts && (opts.andOne || opts.winner));
  const t = typeof simTime === 'number' ? simTime : 0;
  if (!(kind === 'dunk' && shooter.sd && shooter.sd.bb)) startCelebrate(shooter, big ? 1.20 : 1.05); // v3z: no fist-pump hold after a bb dunk (straight back into play)
  if (typeof teamOf === 'function') {
    for (const q of teamOf(shooter.team)) {
      if (q === shooter) continue;
      const d = typeof dist2 === 'function' ? dist2(q.pos, shooter.pos) : 99;
      if (d < 8.0) {
        startCelebrate(q, big ? 1.00 : 0.90, 'point');
        q._ackUntil = t + 1.05;
        q._ackId = shooter.id;
      }
    }
    for (const q of teamOf(opp(shooter.team))) {
      if (q.state === 'move' && (q.y || 0) < 0.12) startMissReact(q, 0.95, 'letdown');
    }
  }
}
function isWinnerBasket(team) {
  if (typeof game === 'undefined') return false;
  if (game.score[team] <= game.score[team ^ 1]) return false;
  if (game.sudden) return true;
  if (game.clock <= 0.08 && (game.quarter >= 4 || game.overtime)) return true;
  return false;
}

if (typeof window !== 'undefined') {
  window.__rr = Object.assign(window.__rr || {}, {
    crowdLevel, scoreHype, scoreCrowdBurst, startCelebrate, startMissReact,
    tickReactions, reactToScore, isWinnerBasket, isHumanUser, autoplayCpu
  });
}


