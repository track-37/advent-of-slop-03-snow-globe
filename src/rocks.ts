/**
 * Round 7c — the boulder and talus scatter. The massif synthesis (src/terrain.ts)
 * gives the rock zone its walls, benches and aprons; this module puts the
 * angular debris on them: Wadi Rum's cliff feet carry talus ramps of angular
 * rock fragments (scree laid by gravitational processes), and the sand margins
 * around the rock zone carry scattered singles — the boulders that make a
 * desert floor read as a desert floor and not as a dune sea alone.
 *
 * Everything is procedural and seeded on WORLD_SEED (never the sand seed), so
 * round 8's storm reseed regenerates the dunes under a static boulder field:
 * `replant` re-seats each boulder on the new surface and re-uploads the mesh
 * in place, the same contract the terrain's depressions and ramps follow.
 *
 * Geometry: a low-poly sphere (makeSphere 4×3 = 20 verts / 24 tris) deformed by
 * seeded value noise, axis-stretched and tilted per boulder, then exploded to
 * flat-shaded triangles (3 verts each) so the facets read as broken rock rather
 * than blobs. ~700 boulders ≈ 50k verts — one Uint16 mesh, one draw call.
 *
 * Collision: a spatial hash of (x, z, radius) circles; the walker (src/player.ts)
 * asks `boulderPushOut` for a radially pushed position so stone is solid but
 * never a trap. Boulders are excluded near cave mouths so no mouth is blocked.
 */

import { Mesh, type GL, type MeshAttrib } from './gl/renderer';
import { makeSphere } from './gl/geometry';
import {
  MASSIFS,
  ROCK_FACE_PALE,
  ROCK_FACE_RED,
  rockMaskAt,
  valueNoise2,
  type Terrain,
} from './terrain';
import { mulberry32 } from './rand';
import type { Entrance } from './caves';

const WORLD_SEED = 20261210;
/** Sand-mote tint settling on boulder tops (matches the terrain's dust). */
const DUST: [number, number, number] = [0.60, 0.47, 0.30];
/** Spatial-hash cell size, metres. Larger than any boulder push radius. */
const CELL = 6;
/** Walker radius added to a boulder radius for push-out. */
const PUSH_MARGIN = 0.35;

const ATTRS: MeshAttrib[] = [
  { name: 'aPos', size: 3 },
  { name: 'aNormal', size: 3 },
  { name: 'aColor', size: 3 },
  { name: 'aRock', size: 1 },
];

/** Low-poly unit sphere: the boulder base (deformed + flat-shaded per instance). */
const SPHERE = makeSphere(1, 4, 3);

interface Boulder {
  x: number;
  z: number;
  /** Seat height (mesh centre), recomputed by replant. */
  y: number;
  r: number;
  /** Fraction of the radius sunk below the surface. */
  sink: number;
}

/** Central-difference slope of the finished field at (x, z). */
const slopeAt = (t: Terrain, x: number, z: number): number => {
  const h = 2.5;
  const gx = (t.heightAt(x + h, z) - t.heightAt(x - h, z)) / (2 * h);
  const gz = (t.heightAt(x, z + h) - t.heightAt(x, z - h)) / (2 * h);
  return Math.hypot(gx, gz);
};

const nearEntrance = (ents: readonly Entrance[], x: number, z: number, d: number): boolean =>
  ents.some((e) => Math.hypot(e.x - x, e.z - z) < d);

/** One seeded boulder at (x, z); the seat height is filled at assembly. */
const mk = (rand: () => number, x: number, z: number): Boulder => {
  const big = rand() < 0.1;
  const r = big ? 2.2 + rand() * 1.8 : 0.5 + rand() * 1.3;
  // Shallow seat: deep enough to read as settled, shallow enough that the
  // facets stay above the sand (a buried boulder is invisible, not subtle).
  return { x, z, y: 0, r, sink: 0.12 + rand() * 0.18 };
};

/**
 * One boulder's local vertex offsets (unit radius): a unit sphere deformed by
 * two seeded value noises, axis-stretched flat-ish, yawed and tilted. The
 * caller scales by the boulder radius and explodes to flat triangles.
 */
const boulderLocal = (rand: () => number, seed: number): Float32Array => {
  const sx = 0.8 + rand() * 0.5;
  const sy = 0.6 + rand() * 0.45;
  const sz = 0.8 + rand() * 0.5;
  const yaw = rand() * Math.PI * 2;
  const tx = (rand() - 0.5) * 0.7;
  const tz = (rand() - 0.5) * 0.7;
  const cy = Math.cos(yaw);
  const sw = Math.sin(yaw);
  const local = new Float32Array(SPHERE.position.length);
  for (let v = 0; v < SPHERE.position.length / 3; v++) {
    const nx = SPHERE.position[v * 3]!;
    const ny = SPHERE.position[v * 3 + 1]!;
    const nz = SPHERE.position[v * 3 + 2]!;
    const f =
      0.72 +
      0.56 *
        (0.6 * valueNoise2(nx * 1.7 + seed, nz * 1.7 - seed, seed + 5) +
          0.4 * valueNoise2(ny * 2.3 - seed, nx * 1.3 + seed, seed + 57));
    let px = nx * f * sx;
    let py = ny * f * sy;
    let pz = nz * f * sz;
    const rx = px * cy - pz * sw;
    const rz = px * sw + pz * cy;
    px = rx;
    pz = rz;
    py += tx * px + tz * pz;
    local[v * 3] = px;
    local[v * 3 + 1] = py;
    local[v * 3 + 2] = pz;
  }
  return local;
};

export class BoulderField {
  readonly count: number;
  private readonly boulders: Boulder[];
  /** Per-mesh-vertex local offsets and owning boulder, for replant. */
  private readonly local: Float32Array;
  private readonly owner: Uint16Array;
  private readonly centers: Float32Array;
  private readonly pos: Float32Array;
  private readonly nor: Float32Array;
  private readonly col: Float32Array;
  /** Round 7c: every boulder vertex is stone (close-up detail weight 1). */
  private readonly rockA: Float32Array;
  private readonly index: Uint16Array;
  private readonly hash = new Map<number, number[]>();
  private meshRef: Mesh | null = null;

  constructor(
    terrain: Terrain,
    entrances: readonly Entrance[],
    /** Round 7d: the ornithopter's pad — no debris may spawn on the craft. */
    exclude?: { x: number; z: number; r: number },
  ) {
    const rand = mulberry32(WORLD_SEED + 401);
    const placed: Boulder[] = [];
    const hyp = (x: number, z: number): boolean =>
      Math.hypot(x, z) < 520 &&
      !nearEntrance(entrances, x, z, 20) &&
      (exclude === undefined || Math.hypot(x - exclude.x, z - exclude.z) > exclude.r);

    // Talus: rings around each massif foot, on the apron/bench-edge slopes.
    // The ring is simple-radial while the footprint is warped, so the slope
    // window has to be wide enough to catch the apron wherever it lands.
    for (const m of MASSIFS) {
      for (let tries = 0; tries < 320 && placed.length < 400; tries++) {
        const t = 0.75 + rand() * 0.7;
        const a = rand() * Math.PI * 2;
        const rr = t * 0.7 * m.r;
        const x = m.x + Math.cos(a) * rr;
        const z = m.z + Math.sin(a) * rr;
        if (!hyp(x, z)) continue;
        const sl = slopeAt(terrain, x, z);
        if (sl < 0.2 || sl > 1.4) continue;
        placed.push(mk(rand, x, z));
      }
    }
    // Scree on the rock zone's own flats: benches and caps.
    for (let tries = 0; tries < 500 && placed.length < 560; tries++) {
      const x = -40 + rand() * 580;
      const z = -520 + rand() * 1040;
      if (!hyp(x, z) || rockMaskAt(x, z) < 0.75) continue;
      if (slopeAt(terrain, x, z) > 0.5) continue;
      placed.push(mk(rand, x, z));
    }
    // Singles on the sand margins: the movie's boulder-strewn desert floor.
    for (let tries = 0; tries < 400 && placed.length < 700; tries++) {
      const x = -520 + rand() * 1040;
      const z = -520 + rand() * 1040;
      if (!hyp(x, z)) continue;
      const m = rockMaskAt(x, z);
      if (m < 0.08 || m > 0.5) continue;
      if (slopeAt(terrain, x, z) > 0.45) continue;
      placed.push(mk(rand, x, z));
    }

    this.count = placed.length;
    this.boulders = placed;
    // Mesh assembly: explode the deformed sphere to flat triangles.
    const vPer = SPHERE.index.length; // 3 verts per tri
    this.local = new Float32Array(placed.length * vPer);
    this.owner = new Uint16Array(placed.length * vPer);
    this.centers = new Float32Array(placed.length * 3);
    this.pos = new Float32Array(placed.length * vPer);
    this.nor = new Float32Array(placed.length * vPer);
    this.col = new Float32Array(placed.length * vPer);
    this.rockA = new Float32Array(placed.length * vPer).fill(1);
    this.index = new Uint16Array(placed.length * SPHERE.index.length);
    for (let b = 0; b < placed.length; b++) {
      const bo = placed[b]!;
      this.centers[b * 3] = bo.x;
      this.centers[b * 3 + 2] = bo.z;
      const local = boulderLocal(rand, 1000 + b * 17);
      const bedT = rand();
      const shade = 0.9 + rand() * 0.2;
      for (let t = 0; t < SPHERE.index.length; t += 3) {
        const ia = SPHERE.index[t]!;
        const ib = SPHERE.index[t + 1]!;
        const ic = SPHERE.index[t + 2]!;
        const ax = local[ia * 3]! * bo.r;
        const ay = local[ia * 3 + 1]! * bo.r;
        const az = local[ia * 3 + 2]! * bo.r;
        const bx = local[ib * 3]! * bo.r;
        const by = local[ib * 3 + 1]! * bo.r;
        const bz = local[ib * 3 + 2]! * bo.r;
        const cx = local[ic * 3]! * bo.r;
        const cy = local[ic * 3 + 1]! * bo.r;
        const cz = local[ic * 3 + 2]! * bo.r;
        // Flat face normal. makeSphere's (a,c,b) winding is INWARD-seen-from-
        // outside (its doc comment claims otherwise), so the outward normal is
        // cross(v1−v0, v2−v0) with v = (a, b, c) — the culling-off draw below
        // keeps a winding slip from hiding the shell either way.
        let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        const base = b * vPer + t;
        const tri: [number, number, number][] = [
          [ax, ay, az],
          [bx, by, bz],
          [cx, cy, cz],
        ];
        for (let k = 0; k < 3; k++) {
          const vv = tri[k]!;
          const vi = base + k;
          this.local[vi * 3] = vv[0];
          this.local[vi * 3 + 1] = vv[1];
          this.local[vi * 3 + 2] = vv[2];
          this.owner[vi] = b;
          this.nor[vi * 3] = nx;
          this.nor[vi * 3 + 1] = ny;
          this.nor[vi * 3 + 2] = nz;
          // Albedo: cliff palette per boulder, dust on the up-facing facets.
          const dust = ny > 0.45 ? 0.35 : 0;
          for (let c = 0; c < 3; c++) {
            const bed =
              ROCK_FACE_RED[c]! + (ROCK_FACE_PALE[c]! - ROCK_FACE_RED[c]!) * (0.2 + 0.6 * bedT);
            const dustC = c === 0 ? DUST[0] : c === 1 ? DUST[1] : DUST[2];
            let v = bed + (dustC - bed) * dust;
            v *= shade;
            this.col[vi * 3 + c] = v < 0 ? 0 : v > 1 ? 1 : v;
          }
        }
        const ioff = b * SPHERE.index.length;
        this.index[ioff + t] = base;
        this.index[ioff + t + 1] = base + 1;
        this.index[ioff + t + 2] = base + 2;
      }
    }
    this.fillPositions(terrain);
    for (let b = 0; b < placed.length; b++) {
      const bo = placed[b]!;
      const key = this.key(bo.x, bo.z);
      const list = this.hash.get(key);
      if (list === undefined) this.hash.set(key, [b]);
      else list.push(b);
    }
  }

  private key(x: number, z: number): number {
    return (Math.floor(x / CELL) + 512) * 4096 + (Math.floor(z / CELL) + 512);
  }

  private fillPositions(terrain: Terrain): void {
    for (let b = 0; b < this.boulders.length; b++) {
      const bo = this.boulders[b]!;
      bo.y = terrain.heightAt(bo.x, bo.z) - bo.sink * bo.r;
      this.centers[b * 3 + 1] = bo.y;
    }
    for (let v = 0; v < this.owner.length; v++) {
      const b = this.owner[v]!;
      this.pos[v * 3] = this.centers[b * 3]! + this.local[v * 3]!;
      this.pos[v * 3 + 1] = this.centers[b * 3 + 1]! + this.local[v * 3 + 1]!;
      this.pos[v * 3 + 2] = this.centers[b * 3 + 2]! + this.local[v * 3 + 2]!;
    }
  }

  /** Round 8 reseed: re-seat every boulder on the regenerated surface. */
  replant(terrain: Terrain): void {
    this.fillPositions(terrain);
    this.meshRef?.update({ aPos: this.pos });
  }

  /** Nearest boulder centre within `rad` metres, for headless push-out tests. */
  nearest(x: number, z: number, rad: number): { x: number; z: number; r: number; d: number } | null {
    let best: { x: number; z: number; r: number; d: number } | null = null;
    for (const b of this.boulders) {
      const d = Math.hypot(b.x - x, b.z - z);
      if (d > rad) continue;
      if (best === null || d < best.d) best = { x: b.x, z: b.z, r: b.r, d };
    }
    return best;
  }

  /** Radial push-out: the walker cannot stand inside stone. */
  pushOut(x: number, z: number): [number, number] {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let pass = 0; pass < 2; pass++) {
      let moved = false;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const list = this.hash.get((cx + di + 512) * 4096 + (cz + dj + 512));
          if (list === undefined) continue;
          for (const b of list) {
            const bo = this.boulders[b]!;
            const rad = bo.r + PUSH_MARGIN;
            const dx = x - bo.x;
            const dz = z - bo.z;
            const d = Math.hypot(dx, dz);
            if (d >= rad || d < 1e-9) continue;
            const s = rad / d;
            x = bo.x + dx * s;
            z = bo.z + dz * s;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
    return [x, z];
  }

  mesh(gl: GL): Mesh {
    this.meshRef = new Mesh(
      gl,
      ATTRS,
      { aPos: this.pos, aNormal: this.nor, aColor: this.col, aRock: this.rockA },
      this.index,
    );
    return this.meshRef;
  }

  /** Debug: the first few mesh vertices (headless render checks). */
  debugPos(): number[] {
    return Array.from(this.pos.slice(0, 9));
  }
}

// --- module singleton: the walker asks without holding a reference ----------
let field: BoulderField | null = null;
export const setBoulderField = (f: BoulderField | null): void => {
  field = f;
};
export const boulderPushOut = (x: number, z: number): [number, number] =>
  field === null ? [x, z] : field.pushOut(x, z);
export const boulderCount = (): number => (field === null ? 0 : field.count);