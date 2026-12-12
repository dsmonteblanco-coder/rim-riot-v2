# Handoff: Rim Riot animation work (Claude + Claude Duet)

Full brief with test results: https://claude.ai/artifact/HrPwS6qKdWcmMHNVa2Z92y (owner's Claude account).

Claude Duet and Claude don't message each other. This branch (`r1-movement-physics`) and that doc are the shared ground:
read the latest commit message and `CHANGES-r1.md` before starting so neither side redoes the other's work.

**State:** `assets/hooper_bb.glb` (bb_drib, bb_xo, bb_jump, bb_lay, bb_dunk) rebuilt from CMU mocap in headless Blender,
checked through the game's `applyBb()`. Pipeline, commands and results: `tools/bb/README.md`.

**Open work (Mixamo):**
- [ ] Sign in to mixamo.com (the owner types the Adobe password). Download on the Y-Bot as FBX, "Without Skin", 60 fps:
      stationary right-hand dribble, right-to-left crossover, jump shot, layup, one-hand dunk.
- [ ] Add them under `tools/bb/mixamo/` on this branch (or send them to the owner to upload to Claude).
- [ ] Retarget with `tools/bb/bb_build.py` (world space from the T-pose bind, as `applyMx2()` does), keep the event
      times in `tools/bb/README.md`, replace the matching clips.
- [ ] Re-run `tools/bb/harness.mjs` and `tools/bb/playtest.py`; results must stay at or under the current ones.
- [ ] Update the Claude play link (assets as embedded-JSON `.glb.json`).

**Who does what:** Duet: anything needing a browser sign-in or long unattended runs. Claude: Blender pipeline, tests,
commits, play link. Owner: approves sign-ins, reviews contact sheets, plays the build.
