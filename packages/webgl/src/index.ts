import type { GrassInstance } from "../../vegetation/src/index.ts";
import type { TerrainMesh } from "../../terrain/src/index.ts";

const VERT = `
attribute vec3 aPos;
attribute vec3 aColor;
uniform mat4 uMvp;
varying vec3 vColor;
void main() {
  vColor = aColor;
  gl_Position = uMvp * vec4(aPos, 1.0);
}`;

const FRAG = `
precision mediump float;
varying vec3 vColor;
void main() {
  gl_FragColor = vec4(vColor, 1.0);
}`;

export class TerrainView {
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private posBuf: WebGLBuffer;
  private colBuf: WebGLBuffer;
  private idxBuf: WebGLBuffer;
  private grassPos: WebGLBuffer;
  private grassCol: WebGLBuffer;
  private uMvp: WebGLUniformLocation;
  private indexCount = 0;
  private grassCount = 0;
  private generation = -1;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl", { antialias: true, alpha: false });
    if (!gl) throw new Error("WebGL is unavailable");
    this.gl = gl;
    this.program = link(gl, VERT, FRAG);
    this.posBuf = gl.createBuffer()!;
    this.colBuf = gl.createBuffer()!;
    this.idxBuf = gl.createBuffer()!;
    this.grassPos = gl.createBuffer()!;
    this.grassCol = gl.createBuffer()!;
    this.uMvp = gl.getUniformLocation(this.program, "uMvp")!;
    const ext = gl.getExtension("OES_element_index_uint");
    if (!ext) throw new Error("This browser cannot draw the terrain index buffer.");
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
  }

  upload(mesh: TerrainMesh, grass: readonly GrassInstance[]): void {
    if (mesh.generation === this.generation) return;
    this.generation = mesh.generation;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.colors, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.DYNAMIC_DRAW);
    this.indexCount = mesh.indices.length;
    this.grassCount = Math.min(grass.length, 700) * 6;
    const blades = new Float32Array(this.grassCount * 3);
    const colors = new Float32Array(this.grassCount * 3);
    let v = 0;
    for (let index = 0; index < Math.min(grass.length, 700); index++) {
      const blade = grass[index]!;
      const h = 0.9 * blade.scale;
      const w = 0.18 * blade.scale;
      const pts = [
        blade.x - w, blade.y, blade.z,
        blade.x + w, blade.y, blade.z,
        blade.x, blade.y + h, blade.z,
        blade.x, blade.y, blade.z - w,
        blade.x, blade.y, blade.z + w,
        blade.x, blade.y + h, blade.z,
      ];
      for (let i = 0; i < 18; i++) blades[v * 3 + i] = pts[i]!;
      for (let i = 0; i < 6; i++) {
        colors[(v + i) * 3] = 0.22;
        colors[(v + i) * 3 + 1] = 0.5;
        colors[(v + i) * 3 + 2] = 0.2;
      }
      v += 6;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.grassPos);
    gl.bufferData(gl.ARRAY_BUFFER, blades, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.grassCol);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.DYNAMIC_DRAW);
  }

  draw(mvp: Float32Array, width: number, height: number): void {
    const gl = this.gl;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0.55, 0.68, 0.78, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uMvp, false, mvp);
    const pos = gl.getAttribLocation(this.program, "aPos");
    const col = gl.getAttribLocation(this.program, "aColor");
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colBuf);
    gl.enableVertexAttribArray(col);
    gl.vertexAttribPointer(col, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
    if (this.grassCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.grassPos);
      gl.vertexAttribPointer(pos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.grassCol);
      gl.vertexAttribPointer(col, 3, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, this.grassCount);
    }
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.posBuf);
    gl.deleteBuffer(this.colBuf);
    gl.deleteBuffer(this.idxBuf);
    gl.deleteBuffer(this.grassPos);
    gl.deleteBuffer(this.grassCol);
    gl.deleteProgram(this.program);
  }
}

export function lookAtMvp(
  eye: [number, number, number],
  target: [number, number, number],
  aspect: number,
): Float32Array {
  const view = lookAt(eye, target, [0, 1, 0]);
  const proj = perspective(50 * (Math.PI / 180), aspect, 0.2, 900);
  return multiply(proj, view);
}

function link(gl: WebGLRenderingContext, vert: string, frag: string): WebGLProgram {
  const program = gl.createProgram()!;
  const vs = shader(gl, gl.VERTEX_SHADER, vert);
  const fs = shader(gl, gl.FRAGMENT_SHADER, frag);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || "shader link failed");
  }
  return program;
}

function shader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(sh) || "shader compile failed");
  }
  return sh;
}

function perspective(fov: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fov / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function lookAt(
  eye: [number, number, number],
  target: [number, number, number],
  up: [number, number, number],
): Float32Array {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[row] * b[col * 4] +
        a[4 + row] * b[col * 4 + 1] +
        a[8 + row] * b[col * 4 + 2] +
        a[12 + row] * b[col * 4 + 3];
    }
  }
  return out;
}
