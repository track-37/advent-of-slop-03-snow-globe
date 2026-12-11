/**
 * Round 5 — mobile twin-stick controls (PLAN.md §5 item 5, §6.3, §7 decision 3).
 *
 * Two static light-grey joysticks and a jump button, shown only in the inside
 * view on touch-capable devices: the left zone (left ~45% of the screen)
 * drives the move stick, the right zone drives the look stick, and a finger
 * that starts on the jump button hops. Everything is pointer-event based
 * (per-pointerId tracking) so real touch AND headless mouse-drag tests drive
 * the same code.
 *
 * - Move stick: drag vector = finger − base centre, clamped to the base
 *   radius; deadzone ≈12% with remap (d − dz)/(r − dz); feeds
 *   `player.setStick(x, y)` with y inverted so up = forward.
 * - Look stick: the raw per-event finger delta feeds `player.look(dx, dy)` —
 *   the same 0.005 rad/px pipeline as mouse drag-look — gated by the same
 *   deadzone so a finger jittering near the base centre does not move the
 *   view (the knob still mirrors the finger, visually).
 * - Landscape: try `screen.orientation.lock('landscape')` on entering inside
 *   (works in Android fullscreen; iOS Safari rejects — caught). iOS cannot
 *   lock, so if the device stays portrait a gentle "rotate your device" hint
 *   shows; it re-evaluates on orientationchange/resize and auto-hides once
 *   the viewport is landscape. The layout survives both orientations (smaller
 *   sticks in portrait).
 * - No stuck inputs: stick state, knobs and the move axes are cleared on
 *   pointerup/cancel, window blur and mode switch (house rule).
 *
 * Desktop keeps WASD + pointer lock untouched: on a non-touch device this
 * module returns an inert stub and creates no DOM or listeners.
 */

import type { Mode } from './ui';

/** Touch-capable detection (house rule: ontouchstart or maxTouchPoints). */
export const isTouchDevice = (): boolean =>
  'ontouchstart' in window || navigator.maxTouchPoints > 0;

export interface TouchHandlers {
  /** Move-stick axes in [-1, 1]; y already inverted so up = forward. */
  onMove(x: number, y: number): void;
  /** Look delta in pixels (the 0.005 rad/px sensitivity lives in player.look). */
  onLook(dx: number, dy: number): void;
  /** Jump button pressed. */
  onJump(): void;
}

export interface TouchControls {
  /** True while the layer owns input (touch device AND inside mode). */
  isActive(): boolean;
  /** Mode changed: show/hide the layer, try the landscape lock, manage the hint. */
  setMode(mode: Mode): void;
  /** Drop every held pointer and home the knobs (blur / mode switch). */
  clear(): void;
}

/** Deadzone as a fraction of the stick radius (PLAN §6.3: ≈12%). */
const DEADZONE = 0.12;
/** Left of this fraction of the viewport width = move-stick zone. */
const MOVE_ZONE = 0.45;

interface Stick {
  base: HTMLElement;
  knob: HTMLElement;
}

const makeStick = (id: string, layer: HTMLElement): Stick => {
  const base = document.createElement('div');
  base.id = id;
  base.className = 'stick';
  base.setAttribute('aria-hidden', 'true');
  const knob = document.createElement('div');
  knob.className = 'knob';
  base.append(knob);
  layer.append(base);
  return { base, knob };
};

/** Base centre + radius in client px (fixed CSS position, safe-area aware). */
const rectOf = (el: HTMLElement): { x: number; y: number; r: number } => {
  const b = el.getBoundingClientRect();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, r: Math.max(1, b.width / 2) };
};

const home = (knob: HTMLElement): void => {
  knob.style.transform = 'translate(-50%, -50%)';
};

export const initTouchControls = (h: TouchHandlers): TouchControls => {
  if (!isTouchDevice()) {
    // Desktop: no layer, no listeners, no DOM — main.ts gates on isActive().
    return { isActive: () => false, setMode: () => {}, clear: () => {} };
  }

  const layer = document.createElement('div');
  layer.id = 'touchLayer';
  layer.hidden = true;

  const move: Stick = makeStick('moveStick', layer);
  const look: Stick = makeStick('lookStick', layer);

  const jump = document.createElement('button');
  jump.id = 'touchJump';
  jump.type = 'button';
  jump.textContent = 'JUMP';
  jump.setAttribute('aria-label', 'Jump');
  layer.append(jump);

  const hint = document.createElement('div');
  hint.id = 'rotateHint';
  hint.textContent = '↻ Rotate your device — the dunes read better in landscape.';
  hint.hidden = true;
  layer.append(hint);

  document.body.append(layer);

  let mode: Mode = 'globe';
  let moveId: number | null = null;
  let lookId: number | null = null;
  let lookLastX = 0;
  let lookLastY = 0;

  const updateHint = (): void => {
    // Gentle rotate hint only while inside AND still portrait; any
    // orientationchange/resize re-evaluates it (auto-hide on landscape).
    const portrait = window.innerHeight > window.innerWidth;
    hint.hidden = !(mode === 'inside' && portrait);
  };

  const tryLockLandscape = (): void => {
    // Android (fullscreen) honours this; iOS Safari rejects — the rotate
    // hint is the fallback (PLAN §6.3). Some browsers throw synchronously.
    const so = screen.orientation as unknown as { lock?: (type: string) => Promise<void> } | null;
    if (so === null || typeof so.lock !== 'function') return;
    try {
      void so.lock('landscape').catch(() => {
        // Rejected: not lockable here (iOS) — the hint covers it.
      });
    } catch {
      // NotSupportedError thrown synchronously.
    }
  };

  const trackMove = (e: PointerEvent): void => {
    const b = rectOf(move.base);
    const dx = e.clientX - b.x;
    const dy = e.clientY - b.y;
    const d = Math.hypot(dx, dy);
    const ux = d > 1e-9 ? dx / d : 0;
    const uy = d > 1e-9 ? dy / d : 0;
    // Knob follows the finger, clamped to the base radius.
    const k = Math.min(1, d / b.r);
    move.knob.style.transform = `translate(calc(-50% + ${ux * k * b.r}px), calc(-50% + ${uy * k * b.r}px))`;
    // Axes: deadzone remap (d − dz)/(r − dz), y inverted so up = forward.
    const dz = b.r * DEADZONE;
    if (d > dz) {
      const t = Math.min(1, (d - dz) / (b.r - dz));
      h.onMove(ux * t, -uy * t);
    } else {
      h.onMove(0, 0);
    }
  };

  const trackLook = (e: PointerEvent): void => {
    const b = rectOf(look.base);
    const dx = e.clientX - b.x;
    const dy = e.clientY - b.y;
    const d = Math.hypot(dx, dy);
    const ux = d > 1e-9 ? dx / d : 0;
    const uy = d > 1e-9 ? dy / d : 0;
    // Knob mirrors the finger (visual only — the look stick is delta-driven).
    const k = Math.min(1, d / b.r);
    look.knob.style.transform = `translate(calc(-50% + ${ux * k * b.r}px), calc(-50% + ${uy * k * b.r}px))`;
    // Look itself: raw per-event delta through the same 0.005 rad/px
    // pipeline as mouse drag-look, gated by the deadzone distance from the
    // base so jitter near the centre does not swing the camera.
    const mdx = e.clientX - lookLastX;
    const mdy = e.clientY - lookLastY;
    lookLastX = e.clientX;
    lookLastY = e.clientY;
    if (d >= b.r * DEADZONE) h.onLook(mdx, mdy);
  };

  const onDown = (e: PointerEvent): void => {
    if (mode !== 'inside') return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target !== null && target.closest('#touchJump') !== null) {
      // A finger that starts on the jump button presses jump.
      e.preventDefault();
      h.onJump();
      return;
    }
    // Buttons own their own gestures (back ✕ / step inside).
    if (target !== null && target.closest('button') !== null) return;
    if (e.clientX < window.innerWidth * MOVE_ZONE) {
      if (moveId !== null) return; // one finger per stick
      moveId = e.pointerId;
      e.preventDefault();
      trackMove(e);
    } else {
      if (lookId !== null) return;
      lookId = e.pointerId;
      lookLastX = e.clientX;
      lookLastY = e.clientY;
      e.preventDefault();
      trackLook(e);
    }
  };

  const onMove = (e: PointerEvent): void => {
    if (mode !== 'inside') return;
    if (e.pointerId === moveId) {
      trackMove(e);
    } else if (e.pointerId === lookId) {
      trackLook(e);
    }
  };

  const onUp = (e: PointerEvent): void => {
    if (e.pointerId === moveId) {
      moveId = null;
      home(move.knob);
      h.onMove(0, 0);
    } else if (e.pointerId === lookId) {
      lookId = null;
      home(look.knob);
    }
  };

  const clear = (): void => {
    moveId = null;
    lookId = null;
    home(move.knob);
    home(look.knob);
    h.onMove(0, 0);
  };

  window.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  // House rule: no stuck input after alt-tab / app switch.
  window.addEventListener('blur', clear);
  // The hint re-evaluates on orientation change and resize.
  window.addEventListener('orientationchange', updateHint);
  window.addEventListener('resize', updateHint);

  return {
    isActive: () => mode === 'inside',
    setMode(m) {
      mode = m;
      layer.hidden = m !== 'inside';
      clear();
      if (m === 'inside') {
        tryLockLandscape();
      }
      updateHint();
    },
    clear,
  };
};
