/**
 * Round 4 — the desktop first-person controller (PLAN.md §5 item 4, §6.3, §7).
 *
 * One brisk walk at 2.5 m/s (PLAN §7 decision 3, no sprint), Earth gravity
 * 9.8 m/s² with a ~0.5 m hop (decision 7), yaw-only movement projection, a
 * short accel ramp for feel, reduced air control that keeps horizontal
 * momentum, a 50° walkable-slope cap with contour sliding (round-3 rock
 * spikes reach 48°), cave-aware ground (terrain heightfield, except inside a
 * cave volume where `caves.floorAt` takes over — the entrance craters drop
 * the walker onto the tube floor), the 10 s "reckless walk" timer (decision 3)
 * and a silent `onReckless` stub hook for round 7's worm.
 *
 * Input is structured so round 5's joysticks feed the same move vector: the
 * keyboard sets axes in [-1, 1] via `keyDown`/`keyUp`, `setStick(x, y)` adds
 * a second source into the same axes, and `update(dt)` runs at the existing
 * 120 Hz substep rate from main.ts.
 *
 * The controller is DOM-free: main.ts owns pointer lock / keyboard events and
 * calls `look(dx, dy)`, `jump()` and `keyDown/keyUp`.
 */

import type { CaveSystem } from './caves';
import type { Vec3 } from './gl/math';
import { boulderPushOut } from './rocks';
import { DISH_RADIUS, spawnPoint, type Terrain } from './terrain';

/** Brisk walk (PLAN §7 decision 3): one speed, no sprint. */
export const WALK_SPEED = 2.5;
/** Earth gravity and a ~0.5 m hop (PLAN §7 decision 7): v = √(2·g·h). */
const GRAVITY = 9.8;
const JUMP_SPEED = Math.sqrt(2 * GRAVITY * 0.5);
/** Accel ramp (~0.15 s to full speed) and reduced air control (×0.3). */
const RAMP_S = 0.15;
const AIR_CONTROL = 0.3;
/** Walkable slope cap tan(50°) — round-3 rock spikes reach 48°; steeper
 *  ground is slid along its contour instead of climbed (PLAN §6.3). */
const MAX_SLOPE_TAN = Math.tan((50 * Math.PI) / 180);
/** Step assist: snap to ground within 0.5 m; fall beyond that. */
const STEP_ASSIST = 0.5;
/** Cave floors snap for steps up to this size: `floorAt` takes the max over
 *  overlapping tube/chamber volumes, so it has ~1 m discontinuities where one
 *  volume's dominance changes — floor features, not ledges. Terrain keeps the
 *  0.5 m rule (the cave-entry drop must stay a drop). */
const CAVE_STEP = 1.5;
/** Anti-tunnel: clamp horizontal displacement per substep (the loop is 120 Hz). */
const MAX_SUBSTEP_DISP = 0.35;
/** Look sensitivity (rad/px, same as the globe drag-look) and pitch clamp. */
const LOOK_SENS = 0.005;
const PITCH_LIMIT = 1.4;
/** Reckless-run rule (PLAN §7 decision 3): continuous locomotion while
 *  horizontal speed > 0.1 m/s; reset after ≥ 1 s below that; 10 s summons. */
const RECKLESS_SPEED = 0.1;
const RECKLESS_GRACE_S = 1.0;
const RECKLESS_LIMIT_S = 10;
/** Keep the walker inside the dish — the glass curves up from the sand at
 *  the rim, so standing "through" it would read as a bug. */
const DISH_CLAMP = DISH_RADIUS - 2;
/** The cave-floor test point: ~1 m above the feet (round-4 spec). */
const FOOT_PROBE = 1.0;
/** Gradient probe half-width for the slope rule, metres. */
const GRAD_H = 1.0;

export class PlayerController {
  /** Feet position, world metres. */
  readonly pos: Vec3 = [0, 0, 0];
  yaw = 0;
  pitch = 0;
  /** True while standing on ground (snapped or landed). */
  grounded = false;

  private readonly terrain: Terrain;
  private readonly caves: CaveSystem;
  /** Round 7 wires this to the worm; silent stub until then (no toast). */
  private readonly onReckless: (() => void) | undefined;

  private vx = 0;
  private vz = 0;
  private vy = 0;
  private readonly keys = new Set<string>();
  /** Round 5's joysticks feed these into the same move axes (see inputAxes). */
  private stickX = 0;
  private stickY = 0;

  private reckless = 0;
  private idleS = 0;
  private recklessFired = false;

  constructor(terrain: Terrain, caves: CaveSystem, onReckless?: () => void) {
    this.terrain = terrain;
    this.caves = caves;
    this.onReckless = onReckless;
  }

  // --- lifecycle -------------------------------------------------------------

  /** Place the walker at the spawn, facing the rocky hills (PLAN §3). */
  reset(): void {
    const [sx, sz] = spawnPoint();
    this.teleport(sx, sz);
    this.yaw = Math.PI / 2;
    this.pitch = 0.12;
    this.reckless = 0;
    this.idleS = 0;
    this.recklessFired = false;
    this.keys.clear();
    this.stickX = 0;
    this.stickY = 0;
  }

  /** Put the player on the ground at (x, z) — cave floor if that column is
   *  inside a cave volume, else the terrain surface. Used by the debug handle
   *  (headless tests, and the worm/storm rounds' re-positioning). */
  teleport(x: number, z: number): void {
    const r = Math.hypot(x, z);
    if (r > DISH_CLAMP) {
      const s = DISH_CLAMP / r;
      x *= s;
      z *= s;
    }
    // Round 7c: never land inside a boulder.
    const [px, pz] = boulderPushOut(x, z);
    x = px;
    z = pz;
    const surface = this.terrain.heightAt(x, z);
    let y = surface;
    if (this.caves.inside(x, surface + FOOT_PROBE, z)) {
      const f = this.caves.floorAt(x, z);
      if (f > -Infinity) y = f;
    }
    this.pos[0] = x;
    this.pos[1] = y;
    this.pos[2] = z;
    this.vx = 0;
    this.vz = 0;
    this.vy = 0;
    this.grounded = true;
  }

  // --- input -------------------------------------------------------------------

  /** Mouse (or drag) look: yaw unclamped, pitch clamped to ±1.4 rad. */
  look(dx: number, dy: number): void {
    this.yaw += dx * LOOK_SENS;
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch - dy * LOOK_SENS));
  }

  /** Space: hop when grounded (~0.5 m, PLAN §7 decision 7). */
  jump(): void {
    if (!this.grounded) return;
    this.vy = JUMP_SPEED;
    this.grounded = false;
  }

  /** Keyboard input; the raw key is normalised to lower case here. */
  keyDown(raw: string): void {
    this.keys.add(raw.toLowerCase());
  }

  keyUp(raw: string): void {
    this.keys.delete(raw.toLowerCase());
  }

  /** Drop all held keys (window blur / mode switch — no stuck keys). */
  clearKeys(): void {
    this.keys.clear();
  }

  /** Round 5 hook: joystick axes in [-1, 1], added to the keyboard axes. */
  setStick(x: number, y: number): void {
    this.stickX = x;
    this.stickY = y;
  }

  // --- simulation ----------------------------------------------------------------

  /** One fixed substep (main.ts runs the existing 120 Hz loop). */
  update(dt: number): void {
    // --- horizontal intent: yaw only, never roll into movement (PLAN §6.3) ---
    const [ix, iy] = this.inputAxes();
    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    // forward = (sin yaw, 0, −cos yaw); right = (cos yaw, 0, sin yaw)
    let tx = (sy * iy + cy * ix) * WALK_SPEED;
    let tz = (-cy * iy + sy * ix) * WALK_SPEED;
    const tl = Math.hypot(tx, tz);
    if (tl > WALK_SPEED) {
      tx = (tx / tl) * WALK_SPEED;
      tz = (tz / tl) * WALK_SPEED;
    }

    // --- accel ramp; in the air only while pressing, keeping momentum ---
    const accel = (this.grounded ? 1 : AIR_CONTROL) * (WALK_SPEED / RAMP_S);
    const dvx = tx - this.vx;
    const dvz = tz - this.vz;
    const dl = Math.hypot(dvx, dvz);
    if (dl > 0 && (this.grounded || tl > 0)) {
      const stepLen = Math.min(dl, accel * dt);
      this.vx += (dvx / dl) * stepLen;
      this.vz += (dvz / dl) * stepLen;
    }

    // --- desired displacement, clamped per substep (anti-tunnel) ---
    let dx = this.vx * dt;
    let dz = this.vz * dt;
    const disp = Math.hypot(dx, dz);
    if (disp > MAX_SUBSTEP_DISP) {
      const s = MAX_SUBSTEP_DISP / disp;
      dx *= s;
      dz *= s;
    }

    const x0 = this.pos[0];
    const z0 = this.pos[2];
    const feetY = this.pos[1];
    let nx = x0 + dx;
    let nz = z0 + dz;

    // --- slope rule: too steep → slide along the contour, never climb ---
    // (Skipped inside a cave volume: the tube floor is walkable by design.)
    if (!this.caves.inside(nx, feetY + FOOT_PROBE, nz)) {
      const [gx, gz] = this.gradientTan(nx, nz);
      const gl = Math.hypot(gx, gz);
      if (gl > MAX_SLOPE_TAN) {
        if (gl > 1e-9) {
          // Project the displacement onto the contour (⊥ gradient).
          const ux = gx / gl;
          const uz = gz / gl;
          const along = dx * ux + dz * uz;
          dx -= along * ux;
          dz -= along * uz;
          nx = x0 + dx;
          nz = z0 + dz;
        } else {
          dx = 0;
          dz = 0;
          nx = x0;
          nz = z0;
        }
      }
    }

    // --- wall backstop: never climb (or tunnel into) ground above the limit ---
    const gNew = this.groundInfo(nx, nz, feetY);
    const newLimit = gNew.cave ? CAVE_STEP : STEP_ASSIST;
    if (gNew.y - feetY > newLimit) {
      nx = x0;
      nz = z0;
      dx = 0;
      dz = 0;
    }

    // --- boulders: round 7c scatter is solid stone — radial push-out.
    // Skipped inside a cave volume: the tubes run under boulder seats. ---
    if (!this.caves.inside(nx, feetY + FOOT_PROBE, nz)) {
      const [bx, bz] = boulderPushOut(nx, nz);
      nx = bx;
      nz = bz;
    }

    // --- dish clamp: stay inside the glass ---
    const r = Math.hypot(nx, nz);
    if (r > DISH_CLAMP) {
      const s = DISH_CLAMP / r;
      nx *= s;
      nz *= s;
    }
    this.pos[0] = nx;
    this.pos[2] = nz;

    // --- vertical: snap within the step assist, fall beyond it ---
    const ground = this.groundInfo(this.pos[0], this.pos[2], feetY);
    if (this.grounded) {
      const limit = ground.cave ? CAVE_STEP : STEP_ASSIST;
      if (Math.abs(ground.y - feetY) <= limit) {
        this.pos[1] = ground.y; // snap (step up or down within the limit)
      } else if (ground.y < feetY - limit) {
        this.grounded = false; // walked off a ledge / the cave-entry drop
      } else if (
        !ground.cave &&
        this.terrain.heightAt(this.pos[0], this.pos[2]) - feetY > 2.5
      ) {
        // Round 7c escape: buried outside a cave volume (walked off a tube
        // end). The wall backstop above would pin the walker underground
        // forever, so recover to the surface like the airborne net does.
        this.pos[1] = ground.y;
      }
      // Ground more than the limit ABOVE the feet at the surface (a cliff
      // base) cannot climb either — the backstop blocks the step in.
    }
    if (!this.grounded) {
      this.vy -= GRAVITY * dt;
      this.pos[1] += this.vy * dt;
      const g2 = this.groundInfo(this.pos[0], this.pos[2], this.pos[1]);
      if (this.pos[1] <= g2.y && g2.y - this.pos[1] <= 1.0) {
        // Land only when the ground is at or just below the feet: a ground
        // sample far ABOVE the feet means "underground outside a cave".
        this.pos[1] = g2.y;
        this.vy = 0;
        this.grounded = true;
      } else if (g2.y > this.pos[1] + 1.0) {
        // Ground far above the feet while airborne: the walker is inside the
        // rock mass outside any cave volume — a state no legitimate input
        // reaches (the wall backstop blocks horizontal entry, cave falls keep
        // the inside() probe true until landing). Recover to the surface
        // instead of falling forever.
        this.pos[1] = g2.y;
        this.vy = 0;
        this.grounded = true;
      }
    }

    // --- reckless timer (PLAN §7 decision 3): speed-based, so looking
    // around never counts; reset only after ≥ 1 s below 0.1 m/s. ---
    const hSpeed = Math.hypot(this.vx, this.vz);
    if (hSpeed > RECKLESS_SPEED) {
      this.reckless += dt;
      this.idleS = 0;
    } else {
      this.idleS += dt;
      if (this.idleS >= RECKLESS_GRACE_S) {
        this.reckless = 0;
        this.recklessFired = false;
      }
    }
    if (this.reckless >= RECKLESS_LIMIT_S && !this.recklessFired) {
      this.recklessFired = true;
      this.onReckless?.();
    }
  }

  // --- queries -------------------------------------------------------------------

  /** Horizontal speed in m/s (the reckless timer's input). */
  speed(): number {
    return Math.hypot(this.vx, this.vz);
  }

  /** Reckless-walk seconds accumulated since the last reset. */
  recklessSeconds(): number {
    return this.reckless;
  }

  // --- internals -------------------------------------------------------------------

  private inputAxes(): [number, number] {
    const k = this.keys;
    let ix = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
    let iy = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
    ix += this.stickX;
    iy += this.stickY;
    const cl = (v: number): number => Math.max(-1, Math.min(1, v));
    return [cl(ix), cl(iy)];
  }

  /** Horizontal terrain gradient (rise/run) by central differences. */
  private gradientTan(x: number, z: number): [number, number] {
    const gx = (this.terrain.heightAt(x + GRAD_H, z) - this.terrain.heightAt(x - GRAD_H, z)) / (2 * GRAD_H);
    const gz = (this.terrain.heightAt(x, z + GRAD_H) - this.terrain.heightAt(x, z - GRAD_H)) / (2 * GRAD_H);
    return [gx, gz];
  }

  /**
   * Ground under (x, z) for feet at `feetY`: the terrain heightfield, except
   * inside a cave volume (probe at feet + ~1 m), where the cave floor takes
   * over. `floorAt` returns −Infinity outside the system, so the cave branch
   * only ever applies where a volume actually contains the probe. `cave` tells
   * the caller which surface won (cave floors get the larger step limit).
   */
  private groundInfo(x: number, z: number, feetY: number): { y: number; cave: boolean } {
    const terrainH = this.terrain.heightAt(x, z);
    if (this.caves.inside(x, feetY + FOOT_PROBE, z)) {
      const f = this.caves.floorAt(x, z);
      if (f > -Infinity) return { y: f, cave: true };
    }
    return { y: terrainH, cave: false };
  }
}
