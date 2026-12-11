// RIM RIOT — recorded CC0 court SFX (see CREDITS.md) + original "He's on fire!" voice.
// iOS unlock: audioSession playback + looping silent <audio playsinline>, retried until running.
const AC = window.AudioContext || window.webkitAudioContext;
let ctx = null, master = null, comp = null, crowdGain = null, crowdSrc = null;
let homeGain = null, awayGain = null, fireGain = null, enabled = true;
const buffers = {}, rawBuf = {}, lastPick = {};
let lastVoice = 0;
const pendingVoice = [];
const SFX_GROUPS = {
  dribble: ['dribble_01', 'dribble_02', 'dribble_03', 'dribble_04', 'dribble_05', 'dribble_06', 'dribble_07'],
  bounce: ['bounce_01', 'bounce_02', 'bounce_03'],
  swish: ['swish_01', 'swish_02', 'swish_03', 'swish_04'],
  rim: ['rim_01', 'rim_02', 'rim_03', 'rim_04'],
  board: ['board_01'],
  squeak: ['squeak_01', 'squeak_02', 'squeak_03', 'squeak_04'],
  pass: ['pass_01', 'catch_01', 'catch_02'],
  catch: ['catch_01', 'catch_02', 'catch_03'],
  whoosh: ['whoosh_01'],
  whistle: ['whistle_01'],
  buzzer: ['buzzer_01', 'buzzer_02'],
  bump: ['bump_01', 'catch_03'],
  slam: ['board_01', 'rim_02'],
  steal: ['catch_03', 'bump_01'],
  shove: ['bump_01'],
  release: ['whoosh_01'],
  fire: ['crowd_roar_01'],
  cheer: ['crowd_cheer_01', 'crowd_cheer_02', 'crowd_cheer_03'],
  roar: ['crowd_roar_01'],
  groan: ['crowd_groan_01']
};
const PRELOAD = [
  'onfire', 'crowd_bed', 'crowd_cheer_loop',
  ...new Set(Object.values(SFX_GROUPS).flat())
];

export function setEnabled(v) { enabled = v; if (master) master.gain.value = v ? 0.82 : 0; }

let silentEl = null, unlockTimer = null, unlockTries = 0, listenersBound = false;
const SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

function setPlaybackSession() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
}
function ensureSilentEl() {
  if (silentEl || typeof document === 'undefined') return silentEl;
  silentEl = document.createElement('audio');
  silentEl.setAttribute('playsinline', '');
  silentEl.setAttribute('webkit-playsinline', '');
  silentEl.setAttribute('autoplay', '');
  silentEl.loop = true;
  silentEl.preload = 'auto';
  silentEl.muted = false;
  silentEl.volume = 0.0001;
  silentEl.src = SILENT_WAV;
  silentEl.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;left:-99px;';
  (document.body || document.documentElement).appendChild(silentEl);
  return silentEl;
}
function playSilentEl() {
  const el = ensureSilentEl();
  if (!el) return;
  try { const p = el.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
}
function kickResume() {
  if (!ctx) return;
  if (ctx.state === 'running') return;
  try { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
}
function scheduleUnlockRetry() {
  if (unlockTimer) return;
  unlockTries = 0;
  unlockTimer = setInterval(() => {
    if (ctx && ctx.state === 'running') { clearInterval(unlockTimer); unlockTimer = null; return; }
    if (++unlockTries > 48) { clearInterval(unlockTimer); unlockTimer = null; return; }
    setPlaybackSession();
    playSilentEl();
    kickResume();
  }, 250);
}
function bindAudioLifecycle() {
  if (listenersBound || typeof document === 'undefined') return;
  listenersBound = true;
  const go = () => { try { unlock(); } catch (e) {} };
  const opts = { capture: true, passive: true };
  for (const ev of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'keydown', 'click'])
    document.addEventListener(ev, go, opts);
  window.addEventListener('pageshow', go);
  window.addEventListener('focus', go);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) go(); });
  try {
    if (navigator.audioSession && navigator.audioSession.addEventListener)
      navigator.audioSession.addEventListener('interruptionend', go);
  } catch (e) {}
}

function urlFor(n) {
  if (n === 'onfire') return 'audio/on-fire.m4a';
  return `assets/sfx/${n}.m4a`;
}
function decodeName(n, buf) {
  return new Promise((ok, no) => ctx.decodeAudioData(buf.slice(0), ok, no))
    .then(b => { buffers[n] = b; if (n === 'crowd_bed') startCrowd(); flushVoice(); })
    .catch(() => {});
}

export function unlock() {
  if (!AC) return;
  setPlaybackSession();
  bindAudioLifecycle();
  playSilentEl();
  if (!ctx) {
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = enabled ? 0.82 : 0;
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 8;
    comp.ratio.value = 3.2;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    master.connect(comp); comp.connect(ctx.destination);
    ctx.addEventListener('statechange', () => {
      if (ctx && ctx.state !== 'running') scheduleUnlockRetry();
    });
    for (const n of PRELOAD) {
      if (rawBuf[n]) decodeName(n, rawBuf[n]);
      else fetch(urlFor(n)).then(r => { if (!r.ok) throw new Error('audio ' + n + ' ' + r.status); return r.arrayBuffer(); })
        .then(a => { rawBuf[n] = a; return decodeName(n, a); }).catch(() => {});
    }
  }
  kickResume();
  try {
    const s = ctx.createBufferSource(); s.buffer = ctx.createBuffer(1, 1, 22050); s.connect(master); s.start(0);
  } catch (e) {}
  if (ctx.state !== 'running') scheduleUnlockRetry();
}

export function getAudioDebug() {
  return {
    enabled,
    state: ctx ? ctx.state : 'no-ctx',
    master: master ? master.gain.value : null,
    silentPlaying: !!(silentEl && !silentEl.paused),
    session: (typeof navigator !== 'undefined' && navigator.audioSession && navigator.audioSession.type) || null,
    buffers: Object.keys(buffers)
  };
}

function startCrowd() {
  if (crowdSrc || !ctx || !buffers.crowd_bed) return;
  crowdGain = ctx.createGain(); crowdGain.gain.value = 0.0;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800;
  crowdSrc = ctx.createBufferSource();
  crowdSrc.buffer = buffers.crowd_bed;
  crowdSrc.loop = true;
  crowdSrc.connect(lp); lp.connect(crowdGain); crowdGain.connect(master);
  crowdSrc.start();
  homeGain = ctx.createGain(); homeGain.gain.value = 0;
  awayGain = ctx.createGain(); awayGain.gain.value = 0;
  const hp = ctx.createStereoPanner(); hp.pan.value = -0.32;
  const ap = ctx.createStereoPanner(); ap.pan.value = 0.32;
  homeGain.connect(hp); hp.connect(master);
  awayGain.connect(ap); ap.connect(master);
  // Optional cheer-loop bed stays silent until a home/away swell peeks it in.
  if (buffers.crowd_cheer_loop) {
    const hs = ctx.createBufferSource(); hs.buffer = buffers.crowd_cheer_loop; hs.loop = true;
    const as_ = ctx.createBufferSource(); as_.buffer = buffers.crowd_cheer_loop; as_.loop = true;
    hs.connect(homeGain); as_.connect(awayGain);
    hs.start(); as_.start();
  }
  fireGain = ctx.createGain(); fireGain.gain.value = 0;
  fireGain.connect(master);
}

export function crowd(level) {
  if (!crowdGain || !ctx) return;
  const l = Math.max(0, Math.min(1.2, level || 0));
  crowdGain.gain.setTargetAtTime(0.10 + l * 0.22, ctx.currentTime, 0.35);
}
export function crowdBurst(amount, team) {
  if (!ctx || !enabled) return;
  const a = Math.max(0.2, Math.min(1.4, amount || 0.8));
  const now = ctx.currentTime;
  if (crowdGain) {
    const cur = Math.max(0.08, crowdGain.gain.value || 0.12);
    crowdGain.gain.cancelScheduledValues(now);
    crowdGain.gain.setValueAtTime(cur, now);
    crowdGain.gain.linearRampToValueAtTime(Math.min(0.42, cur + 0.16 * a), now + 0.06);
    crowdGain.gain.linearRampToValueAtTime(0.10 + a * 0.10, now + 1.1);
  }
  const home = team === 0 || team === 'home';
  const away = team === 1 || team === 'away';
  const swell = home ? homeGain : away ? awayGain : null;
  if (swell) {
    const cur = swell.gain.value || 0;
    swell.gain.cancelScheduledValues(now);
    swell.gain.setValueAtTime(cur, now);
    swell.gain.linearRampToValueAtTime(Math.min(0.28, 0.10 + 0.16 * a), now + 0.08);
    swell.gain.linearRampToValueAtTime(0.0, now + 1.8);
  }
  const big = a >= 0.7;
  const kind = a < 0.32 ? 'cheer' : (big ? 'roar' : 'cheer');
  playShot(kind, { vol: 0.38 + 0.28 * a, pan: home ? -0.28 : away ? 0.28 : (Math.random() * 0.3 - 0.15), rate: 0.96 + Math.random() * 0.08 });
}

export function fireLoop(on) {
  if (!ctx) return;
  if (fireGain) fireGain.gain.setTargetAtTime(on ? 0.04 : 0, ctx.currentTime, 0.2);
  if (crowdGain && on) crowdGain.gain.setTargetAtTime(Math.max(crowdGain.gain.value || 0.12, 0.22), ctx.currentTime, 0.25);
}

export function lineReady(n) { return !!(ctx && buffers[n]); }
function flushVoice() {
  if (!pendingVoice.length) return;
  const left = pendingVoice.splice(0);
  for (const [n, vol] of left) voice(n, vol);
}
// The only spoken line is "He's on fire!" (original audio/on-fire.m4a).
// Announcer mp3s stay on disk and stay silent.
export function voice(n, vol = 1) {
  try { if (typeof window !== 'undefined' && window.__rr) { window.__rr.lastVoice = n; (window.__rr.voiceLog || (window.__rr.voiceLog = [])).push(n); } } catch (e) {}
  if (n !== 'onfire') return;
  if (!ctx || !buffers[n]) { pendingVoice.push([n, vol]); return; }
  // hooper28: iOS can suspend the context between plays (interruptions / backgrounding) — resume first so the
  // line starts on time instead of whenever the context next wakes.
  if (ctx.state !== 'running') { try { const r = ctx.resume(); if (r && r.catch) r.catch(() => {}); } catch (e) {} }
  const now = ctx.currentTime; lastVoice = now;
  try { if (window.__rr) (window.__rr.voicePlayed || (window.__rr.voicePlayed = [])).push([n, buffers[n].duration, ctx.state]); } catch (e) {}
  const s = ctx.createBufferSource(); s.buffer = buffers[n];
  const g = ctx.createGain(); g.gain.value = 1.05 * vol;
  s.connect(g); g.connect(master); s.start();
}

function worldSrc() {
  try {
    const b = (typeof window !== 'undefined' && window.__rr && window.__rr.ball) || (typeof ball !== 'undefined' && ball);
    if (b && b.pos) return { x: b.pos.x || 0, y: b.pos.y || 0, z: b.pos.z || 0 };
  } catch (e) {}
  return { x: 0, y: 1, z: 0 };
}
function camSrc() {
  try {
    const c = typeof window !== 'undefined' && window.__rr && window.__rr.camera;
    if (c && c.position) return { x: c.position.x, y: c.position.y, z: c.position.z };
  } catch (e) {}
  return { x: 0, y: 7, z: 17 };
}
function spatialize(pos) {
  const p = pos || worldSrc();
  const c = camSrc();
  const dx = (p.x || 0) - c.x, dy = (p.y || 0) - c.y, dz = (p.z || 0) - c.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const att = Math.max(0.38, Math.min(1.05, 1.35 / (1 + dist * 0.055)));
  const pan = Math.max(-0.72, Math.min(0.72, ((p.x || 0) - c.x) / 14));
  return { att, pan, dist };
}
function pick(list) {
  if (!list || !list.length) return null;
  let n = list[Math.floor(Math.random() * list.length)];
  if (list.length > 1 && lastPick[list[0]] === n) n = list[Math.floor(Math.random() * list.length)];
  lastPick[list[0]] = n;
  return n;
}
function playShot(name, opt = {}) {
  if (!ctx || !enabled) return;
  const group = SFX_GROUPS[name] || [name];
  const key = opt.file || pick(group);
  const buf = key && buffers[key];
  if (!buf) return false;
  const t = opt.when || ctx.currentTime;
  const sp = spatialize(opt.pos);
  const rate = (opt.rate != null ? opt.rate : (0.94 + Math.random() * 0.12));
  const vol = (opt.vol != null ? opt.vol : 1) * sp.att * (0.92 + Math.random() * 0.16);
  const s = ctx.createBufferSource();
  s.buffer = buf;
  s.playbackRate.value = Math.max(0.82, Math.min(1.22, rate));
  const g = ctx.createGain();
  g.gain.setValueAtTime(Math.max(0.0001, Math.min(0.95, vol)), t);
  const p = ctx.createStereoPanner();
  p.pan.setValueAtTime(opt.pan != null ? opt.pan : sp.pan, t);
  s.connect(g); g.connect(p); p.connect(master);
  s.start(t);
  return true;
}

const GAIN = {
  dribble: 0.62, bounce: 0.70, swish: 0.78, rim: 0.70, board: 0.68,
  squeak: 0.42, pass: 0.55, catch: 0.55, whoosh: 0.40, slam: 0.72,
  steal: 0.58, shove: 0.62, buzzer: 0.70, release: 0.28, whistle: 0.80,
  fire: 0.45, bump: 0.58
};

export function sfx(name, vol = 1, pos) {
  if (!enabled) return;
  if (!ctx) return;
  if (ctx.state !== 'running') kickResume();
  if (ctx.state !== 'running') return;
  const v = (GAIN[name] != null ? GAIN[name] : 0.6) * vol;
  // 'perfect' was a video-game chime — skip it; the release + swish already sell the shot.
  if (name === 'perfect') return;
  if (name === 'slam') {
    playShot('board', { vol: v, pos, rate: 0.92 + Math.random() * 0.06 });
    playShot('rim', { vol: v * 0.85, pos, rate: 0.96 + Math.random() * 0.08, when: ctx.currentTime + 0.02 });
    return;
  }
  if (name === 'fire') {
    playShot('roar', { vol: v, pan: 0, rate: 0.98 });
    return;
  }
  playShot(name, { vol: v, pos });
}

export async function renderGameplayProbe(seconds = 30) {
  const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Off) return { error: 'no OfflineAudioContext' };
  const sr = 44100;
  const off = new Off(2, Math.floor(sr * seconds), sr);
  const destG = off.createGain(); destG.gain.value = 0.82;
  const c = off.createDynamicsCompressor();
  c.threshold.value = -18; c.knee.value = 8; c.ratio.value = 3.2; c.attack.value = 0.004; c.release.value = 0.18;
  destG.connect(c); c.connect(off.destination);
  const copy = (name) => {
    const src = buffers[name]; if (!src) return null;
    const b = off.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
    for (let ch = 0; ch < src.numberOfChannels; ch++) b.copyToChannel(src.getChannelData(ch), ch);
    return b;
  };
  const play = (name, t, vol, rate, pan) => {
    const b = copy(name); if (!b) return;
    const s = off.createBufferSource(); s.buffer = b; s.playbackRate.value = rate || 1;
    const g = off.createGain(); g.gain.value = Math.max(0.0001, Math.min(0.9, vol || 0.5));
    const p = off.createStereoPanner(); p.pan.value = pan || 0;
    s.connect(g); g.connect(p); p.connect(destG);
    s.start(t);
  };
  const bed = copy('crowd_bed');
  if (bed) {
    const s = off.createBufferSource(); s.buffer = bed; s.loop = true;
    const g = off.createGain(); g.gain.value = 0.16;
    s.connect(g); g.connect(destG); s.start(0);
  }
  // Scripted 30s broadcast-like mix: murmur, dribble drive, squeaks, pass, miss, groan, make, cheer, whistle, buzzer.
  const dribs = SFX_GROUPS.dribble;
  let t = 0.4;
  for (let i = 0; i < 14; i++) {
    play(dribs[i % dribs.length], t, 0.55 + (i % 3) * 0.06, 0.94 + (i % 5) * 0.03, (i % 2 ? 0.15 : -0.12));
    if (i % 3 === 1) play(SFX_GROUPS.squeak[i % 4], t + 0.08, 0.32, 1.0, i % 2 ? 0.25 : -0.2);
    t += 0.32 + (i % 3) * 0.04;
  }
  play(pick(SFX_GROUPS.pass), 5.6, 0.5, 1, 0.1);
  play(pick(SFX_GROUPS.bounce), 6.1, 0.55, 0.98, 0);
  play(pick(SFX_GROUPS.rim), 7.2, 0.62, 1, -0.1);
  play('crowd_groan_01', 7.3, 0.36, 1, 0.2);
  play(pick(SFX_GROUPS.bounce), 8.0, 0.5, 1, 0.05);
  t = 9.0;
  for (let i = 0; i < 8; i++) {
    play(dribs[i % dribs.length], t, 0.58, 0.95 + (i % 4) * 0.03, -0.18 + i * 0.04);
    if (i % 2) play(SFX_GROUPS.squeak[i % 4], t + 0.06, 0.3, 1.04, -0.2);
    t += 0.30;
  }
  play(pick(SFX_GROUPS.whoosh), 12.0, 0.32, 1.05, 0);
  play(pick(SFX_GROUPS.swish), 12.55, 0.72, 1, -0.05);
  play('crowd_roar_01', 12.6, 0.48, 1, -0.25);
  play('crowd_cheer_01', 12.7, 0.36, 1, -0.3);
  play(pick(SFX_GROUPS.pass), 16.2, 0.5, 1, 0.2);
  play(pick(SFX_GROUPS.board), 17.4, 0.6, 0.97, 0.15);
  play(pick(SFX_GROUPS.swish), 17.55, 0.55, 1, 0.15);
  play('crowd_cheer_02', 17.6, 0.40, 1, 0.28);
  t = 19.2;
  for (let i = 0; i < 6; i++) {
    play(dribs[(i + 2) % dribs.length], t, 0.52, 0.96, 0.1);
    t += 0.34;
  }
  play('whistle_01', 22.4, 0.72, 1, 0);
  play(pick(SFX_GROUPS.bump), 22.45, 0.4, 1, 0);
  play('crowd_cheer_03', 24.0, 0.3, 1, 0);
  play('buzzer_01', 26.4, 0.68, 1, 0);
  const rendered = await off.startRendering();
  const ch0 = rendered.getChannelData(0), ch1 = rendered.getChannelData(1);
  let peak = 0, sum = 0, clip = 0;
  const n = ch0.length;
  const bins = new Float64Array(8);
  for (let i = 0; i < n; i++) {
    const l = ch0[i], r = ch1[i];
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
    if (a >= 0.999) clip++;
    sum += l * l + r * r;
    // crude 8-band energy from short windows every 1024
  }
  const rms = Math.sqrt(sum / (n * 2));
  const peakDb = 20 * Math.log10(peak + 1e-9);
  const rmsDb = 20 * Math.log10(rms + 1e-9);
  // Spectrum via 2048-point DFT energy in a mid-game window (~12s)
  const N = 2048, hopStart = Math.min(n - N, Math.floor(12.5 * sr));
  const spec = new Float64Array(8);
  for (let k = 0; k < N; k++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (N - 1));
    const x = ((ch0[hopStart + k] + ch1[hopStart + k]) * 0.5) * w;
    // accumulate into bands later via a cheap Goertzel-ish bucket of periodogram
    const bin = Math.min(7, (k * 8 / (N / 2)) | 0);
  }
  // Real periodogram (one window)
  const re = new Float64Array(N / 2), im = new Float64Array(N / 2);
  for (let k = 0; k < N / 2; k++) {
    let sr_ = 0, si = 0;
    for (let i = 0; i < N; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
      const x = ((ch0[hopStart + i] + ch1[hopStart + i]) * 0.5) * w;
      const ang = (2 * Math.PI * k * i) / N;
      sr_ += x * Math.cos(ang); si -= x * Math.sin(ang);
    }
    re[k] = sr_; im[k] = si;
  }
  const edges = [20, 60, 120, 250, 500, 1000, 2000, 4000, 8000];
  const bandDb = [];
  for (let b = 0; b < 8; b++) {
    const lo = Math.floor(edges[b] * N / sr), hi = Math.floor(edges[b + 1] * N / sr);
    let e = 0;
    for (let k = Math.max(1, lo); k < Math.min(N / 2, hi); k++) e += re[k] * re[k] + im[k] * im[k];
    bandDb.push({ hz: `${edges[b]}-${edges[b + 1]}`, db: 10 * Math.log10(e / Math.max(1, hi - lo) + 1e-12) });
  }
  // WAV (16-bit stereo) for inspection
  const pcm = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) {
    const sl = Math.max(-1, Math.min(1, ch0[i]));
    const sr_ = Math.max(-1, Math.min(1, ch1[i]));
    pcm[i * 2] = (sl * 32767) | 0;
    pcm[i * 2 + 1] = (sr_ * 32767) | 0;
  }
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const bps = n * 2 * 2;
  const u = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  u(0, 'RIFF'); v.setUint32(4, 36 + bps, true); u(8, 'WAVE'); u(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  u(36, 'data'); v.setUint32(40, bps, true);
  const wav = new Uint8Array(44 + bps);
  wav.set(new Uint8Array(header), 0);
  wav.set(new Uint8Array(pcm.buffer), 44);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < wav.length; i += chunk) bin += String.fromCharCode.apply(null, wav.subarray(i, i + chunk));
  return {
    seconds, peak, peakDb, rms, rmsDb, clipSamples: clip,
    sampleRate: sr, channels: 2, bandDb,
    wavB64: btoa(bin)
  };
}

(function preloadAudio() {
  for (const n of PRELOAD) {
    fetch(urlFor(n)).then(r => r.arrayBuffer()).then(a => { rawBuf[n] = a; }).catch(() => {});
  }
})();


