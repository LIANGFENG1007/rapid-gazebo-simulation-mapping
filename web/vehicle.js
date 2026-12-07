const VERTEX = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec3 aColor;
uniform mat3 uObjectRotation;
uniform vec3 uObjectOffset;
uniform mat3 uCamera;
uniform float uScale;
varying vec3 vColor;
void main() {
  vec3 world = uObjectRotation * aPosition + uObjectOffset;
  vec3 view = uCamera * world;
  gl_Position = vec4(view.xy * uScale, -view.z / 2048.0, 1.0);
  vec3 normal = normalize(uObjectRotation * aNormal);
  float light = 0.64 + 0.36 * max(0.0, dot(normal, vec3(0.34, -0.42, 0.84)));
  vColor = aColor * light;
}`;
const FRAGMENT = `
precision mediump float;
varying vec3 vColor;
void main() { gl_FragColor = vec4(vColor, 1.0); }`;
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const TAU = Math.PI * 2;

export function decodeVehicle(buffer) {
  const floats = new Float32Array(buffer);
  if (floats.length <= 6 || (floats.length - 6) % 27 !== 0) throw new Error("三维模型数据无效。");
  const bounds = floats.subarray(0, 6);
  if (!bounds.every(Number.isFinite)) throw new Error("三维模型尺寸无效。");
  const center = [0, 1, 2].map((i) => (bounds[i] + bounds[i + 3]) / 2);
  const radius = Math.hypot(...center.map((value, i) => value - bounds[i]));
  if (radius <= 0) throw new Error("三维模型尺寸无效。");
  return { center, radius, vertices: floats.subarray(6) };
}

export function vehicleCenter(spawn, mesh) {
  const yaw = spawn.yaw * TAU / 360;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const [x, y, z] = mesh.center;
  return { x: spawn.x + cos * x - sin * y, y: spawn.y + sin * x + cos * y, z: spawn.z + z };
}

function shaderProgram(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  return program;
}

function depthVertices(solids) {
  const vertices = [];
  function quad(a, b, c, d) {
    for (const p of [a, b, c, a, c, d]) vertices.push(...p);
  }
  for (const { polygon, height, transparent } of solids) {
    if (transparent) continue;
    const base = polygon.map(({ x, y }) => [x, y, 0]);
    const top = polygon.map(({ x, y }) => [x, y, height]);
    for (let i = 1; i < top.length - 1; i++) vertices.push(...top[0], ...top[i], ...top[i + 1]);
    for (let i = 0; i < polygon.length; i++) {
      const j = (i + 1) % polygon.length;
      quad(base[i], base[j], top[j], top[i]);
    }
  }
  return new Float32Array(vertices);
}

export class VehicleView {
  constructor(viewport) {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl", { alpha: true, antialias: true, depth: true });
    if (!gl) throw new Error("WebGL 不可用。");

    this.program = shaderProgram(gl);
    this.position = gl.getAttribLocation(this.program, "aPosition");
    this.normal = gl.getAttribLocation(this.program, "aNormal");
    this.color = gl.getAttribLocation(this.program, "aColor");
    this.rotation = gl.getUniformLocation(this.program, "uObjectRotation");
    this.offset = gl.getUniformLocation(this.program, "uObjectOffset");
    this.camera = gl.getUniformLocation(this.program, "uCamera");
    this.scale = gl.getUniformLocation(this.program, "uScale");
    this.meshBuffer = gl.createBuffer();
    this.depthBuffer = gl.createBuffer();
    this.gl = gl;

    this.canvas = canvas;
    canvas.className = "vehicle-surface";
    canvas.setAttribute("aria-hidden", "true");
    viewport.after(canvas);
  }

  hide() {
    this.canvas.hidden = true;
  }

  destroy() {
    const gl = this.gl;
    gl.deleteBuffer(this.meshBuffer);
    gl.deleteBuffer(this.depthBuffer);
    gl.deleteProgram(this.program);
    this.canvas.remove();
  }

  draw({ mesh, spawn, center, point, orbit, solids, ratio }) {
    const gl = this.gl;
    const canvas = this.canvas;
    if (gl.isContextLost()) {
      this.hide();
      return false;
    }
    const size = Math.ceil(mesh.radius * orbit.scale * 2 + 6);
    // The overlay only covers the vehicle. Keep its backing store bounded
    // even when zoomed in while leaving its projection aligned to the map.
    const pixels = Math.min(1024, Math.ceil(size * ratio));
    if (canvas.width !== pixels || canvas.height !== pixels) {
      canvas.width = pixels;
      canvas.height = pixels;
    }
    if (this.size !== size) {
      canvas.style.width = canvas.style.height = `${size}px`;
      this.size = size;
    }
    canvas.hidden = false;
    canvas.style.transform = `translate3d(${point.x - size / 2}px, ${point.y - size / 2}px, 0)`;

    const a = Math.cos(orbit.azimuth);
    const b = Math.sin(orbit.azimuth);
    const s = Math.sin(orbit.elevation);
    const c = Math.cos(orbit.elevation);
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.camera, false, [-b, -s * a, c * a, a, -s * b, c * b, 0, c, s]);
    gl.uniform1f(this.scale, 2 * orbit.scale / size);
    gl.viewport(0, 0, pixels, pixels);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    // Existing opaque walls and obstacles can hide the aircraft. The map
    // renderer still draws their appearance on the underlying canvas.
    gl.bindBuffer(gl.ARRAY_BUFFER, this.depthBuffer);
    if (this.solids !== solids) {
      const vertices = depthVertices(solids);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      this.wallVertices = vertices.length / 3;
      this.solids = solids;
    }
    gl.enableVertexAttribArray(this.position);
    gl.disableVertexAttribArray(this.normal);
    gl.disableVertexAttribArray(this.color);
    gl.vertexAttrib3f(this.normal, 0, 0, 1);
    gl.uniformMatrix3fv(this.rotation, false, IDENTITY);
    gl.uniform3f(this.offset, -center.x, -center.y, -center.z);
    gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 12, 0);
    gl.colorMask(false, false, false, false);
    gl.drawArrays(gl.TRIANGLES, 0, this.wallVertices);
    gl.colorMask(true, true, true, true);

    const yaw = spawn.yaw * TAU / 360;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    gl.uniformMatrix3fv(this.rotation, false, [cos, sin, 0, -sin, cos, 0, 0, 0, 1]);
    gl.uniform3f(this.offset, spawn.x - center.x, spawn.y - center.y, spawn.z - center.z);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.meshBuffer);
    if (this.mesh !== mesh) {
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
      this.mesh = mesh;
    }
    gl.enableVertexAttribArray(this.normal);
    gl.enableVertexAttribArray(this.color);
    gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 36, 0);
    gl.vertexAttribPointer(this.normal, 3, gl.FLOAT, false, 36, 12);
    gl.vertexAttribPointer(this.color, 3, gl.FLOAT, false, 36, 24);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.vertices.length / 9);
    return true;
  }
}
