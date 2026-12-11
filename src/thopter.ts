/**
 * Round 7d — the Atreides ornithopter ("thopter"), the desert's dragonfly.
 *
 * Research (see PLAN.md round 7d): Villeneuve's 'thopter is "muscular … a
 * dragonfly and a helicopter" — an angular, chunky military hull carrying
 * eight slender fully-articulated wings in two pairs per side, parked with
 * all eight tucked against the hull and folded to "beetle stubs" in a dive
 * (Herbert's novel; the full-size practical mockups were 10-13 m and 11-13 t).
 * DNEG animated the wings in figure-eights like a bird, ~30 beats a second,
 * with motion blur that asymmetric-blinks when banking. This module is the
 * craft's body, its arcade flight model and its parking place; the wing
 * figure-eight animation and the synthesized sound recipe (the film sound
 * team's beetle-wings + cat-purr + canvas-strap blend) land in the next
 * chunks.
 *
 * Placement (user request, round 7c-6/7d): the craft waits at the midpoint
 * between the spawn and the NEAREST CLIFF FACE — not the mask-0.5 sand line,
 * which would put a 11 m craft ~5 m from the walker. `findPad` scans rings
 * around the spawn for the closest steep-slope rock sample (a real wall, not
 * the talus apron) and stands the craft half-way there, facing the massifs.
 * The pad is seed-independent of the dunes, so the storm reseed re-seats the
 * craft on the regenerated surface (`reseat`) instead of moving it.
 *
 * Flight model (user decision: airplane-style, "w pulls upward, s dives"):
 * auto-throttle cruise, W/S pitch (clamped ±41°, auto-levels when released),
 * A/D banked yaw with a visual roll, vertical auto take-off on boarding.
 * The walker is frozen while aboard; the craft never leaves the dish
 * (horizontal clamp + a 220 m ceiling under the glass).
 *
 * Geometry: hand-lofted hexagonal hull sections (nose → cockpit → tail boom),
 * a dark canopy wedge, a swept vertical fin and horizontal stabilizers; the
 * eight wings are slender cambered diamonds built twice (right/left, mirrored
 * with recomputed flat normals) and drawn eight times with per-wing model
 * matrices — one static hull mesh + two static wing meshes, nine draw calls,
 * all under the terrain program (graded light + fog, culling off like the
 * boulders so a winding slip can never hide a part).
 */

import { Mesh, type GL, type MeshAttrib, type Program } from './gl/renderer';
import { multiply, rotateX, rotateY, rotateZ, translate, type Mat4, type Vec3 } from './gl/math';
import { mulberry32 } from './rand';
import { DISH_RADIUS, rockMaskAt, spawnPoint, type Terrain } from './terrain';

export type ThopterState = 'parked' | 'takeoff' | 'flying' | 'landed';

/** Debug-handle snapshot (window.arrakis.thopter()). */
export interface ThopterInfo {
  state: ThopterState;
  pos: [number, number, number];
  /** Ground speed in m/s. */
  speed: number;
  heading: number;
  pitch: number;
  roll: number;
  /** Height above the local surface (metres). */
  alt: number;
}

/** Where the craft waits: the pad itself and the cliff face it faces. */
export interface ThopterPad {
  x: number;
  z: number;
  /** Heading that faces the cliff (forward = (sin h, 0, −cos h)). */
  heading: number;
  cliffX: number;
  cliffZ: number;
}

// --- flight model ---------------------------------------------------------------

/** Auto-throttle cruise (the films read fast and agile; 20 m/s ≈ 72 km/h). */
const CRUISE = 20;
/** Speed ease rate (m/s²) toward the cruise target. */
const SPEED_ACCEL = 5;
/** Vertical auto take-off: climb rate and the altitude hand-over to manual. */
const CLIMB_RATE = 6;
const TAKEOFF_ALT = 18;
/** Pitch: rate, clamp (±41°) and the no-input auto-level rate. */
const PITCH_RATE = 1.15;
const PITCH_LIMIT = 0.72;
const AUTOLEVEL = 0.55;
/** Banked yaw: rate and the visual roll it eases toward. */
const YAW_RATE = 0.95;
const ROLL_MAX = 0.55;
const ROLL_EASE = 3.2;
/** Belly clearance when parked/landed (gear height, metres). */
const GEAR_H = 0.95;
/** "Won't fly out of the ball": horizontal clamp and the ceiling. */
const DISH_CLAMP_T = DISH_RADIUS - 25;
const CEILING = 220;
/** Gradient probe half-width for the pad scan (metres). */
const PAD_H = 2.5;
/** A pad sample counts as cliff face above this tan (≈50°). */
const WALL_TAN = 1.2;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Central-difference slope of the finished field (same probe as rocks.ts). */
const slopeAt = (t: Terrain, x: number, z: number): number => {
  const gx = (t.heightAt(x + PAD_H, z) - t.heightAt(x - PAD_H, z)) / (2 * PAD_H);
  const gz = (t.heightAt(x, z + PAD_H) - t.heightAt(x, z - PAD_H)) / (2 * PAD_H);
  return Math.hypot(gx, gz);
};

/**
 * The parking place: the midpoint between the spawn and the nearest cliff
 * face. Rings outward from the spawn; the first ring that yields a steep rock
 * sample wins (closest face first). The midpoint is then nudged so it stays
 * on walkable ground and clear of the spawn itself.
 */
export const findPad = (terrain: Terrain): ThopterPad => {
  const [sx, sz] = spawnPoint();
  let cliff: { x: number; z: number } | null = null;
  for (let r = 16; r <= 340 && cliff === null; r += 6) {
    for (let k = 0; k < 96; k++) {
      const a = (k / 96) * Math.PI * 2;
      const x = sx + Math.cos(a) * r;
      const z = sz + Math.sin(a) * r;
      if (Math.hypot(x, z) > DISH_RADIUS - 40) continue;
      if (rockMaskAt(x, z) < 0.55) continue;
      if (slopeAt(terrain, x, z) < WALL_TAN) continue;
      cliff = { x, z };
      break;
    }
  }
  if (cliff === null) cliff = { x: sx + 200, z: sz }; // unreachable in practice
  // Midpoint, facing the cliff.
  let mx = (sx + cliff.x) / 2;
  let mz = (sz + cliff.z) / 2;
  // Nudge toward the spawn until the pad sits on walkable ground and clears
  // the spawn by a craft-length (the midpoint of a close face can be tight).
  for (let i = 0; i < 24; i++) {
    const dSpawn = Math.hypot(mx - sx, mz - sz);
    const dCliff = Math.hypot(cliff.x - mx, cliff.z - mz);
    if (slopeAt(terrain, mx, mz) < 0.45 && dSpawn >= 14 && dCliff >= 12) break;
    // Step toward whichever end keeps the pad on sand: prefer away from rock.
    const ux = (mx - cliff.x) / Math.max(1e-6, dCliff);
    const uz = (mz - cliff.z) / Math.max(1e-6, dCliff);
    mx += ux * 3;
    mz += uz * 3;
  }
  const heading = Math.atan2(cliff.x - mx, -(cliff.z - mz));
  return { x: mx, z: mz, heading, cliffX: cliff.x, cliffZ: cliff.z };
};

// --- geometry -------------------------------------------------------------------

const ATTRS: MeshAttrib[] = [
  { name: 'aPos', size: 3 },
  { name: 'aNormal', size: 3 },
  { name: 'aColor', size: 3 },
];

/** Atreides grey-green hull, darker belly, dark canopy glass. */
const HULL: Vec3 = [0.31, 0.32, 0.27];
const BELLY: Vec3 = [0.19, 0.2, 0.17];
const CANOPY: Vec3 = [0.09, 0.11, 0.13];
const WING_MEMBRANE: Vec3 = [0.34, 0.31, 0.26];

interface GeoParts {
  pos: number[];
  nor: number[];
  col: number[];
  idx: number[];
}

const pushTri = (
  g: GeoParts,
  a: Vec3,
  b: Vec3,
  c: Vec3,
  color: Vec3,
  shade = 1,
): void => {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl;
  ny /= nl;
  nz /= nl;
  const base = g.pos.length / 3;
  for (const v of [a, b, c]) {
    g.pos.push(v[0], v[1], v[2]);
    g.nor.push(nx, ny, nz);
    g.col.push(color[0] * shade, color[1] * shade, color[2] * shade);
  }
  g.idx.push(base, base + 1, base + 2);
};

/** Loft a list of hexagonal cross-sections (z, halfWidth, halfHeight, centerY). */
const loftHull = (
  g: GeoParts,
  sections: [number, number, number, number][],
  colorAt: (z: number, ny: number) => Vec3,
  seed: number,
): void => {
  const rand = mulberry32(seed);
  const ANGLES = [30, 90, 150, 210, 270, 330].map((d) => (d * Math.PI) / 180);
  const ring = (s: [number, number, number, number]): Vec3[] =>
    ANGLES.map((a) => [s[1] * Math.cos(a), s[2] * Math.sin(a) + s[3], s[0]]);
  const rings = sections.map(ring);
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i]!;
    const r1 = rings[i + 1]!;
    const zMid = (sections[i]![0] + sections[i + 1]![0]) / 2;
    for (let j = 0; j < 6; j++) {
      const jn = (j + 1) % 6;
      const a = r0[j]!;
      const b = r0[jn]!;
      const c = r1[jn]!;
      const d = r1[j]!;
      // Two triangles per quad; flat-shaded per triangle with panel variation.
      const ny = (a[1] + b[1] + c[1] + d[1]) / 4 - (sections[i]![3] + sections[i + 1]![3]) / 2;
      const shade = 0.9 + 0.2 * rand();
      pushTri(g, a, c, b, colorAt(zMid, ny > 0 ? 0.4 : -0.4), shade);
      pushTri(g, a, d, c, colorAt(zMid, ny > 0 ? 0.4 : -0.4), shade);
    }
  }
};

/** The hull: nose → cockpit → tail boom, lofted + caps + fin + stabilizers. */
const buildHull = (): GeoParts => {
  const g: GeoParts = { pos: [], nor: [], col: [], idx: [] };
  const colorAt = (z: number, ny: number): Vec3 => {
    // Belly faces read darker; a subtle panel line every ~2.5 m of length.
    const panel = 0.94 + 0.12 * (0.5 + 0.5 * Math.sin(z * 2.4));
    const base = ny < 0 ? BELLY : HULL;
    return [base[0] * panel, base[1] * panel, base[2] * panel];
  };
  const sections: [number, number, number, number][] = [
    [-5.6, 0.18, 0.15, -0.05], // nose
    [-4.9, 0.75, 0.5, 0],
    [-3.4, 1.12, 0.85, 0],
    [-1.2, 1.3, 1.1, 0.05], // midship (widest)
    [1.0, 1.22, 1.0, 0.05],
    [2.8, 0.75, 0.62, 0],
    [4.4, 0.38, 0.32, 0.05], // tail boom
    [5.8, 0.14, 0.14, 0.15],
  ];
  loftHull(g, sections, colorAt, 77);
  // Nose + tail caps (fans to a point).
  const nose: Vec3 = [0, -0.05, -6.15];
  const tail: Vec3 = [0, 0.15, 6.25];
  const first = sections[0]!;
  const last = sections[sections.length - 1]!;
  const fan = (ring: Vec3[], apex: Vec3, color: Vec3): void => {
    for (let j = 0; j < ring.length; j++) {
      pushTri(g, apex, ring[j]!, ring[(j + 1) % ring.length]!, color, 0.95);
    }
  };
  fan(
    [30, 90, 150, 210, 270, 330].map((d) => {
      const a = (d * Math.PI) / 180;
      return [first[1] * Math.cos(a), first[2] * Math.sin(a) + first[3], first[0]] as Vec3;
    }),
    nose,
    HULL,
  );
  fan(
    [30, 90, 150, 210, 270, 330].map((d) => {
      const a = (d * Math.PI) / 180;
      return [last[1] * Math.cos(a), last[2] * Math.sin(a) + last[3], last[0]] as Vec3;
    }),
    tail,
    BELLY,
  );
  // Canopy: a dark glass wedge over the cockpit (z −4.7 … −2.2).
  const canopy: [number, number, number, number][] = [
    [-4.7, 0.14, 0.1, 0.92],
    [-3.9, 0.55, 0.42, 1.02],
    [-2.7, 0.5, 0.34, 0.94],
    [-2.2, 0.18, 0.12, 0.82],
  ];
  loftHull(g, canopy, () => CANOPY, 78);
  // Canopy end caps.
  const cFirst = canopy[0]!;
  const cLast = canopy[canopy.length - 1]!;
  const ringOf = (s: [number, number, number, number]): Vec3[] =>
    [30, 90, 150, 210, 270, 330].map((d) => {
      const a = (d * Math.PI) / 180;
      return [s[1] * Math.cos(a), s[2] * Math.sin(a) + s[3], s[0]] as Vec3;
    });
  fan(ringOf(cFirst), [0, 0.95, -5.0], CANOPY);
  fan(ringOf(cLast), [0, 0.85, -2.0], CANOPY);
  // Vertical fin: a swept-back wedge at the tail (thin box, flat-shaded).
  const fin: Vec3[] = [
    [-0.07, 0.5, 3.4], [0.07, 0.5, 3.4], // base front L/R
    [-0.07, 0.45, 6.1], [0.07, 0.45, 6.1], // base rear L/R
    [-0.05, 2.5, 5.7], [0.05, 2.5, 5.7], // top front L/R
    [-0.05, 2.4, 6.3], [0.05, 2.4, 6.3], // top rear L/R
  ];
  const [bfL, bfR, brL, brR, tfL, tfR, trL, trR] = fin;
  // left side, right side, top, leading edge, trailing edge, bottom
  pushTri(g, bfL!, tfL!, trL!, HULL, 0.9);
  pushTri(g, bfL!, trL!, brL!, HULL, 0.9);
  pushTri(g, bfR!, trR!, tfR!, HULL, 1.05);
  pushTri(g, bfR!, brR!, trR!, HULL, 1.05);
  pushTri(g, tfL!, tfR!, trR!, HULL, 1.15);
  pushTri(g, tfL!, trR!, trL!, HULL, 1.15);
  pushTri(g, bfL!, bfR!, tfR!, HULL, 0.8);
  pushTri(g, bfL!, tfR!, tfL!, HULL, 0.8);
  pushTri(g, brL!, trR!, bfR!, BELLY, 0.85);
  pushTri(g, brL!, trL!, trR!, BELLY, 0.85);
  pushTri(g, bfL!, brL!, brR!, BELLY, 0.7);
  pushTri(g, bfL!, brR!, bfR!, BELLY, 0.7);
  // Horizontal stabilizers: one thin triangle per side at z ≈ 4.6-5.6.
  pushTri(g, [0.2, 0.16, 4.2], [2.9, 0.1, 5.3], [0.2, 0.12, 5.6], HULL, 1.0);
  pushTri(g, [-0.2, 0.16, 4.2], [-0.2, 0.12, 5.6], [-2.9, 0.1, 5.3], HULL, 1.0);
  return g;
};

/** One slender cambered wing (span along +X), mirrored for the left side. */
const buildWing = (mirror: boolean): GeoParts => {
  const g: GeoParts = { pos: [], nor: [], col: [], idx: [] };
  const s = mirror ? -1 : 1;
  // Root chord → mid (camber up) → tip; a dragonfly's slender diamond, wide
  // enough at game scale to read as a membrane rather than a blade.
  const r0: Vec3 = [0, 0, -0.9 * s];
  const r1: Vec3 = [0, 0, 0.9 * s];
  const m0: Vec3 = [2.8 * s, 0.16, -0.7 * s];
  const m1: Vec3 = [2.8 * s, 0.06, 0.62 * s];
  const t0: Vec3 = [5.6 * s, 0.06, -0.3 * s];
  const t1: Vec3 = [5.6 * s, 0.02, 0.24 * s];
  const tris: [Vec3, Vec3, Vec3][] = [
    [r0, m0, m1],
    [r0, m1, r1],
    [m0, t0, t1],
    [m0, t1, m1],
  ];
  for (const [a, b, c] of tris) {
    // Mirrored wings reverse the winding so the flat normal still reads up.
    pushTri(g, a, c, b, WING_MEMBRANE, 1.0);
  }
  return g;
};

const toMesh = (gl: GL, g: GeoParts): Mesh =>
  new Mesh(
    gl,
    ATTRS,
    {
      aPos: new Float32Array(g.pos),
      aNormal: new Float32Array(g.nor),
      aColor: new Float32Array(g.col),
    },
    Uint16Array.from(g.idx),
  );

// --- wing rig -------------------------------------------------------------------

/** The eight wing roots (hull-local): two pairs per side, fore and aft. */
const WING_ROOTS: { x: number; y: number; z: number; side: 1 | -1; pair: 0 | 1 }[] = [
  { x: 1.12, y: 0.42, z: -2.1, side: 1, pair: 0 },
  { x: 1.12, y: 0.42, z: -0.8, side: 1, pair: 1 },
  { x: -1.12, y: 0.42, z: -2.1, side: -1, pair: 0 },
  { x: -1.12, y: 0.42, z: -0.8, side: -1, pair: 1 },
  { x: 1.12, y: 0.2, z: 0.7, side: 1, pair: 0 },
  { x: 1.12, y: 0.2, z: 2.0, side: 1, pair: 1 },
  { x: -1.12, y: 0.2, z: 0.7, side: -1, pair: 0 },
  { x: -1.12, y: 0.2, z: 2.0, side: -1, pair: 1 },
];

/**
 * The craft's model matrix from its attitude. Local frame: forward −Z, right
 * +X, up +Y (the player's yaw convention: forward = (sin h, 0, −cos h)).
 * Roll ρ > 0 banks right (the right wing drops): r′ = r·cos ρ − u·sin ρ.
 */
const craftMatrix = (pos: Vec3, heading: number, pitch: number, roll: number): Mat4 => {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  // Forward (pitched), right (level), up = right × forward.
  const f: Vec3 = [sh * cp, sp, -ch * cp];
  const r: Vec3 = [ch, 0, sh];
  const u: Vec3 = [
    r[1] * f[2] - r[2] * f[1],
    r[2] * f[0] - r[0] * f[2],
    r[0] * f[1] - r[1] * f[0],
  ];
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  // Bank about the forward axis.
  const rx = r[0] * cr - u[0] * sr;
  const ry = r[1] * cr - u[1] * sr;
  const rz = r[2] * cr - u[2] * sr;
  const ux = r[0] * sr + u[0] * cr;
  const uy = r[1] * sr + u[1] * cr;
  const uz = r[2] * sr + u[2] * cr;
  const m = new Float32Array(16);
  // Columns: right′, up′, −forward, position.
  m[0] = rx; m[1] = ry; m[2] = rz; m[3] = 0;
  m[4] = ux; m[5] = uy; m[6] = uz; m[7] = 0;
  m[8] = -f[0]; m[9] = -f[1]; m[10] = -f[2]; m[11] = 0;
  m[12] = pos[0]; m[13] = pos[1]; m[14] = pos[2]; m[15] = 1;
  return m;
};

// --- the craft -------------------------------------------------------------------

export class Ornithopter {
  state: ThopterState = 'parked';
  readonly pos: Vec3;
  heading: number;
  pitch = 0;
  roll = 0;
  speed = 0;

  private readonly terrain: Terrain;
  private readonly pad: ThopterPad;
  private readonly hullMesh: Mesh;
  private readonly wingR: Mesh;
  private readonly wingL: Mesh;
  /** Control axes in [-1, 1]: pitch (W=+1 pull up) and yaw (D=+1 right). */
  private pitchIn = 0;
  private yawIn = 0;
  private readonly keys = new Set<string>();
  private stickX = 0;
  private stickY = 0;
  private dbg = false;
  /** Take-off bookkeeping: the ground height under the pad. */
  private readonly padGround: number;
  /** Wing animation clock + fold factor (1 = tucked against the hull, the
   *  film's parked pose; 0 = spread and beating). */
  private wingPhase = 0;
  private fold = 1;

  constructor(gl: GL, terrain: Terrain, pad: ThopterPad) {
    this.terrain = terrain;
    this.pad = pad;
    this.padGround = terrain.heightAt(pad.x, pad.z);
    this.pos = [pad.x, this.padGround + GEAR_H, pad.z];
    this.heading = pad.heading;
    this.hullMesh = toMesh(gl, buildHull());
    this.wingR = toMesh(gl, buildWing(false));
    this.wingL = toMesh(gl, buildWing(true));
  }

  // --- lifecycle ---------------------------------------------------------------

  /** Boarding (main.ts fades, freezes the walker, then calls this). Only a
   *  parked craft is boardable — a landed one still has its pilot aboard. */
  board(): void {
    if (this.state !== 'parked') return;
    this.state = 'takeoff';
    this.speed = 0;
    this.pitch = 0;
    this.roll = 0;
  }

  /** Step out: the craft stays where it is, the walker appears beside it. */
  disembark(): void {
    this.state = 'parked';
    this.speed = 0;
    this.pitch = 0;
    this.roll = 0;
    this.clearInput();
  }

  /** Storm reseed: re-seat a grounded craft on the regenerated surface. */
  reseat(): void {
    if (this.state === 'parked' || this.state === 'landed') {
      this.pos[1] = this.terrain.heightAt(this.pos[0], this.pos[2]) + GEAR_H;
    }
  }

  clearInput(): void {
    this.keys.clear();
    this.stickX = 0;
    this.stickY = 0;
    this.dbg = false;
    this.pitchIn = 0;
    this.yawIn = 0;
  }

  // --- input -------------------------------------------------------------------

  keyDown(raw: string): void {
    this.dbg = false;
    this.keys.add(raw.toLowerCase());
  }

  keyUp(raw: string): void {
    this.keys.delete(raw.toLowerCase());
  }

  /** Round 7d hook: the twin sticks fly the craft while aboard. */
  setStick(x: number, y: number): void {
    this.dbg = false;
    this.stickX = x;
    this.stickY = y;
  }

  /** Headless override: set both axes directly until the next real input. */
  setInput(pitch: number, yaw: number): void {
    this.dbg = true;
    this.pitchIn = clamp(pitch, -1, 1);
    this.yawIn = clamp(yaw, -1, 1);
  }

  private axes(): [number, number] {
    if (this.dbg) return [this.pitchIn, this.yawIn];
    const k = this.keys;
    let p = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
    let y = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
    p += this.stickY;
    y += this.stickX;
    return [clamp(p, -1, 1), clamp(y, -1, 1)];
  }

  // --- simulation -----------------------------------------------------------------

  /** One fixed substep (main.ts runs the existing 120 Hz loop). */
  update(dt: number): void {
    if (this.state === 'parked') return;
    // Round 7d chunk 3: the wing clock runs whenever the craft is awake; the
    // fold eases toward tucked (landed) or spread (takeoff/flying). Parked
    // stays folded (the film's rest pose) and returns above.
    this.wingPhase += dt * (7 + this.speed * 0.35);
    const foldTarget = this.state === 'landed' ? 1 : 0;
    this.fold += (foldTarget - this.fold) * Math.min(1, dt * 2.5);
    const [pin, yin] = this.axes();

    if (this.state === 'takeoff') {
      // Vertical auto take-off: climb straight to the hand-over altitude.
      const targetY = this.padGround + TAKEOFF_ALT;
      this.pos[1] = Math.min(targetY, this.pos[1] + CLIMB_RATE * dt);
      this.pitch += (0 - this.pitch) * Math.min(1, dt * 3);
      this.roll += (0 - this.roll) * Math.min(1, dt * 3);
      if (this.pos[1] >= targetY - 0.3) this.state = 'flying';
      return;
    }

    if (this.state === 'landed') {
      // Resting: settle the attitude, wait to be exited.
      this.speed = 0;
      this.pitch += (0 - this.pitch) * Math.min(1, dt * 3);
      this.roll += (0 - this.roll) * Math.min(1, dt * 3);
      return;
    }

    // --- flying: airplane-style pitch, banked yaw, auto throttle ---
    if (pin !== 0) {
      this.pitch += pin * PITCH_RATE * dt;
    } else {
      // Auto-level: the nose eases back to level when the stick is centred.
      const d = -this.pitch;
      const step = AUTOLEVEL * dt;
      this.pitch += Math.abs(d) <= step ? d : Math.sign(d) * step;
    }
    this.pitch = clamp(this.pitch, -PITCH_LIMIT, PITCH_LIMIT);
    this.heading += yin * YAW_RATE * dt;
    // Bank into the turn (D = right = right wing down = roll > 0).
    const rollTarget = yin * ROLL_MAX;
    this.roll += (rollTarget - this.roll) * Math.min(1, dt * ROLL_EASE);

    this.speed += (CRUISE - this.speed) * Math.min(1, dt * (SPEED_ACCEL / CRUISE) * 4);

    const cp = Math.cos(this.pitch);
    const f: Vec3 = [Math.sin(this.heading) * cp, Math.sin(this.pitch), -Math.cos(this.heading) * cp];
    this.pos[0] += f[0] * this.speed * dt;
    this.pos[1] += f[1] * this.speed * dt;
    this.pos[2] += f[2] * this.speed * dt;

    // "Won't fly out of the ball": horizontal clamp + the ceiling.
    const r = Math.hypot(this.pos[0], this.pos[2]);
    if (r > DISH_CLAMP_T) {
      const s = DISH_CLAMP_T / r;
      this.pos[0] *= s;
      this.pos[2] *= s;
    }
    const g = this.terrain.heightAt(this.pos[0], this.pos[2]);
    if (this.pos[1] > g + CEILING) this.pos[1] = g + CEILING;

    // Cliffs are solid (round 7d, user decision): on steep ground the craft may
    // not sit at or below the surface. Push back along −gradient (downhill, away
    // from the rock) so a wall presses and slides instead of being flown through
    // — and never ride up over it the way a soft floor would. If it ever ends up
    // buried over a flat cap/bench (where the gradient is ~0 and can't push it
    // out), recover to just above the surface — the round-7c buried-trap pattern.
    if (this.pos[1] < g + 1.5) {
      if (slopeAt(this.terrain, this.pos[0], this.pos[2]) > WALL_TAN) {
        for (let i = 0; i < 8; i++) {
          const [gx, gz] = this.gradient(this.pos[0], this.pos[2]);
          const gl = Math.hypot(gx, gz) || 1;
          this.pos[0] -= (gx / gl) * 1.5;
          this.pos[2] -= (gz / gl) * 1.5;
          const g2 = this.terrain.heightAt(this.pos[0], this.pos[2]);
          if (this.pos[1] >= g2 + 1.5 || slopeAt(this.terrain, this.pos[0], this.pos[2]) <= WALL_TAN) break;
        }
      }
      const g2 = this.terrain.heightAt(this.pos[0], this.pos[2]);
      if (this.pos[1] < g2 - 0.5) this.pos[1] = g2 + 2.0;
    }

    // Landing (user decision: land anywhere): a nose-down descent that brings
    // the belly to gear height touches down on whatever surface is there —
    // sand, bench, cap-rock or chute. Level flight over a rising dune never
    // lands by surprise; only an explicit dive does.
    const g3 = this.terrain.heightAt(this.pos[0], this.pos[2]);
    if (this.pitch <= -0.02 && this.pos[1] <= g3 + GEAR_H + 0.3) {
      this.pos[1] = g3 + GEAR_H;
      this.state = 'landed';
      this.speed = 0;
      this.pitch = 0;
      this.roll = 0;
    }

    // Soft floor while flying: the belly never dips below gear height. Steep
    // ground is pushed back above; this keeps a gentle-ground skim from burying
    // the craft half a metre in the sand (level flight can't land by surprise).
    const g4 = this.terrain.heightAt(this.pos[0], this.pos[2]);
    if (this.pos[1] < g4 + GEAR_H) this.pos[1] = g4 + GEAR_H;
  }

  /** Horizontal terrain gradient (rise/run) by central differences. */
  private gradient(x: number, z: number): [number, number] {
    const gx =
      (this.terrain.heightAt(x + PAD_H, z) - this.terrain.heightAt(x - PAD_H, z)) / (2 * PAD_H);
    const gz =
      (this.terrain.heightAt(x, z + PAD_H) - this.terrain.heightAt(x, z - PAD_H)) / (2 * PAD_H);
    return [gx, gz];
  }

  // --- queries -------------------------------------------------------------------

  info(): ThopterInfo {
    const g = this.terrain.heightAt(this.pos[0], this.pos[2]);
    return {
      state: this.state,
      pos: [this.pos[0], this.pos[1], this.pos[2]],
      speed: this.speed,
      heading: this.heading,
      pitch: this.pitch,
      roll: this.roll,
      alt: this.pos[1] - g,
    };
  }

  /** The parking place (debug handle + the boulder exclusion). */
  padInfo(): ThopterPad {
    return this.pad;
  }

  /** Distance from (x, z) to the craft's ground track (the board pill). */
  nearXZ(x: number, z: number): number {
    return Math.hypot(this.pos[0] - x, this.pos[2] - z);
  }

  // --- rendering -------------------------------------------------------------------

  /** Nine draw calls: the hull + eight wings under the terrain program. */
  draw(
    gl: GL,
    program: Program,
    proj: Mat4,
    view: Mat4,
    eye: Vec3,
    tint: Vec3,
    lightDir: Vec3,
    fogCol: Vec3,
    fogNear: number,
    fogFar: number,
  ): void {
    const craft = craftMatrix(this.pos, this.heading, this.pitch, this.roll);
    program.use();
    gl.uniformMatrix4fv(program.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(program.uniform('uView'), false, view);
    gl.uniform3f(program.uniform('uColor'), tint[0], tint[1], tint[2]);
    gl.uniform3f(program.uniform('uLightDir'), lightDir[0], lightDir[1], lightDir[2]);
    gl.uniform3f(program.uniform('uCamPos'), eye[0], eye[1], eye[2]);
    gl.uniform3f(program.uniform('uFogColor'), fogCol[0], fogCol[1], fogCol[2]);
    gl.uniform1f(program.uniform('uFogNear'), fogNear);
    gl.uniform1f(program.uniform('uFogFar'), fogFar);
    // Culling off (the boulders' rule): a winding slip can never hide a part.
    gl.disable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    gl.uniformMatrix4fv(program.uniform('uModel'), false, craft);
    this.hullMesh.draw(program);
    // The eight wings: per-wing model matrix = craft · local rig.
    const fold = this.fold;
    for (let i = 0; i < WING_ROOTS.length; i++) {
      const w = WING_ROOTS[i]!;
      const local = this.wingLocal(w, fold);
      gl.uniformMatrix4fv(program.uniform('uModel'), false, multiply(craft, local));
      (w.side === 1 ? this.wingR : this.wingL).draw(program);
    }
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  /**
   * One wing's local matrix: root translate, then flap (about the span axis),
   * sweep (fore/aft) and feather (twist), mirrored for the left side.
   *
   * Round 7d chunk 3 — the figure-eight (DNEG animated the film's wings in a
   * figure-eight like a bird): flap and sweep run a quarter out of phase so the
   * tip traces a loop, and the feather twist reverses at the stroke ends the
   * way a real beating wing feathers. Fore/aft pairs are half a beat apart for
   * the staggered read. `fold` (1 parked/landed, 0 spread) tucks the wings
   * against the hull and damps the beat to nothing.
   */
  private wingLocal(
    w: { x: number; y: number; z: number; side: 1 | -1; pair: 0 | 1 },
    fold: number,
  ): Mat4 {
    const s = w.side;
    const ph = this.wingPhase + (w.pair === 0 ? 0 : Math.PI * 0.5);
    const open = 1 - fold;
    const flapBase = w.pair === 0 ? 0.1 : -0.05;
    const flap = (flapBase + 0.5 * Math.sin(ph)) * open;
    const sweep = 0.22 * Math.sin(ph + Math.PI / 2) * open;
    const twist = (0.14 + 0.3 * Math.sin(ph + Math.PI / 2)) * open;
    // Folded: wings tuck along the hull — swept back, flap down, root pulled in.
    return multiply(
      translate(w.x * (1 - 0.25 * fold), w.y, w.z + 0.9 * fold),
      multiply(rotateZ(flap * s), multiply(rotateY(sweep * s), rotateX(twist * s))),
    );
  }
}