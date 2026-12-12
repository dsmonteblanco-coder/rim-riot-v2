# Screenshot the real game at a few moments (broadcast camera), plus renderer stats.
import sys, asyncio, json
from playwright.async_api import async_playwright
URL, OUT, Q = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else 'high')
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        pg = await b.new_page(viewport={'width': 1280, 'height': 590}, device_scale_factor=1)
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        await pg.goto(URL)
        await pg.wait_for_function("document.getElementById('play') && !document.getElementById('play').disabled", timeout=240000)
        await pg.evaluate(f"() => {{ window.__autoplay = true; const R = window.__rr; R.game.autoplay = true; R.setOpt('quality','{Q}'); R.setOpt('camera','broadcast'); R.startGame(); }}")
        for i, sec in enumerate([4, 9, 15]):
            await pg.evaluate(f"() => {{ const R = window.__rr; R.simulate({sec if i == 0 else 5}); R.freeze(true); R.snapCam(); }}")
            await pg.wait_for_timeout(1500)
            await pg.screenshot(path=f'{OUT}_{i}.png')
            await pg.evaluate("() => window.__rr.freeze(false)")
        info = await pg.evaluate("() => { const r = window.__rr.renderer.info.render; return { tris: r.triangles, calls: r.calls }; }")
        print(json.dumps({'info': info, 'errors': [e for e in errs if 'ReadPixels' not in e][:8]}))
        await b.close()
asyncio.run(main())
