import sys, json, asyncio, base64
from playwright.async_api import async_playwright
URL, OUT = sys.argv[1], sys.argv[2]
FIND = r"""
async ({names, maxSec}) => {
  const R = window.__rr;
  for (let s = 0; s < maxSec * 20; s++) {
    R.simulate(0.05);
    for (const p of R.players) for (const n of names) { const a = p.act && p.act[n]; if (a && a.getEffectiveWeight() > 0.8 && a.time > (a.getClip().duration * 0.25)) return { id: p.id, clip: n, t: +a.time.toFixed(3) }; }
  }
  return null;
}
"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        pg = await b.new_page(viewport={'width': 960, 'height': 540})
        await pg.goto(URL)
        await pg.wait_for_function("document.getElementById('play') && !document.getElementById('play').disabled", timeout=180000)
        await pg.evaluate("() => { window.__autoplay = true; window.__rr.game.autoplay = true; window.__rr.setOpt('quality','low'); window.__rr.setOpt('camera','close'); window.__rr.startGame(); }")
        shots = []
        for names in (['dribble', 'dribble_l'], ['bb_xo', 'bb_xo_l'], ['bb_jump', 'bb_jump_l'], ['bb_dunk', 'bb_dunk_l'], ['bb_lay', 'bb_lay_l'], ['dribble', 'dribble_l']):
            hit = await pg.evaluate(FIND, {'names': names, 'maxSec': 90})
            if not hit: print('no', names); continue
            await pg.evaluate("() => { window.__rr.freeze && window.__rr.freeze(true); window.__rr.snapCam(); }")
            await pg.wait_for_timeout(400)
            path = f"{OUT}_{len(shots)}_{hit['clip']}.png"; await pg.screenshot(path=path); shots.append(path); print(hit, path)
            await pg.evaluate("() => { window.__rr.freeze && window.__rr.freeze(false); }")
        await b.close()
asyncio.run(main())
