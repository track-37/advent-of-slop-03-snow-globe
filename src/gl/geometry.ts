/**
 * Procedural geometry. Pure functions: no GL objects, just typed arrays the
 * renderer's Mesh takes. Winding is CCW-as-seen-from-outside so the default
 * gl.CULL_FACE (cull BACK) keeps front faces.
 */

export interface Geometry {
  position: Float32Array;
  normal: Float32Array;
  index: Uint16Array;
}

/**
 * UV sphere, poles at ±y. `segments` around the equator, `rings` from pole to
 * pole. Typical: segments ≥ 32, rings ≥ 24.
 */
export const makeSphere = (radius: number, segments: number, rings: number): Geometry => {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let y = 0; y <= rings; y++) {
    const phi = (y / rings) * Math.PI; // 0 at the +y pole, π at the -y pole
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    for (let x = 0; x <= segments; x++) {
      const theta = (x / segments) * Math.PI * 2;
      const nx = sp * Math.sin(theta);
      const ny = cp;
      const nz = sp * Math.cos(theta);
      positions.push(radius * nx, radius * ny, radius * nz);
      normals.push(nx, ny, nz);
    }
  }
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < segments; x++) {
      const a = y * (segments + 1) + x;
      const b = a + 1;
      const c = a + segments + 1;
      const d = c + 1;
      // Rows run top→bottom, so the outward CCW order is (a,c,b) / (b,c,d).
      indices.push(a, c, b, b, c, d);
    }
  }
  return {
    position: Float32Array.from(positions),
    normal: Float32Array.from(normals),
    index: Uint16Array.from(indices),
  };
};

/**
 * Cylinder centred at the origin, y from -height/2 to +height/2, with flat
 * top and bottom caps. Cap vertices are separate from the side vertices so
 * their normals (±y) stay correct.
 */
export const makeTube = (radius: number, height: number, segments: number): Geometry => {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const half = height / 2;

  // Side: two rows (bottom, top), duplicated seam column.
  const sideStart = 0;
  for (let x = 0; x <= segments; x++) {
    const theta = (x / segments) * Math.PI * 2;
    const nx = Math.sin(theta);
    const nz = Math.cos(theta);
    positions.push(radius * nx, -half, radius * nz);
    normals.push(nx, 0, nz);
    positions.push(radius * nx, half, radius * nz);
    normals.push(nx, 0, nz);
  }
  for (let x = 0; x < segments; x++) {
    const a = sideStart + x * 2; // bottom of column x
    const b = a + 2; // bottom of column x+1
    const c = a + 1; // top of column x
    const d = a + 3; // top of column x+1
    // Rows run bottom→top here, so the outward CCW order is (a,b,c) / (b,d,c).
    indices.push(a, b, c, b, d, c);
  }

  // Top cap: centre vertex + ring, fan wound for a +y normal.
  const topCentre = positions.length / 3;
  positions.push(0, half, 0);
  normals.push(0, 1, 0);
  const topRing = positions.length / 3;
  for (let x = 0; x <= segments; x++) {
    const theta = (x / segments) * Math.PI * 2;
    positions.push(radius * Math.sin(theta), half, radius * Math.cos(theta));
    normals.push(0, 1, 0);
  }
  for (let x = 0; x < segments; x++) {
    indices.push(topCentre, topRing + x, topRing + x + 1);
  }

  // Bottom cap: same ring, reversed winding for a -y normal.
  const bottomCentre = positions.length / 3;
  positions.push(0, -half, 0);
  normals.push(0, -1, 0);
  const bottomRing = positions.length / 3;
  for (let x = 0; x <= segments; x++) {
    const theta = (x / segments) * Math.PI * 2;
    positions.push(radius * Math.sin(theta), -half, radius * Math.cos(theta));
    normals.push(0, -1, 0);
  }
  for (let x = 0; x < segments; x++) {
    indices.push(bottomCentre, bottomRing + x + 1, bottomRing + x);
  }

  return {
    position: Float32Array.from(positions),
    normal: Float32Array.from(normals),
    index: Uint16Array.from(indices),
  };
};

/** XZ-plane quad of side `size`, centred at the origin, normal +y. */
export const makeQuad = (size: number): Geometry => {
  const h = size / 2;
  return {
    position: Float32Array.from([-h, 0, -h, h, 0, -h, h, 0, h, -h, 0, h]),
    normal: Float32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    index: Uint16Array.from([0, 2, 1, 0, 3, 2]),
  };
};