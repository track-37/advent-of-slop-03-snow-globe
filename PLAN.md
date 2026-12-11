# PLAN — Day 3 · Snow Globe of Arrakis

> Status: **planning** — outline seeded, research pass done (§6); open questions (§7) pending user decisions;
> this file finalizes once the answers land.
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

## 3. World model (proposal — pending decisions in §7)

- Globe radius **804.672 m** (diameter exactly 1 mile). Interior world fits inside that sphere.
- Interior is a **dish of Arrakis** filling the lower part of the sphere: walkable terrain with dunes on one
  half and rocky hills + cave mouths on the other; glass curves up and away at the rim, so from inside you see
  dunes below and a glass sky above with sun/moon/stars behind it.
- Spawn: desert side, a few hundred metres from the rock boundary, facing the hills.
- [ ] Decide: dish size/shape, how the rim meets the glass, whether the world edge is visible or fogged out.

## 4. Architecture sketch (draft)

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
| `src/worm.ts` | sandworm: body spline + animation, emergence/submersion, movement model, summon rules |
| `src/storm.ts` | sandstorm: particles, wind force, visibility falloff |
| `src/globe.ts` | glass sphere rendering, tap raycast → worm/storm event |
| `src/audio.ts` | WebAudio synthesis: wind bed, footsteps, worm rumble/roar, storm |
| `src/ui.ts` | DOM toolbar, joysticks, X/back button, toasts |

Rendering: hand-rolled WebGL (no deps), one scene, two cameras. **Decision pending:** hand-rolled WebGL vs
three.js vs a canvas-2D raycaster — see §7.

## 5. Round plan (draft — refined after the questions are answered)

1. **Skeleton** — `index.html` rewrite, canvas boot, mode switch, placeholder globe on a starfield.
2. **Terrain I** — noise stack + dune heightfield, meshing, flat-shaded sand; visible from outside the glass.
3. **Terrain II** — rocky-hills region + procedural caves with entrances.
4. **Player I** — desktop FPS: pointer lock, WASD, mouse look, jump, heightfield collision.
5. **Player II** — mobile: twin light-grey joysticks, jump button, landscape lock, touch routing.
6. **Sky** — exact 5-min day/night cycle; sun, moon, stars; lighting that matches.
7. **Worm** — movement model, body animation, glass-tap summon, reckless-run summon (10 s rule), chase/escape rules.
8. **Storm** — particle storm + wind + visibility; glass-tap summon.
9. **Feel & polish** — audio, globe↔inside transitions, UI, `preview.png`, README, submission.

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
- Cave shading darkens with depth-from-entrance; optional faint crystal glows as wayfinding (§6.4).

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

### 6.4 Free-roam design (no combat, one person)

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

### 6.5 Rendering options (decision pending — §7 Q1)

- **Hand-rolled WebGL** (recommended): one scene graph, two cameras; heightfield chunks, tube caves, sprite
  particles, glass sphere with fresnel. ~2–2.5k lines of engine + game code, zero deps, matches the house style
  of days 1–2; a few hundred k triangles is nothing for phone GPUs.
- **three.js**: the repo contract explicitly allows libraries; fastest route, proven FPS/touch patterns to
  borrow; costs a ~600 KB dependency and departs from the zero-dep pattern.
- **Canvas-2D raycaster**: retro charm, but real dune relief, 3D caves and a 200 m worm are painful there;
  not recommended for this brief.

## 7. Open questions (draft — to be answered, then this plan finalizes)

1. **Rendering stack** — hand-rolled WebGL (rec) / three.js / canvas-2D raycaster.
2. **Dish shape** — terrain fills the lower sphere as a bowl under a glass dome (rec) / wider flat disc / other.
3. **Legs** — one brisk-walk speed ~2.5 m/s, no sprint (rec) / walk + sprint. Reckless timer resets after 1 s
   of no movement input; looking around never resets it.
4. **Worm scale & speed model** — proposed: ~200 m long, ~15 m girth; cruise 15 m/s, burst 30 m/s, acceleration
   4 m/s²; body undulation frequency derived from speed (kinematics computed, not tweened) — confirm or adjust.
5. **Worm threat** — caught = swallowed, fade-out, respawn at spawn, worm wanders off (rec) / pure spectacle /
   death ends the walk (back outside). Do caves shelter you from it? (rec: yes)
6. **Tapping the glass** — 50/50 worm/storm, event anchored at the tapped point — the worm surfaces under your
   tap, the storm starts there (rec) / 50/50 at a random spot / weighted odds.
7. **Gravity & jump** — Earth-like 9.8 m/s², ~0.5 m hop (rec) / floaty low gravity.
8. **Clock** — start exploring ~08:00; 300 s full cycle; clock keeps running in globe view; night = stars, moon
   and dim light, no rule changes (rec) / start at noon / night changes worm behaviour.
9. **What fills the world** — sparse natural landmarks (arches, spires, bones, worm-sign circles) + caves dim
   but navigable, optional faint crystal glow, no inventory (rec) / pitch-dark caves needing a found light /
   total emptiness.

Defaults assumed unless vetoed: sandstorm = ~60 s visibility + wind event, no damage, visible from outside as
swirling sand; audio = WebAudio synthesis (wind bed, footsteps, worm rumble, storm howl) with a mute toggle;
no minimap/markers; 60 fps target on a mid-range phone; `preview.png` + README at the end; the day-3 door
opened 3 Dec, so this ships as a late entry (allowed and listed).
