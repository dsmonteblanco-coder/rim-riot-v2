import sys, asyncio, json
from playwright.async_api import async_playwright
URL, OUT = sys.argv[1], sys.argv[2]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        ctx = await b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2, is_mobile=True, has_touch=True,
            user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL)
        await pg.wait_for_function("document.getElementById('play') && !document.getElementById('play').disabled", timeout=240000)
        await pg.evaluate("() => { const R = window.__rr; R.setOpt('camera','broadcast'); R.startGame(); }")
        await pg.evaluate("() => { const R = window.__rr; R.simulate(3); R.snapCam(); }")
        await pg.wait_for_timeout(1500); await pg.screenshot(path=f'{OUT}_a.png')
        await pg.evaluate("() => { window.__autoplay = true; const R = window.__rr; R.game.autoplay = true; R.simulate(8); R.snapCam(); }")
        await pg.wait_for_timeout(1500); await pg.screenshot(path=f'{OUT}_b.png')
        print(json.dumps({'errors': errs[:5]}))
        await b.close()
asyncio.run(main())
