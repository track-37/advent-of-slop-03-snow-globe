/**
 * Seeded pseudo-random numbers. mulberry32: small, fast, good enough for
 * star fields and (later) world generation. Same seed → same world.
 */
export const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Random float in [lo, hi). */
export const range = (rand: () => number, lo: number, hi: number): number => lo + (hi - lo) * rand();
