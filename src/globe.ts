/**
 * The globe itself: glass sphere on a bronze pedestal, with a placeholder
 * sand mound inside. Round 1 is static — terrain, worms and storms arrive in
 * later rounds; this module owns the glass and the pedestal only.
 *
 * All sizes are in metres, relative to the globe radius (804.672 m = one
 * mile diameter, PLAN.md §3).
 */

import { Mesh, type GL, type MeshAttrib, type Program } from './gl/renderer';
import { makeSphere, makeTube } from './gl/geometry';
import { identity, translate, trs, type Mat4, type Vec3 } from './gl/math';

const GLASS_TINT: Vec3 = [0.62, 0.72, 0.85];
const COLUMN_COLOR: Vec3 = [0.30, 0.22, 0.13]; // dark bronze
const BASE_COLOR: Vec3 = [0.24, 0.17, 0.10]; // slightly darker
const SAND_COLOR: Vec3 = [0.72, 0.58, 0.38];

const MESH_ATTRS: MeshAttrib[] = [
  { name: 'aPos', size: 3 },
  { name: 'aNormal', size: 3 },
];

/** Small helper: uniformMatrix4fv through Program's throwing uniform(). */
const setMatrix = (p: Program, name: string, m: Mat4): void => {
  p.gl.uniformMatrix4fv(p.uniform(name), false, m);
};

export class GlobeScene {
  private readonly gl: GL;
  private readonly surface: Program;
  private readonly glass: Program;

  private readonly column: Mesh;
  private readonly base: Mesh;
  private readonly mound: Mesh;
  private readonly glassMesh: Mesh;

  private readonly columnModel: Mat4;
  private readonly baseModel: Mat4;
  private readonly moundModel: Mat4;
  private readonly glassModel: Mat4;

  constructor(gl: GL, surface: Program, glass: Program, radius: number) {
    this.gl = gl;
    this.surface = surface;
    this.glass = glass;
    const R = radius;

    const columnGeo = makeTube(0.66 * R, 0.90 * R, 48);
    const baseGeo = makeTube(0.95 * R, 0.18 * R, 48);
    const moundGeo = makeSphere(1, 40, 24);
    const glassGeo = makeSphere(R, 64, 48);

    this.column = new Mesh(gl, MESH_ATTRS, {
      aPos: columnGeo.position,
      aNormal: columnGeo.normal,
    }, columnGeo.index);
    this.base = new Mesh(gl, MESH_ATTRS, {
      aPos: baseGeo.position,
      aNormal: baseGeo.normal,
    }, baseGeo.index);
    this.mound = new Mesh(gl, MESH_ATTRS, {
      aPos: moundGeo.position,
      aNormal: moundGeo.normal,
    }, moundGeo.index);
    this.glassMesh = new Mesh(gl, MESH_ATTRS, {
      aPos: glassGeo.position,
      aNormal: glassGeo.normal,
    }, glassGeo.index);

    // Column spans -1.62R..-0.72R so the sphere's bottom hides inside it.
    this.columnModel = translate(0, -1.17 * R, 0);
    this.baseModel = translate(0, -1.71 * R, 0);
    // Squashed sphere: max distance from the origin ≈ 0.97R, inside the glass.
    this.moundModel = trs(0, -0.55 * R, 0, 0, 0.80 * R, 0.35 * R, 0.80 * R);
    this.glassModel = identity();
  }

  /**
   * Opaque pedestal + mound first, then the glass in two passes (back faces,
   * then front faces) so the transparent shell layers correctly. Restores all
   * GL state it touched before returning.
   */
  draw(proj: Mat4, view: Mat4, camPos: Vec3, lightDir: Vec3): void {
    const gl = this.gl;

    // 1) Opaque pass.
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.drawSurface(this.column, this.columnModel, COLUMN_COLOR, proj, view, camPos, lightDir);
    this.drawSurface(this.base, this.baseModel, BASE_COLOR, proj, view, camPos, lightDir);
    this.drawSurface(this.mound, this.moundModel, SAND_COLOR, proj, view, camPos, lightDir);

    // 2) Glass: blended, no depth writes, back faces then front faces.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.enable(gl.DEPTH_TEST);
    gl.cullFace(gl.FRONT); // draw the inside (back) of the sphere first
    this.drawGlass(proj, view, camPos, lightDir);
    gl.cullFace(gl.BACK); // then the outside (front)
    this.drawGlass(proj, view, camPos, lightDir);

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
    // Fog off in globe view (round 1); the inside floor turns it on.
    p.gl.uniform3f(p.uniform('uFogColor'), 0, 0, 0);
    p.gl.uniform1f(p.uniform('uFogNear'), 0);
    p.gl.uniform1f(p.uniform('uFogFar'), 0);
    mesh.draw(p);
  }

  private drawGlass(proj: Mat4, view: Mat4, camPos: Vec3, lightDir: Vec3): void {
    const p = this.glass;
    p.use();
    setMatrix(p, 'uProj', proj);
    setMatrix(p, 'uView', view);
    setMatrix(p, 'uModel', this.glassModel);
    p.gl.uniform3f(p.uniform('uCamPos'), camPos[0], camPos[1], camPos[2]);
    p.gl.uniform3f(p.uniform('uLightDir'), lightDir[0], lightDir[1], lightDir[2]);
    p.gl.uniform3f(p.uniform('uTint'), GLASS_TINT[0], GLASS_TINT[1], GLASS_TINT[2]);
    this.glassMesh.draw(p);
  }
}