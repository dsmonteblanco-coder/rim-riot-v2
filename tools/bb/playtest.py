# Real-game playtest: load index.html in headless Chrome, CPU vs CPU, and measure the bb clips in play.
import sys, json, asyncio
from playwright.async_api import async_playwright
URL = sys.argv[1]; SECS = float(sys.argv[2]) if len(sys.argv) > 2 else 120
JS = r"""
async (secs) => {
  const R = window.__rr, out = { errors: [], clips: {}, bad: [], arm: { frames: 0, viol: 0, kinds: {} }, feet: { below: 0, frames: 0 }, events: {} };
  window.__autoplay = true; R.game.autoplay = true;
  if (R.game.state !== 'play') R.startGame();
  const NAMES = ['dribble', 'dribble_l', 'bb_xo', 'bb_xo_l', 'bb_jump', 'bb_jump_l', 'bb_lay', 'bb_lay_l', 'bb_dunk', 'bb_dunk_l'];
  const v = new R.THREE.Vector3();
  for (let s = 0; s < secs * 10; s++) {
    R.simulate(0.1);
    if (R.game.state === 'over') break;
    for (const p of R.players) {
      p.g.updateMatrixWorld(true);
      for (const n of NAMES) { const a = p.act && p.act[n]; const w = a ? a.getEffectiveWeight() : 0; if (w > 0.5) out.clips[n] = (out.clips[n] || 0) + 1; }
      // NaN / runaway bones
      for (const k of ['hips', 'head', 'rHand', 'lHand', 'lFoot', 'rFoot']) { const b = p.bones && p.bones[k]; if (!b) continue; b.getWorldPosition(v);
        if (!Number.isFinite(v.x + v.y + v.z) || Math.abs(v.y) > 6) out.bad.push({ s, id: p.id, k, y: v.y }); }
      // feet through the floor (grounded players)
      for (const k of ['lFoot', 'rFoot']) { const b = p.bones && p.bones[k]; if (!b) continue; b.getWorldPosition(v); out.feet.frames++; if (v.y < 0.05 * (p.g.scale.y || 1)) out.feet.below++; }
      const m = R.measureArmIntegrity && R.measureArmIntegrity(p); if (m) { out.arm.frames++; if (m.bad || m.violations && m.violations.length) { out.arm.viol++; for (const k of (m.violations || [m.reason || 'bad'])) out.arm.kinds[k] = (out.arm.kinds[k] || 0) + 1; } }
    }
  }
  for (const e of (R.events || [])) out.events[e.type || e[0]] = (out.events[e.type || e[0]] || 0) + 1;
  out.score = R.game.score; out.state = R.game.state; out.bb = window.__bb; out.mx2 = window.__mx2 || null;
  out.boneKeys = Object.keys(R.players[0].bones || {}).slice(0, 30);
  return out;
}
"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'])
        pg = await b.new_page(viewport={'width': 1280, 'height': 720})
        logs = []
        pg.on('console', lambda m: logs.append(f'{m.type}: {m.text}'))
        pg.on('pageerror', lambda e: logs.append('PAGEERROR: ' + str(e)))
        pg.on('requestfailed', lambda r: logs.append('REQFAIL: ' + r.url))
        pg.on('response', lambda r: logs.append(f'HTTP {r.status}: {r.url}') if r.status >= 400 else None)
        await pg.goto(URL)
        await pg.wait_for_function("document.getElementById('play') && !document.getElementById('play').disabled", timeout=180000)
        await pg.wait_for_function("!!window.__rr", timeout=60000)
        res = await pg.evaluate(JS, SECS)
        res['logs'] = [l for l in logs if any(k in l for k in ('error', 'ERROR', 'warn', 'REQFAIL', 'HTTP 4', 'HTTP 5', 'bb', 'mx2'))][:40]
        print(json.dumps(res, indent=1, default=str))
        await b.close()
asyncio.run(main())
