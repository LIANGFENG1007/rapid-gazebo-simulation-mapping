import { Viewport, clamp, length, rotate, round } from "./viewport.js";
import { decodeVehicle } from "./vehicle.js";

const icons = {
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  plan: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M9 4v9h11M4 13h5m5 0v7"/>',
  edit: '<path d="m4 15 10-10 5 5-10 10H4v-5ZM12 7l5 5M13 20h7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  cursor: '<path d="m4 3 15 9-7 1.5L9 20 4 3Z"/>',
  rectangle: '<rect x="4" y="5" width="16" height="14" rx="1"/><path d="M8 9h8v6H8Z"/>',
  line: '<path d="m6 18 12-12"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="5" r="2"/>',
  box: '<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" fill-opacity=".16"/><path d="m6 14 8-8m-3 12 7-7"/>',
  cylinder: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/>',
  cube: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  grid: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/>',
  magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4H6Zm0 4h4m4 0h4"/>',
  save: '<path d="M5 4h11l4 4v12H4V4Zm3 0v6h7V4m-7 16v-6h8v6"/>',
  fit: '<path d="M8 4H4v4m12-4h4v4m0 8v4h-4m-8 0H4v-4"/><path d="M9 12h6m-3-3v6"/>',
  sliders: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="white"/><circle cx="15" cy="12" r="2" fill="white"/><circle cx="10" cy="18" r="2" fill="white"/>',
  pin: '<path d="M18 10c0 5-6 10-6 10S6 15 6 10a6 6 0 1 1 12 0Z"/><circle cx="12" cy="10" r="2"/>',
  move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3"/>',
  arrow: '<path d="M4 12h15m-5-5 5 5-5 5"/>',
  play: '<path d="m8 5 12 7-12 7V5Z" fill="currentColor" stroke-width="1.3"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor"/>',
  external: '<path d="M13 5h6v6m0-6-9 9m7-1v6H5V7h6"/>',
  download: '<path d="M12 4v11m-4-4 4 4 4-4M5 16v4h14v-4"/>',
  terminal: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  trash: '<path d="M4 7h16m-14 0 1 13h10l1-13M9 7V4h6v3m-5 4v5m4-5v5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
};

const toolName = { room: "矩形障碍物", wall: "直线墙", block: "实体障碍物", cylinder: "圆柱体" };
const toolIcon = { room: "rectangle", wall: "line", block: "box", cylinder: "cylinder" };
const element = (id) => document.getElementById(id);
const canvas = element("scene");
const state = {
  project: null, mode: "2d", tool: "select", selection: null, snap: true,
  pointer: null, preview: null, placeSpawn: false, gesture: null, space: false,
  models: [], configAvailable: false, simulation: null, vehicle: null,
};

let revision = 0;
let savedRevision = 0;
let saveTimer;
let saveInFlight;
let changingProject = false;
let toastTimer;
let simulationBusy = false;
let nameAction;
let vehicleRequest;

function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ""}</svg>`;
}

function includeIcons(container = document) {
  for (const node of container.querySelectorAll("[data-icon]")) node.innerHTML = icon(node.dataset.icon);
}

includeIcons();
const viewport = new Viewport(canvas, () => state, (unit, pixels, zoom) => {
  element("zoom-label").textContent = `${zoom}%`;
  element("scale").firstElementChild.style.width = `${pixels}px`;
  element("scale").lastElementChild.textContent = `${unit} m`;
});

async function api(path, method = "GET", data) {
  const response = await fetch(`/api${path}`, {
    method,
    headers: data === undefined ? {} : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "本地服务请求失败。");
  return result;
}

function toast(message, error = false) {
  clearTimeout(toastTimer);
  const node = element("toast");
  node.hidden = false;
  node.textContent = message;
  node.classList.toggle("error", error);
  toastTimer = setTimeout(() => { node.hidden = true; }, error ? 6500 : 2800);
}

function attempt(callback) {
  return (...args) => { Promise.resolve().then(() => callback(...args)).catch((error) => toast(error.message, true)); };
}

function saveIndicator(message, status = "saved") {
  const node = element("save-state");
  const dot = document.createElement("i");
  node.replaceChildren(dot, document.createTextNode(message));
  node.dataset.state = status;
  window.webkit?.messageHandlers?.rapidWindow?.postMessage(
    JSON.stringify({ project: state.project?.name || "", label: message, status }),
  );
}

function changed() {
  viewport.sceneChanged();
  revision++;
  saveIndicator("未保存", "dirty");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(attempt(() => saveProject()), 700);
}

async function saveProject() {
  clearTimeout(saveTimer);
  while (state.project && revision !== savedRevision) {
    if (!saveInFlight) {
      const project = state.project;
      const version = revision;
      saveIndicator("正在保存", "dirty");
      saveInFlight = api(`/projects/${project.id}`, "PUT", project).then((saved) => {
        if (state.project.id === saved.id) {
          state.project.updated = saved.updated;
          savedRevision = version;
        }
      }).catch((error) => {
        saveIndicator("保存失败", "error");
        throw error;
      }).finally(() => { saveInFlight = null; });
    }
    await saveInFlight;
  }
  if (state.project) saveIndicator("已保存");
}

function projectName() {
  element("top-name").textContent = state.project.name;
  element("side-name").textContent = state.project.name;
  document.title = `${state.project.name} · Rapid Gazebo`;
}

function showProject(project) {
  state.project = project;
  state.selection = project.items[0]?.id || null;
  state.preview = null;
  state.gesture = null;
  state.placeSpawn = false;
  state.pointer = null;
  revision = 0;
  savedRevision = 0;
  localStorage.setItem("rapid-gazebo-project", project.id);
  projectName();
  saveIndicator("已保存");
  renderLayers();
  renderObject();
  renderModels();
  renderSpawn();
  element("roof").checked = project.roof;
  element("transparent-walls").checked = project.transparentWalls;
  setTool("select");
  setMode("2d");
  viewport.fit();
}

function currentItem() {
  return state.project?.items.find((item) => item.id === state.selection);
}

function layerButton(id, name, type, color) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "layer";
  button.classList.toggle("active", id === state.selection);
  button.setAttribute("aria-pressed", id === state.selection);
  button.innerHTML = `<span>${icon(type)}</span><span></span><i></i>`;
  button.children[1].textContent = name;
  button.children[2].style.background = color;
  button.title = name;
  button.addEventListener("click", () => select(id));
  return button;
}

function renderLayers() {
  const items = state.project?.items || [];
  const layers = items.map((item) => layerButton(item.id, item.name, toolIcon[item.kind], item.color));
  if (state.project) layers.push(layerButton("spawn", "模型起点", "pin", "#bd7743"));
  element("layers").replaceChildren(...layers);
  element("layer-count").textContent = layers.length;
}

function field(key, label, step, unit = "m") {
  return `<label class="field"><span>${label}</span><div class="measure"><input data-field="${key}" type="number" step="${step}"><small>${unit}</small></div></label>`;
}

function renderObject() {
  const panel = element("object-panel");
  const item = currentItem();
  if (!item) {
    const isSpawn = state.selection === "spawn";
    panel.innerHTML = `<div class="panel-heading"><span class="panel-icon">${icon(isSpawn ? "pin" : "cursor")}</span>
      <div><h3>${isSpawn ? "模型起点" : "未选择对象"}</h3></div></div>
      <p class="empty-object">${isSpawn ? "拖动起点或在下方输入坐标。" : "选择墙体或障碍物以编辑尺寸及颜色。"}</p>`;
    return;
  }
  const perimeter = item.id === state.project.boundary;
  const size = item.kind === "cylinder" ? field("radius", "半径", 0.05) + field("height", "高度", 0.1)
    : field("width", item.kind === "wall" ? "墙长" : "宽度", 0.1)
    + (item.kind === "wall" ? field("thickness", "墙厚", 0.02) : field("depth", "长度", 0.1))
    + field("height", item.kind === "block" ? "高度" : "墙高", 0.1)
    + (item.kind === "room" ? field("thickness", "墙厚", 0.02) : field("yaw", "旋转", 5, "°"));
  panel.innerHTML = `<div class="panel-heading"><span class="panel-icon">${icon(toolIcon[item.kind])}</span>
    <div><h3 id="object-title"></h3><p>${perimeter ? "外围墙 · 固定在原点" : toolName[item.kind]}</p></div></div>
    <label class="field object-name-field"><span>对象名称</span><input data-field="name" maxlength="60"></label>
    <div class="fields">${size}</div>
    <div class="color-row"><label class="color-field"><input data-field="color" type="color"><span>颜色</span><code></code></label>
    ${perimeter ? '<span class="boundary-note">必备围墙</span>'
      : `<button class="quiet-button delete" id="delete-object">${icon("trash")}删除</button>`}</div>`;
  refreshObjectValues(item);

  for (const input of panel.querySelectorAll("[data-field]")) {
    const key = input.dataset.field;
    input.addEventListener("change", () => {
      if (key === "name") item.name = input.value.trim() || item.name;
      else if (key === "color") item.color = input.value;
      else if (input.value !== "" && Number.isFinite(input.valueAsNumber)) {
        const maxSide = perimeter ? 1400 : 200;
        const limits = {
          width: [0.1, maxSide], depth: [0.1, maxSide], height: [0.05, 50],
          thickness: [0.02, 10], yaw: [-360, 360], radius: [0.05, 100],
        };
        if (item.kind === "room") {
          limits.width[0] = limits.depth[0] = Math.max(0.1, item.thickness * 2 + 0.02);
          limits.thickness[1] = Math.min(10, (Math.min(item.width, item.depth) - 0.02) / 2);
        }
        item[key] = round(clamp(input.valueAsNumber, ...limits[key]));
      }
      refreshObjectValues(item);
      renderLayers();
      viewport.invalidate();
      changed();
    });
  }

  element("delete-object")?.addEventListener("click", deleteObject);
}

function refreshObjectValues(item) {
  for (const input of element("object-panel").querySelectorAll("[data-field]")) {
    input.value = item[input.dataset.field];
  }
  element("object-title").textContent = item.name;
  element("object-panel").querySelector("code").textContent = item.color.toUpperCase();
}

function deleteObject() {
  const item = currentItem();
  if (!item || item.id === state.project.boundary) return;
  state.project.items = state.project.items.filter(({ id }) => id !== item.id);
  select(null);
  changed();
}

function renderModels() {
  const chooser = element("model");
  const active = state.project.spawn.model;
  const options = state.models.includes(active) ? state.models : [active, ...state.models];
  const names = { gz_x500_lidar_3d: "X500 · 3D LiDAR", gz_x500: "X500", gz_x500_lidar_2d: "X500 · 2D LiDAR",
    gz_x500_depth: "X500 · 深度相机", gz_x500_lidar_3d_front: "X500 · 前向 3D LiDAR" };
  chooser.replaceChildren(...options.map((value) => new Option(names[value] || value, value)));
  chooser.value = active;
}

function renderVehicleStatus() {
  const info = state.vehicle;
  const inOrbit = state.mode === "3d";
  const status = element("model-preview-status");
  status.hidden = !inOrbit || !info || Boolean(info.mesh && !info.error);
  status.textContent = info?.error || "正在加载三维机型…";
  status.classList.toggle("error", Boolean(info?.error));
  const focus = element("focus-model");
  focus.hidden = !inOrbit;
  focus.disabled = !info?.mesh || Boolean(info?.error);
}

async function loadVehicle() {
  const model = state.project?.spawn.model;
  if (state.mode !== "3d" || !model || state.vehicle?.model === model) {
    renderVehicleStatus();
    return;
  }
  vehicleRequest?.abort();
  const request = new AbortController();
  vehicleRequest = request;
  state.vehicle = { model };
  renderVehicleStatus();
  viewport.invalidate();
  try {
    const response = await fetch(`/api/model-preview/${encodeURIComponent(model)}`, { signal: request.signal });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "三维机型读取失败。");
    }
    const mesh = decodeVehicle(await response.arrayBuffer());
    if (vehicleRequest === request) state.vehicle = { model, mesh };
  } catch (error) {
    if (vehicleRequest === request && !request.signal.aborted) {
      state.vehicle = { model, error: error.message };
    }
  } finally {
    if (vehicleRequest === request) {
      renderVehicleStatus();
      viewport.invalidate();
    }
  }
}

function renderSpawn() {
  const spawn = state.project?.spawn;
  if (!spawn) return;
  for (const coordinate of ["x", "y", "z", "yaw"]) element(`spawn-${coordinate}`).value = spawn[coordinate];
}

function select(id) {
  if (id === state.selection) return;
  state.selection = id;
  renderLayers();
  renderObject();
  viewport.invalidate();
}

function setMode(mode) {
  state.mode = mode;
  state.placeSpawn = false;
  for (const name of ["2d", "3d"]) {
    const button = element(`view-${name}`);
    button.classList.toggle("active", name === mode);
    button.setAttribute("aria-pressed", name === mode);
  }
  const plan = mode === "2d";
  canvas.classList.toggle("orbit-view", !plan);
  element("mode-label").textContent = plan ? "顶视平面 · XY" : "空间视图 · XYZ";
  element("footer-mode").textContent = plan ? "2D 顶视" : "3D 预览";
  element("north").hidden = !plan;
  element("cursor-pos").hidden = !plan;
  loadVehicle();
  updateHint();
  viewport.invalidate();
}

function setTool(tool) {
  state.tool = tool;
  state.placeSpawn = false;
  for (const button of document.querySelectorAll(".tool")) {
    const active = button.dataset.tool === tool;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active);
  }
  updateHint();
  viewport.invalidate();
}

function updateHint() {
  const instructions = {
    select: "拖动对象移动 · 空格 + 拖动平移",
    room: "按住并拖动，绘制矩形障碍物",
    wall: "按住并拖动，绘制直线墙",
    block: "按住并拖动，绘制实体障碍物",
    cylinder: "从圆心向外拖动，绘制圆柱体",
  };
  const message = state.placeSpawn ? "点击画布放置模型起点 · Esc 取消"
    : state.mode === "3d" && state.tool === "select" ? "拖动物体移动 · 拖动空白处旋转 · 中键平移"
    : instructions[state.tool];
  element("hint").textContent = message;
  canvas.style.cursor = ["orbit", "orbit-pan", "pan"].includes(state.gesture?.kind) ? "grabbing"
    : state.placeSpawn || state.tool !== "select" ? "crosshair"
    : state.space || state.mode === "3d" ? "grab" : "default";
}

function placeSpawn() {
  setMode("2d");
  setTool("select");
  select("spawn");
  state.placeSpawn = true;
  updateHint();
  canvas.focus({ preventScroll: true });
}

function snapped(value) {
  return state.snap ? Math.round(value * 4) / 4 : round(value);
}

function snapPoint(point) {
  return { x: clamp(snapped(point.x), -500, 500), y: clamp(snapped(point.y), -500, 500) };
}

function draftItem(start, end, kind) {
  if (kind === "cylinder") {
    return { kind, ...start, radius: clamp(snapped(length(start, end)), 0, 100),
      height: 1.5, color: "#8ea9a2" };
  }
  const width = Math.abs(end.x - start.x);
  const depth = Math.abs(end.y - start.y);
  const item = {
    kind, x: round((start.x + end.x) / 2), y: round((start.y + end.y) / 2),
    width: round(clamp(width, 0.1, 200)), depth: round(clamp(depth, 0.1, 200)),
    thickness: Math.min(0.22, round(Math.max(0.02, (Math.min(width, depth) - 0.02) / 2))),
    height: 2.8, yaw: 0, color: "#48837f",
  };
  if (kind === "wall") {
    item.width = round(clamp(length(start, end), 0.1, 200));
    item.depth = item.thickness = 0.22;
    item.yaw = round(Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI);
    item.color = "#61898a";
  }
  if (kind === "block") {
    item.height = 1.5;
    item.color = "#8ea9a2";
  }
  return item;
}

function beginGesture(event) {
  if (!state.project || state.gesture || ![0, 1].includes(event.button)) return;
  const spatial = state.mode === "3d";
  const pixel = viewport.point(event);
  if (!spatial && (pixel.x < 26 || pixel.y < 26)) return;
  event.preventDefault();
  canvas.focus({ preventScroll: true });
  canvas.setPointerCapture(event.pointerId);
  const point = spatial ? viewport.orbitWorld(pixel) : viewport.world(pixel);
  let gesture = { pointerId: event.pointerId, pixel, point, last: pixel, moved: false };

  if (state.space || event.button === 1) {
    gesture.kind = spatial ? "orbit-pan" : "pan";
  } else if (state.placeSpawn) {
    Object.assign(state.project.spawn, snapPoint(point));
    state.placeSpawn = false;
    renderSpawn();
    changed();
    gesture = null;
  } else if (state.tool !== "select") {
    gesture.kind = "draw";
    gesture.tool = state.tool;
    gesture.start = snapPoint(point);
  } else {
    const item = currentItem();
    const handle = viewport.handleAt(pixel, item);
    if (handle) {
      Object.assign(gesture, { kind: "size", item, handle, original: { ...item },
        plane: spatial ? item.height : 0 });
    } else if (viewport.spawnAt(pixel)) {
      select("spawn");
      Object.assign(gesture, { kind: "move", item: state.project.spawn, original: { ...state.project.spawn } });
    } else {
      const target = spatial ? viewport.orbitItemAt(pixel, state.project.items)
        : viewport.itemAt(point, state.project.items);
      select(target?.id || null);
      if (target && target.id !== state.project.boundary) {
        Object.assign(gesture, { kind: "move", item: target, original: { ...target } });
      } else if (spatial) gesture.kind = "orbit";
      else gesture = null;
    }
  }
  if (gesture?.kind === "orbit" || gesture?.kind === "orbit-pan") {
    gesture.last = { x: event.clientX, y: event.clientY };
  }
  state.gesture = gesture;
  updateHint();
  viewport.invalidate();
}

function resizeItem(gesture, point) {
  const { item, original, handle } = gesture;
  if (item.kind === "cylinder") {
    item.radius = clamp(snapped(length(original, point)), 0.05, 100);
    return;
  }
  const local = rotate(point.x - original.x, point.y - original.y, -original.yaw);
  const min = item.kind === "room" ? Math.max(0.1, item.thickness * 2 + 0.02) : 0.1;
  if (item.id === state.project.boundary) {
    item.width = round(clamp(snapped(local.x * handle.signX * 2), min, 1400));
    item.depth = round(clamp(snapped(local.y * handle.signY * 2), min, 1400));
    return;
  }
  const anchorX = -handle.signX * original.width / 2;
  const anchorY = -handle.signY * original.depth / 2;
  const width = clamp(snapped((local.x - anchorX) * handle.signX), min, 200);
  const depth = clamp(snapped((local.y - anchorY) * handle.signY), min, 200);
  const delta = rotate(anchorX + handle.signX * width / 2, anchorY + handle.signY * depth / 2, original.yaw);
  Object.assign(item, {
    width: round(width), depth: round(depth),
    x: round(clamp(original.x + delta.x, -500, 500)), y: round(clamp(original.y + delta.y, -500, 500)),
  });
}

function updateGesture(event) {
  const gesture = state.gesture;
  const spatial = state.mode === "3d";
  if (gesture?.kind === "orbit" || gesture?.kind === "orbit-pan") {
    if (gesture.pointerId === event.pointerId) {
      const dx = event.clientX - gesture.last.x;
      const dy = event.clientY - gesture.last.y;
      if (dx || dy) {
        gesture.moved = true;
        if (gesture.kind === "orbit-pan") viewport.panOrbit(dx, dy);
        else viewport.turn(dx, dy);
        gesture.last = { x: event.clientX, y: event.clientY };
      }
    }
    return;
  }
  const pixel = viewport.point(event);
  const point = spatial ? viewport.orbitWorld(pixel, gesture?.plane) : viewport.world(pixel);
  if (!spatial) {
    element("cursor-pos").textContent = `X ${point.x.toFixed(2)}  Y ${point.y.toFixed(2)}`;
  }
  if (!spatial || state.placeSpawn) state.pointer = snapPoint(point);
  if (!gesture || gesture.pointerId !== event.pointerId) {
    if (state.placeSpawn) viewport.invalidate();
    return;
  }
  if (length(gesture.pixel, pixel) > 2) gesture.moved = true;
  if (gesture.kind === "pan") viewport.pan(gesture.last, pixel);
  if (gesture.kind === "draw") {
    const end = gesture.tool === "cylinder" ? point : snapPoint(point);
    state.preview = draftItem(gesture.start, end, gesture.tool);
  }
  if (gesture.kind === "move" && gesture.moved) {
    const original = gesture.original;
    Object.assign(gesture.item, snapPoint({ x: original.x + point.x - gesture.point.x, y: original.y + point.y - gesture.point.y }));
    if (state.selection === "spawn") renderSpawn();
    else if (spatial) viewport.sceneChanged();
  }
  if (gesture.kind === "size" && gesture.moved) {
    resizeItem(gesture, point);
    refreshObjectValues(gesture.item);
    if (spatial) viewport.sceneChanged();
  }
  gesture.last = pixel;
  viewport.invalidate();
}

function finishGesture(event) {
  const gesture = state.gesture;
  if (!gesture || gesture.pointerId !== event.pointerId) return;
  state.gesture = null;
  const cancelled = event.type !== "pointerup";
  if (gesture.kind === "draw" && state.preview && gesture.moved && !cancelled) {
    const item = state.preview;
    if (state.project.items.length >= 301) toast("每个项目最多可保存 300 个内部对象。", true);
    else if (item.kind === "cylinder" ? item.radius >= 0.05
      : item.width >= 0.24 && (item.kind === "wall" || item.depth >= 0.24)) {
      item.id = crypto.randomUUID().replaceAll("-", "");
      const count = state.project.items.filter((saved) => saved.kind === item.kind && saved.id !== state.project.boundary).length + 1;
      item.name = `${toolName[item.kind]} ${count}`;
      state.project.items.push(item);
      select(item.id);
      setTool("select");
      changed();
    }
  }
  if (gesture.moved && ["size", "move"].includes(gesture.kind)) {
    if (cancelled) {
      Object.assign(gesture.item, gesture.original);
      if (state.selection === "spawn") renderSpawn();
      else if (currentItem()) {
        refreshObjectValues(gesture.item);
        viewport.sceneChanged();
      }
    } else changed();
  }
  state.preview = null;
  updateHint();
  viewport.invalidate();
}

canvas.addEventListener("pointerdown", beginGesture);
canvas.addEventListener("pointermove", updateGesture);
canvas.addEventListener("pointerup", finishGesture);
canvas.addEventListener("pointercancel", finishGesture);
canvas.addEventListener("lostpointercapture", finishGesture);
canvas.addEventListener("pointerleave", () => {
  state.pointer = null;
  if (state.placeSpawn) viewport.invalidate();
});
canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  if (!state.gesture) viewport.zoom(event.deltaY < 0 ? 1.13 : 1 / 1.13, viewport.point(event));
}, { passive: false });

for (const button of document.querySelectorAll(".tool")) button.addEventListener("click", () => setTool(button.dataset.tool));
element("view-2d").addEventListener("click", () => setMode("2d"));
element("view-3d").addEventListener("click", () => setMode("3d"));
element("fit").addEventListener("click", () => viewport.fit());
element("focus-model").addEventListener("click", () => {
  select("spawn");
  viewport.focusVehicle();
});
canvas.addEventListener("vehicle-unavailable", () => {
  state.vehicle.error = "当前图形环境无法显示三维机型。";
  renderVehicleStatus();
});
element("zoom-in").addEventListener("click", () => viewport.zoom(1.22));
element("zoom-out").addEventListener("click", () => viewport.zoom(1 / 1.22));
element("snap").addEventListener("click", () => {
  state.snap = !state.snap;
  element("snap").classList.toggle("active", state.snap);
  element("snap").setAttribute("aria-pressed", state.snap);
  element("snap").lastElementChild.textContent = state.snap ? "0.25 m" : "自由";
});
element("roof").addEventListener("change", () => {
  if (!state.project) return;
  state.project.roof = element("roof").checked;
  changed();
});
element("transparent-walls").addEventListener("change", () => {
  if (!state.project) return;
  state.project.transparentWalls = element("transparent-walls").checked;
  changed();
});
element("select-spawn").addEventListener("click", () => { if (state.project) placeSpawn(); });
element("model").addEventListener("change", () => {
  state.project.spawn.model = element("model").value;
  changed();
  loadVehicle();
});
for (const key of ["x", "y", "z", "yaw"]) {
  element(`spawn-${key}`).addEventListener("change", (event) => {
    const input = event.currentTarget;
    if (input.value !== "" && Number.isFinite(input.valueAsNumber)) {
      state.project.spawn[key] = round(clamp(input.valueAsNumber, Number(input.min), Number(input.max)));
      changed();
    }
    renderSpawn();
    viewport.invalidate();
  });
}
element("save").addEventListener("click", attempt(async () => {
  if (state.project) { await saveProject(); toast("项目已保存"); }
}));

function openName(action) {
  if (action === "rename" && !state.project) return;
  nameAction = action;
  const rename = action === "rename";
  element("name-title").textContent = rename ? "重命名项目" : "新建项目";
  element("name-submit").textContent = rename ? "保存名称" : "创建项目";
  element("project-name").value = rename ? state.project.name : "";
  element("name-dialog").showModal();
  element("project-name").focus();
  if (rename) element("project-name").select();
}

element("new-project").addEventListener("click", () => openName("create"));
element("rename").addEventListener("click", () => openName("rename"));
element("name-form").addEventListener("submit", (event) => {
  event.preventDefault();
  attempt(async () => {
    if (changingProject) return;
    changingProject = true;
    const submit = element("name-submit");
    submit.disabled = true;
    try {
      const name = element("project-name").value.trim();
      if (!name) throw new Error("请输入项目名称。");
      if (nameAction === "create") {
        await saveProject();
        showProject(await api("/projects", "POST", { name }));
        toast("新项目已创建");
      } else {
        state.project.name = name;
        changed();
        await saveProject();
        projectName();
      }
      element("name-dialog").close();
    } finally {
      changingProject = false;
      submit.disabled = false;
    }
  })();
});

function projectRow(project) {
  const row = document.createElement("button");
  row.className = "project-row";
  row.innerHTML = `<span class="panel-icon">${icon("plan")}</span><div><strong></strong><small></small></div><span>${icon("chevron")}</span>`;
  row.querySelector("strong").textContent = project.name;
  const date = new Date(project.updated).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });
  row.querySelector("small").textContent = `${date} · ${project.count} 个对象`;
  row.addEventListener("click", attempt(async () => {
    if (changingProject) return;
    changingProject = true;
    try {
      await saveProject();
      if (project.id !== state.project?.id) showProject(await api(`/projects/${project.id}`));
      element("projects-dialog").close();
    } finally {
      changingProject = false;
    }
  }));
  return row;
}

element("open-projects").addEventListener("click", attempt(async () => {
  await saveProject();
  const projects = await api("/projects");
  element("project-list").replaceChildren(...projects.map(projectRow));
  element("projects-dialog").showModal();
}));
for (const button of document.querySelectorAll(".close-dialog")) {
  button.addEventListener("click", () => button.closest("dialog").close());
}

function renderSimulation(status) {
  state.simulation = status;
  const button = element("launch");
  const labels = { idle: "等待启动", starting: "正在启动", running: "运行中", error: "启动失败", stopping: "正在停止" };
  const active = ["starting", "running", "stopping"].includes(status.phase);
  const node = element("sim-state");
  node.replaceChildren(document.createElement("i"), document.createTextNode(labels[status.phase]));
  node.title = status.message;
  node.dataset.phase = status.phase;
  button.dataset.active = active;
  button.disabled = simulationBusy || status.phase === "stopping" || !state.project;
  button.title = state.configAvailable || active ? status.message : "请检查本机 PX4 SITL 与 Gazebo 环境";
  button.innerHTML = active ? `<span>${icon("stop")}</span>停止仿真<span></span>`
    : `<span>${icon("play")}</span>启动 Gazebo<span>${icon("external")}</span>`;
}

let polling = false;
async function refreshSimulation() {
  if (polling) return;
  polling = true;
  const dialog = element("log-dialog");
  try {
    const status = await api(dialog.open ? "/simulation?log=1" : "/simulation");
    const previous = state.simulation?.phase;
    renderSimulation(status);
    if (status.phase === "error" && previous !== "error") toast(status.message, true);
    if (dialog.open) {
      element("log-state").textContent = status.message;
      const log = element("log-output");
      const atEnd = log.scrollHeight - log.clientHeight - log.scrollTop < 25;
      const message = (status.log || "").replace(/\x1b\[[0-9;]*m/g, "") || "暂无运行日志。";
      if (log.textContent !== message) {
        log.textContent = message;
        if (atEnd) log.scrollTop = log.scrollHeight;
      }
    }
  } finally {
    polling = false;
  }
}

element("launch").addEventListener("click", attempt(async () => {
  if (simulationBusy || !state.project) return;
  simulationBusy = true;
  element("launch").disabled = true;
  try {
    if (["starting", "running"].includes(state.simulation?.phase)) {
      renderSimulation(await api("/simulation/stop", "POST", {}));
    } else {
      await saveProject();
      renderSimulation(await api("/simulation/start", "POST", { project: state.project.id }));
    }
  } finally {
    simulationBusy = false;
    if (state.simulation) renderSimulation(state.simulation);
  }
}));

element("export").addEventListener("click", attempt(async () => {
  if (!state.project) return;
  await saveProject();
  const link = document.createElement("a");
  link.href = `/api/projects/${state.project.id}/world.sdf`;
  link.download = "world.sdf";
  link.click();
  toast("已生成 Gazebo 世界文件");
}));
element("show-log").addEventListener("click", attempt(async () => {
  element("log-dialog").showModal();
  await refreshSimulation();
}));

document.addEventListener("keydown", (event) => {
  if (document.querySelector("dialog[open]")) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    element("save").click();
    return;
  }
  if (event.target.closest?.("input, select, textarea") || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === " " && (event.target === canvas || event.target === document.body)) {
    event.preventDefault();
    state.space = true;
    updateHint();
  }
  if (event.key === "Escape") {
    state.placeSpawn = false;
    updateHint();
    viewport.invalidate();
  }
  if (event.key === "Delete") deleteObject();
  const tool = { v: "select", r: "room", l: "wall", b: "block", c: "cylinder" }[event.key.toLowerCase()];
  if (tool) setTool(tool);
});
document.addEventListener("keyup", (event) => {
  if (event.key === " ") {
    state.space = false;
    updateHint();
  }
});
window.addEventListener("blur", () => { state.space = false; updateHint(); });
window.addEventListener("beforeunload", (event) => {
  if (revision !== savedRevision) event.preventDefault();
});

attempt(async () => {
  const [projects, config] = await Promise.all([api("/projects"), api("/config")]);
  state.models = config.models;
  state.configAvailable = config.available;
  const last = localStorage.getItem("rapid-gazebo-project");
  const project = projects.find(({ id }) => id === last) || projects[0];
  if (project) showProject(await api(`/projects/${project.id}`));
  element("studio").setAttribute("aria-busy", "false");
  await refreshSimulation();
  setInterval(() => { refreshSimulation().catch(() => null); }, 1000);
})();
