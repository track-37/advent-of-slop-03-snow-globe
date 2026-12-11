/**
 * DOM controls over the canvas: the step-inside button, the back ✕, the
 * crossfade overlay and the toast stack. All styling lives in style.css.
 */

export type Mode = 'globe' | 'inside';

export interface UiHandlers {
  onStepInside(): void;
  onBack(): void;
}

export interface Ui {
  setMode(mode: Mode): void;
  toast(message: string, ms?: number): void;
  /** Crossfade overlay. `ms` overrides the 450 ms CSS transition (round 7's
   *  worm-swallow death fade runs ~800 ms). */
  fade(on: boolean, ms?: number): void;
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

  const fade = document.createElement('div');
  fade.id = 'fade';

  const toasts = document.createElement('div');
  toasts.id = 'toasts';

  document.body.append(stepInside, backX, fade, toasts);

  stepInside.addEventListener('click', handlers.onStepInside);
  backX.addEventListener('click', handlers.onBack);

  return {
    setMode(mode) {
      stepInside.hidden = mode !== 'globe';
      backX.hidden = mode !== 'inside';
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
  };
};