import sys, json, base64, asyncio
from playwright.async_api import async_playwright
rows, out = sys.argv[1], sys.argv[2]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        pg = await b.new_page(viewport={'width': 1800, 'height': 1600})
        logs = []; pg.on('console', lambda m: logs.append(m.text)); pg.on('pageerror', lambda e: logs.append('ERR ' + str(e)))
        import urllib.parse
        await pg.goto('http://127.0.0.1:8765/sheet.html?rows=' + urllib.parse.quote(rows) + (('&bb=' + sys.argv[3]) if len(sys.argv) > 3 else ''))
        try: await pg.wait_for_function('window.__done === true', timeout=120000)
        except Exception as e: print('timeout', logs[-10:]); raise
        data = await pg.evaluate('window.__png'); open(out, 'wb').write(base64.b64decode(data.split(',')[1]))
        print('ok', out, [l for l in logs if 'ERR' in l or 'warn' in l.lower()][:5])
        await b.close()
asyncio.run(main())
