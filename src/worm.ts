/**
 * Round 7 — the sandworm (PLAN.md §5 item 7, §7 decisions 4 and 5).
 *
 * A ~200 m segmented tube swept along a spline: the head moves on a computed
 * path (cruise 15 m/s, burst 30 m/s, accel 4 m/s² — decision 4: kinematics
 * integrated per substep, nothing tweened) and the trailing segments chase the
 * head's recorded path history (classic snake follow), so the whole body
 * undulates. The tube mesh (26 rings × 12 radial = 312 verts + 2 cap centres)
 * is rebuilt every frame into dynamic GL buffers.
 *
 * Undulation — the formula (computed, not tweened):
 *   ring offset(s, t) = A(s) · sin(k·s − phase(t))
 *   A(s)  = 0.55·R · (0.55 + 0.45·s/L)   — amplitude tied to body radius R
 *   k     = 2π / 42 m                    — ≈5 waves along the 200 m body
 *   phase += k · c · dt  with c = 1.6·v_head
 * The wave therefore travels DOWN the body at a fixed multiple of the head
 * speed, and its temporal frequency f = c / 42 Hz is derived from the current
 * speed every frame (cruise 15 m/s → 0.57 Hz, burst 30 m/s → 1.14 Hz).
 *
 * Emergence / submersion: a rise front sweeps the body head-first over a
 * 30 m span; rings below the front sit ~2.6·R under the sand (the terrain
 * depth buffer hides them) and a fully submerged worm is not drawn and not
 * collidable. Dives are head-first too.
 *
 * Summons (§4): (a) reckless 10 s inside → the worm surfaces ~180 m from the
 * player and CHASES at burst speed; (b) a glass tap → spectacle at a random
 * dish spot for 30–60 s (loops, rears, bursts), then submerges. Round 8 splits
 * taps 50/50 with the storm; for now a tap always makes a worm.
 *
 * Threat (decision 5): on sand, head within 14 m = swallow = death → fade to
 * black (~0.8 s) → respawn at the spawn point (the flagged assumption), worm
 * submerges and despawns. On the rocks (rockMaskAt > 0.5, caves included) the
 * worm cannot kill: it closes in, LOOMS for 10 s (rears up near the player,
 * slow undulation), then crawls back into the sand.
 *
 * Audio hooks stay stubs (round 9): the state machine is the only hook a
 * future audio module subscribes to.
 */

import type { GL, Program } from './gl/renderer';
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

const CRUISE = 15;
const BURST = 30;
const ACCEL = 4;
/** Chase steering rate (rad/s). */
const TURN_RATE = 0.9;
/** Spectacle turning is gentler (looping arcs). */
// Gentle arcs: at 15 m/s a 0.10 rad/s turn is a ~150 m radius — the 200 m
// body sweeps long flowing curves across the dish instead of coiling into a
// blob (0.32 rad/s gave a 47 m loop the outside camera read as a lump).
const SPECTACLE_TURN = 0.1;
/** Emergence is a slow rise; the dive keeps a slow forward crawl. */
const EMERGE_SPEED = 7;
const DIVE_SPEED = 5;

// --- undulation (formula documented in the header) ----------------------------

const WAVE_MULT = 1.6;
const WAVE_LEN = 42;
const WAVE_K = TAU / WAVE_LEN;
const WAVE_AMP = 0.55 * BODY_R;

// --- emergence / submersion ----------------------------------------------------

const EMERGE_S = 2.2;
const DIVE_S = 1.6;
/** Metres of body over which the rise front sweeps (head-first). */
const RISE_SPAN = 30;
/** How far a submerged ring sits below the sand (hidden by terrain depth). */
const SUBMERGED_DROP = 2.6;

// --- threat (decision 5) --------------------------------------------------------

const CATCH_RANGE = 14;
/** On rocks the catch converts to a loom this far out (no kill). */
const LOOM_TRIGGER = 120;
/** Where the loom parks and rears up. */
const LOOM_DIST = 16;
/** Approach speed cap while looming, and the (stronger) brake rate that lets
 *  the speed law below settle the worm at the park distance instead of
 *  braking past the player at the plain ACCEL rate. */
const LOOM_APPROACH = 14;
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

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

interface SpecMove {
  kind: 'arc' | 'straight' | 'rear';
  dur: number;
  /** Arc turn direction (±1); alternating arcs draw a flowing S over the dish. */
  dir?: number;
}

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
  /** Emergence progress: 0 submerged … 1 fully up. */
  private e = 0;
  /** Undulation phase accumulator (rad); advances at k·c·dt. */
  private phase = 0;
  /** Rear-up factor 0..1 (loom / spectacle rears). */
  private rear = 0;
  /** Spectacle cruise altitude: the tap-summoned worm arcs above the dunes so
   *  it reads through the glass; chase/loom worms keep it at 0 (sand-hugging). */
  private cruiseTarget = 0;
  private cruiseLift = 0;
  /** Drawn-radius inflation for far cameras (see draw()). */
  private renderScale = 1;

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
  }

  // --- public API -----------------------------------------------------------------

  /**
   * Summon the worm. 'reckless': surfaces ~180 m from the player and chases
   * (burst speed). 'tap': spectacle at a random dish spot for 30–60 s. Ignored
   * while any worm is already active (one worm at a time).
   */
  summon(reason: WormReason): void {
    if (this.state !== 'idle') return;
    this.summonSeq++;
    const rand = mulberry32(90210 + this.summonSeq * 7919);
    this.reason = reason;
    this.e = 0;
    this.speed = 0;
    this.rear = 0;
    this.cruiseLift = 0;
    this.cruiseTarget = reason === 'tap' ? 450 : 0;
    this.phase = 0;
    this.chaseT = 0;
    this.loomT = 0;
    this.pathAcc = 0;
    this.path.length = 0;
    this.specMoves = [];
    this.specIdx = 0;
    this.specT = 0;

    if (reason === 'reckless') {
      // Surface near the player, facing them.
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
    }

    this.headY = this.terrain.heightAt(this.headX, this.headZ);
    this.prefillPath();
    this.state = 'emerging';
  }

  /** One fixed substep (main.ts runs the existing 120 Hz loop). */
  update(dt: number): void {
    if (this.state === 'idle') return;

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

    switch (this.state) {
      case 'emerging': {
        targetSpeed = EMERGE_SPEED;
        if (this.e >= 1) this.state = 'chasing';
        break;
      }
      case 'chasing': {
        if (this.reason === 'tap') {
          // Spectacle: scripted moves; the debug state stays 'chasing'.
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
            targetSpeed = 6;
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
        // Reckless chase: burst toward the player.
        targetSpeed = BURST;
        desired = toPlayer;
        this.chaseT += dt;
        const onRocks = rockMaskAt(pp[0], pp[2]) > 0.5;
        if (this.e >= 0.85 && dist < CATCH_RANGE) {
          if (this.hooks.mode() !== 'inside') {
            this.startDive(); // nobody inside to swallow
          } else if (onRocks) {
            this.state = 'looming';
            this.loomT = 0;
          } else {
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
        rearTarget = 1;
        desired = toPlayer;
        // Speed fades to zero at the park distance (dist − LOOM_DIST)·1.2, so
        // the worm settles ~LOOM_DIST out and rears there instead of braking
        // past the player (a 30 m/s chase needs 112 m to stop at ACCEL).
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
    this.cruiseLift += (this.cruiseTarget - this.cruiseLift) * Math.min(1, dt * 0.9);

    // Emergence / submersion progress.
    if (this.state === 'emerging') {
      this.e = Math.min(1, this.e + dt / EMERGE_S);
      if (this.e >= 1) this.state = 'chasing';
    } else if (this.state === 'diving') {
      this.e = Math.max(0, this.e - dt / DIVE_S);
      if (this.e <= 0) {
        // Submerged and gone: not drawn, not collidable, ready to summon.
        this.state = 'idle';
        this.path.length = 0;
        this.speed = 0;
      }
    }
  }

  /** Debug snapshot (window.arrakis.worm()). */
  info(): WormInfo {
    return {
      state: this.state,
      pos: [this.headX, this.headY + BODY_R, this.headZ],
      speed: this.speed,
      freq: (WAVE_MULT * this.speed) / WAVE_LEN,
      depth: 1 - this.e,
    };
  }

  /**
   * Draw the tube (terrain program: aPos/aNormal/aColor, graded tint, fog).
   * Skipped entirely while submerged. Rings below the sand are drawn too and
   * hidden by the terrain's depth — the rise front then reads as the body
   * piercing the surface.
   *
   * `viewH`/`fovRad`/`minPx` drive a pure-visibility aid: from the globe
   * camera (~3.8 km out) a 4.8 m tube is under one pixel, so the DRAWN radius
   * is inflated just enough to stay ≥ `minPx` wide (device px). The physics,
   * threat ranges and the inside-view tube keep the true BODY_R.
   */
  draw(
    proj: Mat4, view: Mat4, eye: Vec3, sky: SkyState, fogNear: number, fogFar: number,
    viewH: number, fovRad: number, minPx: number,
  ): void {
    if (this.state === 'idle' || this.e <= 0.002) return;
    const dist = Math.hypot(eye[0] - this.headX, eye[1] - this.headY, eye[2] - this.headZ);
    const pxPerM = viewH / (2 * Math.tan(fovRad / 2) * Math.max(1, dist));
    this.renderScale = Math.max(1, minPx / 2 / pxPerM / BODY_R);
    this.rebuild();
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

  // --- internals --------------------------------------------------------------------

  private startDive(): void {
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
   * Emerging: the up-region grows head-first, f = e·(L+SPAN) sweeping 0→L+SPAN.
   * Diving: the down-region grows head-first, g = (1−e)·(L+SPAN) sweeping
   * 0→L+SPAN (the head submerges first, the body follows).
   */
  private ringRiseAt(s: number): number {
    if (this.state === 'diving') {
      const g = (1 - this.e) * (BODY_LEN + RISE_SPAN);
      return 1 - clamp01((g - s) / RISE_SPAN);
    }
    const f = this.e * (BODY_LEN + RISE_SPAN);
    return clamp01((f - s) / RISE_SPAN);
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

  /** Rebuild the tube mesh in world space (every frame while visible). */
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
      // amplitude follows the render scale, so at globe distance (where the
      // radius is min-pixel-inflated) the body still reads as an undulating
      // snake instead of a straight fat sausage.
      const amp = WAVE_AMP * (0.55 + 0.45 * (s / BODY_LEN)) * ampScale * this.renderScale;
      const off = amp * Math.sin(WAVE_K * s - this.phase);

      // Vertical: rise front lifts the ring out of the sand; submerged rings
      // sit SUBMERGED_DROP·R below it (terrain depth hides them).
      const groundY = this.terrain.heightAt(px, pz);
      const lift = BODY_R * (1.02 * rise - SUBMERGED_DROP * (1 - rise));
      // Rear-up: the head lifts over the body while looming/rearing.
      const rp = Math.max(0, 1 - s / REAR_SPAN);
      const rearLift = this.rear * REAR_H * rp * rp;

      // Spectacle: a vertical undulation on top of the horizontal wave. The
      // outside camera looks down ~30°, so a purely horizontal wave
      // foreshortens into a blob; the vertical sine makes the lifted body
      // read as an undulating rope (amplitude scales with the cruise lift, so
      // ground-hugging chase/loom worms are unaffected).
      const vert = this.cruiseLift * 0.045 * Math.sin(WAVE_K * s - this.phase);

      const cx = px + nx * off;
      const cz = pz + nz * off;
      const cy = groundY + lift + rearLift + (this.cruiseLift + vert) * rise;

      // Radius profile: slightly wider head, tapered tail.
      const headF =
        s >= HEAD_WIDEN_END
          ? 1
          : s < 10
            ? HEAD_WIDEN
            : 1 + (HEAD_WIDEN - 1) * (1 - (s - 10) / (HEAD_WIDEN_END - 10));
      const tailF = 1 - 0.62 * Math.pow(s / BODY_LEN, 1.8);
      const r = BODY_R * headF * tailF * this.renderScale;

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
}

/** Identity model matrix (the worm is built in world space). */
const IDENTITY: Mat4 = (() => {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
})();
