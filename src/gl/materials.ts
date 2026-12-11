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

const GLASS_FS = `
precision mediump float;
varying vec3 vWorld;
varying vec3 vNormal;
uniform vec3 uCamPos;
uniform vec3 uLightDir;
uniform vec3 uTint;
void main() {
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

/** Lambert surface with optional distance fog (uFogFar <= 0 disables it). */
export const createSurfaceProgram = (gl: GL): Program => new Program(gl, SURFACE_VS, SURFACE_FS);

/** Fresnel glass: tinted rim, warm specular glint, alpha from fresnel+spec. */
export const createGlassProgram = (gl: GL): Program => new Program(gl, SURFACE_VS, GLASS_FS);