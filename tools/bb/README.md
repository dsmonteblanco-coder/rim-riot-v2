# hooper_bb.glb pipeline (v4b)

Rebuilds `assets/hooper_bb.glb` (the clips `applyBb()` in game.js reads) from the free CMU basketball takes already in
`assets/hooper_mocap.glb`, in headless Blender, and checks the result through the game's own `applyBb()`.

| clip | source | game events (s) |
|---|---|---|
| `bb_drib` | CMU `mc_dribble` trunk sway + IK-authored ball arm | 1.80 loop, right hand lowest (release) at 0 / 0.9 / 1.8 |
| `bb_xo` | same sway + IK arms, R→L | R release 0.2, L catch 0.5833, L release 1.1167, 1.40 long |
| `bb_jump` | CMU `mc_jump_shot` 2.62–4.30 | take 0.47, release 0.70, land 0.95 |
| `bb_lay` | CMU `mc_layup` 2.20–4.30 (jump-stop) | start 0.20, take 0.88, release 1.23, land 1.33 |
| `bb_dunk` | CMU `mc_jump_2foot` 5.55–7.28 + IK rim reach | take 0.67, rim 0.88, hold 0.96, land 1.20 |

The CMU dribble arm loops figure-eights in front of the body and the crossover take has no clean hand-off, so the ball
arms of `bb_drib`/`bb_xo` are driven by analytic IK along an exact bounce path (hand lows land exactly on the contacts).
The CMU dunk takes have their root height stripped, so the dunk body is the two-foot jump with an IK reach over the rim.
Mixamo FBX files can replace any clip: export "Without Skin" at 60 fps on the Mixamo Y-Bot (same mixamorig names).

## Steps
```
uv venv -p 3.11 bvenv && VIRTUAL_ENV=bvenv uv pip install bpy        # Blender 5 as a Python module
npm i                                                               # three r160 + glTF Transform
npx gltf-transform copy ../../assets/hooper.glb work/hooper.plain.glb           # drop meshopt for Blender
npx gltf-transform copy ../../assets/hooper_mocap.glb work/hooper_mocap.plain.glb
node rig.mjs work/hooper.plain.glb work/rig.json                   # rest pose of every bone (glTF space)
node sample.mjs work/hooper_mocap.plain.glb work/src.json          # 1. resample the takes onto the event table (C1 warp)
bvenv/bin/python bb_build.py work/hooper.plain.glb work/rig.json work/src.json work/hooper_bb.raw.glb bb_report.json
node strip.mjs work/hooper_bb.raw.glb ../../assets/hooper_bb.glb  # 3. drop rest-only channels, add the end guard
node skel.mjs work/hooper.plain.glb work/hooper.skel.glb
node harness.mjs work/hooper.skel.glb ../../assets/hooper_bb.glb ../../game.js harness.json bb_report.json   # 4. check
```
`bb_build.py` (in Blender): retarget (identical rest rotations → local copy, hips from leg-length ratio, heading removed as
the game does), Gaussian low-pass (kills the 30 fps mocap kinks), floor alignment, per-foot contact detection, foot lock
with analytic 2-bone IK (planted feet fixed; layup approach steps keep a smooth constant-deceleration drift), IK arms,
trunk pre-rotation for drib/xo (inverse of applyBb's CH 40° / CHX 35°), then keys the armature and exports glTF.

`strip.mjs` adds a static guard channel 1/120 s past the last key: three's mixer wraps `setTime(duration)` to frame 0 on
a looping action, so `applyBb()`'s last baked frame used to be the first pose (a pop at the end of every bb clip).

## Results (harness.json, 120 Hz on the hooper rig after applyBb + armClampClip)
Max velocity pop ≤ 2.5° per frame (dribble 0.8°), planted-foot slide p95 ≤ 0.11 m/s, planted feet within 8 mm of the
floor, loop seam 0.05°, every event within one 60 fps frame. `sheet.html` + `shot.py` render key-frame contact sheets
(`sheet_dribble_xo.png`, `sheet_shots.png`): `python3 -m http.server` in a folder holding the repo as `game/` and the
build as `out/`, then `python3 shot.py '<rows json>' out.png [bb url]`.

## In-game playtest
`python3 -m http.server` in the repo, then `python3 playtest.py http://127.0.0.1:8000/index.html 150` plays CPU vs CPU
headless (game time via `__rr.simulate`) and reports clip usage, NaN/runaway bones, feet below the floor, arm-integrity
violations and console errors. `capture.py <url> <prefix>` screenshots the real game while each bb clip is playing.
Last run (150 s): every clip fired, 0 bad bones, 0 of 30,000 foot samples below the floor, 0 arm violations, no errors.
