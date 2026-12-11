// RIM RIOT — rosters (fictional defaults), localStorage persistence, roster editor UI.
export const SKIN_TONES = ['#f3cfb0', '#e2b18a', '#c98e62', '#a5693f', '#7b4a2b', '#4f2f1d'];
export const HAIR_STYLES = ['bald', 'buzz', 'fade', 'crop', 'short', 'twists', 'braids'];
export const BEARD_STYLES = ['none', 'stubble', 'short', 'full'];
export const ARCHETYPES = ['Sharpshooter PG', 'Speed PG', 'High Flyer', 'Lockdown Defender', 'Point Forward', 'Stretch Big', 'Bruiser PF', 'Dominant Center', 'Rim Protector', 'Two-Way Wing'];
export const SLEEVES = ['none', 'left', 'right', 'both'];
const KEY = 'rimriot.rosters.v3', KEY_LEGACY = 'rimriot.rosters.v2', OPT = 'rimriot.options.v2', OPT_LEGACY = 'rimriot.options.v1';

export function isMobileClient() {
  const ua = navigator.userAgent || '';
  const ios = /iP(hone|ad|od)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const touch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
  const small = Math.min(screen.width || 0, screen.height || 0) <= 850;
  return ios || (touch && small);
}

const P = (name, num, arch, height, skin, hair, hairColor, headband, sleeve, knee, shoe, shoot, speed, dunk, defense, bulk) =>
  ({ name, num, arch, height, skin, hair, hairColor, headband, sleeve, knee, shoe, shoot, speed, dunk, defense, bulk });

// City names and color palettes only — no official nicknames, wordmarks, or logos.
export const TEAM_KITS = [
  { // Portland: white home, black away; red / black / white trim
    home: { primary: '#f3f3f3', secondary: '#e03a3e', shorts: '#f3f3f3', accent: '#111111' },
    away: { primary: '#111111', secondary: '#f3f3f3', shorts: '#111111', accent: '#e03a3e' },
  },
  { // Los Angeles: gold is the default/home jersey; purple is the away
    home: { primary: '#fdb927', secondary: '#552583', shorts: '#fdb927', accent: '#552583' },
    away: { primary: '#552583', secondary: '#fdb927', shorts: '#552583', accent: '#fdb927' },
  },
];
export function applyKits(teams, options) {
  const kits = (options && options.kits) || ['home', 'home'];
  for (let t = 0; t < 2; t++) {
    const kit = kits[t] === 'away' ? 'away' : 'home';
    const pal = TEAM_KITS[t][kit];
    if (!pal) continue;
    teams[t].primary = pal.primary; teams[t].secondary = pal.secondary; teams[t].shorts = pal.shorts; teams[t].accent = pal.accent;
    teams[t].kit = kit;
  }
  return teams;
}
export const DEFAULT_TEAMS = [
  { name: 'Portland', abbr: 'POR', primary: '#f3f3f3', secondary: '#e03a3e', shorts: '#f3f3f3', accent: '#111111',
    players: [
      Object.assign(P('Dez "Deadeye" Marlowe', 3, 'Sharpshooter PG', 191, 4, 'fade', '#1a1410', '', 'right', 'none', '#ffffff', 96, 86, 52, 60, 0.95), { beard: 'stubble' }),
      Object.assign(P('Kofi "Skywalk" Adeyemi', 11, 'High Flyer', 198, 5, 'braids', '#120d0a', '#f5c518', 'none', 'none', '#f5c518', 72, 92, 99, 66, 0.97), { beard: 'none' }),
      Object.assign(P('Rocco Vance', 5, 'Lockdown Defender', 199, 0, 'buzz', '#5a3a1e', '', 'both', 'left', '#111111', 66, 84, 70, 97, 1.00), { beard: 'short' }),
      Object.assign(P('Theo "Maestro" Lindqvist', 8, 'Point Forward', 206, 1, 'crop', '#b08a52', '#ffffff', 'none', 'none', '#ffffff', 82, 80, 78, 72, 0.98), { beard: 'none' }),
      Object.assign(P('Big Gus Okonkwo-Lane', 50, 'Dominant Center', 211, 5, 'bald', '#000000', '', 'none', 'right', '#111111', 42, 62, 94, 86, 1.08), { beard: 'full' }),
    ] },
  { name: 'Los Angeles', abbr: 'LA', primary: '#fdb927', secondary: '#552583', shorts: '#fdb927', accent: '#552583',
    players: [
      Object.assign(P('Nico "Flash" Paredes', 0, 'Speed PG', 185, 2, 'twists', '#140f0c', '#ffffff', 'left', 'none', '#1fd1c1', 84, 99, 60, 68, 0.94), { beard: 'none' }),
      Object.assign(P('Marcus "Ice" Whitfield', 14, 'Sharpshooter PG', 196, 0, 'short', '#3b2a1a', '', 'left', 'none', '#ffffff', 94, 85, 62, 64, 0.96), { beard: 'stubble' }),
      Object.assign(P('Dante "Vice Grip" Holloway', 2, 'Lockdown Defender', 201, 3, 'braids', '#1b130d', '', 'right', 'none', '#111111', 70, 86, 80, 96, 1.00), { beard: 'short' }),
      Object.assign(P('Elias "Hammer" Brandt', 44, 'Bruiser PF', 206, 1, 'buzz', '#8a3b17', '', 'none', 'both', '#1fd1c1', 60, 72, 90, 80, 1.07), { beard: 'full' }),
      Object.assign(P('Ike "Skyscraper" Obiora', 12, 'Rim Protector', 216, 5, 'fade', '#0e0a08', '#1fd1c1', 'none', 'none', '#ffffff', 48, 66, 90, 95, 0.99), { beard: 'none' }),
    ] },
];

const clone = o => JSON.parse(JSON.stringify(o));
const clampN = (v, a, b, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(b, Math.max(a, Math.round(v))) : d; };
function sanitize(teams) {
  const out = clone(DEFAULT_TEAMS);
  try {
    for (let t = 0; t < 2; t++) {
      const s = teams[t], d = out[t]; if (!s) continue;
      for (const k of ['name', 'abbr', 'primary', 'secondary', 'shorts', 'accent']) if (typeof s[k] === 'string' && s[k].trim()) d[k] = s[k].slice(0, 24);
      for (let i = 0; i < 5; i++) {
        const sp = s.players && s.players[i], dp = d.players[i]; if (!sp) continue;
        for (const k of ['name', 'arch', 'hair', 'hairColor', 'headband', 'sleeve', 'knee', 'shoe', 'beard']) if (typeof sp[k] === 'string') dp[k] = sp[k].slice(0, 32);
        const HAIR_REMAP = { cornrows: 'braids', hightop: 'twists', afro: 'crop', dreads: 'braids', bun: 'crop' };
        if (HAIR_REMAP[dp.hair]) dp.hair = HAIR_REMAP[dp.hair];
        if (!HAIR_STYLES.includes(dp.hair)) dp.hair = 'fade';
        if (dp.beard === 'goatee') dp.beard = 'short';
        if (dp.beard && !BEARD_STYLES.includes(dp.beard)) dp.beard = 'short';
        dp.num = clampN(sp.num, 0, 99, dp.num); dp.height = clampN(sp.height, 188, 216, dp.height);
        dp.skin = clampN(sp.skin, 0, SKIN_TONES.length - 1, dp.skin);
        for (const k of ['shoot', 'speed', 'dunk', 'defense']) dp[k] = clampN(sp[k], 25, 99, dp[k]);
        dp.bulk = Math.min(1.09, Math.max(0.93, Number(sp.bulk) || dp.bulk));
        if (!dp.name.trim()) dp.name = 'Player ' + (i + 1);
      }
    }
  } catch (e) { return clone(DEFAULT_TEAMS); }
  return out;
}
export function loadTeams() {
  let teams = null;
  try {
    let s = localStorage.getItem(KEY);
    if (!s) {
      const legacy = localStorage.getItem(KEY_LEGACY);
      if (legacy) {
        const old = sanitize(JSON.parse(legacy));
        const defId = old[0].name === 'Street Kings' && old[1].name === 'Night Hawks';
        if (defId) {
          for (const k of ['name', 'abbr', 'primary', 'secondary', 'shorts', 'accent']) {
            old[0][k] = DEFAULT_TEAMS[0][k]; old[1][k] = DEFAULT_TEAMS[1][k];
          }
        }
        teams = old;
        try { localStorage.setItem(KEY, JSON.stringify(old)); } catch (e2) {}
      }
    } else teams = sanitize(JSON.parse(s));
  } catch (e) {}
  if (!teams) teams = clone(DEFAULT_TEAMS);
  return applyKits(teams, loadOptions());
}
export function saveTeams(t) { try { localStorage.setItem(KEY, JSON.stringify(t)); } catch (e) {} }
export function loadOptions() {
  const mobile = isMobileClient();
  const d = { quality: mobile ? 'medium' : 'high', autoSwitch: true, sound: true, kits: ['home', 'home'], camera: 'broadcast', feel: 'balanced' };
  try {
    let raw = localStorage.getItem(OPT);
    let fromLegacy = false;
    if (!raw) { raw = localStorage.getItem(OPT_LEGACY); fromLegacy = !!raw; }
    if (!raw) return d;
    const o = Object.assign({}, d, JSON.parse(raw));
    if (!['high', 'medium', 'low'].includes(o.quality)) o.quality = d.quality;
    if (!Array.isArray(o.kits) || o.kits.length < 2) o.kits = d.kits.slice();
    o.kits = [o.kits[0] === 'away' ? 'away' : 'home', o.kits[1] === 'away' ? 'away' : 'home'];
    if (!['broadcast', 'close', 'behind', 'park'].includes(o.camera)) o.camera = 'broadcast';
    if (!['balanced', 'snappy'].includes(o.feel)) o.feel = 'balanced';
    // First launch after this fix: ignore a stored High from the previous options key on phones.
    if (fromLegacy && mobile && o.quality === 'high') o.quality = 'medium';
    if (fromLegacy) saveOptions(o);
    return o;
  } catch (e) { return d; }
}
export function saveOptions(o) { try { localStorage.setItem(OPT, JSON.stringify(o)); } catch (e) {} }

// ------------------------------------------------------------------ editor
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const opts = (list, v) => list.map(x => `<option value="${esc(x)}"${x === v ? ' selected' : ''}>${esc(x)}</option>`).join('');
export function openRosterEditor(onClose) {
  let teams = loadTeams(), tab = 0;
  const root = document.getElementById('roster'), body = document.getElementById('rbody');
  const render = () => {
    const T = teams[tab];
    let h = `<div class="teamrow">
      <label>TEAM NAME<input data-k="name" value="${esc(T.name)}" maxlength="24"></label>
      <label>SHORT<input data-k="abbr" value="${esc(T.abbr)}" maxlength="6" style="width:80px"></label>
      <label>JERSEY<input type="color" data-k="primary" value="${esc(T.primary)}"></label>
      <label>TRIM / NUMBERS<input type="color" data-k="secondary" value="${esc(T.secondary)}"></label>
      <label>SHORTS<input type="color" data-k="shorts" value="${esc(T.shorts)}"></label></div>
      <table><tr><th>NAME</th><th>#</th><th>STYLE</th><th>HEIGHT cm</th><th>BUILD</th><th>SKIN</th><th>HAIR</th><th>HAIR COLOR</th><th>HEADBAND</th><th>ARM SLEEVE</th><th>KNEE</th><th>SHOES</th><th>SHOOT</th><th>SPEED</th><th>DUNK</th><th>DEF</th></tr>`;
    T.players.forEach((p, i) => {
      h += `<tr data-i="${i}">
        <td><input class="nm" data-p="name" value="${esc(p.name)}" maxlength="32"></td>
        <td><input class="num" type="number" min="0" max="99" data-p="num" value="${p.num}"></td>
        <td><select data-p="arch">${opts(ARCHETYPES, p.arch)}</select></td>
        <td><input class="num" type="number" min="188" max="216" data-p="height" value="${p.height}"></td>
        <td><select data-p="bulk">${[['0.94', 'Slim'], ['0.97', 'Lean'], ['1', 'Athletic'], ['1.04', 'Strong'], ['1.08', 'Heavy']].map(([v, n]) => `<option value="${v}"${Math.abs(p.bulk - v) < 0.045 ? ' selected' : ''}>${n}</option>`).join('')}</select></td>
        <td><div class="sk">${SKIN_TONES.map((c, k) => `<span data-skin="${k}" class="${k === p.skin ? 'on' : ''}" style="background:${c}"></span>`).join('')}</div></td>
        <td><select data-p="hair">${opts(HAIR_STYLES, p.hair)}</select></td>
        <td><input type="color" data-p="hairColor" value="${esc(p.hairColor)}"></td>
        <td><select data-p="hbsel"><option value="">none</option><option value="on"${p.headband ? ' selected' : ''}>on</option></select>${p.headband ? `<input type="color" data-p="headband" value="${esc(p.headband)}">` : ''}</td>
        <td><select data-p="sleeve">${opts(SLEEVES, p.sleeve)}</select></td>
        <td><select data-p="knee">${opts(SLEEVES.map(s => s), p.knee)}</select></td>
        <td><input type="color" data-p="shoe" value="${esc(p.shoe)}"></td>
        ${['shoot', 'speed', 'dunk', 'defense'].map(k => `<td><input class="rt" type="number" min="25" max="99" data-p="${k}" value="${p[k]}"></td>`).join('')}
      </tr>`;
    });
    body.innerHTML = h + '</table><p style="color:#888;font-size:11px">Ratings 25–99. Saved on this device. All default players are fictional.</p>';
  };
  body.oninput = body.onchange = e => {
    const el = e.target, T = teams[tab];
    if (el.dataset.k) { T[el.dataset.k] = el.value; return; }
    const tr = el.closest('tr'); if (!tr || !el.dataset.p) return;
    const p = T.players[+tr.dataset.i], k = el.dataset.p;
    if (k === 'hbsel') { p.headband = el.value ? (p.headband || T.secondary) : ''; render(); return; }
    p[k] = ['num', 'height', 'shoot', 'speed', 'dunk', 'defense', 'bulk'].includes(k) ? Number(el.value) : el.value;
  };
  body.onclick = e => {
    const s = e.target.dataset && e.target.dataset.skin; if (s === undefined) return;
    teams[tab].players[+e.target.closest('tr').dataset.i].skin = +s; render();
  };
  root.querySelectorAll('.tab').forEach(b => b.onclick = () => {
    tab = +b.dataset.t; root.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x === b)); render();
  });
  document.getElementById('rreset').onclick = () => { if (confirm('Reset both rosters to the default players?')) { teams = clone(DEFAULT_TEAMS); render(); } };
  document.getElementById('rsave').onclick = () => { teams = sanitize(teams); saveTeams(teams); root.classList.add('hidden'); onClose && onClose(teams); };
  root.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x.dataset.t === '0'));
  render(); root.classList.remove('hidden');
}

// ---------------------------------------------------------------- v2: 30 franchises (one per NBA city / market)
// Original nicknames + simple original badges; colours are each city's franchise primary/secondary. No NBA names or marks.
// [id, city, nickname, abbr, primary, secondary, emblem]
export const FRANCHISES = [
  ['ATL', 'Atlanta', 'Firebirds', 'ATL', '#e03a3e', '#c1d32f', 'flame'],
  ['BOS', 'Boston', 'Clovers', 'BOS', '#007a33', '#ba9653', 'leaf'],
  ['BKN', 'Brooklyn', 'Bridges', 'BKN', '#111111', '#f3f3f3', 'arch'],
  ['CHA', 'Charlotte', 'Stingers', 'CHA', '#1d1160', '#00788c', 'bolt'],
  ['CHI', 'Chicago', 'Windstorm', 'CHI', '#ce1141', '#111111', 'wave'],
  ['CLE', 'Cleveland', 'Ironmen', 'CLE', '#860038', '#fdbb30', 'anvil'],
  ['DAL', 'Dallas', 'Wranglers', 'DAL', '#00538c', '#b8c4ca', 'star'],
  ['DEN', 'Denver', 'Summit', 'DEN', '#0e2240', '#fec524', 'peak'],
  ['DET', 'Detroit', 'Motors', 'DET', '#c8102e', '#1d42ba', 'gear'],
  ['GSW', 'San Francisco', 'Fog', 'SF', '#1d428a', '#ffc72c', 'arch'],
  ['HOU', 'Houston', 'Orbit', 'HOU', '#ce1141', '#c4ced4', 'ring'],
  ['IND', 'Indianapolis', 'Racers', 'IND', '#002d62', '#fdbb30', 'chevron'],
  ['LAC', 'Los Angeles', 'Breakers', 'LAB', '#c8102e', '#1d428a', 'wave'],
  ['LAL', 'Los Angeles', 'Sunset', 'LA', '#fdb927', '#552583', 'sun'],
  ['MEM', 'Memphis', 'Blues', 'MEM', '#5d76a9', '#12173f', 'note'],
  ['MIA', 'Miami', 'Flame', 'MIA', '#98002e', '#f9a01b', 'flame'],
  ['MIL', 'Milwaukee', 'Lakeshore', 'MIL', '#00471b', '#eee1c6', 'wave'],
  ['MIN', 'Minneapolis', 'Timber', 'MIN', '#0c2340', '#78be20', 'tree'],
  ['NOP', 'New Orleans', 'Krewe', 'NO', '#0c2340', '#c8102e', 'crown'],
  ['NYK', 'New York', 'Empire', 'NY', '#006bb6', '#f58426', 'tower'],
  ['OKC', 'Oklahoma City', 'Prairie', 'OKC', '#007ac1', '#ef3b24', 'bolt'],
  ['ORL', 'Orlando', 'Comets', 'ORL', '#0077c0', '#c4ced4', 'star'],
  ['PHI', 'Philadelphia', 'Founders', 'PHI', '#006bb6', '#ed174c', 'bell'],
  ['PHX', 'Phoenix', 'Scorch', 'PHX', '#1d1160', '#e56020', 'sun'],
  ['POR', 'Portland', 'Pines', 'POR', '#e03a3e', '#111111', 'tree'],
  ['SAC', 'Sacramento', 'Goldrush', 'SAC', '#5a2d81', '#63727a', 'crown'],
  ['SAS', 'San Antonio', 'Missions', 'SA', '#c4ced4', '#111111', 'star'],
  ['TOR', 'Toronto', 'Maple', 'TOR', '#ce1141', '#111111', 'leaf'],
  ['UTA', 'Salt Lake City', 'Peaks', 'SLC', '#002b5c', '#f9a01b', 'peak'],
  ['WAS', 'Washington', 'Monuments', 'WAS', '#002b5c', '#e31837', 'tower'],
].map(([id, city, nick, abbr, c1, c2, emblem]) => ({ id, city, nick, abbr, c1, c2, emblem }));
export const DEFAULT_MATCHUP = ['POR', 'LAL'];
const lumOf = h => { const n = parseInt(h.slice(1), 16); return (((n >> 16) & 255) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11) / 255; };
const rgbOf = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const cdist = (a, b) => { const A = rgbOf(a), B = rgbOf(b); return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]) / 441; };
export function franchiseById(id) { return FRANCHISES.find(f => f.id === id) || null; }
// tint-only kits: home = colour jersey (Portland keeps its white home, LA its gold), away = white with team trim
export function franchiseKit(f, kit, slot) {
  if (f.id === 'POR' || f.id === 'LAL') return TEAM_KITS[f.id === 'POR' ? 0 : 1][kit];
  if (kit === 'away') return { primary: '#f3f3f3', secondary: f.c1, shorts: '#f3f3f3', accent: f.c2 };
  const trim = (cdist(f.c1, f.c2) < 0.18) ? (lumOf(f.c1) > 0.5 ? '#111111' : '#f3f3f3') : f.c2;
  return { primary: f.c1, secondary: trim, shorts: f.c1, accent: lumOf(f.c1) > 0.6 ? '#111111' : '#f3f3f3' };
}
export function applyMatchup(teams, options) {
  const ids = (options && options.matchup) || DEFAULT_MATCHUP;
  const kits = (options && options.kits) || ['home', 'home'];
  const out = [];
  for (let t = 0; t < 2; t++) {
    const f = franchiseById(ids[t]) || franchiseById(DEFAULT_MATCHUP[t]);
    let kit = kits[t] === 'away' ? 'away' : 'home';
    let pal = franchiseKit(f, kit, t);
    if (t === 1 && out[0] && cdist(out[0].primary, pal.primary) < 0.22) { kit = kit === 'home' ? 'away' : 'home'; pal = franchiseKit(f, kit, t); }
    if (t === 1 && out[0] && cdist(out[0].primary, pal.primary) < 0.22) pal = Object.assign({}, pal, { primary: f.c2, shorts: f.c2, secondary: f.c1 });
    const T = teams[t];
    T.fid = f.id; T.name = f.city; T.nick = f.nick; T.abbr = f.abbr;
    T.primary = pal.primary; T.secondary = pal.secondary; T.shorts = pal.shorts; T.accent = pal.accent; T.kit = kit;
    out.push(pal);
  }
  return teams;
}
// simple original badge: disc in c1, ring in c2, an emblem glyph and the abbreviation
export function drawLogo(g, f, S) {
  const r = S / 2; g.save(); g.clearRect(0, 0, S, S); g.translate(r, r);
  g.fillStyle = f.c1; g.beginPath(); g.arc(0, 0, r * 0.94, 0, 7); g.fill();
  g.lineWidth = r * 0.12; g.strokeStyle = f.c2; g.beginPath(); g.arc(0, 0, r * 0.86, 0, 7); g.stroke();
  const ink = cdist(f.c1, f.c2) < 0.18 ? (lumOf(f.c1) > 0.5 ? '#111' : '#fff') : f.c2;
  g.fillStyle = ink; g.strokeStyle = ink; g.lineWidth = r * 0.08; g.lineJoin = 'round';
  const e = f.emblem, k = r * 0.42, y0 = -r * 0.18;
  g.beginPath();
  if (e === 'star') { for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? k * 0.45 : k; g.lineTo(Math.cos(a) * rr, y0 + Math.sin(a) * rr); } g.closePath(); g.fill(); }
  else if (e === 'peak' || e === 'tree') { g.moveTo(-k, y0 + k * 0.6); g.lineTo(0, y0 - k); g.lineTo(k, y0 + k * 0.6); g.closePath(); g.fill(); if (e === 'tree') g.fillRect(-k * 0.12, y0 + k * 0.55, k * 0.24, k * 0.35); }
  else if (e === 'bolt') { g.moveTo(k * 0.2, y0 - k); g.lineTo(-k * 0.5, y0 + k * 0.1); g.lineTo(0, y0 + k * 0.1); g.lineTo(-k * 0.2, y0 + k); g.lineTo(k * 0.5, y0 - k * 0.1); g.lineTo(0, y0 - k * 0.1); g.closePath(); g.fill(); }
  else if (e === 'flame') { g.moveTo(0, y0 - k); g.quadraticCurveTo(k, y0, k * 0.4, y0 + k * 0.8); g.quadraticCurveTo(0, y0 + k, -k * 0.4, y0 + k * 0.8); g.quadraticCurveTo(-k, y0, 0, y0 - k); g.fill(); }
  else if (e === 'wave') { g.moveTo(-k, y0 + k * 0.2); g.bezierCurveTo(-k * 0.5, y0 - k * 0.6, 0, y0 + k * 0.6, k, y0 - k * 0.2); g.stroke(); g.beginPath(); g.moveTo(-k, y0 + k * 0.7); g.bezierCurveTo(-k * 0.5, y0 - k * 0.1, 0, y0 + k * 1.1, k, y0 + k * 0.3); g.stroke(); }
  else if (e === 'sun' || e === 'ring') { g.arc(0, y0, k * 0.5, 0, 7); e === 'sun' ? g.fill() : g.stroke(); if (e === 'sun') for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; g.beginPath(); g.moveTo(Math.cos(a) * k * 0.7, y0 + Math.sin(a) * k * 0.7); g.lineTo(Math.cos(a) * k, y0 + Math.sin(a) * k); g.stroke(); } else { g.beginPath(); g.ellipse(0, y0, k, k * 0.3, -0.4, 0, 7); g.stroke(); } }
  else if (e === 'leaf') { g.moveTo(0, y0 - k); g.quadraticCurveTo(k, y0, 0, y0 + k * 0.8); g.quadraticCurveTo(-k, y0, 0, y0 - k); g.fill(); }
  else if (e === 'crown') { g.moveTo(-k, y0 + k * 0.5); g.lineTo(-k, y0 - k * 0.4); g.lineTo(-k * 0.5, y0); g.lineTo(0, y0 - k * 0.7); g.lineTo(k * 0.5, y0); g.lineTo(k, y0 - k * 0.4); g.lineTo(k, y0 + k * 0.5); g.closePath(); g.fill(); }
  else if (e === 'chevron') { g.moveTo(-k, y0 - k * 0.2); g.lineTo(0, y0 + k * 0.5); g.lineTo(k, y0 - k * 0.2); g.stroke(); g.beginPath(); g.moveTo(-k, y0 - k * 0.8); g.lineTo(0, y0 - k * 0.1); g.lineTo(k, y0 - k * 0.8); g.stroke(); }
  else if (e === 'tower') { g.fillRect(-k * 0.25, y0 - k, k * 0.5, k * 1.8); g.fillRect(-k * 0.6, y0 + k * 0.4, k * 1.2, k * 0.4); }
  else if (e === 'arch') { g.arc(0, y0 + k * 0.6, k, Math.PI, 0); g.stroke(); g.beginPath(); g.moveTo(-k, y0 + k * 0.6); g.lineTo(k, y0 + k * 0.6); g.stroke(); }
  else if (e === 'gear') { for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8, rr = i % 2 ? k * 0.7 : k; g.lineTo(Math.cos(a) * rr, y0 + Math.sin(a) * rr); } g.closePath(); g.fill(); g.fillStyle = f.c1; g.beginPath(); g.arc(0, y0, k * 0.3, 0, 7); g.fill(); }
  else if (e === 'note') { g.arc(-k * 0.3, y0 + k * 0.6, k * 0.3, 0, 7); g.fill(); g.fillRect(-k * 0.05, y0 - k, k * 0.16, k * 1.6); g.fillRect(-k * 0.05, y0 - k, k * 0.6, k * 0.2); }
  else if (e === 'bell') { g.moveTo(-k * 0.8, y0 + k * 0.6); g.quadraticCurveTo(-k * 0.6, y0 - k, 0, y0 - k); g.quadraticCurveTo(k * 0.6, y0 - k, k * 0.8, y0 + k * 0.6); g.closePath(); g.fill(); }
  else if (e === 'anvil') { g.fillRect(-k, y0 - k * 0.4, k * 2, k * 0.5); g.fillRect(-k * 0.3, y0, k * 0.6, k * 0.6); g.fillRect(-k * 0.7, y0 + k * 0.5, k * 1.4, k * 0.3); }
  g.font = `900 ${Math.round(r * 0.36)}px Arial Black, Arial`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = ink;
  g.fillText(f.abbr, 0, r * 0.5);
  g.restore();
}
const _logoURL = {};
export function logoURL(f, S = 96) { const k = f.id + S; if (_logoURL[k]) return _logoURL[k]; const c = document.createElement('canvas'); c.width = c.height = S; drawLogo(c.getContext('2d'), f, S); return (_logoURL[k] = c.toDataURL()); }
// team-select screen (touch-friendly: big tiles, one scrollable grid per side, START button)
export function openTeamSelect(options, onStart, onCancel) {
  const sel = ((options && options.matchup) || DEFAULT_MATCHUP).slice();
  let side = 0;
  let el = document.getElementById('teamsel');
  if (!el) { el = document.createElement('div'); el.id = 'teamsel'; el.className = 'overlay'; document.body.appendChild(el); }
  const render = () => {
    const f0 = franchiseById(sel[0]), f1 = franchiseById(sel[1]);
    el.innerHTML = `<div class="ts-head">
      <button class="ts-side ${side === 0 ? 'on' : ''}" data-side="0"><img src="${logoURL(f0)}" alt=""><span><b>${f0.city}</b><i>${f0.nick} · HOME (YOU)</i></span></button>
      <span class="ts-vs">VS</span>
      <button class="ts-side ${side === 1 ? 'on' : ''}" data-side="1"><img src="${logoURL(f1)}" alt=""><span><b>${f1.city}</b><i>${f1.nick} · AWAY</i></span></button>
    </div>
    <div class="ts-grid">${FRANCHISES.map(f => `<button class="ts-team ${sel[side] === f.id ? 'on' : ''} ${sel[1 - side] === f.id ? 'taken' : ''}" data-id="${f.id}" style="--c1:${f.c1};--c2:${f.c2}"><img src="${logoURL(f, 72)}" alt=""><b>${f.city}</b><i>${f.nick}</i></button>`).join('')}</div>
    <div class="ts-foot"><button id="ts-back" class="secondary">BACK</button><button id="ts-default" class="secondary">DEFAULT</button><button id="ts-start">START GAME</button></div>`;
    el.querySelectorAll('.ts-side').forEach(b => b.onclick = () => { side = +b.dataset.side; render(); });
    el.querySelectorAll('.ts-team').forEach(b => b.onclick = () => { const id = b.dataset.id; if (sel[1 - side] === id) sel[1 - side] = sel[side]; sel[side] = id; if (side === 0) side = 1; render(); });
    el.querySelector('#ts-back').onclick = () => { el.classList.add('hidden'); onCancel && onCancel(); };
    el.querySelector('#ts-default').onclick = () => { sel[0] = DEFAULT_MATCHUP[0]; sel[1] = DEFAULT_MATCHUP[1]; side = 0; render(); };
    el.querySelector('#ts-start').onclick = () => { el.classList.add('hidden'); options.matchup = sel.slice(); saveOptions(options); onStart && onStart(sel.slice()); };
  };
  render(); el.classList.remove('hidden');
  return el;
}


