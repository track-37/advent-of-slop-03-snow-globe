/**
 * The sky: round 1's star field plus round 6's 5-minute day/night cycle
 * (PLAN.md §5 item 6, §3, §7 decision 8).
 *
 * One clock, one phase: `phase = (seconds/300 + 0.5) mod 1` — a full cycle in
 * exactly 300 s, starting at noon (phase 0.5 = sun at zenith). The sun's
 * elevation is `sin(2π(phase−0.25))` (0.5 → +1 zenith, 0.75 → 0 sunset,
 * 0.0 → −1 nadir, 0.25 → 0 sunrise) while the azimuth sweeps once per cycle;
 * the moon rides anti-solar (full moon at local midnight).
 *
 * `computeSky(phase)` grades the whole Arrakis palette for one phase: sky
 * dome zenith/horizon colours (pale butterscotch haze by day, orange band at
 * dusk/dawn, deep indigo-black at night), the light direction (sun while up,
 * moon otherwise) and a multiplicative light tint that dims and cools the
 * surfaces at night. The horizon colour doubles as the fog and clear colour
 * so the dune horizon melts into the sky.
 *
 * The star field: seeded random directions on a sphere, varied magnitude and
 * colour temperature, per-star twinkle phase — gated by a night factor so
 * stars fade in at sunset and out at dawn (never visible at noon).
 */

import { makeDome } from './gl/geometry';
import { createSkyProgram } from './gl/materials';
import { Mesh, Program, type GL, type MeshAttrib } from './gl/renderer';
import { translate, type Mat4, type Vec3 } from './gl/math';
import { mulberry32 } from './rand';
import { GLOBE_RADIUS } from './terrain';

// --- day/night cycle ---------------------------------------------------------

/** One full day/night cycle: exactly 300 seconds (PLAN §5 item 6). */
export const DAY_SECONDS = 300;

/** Everything the renderer needs for one phase of the cycle. */
export interface SkyState {
  /** Unit vector from the world centre toward the sun. */
  sunDir: Vec3;
  /** Unit vector toward the moon (anti-solar). */
  moonDir: Vec3;
  /** Sun elevation sin(2π(phase−0.25)): +1 zenith, 0 horizon, −1 nadir. */
  elev: number;
  /** 0 deep night → 1 full day. */
  dayF: number;
  /** 1 at the horizon crossings (dusk/dawn), 0 away from them. */
  duskF: number;
  /** Star visibility: 0 by day, 1 at night. */
  nightF: number;
  /** Dome zenith colour. */
  zenith: Vec3;
  /** Dome horizon colour — also the fog and clear colour. */
  horizon: Vec3;
  /** Surface light direction: sun while up, moon otherwise. */
  lightDir: Vec3;
  /** Multiplicative surface tint (uColor): day neutral-warm, dusk orange and
   *  dimmer, night cool and dim — the ambient floor drops with it. */
  lightTint: Vec3;
  /** Cave tint: half-strength grade so cave interiors stay "dim but
   *  navigable" (PLAN §7) instead of going near-black at night. */
  caveTint: Vec3;
}

const TAU = Math.PI * 2;
/** Azimuth offset so the sun does not set exactly along a world axis. */
const AZ_OFFSET = 0.7;

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const mix3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

// Arrakis palette (PLAN §3/§5: pale butterscotch/blue-ish haze by day, an
// orange band near the horizon at dusk/dawn, deep indigo-black at night).
const DAY_ZENITH: Vec3 = [0.35, 0.54, 0.74];
const DAY_HORIZON: Vec3 = [0.87, 0.78, 0.6];
const DUSK_ZENITH: Vec3 = [0.32, 0.24, 0.38];
const DUSK_HORIZON: Vec3 = [0.96, 0.45, 0.17];
const NIGHT_ZENITH: Vec3 = [0.012, 0.016, 0.05];
const NIGHT_HORIZON: Vec3 = [0.045, 0.055, 0.115];
// Light tints (multiplied into uColor; magnitude = intensity grade).
const DAY_TINT: Vec3 = [1.0, 0.98, 0.92];
const DUSK_TINT: Vec3 = [0.85, 0.52, 0.32];
const NIGHT_TINT: Vec3 = [0.3, 0.36, 0.52];
const WHITE: Vec3 = [1, 1, 1];

/** Disc colours for the dome shader. */
export const SUN_COLOR: Vec3 = [1.0, 0.87, 0.62];
export const MOON_COLOR: Vec3 = [0.82, 0.86, 0.95];

/** Grade the whole sky for one phase (see SkyState). Pure function. */
export const computeSky = (phase: number): SkyState => {
  const th = TAU * (phase - 0.25);
  const elev = Math.sin(th);
  // Horizontal scale of the sun direction: |cos θ| keeps sunDir a unit vector
  // for every phase (h² + elev² = 1).
  const h = Math.abs(Math.cos(th));
  const az = TAU * phase + AZ_OFFSET;
  const sunDir: Vec3 = [h * Math.cos(az), elev, h * Math.sin(az)];
  const moonDir: Vec3 = [-sunDir[0], -sunDir[1], -sunDir[2]];

  const dayF = smoothstep(-0.06, 0.25, elev);
  const duskF = clamp01(1 - Math.abs(elev) / 0.3);
  // Stars fade in only once the sun is properly down: at the horizon crossing
  // (dusk/dawn) the glare still wins, so the window starts below zero.
  const nightF = 1 - smoothstep(-0.16, 0.03, elev);

  const zenith = mix3(mix3(NIGHT_ZENITH, DAY_ZENITH, dayF), DUSK_ZENITH, duskF * 0.75);
  const horizon = mix3(mix3(NIGHT_HORIZON, DAY_HORIZON, dayF), DUSK_HORIZON, duskF * 0.85);
  const lightTint = mix3(mix3(NIGHT_TINT, DAY_TINT, dayF), DUSK_TINT, duskF * 0.8);
  const caveTint = mix3(WHITE, lightTint, 0.45);

  // The direction flip at elev = 0 is masked by the dim dusk tint: at the
  // crossing the light contributes almost nothing either way.
  const lightDir: Vec3 = elev > 0 ? sunDir : moonDir;

  return { sunDir, moonDir, elev, dayF, duskF, nightF, zenith, horizon, lightDir, lightTint, caveTint };
};

// --- sky dome ------------------------------------------------------------------

/**
 * Dome geometry: upper hemisphere extended `DOME_BELOW_DEG` below the rim,
 * radius 580 m, centred 500 m below the globe centre. The numbers keep it
 * clear of everything (verified against the round-3 world): the bowl's terrain
 * never rises above ≈ −460 m while the dome surface sits ≥ 100 m above it
 * everywhere; the walker stays inside (farthest dish point is 556 m from the
 * dome centre vs the 580 m radius); and the skirt is clipped in the shader to
 * `GLOBE_RADIUS − 4` so nothing pokes through the 804.672 m glass — with the
 * 580 m radius that clip lands at ≈ 5° below the horizon, which fully covers
 * the sun disc (fades out by 4.3°) and the moon (2.75°), so neither is ever
 * truncated at the rim. The rim circle itself (r = 580, y = −500) is outside
 * the 550 m dish and above the −587 m sand rim. From inside it reads as the
 * sky overhead; from the globe view its far side reads through the glass
 * (front faces culled, so the near side never blocks the dunes).
 */
export const DOME_RADIUS = 580;
export const DOME_CENTER_Y = -500;
/** Below-horizon skirt generated for the dome; the shader clip trims it. */
export const DOME_BELOW_DEG = 20;
/** Clip sphere: just inside the glass so the skirt can never poke out. */
export const DOME_CLIP_RADIUS = GLOBE_RADIUS - 4;

const DOME_ATTRS: MeshAttrib[] = [{ name: 'aPos', size: 3 }];

export class SkyDome {
  private readonly gl: GL;
  private readonly program: Program;
  private readonly mesh: Mesh;
  private readonly model: Mat4;

  constructor(gl: GL) {
    this.gl = gl;
    this.program = createSkyProgram(gl);
    const geo = makeDome(DOME_RADIUS, 48, 30, DOME_BELOW_DEG);
    this.mesh = new Mesh(gl, DOME_ATTRS, { aPos: geo.position }, geo.index);
    this.model = translate(0, DOME_CENTER_Y, 0);
  }

  /**
   * Draws the dome as the background layer: depth test on (against the freshly
   * cleared buffer) but depth mask OFF, front faces culled, blending off —
   * everything drawn later (dunes, pedestal, glass, stars) layers over it.
   * Restores the GL state it touched.
   */
  draw(proj: Mat4, view: Mat4, sky: SkyState): void {
    const gl = this.gl;
    const p = this.program;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniformMatrix4fv(p.uniform('uModel'), false, this.model);
    gl.uniform3f(p.uniform('uZenith'), sky.zenith[0], sky.zenith[1], sky.zenith[2]);
    gl.uniform3f(p.uniform('uHorizon'), sky.horizon[0], sky.horizon[1], sky.horizon[2]);
    gl.uniform3f(p.uniform('uSunDir'), sky.sunDir[0], sky.sunDir[1], sky.sunDir[2]);
    gl.uniform3f(p.uniform('uMoonDir'), sky.moonDir[0], sky.moonDir[1], sky.moonDir[2]);
    gl.uniform3f(p.uniform('uSunColor'), SUN_COLOR[0], SUN_COLOR[1], SUN_COLOR[2]);
    gl.uniform3f(p.uniform('uMoonColor'), MOON_COLOR[0], MOON_COLOR[1], MOON_COLOR[2]);
    gl.uniform1f(p.uniform('uDayF'), sky.dayF);
    gl.uniform1f(p.uniform('uClipRadius'), DOME_CLIP_RADIUS);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.FRONT);
    gl.disable(gl.BLEND);
    this.mesh.draw(p);
    // Restore for the layers that follow.
    gl.depthMask(true);
    gl.cullFace(gl.BACK);
  }
}

// --- star field -----------------------------------------------------------------

const POINT_VS = `
attribute vec3 aPos;
attribute float aSize;
attribute vec3 aColor;
attribute float aPhase;
uniform mat4 uProj;
uniform mat4 uView;
uniform float uPixelRatio;
uniform float uTime;
varying vec3 vColor;
void main() {
  vColor = aColor;
  float twinkle = 0.82 + 0.18 * sin(uTime * (0.6 + aPhase) + aPhase * 37.0);
  gl_PointSize = max(1.0, aSize * uPixelRatio * twinkle);
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}
`;

const POINT_FS = `
precision mediump float;
varying vec3 vColor;
uniform float uNight;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d) * 2.0;
  float a = 1.0 - smoothstep(0.55, 1.0, r);
  if (a < 0.01) discard;
  // Night factor (round 6): stars fade in at sunset, out at dawn — invisible
  // at noon (uNight = 0 there, and main.ts skips the draw entirely).
  gl_FragColor = vec4(vColor, a * uNight);
}
`;

export class Starfield {
  private readonly gl: GL;
  private readonly program: Program;
  private readonly count: number;
  private readonly posBuffer: WebGLBuffer;
  private readonly sizeBuffer: WebGLBuffer;
  private readonly colorBuffer: WebGLBuffer;
  private readonly phaseBuffer: WebGLBuffer;

  constructor(gl: GL, seed = 20261203, count = 2000, radius = 7000) {
    this.gl = gl;
    this.count = count;
    const rand = mulberry32(seed);
    const pos = new Float32Array(count * 3);
    const size = new Float32Array(count);
    const color = new Float32Array(count * 3);
    const phase = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      // Uniform direction on the sphere: z = 2u-1, phi = 2πv.
      const u = rand();
      const v = rand();
      const z = 2 * u - 1;
      const phi = 2 * Math.PI * v;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      pos[i * 3] = radius * r * Math.cos(phi);
      pos[i * 3 + 1] = radius * r * Math.sin(phi);
      pos[i * 3 + 2] = radius * z;
      // Magnitude: mostly small, a few bright.
      size[i] = 0.9 + rand() * rand() * 2.4;
      // Colour temperature: warm ↔ cool mix.
      const t = rand();
      color[i * 3] = 1.0 + (0.75 - 1.0) * t;
      color[i * 3 + 1] = 0.9 + (0.85 - 0.9) * t;
      color[i * 3 + 2] = 0.75 + (1.0 - 0.75) * t;
      phase[i] = rand() * Math.PI * 2;
    }

    const buffer = (data: Float32Array): WebGLBuffer => {
      const b = gl.createBuffer();
      if (b === null) throw new Error('gl.createBuffer() returned null');
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return b;
    };
    this.posBuffer = buffer(pos);
    this.sizeBuffer = buffer(size);
    this.colorBuffer = buffer(color);
    this.phaseBuffer = buffer(phase);

    this.program = new Program(gl, POINT_VS, POINT_FS);
  }

  /**
   * Draws the points. The CALLER owns depth/blend state — typically depth
   * test off, depthMask false, additive blend, drawn after the sky dome so
   * the night-gated stars sit on the dome gradient. `night` (round 6) scales
   * star alpha: 0 at noon, 1 at night.
   */
  draw(proj: Mat4, view: Mat4, pixelRatio: number, time: number, night = 1): void {
    const gl = this.gl;
    const p = this.program;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniform1f(p.uniform('uPixelRatio'), pixelRatio);
    gl.uniform1f(p.uniform('uTime'), time);
    gl.uniform1f(p.uniform('uNight'), night);

    const enabled: number[] = [];
    const bind = (buf: WebGLBuffer, name: string, size: number): void => {
      const loc = p.attrib(name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      enabled.push(loc);
    };
    bind(this.posBuffer, 'aPos', 3);
    bind(this.sizeBuffer, 'aSize', 1);
    bind(this.colorBuffer, 'aColor', 3);
    bind(this.phaseBuffer, 'aPhase', 1);

    gl.drawArrays(gl.POINTS, 0, this.count);

    // Disable our arrays again so a later program with fewer attributes never
    // sees a stale enabled array (a classic WebGL1 validation trap).
    for (const loc of enabled) gl.disableVertexAttribArray(loc);
  }
}
