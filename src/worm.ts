/**
 * Round 7b — the sandworm (rework of round 7; PLAN.md §5 item 7, §7 decisions
 * 4 and 5).
 *
 * A ~200 m segmented tube swept along a spline: the head moves on a computed
 * path (cruise 10 m/s, burst 20 m/s, accel 4 m/s² — decision 4: kinematics
 * integrated per substep, nothing tweened) and the trailing segments chase the
 * head's recorded path history (classic snake follow), so the whole body
 * undulates. The tube mesh (26 rings × 12 radial = 312 verts + 2 cap centres)
 * is rebuilt every frame into dynamic GL buffers.
 *
 * Behaviour (user bug report 2026-12-11: the round-7 worm "flies through the
 * air, travels a little too fast, and its wave-like motion is greatly
 * exaggerated"): the worm lives UNDER the sand, the way DNEG animated it for
 * Dune: Part Two (~90% of the mass underground) and the way the films'
 * wormsign reads. The body rides SUBMERGED_DROP·R below the surface (hidden by
 * the terrain depth buffer) and only the head region — the first BREACH_LEN
 * metres — pierces the surface, "barely surfacing" while it sprays sand. It
 * breaches in exactly two situations (user decision 2026-12-11): the reckless
 * chase once it is targeting the player and within BREACH_DIST, and the
 * glass-tap / "Call Sandworm" spectacle; otherwise it stays buried. The 450 m
 * cruise lift and the vertical sine wave that made it fly are gone.
 *
 * Undulation — the formula (computed, not tweened):
 *   ring offset(s, t) = A(s) · sin(k·s − phase(t))
 *   A(s)  = 0.35·R · (0.55 + 0.45·s/L)   — lateral only, tied to body radius
 *   k     = 2π / 42 m                    — ≈5 waves along the 200 m body
 *   phase += k · c · dt  with c = 1.6·v_head
 * The amplitude is NOT scaled by the min-pixel render inflation (that was the
 * globe-view zigzag); the wave is subtle and mostly hidden by the sand.
 *
 * Surface effects: a pooled point-sprite sand spray spawns at the head while
 * it is near the surface (plus bursts on breach/dive/swallow), and a
 * "wormsign" wake — a fading dark ribbon of disturbed sand — trails the body
 * along its path so the globe view still reads the worm's motion from ~3.8 km
 * out (the wake width is min-pixel-inflated like the tube radius).
 *
 * Summons: (a) reckless 10 s inside → the worm surfaces ~180 m from the player
 * submerged and CHASES at burst speed, breaching when close; (b) a glass tap →
 * spectacle at a random dish spot for 30–60 s (arcs, straights, rears), then
 * submerges. Round 8 splits taps 50/50 with the storm.
 *
 * Threat (decision 5): on sand, head within 14 m = swallow = death → fade to
 * black (~0.8 s) → respawn at the spawn point, worm submerges and despawns.
 * On the rocks (rockMaskAt > 0.5, caves included) the worm cannot kill: it
 * closes in, LOOMS for 10 s (rears up near the player, slow undulation), then
 * crawls back into the sand.
 *
 * Audio hooks stay stubs (round 9): the state machine is the only hook a
 * future audio module subscribes to.
 */

import { Program, type GL } from './gl/renderer';
import type { Mat4, Vec3 } from './gl/math';
import { mulberry32 } from './rand';
import type { SkyState } from './sky';
import { rockMaskAt, type Terrain } from './terrain';

export type WormState = 'idle' | 'emerging' | 'chasing' | 'looming' | 'diving';
export type WormReason = 'reckless' | 'tap';

/** Debug-handle snapshot (window.arrakis.worm()). */
export interface WormInfo {
  state: WormState;
  /** Head position (y = ground + one body radius). */
  pos: [number, number, number];
  /** World y of the actual head ring (surfaced head / buried body — what the
   *  mesh really draws; round 7b regression: the flying worm read 450 m up). */
  ringY: number;
  /** Head speed in m/s. */
  speed: number;
  /** Undulation temporal frequency in Hz (derived from speed). */
  freq: number;
  /** Submersion: 0 fully surfaced … 1 fully submerged. */
  depth: number;
}

export interface WormHooks {
  playerPos(): Vec3;
  mode(): 'globe' | 'inside';
  /** The player was swallowed on sand — main.ts fades to black and respawns. */
  onSwallow(): void;
  /** Round 7d: the player is aboard the ornithopter — the craft is safe, the
   *  worm gives up on them instead of swallowing (user decision: safe passenger). */
  playerAboard(): boolean;
}

const TAU = Math.PI * 2;

// --- body ---------------------------------------------------------------------

/** ~200 m long (PLAN §7 decision 4). */
const BODY_LEN = 200;
/** ≈2.4 m radius. PLAN says "~15 m girth"; the round-7 spec pins the radius at
 *  ≈2.4 m (15 m read as the circumference), a sinuous snake proportion. */
const BODY_R = 2.4;
/** 25 segments → 26 rings × 12 radial. */
const RINGS = 26;
const RADIAL = 12;
const RING_LEN = BODY_LEN / (RINGS - 1); // 8 m between rings
/** Head is slightly wider, tapering back to the base radius by s = 22 m. */
const HEAD_WIDEN = 1.25;
const HEAD_WIDEN_END = 22;
/** Blunt snout / tail stub lengths. */
const HEAD_CAP = 2.2;
const TAIL_CAP = 1.5;
/** Loom/rear lift height (metres) — the head rears this far above the body.
 *  The lift fades over REAR_SPAN metres so the body arcs up out of the sand
 *  (and over ridges) instead of hinging at one ring. */
const REAR_H = 14;
const REAR_SPAN = 60;

// --- movement model (decision 4: computed, not tweened) -----------------------

/** Round 7b: calmer speeds (user: "it travels a little too fast"). Burst 20
 *  m/s ≈ 72 km/h stays inside the book's "up to 80 km/h". */
const CRUISE = 10;
const BURST = 20;
const ACCEL = 4;
/** Chase steering rate (rad/s). */
const TURN_RATE = 0.9;
/** Spectacle turning is gentler (looping arcs). */
// Gentle arcs: at 10 m/s a 0.10 rad/s turn is a ~100 m radius — the 200 m
// body sweeps long flowing curves across the dish instead of coiling into a
// blob (0.32 rad/s gave a 47 m loop the outside camera read as a lump).
const SPECTACLE_TURN = 0.1;
/** Emergence is a slow rise; the dive keeps a slow forward crawl. */
const EMERGE_SPEED = 5;
const DIVE_SPEED = 4;

// --- undulation (formula documented in the header) ----------------------------

const WAVE_MULT = 1.6;
const WAVE_LEN = 42;
const WAVE_K = TAU / WAVE_LEN;
/** Round 7b: the lateral amplitude is tied to the TRUE body radius only —
 *  scaling it by the min-pixel render inflation produced the ~23 m globe-view
 *  zigzag. 0.35·R reads as a flowing snake, not a flail. */
const WAVE_AMP = 0.35 * BODY_R;

// --- breach / submersion -------------------------------------------------------

/** Metres of body that pierce the surface while breaching — the rest stays
 *  buried ("the majority of the sandworm should be below the surface"). */
const BREACH_LEN = 20;
/** Metres of body over which the rise front fades (head-first sweep). */
const RISE_SPAN = 30;
/** How far a submerged ring sits below the sand (hidden by terrain depth). */
const SUBMERGED_DROP = 2.6;
/** Surfaced head height: the snout barely breaks the surface. */
const SURFACE_LIFT = 0.35 * BODY_R;
/** Breach ease rates (per second): up over ~2.2 s, down over ~1.6 s. */
const BREACH_UP = 1 / 2.2;
const BREACH_DOWN = 1 / 1.6;
/** The chase breaches once it is this close to the player (user decision:
 *  breach only when targeting the player and getting near). */
const BREACH_DIST = 70;

// --- threat (decision 5) --------------------------------------------------------

const CATCH_RANGE = 14;
/** On rocks the catch converts to a loom this far out (no kill). */
const LOOM_TRIGGER = 120;
/** Where the loom parks and rears up. */
const LOOM_DIST = 16;
/** Approach speed cap while looming, and the (stronger) brake rate that lets
 *  the speed law below settle the worm at the park distance instead of
 *  braking past the player at the plain ACCEL rate. */
const LOOM_APPROACH = 8;
const LOOM_DECEL = 10;
const LOOM_TIME = 10;
/** Loom undulation runs at this fraction of normal speed/amplitude. */
const LOOM_SLOW = 0.35;
const LOOM_AMP = 0.5;

// --- summons ---------------------------------------------------------------------

/** Reckless: surfaces this far from the player, then chases. */
const RECKLESS_DIST = 180;
/** Head steering turns back inside this radius (stay off the glass). */
const DISH_STEER = 460;
/** Tap spectacle: 30–60 s, then submerge. */
const SPECTACLE_MIN = 30;
const SPECTACLE_MAX = 60;
/** A chase that never catches (player stepped out) gives up after this. */
const CHASE_TIMEOUT = 45;

// --- path history (snake follow) --------------------------------------------------

const PATH_STEP = 0.5;
const PATH_CAP = 480; // 240 m of history > the 200 m body

// --- sand spray (round 7b) ----------------------------------------------------------

/** Pooled point sprites: the head's sand plume while it surfaces. */
const SPRAY_MAX = 240;
/** Continuous spawn rate while the head is near the surface (per second,
 *  plus 2.5·speed): a dense plume, not a bead string. */
const SPRAY_RATE = 22;
const SPRAY_RATE_SPEED = 2.5;
/** Subtle puffs where a buried body passes just under the sand (per second). */
const SPRAY_PUFF = 3;

// --- wormsign wake (round 7b) ----------------------------------------------------------

/** The disturbed-sand ribbon trailing the body along its path. */
const WAKE_SAMPLES = 40;
const WAKE_STEP = 4; // metres between samples
const WAKE_LEN = 160; // metres of trail
const WAKE_HALF_W = 3.2; // half-width at true scale (the worm is 4.8 m wide)
const WAKE_LIFT = 0.15; // above the terrain, against z-fighting

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

interface SpecMove {
  kind: 'arc' | 'straight' | 'rear';
  dur: number;
  /** Arc turn direction (±1); alternating arcs draw a flowing S over the dish. */
  dir?: number;
}

// --- spray shader (round 7b) ------------------------------------------------------

/** Point sprites with distance-attenuated size and a min-pixel floor, so the
 *  plume reads both up close and from the globe camera (~3.8 km). */
const SPRAY_VS = `
attribute vec3 aPos;
attribute float aSize;
attribute float aAlpha;
uniform mat4 uProj;
uniform mat4 uView;
uniform float uScale;
uniform float uMinPx;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 clip = uProj * uView * vec4(aPos, 1.0);
  gl_PointSize = max(uMinPx, aSize * uScale / max(0.5, clip.w));
  gl_Position = clip;
}
`;

const SPRAY_FS = `
precision mediump float;
varying float vAlpha;
uniform vec3 uColor;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d) * 2.0;
  float a = (1.0 - smoothstep(0.35, 1.0, r)) * vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(uColor, a);
}
`;

// --- wake shader (round 7b) ---------------------------------------------------------

/** Flat ribbon on the terrain: soft across the width (aEdge), fading along the
 *  trail (aFade), same fog as the tube. Unlit — it reads as a tint of
 *  disturbed sand, not as geometry. */
const WAKE_VS = `
attribute vec3 aPos;
attribute float aEdge;
attribute float aFade;
uniform mat4 uProj;
uniform mat4 uView;
varying float vEdge;
varying float vFade;
varying vec3 vWorld;
void main() {
  vEdge = aEdge;
  vFade = aFade;
  vWorld = aPos;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}
`;

const WAKE_FS = `
precision mediump float;
varying float vEdge;
varying float vFade;
varying vec3 vWorld;
uniform vec3 uColor;
uniform float uAlpha;
uniform vec3 uCamPos;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
void main() {
  float across = 1.0 - abs(vEdge);
  float a = uAlpha * vFade * pow(across, 1.4);
  if (a < 0.004) discard;
  vec3 col = uColor;
  if (uFogFar > 0.0) {
    float d = distance(vWorld, uCamPos);
    float f = clamp((d - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
    col = mix(col, uFogColor, f);
  }
  gl_FragColor = vec4(col, a);
}
`;

export class Worm {
  /** Current behavioural state (debug handle reports this). */
  state: WormState = 'idle';

  private readonly gl: GL;
  private readonly program: Program;
  private readonly terrain: Terrain;
  private readonly hooks: WormHooks;

  // --- head kinematics ---
  private headX = 0;
  private headZ = 0;
  private headY = 0;
  private heading = 0;
  private speed = 0;
  /** Breach level: 0 fully buried … 1 head fully surfaced (round 7b: this
   *  replaces the whole-body emergence factor `e`). */
  private breach = 0;
  /** Where the breach is heading (0 buried, 1 surfaced). */
  private breachTarget = 0;
  /** Undulation phase accumulator (rad); advances at k·c·dt. */
  private phase = 0;
  /** Rear-up factor 0..1 (loom / spectacle rears). */
  private rear = 0;
  /** Drawn-radius inflation for far cameras (see draw()). */
  private renderScale = 1;
  /** Wake ribbon half-width in metres (min-pixel-inflated at globe range). */
  private wakeHalfW = WAKE_HALF_W;
  /** Wake visibility: eases out while the worm is gone. */
  private wakeFade = 0;

  // --- path history (newest first) ---
  private readonly path: Vec3[] = [];
  private pathAcc = 0;

  // --- per-summon bookkeeping ---
  private reason: WormReason = 'tap';
  private summonSeq = 0;
  private chaseT = 0;
  private loomT = 0;
  private specMoves: SpecMove[] = [];
  private specIdx = 0;
  private specT = 0;

  // --- GL: dynamic position/normal buffers, static colour + index buffers ---
  private readonly posBuf: WebGLBuffer;
  private readonly norBuf: WebGLBuffer;
  private readonly colBuf: WebGLBuffer;
  private readonly idxBuf: WebGLBuffer;
  private readonly indexCount: number;
  // (RINGS·RADIAL + 2 cap centres) vertices × 3 floats each.
  private readonly posArr = new Float32Array((RINGS * RADIAL + 2) * 3);
  private readonly norArr = new Float32Array((RINGS * RADIAL + 2) * 3);
  private readonly colArr = new Float32Array((RINGS * RADIAL + 2) * 3);
  /** Scratch for pathPoint(): x, z, tangent x, tangent z. */
  private readonly scratch = new Float32Array(4);

  // --- GL: sand spray pool (round 7b) ---
  private readonly sprayProgram: Program;
  private readonly sprayPosBuf: WebGLBuffer;
  private readonly spraySizeBuf: WebGLBuffer;
  private readonly sprayAlphaBuf: WebGLBuffer;
  private readonly sprayPos = new Float32Array(SPRAY_MAX * 3);
  private readonly spraySize = new Float32Array(SPRAY_MAX);
  private readonly sprayAlpha = new Float32Array(SPRAY_MAX);
  private readonly sprayVx = new Float32Array(SPRAY_MAX);
  private readonly sprayVy = new Float32Array(SPRAY_MAX);
  private readonly sprayVz = new Float32Array(SPRAY_MAX);
  private readonly sprayLife = new Float32Array(SPRAY_MAX);
  private sprayN = 0;
  private sprayAcc = 0;

  // --- GL: wormsign wake ribbon (round 7b) ---
  private readonly wakeProgram: Program;
  private readonly wakePosBuf: WebGLBuffer;
  private readonly wakeEdgeBuf: WebGLBuffer;
  private readonly wakeFadeBuf: WebGLBuffer;
  private readonly wakeIdxBuf: WebGLBuffer;
  private readonly wakeIndexCount: number;
  private readonly wakeArr = new Float32Array(WAKE_SAMPLES * 2 * 3);
  private readonly wakeEdgeArr = new Float32Array(WAKE_SAMPLES * 2);
  private readonly wakeFadeArr = new Float32Array(WAKE_SAMPLES * 2);

  constructor(gl: GL, program: Program, terrain: Terrain, hooks: WormHooks) {
    this.gl = gl;
    this.program = program;
    this.terrain = terrain;
    this.hooks = hooks;

    // Static vertex colours: a darker brown than the dune sand (a sand-coloured
    // worm camouflages against the dunes at globe-view distance), with darker
    // bands running around the body (≈8 m spacing). Head cap darker/redder,
    // tail cap matching the last ring. Bands are static per ring — only
    // positions/normals change per frame.
    const base: Vec3 = [0.4, 0.29, 0.17];
    for (let i = 0; i < RINGS; i++) {
      const s = i * RING_LEN;
      const band = 0.5 + 0.5 * Math.sin(s * 0.8 + 2.1);
      const m = 0.62 + 0.38 * band;
      for (let j = 0; j < RADIAL; j++) {
        const vi = (i * RADIAL + j) * 3;
        this.colArr[vi] = base[0] * m;
        this.colArr[vi + 1] = base[1] * m;
        this.colArr[vi + 2] = base[2] * m;
      }
    }
    const headC = RINGS * RADIAL; // head cap centre vertex
    const tailC = RINGS * RADIAL + 1; // tail cap centre vertex
    this.colArr[headC * 3] = 0.6;
    this.colArr[headC * 3 + 1] = 0.46;
    this.colArr[headC * 3 + 2] = 0.29;
    const lastRing = (RINGS - 1) * RADIAL * 3;
    for (let c = 0; c < 3; c++) {
      this.colArr[tailC * 3 + c] = this.colArr[lastRing + c] ?? 0;
    }

    // Static indices: tube quads (outward CCW), head cap fan, tail cap fan.
    // NOTE on winding: the path tangent points BACKWARD (away from the head),
    // which mirrors the ring column order versus a travel-direction frame —
    // so the outward order here is (a,c,b)/(b,c,d), the mirror of the usual
    // (a,b,c)/(b,d,c) used by the terrain rows. Verified by the offline
    // normal-dot test during round 7.
    const idx: number[] = [];
    for (let i = 0; i < RINGS - 1; i++) {
      for (let j = 0; j < RADIAL; j++) {
        const jn = (j + 1) % RADIAL;
        const a = i * RADIAL + j;
        const b = i * RADIAL + jn;
        const c = (i + 1) * RADIAL + j;
        const d = (i + 1) * RADIAL + jn;
        idx.push(a, c, b, b, c, d);
      }
    }
    for (let j = 0; j < RADIAL; j++) {
      const jn = (j + 1) % RADIAL;
      idx.push(headC, j, jn); // snout faces the direction of travel
      idx.push(tailC, jn, j); // tail stub faces away from the body
    }
    const idxArr = Uint16Array.from(idx);

    const makeBuf = (data: Float32Array | Uint16Array, target: number, usage: number): WebGLBuffer => {
      const b = gl.createBuffer();
      if (b === null) throw new Error('gl.createBuffer() returned null');
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, usage);
      return b;
    };
    this.posBuf = makeBuf(this.posArr, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.norBuf = makeBuf(this.norArr, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.colBuf = makeBuf(this.colArr, gl.ARRAY_BUFFER, gl.STATIC_DRAW);
    this.idxBuf = makeBuf(idxArr, gl.ELEMENT_ARRAY_BUFFER, gl.STATIC_DRAW);
    this.indexCount = idxArr.length;

    // Round 7b: spray pool buffers (pos/size/alpha, all dynamic).
    this.sprayPosBuf = makeBuf(this.sprayPos, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.spraySizeBuf = makeBuf(this.spraySize, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.sprayAlphaBuf = makeBuf(this.sprayAlpha, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.sprayProgram = new Program(gl, SPRAY_VS, SPRAY_FS);

    // Round 7b: wake ribbon — static triangle-strip indices, dynamic verts.
    const wakeIdx: number[] = [];
    for (let i = 0; i < WAKE_SAMPLES - 1; i++) {
      const a = i * 2;
      wakeIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const wakeIdxArr = Uint16Array.from(wakeIdx);
    this.wakePosBuf = makeBuf(this.wakeArr, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.wakeEdgeBuf = makeBuf(this.wakeEdgeArr, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.wakeFadeBuf = makeBuf(this.wakeFadeArr, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW);
    this.wakeIdxBuf = makeBuf(wakeIdxArr, gl.ELEMENT_ARRAY_BUFFER, gl.STATIC_DRAW);
    this.wakeIndexCount = wakeIdxArr.length;
    this.wakeProgram = new Program(gl, WAKE_VS, WAKE_FS);
  }

  // --- public API -----------------------------------------------------------------

  /**
   * Summon the worm. 'reckless': starts SUBMERGED ~180 m from the player and
   * chases at burst speed, breaching once it is close (user decision). 'tap':
   * breaches at a random dish spot for a 30–60 s spectacle. Ignored while any
   * worm is already active (one worm at a time).
   */
  summon(reason: WormReason): void {
    if (this.state !== 'idle') return;
    this.summonSeq++;
    const rand = mulberry32(90210 + this.summonSeq * 7919);
    this.reason = reason;
    this.breach = 0;
    this.breachTarget = 0;
    this.speed = 0;
    this.rear = 0;
    this.phase = 0;
    this.chaseT = 0;
    this.loomT = 0;
    this.pathAcc = 0;
    this.path.length = 0;
    this.specMoves = [];
    this.specIdx = 0;
    this.specT = 0;
    this.sprayN = 0;
    this.sprayAcc = 0;

    if (reason === 'reckless') {
      // Start buried near the player, facing them: the wormsign wake gives the
      // approach away, the breach comes later (when it is close).
      const pp = this.hooks.playerPos();
      const ang = rand() * TAU;
      let x = pp[0] + Math.cos(ang) * RECKLESS_DIST;
      let z = pp[2] + Math.sin(ang) * RECKLESS_DIST;
      const r = Math.hypot(x, z);
      if (r > DISH_STEER) {
        x *= DISH_STEER / r;
        z *= DISH_STEER / r;
      }
      this.headX = x;
      this.headZ = z;
      this.heading = Math.atan2(pp[0] - x, -(pp[2] - z));
      this.state = 'chasing';
    } else {
      // Random spot inside the dish (100–420 m from centre), random heading.
      const ang = rand() * TAU;
      const rr = 100 + rand() * 320;
      this.headX = Math.cos(ang) * rr;
      this.headZ = Math.sin(ang) * rr;
      this.heading = rand() * TAU;
      // Spectacle script: loops / straight bursts / rears until 30–60 s up.
      const dur = SPECTACLE_MIN + (SPECTACLE_MAX - SPECTACLE_MIN) * rand();
      let t = 0;
      while (t < dur) {
        const roll = rand();
        if (roll < 0.45) {
          const d = 6 + rand() * 6;
          this.specMoves.push({ kind: 'arc', dur: d, dir: rand() < 0.5 ? -1 : 1 });
          t += d;
        } else if (roll < 0.8) {
          const d = 4 + rand() * 5;
          this.specMoves.push({ kind: 'straight', dur: d });
          t += d;
        } else {
          const d = 3 + rand() * 2;
          this.specMoves.push({ kind: 'rear', dur: d });
          t += d;
        }
      }
      this.state = 'emerging';
    }

    this.headY = this.terrain.heightAt(this.headX, this.headZ);
    this.prefillPath();
  }

  /** One fixed substep (main.ts runs the existing 120 Hz loop). */
  update(dt: number): void {
    if (this.state === 'idle') {
      // Only the wake fade-out and any lingering spray keep simulating.
      this.wakeFade = Math.max(0, this.wakeFade - dt * 0.8);
      this.updateSpray(dt);
      return;
    }

    const pp = this.hooks.playerPos();
    const dx = pp[0] - this.headX;
    const dz = pp[2] - this.headZ;
    const dist = Math.hypot(dx, dz);
    // Heading convention (same as the player): forward = (sin h, 0, −cos h).
    const toPlayer = Math.atan2(dx, -dz);

    let targetSpeed = CRUISE;
    let turnRate = TURN_RATE;
    let desired = this.heading;
    let rearTarget = 0;
    // Default: buried. Only the two breach situations raise this (user
    // decision 2026-12-11).
    this.breachTarget = 0;

    switch (this.state) {
      case 'emerging': {
        // The tap summon IS the breach: the head pierces the surface here.
        targetSpeed = EMERGE_SPEED;
        this.breachTarget = 1;
        if (this.breach >= 1) this.state = 'chasing';
        break;
      }
      case 'chasing': {
        if (this.reason === 'tap') {
          // Spectacle: scripted moves at the surface; the debug state stays
          // 'chasing'.
          this.breachTarget = 1;
          if (this.specIdx >= this.specMoves.length) {
            this.startDive();
            break;
          }
          const mv = this.specMoves[this.specIdx];
          if (mv === undefined) {
            this.startDive();
            break;
          }
          this.specT += dt;
          if (this.specT >= mv.dur) {
            this.specIdx++;
            this.specT = 0;
          }
          if (mv.kind === 'rear') {
            targetSpeed = 4;
            rearTarget = 1;
          } else if (mv.kind === 'arc') {
            // Continuous arc in the move's direction; beyond 430 m from the
            // dish centre steer home so the spectacle never leaves the bowl.
            const dir = mv.dir ?? 1;
            const r = Math.hypot(this.headX, this.headZ);
            desired =
              r > 430 ? Math.atan2(-this.headX, this.headZ) : this.heading + SPECTACLE_TURN * dir;
            turnRate = SPECTACLE_TURN;
          }
          break;
        }
        // Reckless chase: submerged approach, breach when close (user
        // decision: breach only when targeting the player and getting near).
        targetSpeed = BURST;
        desired = toPlayer;
        this.chaseT += dt;
        const onRocks = rockMaskAt(pp[0], pp[2]) > 0.5;
        if (dist <= BREACH_DIST) this.breachTarget = 1;
        if (this.breach >= 0.85 && dist < CATCH_RANGE) {
          if (this.hooks.mode() !== 'inside') {
            this.startDive(); // nobody inside to swallow
          } else if (this.hooks.playerAboard()) {
            // Round 7d (user decision: safe passenger): the worm cannot take
            // the ornithopter — it gives up and submerges instead.
            this.startDive();
          } else if (onRocks) {
            this.state = 'looming';
            this.loomT = 0;
          } else {
            this.burstSpray(48);
            this.hooks.onSwallow();
            this.startDive();
          }
          break;
        }
        if (onRocks && dist < LOOM_TRIGGER) {
          // Decision 5: on the rocks the worm cannot kill — it looms instead.
          this.state = 'looming';
          this.loomT = 0;
          break;
        }
        if (this.chaseT > CHASE_TIMEOUT) this.startDive();
        break;
      }
      case 'looming': {
        this.breachTarget = 1;
        rearTarget = 1;
        desired = toPlayer;
        // Speed fades to zero at the park distance (dist − LOOM_DIST)·1.2, so
        // the worm settles ~LOOM_DIST out and rears there instead of braking
        // past the player.
        targetSpeed = Math.min(LOOM_APPROACH, Math.max(0, (dist - LOOM_DIST) * 1.2));
        // The 10 s of menace only counts once parked — the approach crawl
        // doesn't eat the loom.
        if (dist <= LOOM_DIST + 2) {
          this.loomT += dt;
          if (this.loomT >= LOOM_TIME) this.startDive();
        }
        break;
      }
      case 'diving': {
        targetSpeed = DIVE_SPEED;
        break;
      }
    }

    // Dish steering: turn back inside the glass wherever we are.
    const hr = Math.hypot(this.headX, this.headZ);
    if (hr > DISH_STEER) desired = Math.atan2(-this.headX, this.headZ);

    // Speed: accelerate/decelerate toward the target at ACCEL (decision 4);
    // the loom brakes harder so its approach law can settle at the park point.
    const dv = targetSpeed - this.speed;
    const maxDv = (this.state === 'looming' ? LOOM_DECEL : ACCEL) * dt;
    this.speed += Math.abs(dv) <= maxDv ? dv : Math.sign(dv) * maxDv;

    // Heading: turn toward `desired`, rate-limited.
    let dHead = desired - this.heading;
    dHead = Math.atan2(Math.sin(dHead), Math.cos(dHead)); // wrap to [-π, π]
    const maxTurn = turnRate * dt;
    this.heading += Math.abs(dHead) <= maxTurn ? dHead : Math.sign(dHead) * maxTurn;

    // Integrate the head.
    this.headX += Math.sin(this.heading) * this.speed * dt;
    this.headZ += -Math.cos(this.heading) * this.speed * dt;
    this.headY = this.terrain.heightAt(this.headX, this.headZ);

    // Record the path history (snake follow): a point every PATH_STEP metres.
    this.pathAcc += this.speed * dt;
    while (this.pathAcc >= PATH_STEP) {
      this.pathAcc -= PATH_STEP;
      this.path.unshift([this.headX, this.headY, this.headZ]);
      if (this.path.length > PATH_CAP) this.path.pop();
    }

    // Undulation phase: advances at k·c with c = WAVE_MULT·speed (the formula
    // in the header) — slowed while looming.
    const slow = this.state === 'looming' ? LOOM_SLOW : 1;
    this.phase += WAVE_K * WAVE_MULT * this.speed * slow * dt;

    // Rear-up easing (visual ease only; the motion itself is integrated).
    this.rear += (rearTarget - this.rear) * Math.min(1, dt * 2.2);

    // Breach ease toward the target (drives the head-local rise front).
    const prevBreach = this.breach;
    const db = this.breachTarget - this.breach;
    const maxDb = (db > 0 ? BREACH_UP : BREACH_DOWN) * dt;
    this.breach += Math.abs(db) <= maxDb ? db : Math.sign(db) * maxDb;

    // Spray: a burst on the breach rising edge, a continuous plume while the
    // head is near the surface, and subtle puffs where a buried body passes
    // just under the sand (the globe view's only motion cue while submerged).
    if (prevBreach < 0.5 && this.breach >= 0.5) this.burstSpray(36);
    if (this.breach > 0.45 && this.speed > 0.5) {
      this.sprayAcc += dt * (SPRAY_RATE + SPRAY_RATE_SPEED * this.speed);
      const hx = this.headX + Math.sin(this.heading) * 2;
      const hz = this.headZ - Math.cos(this.heading) * 2;
      const hy = this.terrain.heightAt(hx, hz) + SURFACE_LIFT * this.breach + 0.3;
      while (this.sprayAcc >= 1) {
        this.sprayAcc -= 1;
        if (this.sprayN >= SPRAY_MAX) break;
        this.spawnSpray(hx, hy, hz, 1);
      }
      if (this.sprayAcc > 4) this.sprayAcc = 4;
    } else if (this.speed > 2) {
      this.sprayAcc += dt * SPRAY_PUFF;
      while (this.sprayAcc >= 1) {
        this.sprayAcc -= 1;
        if (this.sprayN >= SPRAY_MAX) break;
        const hx = this.headX + Math.sin(this.heading) * 2;
        const hz = this.headZ - Math.cos(this.heading) * 2;
        const hy = this.terrain.heightAt(hx, hz) + 0.2;
        this.spawnSpray(hx, hy, hz, 0.35);
      }
      if (this.sprayAcc > 4) this.sprayAcc = 4;
    }
    this.updateSpray(dt);

    // Wake visibility eases in while the worm is up.
    this.wakeFade += (1 - this.wakeFade) * Math.min(1, dt * 1.5);

    // Submersion complete: not drawn, not collidable, ready to summon.
    if (this.state === 'diving' && this.breach <= 0) {
      this.state = 'idle';
      this.path.length = 0;
      this.speed = 0;
    }
  }

  /** Debug snapshot (window.arrakis.worm()). */
  info(): WormInfo {
    // The head ring's real world y (mirrors rebuild()'s ring-0 maths): what
    // the mesh actually draws, as opposed to the ground-referenced `pos`.
    const gy = this.terrain.heightAt(this.headX, this.headZ);
    const rise = this.ringRiseAt(0);
    const drop = Math.max(SUBMERGED_DROP * BODY_R, BODY_R * this.renderScale * 1.25 + BODY_R);
    const ringY = gy + SURFACE_LIFT * rise - drop * (1 - rise) + this.rear * REAR_H;
    return {
      state: this.state,
      pos: [this.headX, this.headY + BODY_R, this.headZ],
      ringY,
      speed: this.speed,
      freq: (WAVE_MULT * this.speed) / WAVE_LEN,
      depth: 1 - this.breach,
    };
  }

  /**
   * Draw the worm: the tube (terrain program), the wormsign wake and the sand
   * spray. The tube is only drawn while breaching (a fully buried worm is
   * hidden by the terrain depth anyway, and at globe distance the inflated
   * radius would poke through the dunes as a bulge). Rings below the sand are
   * drawn too and hidden by the terrain's depth — the rise front then reads as
   * the body piercing the surface.
   *
   * `viewH`/`fovRad`/`minPx` drive a pure-visibility aid: from the globe
   * camera (~3.8 km out) a 4.8 m tube is under one pixel, so the DRAWN radius
   * and the wake width are inflated just enough to stay ≥ `minPx` wide
   * (device px). The physics, threat ranges and the inside-view tube keep the
   * true BODY_R.
   */
  draw(
    proj: Mat4, view: Mat4, eye: Vec3, sky: SkyState, fogNear: number, fogFar: number,
    viewH: number, fovRad: number, minPx: number,
  ): void {
    if (this.state === 'idle' && this.wakeFade <= 0.01 && this.sprayN === 0) return;
    const dist = Math.hypot(eye[0] - this.headX, eye[1] - this.headY, eye[2] - this.headZ);
    const pxPerM = viewH / (2 * Math.tan(fovRad / 2) * Math.max(1, dist));
    this.renderScale = Math.max(1, minPx / 2 / pxPerM / BODY_R);
    // The wake gets the same min-pixel treatment (a true-scale ribbon is
    // sub-pixel at globe range): ~3 device px of disturbed sand.
    this.wakeHalfW = Math.max(WAKE_HALF_W, (minPx / 2 / Math.max(1e-6, pxPerM)) * 0.75);

    if (this.state !== 'idle' && this.breach > 0.02) {
      this.rebuild();
      this.drawTube(proj, view, eye, sky, fogNear, fogFar);
    }
    if (this.wakeFade > 0.01 && this.path.length > 2) {
      this.rebuildWake();
      this.drawWake(proj, view, eye, sky, fogNear, fogFar);
    }
    if (this.sprayN > 0) this.drawSpray(proj, view, sky, viewH, fovRad);
  }

  // --- internals --------------------------------------------------------------------

  private startDive(): void {
    this.burstSpray(24);
    this.state = 'diving';
  }

  /**
   * Pre-fill the path history behind the summon point (straight, clamped into
   * the dish) so the full 200 m body exists — submerged — from the first frame
   * of the emergence instead of growing out of a collapsed tail.
   */
  private prefillPath(): void {
    const backX = -Math.sin(this.heading);
    const backZ = Math.cos(this.heading);
    for (let d = PATH_STEP; d <= BODY_LEN + 40; d += PATH_STEP) {
      let x = this.headX + backX * d;
      let z = this.headZ + backZ * d;
      const r = Math.hypot(x, z);
      if (r > 480) {
        x *= 480 / r;
        z *= 480 / r;
      }
      this.path.push([x, this.terrain.heightAt(x, z), z]);
    }
  }

  /**
   * Rise factor of the ring at arc distance `s` behind the head, 0..1.
   * Head-local profile (round 7b): only the first BREACH_LEN metres of body
   * pierce the surface at full breach; the front sweeps head-first over
   * RISE_SPAN metres in both directions — up while breaching, down while
   * diving — so the body plunges back under the sand right behind the head.
   */
  private ringRiseAt(s: number): number {
    const front = this.breach * (BREACH_LEN + RISE_SPAN);
    return clamp01((front - s) / RISE_SPAN);
  }

  /**
   * Walk the recorded path `s` metres behind the head (the virtual head point
   * first, then the history, newest-first). Writes into `scratch`:
   * [x, z, tangentX, tangentZ]; the tangent points away from the head (its
   * sign is irrelevant for the symmetric tube). Clamps to the oldest point
   * when the history is shorter than `s` (only right after a summon).
   */
  private pathPoint(s: number): void {
    let cx = this.headX;
    let cz = this.headZ;
    let covered = 0;
    let i = 0;
    while (i < this.path.length) {
      const pt = this.path[i];
      if (pt === undefined) break;
      const dx = pt[0] - cx;
      const dz = pt[2] - cz;
      const len = Math.hypot(dx, dz);
      if (len === 0) {
        i++;
        continue;
      }
      if (covered + len >= s) {
        const t = (s - covered) / len;
        this.scratch[0] = cx + dx * t;
        this.scratch[1] = cz + dz * t;
        this.scratch[2] = dx / len;
        this.scratch[3] = dz / len;
        return;
      }
      covered += len;
      cx = pt[0];
      cz = pt[2];
      i++;
    }
    // History exhausted: clamp to the last recorded point.
    const last = this.path[this.path.length - 1];
    if (last !== undefined) {
      this.scratch[0] = last[0];
      this.scratch[1] = last[2];
    } else {
      this.scratch[0] = cx;
      this.scratch[1] = cz;
    }
    this.scratch[2] = -Math.sin(this.heading);
    this.scratch[3] = Math.cos(this.heading);
  }

  /** Rebuild the tube mesh in world space (every frame while breaching). */
  private rebuild(): void {
    const pos = this.posArr;
    const nor = this.norArr;
    const ampScale = this.state === 'looming' ? LOOM_AMP : 1;
    // Ring 0 (head) first so the caps can reference its centre.
    let headCx = 0;
    let headCy = 0;
    let headCz = 0;
    let tailCx = 0;
    let tailCy = 0;
    let tailCz = 0;
    let tailTx = 0;
    let tailTz = 0;

    for (let i = 0; i < RINGS; i++) {
      const s = i * RING_LEN;
      const rise = this.ringRiseAt(s);
      this.pathPoint(s);
      const px = this.scratch[0] ?? 0;
      const pz = this.scratch[1] ?? 0;
      const tx = this.scratch[2] ?? 0;
      const tz = this.scratch[3] ?? 0;

      // Horizontal frame: right = (−tz, 0, tx), up = (0, 1, 0).
      const nl = Math.hypot(tx, tz);
      const nx = nl > 1e-9 ? -tz / nl : 1;
      const nz = nl > 1e-9 ? tx / nl : 0;

      // Undulation: lateral wave travelling down the body (see header). The
      // amplitude follows the TRUE body radius only — the round-7 version also
      // multiplied by the min-pixel render scale, which is what turned the
      // globe-view worm into a ~23 m zigzag.
      const amp = WAVE_AMP * (0.55 + 0.45 * (s / BODY_LEN)) * ampScale;
      const off = amp * Math.sin(WAVE_K * s - this.phase);

      // Radius profile: slightly wider head, tapered tail.
      const headF =
        s >= HEAD_WIDEN_END
          ? 1
          : s < 10
            ? HEAD_WIDEN
            : 1 + (HEAD_WIDEN - 1) * (1 - (s - 10) / (HEAD_WIDEN_END - 10));
      const tailF = 1 - 0.62 * Math.pow(s / BODY_LEN, 1.8);
      const r = BODY_R * headF * tailF * this.renderScale;

      // Vertical: the rise front lifts the head region out of the sand; a
      // submerged ring sits below it (terrain depth hides it). The drop is
      // depth-aware so even the min-pixel-inflated radius stays under the
      // surface at globe distance (otherwise the inflated tube pokes through
      // the dunes as a moving bulge).
      const groundY = this.terrain.heightAt(px, pz);
      const drop = Math.max(SUBMERGED_DROP * BODY_R, r * 1.25 + BODY_R);
      const lift = SURFACE_LIFT * rise - drop * (1 - rise);
      // Rear-up: the head lifts over the body while looming/rearing.
      const rp = Math.max(0, 1 - s / REAR_SPAN);
      const rearLift = this.rear * REAR_H * rp * rp;

      const cx = px + nx * off;
      const cz = pz + nz * off;
      const cy = groundY + lift + rearLift;

      if (i === 0) {
        headCx = cx;
        headCy = cy;
        headCz = cz;
      }
      if (i === RINGS - 1) {
        tailCx = cx;
        tailCy = cy;
        tailCz = cz;
        tailTx = tx;
        tailTz = tz;
      }

      for (let j = 0; j < RADIAL; j++) {
        const th = (j / RADIAL) * TAU;
        const ct = Math.cos(th);
        const st = Math.sin(th);
        // Ring basis: cos·right + sin·up (right ⊥ up ⊥ tangent).
        const rx = ct * nx;
        const ry = st;
        const rz = ct * nz;
        const vi = (i * RADIAL + j) * 3;
        pos[vi] = cx + r * rx;
        pos[vi + 1] = cy + r * ry;
        pos[vi + 2] = cz + r * rz;
        nor[vi] = rx;
        nor[vi + 1] = ry;
        nor[vi + 2] = rz;
      }
    }

    // Head cap: blunt snout ahead of ring 0, facing the direction of travel.
    const fwdX = Math.sin(this.heading);
    const fwdZ = -Math.cos(this.heading);
    const headC = RINGS * RADIAL;
    pos[headC * 3] = headCx + fwdX * HEAD_CAP * this.renderScale;
    pos[headC * 3 + 1] = headCy;
    pos[headC * 3 + 2] = headCz + fwdZ * HEAD_CAP * this.renderScale;
    nor[headC * 3] = fwdX;
    nor[headC * 3 + 1] = 0;
    nor[headC * 3 + 2] = fwdZ;
    // Tail cap: stub behind the last ring.
    const tailC = RINGS * RADIAL + 1;
    pos[tailC * 3] = tailCx + tailTx * TAIL_CAP * this.renderScale;
    pos[tailC * 3 + 1] = tailCy;
    pos[tailC * 3 + 2] = tailCz + tailTz * TAIL_CAP;
    nor[tailC * 3] = tailTx;
    nor[tailC * 3 + 1] = 0;
    nor[tailC * 3 + 2] = tailTz;

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.norBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, nor);
  }

  /** Rebuild the wormsign wake ribbon along the path history (round 7b). */
  private rebuildWake(): void {
    const pos = this.wakeArr;
    const edge = this.wakeEdgeArr;
    const fade = this.wakeFadeArr;
    for (let i = 0; i < WAKE_SAMPLES; i++) {
      const s = 2 + i * WAKE_STEP;
      this.pathPoint(s);
      const px = this.scratch[0] ?? 0;
      const pz = this.scratch[1] ?? 0;
      const tx = this.scratch[2] ?? 0;
      const tz = this.scratch[3] ?? 0;
      const nl = Math.hypot(tx, tz);
      const nx = nl > 1e-9 ? -tz / nl : 1;
      const nz = nl > 1e-9 ? tx / nl : 0;
      const gy = this.terrain.heightAt(px, pz) + WAKE_LIFT;
      // Narrower and fainter toward the tail of the trail.
      const u = clamp01(s / WAKE_LEN);
      const taper = 1 - 0.45 * u;
      const f = Math.pow(1 - u, 1.3);
      const vi = i * 6;
      const ei = i * 2;
      pos[vi] = px - nx * this.wakeHalfW * taper;
      pos[vi + 1] = gy;
      pos[vi + 2] = pz - nz * this.wakeHalfW * taper;
      pos[vi + 3] = px + nx * this.wakeHalfW * taper;
      pos[vi + 4] = gy;
      pos[vi + 5] = pz + nz * this.wakeHalfW * taper;
      edge[ei] = -1;
      edge[ei + 1] = 1;
      fade[ei] = f;
      fade[ei + 1] = f;
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.wakePosBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.wakeEdgeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, edge);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.wakeFadeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, fade);
  }

  // --- sand spray (round 7b) ------------------------------------------------------

  /** Spawn one spray particle at (x, y, z); `power` scales the throw. */
  private spawnSpray(x: number, y: number, z: number, power: number): void {
    if (this.sprayN >= SPRAY_MAX) return;
    const i = this.sprayN++;
    const a = Math.random() * TAU;
    const spread = Math.random();
    this.sprayPos[i * 3] = x + (Math.random() - 0.5) * 1.6;
    this.sprayPos[i * 3 + 1] = y + Math.random() * 0.5;
    this.sprayPos[i * 3 + 2] = z + (Math.random() - 0.5) * 1.6;
    // Upward cone, biased forward along the heading.
    const fwd = (1.5 + Math.random() * 3.5) * power;
    this.sprayVx[i] = Math.sin(this.heading) * fwd + Math.cos(a) * spread * 2.5 * power;
    this.sprayVy[i] = (5.5 + Math.random() * 6.5) * power;
    this.sprayVz[i] = -Math.cos(this.heading) * fwd + Math.sin(a) * spread * 2.5 * power;
    this.sprayLife[i] = (0.7 + Math.random() * 0.8) * (0.6 + 0.4 * power);
    this.spraySize[i] = 0.7 + Math.random() * 1.1;
    this.sprayAlpha[i] = 0.85;
  }

  /** A burst of spray at the head (breach rising edge, dive, swallow). */
  private burstSpray(n: number): void {
    const start = this.sprayN;
    const hx = this.headX + Math.sin(this.heading) * 2;
    const hz = this.headZ - Math.cos(this.heading) * 2;
    const hy = this.terrain.heightAt(hx, hz) + 0.6;
    for (let k = 0; k < n; k++) this.spawnSpray(hx, hy, hz, 1.4);
    // Bursts throw higher and live longer than the continuous plume.
    for (let i = start; i < this.sprayN; i++) {
      this.sprayVy[i] = (this.sprayVy[i] ?? 0) * 1.4;
    }
  }

  /** Integrate the spray pool; dead particles are swap-removed. */
  private updateSpray(dt: number): void {
    const pos = this.sprayPos;
    for (let i = 0; i < this.sprayN; i++) {
      const vy = (this.sprayVy[i] ?? 0) - 9.8 * dt;
      this.sprayVy[i] = vy;
      pos[i * 3] = (pos[i * 3] ?? 0) + (this.sprayVx[i] ?? 0) * dt;
      pos[i * 3 + 1] = (pos[i * 3 + 1] ?? 0) + vy * dt;
      pos[i * 3 + 2] = (pos[i * 3 + 2] ?? 0) + (this.sprayVz[i] ?? 0) * dt;
      this.sprayLife[i] = (this.sprayLife[i] ?? 0) - dt;
      const gy = this.terrain.heightAt(pos[i * 3] ?? 0, pos[i * 3 + 2] ?? 0);
      const dead =
        (this.sprayLife[i] ?? 0) <= 0 || (vy < 0 && (pos[i * 3 + 1] ?? 0) < gy - 0.3);
      if (dead) {
        const j = --this.sprayN;
        if (j !== i) {
          pos[i * 3] = pos[j * 3] ?? 0;
          pos[i * 3 + 1] = pos[j * 3 + 1] ?? 0;
          pos[i * 3 + 2] = pos[j * 3 + 2] ?? 0;
          this.sprayVx[i] = this.sprayVx[j] ?? 0;
          this.sprayVy[i] = this.sprayVy[j] ?? 0;
          this.sprayVz[i] = this.sprayVz[j] ?? 0;
          this.sprayLife[i] = this.sprayLife[j] ?? 0;
          this.spraySize[i] = this.spraySize[j] ?? 0;
          this.sprayAlpha[i] = this.sprayAlpha[j] ?? 0;
        }
        i--; // re-process the swapped-in particle
      } else {
        this.sprayAlpha[i] = 0.85 * clamp01(this.sprayLife[i] ?? 0);
      }
    }
  }

  // --- draw helpers ------------------------------------------------------------------

  /** The tube itself (terrain program: aPos/aNormal/aColor, graded tint, fog). */
  private drawTube(
    proj: Mat4, view: Mat4, eye: Vec3, sky: SkyState, fogNear: number, fogFar: number,
  ): void {
    const gl = this.gl;
    const p = this.program;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    // Identity model matrix: the tube is built in world space.
    gl.uniformMatrix4fv(p.uniform('uModel'), false, IDENTITY);
    gl.uniform3f(p.uniform('uColor'), sky.lightTint[0], sky.lightTint[1], sky.lightTint[2]);
    gl.uniform3f(p.uniform('uLightDir'), sky.lightDir[0], sky.lightDir[1], sky.lightDir[2]);
    gl.uniform3f(p.uniform('uCamPos'), eye[0], eye[1], eye[2]);
    gl.uniform3f(p.uniform('uFogColor'), sky.horizon[0], sky.horizon[1], sky.horizon[2]);
    gl.uniform1f(p.uniform('uFogNear'), fogNear);
    gl.uniform1f(p.uniform('uFogFar'), fogFar);

    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    const bind = (buf: WebGLBuffer, name: string, size: number): void => {
      const loc = p.attrib(name);
      if (loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    bind(this.posBuf, 'aPos', 3);
    bind(this.norBuf, 'aNormal', 3);
    bind(this.colBuf, 'aColor', 3);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
    // House rule (see Starfield): drop our arrays so later programs with fewer
    // attributes never see a stale enabled array.
    for (const name of ['aPos', 'aNormal', 'aColor']) {
      const loc = p.attrib(name);
      if (loc >= 0) gl.disableVertexAttribArray(loc);
    }
  }

  /** The wormsign wake ribbon (round 7b). */
  private drawWake(
    proj: Mat4, view: Mat4, eye: Vec3, sky: SkyState, fogNear: number, fogFar: number,
  ): void {
    const gl = this.gl;
    const p = this.wakeProgram;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniform3f(
      p.uniform('uColor'),
      0.3 * (sky.lightTint[0] ?? 1),
      0.23 * (sky.lightTint[1] ?? 1),
      0.15 * (sky.lightTint[2] ?? 1),
    );
    gl.uniform1f(p.uniform('uAlpha'), 0.55 * this.wakeFade);
    gl.uniform3f(p.uniform('uCamPos'), eye[0], eye[1], eye[2]);
    gl.uniform3f(p.uniform('uFogColor'), sky.horizon[0], sky.horizon[1], sky.horizon[2]);
    gl.uniform1f(p.uniform('uFogNear'), fogNear);
    gl.uniform1f(p.uniform('uFogFar'), fogFar);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    // Pull toward the camera so the ribbon never z-fights the dunes.
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-2, -2);

    const bind = (buf: WebGLBuffer, name: string, size: number): void => {
      const loc = p.attrib(name);
      if (loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    bind(this.wakePosBuf, 'aPos', 3);
    bind(this.wakeEdgeBuf, 'aEdge', 1);
    bind(this.wakeFadeBuf, 'aFade', 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.wakeIdxBuf);
    gl.drawElements(gl.TRIANGLES, this.wakeIndexCount, gl.UNSIGNED_SHORT, 0);

    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    for (const name of ['aPos', 'aEdge', 'aFade']) {
      const loc = p.attrib(name);
      if (loc >= 0) gl.disableVertexAttribArray(loc);
    }
  }

  /** The sand-spray plume (round 7b): pooled point sprites, depth-tested. */
  private drawSpray(proj: Mat4, view: Mat4, sky: SkyState, viewH: number, fovRad: number): void {
    const gl = this.gl;
    const p = this.sprayProgram;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniform1f(p.uniform('uScale'), viewH / (2 * Math.tan(fovRad / 2)));
    // Min-pixel floor so the plume reads from the globe camera (~3.8 km) where
    // a true-scale grain is sub-pixel.
    gl.uniform1f(p.uniform('uMinPx'), 4);
    gl.uniform3f(
      p.uniform('uColor'),
      0.72 * (sky.lightTint[0] ?? 1),
      0.62 * (sky.lightTint[1] ?? 1),
      0.47 * (sky.lightTint[2] ?? 1),
    );

    gl.bindBuffer(gl.ARRAY_BUFFER, this.sprayPosBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.sprayPos.subarray(0, this.sprayN * 3));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spraySizeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.spraySize.subarray(0, this.sprayN));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sprayAlphaBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.sprayAlpha.subarray(0, this.sprayN));

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    const bind = (buf: WebGLBuffer, name: string, size: number): void => {
      const loc = p.attrib(name);
      if (loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    bind(this.sprayPosBuf, 'aPos', 3);
    bind(this.spraySizeBuf, 'aSize', 1);
    bind(this.sprayAlphaBuf, 'aAlpha', 1);
    gl.drawArrays(gl.POINTS, 0, this.sprayN);

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    for (const name of ['aPos', 'aSize', 'aAlpha']) {
      const loc = p.attrib(name);
      if (loc >= 0) gl.disableVertexAttribArray(loc);
    }
  }
}

/** Identity model matrix (the worm is built in world space). */
const IDENTITY: Mat4 = (() => {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
})();