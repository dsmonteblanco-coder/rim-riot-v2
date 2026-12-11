/* Rim Riot service worker. Bump CACHE_VERSION on each production deploy so
   clients pick up new game files and models. */
const CACHE_VERSION = 'rrv2-2026-12-11-v4b-bb2';
const CACHE = 'rim-riot-v2-' + CACHE_VERSION;
const PRECACHE = [
  './',
  './index.html',
  './style.css',
  './game.js',
  './roster.js',
  './audio.js',
  './manifest.webmanifest',
  './manifest.json',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './vendor/three.module.min.js',
  './vendor/addons/loaders/GLTFLoader.js',
  './vendor/addons/utils/SkeletonUtils.js',
  './vendor/addons/utils/BufferGeometryUtils.js',
  './vendor/addons/postprocessing/EffectComposer.js',
  './vendor/addons/postprocessing/RenderPass.js',
  './vendor/addons/postprocessing/UnrealBloomPass.js',
  './vendor/addons/postprocessing/OutputPass.js',
  './vendor/addons/postprocessing/Pass.js',
  './vendor/addons/postprocessing/MaskPass.js',
  './vendor/addons/postprocessing/ShaderPass.js',
  './vendor/addons/shaders/CopyShader.js',
  './vendor/addons/shaders/LuminosityHighPassShader.js',
  './vendor/addons/shaders/OutputShader.js',
  './vendor/addons/objects/Reflector.js',
  './vendor/addons/environments/RoomEnvironment.js',
  './assets/hooper.glb',
  './assets/hooper_mocap.glb',
  './assets/hooper_mx2.glb',
  './assets/hooper_bb.glb',
  './vendor/addons/libs/meshopt_decoder.module.js',
  './assets/tex/wood_c.jpg',
  './assets/tex/wood_n.jpg',
  './assets/tex/wood_r.jpg',
  './assets/audio/buzzer.mp3',
  './assets/audio/cooked.mp3',
  './assets/audio/downtown.mp3',
  './assets/audio/heating.mp3',
  './audio/on-fire.m4a',
  './assets/audio/oop.mp3',
  './assets/audio/rejected.mp3',
  './assets/audio/roar.mp3',
  './assets/audio/slam.mp3',
  './assets/audio/steal.mp3',
  './assets/audio/title.mp3',
  './assets/sfx/board_01.m4a',
  './assets/sfx/bounce_01.m4a',
  './assets/sfx/bounce_02.m4a',
  './assets/sfx/bounce_03.m4a',
  './assets/sfx/bump_01.m4a',
  './assets/sfx/buzzer_01.m4a',
  './assets/sfx/buzzer_02.m4a',
  './assets/sfx/catch_01.m4a',
  './assets/sfx/catch_02.m4a',
  './assets/sfx/catch_03.m4a',
  './assets/sfx/crowd_bed.m4a',
  './assets/sfx/crowd_cheer_01.m4a',
  './assets/sfx/crowd_cheer_02.m4a',
  './assets/sfx/crowd_cheer_03.m4a',
  './assets/sfx/crowd_cheer_loop.m4a',
  './assets/sfx/crowd_groan_01.m4a',
  './assets/sfx/crowd_roar_01.m4a',
  './assets/sfx/dribble_01.m4a',
  './assets/sfx/dribble_02.m4a',
  './assets/sfx/dribble_03.m4a',
  './assets/sfx/dribble_04.m4a',
  './assets/sfx/dribble_05.m4a',
  './assets/sfx/dribble_06.m4a',
  './assets/sfx/dribble_07.m4a',
  './assets/sfx/pass_01.m4a',
  './assets/sfx/rim_01.m4a',
  './assets/sfx/rim_02.m4a',
  './assets/sfx/rim_03.m4a',
  './assets/sfx/rim_04.m4a',
  './assets/sfx/squeak_01.m4a',
  './assets/sfx/squeak_02.m4a',
  './assets/sfx/squeak_03.m4a',
  './assets/sfx/squeak_04.m4a',
  './assets/sfx/swish_01.m4a',
  './assets/sfx/swish_02.m4a',
  './assets/sfx/swish_03.m4a',
  './assets/sfx/swish_04.m4a',
  './assets/sfx/whistle_01.m4a',
  './assets/sfx/whoosh_01.m4a',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      // r1: one missing file (e.g. a host without hooper_mx2.glb) used to fail the whole install → no offline play at all
      .then(cache => Promise.all(PRECACHE.map(u => cache.add(u).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys
        .filter(k => k.startsWith('rim-riot-v2-') && k !== CACHE)
        .map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  const path = url.pathname;
  const netFirst = path.endsWith('/') ||
    path.endsWith('/index.html') ||
    path.endsWith('.js') ||
    path.endsWith('.css') ||
    path.endsWith('.webmanifest') ||
    path.endsWith('manifest.json');

  if (netFirst) {
    event.respondWith(
      fetch(event.request).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(event.request, copy));
        }
        return res;
      }).catch(() => caches.match(event.request).then(hit => hit || caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then(hit => {
      if (hit) return hit;
      return fetch(event.request).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(event.request, copy));
        }
        return res;
      });
    })
  );
});


