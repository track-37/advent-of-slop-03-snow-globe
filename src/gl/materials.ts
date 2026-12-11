/**
 * Shader programs. GLSL ES 1.00 (attribute/varying) so the same source
 * compiles under both webgl1 and webgl2.
 */

import { Program, type GL } from './renderer';

/** Shared vertex stage: world position + world normal (uniform scale only). */
const SURFACE_VS = `
attribute vec3 aPos;
attribute vec3 aNormal;
uniform mat4 uProj;
uniform mat4 uView;
uniform mat4 uModel;
varying vec3 vWorld;
varying vec3 vNormal;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vNormal = mat3(uModel) * aNormal;
  gl_Position = uProj * uView * world;
}
`;

const SURFACE_FS = `
precision mediump float;
varying vec3 vWorld;
varying vec3 vNormal;
uniform vec3 uColor;
uniform vec3 uLightDir;
uniform vec3 uCamPos;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
void main() {
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uLightDir);
  float diff = max(dot(N, L), 0.0);
  vec3 col = uColor * (0.34 + 0.66 * diff);
  if (uFogFar > 0.0) {
    float d = distance(vWorld, uCamPos);
    float f = clamp((d - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
    col = mix(col, uFogColor, f);
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

/** Terrain vertex stage: surface VS plus a per-vertex sand colour. */
const TERRAIN_VS = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec3 aColor;
uniform mat4 uProj;
uniform mat4 uView;
uniform mat4 uModel;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vColor;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vNormal = mat3(uModel) * aNormal;
  vColor = aColor;
  gl_Position = uProj * uView * world;
}
`;

const TERRAIN_FS = `
precision mediump float;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vColor;
uniform vec3 uColor;
uniform vec3 uLightDir;
uniform vec3 uCamPos;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
void main() {
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uLightDir);
  float diff = max(dot(N, L), 0.0);
  vec3 col = uColor * vColor * (0.34 + 0.66 * diff);
  if (uFogFar > 0.0) {
    float d = distance(vWorld, uCamPos);
    float f = clamp((d - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
    col = mix(col, uFogColor, f);
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Glass vertex stage: surface VS plus the signed distance from the fragment's
 * world position to the centre plane through the sphere (perpendicular to the
 * view direction). Computed here in highp — the FS runs mediump, where a
 * ~3 km coordinate has a 2-4 m ulp and the sign of a few-metre difference
 * flips at random (that flip was the speckle).
 */
const GLASS_VS = `
attribute vec3 aPos;
attribute vec3 aNormal;
uniform mat4 uProj;
uniform mat4 uView;
uniform mat4 uModel;
uniform vec3 uCamPos;
uniform vec3 uCamFwd;
uniform float uCenterPlane;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vSide;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vNormal = mat3(uModel) * aNormal;
  vSide = dot(world.xyz - uCamPos, uCamFwd) - uCenterPlane;
  gl_Position = uProj * uView * world;
}
`;

const GLASS_FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 vWorld;
varying vec3 vNormal;
varying float vSide;
uniform vec3 uCamPos;
uniform vec3 uLightDir;
uniform vec3 uTint;
uniform float uBackPass;
void main() {
  // The back pass (cull FRONT) also catches the near-side lower band of the
  // sphere, where outward normals point away from a raised camera. Those
  // fragments sit in front of the sand and would wash it out; the back pass
  // must only draw the far hemisphere, i.e. past the centre plane.
  if (uBackPass > 0.5 && vSide < 0.0) discard;
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorld);
  vec3 L = normalize(uLightDir);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), 90.0);
  vec3 col = uTint * (0.10 + 1.35 * fresnel) + vec3(1.0, 0.94, 0.82) * spec * 0.85;
  float alpha = clamp(0.05 + 0.55 * fresnel + spec * 0.6, 0.0, 0.92);
  gl_FragColor = vec4(col, alpha);
}
`;

/**
 * Cave fragment stage: same vertex colouring as the terrain, but the light
 * budget is the "dim but navigable" one (PLAN §7): ambient ≈ 0.15 plus a
 * diffuse term. Depth-from-entrance darkening is baked into the vertex
 * colours by src/caves.ts, so no fog and no extra uniforms here.
 */
const CAVE_FS = `
precision mediump float;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vColor;
uniform vec3 uColor;
uniform vec3 uLightDir;
void main() {
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uLightDir);
  float diff = max(dot(N, L), 0.0);
  // Hemispherical bounce: cave floors catch light the walls miss. Keeps the
  // interior "dim but navigable" (PLAN §7) without light items.
  float bounce = 0.5 + 0.5 * N.y;
  vec3 col = uColor * vColor * (0.15 + 0.55 * diff + 0.45 * bounce);
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * Round 6 — the sky dome. The vertex stage ships the local position as the
 * direction from the dome centre (the dome mesh is built around its origin;
 * the model matrix only translates it into place) plus the world position,
 * which the fragment stage uses to clip the below-horizon skirt to just
 * inside the glass. The fragment stage paints the zenith↔horizon gradient and
 * the sun/moon discs + halos procedurally — a disc keyed to a direction can
 * only ever land on the dome side that is actually drawn, so in the globe view
 * the discs sit behind the dunes and in the inside view they ride the sky.
 * highp keeps the acos/smoothstep disc edges clean (mediump cannot resolve
 * cos values near 1).
 */
const SKY_VS = `
attribute vec3 aPos;
uniform mat4 uProj;
uniform mat4 uView;
uniform mat4 uModel;
varying vec3 vDir;
varying vec3 vWorld;
void main() {
  vDir = aPos;
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  gl_Position = uProj * uView * world;
}
`;

const SKY_FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 vDir;
varying vec3 vWorld;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uSunColor;
uniform vec3 uMoonColor;
uniform float uDayF;
uniform float uClipRadius;
void main() {
  // The dome carries a below-horizon skirt so the sun/moon discs are never
  // truncated at the rim, but the skirt must not poke through the glass:
  // drop any fragment outside the clip sphere (set to just inside the globe).
  if (length(vWorld) > uClipRadius) discard;
  vec3 dir = normalize(vDir);
  // Vertical gradient: horizon colour at the rim, zenith colour overhead.
  float h = clamp(dir.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(h, 0.6));
  // Sun: broad soft halo, then the warm disc (~4° angular radius). The halo
  // survives just below the horizon as twilight glow; the disc itself only
  // exists while its direction is above the dome rim (natural sunset).
  float sd = dot(dir, uSunDir);
  float angS = acos(clamp(sd, -1.0, 1.0));
  col += uSunColor * pow(max(sd, 0.0), 7.0) * (0.12 + 0.45 * uDayF);
  float sunDisc = 1.0 - smoothstep(0.045, 0.075, angS);
  col = mix(col, uSunColor * 1.2, sunDisc);
  // Moon: paler, smaller (~2.4°) with a faint halo. Anti-solar, so it is
  // only above the rim when the sun is down — no gating needed.
  float md = dot(dir, uMoonDir);
  float angM = acos(clamp(md, -1.0, 1.0));
  col += uMoonColor * pow(max(md, 0.0), 14.0) * 0.16;
  float moonDisc = 1.0 - smoothstep(0.028, 0.048, angM);
  col = mix(col, uMoonColor, moonDisc);
  gl_FragColor = vec4(col, 1.0);
}
`;

/** Lambert surface with optional distance fog (uFogFar <= 0 disables it). */
export const createSurfaceProgram = (gl: GL): Program => new Program(gl, SURFACE_VS, SURFACE_FS);

/** Surface program with per-vertex colour multiplied into uColor (terrain). */
export const createTerrainProgram = (gl: GL): Program => new Program(gl, TERRAIN_VS, TERRAIN_FS);

/** Cave interiors: terrain vertex stage, dim ambient + diffuse (PLAN §7). */
export const createCaveProgram = (gl: GL): Program => new Program(gl, TERRAIN_VS, CAVE_FS);

/** Fresnel glass: tinted rim, warm specular glint, alpha from fresnel+spec. */
export const createGlassProgram = (gl: GL): Program => new Program(gl, GLASS_VS, GLASS_FS);

/** Round 6: sky dome — gradient + sun/moon discs and halos (see SKY_FS). */
export const createSkyProgram = (gl: GL): Program => new Program(gl, SKY_VS, SKY_FS);