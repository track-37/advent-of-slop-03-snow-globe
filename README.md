# Snow Globe of Arrakis

Day 3 of [Advent of AI Slop](https://advent-of-slop.quesma.com/day/3/): a snow globe one mile across,
with the Dune desert of Arrakis sealed inside the glass. Tap the glass and the desert answers — a
sandworm surfaces from beneath the dunes, head spraying sand as it barely breaks the surface, or a
sandstorm rolls in and settles into brand-new dunes — or step inside and walk the dunes alone under
a five-minute sky.

- **Globe view** — drag to orbit, wheel to zoom, tap the glass for the 50/50 worm-or-storm.
- **Inside** — desktop: click to look, WASD to walk, Space to jump, Esc/✕ to step back out;
  mobile: twin light-grey joysticks + JUMP. Walk the dunes, climb the rocky hills, find the cave
  mouths (two, on foot both ways), and watch the day cycle from noon through dusk to a starry night.
- **The rock zone** — Wadi-Rum-style massifs: stratified mesas and buttes with near-vertical walls,
  banded benches and cap-rock tops, wadi chutes and talus aprons of angular boulders at their feet,
  and procedural rough stone — pits, weathering and bedding partings — as you get close. The walls
  are solid; the chutes and the cave network are the ways in and out. The spawn stands ten metres
  short of the zone, cliffs in view from the first step.
- **The rules of the desert** — ten seconds of reckless walking summons a sandworm. On the sand it
  swallows you (fade, and you wake back at the spawn). On the rocks it can only loom for ten seconds
  and crawl away. The sandstorm reseeds the dune field under its wall; the hills, the caves and the
  paths never move.

## Sources

None — the entry has no external data, pictures, sounds or fonts. Everything is generated in the
browser at boot:

- terrain, dunes, rock massifs and caves: seeded value-noise fBm / ridged multifractal over a
  369×369 heightfield (`src/terrain.ts`, `src/caves.ts`);
- boulders and talus: deformed low-poly spheres exploded to flat facets, scattered and seated on
  the surface (`src/rocks.ts`); close-up stone detail: procedural GLSL noise, no textures
  (`src/gl/materials.ts`);
- sky, sun/moon discs and the procedural star field: `src/sky.ts`;
- the sandworm's 200 m body: a snake-follow spline swept tube, rebuilt per frame, with a pooled
  point-sprite sand spray at the breaching head and a fading wormsign wake along its path
  (`src/worm.ts`);
- all audio: one synthesised noise buffer plus oscillators (`src/audio.ts`), no samples;
- rendering: hand-rolled WebGL (no three.js), GLSL ES 1.00 (`src/gl/`).

`public/preview.png` is a 1200×630 screenshot of the finished page (headless Chrome, noon phase,
the rock massifs and their wadi chute on the dish), approved by the author before shipping.

## How it was made

Built on 2026-12-11 with **OpenCode** as the agent and **Qwen 4** as the model, over a dozen rounds
(skeleton → dunes → rocks & caves → desktop FPS → mobile sticks → sky → worm → storm → feel & ship →
post-ship fixes, including the sandworm rework that put the worm back under the sand and the rock
rework that gave the rock zone its cliffs and boulders).
Several rounds were delegated to OpenCode subagents and reviewed round-by-round by the orchestrating
session; the living spec is `PLAN.md`, which records every round, decision and bug.

Tokens used by the build session (from the OpenCode session database, as of its final push):
≈10.0M input / ≈129K output / ≈302K reasoning / ≈58.9M cache-read. The post-ship session that
carried the sandworm rework and the rock rework (2026-12-11): ≈3.0M input / ≈120K output /
≈188K reasoning / ≈40.2M cache-read, plus ≈119K / ≈9K / ≈6K / ≈0.9M for the rock-rework
reconnaissance subagent.

## Commands

```sh
pnpm install
pnpm dev      # http://localhost:5173/
pnpm build    # typecheck + build; must pass before every push
```

Published on every push to `main` at
`https://track-37.github.io/advent-of-slop-03-snow-globe/`.