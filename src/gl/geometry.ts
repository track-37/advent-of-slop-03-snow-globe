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
 * Upper hemisphere dome: pole at +y·radius, rim circle at y = 0, radius
 * `radius` around the local origin. `belowDeg` extends the sweep past the rim
 * (default 0 = today's hemisphere) so a backdrop can carry sky a little below
 * the horizon; the caller is responsible for keeping the skirt inside whatever
 * shell encloses it. Same winding as makeSphere (outward CCW), so cull-BACK
 * keeps the outside and cull-FRONT the inside. Round 6's sky dome uses this:
 * its local position IS the direction from the dome centre.
 */
export const makeDome = (
  radius: number, segments: number, rings: number, belowDeg = 0,
): Geometry => {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const phiMax = Math.PI / 2 + (belowDeg * Math.PI) / 180;
  for (let y = 0; y <= rings; y++) {
    const phi = (y / rings) * phiMax; // 0 at the +y pole, phiMax at the rim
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

/**
 * Pedestal seat: a cylinder wall from `bottomY` up to a cap that follows the
 * globe's interior bowl, sunk `sink` metres below it. The sand (bowl + dune
 * relief ≥ bowl) always covers the cap, so the pedestal never pokes through
 * the dunes while the glass still reads as seated in the column.
 *
 * `radius` is the wall radius; the cap rim sits at y = -sqrt(R²-radius²) - sink.
 * Winding: cap up, wall outward, bottom down (cull BACK keeps the outside).
 */
export const makeDishSeat = (
  radius: number, globeRadius: number, bottomY: number, sink: number,
  segments = 48, rings = 24,
): Geometry => {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const rimY = -Math.sqrt(Math.max(0, globeRadius * globeRadius - radius * radius)) - sink;

  // Cap: centre vertex + `rings` rings out to the rim, following the bowl.
  const capCentre = positions.length / 3;
  positions.push(0, -globeRadius - sink, 0);
  normals.push(0, 1, 0);
  const ringStart: number[] = [];
  for (let i = 1; i <= rings; i++) {
    const r = (radius * i) / rings;
    const s = Math.sqrt(Math.max(1e-6, globeRadius * globeRadius - r * r));
    const y = -s - sink;
    ringStart.push(positions.length / 3);
    for (let j = 0; j <= segments; j++) {
      const theta = (2 * Math.PI * j) / segments;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      positions.push(r * cx, y, r * cz);
      const inv = 1 / Math.hypot((r * cx) / s, 1, (r * cz) / s);
      normals.push(-((r * cx) / s) * inv, inv, -((r * cz) / s) * inv);
    }
  }
  for (let j = 0; j < segments; j++) {
    // Ring angles run counter-clockwise in (x, z) as cos/sin, so the fan must
    // consume them reversed to face up (same trap as the wall below).
    indices.push(capCentre, ringStart[0]! + j + 1, ringStart[0]! + j);
  }
  for (let i = 0; i < rings - 1; i++) {
    const a0 = ringStart[i]!;
    const b0 = ringStart[i + 1]!;
    for (let j = 0; j < segments; j++) {
      const a = a0 + j;
      const b = a + 1;
      const c = b0 + j;
      const d = c + 1;
      // Radial is the "row" axis, angular the "column": up-facing is (a,c,b)/(b,c,d).
      indices.push(a, c, b, b, c, d);
    }
  }

  // Wall: bottom ring then top ring (the cap rim), outward-facing. Note the
  // angular parametrization is (cos, sin), the mirror of makeTube's (sin,
  // cos): with the same index order the faces would wind inward and cull
  // away from outside, leaving the column's inside showing — the row order
  // below is the makeSphere one, not makeTube's.
  const wallTop = positions.length / 3;
  for (let j = 0; j <= segments; j++) {
    const theta = (2 * Math.PI * j) / segments;
    const cx = Math.cos(theta);
    const cz = Math.sin(theta);
    positions.push(radius * cx, bottomY, radius * cz);
    normals.push(cx, 0, cz);
    positions.push(radius * cx, rimY, radius * cz);
    normals.push(cx, 0, cz);
  }
  for (let j = 0; j < segments; j++) {
    const a = wallTop + j * 2;
    const b = a + 2;
    const c = a + 1;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  // Bottom cap: flat disc at bottomY, facing down (never seen, but a missing
  // face would show the starfield through the pedestal from below).
  const botCentre = positions.length / 3;
  positions.push(0, bottomY, 0);
  normals.push(0, -1, 0);
  const botRing = positions.length / 3;
  for (let j = 0; j <= segments; j++) {
    const theta = (2 * Math.PI * j) / segments;
    positions.push(radius * Math.cos(theta), bottomY, radius * Math.sin(theta));
    normals.push(0, -1, 0);
  }
  for (let j = 0; j < segments; j++) {
    indices.push(botCentre, botRing + j, botRing + j + 1);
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