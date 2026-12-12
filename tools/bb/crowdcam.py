import sys, asyncio, base64
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        pg = await b.new_page(viewport={'width': 1100, 'height': 520})
        await pg.goto(sys.argv[1])
        await pg.wait_for_function("document.getElementById('play') && !document.getElementById('play').disabled", timeout=240000)
        for hype, out in ((0, sys.argv[2] + '_calm.jpg'), (1, sys.argv[2] + '_hype.jpg')):
            data = await pg.evaluate(f"""() => {{ const R = window.__rr; if (R.game.state !== 'play') R.startGame(); R.game.hype = {hype};
              R.simulate(1.2); R.freeze(true); R.crowdU.uHype.value = {hype}; R.crowdU.uTime.value = 3.3;
              const cam = R.camera; cam.fov = 30; cam.position.set(-4, 3.2, 1.5); cam.lookAt(-7, 2.6, -14); cam.updateProjectionMatrix();
              R.renderer.render(R.scene, cam); return R.renderer.domElement.toDataURL('image/jpeg', 0.85); }}""")
            open(out, 'wb').write(base64.b64decode(data.split(',')[1]))
            await pg.evaluate("() => window.__rr.freeze(false)")
        await b.close()
asyncio.run(main())
