/**
 * Day 3 — Snow Globe of Arrakis. Boot, mode state machine, cameras, input and
 * the frame loop. Round 2: the dish is real — `src/terrain.ts` generates the
 * dune heightfield and its chunks are drawn in both views. Round 3: the east
 * half grows rocky hills (`terrain.ts` mask + ridged relief) with a seeded
 * cave system underneath (`src/caves.ts`); entrance craters are carved into
 * the heightfield and the cave meshes draw in the inside view whenever the
 * eye is near them. Round 4: the desktop first-person controller
 * (`src/player.ts`) — pointer lock, WASD at 2.5 m/s, jump/gravity, slope
 * limits, cave-aware ground and the reckless-walk timer; the inside camera
 * rides the player, and `window.arrakis` exposes the debug handle.
 * Round 5: the mobile twin-stick layer (`src/touch.ts`) — two static light-grey
 * joysticks + jump button on touch devices, landscape lock with an iOS
 * rotate-hint fallback; desktop WASD + pointer lock stay untouched.
 * Round 6: the 5-minute sky (`src/sky.ts`) — one phase clock (300 s cycle,
 * starting at noon) drives a sky dome with sun/moon discs, the night-gated
 * star field, and graded light direction/tint + fog/clear colour for every
 * surface; the clock keeps running in both modes.
 * Round 7: the sandworm (`src/worm.ts`) — a 200 m segmented tube on a
 * snake-follow spline with speed-derived undulation; reckless walking summons
 * a chase (swallow = death → fade → respawn at spawn), a glass tap summons a
 * spectacle; on the rocks the worm can only loom (PLAN §7 decisions 4/5).
 * Round 8: the sandstorm — a glass tap is now a 50/50 coin between the worm
 * and a storm that rolls in from a random azimuth, reseeds the dune field at
 * its peak (`terrain.reseedDunes`, rock side untouched) and clears; the
 * atmosphere grades to dust while it blows (PLAN §5 item 8).
 * Round 7d: the Atreides ornithopter (`src/thopter.ts`) — a dragonfly-winged
 * craft parked at the midpoint between the spawn and the nearest cliff face;
 * board it (tap/pill), it auto-takes-off, and WASD/sticks fly it airplane-style
 * (W pulls up, S dives, A/D bank) under a chase camera while the walker waits.
 */

import './style.css';
import { audio } from './audio';
import { createGL, Mesh, Program, type GL, type MeshAttrib } from './gl/renderer';
import { createCaveProgram, createGlassProgram, createSurfaceProgram, createTerrainProgram } from './gl/materials';
import { add, identity, lookAt, perspective, trs, type Mat4, type Vec3 } from './gl/math';
import { buildCaveMesh, generateCaves, type CaveSystem } from './caves';
import { GlobeScene } from './globe';
import { PlayerController } from './player';
import { BoulderField, setBoulderField } from './rocks';
import { computeSky, DAY_SECONDS, SkyDome, Starfield, type SkyState } from './sky';
import { Terrain, DISH_RADIUS, GLOBE_RADIUS, MASSIFS, rockMaskAt, spawnPoint } from './terrain';
import { findPad, Ornithopter, type ThopterInfo } from './thopter';
import { initTouchControls, isTouchDevice, type TouchControls } from './touch';
import { initUi, type Mode, type Ui } from './ui';
import { Worm, type WormInfo, type WormReason } from './worm';

// Round 9b: 90° vertical FOV (the brief's wider angle). The globe-camera fit
// distance below is re-scaled by the tan ratio so the composition keeps the
// margins measured at the old 50° fit instead of collapsing into a speck.
const FOV = (90 * Math.PI) / 180;
const FIT_RATIO = Math.tan((25 * Math.PI) / 180) / Math.tan(FOV / 2);
// Near/far chosen for depth precision at globe-view distances (~4 km): with
// near=0.1 the depth buffer resolves only ~10 m there and the pedestal's
// coplanar-ish discs z-fight. 0.8/12000 resolves ~1 m.
const NEAR = 0.8;
const FAR = 12000;
const SUBSTEP = 1 / 120;
const EYE_HEIGHT = 1.7;
const FADE_MS = 460;
// Default pitch looks down into the dish: at 16° the near rim wall occludes
// most of the bowl and the dunes barely read through the glass.
const START_PITCH = 0.55;
/** Inside-view fog: dunes fade into the glass-sky haze at ~2.2 km. */
const FOG_NEAR = 250;
const FOG_FAR = 2200;
/** Round 8: the sandstorm timeline — roll-in, peak (the reseed happens at the
 *  roll→peak boundary, hidden under the wall), then clearing. */
const STORM_ROLL = 10;
const STORM_PEAK = 7;
const STORM_CLEAR = 8;
/** Suspended sand: what the haze mixes toward while the storm blows. */
const DUST: Vec3 = [0.78, 0.63, 0.42];

/** Round 8: sandstorm snapshot for the debug handle. */
interface StormInfo {
  state: 'idle' | 'roll' | 'peak' | 'clear';
  /** Roll-in azimuth in radians (the direction the front comes from). */
  az: number;
  /** 0..1 atmosphere intensity, graded from the state machine. */
  intensity: number;
  /** Reseeds performed so far (one per storm). */
  reseeds: number;
}

/**
 * Debug handle for headless tests and later rounds (house-approved, kept):
 * `window.arrakis = { mode, pos(), yaw, pitch, recklessSeconds(), teleport,
 * phase(), setPhase(), worm(), summonWorm(), rockMask() }`.
 * `teleport` places the player on the ground at (x, z) — the cave floor when
 * that column is inside a cave volume, else the terrain surface.
 */
export interface ArrakisDebugHandle {
  readonly mode: Mode;
  readonly yaw: number;
  readonly pitch: number;
  pos(): [number, number, number];
  recklessSeconds(): number;
  teleport(x: number, z: number): void;
  /** Direct yaw set — headless tests turn without pointer-edge clamping. */
  setYaw(y: number): void;
  /** Direct pitch set (round 7: aim at the rearing worm). */
  setPitch(p: number): void;
  /** Day/night phase in [0, 1): 0.5 = noon (sun at zenith), round 6. */
  phase(): number;
  /** Jump the sky clock — headless phase screenshots. */
  setPhase(p: number): void;
  /** Entrance mouths + exit-ramp azimuths (headless walk-in/walk-out tests). */
  entrances(): { x: number; z: number; ax: number; az: number; l: number }[];
  /** Which surface wins at (x, z) for feet at y — headless geometry traces. */
  probe(x: number, z: number, y: number): { terrain: number; native: number; floor: number; inside: boolean };
  /** Round 7: sandworm snapshot — state, head pos, speed, undulation freq,
   *  submersion depth (headless worm tests). */
  worm(): WormInfo;
  /** Round 7: summon the worm headlessly ('reckless' chase / 'tap' spectacle). */
  summonWorm(reason: WormReason): void;
  /** Round 7: rock-zone mask at (x, z) — headless rock-safety tests. */
  rockMask(x: number, z: number): number;
  /** Round 7c: shaded vertex colour at (x, z) — headless strata probes. */
  colorAt(x: number, z: number): [number, number, number];
  /** Round 7c: nearest boulder within `rad` m — headless push-out tests. */
  boulder(x: number, z: number, rad: number): { x: number; z: number; r: number; d: number } | null;
  /** Round 7c: massif centres/radii/heights — headless profile traverses. */
  massifs(): { x: number; z: number; r: number; h: number }[];
  /** Round 7c: boulder mesh draws this frame — headless render checks. */
  boulderDraws(): number;
  /** Round 7c: first boulder mesh verts — headless render checks. */
  boulderPos0(): number[];
  /** Round 8: sandstorm snapshot (state, azimuth, intensity, reseeds). */
  storm(): StormInfo;
  /** Round 8: summon the storm headlessly. */
  summonStorm(): void;
  /** Round 8: run the exact 50/50 glass-tap handler headlessly. */
  glassTap(): void;
  /** Round 7d: ornithopter snapshot (state, pos, speed, attitude, alt). */
  thopter(): ThopterInfo;
  /** Round 7d: board the parked craft headlessly (auto take-off follows). */
  boardThopter(): void;
  /** Round 7d: set the flight axes headlessly (pitch, yaw in [-1, 1]). */
  thopterInput(pitch: number, yaw: number): void;
  /** Round 7d: the parking place (pad + the cliff face it faces). */
  thopterPad(): { x: number; z: number; heading: number; cliffX: number; cliffZ: number };
}

class App {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: GL;
  private readonly ui: Ui;
  private readonly surface: Program;
  private readonly terrainProgram: Program;
  private readonly stars: Starfield;
  /** Round 6: the sky dome (gradient + sun/moon discs) drawn as the backdrop. */
  private readonly skyDome: SkyDome;
  private readonly globe: GlobeScene;
  private readonly terrain: Terrain;
  private readonly caves: CaveSystem;
  private readonly caveMesh: Mesh;
  private readonly caveProgram: Program;
  /** Round 7c: the boulder/talus scatter (solid stone; the walker pushes out). */
  private readonly boulders: BoulderField;
  private readonly bouldersMesh: Mesh;
  /** Round 7d: the Atreides ornithopter (parks between spawn and the cliffs). */
  private readonly thopter: Ornithopter;
  /** Round 7d: chase-camera eye (smoothed) + a snap flag for board/re-entry. */
  private camEye: Vec3 = [0, 0, 0];
  private camSnap = true;
  /** Round 7d: the current board/exit pill label (touched only on change). */
  private pillLabel: string | null = null;
  /** Round 4: the first-person walker (inside mode only). */
  private readonly player: PlayerController;
  /** Round 5: mobile twin-stick layer (inert stub on desktop). */
  private readonly touch: TouchControls;
  /** Round 7: the sandworm (summoned by reckless walking or a glass tap). */
  private readonly worm: Worm;
  /** Round 8: the sandstorm state machine (idle between summons). */
  private storm = { active: false, t: 0, az: 0, phase: 'roll' as 'roll' | 'peak' | 'clear' };
  private stormSeq = 0;
  private stormReseeds = 0;
  /** This frame's storm intensity (0..1) — graded in render(), read by the
   *  fog/wall/overlay and reported through the debug handle. */
  private stormF = 0;
  /** This frame's fog colour (horizon mixed toward dust by storm intensity). */
  private fogCol: Vec3 = [0.8, 0.7, 0.5];
  /** Round 8: the directional haze overlay (globe view sells the roll-in). */
  private readonly hazeEl: HTMLDivElement;
  /** Round 8: the dust wall — one unit quad; the model matrix carries the
   *  1300×460 m size, the azimuth and the front position (inside view). */
  private readonly stormWall: Mesh;
  /** Chunk vertices are already in world space: identity model matrix. */
  private readonly terrainModel: Mat4 = identity();
  /** Round 7c: boulder mesh draws this frame (debug handle readout). */
  private boulderDraws = 0;

  private mode: Mode = 'globe';
  private fading = false;
  private time = 0;
  /** Round 6: the one day/night clock — phase in [0,1), 0.5 = noon. Advances
   *  in the fixed-substep loop, so it runs identically in both modes. */
  private dayPhase = 0.5;
  /** This frame's graded sky state (recomputed at the top of render()). */
  private sky: SkyState = computeSky(0.5);

  // Globe camera: orbit around the globe, driven by drag-look. The inside
  // camera rides the player's own yaw/pitch (round 4).
  private yaw = 0.6;
  private pitch = START_PITCH;
  private orbitDist = 3.0 * GLOBE_RADIUS;

  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  /** Round 7: glass-tap detection — a quick, short pointer gesture in globe
   *  mode counts as a tap on the glass (a drag orbits instead). */
  private downX = 0;
  private downY = 0;
  private downAt = 0;
  /** Pointer lock engaged on the canvas (inside mode only; explicit flag —
   *  handlers never derive state from aria-pressed-style reads). */
  private locked = false;

  private lastFrame = -1;
  private accumulator = 0;
  private dpr = 1;
  /** Round 9: footstep accumulator (metres walked since the last step tick). */
  private stepAcc = 0;
  private lastPx = 0;
  private lastPz = 0;
  /** Round 9: previous worm state, for the emergence roar transition. */
  private prevWorm: WormInfo['state'] = 'idle';

  constructor() {
    const app = document.querySelector<HTMLElement>('#app');
    if (app === null) throw new Error('Missing #app in index.html');
    const canvas = document.createElement('canvas');
    canvas.id = 'scene';
    app.append(canvas);
    this.canvas = canvas;

    const gl = createGL(canvas);
    if (gl === null) throw new Error('WebGL is not available in this browser.');
    this.gl = gl;

    this.surface = createSurfaceProgram(gl);
    this.terrainProgram = createTerrainProgram(gl);
    this.caveProgram = createCaveProgram(gl);
    const glass = createGlassProgram(gl);
    this.stars = new Starfield(gl);
    this.skyDome = new SkyDome(gl);
    this.globe = new GlobeScene(gl, this.surface, glass, GLOBE_RADIUS);

    // Round 8: the haze overlay div — a directional dust gradient whose angle
    // is the storm azimuth and whose opacity is the storm intensity (the globe
    // view sells the roll-in without anything poking through the glass).
    const haze = document.createElement('div');
    haze.id = 'stormHaze';
    app.append(haze);
    this.hazeEl = haze;
    // Round 8: the dust wall — one unit quad (x ∈ [-0.5, 0.5], y ∈ [0, 1]);
    // the model matrix scales it to 1300×460 m, swings it by the azimuth and
    // slides it along the roll direction (inside view only).
    const wallAttrs: MeshAttrib[] = [
      { name: 'aPos', size: 3 },
      { name: 'aNormal', size: 3 },
      { name: 'aColor', size: 3 },
    ];
    this.stormWall = new Mesh(gl, wallAttrs, {
      aPos: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]),
      aNormal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      aColor: new Float32Array([
        0.6, 0.48, 0.32, 0.6, 0.48, 0.32,
        0.82, 0.68, 0.47, 0.82, 0.68, 0.47,
      ]),
    }, new Uint16Array([0, 2, 1, 1, 2, 3]));

    // World generation order (round 3): terrain heights → cave system against
    // the finished surface → carve the entrance depressions → normals/colours
    // → meshes. Total boot generation must stay under ~500 ms (PLAN §5).
    const bootT0 = performance.now();
    this.terrain = new Terrain();
    // Bound wrapper: heightAt reads this.height, and generateCaves calls it
    // as a bare function.
    this.caves = generateCaves((x, z) => this.terrain.heightAt(x, z));
    this.terrain.carveDepressions(this.caves.entrances);
    this.terrain.entranceRamps(this.caves.entrances);
    this.terrain.composeShading();
    this.terrain.mesh(gl);
    this.caveMesh = buildCaveMesh(gl, this.caves);
    // Round 7d: the ornithopter's pad — the midpoint between the spawn and the
    // nearest cliff face (findPad scans for the closest steep rock sample).
    const pad = findPad(this.terrain);
    // Round 7c: angular boulders on the talus, benches and sand margins —
    // excluding the thopter pad so no debris spawns on the parked craft.
    this.boulders = new BoulderField(this.terrain, this.caves.entrances, {
      x: pad.x,
      z: pad.z,
      r: 12,
    });
    this.bouldersMesh = this.boulders.mesh(gl);
    setBoulderField(this.boulders);
    this.thopter = new Ornithopter(gl, this.terrain, pad);
    // Round 4: the walker reads the finished terrain + cave queries. Round 7
    // wires the reckless hook to the worm (silent stub until now, by design).
    this.player = new PlayerController(this.terrain, this.caves, () => this.worm.summon('reckless'));
    // Round 7: the sandworm — terrain program for its tube mesh (aPos /
    // aNormal / aColor + graded tint + fog), world queries from the finished
    // heightfield, and the player/mode hooks for chase + threat resolution.
    this.worm = new Worm(gl, this.terrainProgram, this.terrain, {
      playerPos: () => this.player.pos,
      mode: () => this.mode,
      onSwallow: () => {
        // PLAN §7 flagged assumption (death handling): fade to black (~0.8 s),
        // wake back at the spawn point; the worm submerges and despawns itself.
        this.ui.fade(true, 800);
        window.setTimeout(() => {
          this.player.reset();
          this.ui.fade(false, 450);
        }, 850);
      },
      // Round 7d: aboard the ornithopter the walker is safe (user decision).
      playerAboard: () => this.thopter.state !== 'parked',
    });
    const bootMs = performance.now() - bootT0;
    console.info(
      `[terrain] dish generated in ${this.terrain.stats.genMs.toFixed(1)} ms ` +
      `(relief ${this.terrain.stats.maxRelief.toFixed(1)} m, ` +
      `max slope ${this.terrain.stats.maxSlope.toFixed(2)})`,
    );
    console.info(
      `[caves] ${this.caves.chambers.length} chambers, ${this.caves.passages.length} passages, ` +
      `${this.caves.entrances.length} entrances in ${this.caves.genMs.toFixed(1)} ms`,
    );
    console.info(`[world] boot generation ${bootMs.toFixed(1)} ms`);
    console.info(`[world] ${this.boulders.count} boulders scattered (talus, scree, margins)`);
    // Spawn → rock-boundary distance along the spawn row (PLAN §3: 150-250 m).
    {
      const [sx, sz] = spawnPoint();
      let lo = sx;
      let hi = DISH_RADIUS;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (rockMaskAt(mid, sz) > 0.5) hi = mid;
        else lo = mid;
      }
      console.info(`[world] spawn is ${(hi - sx).toFixed(0)} m from the rock boundary`);
    }
    // Round 7d: the thopter's parking place (midpoint spawn → nearest cliff).
    {
      const dSpawn = Math.hypot(pad.x - spawnPoint()[0], pad.z - spawnPoint()[1]);
      const dCliff = Math.hypot(pad.cliffX - pad.x, pad.cliffZ - pad.z);
      console.info(
        `[thopter] pad at (${pad.x.toFixed(0)}, ${pad.z.toFixed(0)}): ` +
        `${dSpawn.toFixed(0)} m from spawn, ${dCliff.toFixed(0)} m from the nearest cliff face`,
      );
    }

    this.ui = initUi({
      onStepInside: () => this.switchMode('inside'),
      onBack: () => this.switchMode('globe'),
      // Round 9b: the globe buttons bypass the tap coin and call directly.
      onCallWorm: () => this.worm.summon('tap'),
      onCallStorm: () => this.summonStorm(),
      // Round 7d: the pill boards a parked craft / steps out of a landed one.
      onPill: () => {
        const st = this.thopter.state;
        if (st === 'parked') this.boardThopter();
        else if (st === 'landed') this.disembarkThopter();
      },
    });
    this.ui.setMode('globe');

    // Round 5: the twin-stick layer feeds the same player hooks the keyboard
    // uses — setStick/look/jump. On desktop this is an inert stub (no DOM,
    // no listeners), so pointer lock and WASD stay exactly as they were.
    this.touch = initTouchControls({
      onMove: (x, y) => {
        // Round 7d: the left stick flies the craft while aboard (up = pull
        // up, right = bank right); on foot it walks the walker, as always.
        if (this.thopter.state !== 'parked') this.thopter.setStick(x, y);
        else this.player.setStick(x, y);
      },
      onLook: (dx, dy) => {
        if (this.thopter.state === 'parked') this.player.look(dx, dy);
        // Chunk 2: the right stick orbits the chase camera while aboard.
      },
      onJump: () => {
        if (this.thopter.state === 'parked') this.player.jump();
      },
    });

    this.bindInput();
    this.bindResize();
    this.resize();

    // Debug handle (house-approved, kept): headless play-tests drive the
    // walker through it, and the worm/storm rounds will reuse teleport().
    const self = this;
    const handle: ArrakisDebugHandle = {
      get mode(): Mode {
        return self.mode;
      },
      get yaw(): number {
        return self.player.yaw;
      },
      get pitch(): number {
        return self.player.pitch;
      },
      pos: (): [number, number, number] => [...self.player.pos],
      recklessSeconds: (): number => self.player.recklessSeconds(),
      teleport: (x: number, z: number): void => self.player.teleport(x, z),
      setYaw: (y: number): void => {
        self.player.yaw = y;
      },
      setPitch: (p: number): void => {
        self.player.pitch = p;
      },
      phase: (): number => self.dayPhase,
      setPhase: (p: number): void => {
        // Wrap into [0,1) so tests can jump anywhere on the cycle.
        self.dayPhase = ((p % 1) + 1) % 1;
      },
      entrances: (): { x: number; z: number; ax: number; az: number; l: number }[] =>
        self.caves.entrances.map((e) => ({ x: e.x, z: e.z, ax: e.rampAx, az: e.rampAz, l: e.rampL })),
      probe: (x: number, z: number, y: number) => ({
        terrain: self.terrain.heightAt(x, z),
        native: self.caves.nativeFloorAt(x, z),
        floor: self.caves.floorAt(x, z),
        inside: self.caves.inside(x, y + 1, z),
      }),
      worm: (): WormInfo => self.worm.info(),
      summonWorm: (reason: WormReason): void => self.worm.summon(reason),
      rockMask: (x: number, z: number): number => rockMaskAt(x, z),
      colorAt: (x: number, z: number): [number, number, number] => this.terrain.colorAt(x, z),
      boulder: (x: number, z: number, rad: number) => this.boulders.nearest(x, z, rad),
      massifs: () => MASSIFS.map((m) => ({ x: m.x, z: m.z, r: m.r, h: m.h })),
      boulderDraws: () => this.boulderDraws,
      boulderPos0: () => this.boulders.debugPos(),
      storm: (): StormInfo => ({
        state: self.storm.active ? self.storm.phase : 'idle',
        az: self.storm.az,
        intensity: self.stormF,
        reseeds: self.stormReseeds,
      }),
      summonStorm: (): void => self.summonStorm(),
      glassTap: (): void => self.glassTap(),
      thopter: (): ThopterInfo => self.thopter.info(),
      boardThopter: (): void => self.boardThopter(),
      thopterInput: (pitch: number, yaw: number): void => self.thopter.setInput(pitch, yaw),
      thopterPad: () => {
        const p = self.thopter.padInfo();
        return { x: p.x, z: p.z, heading: p.heading, cliffX: p.cliffX, cliffZ: p.cliffZ };
      },
    };
    (window as unknown as { arrakis?: ArrakisDebugHandle }).arrakis = handle;

    requestAnimationFrame(this.frame);
  }

  // --- round 7d: the ornithopter ------------------------------------------

  /**
   * Board the parked craft: the walker freezes (the reckless timer pauses
   * with it), the chase camera snaps in, and the craft runs its vertical auto
   * take-off. Chunk 2 adds the pill/tap UI; the debug handle drives this now.
   */
  private boardThopter(): void {
    if (this.thopter.state !== 'parked' || this.fading) return;
    this.thopter.board();
    this.player.clearKeys();
    this.touch.clear();
    this.camSnap = true;
    this.ui.toast('W pulls up, S dives — A/D bank. Land anywhere; step out when rested.');
  }

  /** Step out of a landed craft: the walker appears on the ground beside it. */
  private disembarkThopter(): void {
    if (this.thopter.state !== 'landed') return;
    const t = this.thopter;
    // Right of the craft = (cos h, 0, sin h); stand 6 m off the hull.
    const rx = Math.cos(t.heading) * 6;
    const rz = Math.sin(t.heading) * 6;
    t.disembark();
    this.player.teleport(t.pos[0] + rx, t.pos[2] + rz);
    this.player.yaw = t.heading;
    this.player.pitch = 0.1;
    this.camSnap = true;
    this.ui.toast('The thopter waits where it landed.');
  }

  /** Round 7d: show the board/exit pill only when it is actionable. */
  private updatePill(): void {
    let label: string | null = null;
    if (this.mode === 'inside' && !this.fading) {
      const st = this.thopter.state;
      if (st === 'parked') {
        if (this.thopter.nearXZ(this.player.pos[0], this.player.pos[2]) < 12) {
          label = 'Board the thopter';
        }
      } else if (st === 'landed') {
        // Round 7d: the desktop mouse is tied up in the flight keys, so the
        // pill names the E shortcut too.
        label = 'Step out (E)';
      }
    }
    if (label !== this.pillLabel) {
      this.pillLabel = label;
      this.ui.setPill(label);
    }
  }

  // --- mode switching -----------------------------------------------------

  private switchMode(next: Mode): void {
    if (this.fading || next === this.mode) return;
    this.fading = true;
    // Round 5 house rule: no stuck stick the moment the mode starts changing
    // (covers the X button, Esc and the pointer-lock release path alike).
    this.touch.clear();
    // Round 7d house rule: no stuck flight axes either (and a craft already
    // airborne keeps flying unmanned while the visitor watches through glass).
    this.thopter.clearInput();
    // Leaving the inside view: give the pointer back (the browser fired the
    // lock release for Esc; this covers the X button / programmatic exit).
    if (next === 'globe' && document.pointerLockElement === this.canvas) {
      document.exitPointerLock();
    }
    this.ui.fade(true);
    window.setTimeout(() => {
      this.mode = next;
      this.ui.setMode(next);
      this.touch.setMode(next);
      if (next === 'inside') {
        // Round 7d: re-entering while aboard keeps the pilot aboard (the craft
        // kept flying); only a grounded visit resets the walker to the spawn.
        if (this.thopter.state === 'parked') {
          // PLAN §3: spawn in the desert facing the rocky hills, so the caves
          // are reachable on foot.
          this.player.reset();
        }
        this.camSnap = this.thopter.state !== 'parked';
        if (this.thopter.state !== 'parked') {
          // Round 7d: re-entered mid-flight — the craft is still yours.
          this.ui.toast(
            isTouchDevice()
              ? 'Left stick flies, right stick looks. ✕ steps back out.'
              : 'You are still aboard — W/S pitch, A/D bank. Esc steps back out.',
          );
        } else {
          this.ui.toast(
            isTouchDevice()
              ? 'Left stick walks, right stick looks — tap JUMP to hop. ✕ steps back out.'
              : 'Click the canvas to look around — WASD to walk, Space to jump, Esc to step back out.',
          );
        }
      }
      this.ui.fade(false);
      this.fading = false;
    }, FADE_MS);
  }

  // --- frame loop ----------------------------------------------------------

  private frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    if (this.lastFrame < 0) this.lastFrame = now;
    const dt = Math.min(Math.max((now - this.lastFrame) / 1000, 0), 0.1);
    this.lastFrame = now;
    this.accumulator += dt;
    while (this.accumulator >= SUBSTEP) {
      this.step(SUBSTEP);
      this.accumulator -= SUBSTEP;
    }
    this.render();
  };

  private step(dt: number): void {
    this.time += dt;
    // Round 6: the day/night clock — one phase for the whole world, advancing
    // in the fixed-substep loop so it runs at the same rate in both modes
    // (PLAN §7 decision 8: the clock always runs; globe view shows interior
    // time through the glass).
    this.dayPhase = (this.dayPhase + dt / DAY_SECONDS) % 1;
    if (this.mode === 'globe' && !this.dragging) {
      this.yaw += 0.045 * dt;
    }
    if (this.mode === 'inside' && this.thopter.state === 'parked') {
      // Fixed 120 Hz substeps: the walker integrates at the same rate. While
      // aboard (round 7d) the walker is frozen — the reckless timer pauses
      // with it — and the craft takes the substep instead.
      this.player.update(dt);
    }
    // Round 7d: the craft simulates in both modes (an airborne thopter keeps
    // flying while the visitor watches through the glass), like the worm.
    if (this.thopter.state !== 'parked') {
      this.thopter.update(dt);
    }
    // Round 7: the worm simulates in both modes (a tap-summoned spectacle runs
    // while the visitor watches through the glass).
    this.worm.update(dt);
    // Round 8: the storm state machine runs in both modes too.
    this.stepStorm(dt);
  }

  // --- round 8: the sandstorm ----------------------------------------------

  private stepStorm(dt: number): void {
    const st = this.storm;
    if (!st.active) return;
    st.t += dt;
    if (st.phase === 'roll') {
      if (st.t < STORM_ROLL) return;
      st.phase = 'peak';
      st.t = 0;
      // The reseed happens at the roll→peak boundary, under the wall: by the
      // time the haze thins, the dunes are already somewhere new. The rock
      // side (hills, caves, ramps) is seed-independent and stays put.
      this.stormSeq++;
      this.stormReseeds++;
      this.terrain.reseedDunes(20261210 + this.stormSeq * 1013);
      // Round 7c: the boulder field is seed-independent; re-seat it on the
      // regenerated surface so nothing floats or buries itself.
      this.boulders.replant(this.terrain);
      // Round 7d: a grounded thopter re-seats on the new surface too (an
      // airborne one is already above the dunes and keeps flying).
      this.thopter.reseat();
      if (this.mode === 'inside') {
        // Ride the new surface instead of popping: re-plant the feet at the
        // same (x, z) on the regenerated field.
        const p = this.player.pos;
        this.player.teleport(p[0], p[2]);
      }
      this.ui.toast('The storm settles — the dunes are already shifting.');
    } else if (st.phase === 'peak') {
      if (st.t >= STORM_PEAK) {
        st.phase = 'clear';
        st.t = 0;
      }
    } else if (st.t >= STORM_CLEAR) {
      st.active = false;
    }
  }

  /** 0..1 atmosphere intensity for this frame's storm phase. */
  private stormIntensity(): number {
    const st = this.storm;
    if (!st.active) return 0;
    const ease = (t: number, d: number): number => {
      const u = Math.min(1, t / d);
      return u * u * (3 - 2 * u);
    };
    if (st.phase === 'roll') return ease(st.t, STORM_ROLL);
    if (st.phase === 'peak') return 1;
    return 1 - ease(st.t, STORM_CLEAR);
  }

  /** Where the dust front sits along the roll direction (metres). */
  private stormFront(): number {
    const st = this.storm;
    if (st.phase === 'roll') return -800 + 700 * (st.t / STORM_ROLL);
    if (st.phase === 'peak') return -100 + 400 * (st.t / STORM_PEAK);
    return 300 + 600 * (st.t / STORM_CLEAR);
  }

  /** Round 8: the storm — rolls in from a random azimuth. */
  private summonStorm(): void {
    if (this.storm.active) return;
    this.storm = { active: true, t: 0, az: Math.random() * Math.PI * 2, phase: 'roll' };
    this.ui.toast('A sandstorm rolls in from the horizon.');
  }

  /** Round 8: the 50/50 glass tap — worm spectacle or sandstorm. */
  private glassTap(): void {
    if (Math.random() < 0.5) this.worm.summon('tap');
    else this.summonStorm();
  }

  // --- cameras --------------------------------------------------------------

  private globeCamera(): { view: Mat4; eye: Vec3 } {
    // Target sits at the centre of the whole snow globe (sphere top +1.0R,
    // pedestal base -1.8R), so neither end gets cut.
    const target: Vec3 = [0, -0.4 * GLOBE_RADIUS, 0];
    // Fit floor: the sphere+pedestal composition is ~2.8R tall, but the
    // pedestal sits well below the view axis, so perspective pushes it down
    // faster than linear maths suggests — measured 4.75R for comfortable
    // margins at 16:9. Portrait viewports are width-limited, so push back
    // until the globe fits across.
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const fitDist =
      Math.max(4.75 * GLOBE_RADIUS, (2.5 * GLOBE_RADIUS) / Math.min(aspect, 1)) * FIT_RATIO;
    const dist = Math.max(this.orbitDist, fitDist);
    const cp = Math.cos(this.pitch);
    const eye: Vec3 = [
      target[0] + dist * cp * Math.sin(this.yaw),
      target[1] + dist * Math.sin(this.pitch),
      target[2] + dist * cp * Math.cos(this.yaw),
    ];
    return { view: lookAt(eye, target, [0, 1, 0]), eye };
  }

  private insideCamera(): { view: Mat4; eye: Vec3 } {
    // The eye rides the player (round 4): feet position + eye height, yaw
    // and pitch straight from the controller. Spawn faces the hills (+x).
    const p = this.player.pos;
    const eye: Vec3 = [p[0], p[1] + EYE_HEIGHT, p[2]];
    const cp = Math.cos(this.player.pitch);
    const forward: Vec3 = [
      Math.sin(this.player.yaw) * cp,
      Math.sin(this.player.pitch),
      -Math.cos(this.player.yaw) * cp,
    ];
    return { view: lookAt(eye, add(eye, forward), [0, 1, 0]), eye };
  }

  /**
   * Round 7d: the chase camera while aboard — behind and above the craft,
   * looking past the nose. The eye eases toward its target so take-off and
   * hard banks read as one smooth move; `camSnap` jumps straight there
   * (boarding, mode re-entry, stepping out).
   */
  private thopterCamera(): { view: Mat4; eye: Vec3 } {
    const t = this.thopter;
    const cp = Math.cos(t.pitch);
    const f: Vec3 = [Math.sin(t.heading) * cp, Math.sin(t.pitch), -Math.cos(t.heading) * cp];
    const desired: Vec3 = [t.pos[0] - f[0] * 17, t.pos[1] + 6, t.pos[2] - f[2] * 17];
    if (this.camSnap) {
      this.camEye = desired;
      this.camSnap = false;
    } else {
      const k = 0.16;
      this.camEye = [
        this.camEye[0] + (desired[0] - this.camEye[0]) * k,
        this.camEye[1] + (desired[1] - this.camEye[1]) * k,
        this.camEye[2] + (desired[2] - this.camEye[2]) * k,
      ];
    }
    const target: Vec3 = [t.pos[0] + f[0] * 12, t.pos[1] + f[1] * 12 + 1.5, t.pos[2] + f[2] * 12];
    return { view: lookAt(this.camEye, target, [0, 1, 0]), eye: this.camEye };
  }

  // --- rendering ------------------------------------------------------------

  private render(): void {
    const gl = this.gl;
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const proj = perspective(FOV, aspect, NEAR, FAR);
    // Round 7d: aboard (takeoff/flying/landed) the chase camera rides the
    // craft; on foot the inside camera rides the walker, as it always has.
    const { view, eye } =
      this.mode === 'globe'
        ? this.globeCamera()
        : this.thopter.state === 'parked'
          ? this.insideCamera()
          : this.thopterCamera();

    // Round 6: grade the sky for this frame's phase. The horizon colour is
    // the clear colour AND the fog colour, so the dune horizon melts into the
    // sky and the globe view's backdrop matches the interior time.
    this.sky = computeSky(this.dayPhase);
    const sky = this.sky;
    // Round 8: the storm grades the whole atmosphere — clear colour, fog and
    // the haze overlay all mix toward suspended dust with the intensity.
    this.stormF = this.stormIntensity();
    const s = this.stormF;
    const horizon: Vec3 = [
      sky.horizon[0] + (DUST[0] - sky.horizon[0]) * 0.85 * s,
      sky.horizon[1] + (DUST[1] - sky.horizon[1]) * 0.85 * s,
      sky.horizon[2] + (DUST[2] - sky.horizon[2]) * 0.85 * s,
    ];
    this.fogCol = horizon;
    this.hazeEl.style.opacity = s.toFixed(3);
    if (s > 0.01) {
      const deg = Math.round((this.storm.az * 180) / Math.PI + 90);
      this.hazeEl.style.background =
        `linear-gradient(${deg}deg, rgba(206,168,116,0.92), rgba(206,168,116,0.5) 42%, rgba(206,168,116,0) 78%)`;
    }
    // Round 9: the audio feel layer — wind/howl/rumble levels, footsteps by
    // distance walked, and the roar on the worm's emergence transition.
    const wi = this.worm.info();
    let prox = 0;
    if (this.mode === 'inside' && wi.state !== 'idle' && wi.depth < 0.6) {
      const d = Math.hypot(wi.pos[0] - this.player.pos[0], wi.pos[2] - this.player.pos[2]);
      prox = Math.max(0, 1 - d / 250);
    }
    audio.setLevels({ storm: this.stormF, inside: this.mode === 'inside', worm: prox });
    if (this.mode === 'inside') {
      const p = this.player.pos;
      this.stepAcc += Math.hypot(p[0] - this.lastPx, p[2] - this.lastPz);
      this.lastPx = p[0];
      this.lastPz = p[2];
      if (this.stepAcc > 0.8) {
        this.stepAcc = 0;
        audio.step();
      }
    }
    if (wi.state !== 'idle' && this.prevWorm === 'idle') audio.roar();
    this.prevWorm = wi.state;
    // Round 7d: the ornithopter voice — distance-damped flutter/purr/strap/
    // engine while aboard, with a closing-on-the-listener Doppler bend.
    {
      const info = this.thopter.info();
      const aboard = this.thopter.state !== 'parked';
      const cp = Math.cos(info.pitch);
      const fwd: Vec3 = [
        Math.sin(info.heading) * cp,
        Math.sin(info.pitch),
        -Math.cos(info.heading) * cp,
      ];
      const dx = eye[0] - info.pos[0];
      const dy = eye[1] - info.pos[1];
      const dz = eye[2] - info.pos[2];
      const tl = Math.hypot(dx, dy, dz) || 1;
      const doppler = (dx * fwd[0] + dy * fwd[1] + dz * fwd[2]) / tl;
      const flapHz = (7 + info.speed * 0.35) / (2 * Math.PI);
      audio.thopter(aboard, tl, info.speed, flapHz, doppler);
    }

    gl.clearColor(horizon[0], horizon[1], horizon[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    // Sky dome first — the backdrop layer (depth mask off, front faces
    // culled): everything below draws over it, in both views.
    this.skyDome.draw(proj, view, sky);

    // Stars after the dome (the dome would bury them otherwise): no depth,
    // additive, night-gated — never drawn while the sun is up.
    if (sky.nightF > 0.01) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      this.stars.draw(proj, view, this.dpr, this.time, sky.nightF);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    if (this.mode === 'globe') {
      // Dunes opaque first, then the worm (seen through the glass), then
      // pedestal + glass two-pass. The worm's drawn radius is min-pixel-
      // inflated at this ~3.8 km camera distance (see worm.ts). Round 8: a
      // storm closes the fog in on the dish; the directional haze overlay
      // (above) sells the roll-in from the random azimuth.
      const fogFar = s > 0.01 ? 9000 - 4800 * s : 0;
      this.drawTerrain(proj, view, eye, s > 0.01 ? 2400 : 0, fogFar);
      this.drawBoulders(proj, view, eye, s > 0.01 ? 2400 : 0, fogFar);
      // Globe view: inflate to 8 device px — at ~3.8 km a true-scale tube is
      // sub-pixel; fatter read as a potato over the dish, and the cruise lift
      // plus the vertical undulation (worm.ts) make the 8 px rope read as a
      // snake silhouetted against the sky band.
      this.worm.draw(proj, view, eye, sky, s > 0.01 ? 2400 : 0, fogFar, this.canvas.height, FOV, 8 * this.dpr);
      this.globe.draw(proj, view, eye, sky.lightDir, sky.lightTint);
    } else {
      // Round 8: the storm closes the inside fog to ~600 m at full intensity.
      const fogFar = FOG_FAR * (1 - 0.72 * s);
      this.drawTerrain(proj, view, eye, FOG_NEAR, fogFar);
      this.drawBoulders(proj, view, eye, FOG_NEAR, fogFar);
      // Round 7d: the ornithopter (parked on its pad or airborne) under the
      // same graded light and fog; nine draw calls, culling off.
      this.thopter.draw(
        gl, this.terrainProgram, proj, view, eye,
        sky.lightTint, sky.lightDir, this.fogCol, FOG_NEAR, fogFar,
      );
      // Round 7: the worm draws over the dunes with the same graded light and
      // fog; submerged parts are hidden by the terrain's depth write.
      this.worm.draw(proj, view, eye, sky, FOG_NEAR, fogFar, this.canvas.height, FOV, 10 * this.dpr);
      // Round 8: the dust wall sweeps past the walker (inside view only).
      this.drawStormWall(proj, view, eye, FOG_NEAR, fogFar);
      // Cave interiors are drawn only when the eye could actually see them
      // (round-3 spec: "drawn only when relevant"); buried rock hides them
      // from the globe view anyway, so they are skipped there entirely.
      if (this.caves.relevant(eye)) this.drawCaves(proj, view);
    }
    // Round 7d: the board/exit pill tracks the craft state and the walker.
    this.updatePill();
  }

  /** Round 8: the opaque sand-dust wall, swept along the roll azimuth. */
  private drawStormWall(proj: Mat4, view: Mat4, eye: Vec3, fogNear: number, fogFar: number): void {
    if (this.stormF <= 0.02) return;
    const gl = this.gl;
    const p = this.terrainProgram;
    p.use();
    const st = this.storm;
    const front = this.stormFront();
    const model = trs(Math.sin(st.az) * front, -620, Math.cos(st.az) * front, st.az, 1300, 460, 1);
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniformMatrix4fv(p.uniform('uModel'), false, model);
    const sky = this.sky;
    gl.uniform3f(p.uniform('uColor'), sky.lightTint[0], sky.lightTint[1], sky.lightTint[2]);
    gl.uniform3f(p.uniform('uLightDir'), sky.lightDir[0], sky.lightDir[1], sky.lightDir[2]);
    gl.uniform3f(p.uniform('uCamPos'), eye[0], eye[1], eye[2]);
    gl.uniform3f(p.uniform('uFogColor'), this.fogCol[0], this.fogCol[1], this.fogCol[2]);
    gl.uniform1f(p.uniform('uFogNear'), fogNear);
    gl.uniform1f(p.uniform('uFogFar'), fogFar);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.stormWall.draw(p);
    gl.enable(gl.CULL_FACE);
  }

  /** The cave system mesh (inward-facing tubes + chambers) with the dim
   *  cave material: ambient ≈ 0.15 + diffuse, depth darkening pre-baked in
   *  the vertex colours (PLAN §7: dim but navigable). */
  private drawCaves(proj: Mat4, view: Mat4): void {
    const gl = this.gl;
    const p = this.caveProgram;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniformMatrix4fv(p.uniform('uModel'), false, this.terrainModel);
    // Round 6: graded tint (half-strength, so caves stay "dim but navigable"
    // at night) and the sun/moon light direction — existing uniforms only.
    const tint = this.sky.caveTint;
    gl.uniform3f(p.uniform('uColor'), tint[0], tint[1], tint[2]);
    const l = this.sky.lightDir;
    gl.uniform3f(p.uniform('uLightDir'), l[0], l[1], l[2]);
    // Inward-facing geometry; culling off keeps it visible from any side
    // (the depth buffer still hides it inside solid rock).
    gl.disable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.caveMesh.draw(p);
    gl.enable(gl.CULL_FACE);
  }

  /** The 16 dune chunks with the vertex-coloured surface program. */
  private drawTerrain(proj: Mat4, view: Mat4, eye: Vec3, fogNear: number, fogFar: number): void {
    const gl = this.gl;
    const p = this.terrainProgram;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniformMatrix4fv(p.uniform('uModel'), false, this.terrainModel);
    // Round 6: vertex colours still carry the sand; uColor is now the graded
    // day/night tint (neutral-warm by day, orange-dim at dusk, cool-dim at
    // night — the ambient floor drops with it), and the fog takes the horizon
    // colour so distant dunes melt into the sky. Existing uniforms only.
    const sky = this.sky;
    gl.uniform3f(p.uniform('uColor'), sky.lightTint[0], sky.lightTint[1], sky.lightTint[2]);
    gl.uniform3f(p.uniform('uLightDir'), sky.lightDir[0], sky.lightDir[1], sky.lightDir[2]);
    gl.uniform3f(p.uniform('uCamPos'), eye[0], eye[1], eye[2]);
    // Round 8: the fog colour is the storm-graded horizon (dust-mixed).
    gl.uniform3f(p.uniform('uFogColor'), this.fogCol[0], this.fogCol[1], this.fogCol[2]);
    gl.uniform1f(p.uniform('uFogNear'), fogNear);
    gl.uniform1f(p.uniform('uFogFar'), fogFar);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    for (const chunk of this.terrain.chunks) chunk.draw(p);
  }

  /** Round 7c: the boulder scatter with the terrain program — same graded
   *  light and fog, world-space verts, identity model, one draw call. */
  private drawBoulders(proj: Mat4, view: Mat4, eye: Vec3, fogNear: number, fogFar: number): void {
    const gl = this.gl;
    const p = this.terrainProgram;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniformMatrix4fv(p.uniform('uModel'), false, this.terrainModel);
    const sky = this.sky;
    gl.uniform3f(p.uniform('uColor'), sky.lightTint[0], sky.lightTint[1], sky.lightTint[2]);
    gl.uniform3f(p.uniform('uLightDir'), sky.lightDir[0], sky.lightDir[1], sky.lightDir[2]);
    gl.uniform3f(p.uniform('uCamPos'), eye[0], eye[1], eye[2]);
    gl.uniform3f(p.uniform('uFogColor'), this.fogCol[0], this.fogCol[1], this.fogCol[2]);
    gl.uniform1f(p.uniform('uFogNear'), fogNear);
    gl.uniform1f(p.uniform('uFogFar'), fogFar);
    // Culling off: the boulder chunks are closed convex shells, so depth
    // testing alone is enough and a winding slip can never hide them.
    gl.disable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.bouldersMesh.draw(p);
    this.boulderDraws++;
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  // --- input ------------------------------------------------------------------

  private bindInput(): void {
    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    // Window blur drops held keys — no stuck-W after an alt-tab.
    window.addEventListener('blur', this.onBlur);
    // Locked mouse-look lives on the document: while locked, the canvas gets
    // the events but movementX/Y only make sense globally.
    document.addEventListener('mousemove', this.onLockedMouseMove);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
  }

  private onPointerDown = (e: PointerEvent): void => {
    // Round 9: the first gesture wakes the WebAudio context (house rule).
    audio.wake();
    // Round 5: on touch devices in inside mode the twin-stick layer owns
    // every pointer (sticks + jump button); drag-look and pointer lock stay
    // desktop-only. Globe mode keeps the orbit drag on touch too.
    if (this.touch.isActive()) return;
    // Round 4: inside mode, a canvas click requests pointer lock (globe mode
    // never locks — the orbit drag stays as it was).
    if (this.mode === 'inside' && !this.locked) {
      this.requestLock();
    }
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.downAt = performance.now();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Inactive pointer: dragging still works, capture is a nicety.
    }
  };

  private requestLock(): void {
    try {
      // Chrome returns a promise here; a rejection (e.g. the lock cooldown
      // right after an Esc release) is non-fatal — drag-look still works.
      const result = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (result !== undefined && result !== null && typeof result.catch === 'function') {
        result.catch(() => {
          // Lock unavailable this click; the user can click again.
        });
      }
    } catch {
      // Pointer lock unsupported: drag-look remains.
    }
  }

  private onPointerMove = (e: PointerEvent): void => {
    // While locked, look is driven by movementX/Y on the document handler.
    if (this.locked) return;
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (this.mode === 'inside') {
      this.player.look(dx, dy);
      return;
    }
    this.yaw += dx * 0.005;
    this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch - dy * 0.005));
  };

  private onLockedMouseMove = (e: MouseEvent): void => {
    if (!this.locked) return;
    this.player.look(e.movementX, e.movementY);
  };

  private onPointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    // The browser released the lock while inside (Esc): back to the globe
    // view, matching the Esc key handler. Guarded against the lock we drop
    // ourselves when switching modes (fading) and against re-entry.
    if (this.locked && !locked && this.mode === 'inside' && !this.fading) {
      this.switchMode('globe');
    }
    this.locked = locked;
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.dragging = false;
    // Round 7: a tap (short + short-distance, not a drag) in globe mode is a
    // tap on the glass. Round 8: the tap is now the 50/50 coin between the
    // worm spectacle and the sandstorm (glassTap).
    if (
      this.mode === 'globe' &&
      !this.locked &&
      Math.hypot(e.clientX - this.downX, e.clientY - this.downY) < 10 &&
      performance.now() - this.downAt < 350
    ) {
      this.glassTap();
    }
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Already released or never captured.
    }
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.mode !== 'globe') return;
    e.preventDefault();
    const factor = Math.exp(e.deltaY * 0.0012);
    this.orbitDist = Math.max(1.9 * GLOBE_RADIUS, Math.min(5.5 * GLOBE_RADIUS, this.orbitDist * factor));
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    // Round 9: keyboard is a gesture too — wake the audio context.
    audio.wake();
    // Esc back to the globe (kept from round 1: the browser releases the
    // pointer lock on Esc too, and the lock-change handler covers the case
    // where the keydown itself is swallowed).
    if (e.key === 'Escape' && this.mode === 'inside') {
      this.switchMode('globe');
      return;
    }
    if (this.mode !== 'inside') return;
    // Round 7d: E boards a nearby parked craft / steps out of a landed one.
    if (e.key === 'e' || e.key === 'E') {
      const st = this.thopter.state;
      if (st === 'parked' && this.thopter.nearXZ(this.player.pos[0], this.player.pos[2]) < 12) {
        this.boardThopter();
      } else if (st === 'landed') {
        this.disembarkThopter();
      }
      return;
    }
    // Round 7d: while aboard, WASD/arrows fly the craft (W pulls up, S dives,
    // A/D bank); Space is inert in the air.
    if (this.thopter.state !== 'parked') {
      if (e.key === ' ') {
        e.preventDefault();
        return;
      }
      if (e.key.startsWith('Arrow')) {
        e.preventDefault();
      }
      this.thopter.keyDown(e.key);
      return;
    }
    if (e.key === ' ') {
      // Space = jump; keep the page from scrolling / re-focusing the button.
      e.preventDefault();
      this.player.jump();
      return;
    }
    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
    }
    this.player.keyDown(e.key);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (this.thopter.state !== 'parked') {
      this.thopter.keyUp(e.key);
      return;
    }
    this.player.keyUp(e.key);
  };

  private onBlur = (): void => {
    this.player.clearKeys();
    // Round 5: same house rule for the sticks — no stuck input after alt-tab.
    this.touch.clear();
    // Round 7d: and for the flight axes (no stuck-W after an alt-tab mid-bank).
    this.thopter.clearInput();
  };

  // --- resize -------------------------------------------------------------------

  private bindResize(): void {
    new ResizeObserver(this.resize).observe(this.canvas);
    window.addEventListener('resize', this.resize);
    window.visualViewport?.addEventListener('resize', this.resize);
  }

  private resize = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    this.dpr = dpr;
    this.gl.viewport(0, 0, bw, bh);
  };
}

const showFatal = (err: unknown): void => {
  console.error(err);
  const el = document.createElement('div');
  el.id = 'fatal';
  el.textContent = err instanceof Error ? err.message : String(err);
  document.body.append(el);
};

const boot = (): void => {
  try {
    new App();
  } catch (err) {
    showFatal(err);
  }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}