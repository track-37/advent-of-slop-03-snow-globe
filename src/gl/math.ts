/**
 * Tiny 3D math for the hand-rolled WebGL renderer.
 *
 * Matrices are column-major Float32Array(16), the layout WebGL expects:
 * element (row r, column c) lives at index c * 4 + r.
 *
 * tsconfig has `noUncheckedIndexedAccess`, so every computed index read of a
 * matrix goes through `at()` below — the indices are structurally in range,
 * the throw is a safety net, not a hot path. Vec3s are plain tuples; literal
 * indexing (v[0..2]) is fine under that tsconfig option.
 */

export type Mat4 = Float32Array;
export type Vec3 = [number, number, number];

const at = (m: Mat4, i: number): number => {
  const v = m[i];
  if (v === undefined) throw new RangeError(`mat4 index out of range: ${i}`);
  return v;
};

export const identity = (): Mat4 => {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
};

/** out = a * b — with column-major matrices, b is applied first. */
export const multiply = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += at(a, k * 4 + r) * at(b, c * 4 + k);
      out[c * 4 + r] = sum;
    }
  }
  return out;
};

export const perspective = (fovY: number, aspect: number, near: number, far: number): Mat4 => {
  const f = 1 / Math.tan(fovY / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
};

export const lookAt = (eye: Vec3, target: Vec3, up: Vec3): Mat4 => {
  const z = normalize(sub(eye, target)); // camera looks down its -z
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  const m = identity();
  m[0] = x[0]; m[4] = x[1]; m[8] = x[2];
  m[1] = y[0]; m[5] = y[1]; m[9] = y[2];
  m[2] = z[0]; m[6] = z[1]; m[10] = z[2];
  m[12] = -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]);
  m[13] = -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]);
  m[14] = -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]);
  return m;
};

export const translate = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
};

export const scale = (x: number, y: number, z: number): Mat4 => {
  const m = identity();
  m[0] = x; m[5] = y; m[10] = z;
  return m;
};

export const rotateY = (rad: number): Mat4 => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const m = identity();
  m[0] = c; m[2] = -s;
  m[8] = s; m[10] = c;
  return m;
};

/** Round 7d: rotate about X (the ornithopter's pitch / wing-feather axis). */
export const rotateX = (rad: number): Mat4 => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const m = identity();
  m[5] = c; m[6] = s;
  m[9] = -s; m[10] = c;
  return m;
};

/** Round 7d: rotate about Z (the ornithopter's flap / bank axis; +X → +Y). */
export const rotateZ = (rad: number): Mat4 => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const m = identity();
  m[0] = c; m[1] = s;
  m[4] = -s; m[5] = c;
  return m;
};

/** Compose translate * rotateY * scale, the order model matrices want. */
export const trs = (
  tx: number, ty: number, tz: number,
  rotY: number,
  sx: number, sy: number, sz: number,
): Mat4 => multiply(translate(tx, ty, tz), multiply(rotateY(rotY), scale(sx, sy, sz)));

// --- vec3 ---------------------------------------------------------------

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scaleV = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l === 0 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
};
