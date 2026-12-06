import { VehicleView, vehicleCenter } from "./vehicle.js";

const RAD = Math.PI / 180;
const MONO = '11px "Cascadia Mono", Consolas, monospace';
const LABEL = '12px "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif';
const RULER = 26;
const ORBIT_DRAG_PIXEL_BUDGET = 950_000;
const ACTIVE = "#087663";
const ORANGE = "#ba622c";
const TRANSPARENT_WALL_OPACITY = 0.28;

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const round = (value) => Math.round(value * 10000) / 10000;
export const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

export function rotate(x, y, yaw) {
  const cos = Math.cos(yaw * RAD);
  const sin = Math.sin(yaw * RAD);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export function corners(width, depth) {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([signX, signY]) => ({
    x: signX * width / 2, y: signY * depth / 2, signX, signY,
  }));
}

export function pieces(item) {
  const { width, depth, thickness } = item;
  if (item.kind === "room") {
    return [
      [0, (depth - thickness) / 2, width, thickness],
      [0, -(depth - thickness) / 2, width, thickness],
      [(width - thickness) / 2, 0, thickness, depth - 2 * thickness],
      [-(width - thickness) / 2, 0, thickness, depth - 2 * thickness],
    ];
  }
  return [[0, 0, width, item.kind === "wall" ? thickness : depth]];
}

function toWorld(item, point) {
  const local = rotate(point.x, point.y, item.yaw);
  return { x: item.x + local.x, y: item.y + local.y };
}

function outline(item) {
  return corners(item.width, item.kind === "wall" ? item.thickness : item.depth)
    .map((point) => ({ ...point, ...toWorld(item, point) }));
}

function shade(hex, fraction) {
  const packed = Number.parseInt(hex.slice(1), 16);
  const channels = [packed >> 16, (packed >> 8) & 255, packed & 255];
  const target = fraction > 0 ? 255 : 14;
  return `rgb(${channels.map((value) => Math.round(value + (target - value) * Math.abs(fraction))).join(",")})`;
}

function appendPath(ctx, points, close = true) {
  ctx.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
  if (close) ctx.closePath();
}

function path(ctx, points, close = true) {
  ctx.beginPath();
  appendPath(ctx, points, close);
}

function line(ctx, x1, y1, x2, y2) {
  path(ctx, [{ x: x1, y: y1 }, { x: x2, y: y2 }], false);
  ctx.stroke();
}

function pill(ctx, text, x, y, options = {}) {
  ctx.font = options.font || MONO;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const width = ctx.measureText(text).width + 16;
  ctx.beginPath();
  ctx.roundRect(x - width / 2, y - 10, width, 20, 4);
  ctx.fillStyle = options.bg || "#f6faf5";
  ctx.fill();
  ctx.strokeStyle = options.border || "#d4e3d9";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = options.color || "#36695b";
  ctx.fillText(text, x, y + 0.5);
}

function bounds(project) {
  const points = [...(project?.items || []).flatMap(outline), project?.spawn || { x: 0, y: 0 }];
  const left = Math.min(...points.map((point) => point.x));
  const right = Math.max(...points.map((point) => point.x));
  const bottom = Math.min(...points.map((point) => point.y));
  const top = Math.max(...points.map((point) => point.y));
  return { x: (left + right) / 2, y: (bottom + top) / 2, width: right - left, depth: top - bottom };
}

export class Viewport {
  constructor(canvas, getState, metrics) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.getState = getState;
    this.metrics = metrics;
    this.width = 0;
    this.height = 0;
    this.zoomBase = 32;
    this.plan = { x: 0, y: 0, scale: 32 };
    this.orbit = { x: 0, y: 0, z: 0, floorX: 0, floorY: 0,
      azimuth: -0.86, elevation: 0.65, scale: 26, base: 26, span: 28 };
    this.frame = null;
    this.orbitScene = null;
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  resize() {
    const { width, height } = this.canvas.getBoundingClientRect();
    this.width = width;
    this.height = height;
    this.ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (!this.initialFit && this.getState().project && width && height) this.fit();
    this.invalidate();
  }

  fit() {
    if (!this.width || !this.height) return;
    const scene = bounds(this.getState().project);
    const planScale = Math.min(
      Math.max(65, this.width - RULER - 154) / Math.max(17, scene.width),
      Math.max(65, this.height - RULER - 150) / Math.max(10, scene.depth),
      56,
    );
    this.initialFit = true;
    this.zoomBase = planScale;
    Object.assign(this.plan, { x: scene.width ? scene.x : 0, y: scene.depth ? scene.y : 0, scale: planScale });
    const resolution = Math.max(17, Math.hypot(scene.width, scene.depth));
    const orbitScale = Math.min(this.width * 0.68, this.height * 0.69) / resolution;
    Object.assign(this.orbit, { x: this.plan.x, y: this.plan.y, z: 0, floorX: this.plan.x,
      floorY: this.plan.y, scale: orbitScale, base: orbitScale, span: Math.max(22, resolution * 1.26) });
    this.invalidate();
  }

  focusVehicle() {
    const { project, vehicle } = this.getState();
    if (!vehicle?.mesh) return;
    const center = vehicleCenter(project.spawn, vehicle.mesh);
    const scale = Math.min(this.width, this.height) * 0.4 / (2 * vehicle.mesh.radius);
    Object.assign(this.orbit, { ...center, scale, base: scale });
    this.invalidate();
  }

  point(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  origin() {
    return { x: (this.width + RULER) / 2, y: (this.height + RULER) / 2 };
  }

  pixel(point) {
    const { x, y } = this.origin();
    return { x: x + (point.x - this.plan.x) * this.plan.scale,
      y: y - (point.y - this.plan.y) * this.plan.scale };
  }

  world(point) {
    const { x, y } = this.origin();
    return { x: this.plan.x + (point.x - x) / this.plan.scale,
      y: this.plan.y - (point.y - y) / this.plan.scale };
  }

  handleAt(point, item) {
    if (!item || item.kind === "wall") return null;
    return outline(item).find((corner) => length(this.pixel(corner), point) < 11) || null;
  }

  itemAt(point, items) {
    const margin = 5 / this.plan.scale;
    let enclosing = null;
    for (const item of [...items].reverse()) {
      const local = rotate(point.x - item.x, point.y - item.y, -item.yaw);
      if (pieces(item).some(([x, y, width, depth]) =>
        Math.abs(local.x - x) <= width / 2 + margin && Math.abs(local.y - y) <= depth / 2 + margin)) {
        return item;
      }
      if (!enclosing && item.kind === "room" && Math.abs(local.x) <= item.width / 2
        && Math.abs(local.y) <= item.depth / 2) enclosing = item;
    }
    return enclosing;
  }

  pan(before, after) {
    this.plan.x += (before.x - after.x) / this.plan.scale;
    this.plan.y += (after.y - before.y) / this.plan.scale;
    this.invalidate();
  }

  turn(dx, dy) {
    this.orbit.azimuth -= dx * 0.011;
    this.orbit.elevation = clamp(this.orbit.elevation + dy * 0.009, 0.14, 1.46);
    this.invalidate();
  }

  panOrbit(dx, dy) {
    const { azimuth, elevation, scale } = this.orbit;
    const lateral = -dx / scale;
    const toward = -dy / (scale * Math.sin(elevation));
    this.orbit.x += -Math.sin(azimuth) * lateral + Math.cos(azimuth) * toward;
    this.orbit.y += Math.cos(azimuth) * lateral + Math.sin(azimuth) * toward;
    this.invalidate();
  }

  zoom(factor, anchor = this.origin()) {
    if (this.getState().mode === "3d") {
      this.orbit.scale = clamp(this.orbit.scale * factor, this.orbit.base * 0.35, this.orbit.base * 4);
    } else {
      const before = this.world(anchor);
      this.plan.scale = clamp(this.plan.scale * factor, Math.min(1.6, this.zoomBase), 240);
      const after = this.world(anchor);
      this.plan.x += before.x - after.x;
      this.plan.y += before.y - after.y;
    }
    this.invalidate();
  }

  sceneChanged() {
    this.orbitScene = null;
    this.invalidate();
  }

  invalidate() {
    if (this.frame === null) {
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.draw();
      });
    }
  }

  draw() {
    if (!this.width || !this.height) return;
    const state = this.getState();
    const dragging = state.mode === "3d" && state.gesture?.moved;
    const budgetRatio = Math.max(1, Math.sqrt(ORBIT_DRAG_PIXEL_BUDGET / (this.width * this.height)));
    const ratio = dragging ? Math.min(this.ratio, budgetRatio) : this.ratio;
    const backingWidth = Math.round(this.width * ratio);
    const backingHeight = Math.round(this.height * ratio);
    if (this.canvas.width !== backingWidth) this.canvas.width = backingWidth;
    if (this.canvas.height !== backingHeight) this.canvas.height = backingHeight;

    this.ctx.setTransform(backingWidth / this.width, 0, 0, backingHeight / this.height, 0, 0);
    if (state.mode === "3d") this.drawOrbit(state, ratio);
    else {
      this.vehicleView?.hide();
      this.drawPlan(state);
    }

    const scale = state.mode === "3d" ? this.orbit.scale : this.plan.scale;
    const base = state.mode === "3d" ? this.orbit.base : this.zoomBase;
    if (scale === this.reportedScale && base === this.reportedBase) return;
    this.reportedScale = scale;
    this.reportedBase = base;
    const options = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100];
    const unit = options.find((value) => value * scale > 42) || 100;
    this.metrics(unit, Math.min(150, unit * scale), Math.round(100 * scale / base));
  }

  grid() {
    const ctx = this.ctx;
    const { width, height } = this;
    ctx.fillStyle = "#edf3ed";
    ctx.fillRect(0, 0, width, height);
    const topLeft = this.world({ x: RULER, y: RULER });
    const bottomRight = this.world({ x: width, y: height });
    const step = [0.25, 0.5, 1, 2, 5, 10, 25, 50].find((value) => value * this.plan.scale >= 13) || 100;
    const xTicks = [];
    const yTicks = [];
    for (let n = Math.ceil(topLeft.x / step); n * step <= bottomRight.x; n++) {
      xTicks.push([n, this.pixel({ x: n * step, y: 0 }).x]);
    }
    for (let n = Math.ceil(bottomRight.y / step); n * step <= topLeft.y; n++) {
      yTicks.push([n, this.pixel({ x: 0, y: n * step }).y]);
    }
    ctx.lineWidth = 1;
    for (const [n, x] of xTicks) {
      ctx.strokeStyle = n === 0 ? "#a9c7b8" : n % 4 === 0 ? "#d0e0d5" : "#e0ebe1";
      line(ctx, x, RULER, x, height);
    }
    for (const [n, y] of yTicks) {
      ctx.strokeStyle = n === 0 ? "#a9c7b8" : n % 4 === 0 ? "#d0e0d5" : "#e0ebe1";
      line(ctx, RULER, y, width, y);
    }
    return { xTicks, yTicks, step };
  }

  rulers({ xTicks, yTicks, step }) {
    const ctx = this.ctx;
    const tickColor = "#a6bdb0";
    ctx.fillStyle = "#e9f0e8";
    ctx.fillRect(0, 0, this.width, RULER);
    ctx.fillRect(0, 0, RULER, this.height);
    ctx.strokeStyle = "#d0dfd4";
    line(ctx, RULER, RULER, this.width, RULER);
    line(ctx, RULER, RULER, RULER, this.height);
    ctx.fillStyle = "#53786a";
    ctx.font = '9px Consolas, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const [n, x] of xTicks) {
      ctx.strokeStyle = tickColor;
      line(ctx, x, n % 4 ? 22 : 19, x, RULER);
      if (n % 4 === 0 && x > 39 && x < this.width - 11) ctx.fillText(n * step, x, 11);
    }
    for (const [n, y] of yTicks) {
      ctx.strokeStyle = tickColor;
      line(ctx, n % 4 ? 23 : 20, y, RULER, y);
      if (n % 4 === 0 && y > 36) ctx.fillText(n * step, 10, y);
    }
    ctx.fillStyle = "#d8e8dc";
    ctx.fillRect(0, 0, RULER, RULER);
    ctx.fillStyle = "#477466";
    ctx.fillText("m", RULER / 2, RULER / 2);
  }

  drawPlan(state) {
    const ctx = this.ctx;
    const ticks = this.grid();
    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER, RULER, this.width - RULER, this.height - RULER);
    ctx.clip();
    const items = state.project?.items || [];
    for (const item of items.filter((item) => item.kind === "room")) {
      path(ctx, outline(item).map((point) => this.pixel(point)));
      ctx.fillStyle = "#fbfdf756";
      ctx.fill();
    }
    for (const item of items) {
      const transparent = state.project.transparentWalls && item.id === state.project.boundary;
      this.drawItem(item, state.selection === item.id, false, transparent);
    }
    if (state.preview) this.drawItem(state.preview, true, true);
    if (state.project) this.spawn(this.pixel(state.project.spawn), state.project.spawn.yaw, state.selection === "spawn");

    if (state.placeSpawn && state.pointer) {
      this.spawn(this.pixel(state.pointer), state.project.spawn.yaw, false, true);
    }
    if (!items.length && !state.preview && state.project) {
      ctx.font = LABEL;
      ctx.textAlign = "center";
      ctx.fillStyle = "#58776d";
      ctx.fillText("选择绘图工具，在画布拖动开始建图", (this.width + RULER) / 2, 49);
    }
    ctx.restore();
    this.rulers(ticks);
  }

  drawItem(item, selected, draft = false, transparent = false) {
    const ctx = this.ctx;
    ctx.save();
    for (const [x, y, width, depth] of pieces(item)) {
      const vertices = corners(width, depth).map((point) =>
        this.pixel(toWorld(item, { x: x + point.x, y: y + point.y })));
      path(ctx, vertices);
      ctx.fillStyle = draft ? "#3b9c7d80" : item.color;
      ctx.strokeStyle = selected ? ACTIVE : shade(item.color, -0.28);
      ctx.lineWidth = selected ? 1.1 : 0.8;
      ctx.globalAlpha = transparent ? TRANSPARENT_WALL_OPACITY : 1;
      ctx.fill();
      ctx.globalAlpha = transparent && !selected ? 0.58 : 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    const vertices = outline(item).map((point) => this.pixel(point));
    if (selected && !draft && item.kind !== "wall") {
      for (const point of vertices) {
        ctx.fillStyle = "#fcfff9";
        ctx.strokeStyle = ACTIVE;
        ctx.lineWidth = 1.3;
        ctx.fillRect(point.x - 4, point.y - 4, 8, 8);
        ctx.strokeRect(point.x - 4, point.y - 4, 8, 8);
      }
    }
    if (selected) {
      const width = Number(item.width.toFixed(2));
      const depth = Number(item.depth.toFixed(2));
      const label = item.kind === "wall" ? `${width} m` : `${width} × ${depth} m`;
      const middle = this.pixel(item);
      pill(ctx, label, middle.x,
        Math.min(...vertices.map((point) => point.y)) - 16, { color: "#136655" });
    }
    ctx.restore();
  }

  spawn(point, yaw, selected, draft = false) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = draft ? 0.55 : 1;
    ctx.translate(point.x, point.y);
    ctx.beginPath();
    ctx.arc(0, 0, selected ? 15 : 12, 0, Math.PI * 2);
    ctx.fillStyle = "#fff4e6";
    ctx.strokeStyle = ORANGE;
    ctx.lineWidth = selected ? 2.1 : 1.4;
    ctx.fill();
    ctx.stroke();
    ctx.rotate(-yaw * RAD);
    path(ctx, [{ x: 7, y: 0 }, { x: -4, y: -4 }, { x: -2, y: 0 }, { x: -4, y: 4 }]);
    ctx.fillStyle = ORANGE;
    ctx.fill();
    ctx.restore();
    if (!draft) {
      pill(ctx, "起点", point.x, point.y + 25,
        { font: LABEL, bg: "#fff7ec", border: "#eedac7", color: "#935025" });
    }
  }

  projection() {
    const { x, y, z: centerZ, scale, azimuth, elevation } = this.orbit;
    const [a, b, s, c] = [Math.cos(azimuth), Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation)];
    const centerX = this.width / 2;
    const centerY = this.height * 0.54;
    return (point, z = 0) => {
      const offsetX = point.x - x;
      const offsetY = point.y - y;
      const lateral = -b * offsetX + a * offsetY;
      const toward = a * offsetX + b * offsetY;
      return { x: centerX + lateral * scale, y: centerY + (s * toward - c * (z - centerZ)) * scale,
        distance: c * toward + s * (z - centerZ) };
    };
  }

  orbitBoxes(scene) {
    if (this.orbitScene?.project !== scene) {
      const boxes = (scene?.items || []).flatMap((item) => {
        const colors = [shade(item.color, -0.37), shade(item.color, -0.20), shade(item.color, 0.26)];
        return pieces(item).map(([x, y, width, depth]) => ({
          id: item.id,
          height: item.height,
          transparent: scene.transparentWalls && item.id === scene.boundary,
          colors,
          polygon: corners(width, depth).map((point) =>
            toWorld(item, { x: x + point.x, y: y + point.y })),
        }));
      });
      this.orbitScene = { project: scene, boxes };
    }
    return this.orbitScene?.boxes || [];
  }

  drawVehicle(state, project, ratio) {
    const info = state.vehicle;
    const spawn = state.project.spawn;
    if (!info?.mesh || info.error || info.model !== spawn.model) {
      this.vehicleView?.hide();
      return false;
    }
    try {
      this.vehicleView ??= new VehicleView(this.canvas);
      const center = vehicleCenter(spawn, info.mesh);
      const point = project(center, center.z);
      const visible = this.vehicleView.draw({ mesh: info.mesh, spawn, center, point, orbit: this.orbit,
        boxes: this.orbitBoxes(state.project), ratio });
      if (visible) {
        const labelOffset = Math.max(20, info.mesh.radius * this.orbit.scale * 0.82 + 16);
        pill(this.ctx, "模型起点", point.x, point.y + labelOffset,
          { font: LABEL, bg: "#fff7ec", border: "#eedac7", color: "#935025" });
        return true;
      }
    } catch (error) {
      console.warn(error);
    }
    this.vehicleView?.destroy();
    this.vehicleView = null;
    this.canvas.dispatchEvent(new Event("vehicle-unavailable"));
    return false;
  }

  drawOrbit(state, ratio) {
    const ctx = this.ctx;
    const project = this.projection();
    const { floorX: x, floorY: y, span } = this.orbit;
    ctx.clearRect(0, 0, this.width, this.height);

    const floor = corners(span, span).map((point) => project({ x: point.x + x, y: point.y + y }));
    path(ctx, floor.map((point) => ({ x: point.x, y: point.y + 5 })));
    ctx.fillStyle = "#c4d7cc";
    ctx.fill();
    path(ctx, floor);
    ctx.fillStyle = "#eaf2e8";
    ctx.strokeStyle = "#b4cfc1";
    ctx.lineWidth = 1;
    ctx.fill();
    ctx.stroke();

    const step = Math.max(1, Math.ceil(span / 36));
    ctx.strokeStyle = "#cfdfd5";
    ctx.beginPath();
    for (let tick = -span / 2 + step; tick < span / 2; tick += step) {
      const a = project({ x: x + tick, y: y - span / 2 });
      const b = project({ x: x + tick, y: y + span / 2 });
      const c = project({ x: x - span / 2, y: y + tick });
      const d = project({ x: x + span / 2, y: y + tick });
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(d.x, d.y);
    }
    ctx.stroke();

    const faces = [];
    const addFace = (points, color, selected, transparent) => {
      const distance = points.reduce((sum, point) => sum + point.distance, 0) / 4;
      faces.push({ points, color, selected, distance, transparent });
    };
    ctx.beginPath();
    for (const box of this.orbitBoxes(state.project)) {
      const selected = state.selection === box.id;
      const ground = box.polygon.map((point) => project(point));
      const top = box.polygon.map((point) => project(point, box.height));
      appendPath(ctx, ground.map((point) => ({ x: point.x + 4, y: point.y + 3 })));
      for (let index = 0; index < 4; index++) {
        const next = (index + 1) % 4;
        const a = ground[index];
        const b = ground[next];
        const c = top[next];
        const d = top[index];
        const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (area < 0) addFace([a, b, c, d], box.colors[index % 2], selected, box.transparent);
      }
      addFace(top, box.colors[2], selected, box.transparent);
    }
    ctx.fillStyle = "#35685a19";
    ctx.fill();

    faces.sort((a, b) => a.distance - b.distance);
    for (const face of faces) {
      path(ctx, face.points);
      ctx.lineWidth = face.selected ? 1.2 : 0.8;
      ctx.fillStyle = face.color;
      ctx.strokeStyle = face.selected ? "#176e5c" : "#42685f85";
      ctx.globalAlpha = face.transparent ? TRANSPARENT_WALL_OPACITY : 1;
      ctx.fill();
      ctx.globalAlpha = face.transparent && !face.selected ? 0.58 : 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    const boundary = state.project?.items.find((item) => item.id === state.project.boundary);
    if (state.project?.roof && boundary) {
      path(ctx, outline(boundary).map((point) => project(point, boundary.height + 0.08)));
      ctx.fillStyle = "#94cfc72e";
      ctx.strokeStyle = "#429d9285";
      ctx.lineWidth = 1.2;
      ctx.fill();
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (state.project && !this.drawVehicle(state, project, ratio)) {
      const spawn = state.project.spawn;
      const start = project(spawn, 0);
      const marker = project(spawn, Math.max(0.2, spawn.z));
      ctx.strokeStyle = "#aa784ca0";
      ctx.setLineDash([3, 2]);
      line(ctx, start.x, start.y, marker.x, marker.y);
      ctx.setLineDash([]);
      const heading = rotate(1, 0, spawn.yaw);
      const forward = project({ x: spawn.x + heading.x, y: spawn.y + heading.y }, Math.max(0.2, spawn.z));
      this.spawn(marker, Math.atan2(marker.y - forward.y, forward.x - marker.x) / RAD, state.selection === "spawn");
    }
  }
}
