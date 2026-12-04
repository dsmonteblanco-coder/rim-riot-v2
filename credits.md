# RIM RIOT — credits & licenses

RIM RIOT is an original arcade basketball game. Every team, player name, logo and likeness in it is fictional:
the defaults are "Portland" vs "Los Angeles" (city names and color palettes only). It has no NBA, team or real-player trademarks, names, logos,
likenesses, or ripped game assets.

| Asset | Source | License |
|---|---|---|
| three.js r160 engine + addons (GLTFLoader, SkeletonUtils, RoomEnvironment, BufferGeometryUtils, EffectComposer, RenderPass, UnrealBloomPass, OutputPass, ShaderPass, MaskPass, Pass, CopyShader, LuminosityHighPassShader, OutputShader, Reflector) | https://github.com/mrdoob/three.js (tag r160) | MIT |
| `assets/xbot.glb`: Mixamo "X Bot" with idle/walk/run clips (kept as the animation source) | three.js examples `examples/models/gltf/Xbot.glb` (r160); character and animations from Adobe Mixamo | Ships in the MIT-licensed three.js repo. Mixamo characters and animations are royalty-free under Adobe's Mixamo terms (not a Creative Commons license). |
| `assets/hooper.glb` + `assets/hooper_skin_{light,tan,mid,dark}{,_2k,_n,_r,_n_2k,_r_2k}.jpg` + `assets/hooper_stubble.png`: realistic athletic male (~2.02 m bind), Mixamo-retargeted, with skinned jersey/shorts/socks/shoes/hair/beards and generated normal/roughness maps | Base mesh, official skin/eye/hair/teeth/lash assets generated in headless Blender with **MPFB 2** (MakeHuman Plugin For Blender) from the MakeHuman Community **system assets** pack. Clothes (jersey, shorts, socks, shoes, sleeves) were modeled from the body, inflated, and given skin weights transferred from the MakeHuman Mixamo rig. Idle/walk/run clips were retargeted from `xbot.glb`. Downscaled textures. | MakeHuman/MPFB system assets are released **CC0 1.0** (see the pack's license text: Data Collection AB, Joel Palmius, Jonas Hauquier et al., September 2020). Generated character and clothing for this game are likewise usable as CC0-derived original work. Mixamo animations remain under Adobe Mixamo terms. |
| `assets/tex/wood_*`: WoodFloor051 2K color (recompressed) and 1K normal / roughness | ambientCG, https://ambientcg.com/a/WoodFloor051 (downloaded without an account) | CC0 1.0 |
| `assets/audio/*.mp3` announcer lines ("Slam dunk!", "From downtown!", etc.) | Original lines rendered offline with Piper TTS (https://github.com/OHF-Voice/piper1-gpl), voice `en_US-joe-medium`. Its model card says the training data is CC0. The lines were then pitched, compressed, EQ'd and given an arena echo with ffmpeg. | Original recordings made for this game. The voice data is CC0. |
| `audio/on-fire.m4a` ("He's on fire!") | Live voice recording, trimmed, loudness-normalized, lightly compressed and given a short arena slapback/reverb with `hoops-src/make-onfire-audio.sh`. | Original recording made for this game. |
| `assets/audio/roar.mp3` (unused in hooper22+) | Previously a synthesized ffmpeg brown-noise bed. Kept on disk; the live crowd bed is now a recorded loop (see SFX table below). | Original (unused) |
| Gameplay sound effects (hooper22+) | Recorded one-shots / loops in `assets/sfx/*.m4a`. See the SFX table below. The only spoken line is still `audio/on-fire.m4a`. | CC0 1.0 recordings (Freesound) + original on-fire voice |
| Players' looks (kit colors, numbers and names on jerseys, shoe color, sleeve/knee visibility, hair tint, headbands, height/bulk scaling) | Runtime materials and visibility on `hooper.glb`. Faces and body come from the MakeHuman/MPFB CC0 mesh and skin maps, not procedural add-ons on the X Bot skull. | Original (runtime) + CC0 base |
| Team palettes (Portland: black / red / white; Los Angeles: gold / purple) | Original generic styling (side panels, trim, numbers). City names only — no official nicknames, wordmarks, or logos. | Original |
| Court, arena, crowd, LED boards, nets (verlet cloth), fire particles, ball | Procedural, made for this game | Original |
| Animation: locomotion, dribbling, crossovers, jump shots, layups, defense, plus dunk and slide body motion | hooper13 keeps hooper12 CMU clips and adds a few in-place body clips estimated from private public-broadcast / coaching reference video (MediaPipe world landmarks → Mixamo IK). No footage, names, or likeness are in the shipped build — motion only. Procedural code still handles ball attach, rim reach, foot locking, and motions that did not pass visual QA (rebound/box-out, backpedal, off-ball idle, hard cuts). hooper11 arm-ownership still applies. | CMU mocap (see row below) + original procedural corrections. Video-derived clips are motion-only estimates from public reference; the source video is not distributed. |

No sound files from any commercial game were used.


| Official Mixamo clips retargeted into `hooper.glb`: Idle, Jogging, Run, Sprint, Dribble (plus a mirrored left-hand clip), Jump, Hard Landing, Standing Fist Pump | Downloaded as skinless X Bot FBX (30 fps) from Adobe Mixamo; T-pose `X Bot.fbx` kept as a local reference | Adobe Mixamo terms (royalty-free for this use; not Creative Commons). Source FBX lives in the project's `human-src/mixamo/` folder. Shot, layup, dunk, pass, and defense remain procedural/pose-layered (Mixamo had no clips for those). |
| `assets/hooper_mocap.glb` — CMU clips plus a small set of video-estimated dunk/slide clips retargeted onto the Mixamo hooper rig | **CMU Graphics Lab Motion Capture Database** (http://mocap.cs.cmu.edu/), converted to MotionBuilder-friendly BVH by Bruce Hahne / cgspeed (2010). Downloaded from the public GitHub mirror https://github.com/una-dinosauria/cmu-mocap (no sign-in). CMU places no restrictions on the original data; the BVH conversion adds none. "This data is free for use in research and commercial projects worldwide." | Free for commercial and non-commercial use. Requested acknowledgment: "The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217." |



In the hooper15 build, the only in-game spoken line is the original `audio/on-fire.m4a` recording ("He's on fire!"). The Piper announcer mp3s remain credited above but are not played.


## hooper22 recorded SFX (CC0 1.0)

All of the following were downloaded as official Freesound HQ previews of the same recordings, sliced and encoded to short mono AAC (`.m4a`) for the game. License on each Freesound page: **CC0 1.0**. No announcer or player voice from these files is used in-game.

| In-game file(s) | Use | Source | URL | License |
|---|---|---|---|---|
| `dribble_01.m4a` … `dribble_05.m4a` | Hardwood dribbles (variants; pitch/volume tweaked at play time) | OBXJohn — "Basketball dribbling and shooting" (sound 262506) | https://freesound.org/people/OBXJohn/sounds/262506/ | CC0 1.0 |
| `dribble_06.m4a`, `dribble_07.m4a`, `board_01.m4a`, `swish_04.m4a` | Extra dribbles, backboard, swish | hchehabi14 — "Editedbasketball_mixdown" (sound 786013) | https://freesound.org/people/hchehabi14/sounds/786013/ | CC0 1.0 |
| `bounce_01.m4a` … `bounce_03.m4a` | Ball bounce / drop on court | shakaharu — "ball basketball drop" (sound 88498) | https://freesound.org/people/shakaharu/sounds/88498/ | CC0 1.0 |
| `swish_01.m4a` … `swish_03.m4a`, `whoosh_01.m4a` | Net swish; a short slice is also used as a release/whoosh | Hann90 — "Basketball Net Swish Sound" (sound 518048) | https://freesound.org/people/Hann90/sounds/518048/ | CC0 1.0 |
| `rim_01.m4a` … `rim_04.m4a` | Rim clank | reedhos — rim hits (sound 244348) | https://freesound.org/people/reedhos/sounds/244348/ | CC0 1.0 |
| `squeak_01.m4a` … `squeak_04.m4a` | Sneaker squeaks | craigsmith — "Shoes Squeak on Athletic Court" (sound 479963) | https://freesound.org/people/craigsmith/sounds/479963/ | CC0 1.0 |
| `catch_01.m4a`, `catch_02.m4a` | Pass catch / grab | kyles — "basketball grab 2versions" (sound 450725) | https://freesound.org/people/kyles/sounds/450725/ | CC0 1.0 |
| `catch_03.m4a`, `pass_01.m4a`, `bump_01.m4a` | Catch, pass receive, contact bump | shakaharu — "ball tap catch basketball" (sound 88499) | https://freesound.org/people/shakaharu/sounds/88499/ | CC0 1.0 |
| `whistle_01.m4a` | Referee whistle (first ~1.2 s) | SpliceSound — "Referee whistle blow, gymnasium" (sound 218318) | https://freesound.org/people/SpliceSound/sounds/218318/ | CC0 1.0 |
| `buzzer_01.m4a` | End-of-period / game buzzer | Naïma — "buzzer sportif" (sound 510026) | https://freesound.org/people/Na%C3%AFma/sounds/510026/ | CC0 1.0 |
| `buzzer_02.m4a` | Alternate buzzer | talljosh — "loud-buzzer" (sound 410725) | https://freesound.org/people/talljosh/sounds/410725/ | CC0 1.0 |
| `crowd_bed.m4a` | Arena murmur loop (quiet mid-game window at ~200 s, crossfaded) | joedeshon — "basketball_crowd_noise_01" (sound 264291) | https://freesound.org/people/joedeshon/sounds/264291/ | CC0 1.0 |
| `crowd_cheer_loop.m4a`, `crowd_cheer_01.m4a` … `crowd_cheer_03.m4a`, `crowd_roar_01.m4a`, `crowd_groan_01.m4a` | Cheer / clap loop, short cheer & roar bursts, and a low-passed groan (no speech) | mglennsound — "AF Crowd Cheer Clapping LOOP" (sound 678542) | https://freesound.org/people/mglennsound/sounds/678542/ | CC0 1.0 |
| `audio/on-fire.m4a` | The only spoken line: "He's on fire!" | Original recording for this game | (see row above) | Original |

Piper announcer MP3s in `assets/audio/*.mp3` remain on disk and remain silent.
