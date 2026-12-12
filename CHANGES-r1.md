# Rim Riot v4a-r1: movement and physics refinements

This build starts from v4a, the full code text built on 2026-12-08. Every change is marked `r1` in the code.
The numbers below come from headless runs, with the same scripted stick input and the same seeds, before and after.

## Movement (your player)
- **New MOVEMENT setting** (menu and pause screen): BALANCED is the default. SNAPPY (OLD) is the exact v4a feel, so you can compare the two.
- BALANCED: your player reaches stick speed in about 0.2 s (v4a took about 0.11 s). The acceleration cap is 21 m/s² (v4a was 38). Stops and cuts now carry a little momentum, so the legs can keep up.
- Your body now turns to face the way you run. The average body-vs-run-direction error dropped from 14° to 6° (P90 from 44° to 22°). This removes most of the sideways "ice-skating" during cuts.
- Plant-and-turn: on a big direction change, speed is held down until the hips come round, so the turn reads as a plant instead of a skate.
- All the feel numbers are in one table, `FEEL_PRESETS`, near the top of game.js.

## Contact and AI
- **Invisible walls:** the body collision footprint is smaller. Opponents could get no closer than about 0.93 m; now they can get to about 0.77 m. Teammate spacing went from 1.2 m to 1.0 m, and the AI's swerve margins are smaller.
- **AI weaving:** the steering side choice has more hysteresis. Direction flip-flops went from about 1.9 to 0.3 per minute.
- **Unstuck peel-out:** the escape velocity now ramps in over about 0.15 s instead of snapping in a single step.
- **Mid-air pushes:** players in the air are no longer shoved sideways by body contact.
- **Shot-block takeoff:** a defender who jumps to block loses speed over 0.1 s instead of stopping dead in one step.

## Ball
- **Bounce spin was backwards.** In v4a, a ball with backspin shot *forward* on the bounce (3.0 → 4.2 m/s), and topspin died. The fix is a real friction model for a hollow ball, used on the floor, the rim and the glass. Backspin now checks up (3.0 → 1.3 m/s), topspin runs on, and a rolling ball spins the right way.
- **Bank shots hit the glass twice.** A missed bank was reflected a second time back into the board, which played two board sounds and made it drop dead. It now bounces once.
- **CPU in-and-out:** when a CPU miss slips into the cylinder, it now plays the rim sound and moves the rim and net. Before, it popped out silently.

## Camera
- **New PARK (HIGH) camera:** a high view from behind the offense, looking down the floor at the rim, like a pickup game. The camera swings ends on a change of possession. The broadcast camera is unchanged.

## Performance
- Physics step is about 27% cheaper: 0.52 ms down to 0.38 ms per 1/120 s step. The test-only overlap logging no longer runs in normal play, and collision pairs farther apart than 1.6 m are skipped.
- **Offline cache fix:** before, one missing file made the whole offline cache fail. Now it is skipped.

## Repo housekeeping
- **Vendor file names:** files under `vendor/addons/` were all lowercase (`gltfloader.js`), but the code imports `GLTFLoader.js`. They are renamed to their real names, so the game loads on case-sensitive hosts such as GitHub and Cloudflare.
- **Missing files:** `assets/hooper_mx2.glb` and `assets/hooper_bb.glb` (the v3s/v3t run, dribble and crossover clips) are **not in this repo**. Without them, the game falls back to the older clips. Copy them in from your live site's folder to get the full v4a animation.

## Not changed
- Gameplay odds, ratings, shot windows, AI play calling and the broadcast camera framing.

# Rim Riot v4b: rebuilt basketball clips (assets/hooper_bb.glb)

`hooper_bb.glb` was missing from the repo. It is rebuilt from the CMU basketball takes already in `hooper_mocap.glb`,
retargeted and cleaned in headless Blender (tools/bb, see its README), and checked frame by frame through the game's own
`applyBb()` at 120 Hz.

- **Dribble** (1.8 s loop, hand lowest at 0 / 0.9 / 1.8) and **crossover** (release 0.2, catch 0.5833, left release
  1.1167): CMU trunk sway with the ball arms on exact IK bounce paths, eyes up the floor, relaxed off-hand guard.
- **Jump shot, layup, dunk**: full-body CMU takes on the game's event table, planted feet locked with IK (slide p95
  ≤ 0.11 m/s, was up to 2.5 m/s in the raw takes), mocap jitter filtered, one-hand dunk reach over the rim.
- Worst velocity pop per frame is 2.5° (dribble 0.8°). The loop seam is 0.05°.

## Game code
- **applyBb hips height:** the reference stance now comes from the source skeleton's rest pose, and the scale is
  rig / source standing hips-above-feet. Before, it was the first frame of the first take and `hips height / stand`,
  which treated the ankle joints as if they were on the floor, so planted feet floated or sank by several cm.
- **Loader:** `hooper_bb.glb` now loads even when `hooper_mx2.glb` is missing. Before, a missing mx2 also skipped every
  bb clip, so the dribble, crossover, shots and dunk fell back to the old clips.
- **End-of-clip pop:** fixed in the asset (a guard channel). Three's mixer wrapped the last baked frame to frame 0.
- `hooper_mx2.glb` is now opt-in (`?mx2=1` or `?mxrun=1`): hooper_bb supersedes everything it did by default, so the
  game no longer makes a failed request for it on every load.
- Playtested headless CPU vs CPU (tools/bb/playtest.py): no console errors, every bb clip fires, no NaN bones, no feet
  through the floor, no arm-integrity violations.
- Service worker cache bumped to `v4b-bb`.

# Rim Riot v4c: arena and HUD toward a 2K look (from the Dec 12 phone recording)

- **Crowd:** seated low-poly fans (head and hair, neck, shoulders, torso, arms, thighs; shins and shoes on High) on
  stadium chairs, with per-fan skin, shirt, pants and hair colours. Was a capsule with a ball head standing on the
  risers. On big plays fans stand and pump their arms (vertex shader). Upper rows sit darker. Phones: lighter fans and
  thinner upper rows (scene 216k static triangles, was 119k).
- **Courtside:** bench reserves, the scorer's table, courtside fans and photographers use the same body (they read as
  figures standing on stools before), with taller padded chair backs.
- **Far LED ribbon:** moved up onto the stands' front wall, so it reads over the courtside heads instead of being cut up.
- **Stanchions:** dark beveled foam padding, one padded boom to the backboard, a thin team-colour trim. Was a team-colour
  tower (white or yellow) with a stick arm.
- **HUD:** INBOUNDS goes to the top ticker only (it showed in the ticker and as a big word over the court at once).
  Touch buttons: dark glass with the action colour on the ring, slightly smaller, so the court shows through. The SWIPE
  zone has no box.
- **Stands:** dimmer, so the court is the lit stage.
