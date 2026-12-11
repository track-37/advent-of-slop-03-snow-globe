/**
 * The star field: seeded random directions on a sphere, varied magnitude and
 * colour temperature, per-star twinkle phase. Round 1 shows them always; the
 * day/night cycle (round 6) will gate their visibility.
 */

import { Program, type GL } from './gl/renderer';
import type { Mat4 } from './gl/math';
import { mulberry32 } from './rand';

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
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d) * 2.0;
  float a = 1.0 - smoothstep(0.55, 1.0, r);
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor, a);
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
   * test off, depthMask false, additive blend, drawn first.
   */
  draw(proj: Mat4, view: Mat4, pixelRatio: number, time: number): void {
    const gl = this.gl;
    const p = this.program;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniform1f(p.uniform('uPixelRatio'), pixelRatio);
    gl.uniform1f(p.uniform('uTime'), time);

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