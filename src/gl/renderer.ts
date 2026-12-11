/**
 * Hand-rolled WebGL plumbing: context creation, shader programs and meshes.
 * No dependencies — browser APIs only (house style, PLAN.md §6.5).
 */

export type GL = WebGLRenderingContext | WebGL2RenderingContext;

/** webgl2 first, then the webgl1 fallbacks. Null when the browser has no WebGL at all. */
export const createGL = (canvas: HTMLCanvasElement): GL | null => {
  const attrs: WebGLContextAttributes = {
    alpha: false,
    depth: true,
    stencil: false,
    antialias: true,
    powerPreference: 'high-performance',
  };
  const gl2 = canvas.getContext('webgl2', attrs);
  if (gl2 !== null) return gl2;
  const gl1 = canvas.getContext('webgl', attrs);
  if (gl1 !== null) return gl1;
  // 'experimental-webgl' is gone from every modern browser; kept for completeness.
  // The generic getContext overload types this as RenderingContext, hence the cast.
  const legacy = canvas.getContext('experimental-webgl', attrs) as WebGLRenderingContext | null;
  return legacy;
};

/**
 * A compiled + linked program. Compiling happens in the constructor so a bad
 * shader fails loudly at boot with the info log and the offending source,
 * never silently at draw time.
 */
export class Program {
  readonly gl: GL;
  readonly program: WebGLProgram;
  private readonly attribs = new Map<string, number>();
  private readonly uniforms = new Map<string, WebGLUniformLocation>();

  constructor(gl: GL, vertexSource: string, fragmentSource: string) {
    this.gl = gl;
    const vs = this.compile(gl.VERTEX_SHADER, vertexSource, 'vertex');
    const fs = this.compile(gl.FRAGMENT_SHADER, fragmentSource, 'fragment');
    const program = gl.createProgram();
    if (program === null) throw new Error('gl.createProgram() returned null');
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    // Shaders are no longer needed once linked.
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? '';
      gl.deleteProgram(program);
      throw new Error(`Program link failed:\n${log}`);
    }
    this.program = program;
  }

  private compile(type: number, source: string, label: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (shader === null) throw new Error(`Could not create the ${label} shader`);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? '';
      gl.deleteShader(shader);
      throw new Error(`${label} shader compile failed:\n${log}\n--- source ---\n${source}`);
    }
    return shader;
  }

  use(): void {
    this.gl.useProgram(this.program);
  }

  /** Attribute location, or -1 when the program does not use it. Cached. */
  attrib(name: string): number {
    const cached = this.attribs.get(name);
    if (cached !== undefined) return cached;
    const loc = this.gl.getAttribLocation(this.program, name);
    this.attribs.set(name, loc);
    return loc;
  }

  /**
   * Uniform location. A missing uniform is a bug (misspelled name, or the
   * compiler optimised it away), so this throws instead of returning null.
   */
  uniform(name: string): WebGLUniformLocation {
    const cached = this.uniforms.get(name);
    if (cached !== undefined) return cached;
    const loc = this.gl.getUniformLocation(this.program, name);
    if (loc === null) {
      throw new Error(`Uniform "${name}" not found in the program — misspelled or optimised out`);
    }
    this.uniforms.set(name, loc);
    return loc;
  }
}

export interface MeshAttrib {
  name: string;
  size: number;
}

/**
 * Interleaved-free mesh: one ARRAY_BUFFER per attribute (stride 0) plus one
 * ELEMENT_ARRAY_BUFFER.
 *
 * Note: indices are Uint16Array, so a single mesh is capped at 65535
 * vertices. Fine for round 1 (the largest mesh is the 64×48 glass sphere at
 * 3185 verts); later terrain chunks will need OES_element_index_uint or
 * Uint32 indices.
 */
export class Mesh {
  private readonly gl: GL;
  private readonly buffers: { name: string; size: number; buffer: WebGLBuffer }[] = [];
  private readonly indexBuffer: WebGLBuffer;
  private readonly count: number;

  constructor(gl: GL, attribs: MeshAttrib[], data: Record<string, Float32Array>, indices: Uint16Array) {
    this.gl = gl;
    for (const a of attribs) {
      const arr = data[a.name];
      if (arr === undefined) throw new Error(`Mesh: no vertex data for attribute "${a.name}"`);
      const buffer = gl.createBuffer();
      if (buffer === null) throw new Error('gl.createBuffer() returned null');
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
      this.buffers.push({ name: a.name, size: a.size, buffer });
    }
    const indexBuffer = gl.createBuffer();
    if (indexBuffer === null) throw new Error('gl.createBuffer() returned null');
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    this.indexBuffer = indexBuffer;
    this.count = indices.length;
  }

  /**
   * Re-upload the attribute buffers in place (the index buffer never changes).
   * Round 8 uses this for the dune reseed: the storm morphs the terrain under
   * its wall without leaking sixteen fresh meshes.
   */
  update(data: Record<string, Float32Array>): void {
    const gl = this.gl;
    for (const { name, buffer } of this.buffers) {
      const arr = data[name];
      if (arr === undefined) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
    }
  }

  /** Enable + point every attribute the program actually uses; bind indices. */
  bind(program: Program): void {
    const gl = this.gl;
    for (const { name, size, buffer } of this.buffers) {
      const loc = program.attrib(name);
      if (loc < 0) continue; // attribute not present in this program
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
  }

  draw(program: Program): void {
    this.bind(program);
    this.gl.drawElements(this.gl.TRIANGLES, this.count, this.gl.UNSIGNED_SHORT, 0);
  }
}