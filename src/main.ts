/**
 * Day 3 — Snow Globe of Arrakis. Boot, mode state machine, cameras, input and
 * the frame loop. Round 2: the dish is real — `src/terrain.ts` generates the
 * dune heightfield and its chunks are drawn in both views (through the glass,
 * and from a first-person eye at the spawn point). Player, worm and storm
 * arrive in later rounds.
 */

import './style.css';
import { createGL, Program, type GL } from './gl/renderer';
import { createGlassProgram, createSurfaceProgram, createTerrainProgram } from './gl/materials';
import { add, identity, lookAt, normalize, perspective, type Mat4, type Vec3 } from './gl/math';
import { GlobeScene } from './globe';
import { Starfield } from './sky';
import { Terrain, GLOBE_RADIUS, spawnPoint } from './terrain';
import { initUi, type Mode, type Ui } from './ui';

const FOV = (50 * Math.PI) / 180;
// Near/far chosen for depth precision at globe-view distances (~4 km): with
// near=0.1 the depth buffer resolves only ~10 m there and the pedestal's
// coplanar-ish discs z-fight. 0.8/12000 resolves ~1 m.
const NEAR = 0.8;
const FAR = 12000;
const SUBSTEP = 1 / 120;
const EYE_HEIGHT = 1.7;
const CLEAR: Vec3 = [0.012, 0.016, 0.03];
const LIGHT_DIR: Vec3 = normalize([-0.42, 0.78, 0.46]);
const FADE_MS = 460;
// Default pitch looks down into the dish: at 16° the near rim wall occludes
// most of the bowl and the dunes barely read through the glass.
const START_PITCH = 0.55;
/** Inside-view fog: dunes fade into the glass-sky haze at ~2.2 km. */
const FOG_NEAR = 250;
const FOG_FAR = 2200;

class App {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: GL;
  private readonly ui: Ui;
  private readonly surface: Program;
  private readonly terrainProgram: Program;
  private readonly stars: Starfield;
  private readonly globe: GlobeScene;
  private readonly terrain: Terrain;
  /** Chunk vertices are already in world space: identity model matrix. */
  private readonly terrainModel: Mat4 = identity();

  private mode: Mode = 'globe';
  private fading = false;
  private time = 0;

  // Globe camera: orbit around the globe. yaw/pitch are shared with the
  // inside camera (drag-look); only the pitch clamp differs per mode.
  private yaw = 0.6;
  private pitch = START_PITCH;
  private orbitDist = 3.0 * GLOBE_RADIUS;

  private dragging = false;
  private lastX = 0;
  private lastY = 0;

  private lastFrame = -1;
  private accumulator = 0;
  private dpr = 1;

  constructor() {
    const app = document.querySelector<HTMLElement>('#app');
    if (app === null) throw new Error('Missing #app in index.html');
    const canvas = document.createElement('canvas');
    canvas.id = 'scene';
    app.append(canvas);
    this.canvas = canvas;

    const gl = createGL(canvas);
    if (gl === null) throw new Error('WebGL is not available in this browser.');
    this.gl = gl;

    this.surface = createSurfaceProgram(gl);
    this.terrainProgram = createTerrainProgram(gl);
    const glass = createGlassProgram(gl);
    this.stars = new Starfield(gl);
    this.globe = new GlobeScene(gl, this.surface, glass, GLOBE_RADIUS);
    this.terrain = new Terrain(gl);
    console.info(
      `[terrain] dish generated in ${this.terrain.stats.genMs.toFixed(1)} ms ` +
      `(relief ${this.terrain.stats.maxRelief.toFixed(1)} m, ` +
      `max slope ${this.terrain.stats.maxSlope.toFixed(2)})`,
    );

    this.ui = initUi({
      onStepInside: () => this.switchMode('inside'),
      onBack: () => this.switchMode('globe'),
    });
    this.ui.setMode('globe');

    this.bindInput();
    this.bindResize();
    this.resize();

    requestAnimationFrame(this.frame);
  }

  // --- mode switching -----------------------------------------------------

  private switchMode(next: Mode): void {
    if (this.fading || next === this.mode) return;
    this.fading = true;
    this.ui.fade(true);
    window.setTimeout(() => {
      this.mode = next;
      this.ui.setMode(next);
      // Re-frame per mode: the globe wants to look down into the dish, the
      // inside camera wants a near-horizontal view with the horizon in frame.
      this.pitch = next === 'inside' ? 0.12 : START_PITCH;
      if (next === 'inside') {
        this.ui.toast('Procedural dunes at the angle of repose. Walking arrives in round 4.');
      }
      this.ui.fade(false);
      this.fading = false;
    }, FADE_MS);
  }

  // --- frame loop ----------------------------------------------------------

  private frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    if (this.lastFrame < 0) this.lastFrame = now;
    const dt = Math.min(Math.max((now - this.lastFrame) / 1000, 0), 0.1);
    this.lastFrame = now;
    this.accumulator += dt;
    while (this.accumulator >= SUBSTEP) {
      this.step(SUBSTEP);
      this.accumulator -= SUBSTEP;
    }
    this.render();
  };

  private step(dt: number): void {
    this.time += dt;
    if (this.mode === 'globe' && !this.dragging) {
      this.yaw += 0.045 * dt;
    }
  }

  // --- cameras --------------------------------------------------------------

  private globeCamera(): { view: Mat4; eye: Vec3 } {
    // Target sits at the centre of the whole snow globe (sphere top +1.0R,
    // pedestal base -1.8R), so neither end gets cut.
    const target: Vec3 = [0, -0.4 * GLOBE_RADIUS, 0];
    // Fit floor: the sphere+pedestal composition is ~2.8R tall, but the
    // pedestal sits well below the view axis, so perspective pushes it down
    // faster than linear maths suggests — measured 4.75R for comfortable
    // margins at 16:9. Portrait viewports are width-limited, so push back
    // until the globe fits across.
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const fitDist = Math.max(4.75 * GLOBE_RADIUS, (2.5 * GLOBE_RADIUS) / Math.min(aspect, 1));
    const dist = Math.max(this.orbitDist, fitDist);
    const cp = Math.cos(this.pitch);
    const eye: Vec3 = [
      target[0] + dist * cp * Math.sin(this.yaw),
      target[1] + dist * Math.sin(this.pitch),
      target[2] + dist * cp * Math.cos(this.yaw),
    ];
    return { view: lookAt(eye, target, [0, 1, 0]), eye };
  }

  private insideCamera(): { view: Mat4; eye: Vec3 } {
    // Eye stands on the dunes at the spawn point (desert side, PLAN §3).
    const [sx, sz] = spawnPoint();
    const eye: Vec3 = [sx, this.terrain.heightAt(sx, sz) + EYE_HEIGHT, sz];
    const cp = Math.cos(this.pitch);
    const forward: Vec3 = [Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp];
    return { view: lookAt(eye, add(eye, forward), [0, 1, 0]), eye };
  }

  // --- rendering ------------------------------------------------------------

  private render(): void {
    const gl = this.gl;
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const proj = perspective(FOV, aspect, NEAR, FAR);
    const { view, eye } = this.mode === 'globe' ? this.globeCamera() : this.insideCamera();

    gl.clearColor(CLEAR[0], CLEAR[1], CLEAR[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    // Stars first: no depth, additive, behind everything.
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    this.stars.draw(proj, view, this.dpr, this.time);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    if (this.mode === 'globe') {
      // Dunes opaque first (fog off outside), then pedestal + glass two-pass.
      this.drawTerrain(proj, view, eye, 0, 0);
      this.globe.draw(proj, view, eye, LIGHT_DIR);
    } else {
      this.drawTerrain(proj, view, eye, FOG_NEAR, FOG_FAR);
    }
  }

  /** The 16 dune chunks with the vertex-coloured surface program. */
  private drawTerrain(proj: Mat4, view: Mat4, eye: Vec3, fogNear: number, fogFar: number): void {
    const gl = this.gl;
    const p = this.terrainProgram;
    p.use();
    gl.uniformMatrix4fv(p.uniform('uProj'), false, proj);
    gl.uniformMatrix4fv(p.uniform('uView'), false, view);
    gl.uniformMatrix4fv(p.uniform('uModel'), false, this.terrainModel);
    gl.uniform3f(p.uniform('uColor'), 1, 1, 1); // vertex colours carry the sand
    gl.uniform3f(p.uniform('uLightDir'), LIGHT_DIR[0], LIGHT_DIR[1], LIGHT_DIR[2]);
    gl.uniform3f(p.uniform('uCamPos'), eye[0], eye[1], eye[2]);
    gl.uniform3f(p.uniform('uFogColor'), CLEAR[0], CLEAR[1], CLEAR[2]);
    gl.uniform1f(p.uniform('uFogNear'), fogNear);
    gl.uniform1f(p.uniform('uFogFar'), fogFar);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    for (const chunk of this.terrain.chunks) chunk.draw(p);
  }

  // --- input ------------------------------------------------------------------

  private bindInput(): void {
    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onKeyDown);
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Inactive pointer: dragging still works, capture is a nicety.
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.yaw += dx * 0.005;
    const limit = this.mode === 'globe' ? 1.2 : 1.4;
    this.pitch = Math.max(-limit, Math.min(limit, this.pitch - dy * 0.005));
  };

  private onPointerUp = (e: PointerEvent): void => {
    this.dragging = false;
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // Already released or never captured.
    }
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.mode !== 'globe') return;
    e.preventDefault();
    const factor = Math.exp(e.deltaY * 0.0012);
    this.orbitDist = Math.max(1.9 * GLOBE_RADIUS, Math.min(5.5 * GLOBE_RADIUS, this.orbitDist * factor));
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.mode === 'inside') this.switchMode('globe');
  };

  // --- resize -------------------------------------------------------------------

  private bindResize(): void {
    new ResizeObserver(this.resize).observe(this.canvas);
    window.addEventListener('resize', this.resize);
    window.visualViewport?.addEventListener('resize', this.resize);
  }

  private resize = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    this.dpr = dpr;
    this.gl.viewport(0, 0, bw, bh);
  };
}

const showFatal = (err: unknown): void => {
  console.error(err);
  const el = document.createElement('div');
  el.id = 'fatal';
  el.textContent = err instanceof Error ? err.message : String(err);
  document.body.append(el);
};

const boot = (): void => {
  try {
    new App();
  } catch (err) {
    showFatal(err);
  }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}