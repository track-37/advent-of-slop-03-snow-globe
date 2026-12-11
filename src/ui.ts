/**
 * DOM controls over the canvas: the step-inside button, the back ✕, the
 * crossfade overlay and the toast stack. All styling lives in style.css.
 */

export type Mode = 'globe' | 'inside';

export interface UiHandlers {
  onStepInside(): void;
  onBack(): void;
  /** Round 9b: the globe-view summon buttons (bypass the 50/50 coin). */
  onCallWorm(): void;
  onCallStorm(): void;
  /** Round 7d: the board/exit pill (tap to get in / step out). */
  onPill(): void;
}

export interface Ui {
  setMode(mode: Mode): void;
  toast(message: string, ms?: number): void;
  /** Crossfade overlay. `ms` overrides the 450 ms CSS transition (round 7's
   *  worm-swallow death fade runs ~800 ms). */
  fade(on: boolean, ms?: number): void;
  /** Round 7d: show the board/exit pill with `label`, or hide it with null. */
  setPill(label: string | null): void;
}

export const initUi = (handlers: UiHandlers): Ui => {
  const stepInside = document.createElement('button');
  stepInside.id = 'stepInside';
  stepInside.type = 'button';
  stepInside.textContent = 'Step inside';

  const backX = document.createElement('button');
  backX.id = 'backX';
  backX.type = 'button';
  backX.textContent = '✕';
  backX.setAttribute('aria-label', 'Back to the globe');
  backX.hidden = true;

  // Round 9b: the globe-view summon buttons — for visitors who would rather
  // ask the desert for something specific than gamble the tap coin.
  const callWorm = document.createElement('button');
  callWorm.id = 'callWorm';
  callWorm.type = 'button';
  callWorm.textContent = 'Call Sandworm';

  const callStorm = document.createElement('button');
  callStorm.id = 'callStorm';
  callStorm.type = 'button';
  callStorm.textContent = 'Call Sandstorm';

  // Round 7d: the board/exit pill — hidden until the walker is near a craft
  // they can board (or is landed and can step out).
  const pill = document.createElement('button');
  pill.id = 'thopterPill';
  pill.type = 'button';
  pill.hidden = true;

  const fade = document.createElement('div');
  fade.id = 'fade';

  const toasts = document.createElement('div');
  toasts.id = 'toasts';

  document.body.append(stepInside, backX, callWorm, callStorm, pill, fade, toasts);

  stepInside.addEventListener('click', handlers.onStepInside);
  backX.addEventListener('click', handlers.onBack);
  callWorm.addEventListener('click', handlers.onCallWorm);
  callStorm.addEventListener('click', handlers.onCallStorm);
  pill.addEventListener('click', handlers.onPill);

  return {
    setMode(mode) {
      stepInside.hidden = mode !== 'globe';
      backX.hidden = mode !== 'inside';
      callWorm.hidden = mode !== 'globe';
      callStorm.hidden = mode !== 'globe';
    },
    toast(message, ms = 3500) {
      const el = document.createElement('div');
      el.className = 'toast';
      el.textContent = message;
      toasts.append(el);
      requestAnimationFrame(() => el.classList.add('show'));
      window.setTimeout(() => {
        el.classList.remove('show');
        window.setTimeout(() => el.remove(), 300);
      }, ms);
    },
    fade(on, ms) {
      if (ms !== undefined) fade.style.transitionDuration = `${ms}ms`;
      fade.classList.toggle('on', on);
    },
    setPill(label) {
      if (label === null) {
        pill.hidden = true;
      } else {
        pill.textContent = label;
        pill.hidden = false;
      }
    },
  };
};