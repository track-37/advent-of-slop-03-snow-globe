/**
 * Round 2+3 — terrain: the seeded heightfield over the dish, its chunked
 * meshing and its shading data (PLAN.md §3, §5 items 2–3, §6.1).
 *
 * The dish is the sphere's interior: the base bowl follows
 * y_base(r) = -sqrt(R² - r²), so the sand rim meets the glass exactly where
 * the sphere is. Dune relief (asymmetric windward/slip-face profiles, warped
 * by fBm, clamped to the angle of repose) is added on top and faded to zero
 * at the dish rim, so the rim curve lies exactly on the glass.
 *
 * Round 3 adds the rock zone (east, +x): a low-frequency mask smoothsteps
 * desert→rock across a boundary band; the sand relief fades out there (mask
 * blend). `carveDepressions` cuts the cave entrances (round 3, src/caves.ts)
 * into the heightfield before shading/meshing.
 *
 * Round 7c rebuilds the rock zone as real rock (user report: "the rocks are
 * just differently textured dunes"). The ridged-multifractal lerp is replaced
 * by Wadi-Rum-style massifs — the rock formation Villeneuve's Arrakis is
 * anchored in: rectangular-ish mountain blocks with flat cap-rock tops,
 * near-vertical strata risers and shallow benches (hard/soft bed pairs),
 * vertical joint grooves down the flanks, spires on the tops and talus
 * aprons of angular debris at their feet, over a base of broken rock. The
 * rock relax limit rises to tan(68°) so the risers survive relaxation as
 * walls (the player's tan(50°) cap is what makes them solid); benches and
 * tops stay walkable. Shading switches to a strata palette: pale beds between
 * case-hardened red-brown faces, dark varnish streaks on the walls, dust on
 * the benches. Everything derives from WORLD_SEED, so round 8's storm reseed
 * still replays the rock identically.
 *
 * Grid: 369×369 samples (368×368 cells) over x,z ∈ [-550, 550] m — 369 so the
 * 4×4 chunks of 92×92 cells tile it exactly (93×93 verts = 8649 < 65535, the
 * Uint16 index cap). Step is therefore 1100/368 ≈ 2.989 m ("3 m" per spec).
 *
 * Noise lives here for now (PLAN §4 lists a separate noise.ts; extracted when
 * a later round needs it elsewhere).
 */

import type { Entrance } from './caves';
import { Mesh, type GL, type MeshAttrib } from './gl/renderer';
import { mulberry32 } from './rand';

/** Globe radius in metres: diameter exactly one mile (PLAN.md §3). */
export const GLOBE_RADIUS = 804.672;
/** Walkable dish radius (PLAN.md §3: ~1.1 km across). */
export const DISH_RADIUS = 550;

const GRID_N = 369;                       // samples per side
const GRID_MIN = -DISH_RADIUS;
const GRID_MAX = DISH_RADIUS;
const STEP = (GRID_MAX - GRID_MIN) / (GRID_N - 1);
const CHUNKS = 4;                        // 4×4 chunks …
const CHUNK_CELLS = 92;                  // … of 92×92 cells (93×93 verts)

const WORLD_SEED = 20261210;
/** Sand sits this many metres inside the glass so the two never z-fight
 *  (must stay above the depth-buffer resolution at the far orbit distance). */
const RIM_INSET = 4;
/** Angle of repose for dry sand: tan(34°) ≈ 0.674. */
const REPOSE = Math.tan((34 * Math.PI) / 180);
/** Rock relax limit (round 7c): tan(70°) ≈ 2.75. The massif profile keeps every
 *  bed under the limit by construction (massifAt), so diffusion never fires
 *  inside the rock — and never floods the benches into a uniform ramp (the
 *  round-7c bug: slope-limited diffusion equalises a whole flank to its limit
 *  slope). The player's tan(50°) cap is what makes the risers solid. */
const ROCK_TAN = Math.tan((70 * Math.PI) / 180);
const RELAX_PASSES = 36;

/**
 * The sand→rock boundary (PLAN §3): a wavy line east of centre, rock on +x
 * of it. The wobble is a pure function of z (verified against the spawn:
 * (-250, 0) sits 220–238 m from the edge along the spawn row, inside the
 * 150–250 m spec, with the hills straight ahead at +x).
 */
const BOUND_X = -10;
const BOUND_WOBBLE = 45;
/** Width of the smoothstep blend band across the boundary. */
const BAND = 150;

const CREST: [number, number, number] = [0.80, 0.66, 0.45];
const TROUGH: [number, number, number] = [0.60, 0.47, 0.30];
/** Round 7c strata palette (Wadi Rum sandstone): pale Disi-like beds between
 *  case-hardened red-brown Umm-'Ishrin faces, dark varnish on the walls, and
 *  the sand's own tone as wind-blown dust settling on the benches. */
const ROCK_RED: [number, number, number] = [0.44, 0.29, 0.22];
const ROCK_PALE: [number, number, number] = [0.63, 0.53, 0.42];
const ROCK_DARK: [number, number, number] = [0.24, 0.17, 0.14];
/** Exported for src/rocks.ts (boulder albedo shares the cliff palette). */
export { ROCK_RED as ROCK_FACE_RED, ROCK_PALE as ROCK_FACE_PALE };

/** One seeded mesa/butte: centre, footprint radius, cap height, and the
 *  per-massif bed run fractions (see massifAt). */
interface Massif {
  x: number;
  z: number;
  r: number;
  h: number;
  seed: number;
  /** Radial run fractions (of 0.7·r) of one bench / one riser / the skirt. */
  benchRun: number;
  riserRun: number;
  skirtRun: number;
  /** Radial fraction where the cap-rock tabletop ends. */
  capT: number;
}

/**
 * Four massifs scattered inside the rock mask (round 7c). Seeded, not hand
 * placed: the same mulberry32 draw order on WORLD_SEED every boot, so the
 * storm reseed replays them identically. Rejection sampling keeps them apart
 * (0.75·(r+r)) and inside the dish with an apron margin. The height-to-radius
 * ratio is capped at 0.85 so the stepped profile's runs stay under the relax
 * limit — a tall thin massif would need steeper-than-limit flanks, and
 * diffusion would flood its benches.
 */
/** Exported for src/rocks.ts, which scatters talus boulders at their feet. */
export const MASSIFS: readonly Massif[] = (() => {
  const rand = mulberry32(WORLD_SEED + 131);
  const out: Massif[] = [];
  for (let guard = 0; out.length < 4 && guard < 96; guard++) {
    const x = 170 + rand() * 250;
    const z = -300 + rand() * 600;
    const h = 90 + rand() * 100;
    let r = 110 + rand() * 90;
    r = Math.max(r, h / 0.85);
    if (Math.hypot(x, z) + r > DISH_RADIUS - 30) continue;
    if (out.some((m) => Math.hypot(m.x - x, m.z - z) < (m.r + r) * 0.75)) continue;
    const k = 0.7 * r;
    const benchRun = (0.02 * h) / 0.3 / k;
    const riserRun = (0.16 * h) / 2.4 / k;
    const skirtRun = (0.28 * h) / 1.9 / k;
    out.push({
      x,
      z,
      r,
      h,
      seed: WORLD_SEED + 211 + out.length * 37,
      benchRun,
      riserRun,
      skirtRun,
      capT: Math.max(0.12, 1 - (4 * (benchRun + riserRun) + skirtRun)),
    });
  }
  return out;
})();

/**
 * Massif relief at one sample: stepped mesa + talus apron + cap spires, or 0
 * outside the footprint. `rr` is the p-norm-warped footprint radius (rectangular
 * mountain blocks, not circles); t = rr / (r·0.7) so the foot sits at t = 1.
 * Two seeded wadi chutes per massif cut the profile back to a walkable ramp —
 * the corridors that split Wadi Rum's mountain blocks, and the reason a cave
 * exit on a bench or a cap is never a trap.
 */
const massifAt = (x: number, z: number): number => {
  let best = 0;
  for (const m of MASSIFS) {
    const dx0 = x - m.x;
    const dz0 = z - m.z;
    if (dx0 * dx0 + dz0 * dz0 > m.r * m.r * 1.7) continue; // past apron reach
    // Domain warp bends the plan into an irregular block outline.
    const wx = dx0 + 34 * fbm2(x / 130, z / 130, 2, m.seed);
    const wz = dz0 + 34 * fbm2(x / 130 + 57.3, z / 130 - 23.1, 2, m.seed + 1);
    const p = 2.6; // p-norm: squarer footprint than a circle
    const rr = Math.pow(Math.pow(Math.abs(wx), p) + Math.pow(Math.abs(wz), p), 1 / p);
    // Joint grooves: vertical noise cuts down the flanks (t-spikes). Kept
    // shallow and broad — deep cuts read as spikes, not joints.
    const t = (rr / (m.r * 0.7)) * (1 + 0.07 * (2 * valueNoise2(x / 85, z / 85, m.seed + 5) - 1));
    if (t >= 1.2) continue;
    let h = m.h;
    if (t < m.capT) {
      // Spires on the top: ridged detail, faded out toward the rim.
      const capT = smooth(clamp01((m.capT + 0.16 - t) / 0.16));
      if (capT > 0) h += 0.06 * m.h * capT * ridged2(x / 80, z / 80, 2, m.seed + 3);
    } else {
      // Stepped radial profile: cap-rock top, then four bench/riser bed pairs
      // (soft beds ≈17°, hard beds ≈67°) and the skirt (≈62°). The runs are
      // per-massif fractions sized so every bed stays under the relax limit by
      // construction — slope-limited diffusion never floods these steps.
      let acc = m.capT;
      let drop = 0;
      for (let k = 0; k < 4; k++) {
        acc += m.benchRun;
        if (t <= acc) {
          h *= 1 - drop - 0.02 * ((t - (acc - m.benchRun)) / m.benchRun);
          h = h < 0 ? 0 : h;
          break;
        }
        drop += 0.02;
        acc += m.riserRun;
        if (t <= acc) {
          h *= 1 - drop - 0.16 * ((t - (acc - m.riserRun)) / m.riserRun);
          h = h < 0 ? 0 : h;
          break;
        }
        drop += 0.16;
      }
      acc += m.skirtRun;
      if (t <= acc) {
        h *= 1 - drop - 0.28 * ((t - (acc - m.skirtRun)) / m.skirtRun);
        h = h < 0 ? 0 : h;
      } else {
        h = 0;
      }
    }
    // Wadi chutes: blend the profile toward a straight ramp at ≤ tan(41°)
    // along two seeded azimuths, so every massif has a walkable way up and
    // down (and a cave exit on a bench is never a trap).
    const ang = Math.atan2(dz0, dx0);
    let chan = 0;
    for (let k = 0; k < 2; k++) {
      const ka = ((m.seed >> (3 + k)) & 7) * 0.785 + k * 2.4;
      let da = ang - ka;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      const w = 0.3 + 0.25 * valueNoise2(k * 7.7, m.seed % 97, m.seed + 11);
      chan = Math.max(chan, smooth(clamp01(1 - Math.abs(da) / w)));
    }
    if (chan > 0) {
      const rrTop = m.capT * 0.7 * m.r;
      const rrBot = rrTop + Math.max(1.05 * 0.7 * m.r, 1.15 * m.h);
      const chute = m.h * clamp01((rrBot - rr) / (rrBot - rrTop));
      h += chan * (chute - h);
    }
    // Talus apron: angular debris cone hugging the wall foot, ~30°, noise-
    // modulated so the scree reads in patches, not a perfect ring.
    if (t > 0.85) {
      const ta = clamp01((t - 0.85) / 0.3);
      const apron = 0.12 * m.h * Math.pow(1 - ta, 1.5);
      h += apron * (0.6 + 0.8 * valueNoise2(x / 40, z / 40, m.seed + 9));
    }
    if (h > best) best = h;
  }
  return best;
};

const MESH_ATTRS: MeshAttrib[] = [
  { name: 'aPos', size: 3 },
  { name: 'aNormal', size: 3 },
  { name: 'aColor', size: 3 },
  { name: 'aRock', size: 1 },
];

// --- noise ------------------------------------------------------------------

/** Integer-lattice hash → [0,1). Deterministic, no tables. */
const hash2 = (x: number, y: number, seed: number): number => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/** Value noise with quintic interpolation → [0,1). */
export const valueNoise2 = (x: number, y: number, seed: number): number => {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
};

/**
 * fBm: gain 0.5, lacunarity 2, each octave rotated ~0.5 rad and seed-offset
 * (kills axis-aligned banding, PLAN §6.1). Returns [-1, 1].
 */
const fbm2 = (x: number, y: number, octaves: number, seed: number): number => {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let o = 0; o < octaves; o++) {
    const a = o * 0.5 + 0.3;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rx = fx * ca - fy * sa + o * 31.7;
    const ry = fx * sa + fy * ca + o * 11.3;
    sum += amp * (2 * valueNoise2(rx, ry, seed + o * 1013) - 1);
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
};

/**
 * Ridged multifractal (PLAN §6.1): per octave `1 - 2|n|`, squared → sharp
 * rocky ridges in [0, 1]. Same octave rotation/seed-offset scheme as fbm2.
 */
const ridged2 = (x: number, y: number, octaves: number, seed: number): number => {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let o = 0; o < octaves; o++) {
    const a = o * 0.5 + 0.3;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const rx = fx * ca - fy * sa + o * 31.7;
    const ry = fx * sa + fy * ca + o * 11.3;
    const n = 2 * valueNoise2(rx, ry, seed + o * 1013) - 1;
    let r = 1 - 2 * Math.abs(n);
    r *= r;
    sum += amp * r;
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
};

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (t: number): number => t * t * (3 - 2 * t);
/** Tuple component by index (noUncheckedIndexedAccess-safe). */
const comp3 = (v: readonly [number, number, number], c: number): number =>
  c === 0 ? v[0] : c === 1 ? v[1] : v[2];

/**
 * Rock-zone mask (PLAN §3): 0 in the open desert, 1 in the rock hills,
 * smoothstepped across the boundary band. Exported for src/caves.ts, which
 * places chambers and passages inside the rock zone.
 */
export const rockMaskAt = (x: number, z: number): number => {
  const edge = BOUND_X + BOUND_WOBBLE * fbm2(z / 240, 0.37, 3, WORLD_SEED + 71);
  return smooth(clamp01((x - edge) / BAND + 0.5));
};

/**
 * Radially clamp a square-grid point into the dish. Without this the grid's
 * corners (r = 550·√2 ≈ 778 m) sit ~380 m above the rim on the sphere wall
 * (the bowl formula lifts them to y ≈ -205 m) and read as sand "horns"
 * through the glass. Clamping folds them onto the rim circle instead.
 */
const clampToDish = (x: number, z: number): [number, number] => {
  const r = Math.hypot(x, z);
  if (r <= DISH_RADIUS) return [x, z];
  const s = DISH_RADIUS / r;
  return [x * s, z * s];
};

/**
 * Asymmetric dune profile over one period t ∈ [0,1): gentle windward ramp
 * (t < 0.72, ~10-14°) then a steep slip face (≈30-34°).
 */
const duneProfile = (t: number): number =>
  t < 0.72 ? Math.pow(t / 0.72, 1.6) : Math.pow(1 - (t - 0.72) / 0.28, 0.9);

/** Typed-array read that satisfies noUncheckedIndexedAccess (house pattern). */
const at = (a: Float32Array, i: number): number => {
  const v = a[i];
  return v === undefined ? 0 : v;
};

export interface TerrainStats {
  /** Peak relief above the bowl (dunes or rock), metres. */
  maxRelief: number;
  /** Steepest post-relaxation slope (rise/run). */
  maxSlope: number;
  /** Generation time in ms. */
  genMs: number;
}

/**
 * Generates the dish once at boot. Construction runs synthesis → relaxation →
 * heights; main.ts then lets src/caves.ts place the cave system against the
 * finished surface, carves the entrance depressions (`carveDepressions`),
 * finishes normals/colours (`composeShading`) and uploads the chunk meshes
 * (`mesh`). `heightAt` serves the (round-4) player and the inside camera.
 */
export class Terrain {
  readonly chunks: Mesh[] = [];
  readonly stats: TerrainStats;

  private readonly height = new Float32Array(GRID_N * GRID_N);
  private mask = new Float32Array(GRID_N * GRID_N);
  private relief = new Float32Array(0);
  private depressions: readonly Entrance[] = [];
  private entrances: readonly Entrance[] = [];
  /** Per-chunk vertex arrays, kept so updateMesh can refill them in place. */
  private readonly chunkArrays: { pos: Float32Array; nor: Float32Array; col: Float32Array; rock: Float32Array }[] = [];

  constructor() {
    const t0 = performance.now();
    const relief = this.synthesize();
    this.relax(relief);
    this.composeHeights(relief);
    this.stats = { maxRelief: this.maxRelief, maxSlope: this.maxSlope, genMs: performance.now() - t0 };
  }

  // --- generation -----------------------------------------------------------

  /**
   * Dune + rock relief only (bowl added later), metres, one value per sample.
   * `sandSeed` drives the SAND side only (wind frame, spacing, warp and the
   * sand noise seeds); the rock ridge field, the massif envelope and the
   * sand→rock mask stay on WORLD_SEED, so round 8's storm can reseed the dunes
   * without moving the hills, the caves or the entrance ramps.
   */
  private synthesize(sandSeed: number = WORLD_SEED): Float32Array {
    const rand = mulberry32(sandSeed);
    const yaw = rand() * Math.PI;                 // wind direction ψ
    const spacing = 95 + rand() * 40;             // 95-135 m
    const yaw2 = yaw + (0.8 + rand() * 0.7) * (rand() < 0.5 ? -1 : 1);
    const spacing2 = spacing * (1.35 + rand() * 0.4);
    const warpAmp = 60 + rand() * 60;             // 60-120 m of crest bend
    const amp = 30 + rand() * 8;                  // primary dune amplitude
    const amp2 = amp * 0.32;                      // cross-hatch set
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cos2 = Math.cos(yaw2);
    const sin2 = Math.sin(yaw2);

    const h = new Float32Array(GRID_N * GRID_N);
    const mask = new Float32Array(GRID_N * GRID_N);
    let maxRelief = 0;
    for (let j = 0; j < GRID_N; j++) {
      const z = GRID_MIN + j * STEP;
      for (let i = 0; i < GRID_N; i++) {
        const x = GRID_MIN + i * STEP;
        const r = Math.hypot(x, z);
        // Rim fade shared by sand and rock: relief dies at the dish edge so
        // the rim curve stays on the glass.
        const rim = r <= 500 ? 1 : r >= DISH_RADIUS ? 0 : smooth((DISH_RADIUS - r) / 50);
        const m = rockMaskAt(x, z);
        mask[j * GRID_N + i] = m;

        // --- sand: wind-frame dune profile + cross-hatch second set ---
        // Wind frame: `along` runs with the wind, `across` across the crests.
        const along = x * cosY + z * sinY;
        const across = -x * sinY + z * cosY;
        // Domain warp sampled through the wind coordinates: bends crest lines
        // into sinuous sweeps instead of straight bands.
        const warp = fbm2(across / 240, along / 240, 3, sandSeed + 11);
        const phase = (along + warpAmp * warp) / spacing;
        const t = phase - Math.floor(phase);
        // Low-frequency sheet modulation: sand flats in patches.
        const sheet = 0.25 + 0.75 * clamp01(0.5 + 0.5 * fbm2(x / 430, z / 430, 3, sandSeed + 29));
        let sand = duneProfile(t) * amp * sheet;
        // Second, lower set at a different angle for cross-hatch.
        const along2 = x * cos2 + z * sin2;
        const across2 = -x * sin2 + z * cos2;
        const warp2 = fbm2(across2 / 300, along2 / 300, 2, sandSeed + 47);
        const t2 = (along2 + warpAmp * 0.6 * warp2) / spacing2;
        sand += duneProfile(t2 - Math.floor(t2)) * amp2 * (0.4 + 0.6 * sheet);

        // --- rock: broken ground + Wadi-Rum massifs (round 7c) ---
        // Base: the old ridged field at a third the height, so the mask zone
        // is rough broken rock even between the massifs (never a flat plain).
        const wx = x + 70 * fbm2(x / 340, z / 340, 2, WORLD_SEED + 53);
        const wz = z + 70 * fbm2(x / 340 + 91.3, z / 340 - 17.7, 2, WORLD_SEED + 59);
        const ridge = ridged2(wx / 380, wz / 380, 4, WORLD_SEED + 61);
        // Low-frequency envelope: the hills cluster instead of spreading thin.
        const envelope = 0.35 + 0.65 * clamp01(0.5 + 0.5 * fbm2(x / 520, z / 520, 2, WORLD_SEED + 67));
        const base = envelope * (8 + 34 * ridge);
        const rock = rim * (base + massifAt(x, z));

        // Mask blend: sand relief fades out as the rock rises.
        const d = sand * (1 - m) + m * rock;
        if (d > maxRelief) maxRelief = d;
        h[j * GRID_N + i] = d;
      }
    }
    this.maxRelief = maxRelief;
    this.mask = mask;
    this.relief = h;
    return h;
  }

  /**
   * Angle-of-repose clamp: slope-limited diffusion. Any cell-to-neighbour
   * slope steeper than the local limit sheds half its excess to each other;
   * 28 Gauss-Seidel passes (the rock's sharper ridges need more than the
   * dunes' 16 to converge). The limit is per-cell: sand relaxes to tan(34°),
   * rock to tan(42°) (walkable for round 4), a pair uses the stricter of the
   * two so the boundary band never grows a cliff. This is the step that makes
   * it read as real ground.
   */
  private relax(h: Float32Array): void {
    const lim = new Float32Array(GRID_N * GRID_N);
    for (let idx = 0; idx < lim.length; idx++) {
      lim[idx] = STEP * (REPOSE + (ROCK_TAN - REPOSE) * at(this.mask, idx));
    }
    for (let pass = 0; pass < RELAX_PASSES; pass++) {
      const rev = pass % 2 === 1;
      for (let jj = 0; jj < GRID_N; jj++) {
        const j = rev ? GRID_N - 1 - jj : jj;
        for (let ii = 0; ii < GRID_N; ii++) {
          const i = rev ? GRID_N - 1 - ii : ii;
          const idx = j * GRID_N + i;
          let hc = at(h, idx);
          // Four neighbours, pairwise half-excess exchange.
          if (i + 1 < GRID_N) this.shed(h, idx, idx + 1, hc, Math.min(at(lim, idx), at(lim, idx + 1)));
          if (j + 1 < GRID_N) this.shed(h, idx, idx + GRID_N, hc, Math.min(at(lim, idx), at(lim, idx + GRID_N)));
          if (i > 0) this.shed(h, idx, idx - 1, hc, Math.min(at(lim, idx), at(lim, idx - 1)));
          if (j > 0) this.shed(h, idx, idx - GRID_N, hc, Math.min(at(lim, idx), at(lim, idx - GRID_N)));
          hc = at(h, idx);
        }
      }
    }
    // Bench removal: the repose passes leave contour-following terraces
    // wherever the pre-relax slopes far exceeded the limit. One light
    // mask-weighted 3×3 blur rounds the grid aliasing off the risers without
    // melting the intentional benches (the round-7c profile is self-consistent
    // with the relax limit, so heavy blurring is no longer needed).
    for (let pass = 0; pass < 1; pass++) {
      const out = new Float32Array(h.length);
      for (let j = 0; j < GRID_N; j++) {
        for (let i = 0; i < GRID_N; i++) {
          const idx = j * GRID_N + i;
          const m = at(this.mask, idx);
          if (m <= 0) {
            out[idx] = at(h, idx);
            continue;
          }
          let sum = 0;
          let wsum = 0;
          for (let dj = -1; dj <= 1; dj++) {
            const jj = j + dj;
            if (jj < 0 || jj >= GRID_N) continue;
            for (let di = -1; di <= 1; di++) {
              const ii = i + di;
              if (ii < 0 || ii >= GRID_N) continue;
              const w = (di === 0 ? 2 : 1) + (dj === 0 ? 2 : 1);
              sum += w * at(h, jj * GRID_N + ii);
              wsum += w;
            }
          }
          const blurred = sum / wsum;
          out[idx] = at(h, idx) + m * 0.25 * (blurred - at(h, idx));
        }
      }
      h.set(out);
    }
    // Steepest remaining slope, for the stats line.
    let maxSlope = 0;
    for (let j = 0; j < GRID_N; j++) {
      for (let i = 0; i < GRID_N - 1; i++) {
        const s = Math.abs(at(h, j * GRID_N + i + 1) - at(h, j * GRID_N + i)) / STEP;
        if (s > maxSlope) maxSlope = s;
      }
    }
    this.maxSlope = maxSlope;
  }

  private shed(h: Float32Array, ci: number, ni: number, hc: number, lim: number): void {
    const hn = at(h, ni);
    const dz = hn - hc;
    const adz = Math.abs(dz);
    if (adz <= lim) return;
    const excess = (adz - lim) * 0.5;
    if (dz > 0) {
      h[ci] = hc + excess;
      h[ni] = hn - excess;
    } else {
      h[ci] = hc - excess;
      h[ni] = hn + excess;
    }
  }

  /**
   * Bowl + relief → final height (pass 1 of 2). Normals/colours are pass 2
   * (`composeShading`), run AFTER the cave entrances are carved: central
   * differences need the FINISHED field — a neighbour that has not been
   * written yet reads as 0, and differencing against 0 at −700 m produces
   * garbage horizontal normals, which make the sand render ambient-only
   * (i.e. almost black).
   */
  private composeHeights(relief: Float32Array): void {
    const h = this.height;
    for (let j = 0; j < GRID_N; j++) {
      const z = GRID_MIN + j * STEP;
      for (let i = 0; i < GRID_N; i++) {
        const idx = j * GRID_N + i;
        const x = GRID_MIN + i * STEP;
        const d = at(relief, idx);
        // Bowl + relief. The bowl formula puts the sand exactly on the glass;
        // where the dunes flatten to ~0 the two surfaces then coincide within
        // the glass's chord tessellation (~1 m) and z-fight into speckle (the
        // glass back pass winning depth on the flats). Insetting the whole
        // sand field RIM_INSET inside the glass keeps it resolvable
        // everywhere; at render scale the rim still reads as sand-meets-glass.
        // Bowl follows the dish radius (corners clamped), not the raw grid r.
        const rc = Math.hypot(...clampToDish(x, z));
        const bowl = -Math.sqrt(Math.max(0, GLOBE_RADIUS * GLOBE_RADIUS - rc * rc)) + RIM_INSET;
        h[idx] = bowl + d;
      }
    }
  }

  /**
   * Cut the cave-entrance depressions (PLAN round-3 spec: radius 8-12 m,
   * depth 6-10 m) into the heightfield. Rounded-bowl profile, zero slope at
   * the rim so the crater blends into the hillside. Run between
   * composeHeights and composeShading so the crater walls get real normals.
   */
  carveDepressions(deps: readonly Entrance[]): void {
    this.depressions = deps;
    for (const dep of deps) {
      const reach = dep.radius;
      const i0 = Math.max(0, Math.floor((dep.x - reach - GRID_MIN) / STEP));
      const i1 = Math.min(GRID_N - 1, Math.ceil((dep.x + reach - GRID_MIN) / STEP));
      const j0 = Math.max(0, Math.floor((dep.z - reach - GRID_MIN) / STEP));
      const j1 = Math.min(GRID_N - 1, Math.ceil((dep.z + reach - GRID_MIN) / STEP));
      for (let j = j0; j <= j1; j++) {
        const z = GRID_MIN + j * STEP;
        for (let i = i0; i <= i1; i++) {
          const x = GRID_MIN + i * STEP;
          const d = Math.hypot(x - dep.x, z - dep.z) / dep.radius;
          if (d >= 1) continue;
          const t = 1 - d * d;
          const idx = j * GRID_N + i;
          this.height[idx] = at(this.height, idx) - dep.depth * t * t;
        }
      }
    }
  }

  /**
   * Round 4b: the terrain-side half of the exit-ramp corridor. `caves.floorAt`
   * ramps the cave floor from the tube floor up toward the surface; this makes
   * the heightfield follow the SAME surface inside the corridor (same formula,
   * same guards), so every inside()↔terrain switch point is continuous in both
   * directions and walking out of a mouth is a climb, not a blocked step. The
   * ramp replaces the terrain inside the corridor — a trench through the crater
   * whose end (t = rampL) equals the carved field, meeting the hillside exactly.
   * Run between carveDepressions and composeShading.
   */
  entranceRamps(entrances: readonly Entrance[]): void {
    // Stored so reseedDunes (round 8) can re-cut the same corridors on the
    // regenerated field — the rock side never changes, so they come out
    // identical, but the pipeline order has to be replayed exactly.
    this.entrances = entrances;
    for (const e of entrances) {
      const reach = e.rampL + 4;
      const i0 = Math.max(0, Math.floor((e.x - reach - GRID_MIN) / STEP));
      const i1 = Math.min(GRID_N - 1, Math.ceil((e.x + reach - GRID_MIN) / STEP));
      const j0 = Math.max(0, Math.floor((e.z - reach - GRID_MIN) / STEP));
      const j1 = Math.min(GRID_N - 1, Math.ceil((e.z + reach - GRID_MIN) / STEP));
      for (let j = j0; j <= j1; j++) {
        const z = GRID_MIN + j * STEP;
        for (let i = i0; i <= i1; i++) {
          const x = GRID_MIN + i * STEP;
          const dx = x - e.x;
          const dz = z - e.z;
          const t = dx * e.rampAx + dz * e.rampAz;
          if (t < 0 || t > e.rampL + 3) continue;
          const q = Math.abs(dx * e.rampPx + dz * e.rampPz);
          if (q > e.rampW1) continue;
          const tc = Math.max(0, Math.min(1, t / e.rampL));
          const s = tc * tc * (3 - 2 * tc);
          const ramp = e.rampY0 + (e.rampY1 - e.rampY0) * s;
          const b = Math.max(0, Math.min(1, (q - e.rampW0) / (e.rampW1 - e.rampW0)));
          const bs = b * b * (3 - 2 * b);
          const idx = j * GRID_N + i;
          this.height[idx] = ramp + (at(this.height, idx) - ramp) * bs;
        }
      }
    }
  }

  /**
   * Normals and colours (pass 2 of 2). Central differences of the completed
   * (and carved) field; sand crest↔trough colours blended into grey-brown
   * rock with sedimentary strata banding; cave-entrance interiors darkened
   * so the mouths read dark through the glass.
   */
  composeShading(): void {
    const h = this.height;
    const relief = this.relief;
    const n = GRID_N * GRID_N;
    const normals = new Float32Array(n * 3);
    const colors = new Float32Array(n * 3);
    const rockness = new Float32Array(n);
    const invMax = this.maxRelief > 0 ? 1 / this.maxRelief : 0;
    for (let j = 0; j < GRID_N; j++) {
      const z = GRID_MIN + j * STEP;
      for (let i = 0; i < GRID_N; i++) {
        const idx = j * GRID_N + i;
        const x = GRID_MIN + i * STEP;
        const d = at(relief, idx);
        const m = at(this.mask, idx);
        // Central differences of the completed field.
        const iL = i > 0 ? i - 1 : i;
        const iR = i < GRID_N - 1 ? i + 1 : i;
        const jD = j > 0 ? j - 1 : j;
        const jU = j < GRID_N - 1 ? j + 1 : j;
        const dhdx = (at(h, j * GRID_N + iR) - at(h, j * GRID_N + iL)) / ((iR - iL) * STEP);
        const dhdz = (at(h, jU * GRID_N + i) - at(h, jD * GRID_N + i)) / ((jU - jD) * STEP);
        const inv = 1 / Math.hypot(dhdx, 1, dhdz);
        normals[idx * 3] = -dhdx * inv;
        normals[idx * 3 + 1] = inv;
        normals[idx * 3 + 2] = -dhdz * inv;
        // Colour: crest ↔ trough by relief in the sand, grey-brown rock with
        // strata in the rock zone, blended by the mask.
        const reliefT = clamp01(d * invMax);
        const slope = Math.hypot(dhdx, dhdz);
        const shade = 1 - 0.22 * clamp01((slope - 0.25) / 0.45);
        const j1 = (hash2(i, j, 777) - 0.5) * 0.045;
        const j2 = (hash2(i, j, 1777) - 0.5) * 0.045;
        const j3 = (hash2(i, j, 2777) - 0.5) * 0.045;
        // Round 7c strata palette: ≈22 m beds — pale Disi-like bands between
        // case-hardened red-brown faces; dark varnish streaks down the steep
        // walls; wind-blown dust settling on the flat benches.
        const bedJit = 4 * fbm2(x / 90, z / 90, 2, WORLD_SEED + 91);
        const bed = 0.5 + 0.5 * Math.sin(at(h, idx) * ((Math.PI * 2) / 22) + bedJit);
        const faceT = clamp01((slope - 0.9) / 0.9);
        const dustT = clamp01((0.45 - slope) / 0.3) * clamp01((m - 0.4) / 0.4);
        const varnish = 0.75 + 0.5 * fbm2(x / 11, z / 11, 2, WORLD_SEED + 97);
        // Rock-ness for the close-up stone detail: the mask alone would put
        // noise on the rock zone's flat benches too; steepness concentrates it
        // on the walls and broken ground where stone actually shows.
        rockness[idx] = clamp01(m * (0.55 + 0.45 * clamp01((slope - 0.3) / 0.8)));
        for (let c = 0; c < 3; c++) {
          const lo = comp3(TROUGH, c);
          const hi = comp3(CREST, c);
          const sandV = lo + (hi - lo) * reliefT;
          const bedV = comp3(ROCK_RED, c) + (comp3(ROCK_PALE, c) - comp3(ROCK_RED, c)) * bed * 0.85;
          const faceV = bedV + (comp3(ROCK_DARK, c) - bedV) * faceT * (0.35 + 0.45 * varnish);
          const rockV = faceV + (comp3(TROUGH, c) - faceV) * dustT * 0.5;
          let v = (sandV * (1 - m) + rockV * m) * shade + (c === 0 ? j1 : c === 1 ? j2 : j3);
          // Cave-entrance darkening: the depressions read as shadowed mouths.
          for (const dep of this.depressions) {
            const dd = Math.hypot(x - dep.x, z - dep.z) / dep.radius;
            if (dd < 1.35) v *= 0.24 + 0.76 * smooth(clamp01(dd / 1.35));
          }
          colors[idx * 3 + c] = clamp01(v);
        }
      }
    }
    this.normals = normals;
    this.colors = colors;
    this.rockness = rockness;
  }

  // --- meshing ---------------------------------------------------------------

  /** Fill one chunk's vertex arrays from the current (post-reseed) field. */
  private fillChunk(ci: number, cj: number, pos: Float32Array, nor: Float32Array, col: Float32Array, rock: Float32Array): void {
    const V = CHUNK_CELLS + 1;
    const i0 = ci * CHUNK_CELLS;
    const j0 = cj * CHUNK_CELLS;
    for (let jj = 0; jj < V; jj++) {
      const j = j0 + jj;
      for (let ii = 0; ii < V; ii++) {
        const i = i0 + ii;
        const src = j * GRID_N + i;
        const dst = (jj * V + ii) * 3;
        const [px, pz] = clampToDish(GRID_MIN + i * STEP, GRID_MIN + j * STEP);
        pos[dst] = px;
        pos[dst + 1] = at(this.height, src);
        pos[dst + 2] = pz;
        nor[dst] = at(this.normals, src * 3);
        nor[dst + 1] = at(this.normals, src * 3 + 1);
        nor[dst + 2] = at(this.normals, src * 3 + 2);
        col[dst] = at(this.colors, src * 3);
        col[dst + 1] = at(this.colors, src * 3 + 1);
        col[dst + 2] = at(this.colors, src * 3 + 2);
        rock[jj * V + ii] = at(this.rockness, src);
      }
    }
  }

  /** 4×4 chunks of 92×92 cells; 93×93 verts each, Uint16 indices. */
  mesh(gl: GL): void {
    const V = CHUNK_CELLS + 1;
    const index = new Uint16Array(CHUNK_CELLS * CHUNK_CELLS * 6);
    let k = 0;
    for (let jj = 0; jj < CHUNK_CELLS; jj++) {
      for (let ii = 0; ii < CHUNK_CELLS; ii++) {
        const a = jj * V + ii;
        const b = a + 1;
        const c = a + V;
        const d = c + 1;
        // Rows run +x, columns +z: outward (up) CCW is (a,c,b)/(b,c,d).
        index[k] = a; index[k + 1] = c; index[k + 2] = b;
        index[k + 3] = b; index[k + 4] = c; index[k + 5] = d;
        k += 6;
      }
    }
    for (let cj = 0; cj < CHUNKS; cj++) {
      for (let ci = 0; ci < CHUNKS; ci++) {
        const pos = new Float32Array(V * V * 3);
        const nor = new Float32Array(V * V * 3);
        const col = new Float32Array(V * V * 3);
        const rock = new Float32Array(V * V);
        this.fillChunk(ci, cj, pos, nor, col, rock);
        this.chunkArrays.push({ pos, nor, col, rock });
        this.chunks.push(new Mesh(gl, MESH_ATTRS, { aPos: pos, aNormal: nor, aColor: col, aRock: rock }, index));
      }
    }
  }

  /** Re-upload every chunk's vertex buffers from the current field (round 8
   *  reseed: the morph costs 16 buffer uploads, not 16 fresh meshes). */
  updateMesh(): void {
    for (let i = 0; i < this.chunks.length; i++) {
      const arr = this.chunkArrays[i];
      const chunk = this.chunks[i];
      if (arr === undefined || chunk === undefined) continue;
      chunk.update({ aPos: arr.pos, aNormal: arr.nor, aColor: arr.col, aRock: arr.rock });
    }
  }

  /**
   * Round 8 — the storm's reseed: regenerate the SAND field under a new seed
   * (rock ridge field, mask, caves and ramps all stay put) and replay the
   * post-synthesis pipeline in the exact boot order (relax → bowl → carve →
   * ramps → shading → buffers). One-shot, hidden under the storm wall.
   */
  reseedDunes(sandSeed: number): void {
    const relief = this.synthesize(sandSeed);
    this.relax(relief);
    this.composeHeights(relief);
    this.carveDepressions(this.depressions);
    this.entranceRamps(this.entrances);
    this.composeShading();
    this.updateMesh();
    this.stats.maxRelief = this.maxRelief;
    this.stats.maxSlope = this.maxSlope;
  }

  // --- queries ---------------------------------------------------------------

  private normals = new Float32Array(0);
  private colors = new Float32Array(0);
  /** Round 7c: rock-ness per sample (mask × steepness) — drives the
   *  close-up stone detail in the terrain fragment shader. */
  private rockness = new Float32Array(0);
  private maxRelief = 0;
  private maxSlope = 0;

  /** Bilinear height sample of the final field, clamped to the grid. */
  heightAt(x: number, z: number): number {
    const fx = Math.min(Math.max((x - GRID_MIN) / STEP, 0), GRID_N - 1.001);
    const fz = Math.min(Math.max((z - GRID_MIN) / STEP, 0), GRID_N - 1.001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const i1 = Math.min(i + 1, GRID_N - 1);
    const j1 = Math.min(j + 1, GRID_N - 1);
    const h00 = at(this.height, j * GRID_N + i);
    const h10 = at(this.height, j * GRID_N + i1);
    const h01 = at(this.height, j1 * GRID_N + i);
    const h11 = at(this.height, j1 * GRID_N + i1);
    const top = h00 + (h10 - h00) * tx;
    const bot = h01 + (h11 - h01) * tx;
    return top + (bot - top) * tz;
  }

  /** Round 7c debug: the shaded colour at the nearest sample — the strata
   *  palette is measurable here, not just eyeballable in a screenshot. */
  colorAt(x: number, z: number): [number, number, number] {
    const i = Math.min(GRID_N - 1, Math.max(0, Math.round((x - GRID_MIN) / STEP)));
    const j = Math.min(GRID_N - 1, Math.max(0, Math.round((z - GRID_MIN) / STEP)));
    const idx = j * GRID_N + i;
    return [at(this.colors, idx * 3), at(this.colors, idx * 3 + 1), at(this.colors, idx * 3 + 2)];
  }
}

/** Spawn: desert side, ~10 m short of the rock zone's safety line (the
 *  mask-0.5 boundary, where the worm can no longer swallow) — round 7c-6,
 *  user request: the rocks are a few steps away instead of a two-minute
 *  walk, and the inside camera faces the new cliffs from the first frame.
 *  The 150-250 m spec in PLAN §3 is superseded by that request. */
export const spawnPoint = (): [number, number] => {
  let lo = GRID_MIN;
  let hi = GRID_MAX;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (rockMaskAt(mid, 0) > 0.5) hi = mid;
    else lo = mid;
  }
  return [lo - 10, 0];
};
