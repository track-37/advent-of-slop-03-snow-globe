# PLAN — Day 3 · Snow Globe of Arrakis

> Status: **building** — round 1 done (2026-12-10); rounds 2–9 follow §5.
> Three flagged assumptions remain (death handling, storm timing, audio) — veto any and this plan adjusts.
> Repo: [track-37/advent-of-slop-03-snow-globe](https://github.com/track-37/advent-of-slop-03-snow-globe) ·
> Page: https://track-37.github.io/advent-of-slop-03-snow-globe/ ·
> Day door: https://advent-of-slop.quesma.com/day/3/ — task: *"Make a snow globe of your hometown that you can
> shake. If your home location does not support snow, it can be sand, leaves or flower petals."*
> This entry reinterprets the task: the globe is **not shaken**; tapping the glass summons events, and the
> visitor can step inside the globe and walk the sand.

## 1. The brief (from the user, 2026-12-10)

A snow globe whose "hometown" is Arrakis (Dune):

- The globe holds a **section of the planet**: open desert with sandy dunes on one side, rocky hills with
  caves on the other. **Both the dunes and the caves are procedurally generated.**
- The globe's **diameter is exactly one mile** (1609.344 m). All distances in real units.
- **Tapping the glass** brings either a **sandworm** or a **sandstorm** — no shaking. Both move at
  *realistic speeds, calculated mathematically*.
- A button takes you **inside the globe** to walk around on Arrakis:
  - **PC:** WASD + mouse look, space to jump; ESC (or an X button top-left) returns to the globe view.
  - **Mobile:** two light-grey joysticks (move + look) and a jump button; the page goes landscape automatically.
- **Day/night cycle while exploring: exactly 5 minutes** per full cycle; sun, moon and stars move slowly,
  timed to it.
- **You are the only person on the planet.** No NPCs, no one else, ever.
- You always spawn **in the desert, close to the rocky hills**, so the caves are reachable on foot.
- **Running recklessly** — defined as walking without pausing for more than 10 seconds at a time —
  **summons a sandworm**.

## 2. Entry contract (non-negotiable)

- [ ] `index.html`: rewrite `<title>`, description and `og:*` tags; keep `<advent-badge day="3" name="Snow globe">`
      and the badge script.
- [ ] Relative paths only (`./`), no server, everything in the browser; anything in the page is public.
- [ ] No runtime dependencies (house style from the workspace guide; the template technically allows libraries —
      browser APIs like WebGL/WebAudio/Pointer Lock are not dependencies).
- [ ] `pnpm build` passes before **every** push. Node: `export PATH="$HOME/.local/node-x64/bin:$HOME/.local/bin:$PATH"`
      (system node 18 is too old for vite 8 / tsc 7). `set -o pipefail` in every chain.
- [ ] `public/preview.png` — 1200×630 of the finished page; artwork ships only after user approval.
- [ ] README: sources + "how it was made" (model, agent, tokens from `~/.local/share/opencode/opencode.db`).
- [ ] Push to `main` → CI watcher reports the Publish run green → submit page + repo URLs on the day's door.

## 3. World model (finalized)

- Globe radius **804.672 m** (diameter exactly 1 mile = 1609.344 m); every distance in the code is in metres.
- **Bowl under a glass dome**: the walkable dish is ~1.1 km across (radius ≈ 550 m), centred under the sphere's
  centre; dunes fill the desert half, rocky cliffs + cave mouths the other half; the glass curves up from the
  sand at the rim, so from inside you see dunes below and a glass sky above with sun/moon/stars behind it.
- **Zoning**: a low-frequency mask (fixed per seed) puts the rock zone on one side and open dunes on the other;
  the blend band is where the spawn lives.
- **Spawn**: always in the desert, ~150–250 m from the rock boundary, facing the hills — caves reachable on foot.
- **Sky**: 300-second day/night cycle, **starting at noon** (phase 0.5); the clock keeps running in globe view,
  so the glass shows the current interior time. Night brings the **procedurally generated star field** — seeded
  random positions with varied magnitude and colour temperature, no catalogue.
- **The world is empty by design**: no landmarks, no POIs, no vignettes — just you, the dunes, the rock
  formations and the sky (user decision 2026-12-10). Navigation is by sun/stars and terrain memory.
- **Storms reshape the world**: when a sandstorm finishes settling, the dune layer is reseeded and regenerated —
  the dunes end up in **new procedurally generated positions**. Bedrock and the rock zone stay put; only sand
  moves. If you are inside when it settles, you are re-snapped to the new surface.

## 4. Architecture (module level, finalized)

One page, one world, two cameras/modes (globe view ↔ first-person), shared procedural world:

| Module | Role |
| --- | --- |
| `src/main.ts` | boot, mode switching, resize/DPR/`visualViewport` handling, frame loop |
| `src/noise.ts` | seeded RNG + simplex/value noise, fBm, ridged, domain warp |
| `src/world.ts` | world generation: terrain heightfield, rock zone, cave system, spawn placement |
| `src/terrain.ts` | dune shaping, meshing (chunks/LOD), shading |
| `src/caves.ts` | cave layout, tunnel geometry, entrances, interior lighting |
| `src/sky.ts` | 5-min day/night: sun/moon directions, sky gradient, star field |
| `src/player.ts` | FPS controller: WASD/mouse or joysticks, gravity, jump, terrain collision, "reckless" timer |
| `src/worm.ts` | sandworm: body spline + animation, emergence/submersion, movement model, summon rules, rock-safety looming vs sand swallow |
| `src/storm.ts` | sandstorm: particles, wind force, visibility falloff; on settle, reseeds and regenerates the dune layer |
| `src/globe.ts` | glass sphere rendering, tap raycast → worm/storm event |
| `src/audio.ts` | WebAudio synthesis: wind bed, footsteps, worm rumble/roar, storm |
| `src/ui.ts` | DOM toolbar, joysticks, X/back button, toasts |

Rendering: **hand-rolled WebGL** (decided 2026-12-10), one scene, two cameras, zero runtime dependencies.

## 5. Round plan (finalized)

1. **Skeleton** — rewrite `index.html` (day-3 badge, title/desc/og); canvas boot with a fixed-substep loop;
   globe view (glass sphere on a starfield); mode-switch plumbing (globe ↔ inside) with the "step inside" button.
2. **Terrain I — dunes** — noise stack (fBm + domain warp, billow/ridged mix), asymmetric dune profiles with
   angle-of-repose clamping, bowl-shaped dish, chunked meshing + sand shading; seen through the glass.
3. **Terrain II — rocks & caves** — ridged-multifractal cliff zone, seeded tunnel-graph caves with surface
   entrances, dim interior shading; spawn placement in the desert near the boundary.
4. **Player I — desktop** — pointer lock, WASD at 2.5 m/s, Earth gravity 9.8 m/s², ~0.5 m jump, bilinear
   heightfield + cave collision, slope limits, substeps; ESC / top-left X returns to the globe.
5. **Player II — mobile** — two static light-grey joysticks (move/look) with per-finger tracking and deadzone
   remap, jump button, `touch-action: none`; landscape via orientation lock with an iOS rotate-hint fallback.
6. **Sky** — 300 s cycle from noon; sun/moon discs and light direction; procedural star field at night;
   day/dusk/night colour grading; clock persists across modes.
7. **Worm** — body spline swept along an animated path, undulation frequency derived from speed; cruise 15 m/s,
   burst 30 m/s, accel 4 m/s²; emergence/submersion; summons: glass tap (random spot, spectacle) and 10 s of
   reckless walking (chase); **on sand: swallow = death → fade out → respawn at spawn; on the rocks: looms
   menacingly for 10 s, then crawls back into the sand** (safe).
8. **Storm** — picks a random entry direction, sweeps across the dish (particles, wind push, visibility loss,
   howling); ~45 s later the sand settles: **the dune layer is reseeded and regenerated in new positions**,
   mesh rebuilt, player re-snapped to the new surface; visible through the glass and from inside alike.
9. **Feel & ship** — WebAudio (wind bed, footsteps, worm rumble/roar, storm), globe↔inside transitions, toasts,
   `preview.png` (1200×630, after artwork approval), README (sources + how-it-was-made + tokens), CI green,
   submit page + repo on the day-3 door (late entry, allowed and listed).

## 6. Research notes (2026-12-10 pass)

### 6.1 Procedural terrain

- **Noise stack is the backbone.** Seeded 2D gradient/value noise summed as fBm:
  `Σ gain^i · noise(lac^i · p)` with lacunarity 2, gain ≈ 0.5 (Hurst ≈ 1), normalized by the amplitude sum.
  Rotate each octave ~0.5 rad and offset the seed per octave to kill axis-aligned banding.
  ([Red Blob Games](https://www.redblobgames.com/maps/terrain-from-noise/),
  [Andrews Notebook](https://andrewaltimit.github.io/Documentation/docs/gamedev/procedural-generation.html),
  [heightfield walkthrough](https://www.ericlevin.dev/algorythmicexplorations/pages/ground-truth/heightfield.html))
- **Per-octave character:** ridged multifractal `1 − 2|n|` (squared) → sharp rocky ridges; billow `|n|` →
  puffy dune bodies. **Domain warping** — sampling fBm at `p + k·fbm(p)` — bends dunes into sinuous sweeps
  (Perlin's 1985 marble trick; No Man's Sky's "uber noise").
- **Dunes are asymmetric:** gentle windward slope (~5–15°), steep leeward slip face at the angle of repose
  (~34° for dry sand), crests running across the wind. Archetypes: transverse/linear, barchan (crescent), star.
  Real geomorphology pipelines ([Desertscape / Paris et al. 2019](https://www.ipgp.fr/~narteau/papers/P86.pdf),
  [Werner 1995 cellular-automaton slab model](https://sseh.uchicago.edu/doc/Werner_1995.pdf),
  [directed-desert's Kroy et al. continuum model](https://github.com/directed-games/directed-desert)) simulate
  saltation + avalanching under a wind field — gorgeous but heavy. Practical game approach: directional ridge
  waves (noise-warped crest lines with wind-chosen spacing/orientation) + **angle-of-repose clamping**
  (relax any slope steeper than ~34° downhill) — the same heightfield-pile trick day 1/2-era notes used.
- **Masks do the zoning:** low-frequency fields smoothstep between dune field and rock field (the brief fixes
  dunes on one side, rocks on the other); a radial falloff shapes the dish rim.
- **Erosion:** full hydraulic erosion is overkill at ~1 km scale and fights chunked generation; cheap thermal /
  talus relaxation is enough and keeps slopes walkable.

### 6.2 Caves

- Three families found: **3D noise thresholding** (deterministic, scales to big volumes), **cellular automata**
  (organic rooms, less controllable), **marching cubes over a density field** (smooth mesh, heaviest).
  ([GPU Gems ch. 1](https://developer.nvidia.com/gpugems/gpugems3/part-i-geometry/chapter-1-generating-complex-procedural-terrains-using-gpu),
  [Tuto96 CA generator](https://github.com/Tuto96/CellularCaveGeneration),
  [UOW cave thesis](https://ro.uow.edu.au/theses/3493))
- **Recommendation for this scale:** don't voxelise the whole hill. Generate a **tunnel graph** under the rocky
  zone — chambers as noise-perturbed spheres, passages as swept tubes of varying radius along splines — then
  (a) carve the surface mesh around the entrances and (b) use the analytic sphere/tunnel distances directly as
  collision. Deterministic from the seed, connected by construction (grow from one seed chamber, flood-fill
  validate), cheap on phones, and entrances land where a tunnel crosses the rock surface.
- Cave shading darkens with depth-from-entrance. (The earlier "faint crystal glows as wayfinding" idea is cut
  by decision #9 — the world stays empty; caves are dim but readable from depth shading alone.)

### 6.3 First-person movement

- **Desktop:** Pointer Lock API; yaw unclamped, pitch clamped ≈ ±85°; WASD projected onto the horizontal plane
  through camera yaw only (never let roll into movement).
  ([three.js FPS example](https://github.com/mrdoob/three.js/blob/dev/examples/games_fps.html),
  [pointer-lock tutorial](https://www.shanebrumback.com/tutorials/threejs-fps-controls-pointerlockcontrols-tutorial.html))
- **Ground:** bilinear heightfield sample under the player; snap to ground within a step height; walkable-slope
  limit ~45–50° (steeper = wall/slide); fixed-substep integration so fast frames don't tunnel; gravity ≈
  9.8–18 m/s², jump speed `v = √(2·g·h)` for the desired hop height; reduced air control, keep horizontal
  momentum.
- **Mobile twin-stick:** two static zones (left = move, right = look), per-finger `Touch.identifier` tracking,
  deadzone ≈ 12% with remap `(d − dz)/(r − dz)`, clamp to stick radius; `touch-action: none`; light-grey
  translucent base + knob. Landscape: try `screen.orientation.lock('landscape')` (works in Android fullscreen;
  **iOS Safari cannot lock** → fall back to a "rotate your device" hint + a layout that survives both
  orientations). ([NippleJS dual-stick](https://yoannmoi.net/nipplejs/examples/),
  [joystick anatomy](https://www.abratabia.com/game-controls/virtual-joystick.php),
  [roxlap touch commit](https://github.com/NCrashed/roxlap/commit/db8c591c34c8e2b8a1297755e29f09623070498e))
- **Reckless-run rule:** accumulate continuous locomotion time; reset only after movement input has been ~zero
  for ≥ 1 s; crossing 10 s summons the worm. Looking around does not count as moving.

### 6.4 Free-roam design (no combat, one person) — research context; decision #9 overrides the landmark
### ideas below: the shipped world is deliberately empty (dunes, rocks, sky only)

- **No minimap, no markers.** Wayfinding is diegetic: a few tall "flag" landmarks visible from far away (rock
  arch, crystal spire, the hills themselves) plus short-range "breadcrumbs" (cave mouths, worm-sign circles,
  bones). ([weenie taxonomy](https://www.gamedeveloper.com/design/a-taxonomy-of-weenies-the-landmarks-that-define-i-ghost-of-tsushima-),
  [LERPWORKS regions/landmarks](https://academy.lerpworks.com/en/learn/open-world-design/))
- **Triangle rule (BotW):** shape the rock zone with triangular hills/mesas that block and reveal — sightlines
  hide content, climbing reveals new points of interest; put the interesting things on crests.
  ([GMTK](https://gmtk.substack.com/p/how-nintendo-solved-zeldas-open-world),
  [CEDEC field-design paper](https://collab.dvb.bayern/download/attachments/1078570137/Masterarbeit.pdf))
- **Density is time, not area:** at ~2.5 m/s walking, "something catches your eye every ~30 s" ≈ one vignette
  per ~75 m. Emptiness is thematic for Arrakis — use quiet stretches deliberately, and let the 5-minute
  day/night cycle reframe the same world twice per visit.
- Pillars: freedom, discovery, emergence. With no NPCs, emergence = weather + worm systems interacting with the
  player's own habits — the reckless-run rule is exactly such a system.

### 6.5 Rendering (decided 2026-12-10: hand-rolled WebGL — first option below)

- **Hand-rolled WebGL** (recommended): one scene graph, two cameras; heightfield chunks, tube caves, sprite
  particles, glass sphere with fresnel. ~2–2.5k lines of engine + game code, zero deps, matches the house style
  of days 1–2; a few hundred k triangles is nothing for phone GPUs.
- **three.js**: the repo contract explicitly allows libraries; fastest route, proven FPS/touch patterns to
  borrow; costs a ~600 KB dependency and departs from the zero-dep pattern.
- **Canvas-2D raycaster**: retro charm, but real dune relief, 3D caves and a 200 m worm are painful there;
  not recommended for this brief.

## 7. Decisions (answered 2026-12-10)

| # | Question | Decision |
|---|----------|----------|
| 1 | Rendering stack | **Hand-rolled WebGL**, zero runtime dependencies. |
| 2 | World shape | **Bowl under a glass dome** — ~1.1 km walkable dish inside the 1-mile sphere. |
| 3 | Movement | **One brisk walk ~2.5 m/s**, no sprint. Reckless timer: continuous movement; resets after ≥ 1 s of no movement input; looking around never counts. |
| 4 | Worm scale & speed | **~200 m long, ~15 m girth; cruise 15 m/s, burst 30 m/s, accel 4 m/s²**; undulation frequency derived from speed — computed kinematics, no tweened animation. |
| 5 | Worm threat | **Swallow kills** — on sand, being caught ends the walk. **On the rocks it cannot kill you: it looms up menacingly for 10 seconds, then crawls back into the sand.** |
| 6 | Tapping the glass | **50/50 worm or sandstorm.** The worm surfaces at a **random spot**. The storm rolls in **from one random direction**, sweeps across the land from side to side, fills the sky with sand, then settles — leaving the dunes in **new procedurally generated positions**. |
| 7 | Gravity & jump | **Earth-like**: 9.8 m/s², ~0.5 m hop. |
| 8 | Day/night | **Start at noon**; 300 s full cycle; **the clock always runs** (globe view shows interior time); night makes the **procedurally generated stars** appear (random positions). |
| 9 | World content | **Nothing but you, the dunes, the rock cliff formations and the sky** — no landmarks, no POIs, no vignettes. |

### Flagged assumptions (veto any and this plan adjusts)

- **Death handling**: swallowed → fade to black → you wake back at the spawn point (the worm is gone).
  Alternative would be "death ends the walk, back outside the globe".
- **"On the rocks"** = standing anywhere in the rock zone, including inside caves; sand zone = the dune field.
- **Storm timing**: ~45 s of sweep, then a short settle, then the dune reseed. A tap-summoned worm with nobody
  inside performs its spectacle for ~30–60 s before submerging.
- **Caves** are dim but navigable (depth-darkened shading); no light items, no inventory — consistent with the
  empty-world decision.
- **Audio**: WebAudio synthesis (wind bed, footsteps, worm rumble/roar, storm howl) with a mute toggle — the
  house pattern from days 1–2, unless you say otherwise.
- **No minimap, no markers** (falls out of the empty-world decision). Performance target: 60 fps on a
  mid-range phone.

## 8. Round log

- **Round 1 — skeleton (2026-12-10; built by subagent, reviewed by orchestrator).**
  Hand-rolled WebGL foundation (`src/gl/{math,renderer,geometry,materials}.ts`), starfield
  (`src/sky.ts`: 2000 seeded stars, additive point sprites, twinkle), glass globe + bronze pedestal +
  placeholder sand mound (`src/globe.ts`), DOM controls/toasts/crossfade (`src/ui.ts`), fixed-substep
  loop + mode state machine + both cameras (`src/main.ts`). Zero-dep, zero console errors in the
  headless walkthrough (1280×720 and 390×844); step-inside/Escape round trip works.
  Reviewer fixes: landscape orbit fit distance 3.2R → 4.75R (at 3.2R the pedestal base cropped;
  perspective pushes the sub-axis pedestal down faster than linear maths suggests). Verified the
  inside placeholder's fog works — its 4 px fog band at the quad edge is physically correct for a
  1.7 m eye height; round 2's terrain + sky replaces the placeholder.
  Process note: the first two subagent attempts for this round died silently (harness thinking-budget
  bug, since fixed); the third completed.

- **Round 2 — dune terrain (2026-12-10; built by subagent, reviewed by orchestrator).**
  `src/terrain.ts`: seeded heightfield (369×369 over ±550 m at 2.989 m steps — 369 so the 4×4 chunks
  of 92×92 cells tile exactly), wind-frame fBm domain warp (60-120 m), asymmetric dune profiles
  (windward `(t/0.72)^1.6`, slip face `(1-(t-0.72)/0.28)^0.9`), low-frequency sheet modulation, a
  cross-hatch second dune set, 16 Gauss-Seidel angle-of-repose passes (tan 34°), central-difference
  normals, crest/trough vertex colours, 16 Uint16-safe chunk meshes (8649 verts each), bilinear
  `heightAt()`, spawn (-250, 0). Dunes draw in both views — through the glass and from a
  first-person eye at spawn; the bowl follows the sphere interior so the sand rim meets the glass;
  the round-1 mound and flat floor are gone, the pedestal column became a dish-following seat.
  Boot generation ~90-107 ms (budget 400).
  Reviewer fixes: (1) the square grid's corners (r ≈ 778 m) rode ~380 m above the rim on the sphere
  wall as sand "horns" through the glass → radial clamp onto the dish rim (`clampToDish`);
  (2) normals were computed in the same pass that writes heights — not-yet-written forward
  neighbours read as 0, differencing against 0 at −700 m gave garbage horizontal normals and
  ambient-only (near-black) sand → `compose()` split into a height pass and a normals/colours pass;
  diagnosed with a temporary emissive-`vColor` isolation build (reverted).
  Known residuals: relaxation max slope 0.73 vs the 0.674 limit (16 passes don't fully converge
  isolated spikes; visually fine); far-dune moiré on the 3 m grid (no LOD yet); noise helpers still
  live in `terrain.ts` (extract when round 8's reseed needs them elsewhere).

- **Round 3 — rocky hills + caves (2026-12-10→11; built by subagent across a resume, reviewed by
  orchestrator).** `src/terrain.ts`: east rock zone via `rockMaskAt()` (boundary band with z-wobble,
  150 m smoothstep); ridged-multifractal relief (4 octaves, domain-warped, massif envelope) blended
  over the sand by the mask; per-cell repose limits (sand 34°, rock 42°); 36 relaxation passes +
  mask-weighted bench smoothing; `compose()` split into heights/shading so `carveDepressions()` runs
  between; rock vertex colours with height strata bands + entrance darkening. `src/caves.ts`: seeded
  tunnel graph — 3-5 rejection-sampled chambers (r 10-25 m), Catmull-Rom passages (r 4-9 m) grown
  from a seed chamber and flood-fill validated; burial constraint keeps tubes ≥ r+8 m under the
  surface; entrance detection (tube-top clearance window) plus forced mid-span waypoints on the
  first two passages; analytic `floorAt` / `inside` / `depthAt` / `relevant` queries for round 4;
  one inward-facing Uint16 cave mesh (2141 verts / 3782 tris) with chamber triangles cut where tubes
  pierce; dim shading (ambient 0.15 + hemispherical bounce), darkening with depth from the mouths.
  `src/gl/materials.ts`: `createCaveProgram`. `src/main.ts`: generation order heights → caves →
  carve → shading → meshes; cave meshes drawn in the inside view when `relevant()`; spawn yaw faces
  the hills; boot stats logs. Boot generation 274 ms (budget 500); spawn 236 m from the rock
  boundary; 3 chambers / 2 passages / 2 entrances.
  Reviewer change: generalised the forced entrance waypoint to the second passage — the brief says
  "caves" plural; boot log confirms two entrances.
  Notes for round 4: residual rock slope spikes reach 48° (walkable cap is 45-50° — allow ~50° or
  add passes); `heightAt()` now reads the carved surface; storm re-snap decisions will need
  pre-carve heights.

- **Round 4 — desktop FPS controller (2026-12-11; built by subagent, reviewed by orchestrator).**
  `src/player.ts`: DOM-free controller — yaw-only WASD/arrows at 2.5 m/s with a 0.15 s accel ramp
  (no sprint) and a `setStick()` hook for round 5; jump √(2·9.8·0.5), gravity 9.8, air control ×0.3;
  ground = heightfield except inside cave volumes where `caves.floorAt` takes over (cave step limit
  1.5 m vs terrain 0.5 m — `floorAt` has ~1 m dominance discontinuities between overlapping volumes);
  50° slope cap with contour sliding, wall backstop and per-substep displacement clamp; dish clamp
  r ≤ 548 m; airborne recovery net (ground far above the feet = inside the rock mass); reckless
  timer (speed-based, 1 s grace, 10 s → silent `onReckless` stub for round 7); `reset`/`teleport`.
  `src/main.ts`: pointer lock on inside-canvas click (globe clicks never lock), locked mouse-look,
  key routing with blur-clear, inside camera rides the player, and the house-approved
  `window.arrakis` debug handle (mode/pos/yaw/pitch/recklessSeconds/teleport) kept for later
  rounds' headless tests.
  Orchestrator verification: independent headless play-test — lock engages, 4.82 m in 2 s of W,
  jump apex +0.46 m, reckless 14.1 s → 0 after 2 s idle, zero console errors.
  Known defect, fix pending (round 4b): on-foot cave exit is impossible — the tube floor sits
  3.8-6.9 m below the crater floor and `inside()` stays true across the crater column, so walking
  out meets a blocked step-up; X/Esc is the only exit. Planned fix: a continuous walkable ramp —
  cave floor ramps from tube floor up to crater level near each mouth, plus a terrain ramp wedge
  inside the crater from crater floor to the rim (~15-30° both legs) — so entry AND exit are on foot.

- **Round 4b — on-foot cave entry and exit (2026-12-11; subagent started it, orchestrator finished).**
  Each entrance gets an exit-ramp corridor shared by both surfaces: `caves.floorAt` ramps the cave
  floor from the tube floor up toward crater/rim level inside the corridor, and
  `Terrain.entranceRamps` makes the heightfield follow the SAME surface there (a trench through the
  crater whose far end equals the carved field), so every inside()↔terrain switch point is
  continuous in both directions. Ramp azimuth = the lowest-slope direction around the crater;
  length solved one-shot from the rise to the crater rim (L = 1.5·rise/tan 32°, clamped 10-45 m).
  Review fixes: (1) `planExitRamps` read `tubeFloorY` from the ramped `floorAt`, mixing its own
  placeholder ramp values into its input (max(native, 0) = 0 → negative rise → L clamped to 8 m →
  a ~63° ramp the 50° slope rule rightly refuses) → it now reads `nativeFloorAt`; (2) the iterative
  L-solve oscillated between crater-rim and hillside models → replaced by the one-shot conservative
  solve; (3) two test-harness bugs, not game bugs: `face()` assumed the pointer starts at x=640
  (under pointer lock movementX is the delta from the LAST dispatched position) and 180° turns
  clamped at the screen edge lost the rotation — the debug handle gained `setYaw` for tests.
  Verified headless at BOTH entrances: walk in on foot, walk back out on foot, end at rim height,
  position stable, zero console errors; regression walkthrough clean.

- **Round 5 — mobile controls (2026-12-11; built by subagent, reviewed by orchestrator).**
  `src/touch.ts`: touch detection with an inert stub on desktop (no DOM, no listeners); static
  light-grey twin sticks (left zone = left 45% of screen, right zone = look) + JUMP button +
  rotate-hint pill; pointer-event based with per-pointerId tracking so real touch and headless
  mouse-drag drive the same code; move axes through the deadzone remap `(d−dz)/(r−dz)` into
  `player.setStick`; look = raw per-event deltas gated by the same deadzone into `player.look`
  (the same 0.005 rad/px as the mouse); landscape lock attempted with sync+async catches, portrait
  rotate-hint re-evaluated on orientationchange/resize (iOS fallback); sticks/knobs/axes cleared on
  pointerup/cancel, blur and mode switch (no stuck inputs). `src/main.ts`: canvas pointerdown
  early-returns while the layer is active so drag-look/pointer-lock stay desktop-only; touch-aware
  toast. `src/style.css`: translucent light-grey base + knob (128 px, 96 px portrait), safe-area
  positions, JUMP circle, wrappable hint.
  Orchestrator verification (independent headless touch emulation): landscape 844×390 — sticks +
  JUMP visible, hint hidden; stick drag walked 2.98 m with 0.06 m drift after release; JUMP tap
  rose 0.48 m; portrait 390×844 — hint visible; desktop — layer absent; zero console errors in
  every context; screenshots inspected (light-grey sticks per the brief).

- **Round 6 — the 5-minute sky (2026-12-11; first attempt died silently, retry built it, reviewed
  by orchestrator).** One clock, `phase = (seconds/300 + 0.5) mod 1`, starting at noon, running in
  both modes; `computeSky(phase)` grades the whole Arrakis palette: sun/moon directions from phase
  (elevation sin(2π(phase−0.25)), moon anti-solar), zenith/horizon colours (pale butterscotch day,
  orange band at dusk/dawn, deep indigo night), light dir = sun while up else moon, multiplicative
  light tint, and a half-strength cave tint so interiors stay "dim but navigable" at night.
  `SkyDome` (upper hemisphere r=600 at (0,−500,0), so the bowl's sand never floats above it) carries
  a gradient shader with procedural sun/moon discs + halos (highp FS); the horizon colour doubles as
  fog and clear colour so the dune horizon melts into the sky. Starfield gated by a night factor —
  never visible at noon. `phase()`/`setPhase()` on the debug handle.
  Review verification: independent headless phase run — clock advance over 2 s = 0.00672 vs the
  exact 0.00667; zero console errors; noon/dusk/night screenshotted in both views and inspected
  (dusk = orange band + setting disc; night = indigo + stars + readable dunes).
  Notes: the zenith sun is correctly invisible from outside at noon (dome-top occlusion); the thin
  haze band between terrain horizon and dome rim is filled by clear = fog = horizon colour; headless
  SwiftShader frames over 100 ms lose ~1% of the cycle to the dt clamp (formula exact; 60 fps frames
  unaffected).

- **Round 7 — the sandworm (2026-12-11; built by subagent, reviewed + visibility-fixed by orchestrator).**
  `src/worm.ts`: 200 m segmented tube (26 rings × 12 radial + caps) swept along a snake-follow spline
  over the head's recorded path history (PATH_STEP 0.5 m, cap 240 m); kinematics per substep (cruise
  15, burst 30, accel 4 m/s²); undulation `A(s)·sin(k·s − phase)` with A tied to body radius and
  phase speed = 1.6·v_head (f = 0.57 Hz at cruise, 1.14 Hz at burst — measured headless); head-first
  rise fronts for emerge/dive; state machine idle|emerging|chasing|looming|diving; threat per
  decision 5 (swallow = fade → respawn at spawn on sand; on rocks the worm looms 10 s and cannot
  kill); `worm()`/`summonWorm()`/`rockMask()`/`setPitch()` on the debug handle. `src/main.ts`:
  wired into the 120 Hz step and both render passes; reckless timer → chase; quick short glass
  gesture → tap spectacle; swallow → 800 ms fade → reset. `src/ui.ts`: fade(on, ms).
  Orchestrator review fixes (all measured headless, not eyeballed): (1) the globe camera at ~3.8 km
  makes a true-scale tube sub-pixel — the min-pixel inflation existed but the body still read as
  nothing: first attempt over-inflated (22 px = a 108 m fat blob), 8 px + a 450 m cruise lift
  (silhouetted against the sky band, clear of the rock hills) + a vertical undulation term
  (`cruiseLift·0.045·sin(k·s − phase)`, because the ~30°-down outside camera foreshortens the
  horizontal wave into a lump) + SPECTACLE_TURN 0.32→0.10 (47 m coils → ~150 m flowing arcs with
  alternating direction) + a steer-home guard beyond 430 m from the dish centre + darker body
  [0.4,0.29,0.17] with stronger banding; (2) confirmed by pixel-diff + projection maths that the
  head lands where the diff blob is and the body moves between shots. Verified: sand chase max
  speed 30.0, swallow → respawn drift 0.00; rock loom survived (drift 0.00) then dives; real
  pointer tap → emerging → chasing → 30-60 s spectacle → submerge; zero console errors; regression
  walkthrough clean. Residual: at the default 4.75R fit a 200 m worm is ~40 px on screen — the
  spectacle reads through motion, not static frames; the inside view is the primary spectacle.

- **Round 8 — the sandstorm and the 50/50 tap (2026-12-11; subagent died silently with zero
  changes for the third time — orchestrator built the whole round).** A glass tap now runs
  `glassTap()`: 50/50 coin between the worm spectacle and `summonStorm()`; the real pointer
  gesture calls the same handler. Storm state machine roll(10 s) → peak(7 s) → clear(8 s):
  the front rolls in from a random azimuth; at the roll→peak boundary `terrain.reseedDunes`
  regenerates the SAND field under a new seed (synthesize() takes a sandSeed; the rock ridge
  field, mask, caves and entrance ramps stay on WORLD_SEED and are seed-independent), replays
  the post-synthesis pipeline in boot order (relax → bowl → carve → ramps → shading) and
  re-uploads the 16 chunk buffers in place via a new `Mesh.update` (DYNAMIC_DRAW). Inside,
  the player is re-planted at the same (x, z) so they ride the new surface. Atmosphere grades
  with intensity s: clear/fog/horizon mix 85% toward suspended dust, inside fog closes to
  ~600 m, globe fog closes to 2.4-4.2 km, a directional haze overlay div (z 20, under the UI)
  carries the azimuth gradient for the globe view, and an opaque 1300×460 m dust wall (unit
  quad + trs model matrix) sweeps past the walker in the inside view. Debug handle gains
  `storm()`/`summonStorm()`/`glassTap()`.
  Verified headless: phases roll→peak→clear→idle with haze opacity tracking intensity; reseed
  proof — 8/8 dune-side probe spots moved (max 24.1 m) while rock spots and both cave
  entrances stayed at 0.000 m delta; 6 taps split 3 worms / 3 storms; inside ride through the
  morph kept the feet on the ground (gap 0.00 m); regression walkthrough and the round-7 worm
  suite clean; zero console errors; screenshots inspected (globe peak = dish swallowed by
  dust; inside = haze + wall front; clear reveals the new dune field).

- **Round 9 — feel & ship (2026-12-11; orchestrator).** `src/audio.ts`: the WebAudio feel layer —
  context wakes on the first gesture (pointerdown/keydown); one shared pink-ish noise buffer; a wind
  bed (lowpass + gust LFO, louder inside), a storm howl (bandpass + LFO, gain = storm intensity), a
  worm rumble (detuned 27/41.3 Hz sines under a tremolo, gain = proximity 1−d/250 while surfaced),
  footsteps (0.13 s lowpassed noise ticks every 0.8 m walked) and a roar (sawtooth swell + crackle)
  on the worm's idle→active transition. `src/main.ts` drives levels per frame and the footstep
  accumulator from the player's travelled distance. `public/preview.png`: the approved 1200×630
  night-zoom card (headless screenshot, night phase, two wheel notches; user-approved before
  promotion). README rewritten: sources (none — everything procedural), how-it-was-made (OpenCode +
  Qwen 4, nine rounds, subagents reviewed round-by-round), tokens. Verified: regression walkthrough
  and the round-7 worm suite with audio wired, zero console errors (headless AudioContext clean).

- **Round 9b — post-ship upgrades (2026-12-11; user-requested, orchestrator).** (1) FOV 50° → 90°
  vertical; the globe-camera fit distance is re-scaled by `FIT_RATIO = tan(25°)/tan(FOV/2)` so the
  composition keeps its measured margins instead of collapsing into a speck (the inside view gets
  the intended wide-angle panorama). (2) Two globe-view buttons, "Call Sandworm" and "Call
  Sandstorm" (bottom corners, safe-area aware, hidden in inside mode): they bypass the tap coin and
  call `worm.summon('tap')` / `summonStorm()` directly. Verified headless: buttons visible in globe
  and hidden inside; Call Sandworm → chasing spectacle; Call Sandstorm → storm rolling; FOV-90
  globe + inside screenshots inspected; regression walkthrough and worm suite clean; zero console
  errors.

- **Round 7b — sandworm rework: keep it in the sand (2026-12-11; user bug report after round 10,
  orchestrator).** User report with screenshot: the worm "flies through the air, travels a little
  too fast, and its wave-like motion is greatly exaggerated" — a zigzag silhouette high in the sky.
  Root causes in `src/worm.ts`: (1) the tap spectacle's `cruiseTarget = 450` m cruise lift (round 7's
  globe-visibility aid) made the worm literally fly 450 m above the dunes; (2) the undulation
  amplitude was multiplied by the min-pixel `renderScale` (~17× at globe distance) → a ~23 m lateral
  zigzag on a 42 m wavelength; (3) a vertical sine (`cruiseLift·0.045·sin(…)`) added ±20 m of
  vertical flail on top. Research: DNEG animated ~90% of the worm's mass underground for Part Two
  (shallow container, sand chaos at the surface); the books/Fremen lore keep Shai-Hulud beneath the
  sand, breaching at rhythmic vibrations; ILM's Krayt dragon "swims like a shark in Jaws" with most
  of the body hidden; Hostlife22/sandworm never scales the body away for burial and spawns dust only
  at surface intersections; the traveling-wave-along-a-recorded-path recipe (phase lag `−i·k`,
  amplitude envelope, wave speed from head speed) is what the code already had — it just needed
  taming. Rework:
  - cruise lift + vertical sine deleted; the body rides SUBMERGED_DROP·R below the sand (terrain
    depth hides it) with a head-local rise profile `rise(s) = clamp01((breach·(BREACH_LEN +
    RISE_SPAN) − s)/RISE_SPAN)` — only the first 20 m of the 200 m body pierce the surface ("barely
    surfacing"), the front sweeping head-first both ways (up while breaching, down while diving).
  - the submerged drop is depth-aware (`max(SUBMERGED_DROP·R, r·1.25 + R)`) so even the
    min-pixel-inflated radius stays hidden at globe distance (an inflated tube 6 m under the sand
    would otherwise poke through the dunes as a moving bulge).
  - undulation amplitude tied to the TRUE body radius only (0.35·R ≈ 0.84 m lateral); speeds
    cruise 15→10, burst 30→20 m/s (burst ≈ 72 km/h, inside the book's "up to 80 km/h");
    emerge/dive/loom-approach scaled to match.
  - breach in exactly two situations (user decision): the reckless chase breaches inside
    BREACH_DIST = 70 m (submerged wormsign approach first — it starts `chasing` with breach 0), and
    the tap/"Call Sandworm" spectacle breaches for its 30–60 s run. Loom keeps its rear-up pose.
  - new surface effects: a pooled point-sprite sand spray (240 particles, gravity + fade, a
    min-pixel floor; continuous plume while the head is near the surface, subtle puffs where a
    buried body passes under, bursts on breach/dive/swallow) and a wormsign wake — a 160 m fading
    dark ribbon along the path history, min-pixel-inflated width, polygon-offset against the dunes.
  - debug handle: `worm()` gains `ringY` (the head ring's real world y) so the flight regression is
    measurable, not eyeballable.
  Verified headless (`/tmp/opencode/day3-r7b-worm.mjs` + visual2/crop/diff2): spectacle head-ring
  altitude max +0.8 m / min −31 m over 15 s (flight bug read ~450 m); chase starts submerged
  (depth 1.00), breaches at ~48 m with the head at the sand line, max speed 20.00 m/s, swallow →
  respawn drift 0.00 m; rock loom rears to 14.8 m, survives, dives, drift 0.00 m; spectacle → idle
  in 32–60 s; zero console errors in every run; noon inside screenshot shows the head dome at the
  sand surface with a spray plume; a 4× crop of the globe view shows the worm as a small dark speck
  with its wake on the dunes — the intended understated read ("what you don't see is more
  frightening"). Note for future pixel-diff attempts: the light grading EASES toward the phase
  target after `setPhase`, so two frames 1.5 s apart differ by ~5.2k px scene-wide with no worm at
  all (noise floor == worm diff); altitude measurements + screenshots are the reliable proof here.

- **Round 7c — the rocks become rock (2026-12-11; user report after round 7b, orchestrator).**
  User report with screenshots: "the rocks are just differently textured dunes … they should be real
  cliffs, boulders, with rough stone as you get closer. Also procedurally generated." Root cause:
  `relax()` capped every slope at tan(42°), so the heightfield *mathematically could not* hold a
  cliff — the ridged-multifractal rock only made lumpy dunes with a grey-brown tint. Research:
  Villeneuve's Arrakis rock is Wadi Rum (Jordan) — rectangular mountain blocks with near-vertical
  stratified walls, flat cap-rock tops, vertical joint cuts, honeycomb/tafoni weathering, talus
  aprons of angular debris at the feet, red-brown case-hardened faces between paler beds (UNESCO /
  Migoń & Goudie geomorphology; production-design interviews). Decisions with the user: cliffs are
  solid walls and the cave network is the way through; one rework serves both views.
  - **Massif synthesis** (`src/terrain.ts`): four seeded massifs (WORLD_SEED, H/r capped at 0.85),
    p-norm-warped rectangular footprints, stepped radial bed profiles (cap top, four bench/riser
    pairs, skirt), joint grooves, cap spires, talus aprons, over a base of broken rock; two seeded
    wadi chutes per massif cut the profile back to a walkable ramp (the corridors that split Wadi
    Rum's blocks, and the reason a cave exit on a bench is never a trap). ROCK_TAN → tan(70°).
  - **The flood bug**: slope-limited diffusion equalises a whole flank to its limit slope — a
    riser's excess flows into the below-limit bench cells and pushes them to the limit too, so 36
    relax passes melted the steps into a uniform tan(68°) ramp (measured by node-side replica of
    `relax()` on the pre-relax profile). Fix: per-massif bed run fractions sized so every bed stays
    under the relax limit by construction (benches ≈17°, risers ≈67°, skirt ≈62°); diffusion never
    fires inside the rock. Traverses now show alternating −2.2 risers and ~0 benches in the final
    field.
  - **Boulders** (`src/rocks.ts`, new): ~500 angular debris — deformed low-poly spheres exploded to
    flat-shaded facets — on talus rings, benches and sand margins; one Uint16 mesh, one draw call;
    WORLD_SEED-seeded; `replant()` re-seats them after a storm reseed; spatial-hash radial push-out
    in `player.update`/`teleport` so stone is solid but never a trap; mouths stay clear.
  - **Close-up stone** (`src/gl/materials.ts`): the project's first fragment-shader texture — no
    images: highp-guarded value noise, broad weathering + a fine ≈1.5 m octave minus thresholded
    pits, as bump-perturbed normals + albedo mottle + pit darkening + bedding-plane partings;
    per-vertex `aRock` weight (mask × steepness) gates it; view-distance fade (full <50 m, gone
    >150 m) keeps the globe view and far dunes clean. Boulder chunks carry aRock = 1.
  - **Cave mouths**: detection scanned each passage for its *minimum* clearance, so one poke-through
    elsewhere on the spline (chutes dip the surface under buried tubes) rejected the whole passage —
    boot left one mouth instead of two. Now scans for the sample closest to the design clearance,
    plus a fallback that guarantees two mouths ≥25 m apart.
  - **The buried trap**: walking off a tube end flips `inside()` false underground and the wall
    backstop pinned the walker forever (seen in the walk-in trace on the new layout). Escape hatch:
    a grounded walker >2.5 m under the surface outside a cave volume recovers to the surface.
  - **The invisible-boulder bug**: the boulder index buffer wrote every triangle into boulder 0's
    slot (`this.index[t]` instead of `[b·72+t]`), collapsing 11,784 triangles to a degenerate point
    250 m away — draws succeeded (glError 0), vertices were correct, nothing showed. Found by
    bisecting with a known-good sphere through the same mesh+program path. Also: makeSphere's
    (a,c,b) winding is INWARD-seen-from-outside (its doc comment claims otherwise); boulder chunks
    draw with culling off and outward flat normals.
  - Verified headless: push-out stops the walker at r+0.35; reseed proof green with the replant
    (rock + entrances 0.000 m delta, 8/8 dunes moved); worm suite green (chase breach at ~47 m,
    max 20 m/s, rock loom, drift 0.00); walk-in trace; close-wall/bench/talus/margin screenshots;
    zero console errors. Boot generation 310-350 ms (budget 500 ms).
- **Round 7c-6 — spawn at the rock zone's doorstep (2026-12-11; user request, orchestrator).**
  "Make the user spawn only ~10 meters away from the rocks, so they can reach safety quick." The
  worm's kill gate is `rockMaskAt > 0.5`, so the safety line IS the mask-0.5 boundary: `spawnPoint()`
  now binary-searches it on the z=0 row and stands 10 m short of it (measured: mask 0.40 at spawn,
  0.50 at +10 m; the boot log prints "spawn is 10 m from the rock boundary"). The inside camera's
  yaw π/2 faces the massifs from the first frame, and the worm-respawn and mode-switch resets all
  go through the same function. PLAN §3's 150-250 m spawn distance is superseded by this request.
- **Round 7d — the Atreides ornithopter (2026-12-11; user request, orchestrator).**
  "Make a plan to add one of those choppers, the dragonfly ones … auto take-off, basic flight
  controls … placed halfway between the user and the nearest cliff. The user will tap to get in. It
  won't fly out of the ball." Research first (then a question series, then this plan, approved):
  Villeneuve's 'thopter is "muscular … a dragonfly and a helicopter" — an angular chunky hull with
  eight slender fully-articulated wings in two pairs per side, parked with all eight tucked against
  the hull and folded to "beetle stubs" in a dive (Herbert; the practical mockups were 10-13 m,
  11-13 t). DNEG animated the wings in figure-eights like a bird, ~30 beats/s, with motion blur that
  asymmetric-blinks when banking. The sound team (Mangini & Green, Oscar-nominated) built the voice
  from beetle wings + close-mic'd cat purr + a canvas strap in a windstorm + beehive RPM, explicitly
  NOT a helicopter; a Leicester physics paper calculates real hovering needs ~1.78 beats/s and
  ~183 hp per wing (credited anyway; ours is arcade).
  - **Placement** (`src/thopter.ts` `findPad`): the midpoint between the spawn and the nearest CLIFF
    FACE — not the mask-0.5 sand line, which would put an 11 m craft ~5 m from the walker. Rings
    outward from the spawn for the closest steep-slope rock sample; measured 62 m from spawn, 62 m
    from the face, slope 0.07, facing the massifs. The boulder scatter excludes a 12 m pad radius;
    the storm reseed re-seats a grounded craft (`reseat`).
  - **Flight** (user decision: airplane-style, "w pulls upward, s dives"): auto-throttle cruise
    20 m/s, W/S pitch clamped ±41° with auto-level, A/D banked yaw + visual roll, vertical auto
    take-off to 18 m on boarding. The walker freezes while aboard (the reckless timer pauses with
    it); the chase camera rides the craft with a smoothed eye and a snap on board/re-entry.
  - **Solid cliffs in the air** (user decision): on steep ground the craft is pushed back along
    −gradient (press/slide, never flown through, never ridden up); if it ever ends up buried over a
    flat cap/bench (gradient ~0 can't push) it recovers to the surface (round-7c buried-trap
    pattern); a soft floor at gear height stops a gentle skim burying the belly. Verified: 15 s of
    flying into the wall never buries (minAlt +1.0), never inside steep ground.
  - **Land anywhere / tap to exit** (user decisions): a nose-down descent to gear height lands on
    any surface (sand, bench, cap, chute); level flight never lands by surprise. A centred pill
    ("Board the thopter" within 12 m of a parked craft, "Step out" when landed) + an E key; stepping
    out puts the walker 6 m beside the hull.
  - **Safe passenger** (user decision): a `playerAboard()` worm hook makes the worm give up and
    submerge instead of swallowing a boarded craft. Verified: reckless summon while aboard looms,
    never fades.
  - **Wings**: figure-eight (flap/sweep a quarter out of phase, feather twist reversing at the
    stroke ends, fore/aft pairs half a beat apart, rate scaling with airspeed = the read of the
    film's motion blur); the fold factor tucks all eight against the hull parked/landed.
  - **Sound**: the film's organic recipe synthesized in `audio.ts` — flutter (AM noise at the flap
    rate) + purr girth + strap wind (speed-scaled) + engine hum (pitch climbing with speed), under
    a distance-damped master fade with a power-up sweep and a Doppler bend.
  - Bugs hit: the first cliff test flew the craft 42 m under the surface over a flat cap (the
    steep-slope push-back never fires where the gradient is ~0) — fixed by the buried-recovery +
    soft floor; a concise-body arrow leaked `setTargetAtTime`'s fluent return into a `void` slot.
