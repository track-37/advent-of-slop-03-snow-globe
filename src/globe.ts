/**
 * The globe itself: glass sphere on a bronze pedestal. Round 2: the sand
 * mound is gone — `src/terrain.ts` owns the dunes and is drawn by main.ts
 * before the glass; this module keeps the pedestal and the glass only. The
 * column's top follows the dish bowl (sunk 1 m under it) so the sand always
 * covers the seat and the glass still reads as seated in the pedestal.
 *
 * All sizes are in metres, relative to the globe radius (804.672 m = one
 * mile diameter, PLAN.md §3).
 */

import { Mesh, type GL, type MeshAttrib, type Program } from './gl/renderer';
import { makeDishSeat, makeSphere, makeTube } from './gl/geometry';
import { identity, translate, type Mat4, type Vec3 } from './gl/math';

const GLASS_TINT: Vec3 = [0.62, 0.72, 0.85];
const COLUMN_COLOR: Vec3 = [0.30, 0.22, 0.13]; // dark bronze
const BASE_COLOR: Vec3 = [0.24, 0.17, 0.10]; // slightly darker

const MESH_ATTRS: MeshAttrib[] = [
  { name: 'aPos', size: 3 },
  { name: 'aNormal', size: 3 },
];

/** Small helper: uniformMatrix4fv through Program's throwing uniform(). */
const setMatrix = (p: Program, name: string, m: Mat4): void => {
  p.gl.uniformMatrix4fv(p.uniform(name), false, m);
};

/** Column-major element read that satisfies noUncheckedIndexedAccess. */
const mAt = (m: Mat4, i: number): number => {
  const v = m[i];
  return v === undefined ? 0 : v;
};

export class GlobeScene {
  private readonly gl: GL;
  private readonly surface: Program;
  private readonly glass: Program;

  private readonly column: Mesh;
  private readonly base: Mesh;
  private readonly glassMesh: Mesh;

  private readonly columnModel: Mat4;
  private readonly baseModel: Mat4;
  private readonly glassModel: Mat4;

  constructor(gl: GL, surface: Program, glass: Program, radius: number) {
    this.gl = gl;
    this.surface = surface;
    this.glass = glass;
    const R = radius;

    // Seat: wall from inside the base up to a cap that follows the dish
    // bowl, sunk 6 m under it (more than the depth-buffer resolution at
    // globe-view distance, so the sand always wins the depth test and the
    // cap never z-fights or peeks through). The bottom sits 8 m below the
    // base top cap for the same reason.
    const columnGeo = makeDishSeat(0.66 * R, R, -1.62 * R - 8, 6.0);
    const baseGeo = makeTube(0.95 * R, 0.18 * R, 48);
    const glassGeo = makeSphere(R, 64, 48);

    this.column = new Mesh(gl, MESH_ATTRS, {
      aPos: columnGeo.position,
      aNormal: columnGeo.normal,
    }, columnGeo.index);
    this.base = new Mesh(gl, MESH_ATTRS, {
      aPos: baseGeo.position,
      aNormal: baseGeo.normal,
    }, baseGeo.index);
    this.glassMesh = new Mesh(gl, MESH_ATTRS, {
      aPos: glassGeo.position,
      aNormal: glassGeo.normal,
    }, glassGeo.index);

    // Column spans -1.62R..bowl(0.66R)-1m so the sphere's bottom hides inside it.
    this.columnModel = identity();
    this.baseModel = translate(0, -1.71 * R, 0);
    this.glassModel = identity();
  }

  /**
   * Opaque pedestal first, then the glass in two passes (back faces,
   * then front faces) so the transparent shell layers correctly. The dunes
   * are drawn by main.ts before this. `lightDir` is the graded sun/moon
   * direction and `tint` the graded day/night light tint (round 6) applied to
   * the pedestal's bronze; the glass keeps its material tint and only its
   * specular follows the light. Restores all GL state it touched before
   * returning.
   */
  draw(proj: Mat4, view: Mat4, camPos: Vec3, lightDir: Vec3, tint: Vec3): void {
    const gl = this.gl;

    // 1) Opaque pass.
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    const graded = (c: Vec3): Vec3 => [c[0] * tint[0], c[1] * tint[1], c[2] * tint[2]];
    this.drawSurface(this.column, this.columnModel, graded(COLUMN_COLOR), proj, view, camPos, lightDir);
    this.drawSurface(this.base, this.baseModel, graded(BASE_COLOR), proj, view, camPos, lightDir);

    // 2) Glass: blended, no depth writes, back faces then front faces.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.enable(gl.DEPTH_TEST);
    gl.cullFace(gl.FRONT); // draw the inside (back) of the sphere first
    this.drawGlass(proj, view, camPos, lightDir, true);
    gl.cullFace(gl.BACK); // then the outside (front)
    this.drawGlass(proj, view, camPos, lightDir, false);

    // Restore state for the next frame.
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.cullFace(gl.BACK);
  }

  private drawSurface(
    mesh: Mesh, model: Mat4, color: Vec3,
    proj: Mat4, view: Mat4, camPos: Vec3, lightDir: Vec3,
  ): void {
    const p = this.surface;
    p.use();
    setMatrix(p, 'uProj', proj);
    setMatrix(p, 'uView', view);
    setMatrix(p, 'uModel', model);
    p.gl.uniform3f(p.uniform('uColor'), color[0], color[1], color[2]);
    p.gl.uniform3f(p.uniform('uLightDir'), lightDir[0], lightDir[1], lightDir[2]);
    p.gl.uniform3f(p.uniform('uCamPos'), camPos[0], camPos[1], camPos[2]);
    // Fog off for the pedestal; the inside dunes (terrain program) turn it on.
    p.gl.uniform3f(p.uniform('uFogColor'), 0, 0, 0);
    p.gl.uniform1f(p.uniform('uFogNear'), 0);
    p.gl.uniform1f(p.uniform('uFogFar'), 0);
    mesh.draw(p);
  }

  private drawGlass(
    proj: Mat4, view: Mat4, camPos: Vec3, lightDir: Vec3, back: boolean,
  ): void {
    const p = this.glass;
    p.use();
    setMatrix(p, 'uProj', proj);
    setMatrix(p, 'uView', view);
    setMatrix(p, 'uModel', this.glassModel);
    p.gl.uniform3f(p.uniform('uCamPos'), camPos[0], camPos[1], camPos[2]);
    p.gl.uniform3f(p.uniform('uLightDir'), lightDir[0], lightDir[1], lightDir[2]);
    p.gl.uniform3f(p.uniform('uTint'), GLASS_TINT[0], GLASS_TINT[1], GLASS_TINT[2]);
    // Camera forward from the view matrix (world -z axis), and the signed
    // distance from the camera to the centre plane through the sphere centre:
    // lets the back pass discard near-hemisphere fragments (see GLASS_FS).
    const fwd: Vec3 = [-mAt(view, 2), -mAt(view, 6), -mAt(view, 10)];
    p.gl.uniform3f(p.uniform('uCamFwd'), fwd[0], fwd[1], fwd[2]);
    p.gl.uniform1f(p.uniform('uCenterPlane'), -(camPos[0] * fwd[0] + camPos[1] * fwd[1] + camPos[2] * fwd[2]));
    p.gl.uniform1f(p.uniform('uBackPass'), back ? 1 : 0);
    this.glassMesh.draw(p);
  }
}