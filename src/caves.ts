/**
 * Round 3 — caves: the seeded tunnel graph under the rocky hills
 * (PLAN.md §5 item 3, §6.2).
 *
 * Chambers are noise-perturbed spheres (r 10-25 m) placed inside the rock
 * zone; passages are Catmull-Rom splines through noise-offset midpoints,
 * swept as tubes of varying radius (4-9 m). The graph grows from one seed
 * chamber (connected by construction) and is flood-fill validated. Where a
 * tunnel top approaches the rock surface an entrance is recorded: main.ts
 * has the terrain carve a shallow depression there (radius 8-12 m, depth
 * 6-10 m) and the tube mouth sits just below the crater floor, so a walker
 * reaches the mouth on foot.
 *
 * The analytic queries below (`floorAt`, `inside`, `depthAt`) are what round
 * 4's player walks on: floor = tunnel centre y − 0.75·radius, inside =
 * sphere/tunnel distance tests. Shading is dim but navigable (PLAN §7): the
 * cave material runs ambient ≈ 0.15 and vertex colours darken with distance
 * from the nearest entrance mouth. No light items, no inventory.
 */

import { Mesh, type GL, type MeshAttrib } from './gl/renderer';
import { mulberry32 } from './rand';
import { rockMaskAt, valueNoise2 } from './terrain';

const CAVE_SEED = 20261217;
const RADIAL = 12;          // tube radial segments (PLAN round-3 spec)
const RING_SPACING = 6;     // tube ring spacing, metres
const SAMPLE_SPACING = 3;   // spline sample spacing used by the queries

export interface Chamber {
  x: number;
  y: number;
  z: number;
  /** Base radius; the mesh perturbs it ±16% with noise. */
  r: number;
}

/** A surface entrance: the terrain carves a crater of this size here. */
export interface Entrance {
  x: number;
  z: number;
  /** Crater radius, metres (spec: 8-12). */
  radius: number;
  /** Crater depth, metres (spec: 6-10). */
  depth: number;
  /** World y of the tube top (the mouth) at this point. */
  mouthY: number;
  // --- round 4b: exit ramp corridor (see generateCaves / Terrain.entranceRamps) ---
  /** Ramp azimuth, unit xz: the walkable direction out of the mouth. */
  rampAx: number;
  rampAz: number;
  /** Perpendicular to the azimuth, unit xz. */
  rampPx: number;
  rampPz: number;
  /** Ramp length along the azimuth, metres (slope-targeted, see below). */
  rampL: number;
  /** Ramp start height = the tube floor at the mouth, metres. */
  rampY0: number;
  /** Ramp end height = the carved terrain at t = rampL, metres. */
  rampY1: number;
  /** Corridor half-widths: full ramp inside w0, blended out to w1. */
  rampW0: number;
  rampW1: number;
}

interface Passage {
  /** Centreline samples ≈ SAMPLE_SPACING apart, with the local tube radius. */
  xs: number[];
  ys: number[];
  zs: number[];
  rs: number[];
  length: number;
}

const MESH_ATTRS: MeshAttrib[] = [
  { name: 'aPos', size: 3 },
  { name: 'aNormal', size: 3 },
  { name: 'aColor', size: 3 },
];

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

// --- spline -----------------------------------------------------------------

type P3 = [number, number, number];

/** Catmull-Rom point on segment `s` (between pts[s] and pts[s+1]) at t. */
const catmullPt = (pts: P3[], s: number, t: number): P3 => {
  const n = pts.length;
  const p0 = pts[Math.max(0, s - 1)]!;
  const p1 = pts[s]!;
  const p2 = pts[Math.min(n - 1, s + 1)]!;
  const p3 = pts[Math.min(n - 1, s + 2)]!;
  const out: P3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const a = p0[c]!;
    const b = p1[c]!;
    const cc = p2[c]!;
    const d = p3[c]!;
    out[c] =
      0.5 *
      (2 * b +
        (-a + cc) * t +
        (2 * a - 5 * b + 4 * cc - d) * t * t +
        (-a + 3 * b - 3 * cc + d) * t * t * t);
  }
  return out;
};

/** Sample a spline into centreline samples with a radius profile. */
const sampleSpline = (pts: P3[], radiusAt: (u: number) => number): Passage => {
  const segs = pts.length - 1;
  const segLen: number[] = [];
  let total = 0;
  for (let s = 0; s < segs; s++) {
    const a = pts[s]!;
    const b = pts[s + 1]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    segLen.push(l);
    total += l;
  }
  const steps = Math.max(8, Math.round(total / SAMPLE_SPACING));
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const rs: number[] = [];
  let si = 0;
  let acc = 0;
  for (let k = 0; k <= steps; k++) {
    const target = (k / steps) * total;
    while (si < segs - 1 && acc + segLen[si]! < target) {
      acc += segLen[si]!;
      si++;
    }
    const l = segLen[si]!;
    const t = l > 0 ? clamp01((target - acc) / l) : 0;
    const p = catmullPt(pts, si, t);
    xs.push(p[0]);
    ys.push(p[1]);
    zs.push(p[2]);
    rs.push(radiusAt(k / steps));
  }
  return { xs, ys, zs, rs, length: total };
};

// --- generation --------------------------------------------------------------

export class CaveSystem {
  readonly chambers: Chamber[] = [];
  readonly passages: Passage[] = [];
  readonly entrances: Entrance[] = [];
  /** Generation time in ms (set at the end of generateCaves). */
  genMs = 0;

  /**
   * Walkable floor at (x, z) inside the cave system, or -Infinity outside
   * one. Chamber/tunnel floor = centre y − 0.75·radius (round-3 spec); where
   * volumes overlap the higher floor wins so nothing sinks through two.
   * Round 4b: inside an entrance's exit-ramp corridor the floor is ramped up
   * from the tube floor toward the terrain (shared with the terrain wedge),
   * so walking out of a mouth is a continuous climb, not a blocked step.
   */
  floorAt(x: number, z: number): number {
    const native = this.nativeFloorAt(x, z);
    if (native === -Infinity) return native;
    for (const e of this.entrances) {
      const dx = x - e.x;
      const dz = z - e.z;
      const t = dx * e.rampAx + dz * e.rampAz;
      if (t < 0 || t > e.rampL + 3) continue;
      const q = Math.abs(dx * e.rampPx + dz * e.rampPz);
      if (q > e.rampW1) continue;
      const ramp = e.rampY0 + (e.rampY1 - e.rampY0) * smooth01(t / e.rampL);
      const blend = smooth01((q - e.rampW0) / (e.rampW1 - e.rampW0));
      const ramped = ramp + (native - ramp) * blend;
      return native > ramped ? native : ramped;
    }
    return native;
  }

  /** Chambers + passages only, no exit-ramp corridor (used by planning —
   *  public because `planExitRamps` must not read the ramped floor it is
   *  about to plan: that would mix placeholder ramp values into its input). */
  nativeFloorAt(x: number, z: number): number {
    let best = -Infinity;
    for (const ch of this.chambers) {
      if (Math.hypot(x - ch.x, z - ch.z) < ch.r) {
        const f = ch.y - 0.75 * ch.r;
        if (f > best) best = f;
      }
    }
    for (const p of this.passages) {
      for (let i = 0; i < p.xs.length; i++) {
        const dx = x - p.xs[i]!;
        const dz = z - p.zs[i]!;
        const r = p.rs[i]!;
        if (dx * dx + dz * dz < r * r) {
          const f = p.ys[i]! - 0.75 * r;
          if (f > best) best = f;
        }
      }
    }
    return best;
  }

  /** True when (x, y, z) is inside a chamber sphere or a passage tube. */
  inside(x: number, y: number, z: number): boolean {
    for (const ch of this.chambers) {
      const d = Math.hypot(x - ch.x, y - ch.y, z - ch.z);
      if (d < ch.r) return true;
    }
    for (const p of this.passages) {
      for (let i = 0; i < p.xs.length; i++) {
        const r = p.rs[i]! * 0.95;
        const dx = x - p.xs[i]!;
        const dy = y - p.ys[i]!;
        const dz = z - p.zs[i]!;
        if (dx * dx + dy * dy + dz * dz < r * r) return true;
      }
    }
    return false;
  }

  /** Distance from (x, y, z) to the nearest entrance mouth — the depth the
   *  cave shading darkens with (PLAN §6.2). */
  depthAt(x: number, y: number, z: number): number {
    let best = Infinity;
    for (const e of this.entrances) {
      const d = Math.hypot(x - e.x, y - e.mouthY, z - e.z);
      if (d < best) best = d;
    }
    return best;
  }

  /**
   * Whether the cave meshes are worth drawing for an eye at `eye` (round-3
   * spec: "drawn only when relevant"). True near any entrance, chamber or
   * passage — i.e. when the viewer could actually see cave interior.
   */
  relevant(eye: [number, number, number]): boolean {
    for (const e of this.entrances) {
      if (Math.hypot(eye[0] - e.x, eye[2] - e.z) < 60) return true;
    }
    for (const ch of this.chambers) {
      const d = Math.hypot(eye[0] - ch.x, eye[1] - ch.y, eye[2] - ch.z);
      if (d < ch.r + 30) return true;
    }
    for (const p of this.passages) {
      for (let i = 0; i < p.xs.length; i += 2) {
        const r = p.rs[i]! + 20;
        const dx = eye[0] - p.xs[i]!;
        const dy = eye[1] - p.ys[i]!;
        const dz = eye[2] - p.zs[i]!;
        if (dx * dx + dy * dy + dz * dz < r * r) return true;
      }
    }
    return false;
  }
}

/**
 * Grow the cave system against the (pre-carve) rock surface. `surfaceAt` is
 * the terrain's bilinear height sample.
 */
export const generateCaves = (surfaceAt: (x: number, z: number) => number): CaveSystem => {
  const t0 = performance.now();
  const rand = mulberry32(CAVE_SEED);
  const sys = new CaveSystem();

  // --- chambers: rejection-sampled inside the rock zone (mask ≥ 0.9) ---
  const n = 3 + Math.floor(rand() * 3); // 3-5 chambers
  for (let c = 0; c < n; c++) {
    for (let tries = 0; tries < 400; tries++) {
      const x = 30 + rand() * 430;
      const z = (rand() * 2 - 1) * 430;
      if (rockMaskAt(x, z) < 0.9) continue;
      if (Math.hypot(x, z) > 480) continue;
      const r = 10 + rand() * 15; // 10-25 m
      if (sys.chambers.some((k) => Math.hypot(k.x - x, k.z - z) < k.r + r + 45)) continue;
      // Buried: centre a chamber-radius + 12-22 m under the surface.
      const y = surfaceAt(x, z) - (r + 12 + rand() * 10);
      sys.chambers.push({ x, y, z, r });
      break;
    }
  }
  if (sys.chambers.length < 3) {
    throw new Error(`caves: only ${sys.chambers.length} chambers placed in the rock zone`);
  }

  // --- graph: grow from the seed chamber, one edge per new chamber ---
  const edges: [number, number][] = [];
  const connected = [0];
  const rest = sys.chambers.map((_, i) => i).slice(1);
  while (rest.length > 0) {
    const ci = connected[Math.floor(rand() * connected.length)]!;
    const ui = Math.floor(rand() * rest.length);
    const u = rest[ui]!;
    edges.push([ci, u]);
    connected.push(u);
    rest.splice(ui, 1);
  }
  // Flood-fill validate connectivity (true by construction; verified anyway).
  const adj = new Map<number, number[]>();
  for (const [a, b] of edges) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }
  const seen = new Set<number>([0]);
  const queue = [0];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    for (const nb of adj.get(cur) ?? []) {
      if (!seen.has(nb)) {
        seen.add(nb);
        queue.push(nb);
      }
    }
  }
  if (seen.size !== sys.chambers.length) {
    throw new Error('caves: tunnel graph is not connected');
  }

  // --- passages: Catmull-Rom splines through noise-offset midpoints ---
  edges.forEach(([ai, bi], edgeIdx) => {
    const A = sys.chambers[ai]!;
    const B = sys.chambers[bi]!;
    const dx = B.x - A.x;
    const dz = B.z - A.z;
    const dy = B.y - A.y;
    const lenXZ = Math.hypot(dx, dz) || 1;
    // Perpendicular in the xz plane: midpoints wander across the straight line.
    const px = -dz / lenXZ;
    const pz = dx / lenXZ;
    const rA = 4 + rand() * 5; // 4-9 m tube radii at the ends …
    const rB = 4 + rand() * 5;
    const freq = 1 + Math.floor(rand() * 2);
    const ph = rand() * Math.PI * 2;
    const radiusAt = (u: number): number => {
      const s = u * u * (3 - 2 * u);
      const vary = 0.86 + 0.28 * (0.5 + 0.5 * Math.sin(u * Math.PI * 2 * freq + ph));
      return Math.min(9, Math.max(4, lerp(rA, rB, s) * vary));
    };
    const mid = (t: number, amp: number): P3 => {
      const mx = A.x + dx * t + px * (rand() - 0.5) * 2 * amp;
      const mz = A.z + dz * t + pz * (rand() - 0.5) * 2 * amp;
      let my = A.y + dy * t + (rand() - 0.5) * 12;
      // Keep the tube buried: centre at least r+8 under the local surface.
      const lim = surfaceAt(mx, mz) - 6 - 8;
      if (my > lim) my = lim;
      return [mx, my, mz];
    };
    const m1 = mid(0.3 + (rand() - 0.5) * 0.12, 30);
    const m2 = mid(0.66 + (rand() - 0.5) * 0.12, 30);
    const a3: P3 = [A.x, A.y, A.z];
    const b3: P3 = [B.x, B.y, B.z];
    let pts: P3[];
    if (edgeIdx <= 1) {
      // The first two passages get an entrance waypoint at mid-span: the spline
      // is lifted so the tube top sits ~4 m under the original surface there,
      // and the entrance detector below turns it into a crater + mouth. Two
      // mouths: the brief says "caves" (plural), and both are reachable on foot.
      const ex = A.x + dx * 0.5 + (rand() - 0.5) * 20;
      const ez = A.z + dz * 0.5 + (rand() - 0.5) * 20;
      const rMid = radiusAt(0.5);
      const ey = surfaceAt(ex, ez) - rMid - 4;
      pts = [a3, m1, [ex, ey, ez], m2, b3];
    } else {
      pts = [a3, m1, m2, b3];
    }
    sys.passages.push(sampleSpline(pts, radiusAt));
  });

  // --- entrances: where a tunnel top approaches the rock surface ---
  const pushEntrance = (p: (typeof sys.passages)[number], i: number): void => {
    const ex = p.xs[i]!;
    const ez = p.zs[i]!;
    sys.entrances.push({
      x: ex,
      z: ez,
      radius: 8 + rand() * 4, // 8-12 m
      depth: 6 + rand() * 4,  // 6-10 m
      mouthY: p.ys[i]! + p.rs[i]!,
      // Round 4b exit-ramp corridor; planExitRamps fills these in below.
      rampAx: 1,
      rampAz: 0,
      rampPx: 0,
      rampPz: 1,
      rampL: 12,
      rampY0: 0,
      rampY1: 0,
      rampW0: 3.5,
      rampW1: 10,
    });
  };
  for (const p of sys.passages) {
    // Mouth sample: the point where the tube top sits closest to ~4 m under
    // the surface (the forced waypoint's design value). Scanning for the
    // closest-to-4 instead of the absolute minimum keeps one poke-through
    // elsewhere on the spline — the round-7c chutes dip the surface under
    // buried tubes — from rejecting the whole passage.
    let bestI = -1;
    let bestScore = Infinity;
    for (let i = 0; i < p.xs.length; i++) {
      const clear = surfaceAt(p.xs[i]!, p.zs[i]!) - (p.ys[i]! + p.rs[i]!);
      if (clear < -2 || clear > 12) continue;
      const score = Math.abs(clear - 4);
      if (score < bestScore) {
        bestScore = score;
        bestI = i;
      }
    }
    if (bestI < 0) continue;
    const ex = p.xs[bestI]!;
    const ez = p.zs[bestI]!;
    if (sys.entrances.some((e) => Math.hypot(e.x - ex, e.z - ez) < 45)) continue;
    pushEntrance(p, bestI);
  }
  // Two mouths, on foot both ways (the brief): if the 45 m dedup left fewer
  // than two, force a second one at the best remaining candidate ≥25 m away.
  if (sys.entrances.length < 2) {
    let bestI = -1;
    let bestScore = Infinity;
    let bestP: (typeof sys.passages)[number] | null = null;
    for (const p of sys.passages) {
      for (let i = 0; i < p.xs.length; i++) {
        const clear = surfaceAt(p.xs[i]!, p.zs[i]!) - (p.ys[i]! + p.rs[i]!);
        if (clear < -2 || clear > 12) continue;
        const ex = p.xs[i]!;
        const ez = p.zs[i]!;
        if (sys.entrances.some((e) => Math.hypot(e.x - ex, e.z - ez) < 25)) continue;
        const score = Math.abs(clear - 4);
        if (score < bestScore) {
          bestScore = score;
          bestI = i;
          bestP = p;
        }
      }
    }
    if (bestI >= 0 && bestP !== null) pushEntrance(bestP, bestI);
  }
  if (sys.entrances.length === 0) {
    // Should not happen (the seed passage is forced); fail loudly anyway.
    throw new Error('caves: no entrance found');
  }
  planExitRamps(sys, surfaceAt);

  sys.genMs = performance.now() - t0;
  return sys;
};

// --- exit ramps (round 4b) ---------------------------------------------------

/** Smoothstep 0→1. */
const smooth01 = (t: number): number => {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  return u * u * (3 - 2 * u);
};

/**
 * Round 4b: plan the on-foot exit corridor for every entrance.
 *
 * The tube floor sits metres below the crater floor and `inside()` stays true
 * across the whole crater column, so walking back out used to meet a step-up
 * the wall backstop blocked. Fix: one ramp surface per mouth, shared by the
 * cave floor (`floorAt`) and the terrain (`Terrain.entranceRamps`), so every
 * inside()↔terrain switch point is continuous in both directions.
 *
 * The ramp runs along the walkable azimuth φ (lowest terrain slope around the
 * crater) from the tube floor at the mouth up to the carved terrain at
 * t = rampL, shaped as a smoothstep so its steepest slope is 1.5·rise/rampL;
 * rampL is solved for a ~32° cap. The corridor is a trench through the crater
 * (terrain = ramp inside it), not a fin: the ramp endpoint IS the carved
 * terrain, so it meets the hillside exactly at t = rampL.
 */
const planExitRamps = (sys: CaveSystem, surfaceAt: (x: number, z: number) => number): void => {
  const TAN_CAP = Math.tan((32 * Math.PI) / 180);
  for (const e of sys.entrances) {
    const tubeFloorY = sys.nativeFloorAt(e.x, e.z);
    // Model of the carved terrain along a direction: the circular crater
    // depression on top of the pre-carve surface (same formula as
    // Terrain.carveDepressions), so ramp params match the real field.
    const carved = (d: number, dirX: number, dirZ: number): number => {
      const dd = Math.min(d / e.radius, 1);
      const t = 1 - dd * dd;
      return surfaceAt(e.x + dirX * d, e.z + dirZ * d) - e.depth * t * t;
    };
    // Azimuth: lowest steepest slope within 30 m of the mouth.
    let bestAx = 1;
    let bestAz = 0;
    let bestScore = Infinity;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const ax = Math.cos(a);
      const az = Math.sin(a);
      let score = 0;
      for (let d = 2; d <= 28; d += 2) {
        const s = Math.abs(carved(d + 2, ax, az) - carved(d - 2, ax, az)) / 4;
        if (s > score) score = s;
      }
      if (score < bestScore) {
        bestScore = score;
        bestAx = ax;
        bestAz = az;
      }
    }
    // Ramp length, one shot and conservative: the rise to the crater rim is a
    // lower bound on what the ramp must climb, so L = 1.5·rise/tan(cap) keeps
    // the smoothstep's steepest slope at ~cap. (Iterating against the carved
    // field oscillated between the crater-rim and hillside models and landed
    // on a too-short, too-steep ramp the player's 50° slope rule refuses.)
    const riseRim = carved(e.radius, bestAx, bestAz) - tubeFloorY;
    const rampL = Math.max(10, Math.min(45, (1.5 * riseRim) / TAN_CAP));
    const rampY1 = carved(rampL + 3, bestAx, bestAz);
    e.rampAx = bestAx;
    e.rampAz = bestAz;
    e.rampPx = -bestAz;
    e.rampPz = bestAx;
    e.rampL = rampL;
    e.rampY0 = tubeFloorY;
    e.rampY1 = rampY1;
    e.rampW0 = 3.5;
    e.rampW1 = 10;
  }
};

// --- meshing ------------------------------------------------------------------

/** Is (x, y, z) inside any passage tube? Used to cut the chamber openings. */
const insideAnyTube = (sys: CaveSystem, x: number, y: number, z: number): boolean => {
  for (const p of sys.passages) {
    for (let i = 0; i < p.xs.length; i++) {
      const r = p.rs[i]! * 0.9;
      const dx = x - p.xs[i]!;
      const dy = y - p.ys[i]!;
      const dz = z - p.zs[i]!;
      if (dx * dx + dy * dy + dz * dz < r * r) return true;
    }
  }
  return false;
};

/**
 * One Uint16 mesh for the whole cave system: inward-facing tubes along each
 * passage spline (12 radial segments, rings every ~6 m) + inward chamber
 * spheres, vertex-coloured rock grey-brown darkened with depth from the
 * nearest entrance mouth. Well under the 65535-vertex cap.
 */
export const buildCaveMesh = (gl: GL, sys: CaveSystem): Mesh => {
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];

  // --- tubes (inward-facing) ---
  for (const p of sys.passages) {
    const n = p.xs.length;
    const step = Math.max(1, Math.round(RING_SPACING / SAMPLE_SPACING));
    const rings: number[] = [];
    for (let i = 0; i < n; i += step) rings.push(i);
    if (rings[rings.length - 1] !== n - 1) rings.push(n - 1);
    const base = pos.length / 3;
    const cols = RADIAL + 1;
    for (let ri = 0; ri < rings.length; ri++) {
      const i = rings[ri]!;
      const cx = p.xs[i]!;
      const cy = p.ys[i]!;
      const cz = p.zs[i]!;
      const r = p.rs[i]!;
      // Tangent from the neighbouring samples.
      const iA = Math.max(0, i - 1);
      const iB = Math.min(n - 1, i + 1);
      let tx = p.xs[iB]! - p.xs[iA]!;
      let ty = p.ys[iB]! - p.ys[iA]!;
      let tz = p.zs[iB]! - p.zs[iA]!;
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      // Frame: N = normalize(cross(T, +y)); B = cross(T, N). Fallback for a
      // near-vertical tangent (passages are near-horizontal, but be safe).
      let nx = -tz;
      let nz = tx;
      let nl = Math.hypot(nx, nz);
      if (nl < 1e-4) {
        nx = 1;
        nz = 0;
        nl = 1;
      }
      nx /= nl;
      nz /= nl;
      const bx = ty * nz;
      const by = tz * nx - tx * nz;
      const bz = -ty * nx;
      for (let c = 0; c <= RADIAL; c++) {
        const th = (c / RADIAL) * Math.PI * 2;
        const ct = Math.cos(th);
        const st = Math.sin(th);
        const ox = ct * nx + st * bx;
        const oy = st * by;
        const oz = ct * nz + st * bz;
        pos.push(cx + r * ox, cy + r * oy, cz + r * oz);
        // Inward-facing: the normal points at the tunnel centre.
        nor.push(-ox, -oy, -oz);
      }
    }
    // Inward winding: reverse of the outward tube pattern (a,e,b)/(b,e,f).
    for (let ri = 0; ri < rings.length - 1; ri++) {
      for (let c = 0; c < RADIAL; c++) {
        const a = base + ri * cols + c;
        const b = a + 1;
        const e = a + cols;
        const f = e + 1;
        idx.push(a, e, b, b, e, f);
      }
    }
  }

  // --- chambers: noise-perturbed spheres, inward-facing ---
  const SEG = 20;
  const RINGS = 14;
  for (let ci = 0; ci < sys.chambers.length; ci++) {
    const ch = sys.chambers[ci]!;
    const base = pos.length / 3;
    for (let y = 0; y <= RINGS; y++) {
      const phi = (y / RINGS) * Math.PI;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      for (let x = 0; x <= SEG; x++) {
        const th = (x / SEG) * Math.PI * 2;
        const dx = sp * Math.sin(th);
        const dy = cp;
        const dz = sp * Math.cos(th);
        // ±16% radial perturbation, seeded per chamber.
        const pert =
          1 + 0.16 * (2 * valueNoise2(dx * 2.1 + 13.7 + ci * 31.4, dz * 2.1 + dy * 1.3, CAVE_SEED + ci * 77) - 1);
        const r = ch.r * pert;
        pos.push(ch.x + r * dx, ch.y + r * dy, ch.z + r * dz);
        nor.push(-dx, -dy, -dz); // inward
      }
    }
    for (let y = 0; y < RINGS; y++) {
      for (let x = 0; x < SEG; x++) {
        const a = base + y * (SEG + 1) + x;
        const b = a + 1;
        const c = a + SEG + 1;
        const d = c + 1;
        // Open the chamber where a passage tube pierces it: drop any triangle
        // whose centroid sits inside a tube volume, so the chamber and the
        // tunnel read as one connected interior instead of a sealed sphere
        // with stubs through it.
        const cx = (pos[a * 3]! + pos[b * 3]! + pos[c * 3]! + pos[d * 3]!) / 4;
        const cy = (pos[a * 3 + 1]! + pos[b * 3 + 1]! + pos[c * 3 + 1]! + pos[d * 3 + 1]!) / 4;
        const cz = (pos[a * 3 + 2]! + pos[b * 3 + 2]! + pos[c * 3 + 2]! + pos[d * 3 + 2]!) / 4;
        if (insideAnyTube(sys, cx, cy, cz)) continue;
        // makeSphere's outward order is (a,c,b)/(b,c,d); inward reverses it.
        idx.push(a, b, c, b, d, c);
      }
    }
  }

  // --- vertex colours: grey-brown rock × depth-from-entrance darkening ---
  const vCount = pos.length / 3;
  for (let v = 0; v < vCount; v++) {
    const depth = sys.depthAt(pos[v * 3]!, pos[v * 3 + 1]!, pos[v * 3 + 2]!);
    const shade = 0.62 + 0.38 * clamp01(1 - depth / 130);
    const j = 0.9 + 0.2 * valueNoise2(v * 0.37, 7.7, CAVE_SEED + 5);
    col.push(0.45 * shade * j, 0.38 * shade * j, 0.32 * shade * j);
  }

  if (vCount > 65535) throw new Error(`caves: mesh exceeds the Uint16 cap (${vCount} verts)`);
  console.info(`[caves] mesh: ${vCount} verts, ${idx.length / 3} tris`);
  return new Mesh(
    gl,
    MESH_ATTRS,
    {
      aPos: Float32Array.from(pos),
      aNormal: Float32Array.from(nor),
      aColor: Float32Array.from(col),
    },
    Uint16Array.from(idx),
  );
};
