#!/usr/bin/env python3
"""Local editor and Gazebo/PX4 launcher."""

import argparse
import json
import math
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import subprocess
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4
from urllib.parse import urlsplit
import webbrowser
import xml.etree.ElementTree as ET

from model_preview import ModelPreview, PreviewError


ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
DEFAULT_MODEL = "gz_x500_lidar_3d"
ID = re.compile(r"[a-f0-9]{32}")
MODEL = re.compile(r"gz_[a-z0-9_]+")
COLOR = re.compile(r"#[0-9a-fA-F]{6}")
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/viewport.js": ("viewport.js", "text/javascript; charset=utf-8"),
    "/vehicle.js": ("vehicle.js", "text/javascript; charset=utf-8"),
}


class ClientError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def title(value):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 60:
        raise ClientError("名称请输入 1–60 个字符。")
    return value.strip()


def number(value, low, high):
    if type(value) not in (int, float) or not low <= value <= high:
        raise ClientError(f"数值必须在 {low} 到 {high} 之间。")
    return round(value, 5)


def clean_item(value, boundary):
    if not isinstance(value, dict):
        raise ClientError("场景对象格式无效。")
    kind = value.get("kind")
    item_id = value.get("id")
    color = value.get("color")
    if kind not in ("room", "wall", "block", "cylinder") or not isinstance(item_id, str) or not ID.fullmatch(item_id):
        raise ClientError("场景对象类型或标识无效。")
    if not isinstance(color, str) or not COLOR.fullmatch(color):
        raise ClientError("请输入有效的对象颜色。")
    item = {
        "id": item_id, "kind": kind, "name": title(value.get("name")),
        "x": number(value.get("x"), -500, 500),
        "y": number(value.get("y"), -500, 500),
        "height": number(value.get("height"), 0.05, 50),
        "color": color.lower(),
    }
    if kind == "cylinder":
        return {**item, "radius": number(value.get("radius"), 0.05, 100)}

    max_side = 1400 if item_id == boundary else 200
    width = number(value.get("width"), 0.1, max_side)
    depth = number(value.get("depth"), 0.1, max_side)
    thickness = number(value.get("thickness"), 0.02, 10)
    if kind == "room" and thickness * 2 >= min(width, depth):
        raise ClientError("墙厚必须小于围墙较短一边的一半。")
    return {
        **item, "width": width, "depth": depth, "thickness": thickness,
        "yaw": number(value.get("yaw"), -360, 360),
    }


def clean_scene(value, boundary, transparent_walls=False):
    if not isinstance(value, dict):
        raise ClientError("项目格式无效。")
    items = value.get("items")
    spawn = value.get("spawn")
    if not isinstance(items, list) or len(items) > 301 or not isinstance(spawn, dict):
        raise ClientError("场景对象数量或起点格式无效。")
    model = spawn.get("model")
    if not isinstance(model, str) or not MODEL.fullmatch(model):
        raise ClientError("请选择有效的 PX4 模型。")
    transparent_walls = value.get("transparentWalls", transparent_walls)
    if value.get("boundary") != boundary or type(value.get("roof")) is not bool or type(transparent_walls) is not bool:
        raise ClientError("外围墙或屋顶设置无效。")
    items = [clean_item(item, boundary) for item in items]
    if len({item["id"] for item in items}) != len(items):
        raise ClientError("场景对象标识重复。")
    perimeter = next((item for item in items if item["id"] == boundary), None)
    if not perimeter or perimeter["kind"] != "room":
        raise ClientError("项目必须保留外围墙。")
    if any(perimeter[key] for key in ("x", "y", "yaw")):
        raise ClientError("外围墙的位置固定在坐标原点。")
    return {
        "name": title(value.get("name")), "items": items,
        "boundary": boundary, "roof": value["roof"], "transparentWalls": transparent_walls,
        "spawn": {"model": model, "x": number(spawn.get("x"), -500, 500),
                  "y": number(spawn.get("y"), -500, 500),
                  "z": number(spawn.get("z"), 0, 100),
                  "yaw": number(spawn.get("yaw"), -360, 360)},
    }


def demo_items():
    def item(kind, name, x, y, width, depth, height, color, yaw=0):
        return {"id": uuid4().hex, "kind": kind, "name": name, "x": x, "y": y,
                "width": width, "depth": depth, "height": height,
                "thickness": 0.22, "yaw": yaw, "color": color}

    return [
        item("room", "场地围墙", 0, 0, 18, 12, 2.8, "#48837f"),
        item("wall", "北侧隔墙", -2.75, 2.8, 6.5, 0.22, 2.4, "#61898a"),
        item("wall", "东侧隔墙", 3.4, -0.35, 5.8, 0.22, 2.4, "#61898a", 90),
        item("block", "障碍物 A", 0.1, -2.7, 2.25, 1.55, 1.55, "#8ea9a2"),
        item("block", "障碍物 B", 6, 3.45, 1.3, 1.3, 1.9, "#8ea9a2"),
    ]


def initialize_boundary(project):
    # The original sample already contains a centered outer wall.
    items = project["items"]
    perimeter = next((item for item in items if item["kind"] == "room"
                      and item["name"] in ("场地围墙", "外围墙")), None)
    if perimeter is None:
        # Enclose existing content without moving its geometry.
        spans = [
            item["radius"] if item["kind"] == "cylinder" else math.hypot(item["width"], item["depth"]) / 2
            for item in items
        ]
        spawn = project["spawn"]
        width = max([abs(spawn["x"]) + 1, 5] +
                    [abs(item["x"]) + span + 1 for item, span in zip(items, spans)])
        depth = max([abs(spawn["y"]) + 1, 5] +
                    [abs(item["y"]) + span + 1 for item, span in zip(items, spans)])
        perimeter = {
            "id": uuid4().hex, "kind": "room", "name": "外围墙", "x": 0, "y": 0,
            "width": min(1400, math.ceil(width * 2)), "depth": min(1400, math.ceil(depth * 2)),
            "height": 2.8, "thickness": 0.22, "yaw": 0, "color": "#48837f",
        }
        items.insert(0, perimeter)
    else:
        perimeter.update(x=0, y=0, yaw=0)
    project["boundary"] = perimeter["id"]
    project["roof"] = True
    project["transparentWalls"] = False
    return project


class ProjectStore:
    def __init__(self, directory):
        self.directory = directory
        self.directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        if not any(directory.glob("*.json")):
            self.create("室内练习场", demo_items())

    def path(self, project_id):
        if not ID.fullmatch(project_id):
            raise ClientError("找不到项目。", 404)
        return self.directory / f"{project_id}.json"

    def get(self, project_id):
        path = self.path(project_id)
        with self.lock:
            try:
                project = json.loads(path.read_text(encoding="utf-8"))
            except FileNotFoundError:
                raise ClientError("找不到项目。", 404) from None
            if "boundary" not in project:
                self.write(initialize_boundary(project))
            project.setdefault("transparentWalls", False)
            return project

    def write(self, project):
        path = self.path(project["id"])
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(project, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temporary.replace(path)
        return project

    def create(self, name, items=None):
        with self.lock:
            return self.write(initialize_boundary({
                "id": uuid4().hex, "name": title(name), "updated": utc_now(),
                "items": items or [],
                "spawn": {"model": DEFAULT_MODEL, "x": -4, "y": 0, "z": 0, "yaw": 0},
            }))

    def save(self, project_id, data):
        with self.lock:
            saved = self.get(project_id)
            scene = clean_scene(data, saved["boundary"], saved["transparentWalls"])
            return self.write({"id": project_id, "updated": utc_now(), **scene})

    def list(self):
        with self.lock:
            projects = [self.get(path.stem) for path in self.directory.glob("*.json")]
        return sorted(
            ({"id": p["id"], "name": p["name"], "updated": p["updated"],
              "count": len(p["items"])} for p in projects),
            key=lambda p: p["updated"], reverse=True,
        )


def pieces(item):
    """Boxes in the object's local frame (x, y, width, depth)."""
    width, depth, thickness = item["width"], item["depth"], item["thickness"]
    if item["kind"] == "room":
        return (
            (0, (depth - thickness) / 2, width, thickness),
            (0, -(depth - thickness) / 2, width, thickness),
            ((width - thickness) / 2, 0, thickness, depth - 2 * thickness),
            (-(width - thickness) / 2, 0, thickness, depth - 2 * thickness),
        )
    return ((0, 0, width, thickness if item["kind"] == "wall" else depth),)


def vector(*values):
    return " ".join(f"{value:.8g}" for value in values)


def add(parent, tag, text=None, **attrs):
    element = ET.SubElement(parent, tag, attrs)
    element.text = text
    return element


def solid(link, name, local_pose, rgba, geometry, dimensions, transparency=None):
    for tag in ("collision", "visual"):
        shape = add(link, tag, name=f"{name}_{tag}")
        add(shape, "pose", local_pose)
        body = add(add(shape, "geometry"), geometry)
        for key, value in dimensions.items():
            add(body, key, value)
        if tag == "visual":
            if transparency:
                add(shape, "transparency", transparency)
            material = add(shape, "material")
            add(material, "ambient", rgba)
            add(material, "diffuse", rgba)


def box(link, name, size, local_pose, rgba, transparency=None):
    solid(link, name, local_pose, rgba, "box", {"size": size}, transparency)


def world_name(project):
    return f"rapid_{project['id']}"


def sdf_bytes(project, px4_plugins=()):
    sdf = ET.Element("sdf", version="1.9")
    world = add(sdf, "world", name=world_name(project))
    physics = add(world, "physics", name="default_physics", type="ode")
    add(physics, "max_step_size", "0.004")
    add(physics, "real_time_factor", "1")
    add(physics, "real_time_update_rate", "250")
    add(world, "gravity", "0 0 -9.80665")

    for classname, filename in (
        ("Physics", "physics"), ("UserCommands", "user-commands"),
        ("SceneBroadcaster", "scene-broadcaster"), ("Contact", "contact"),
        ("Imu", "imu"), ("AirPressure", "air-pressure"), ("AirSpeed", "air-speed"),
        ("NavSat", "navsat"), ("Magnetometer", "magnetometer"),
        ("ApplyLinkWrench", "apply-link-wrench"), ("Sensors", "sensors"),
    ):
        plugin = add(world, "plugin", filename=f"gz-sim-{filename}-system",
                     name=f"gz::sim::systems::{classname}")
        if classname == "Sensors":
            add(plugin, "render_engine", "ogre2")

    for filename, classname in px4_plugins:
        add(world, "plugin", filename=filename, name=f"custom::{classname}")

    geo = add(world, "spherical_coordinates")
    add(geo, "surface_model", "EARTH_WGS84")
    add(geo, "world_frame_orientation", "ENU")
    add(geo, "latitude_deg", "47.397971057729")
    add(geo, "longitude_deg", "8.546163739800")
    add(geo, "elevation", "0")

    scene = add(world, "scene")
    add(scene, "ambient", "0.56 0.59 0.61 1")
    add(scene, "background", "0.75 0.82 0.86 1")
    add(scene, "grid", "false")
    add(scene, "shadows", "true")
    light = add(world, "light", name="sun", type="directional")
    add(light, "pose", "0 0 30 0 0 0")
    add(light, "cast_shadows", "true")
    add(light, "diffuse", "0.92 0.92 0.88 1")
    add(light, "specular", "0.22 0.22 0.22 1")
    add(light, "direction", "-0.4 0.3 -0.85")

    ground = add(world, "model", name="ground")
    add(ground, "static", "true")
    box(add(ground, "link", name="surface"), "ground", "1500 1500 0.2",
        "0 0 -0.1 0 0 0", "0.58 0.63 0.62 1")

    for item in project["items"]:
        model = add(world, "model", name=f"{item['kind']}_{item['id']}")
        add(model, "static", "true")
        add(model, "pose", vector(item["x"], item["y"], 0, 0, 0, math.radians(item.get("yaw", 0))))
        link = add(model, "link", name="structure")
        rgb = [int(item["color"][index:index + 2], 16) / 255 for index in (1, 3, 5)]
        if item["kind"] == "cylinder":
            solid(link, "body", vector(0, 0, item["height"] / 2, 0, 0, 0), vector(*rgb, 1),
                  "cylinder", {"radius": vector(item["radius"]), "length": vector(item["height"])})
            continue
        perimeter = item["id"] == project["boundary"]
        transparency = "0.72" if perimeter and project.get("transparentWalls", False) else None
        for index, (x, y, width, depth) in enumerate(pieces(item), 1):
            box(link, f"part_{index}", vector(width, depth, item["height"]),
                vector(x, y, item["height"] / 2, 0, 0, 0), vector(*rgb, 1), transparency=transparency)
        if perimeter and project["roof"]:
            box(link, "roof", vector(item["width"], item["depth"], 0.08),
                vector(0, 0, item["height"] + 0.04, 0, 0, 0), "0.59 0.83 0.81 1", "0.72")

    ET.indent(sdf, space="  ")
    return ET.tostring(sdf, encoding="utf-8", xml_declaration=True)


class Simulation:
    def __init__(self, directory, px4_dir, headless):
        self.directory = directory
        self.px4_dir = px4_dir
        self.build = px4_dir / "build" / "px4_sitl_default"
        self.model_dir = px4_dir / "Tools" / "simulation" / "gz" / "models"
        self.plugins = self.build / "src" / "modules" / "simulation" / "gz_plugins"
        self.headless = headless
        self.gz = shutil.which("gz")
        self.lock = threading.RLock()
        self.cancel = threading.Event()
        self.processes = []
        self.thread = None
        self.log = None
        self.state = {"phase": "idle", "message": "等待启动", "project": None}

    def models(self):
        built = self.build / "etc" / "init.d-posix" / "airframes"
        source = self.px4_dir / "ROMFS" / "px4fmu_common" / "init.d-posix" / "airframes"
        airframes = built if built.is_dir() else source
        return sorted({
            model for path in airframes.glob("*_gz_*")
            if (model := path.name.split("_", 1)[1]) and MODEL.fullmatch(model)
            and (self.model_dir / model[3:] / "model.sdf").is_file()
        })

    def available(self):
        return bool(self.gz and os.access(self.build / "bin" / "px4", os.X_OK))

    def status(self, include_log=False):
        with self.lock:
            result = dict(self.state)
            log = self.log
        if include_log:
            result["log"] = ""
            if log and log.exists():
                with log.open("rb") as stream:
                    stream.seek(max(0, log.stat().st_size - 12000))
                    result["log"] = stream.read().decode(errors="replace")
        return result

    def start(self, project):
        with self.lock:
            if self.thread and self.thread.is_alive():
                raise ClientError("已有一场仿真在运行，请先停止。", 409)
            if not self.available():
                raise ClientError("找不到 Gazebo 或已构建的 PX4 SITL。请检查 PX4 路径。", 409)
            if project["spawn"]["model"] not in self.models():
                raise ClientError("当前 PX4 构建中找不到所选模型。", 409)
            if not self.headless and not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
                raise ClientError("当前终端没有桌面显示会话。请在桌面终端启动编辑器。", 409)

            run_id = uuid4().hex
            folder = self.directory / run_id
            folder.mkdir(parents=True)
            world = folder / f"{world_name(project)}.sdf"
            plugins = [
                (filename, classname)
                for filename, classname in (("libOpticalFlowSystem.so", "OpticalFlowSystem"),
                                            ("libGstCameraSystem.so", "GstCameraSystem"))
                if (self.plugins / filename).is_file()
            ]
            world.write_bytes(sdf_bytes(project, plugins))
            self.cancel.clear()
            self.log = folder / "simulation.log"
            self.state = {"phase": "starting", "message": "正在启动 Gazebo 和 PX4…",
                          "project": project["id"]}
            self.thread = threading.Thread(target=self.run, args=(project, folder, world, run_id), daemon=True)
            self.thread.start()
        return self.status()

    def stop(self, wait=False):
        with self.lock:
            thread = self.thread
            if thread and thread.is_alive():
                self.cancel.set()
                self.state.update(phase="stopping", message="正在停止仿真…")
        if wait and thread:
            thread.join(timeout=12)
        return self.status()

    def launch(self, args, cwd, env, output):
        process = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                   stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        self.processes.append(process)
        return process

    def clean_up(self):
        for sig, timeout in ((signal.SIGINT, 3), (signal.SIGTERM, 2), (signal.SIGKILL, 1)):
            for process in reversed(self.processes):
                try:
                    os.killpg(process.pid, sig)
                except ProcessLookupError:
                    continue
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                for process in self.processes:
                    process.poll()
                alive = []
                for process in self.processes:
                    try:
                        os.killpg(process.pid, 0)
                        alive.append(process)
                    except ProcessLookupError:
                        pass
                if not alive:
                    self.processes.clear()
                    return
                time.sleep(0.1)
        self.processes.clear()

    def run(self, project, folder, world, run_id):
        spawn = project["spawn"]
        env = os.environ.copy()
        search_paths = {
            "GZ_SIM_RESOURCE_PATH": [str(self.model_dir)],
            "GZ_SIM_SYSTEM_PLUGIN_PATH": [str(self.plugins)],
        }
        for key, paths in search_paths.items():
            env[key] = os.pathsep.join(paths + ([env[key]] if env.get(key) else []))
        for inherited in ("PX4_GZ_MODEL_NAME", "PX4_SYS_AUTOSTART"):
            env.pop(inherited, None)
        env.update(
            GZ_PARTITION=f"rapid_gazebo_{run_id}", GZ_IP="127.0.0.1",
            PX4_GZ_MODELS=str(self.model_dir), PX4_GZ_STANDALONE="1",
            PX4_GZ_WORLD=world_name(project), PX4_SIM_MODEL=spawn["model"],
            PX4_GZ_MODEL_POSE=",".join(f"{value:.8g}" for value in
                                      (spawn["x"], spawn["y"], spawn["z"], 0, 0, math.radians(spawn["yaw"]))),
        )

        finish = ("idle", "仿真已停止")
        try:
            with self.log.open("wb", buffering=0) as output:
                output.write(f"GZ_PARTITION={env['GZ_PARTITION']} GZ_IP={env['GZ_IP']}\n".encode())
                args = [self.gz, "sim", "-r", "-v", "3"]
                if self.headless:
                    args += ["-s", "--headless-rendering"]
                gazebo = self.launch([*args, str(world)], folder, env, output)

                px4_env = {**env, "PYTHONUNBUFFERED": "1"}
                px4 = self.launch(
                    [str(self.build / "bin" / "px4"), "-d", "-w", str(folder), str(self.build / "etc")],
                    folder, px4_env, output,
                )
                deadline = time.monotonic() + 40
                while not self.cancel.wait(0.4):
                    gz_code, px4_code = gazebo.poll(), px4.poll()
                    if gz_code is not None:
                        finish = ("idle", "Gazebo 窗口已关闭") if gz_code == 0 else ("error", f"Gazebo 已退出（{gz_code}）")
                        break
                    if px4_code is not None:
                        finish = ("error", f"PX4 已退出（{px4_code}）")
                        break
                    with self.lock:
                        active = self.state["phase"] == "running"
                    if not active:
                        log = self.log.read_text(errors="replace")
                        if "Startup script returned successfully" in log and "gz_bridge" in log:
                            with self.lock:
                                if not self.cancel.is_set():
                                    self.state.update(phase="running", message="Gazebo 与 PX4 正在运行")
                        elif time.monotonic() > deadline:
                            finish = ("error", "等待 PX4 启动超时，请查看运行日志")
                            break
        except OSError as error:
            finish = ("error", str(error))
        finally:
            self.clean_up()
            with self.lock:
                self.state.update(phase=finish[0], message=finish[1])


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def reply(self, data, status=200, mime="application/json; charset=utf-8", attachment=None):
        payload = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", len(payload))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if attachment:
            self.send_header("Content-Disposition", f'attachment; filename="{attachment}"')
        self.end_headers()
        self.wfile.write(payload)

    def read_json(self):
        if self.headers.get_content_type() != "application/json":
            raise ClientError("请求必须使用 JSON。", 415)
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ClientError("请求长度无效。") from None
        if not 0 < length <= 500_000:
            raise ClientError("请求太大或没有内容。", 413)
        try:
            return json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError):
            raise ClientError("JSON 无效。") from None

    def log_request(self, code="-", size="-"):
        if not self.server.quiet or str(code).startswith(("4", "5")):
            super().log_request(code, size)

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PUT(self):
        self.route("PUT")

    def route(self, method):
        try:
            port = self.server.server_port
            hosts = (f"localhost:{port}", f"127.0.0.1:{port}")
            if self.headers.get("Host") not in hosts:
                raise ClientError("请通过本机地址打开编辑器。", 403)
            origin = self.headers.get("Origin")
            if method != "GET" and origin and origin not in tuple(f"http://{host}" for host in hosts):
                raise ClientError("请求来源无效。", 403)

            port_path = urlsplit(self.path)
            path = port_path.path
            store = self.server.store
            sim = self.server.sim
            if method == "GET" and path in ASSETS:
                filename, mime = ASSETS[path]
                self.reply((WEB / filename).read_bytes(), mime=mime)
            elif method == "GET" and path == "/api/config":
                self.reply({"models": sim.models(), "available": sim.available(), "px4": str(sim.px4_dir)})
            elif method == "GET" and (match := re.fullmatch(r"/api/model-preview/(gz_[a-z0-9_]+)", path)):
                model = match[1]
                if model not in sim.models():
                    raise ClientError("找不到所选 PX4 机型。", 404)
                try:
                    mesh = self.server.preview.read(model[3:])
                except PreviewError as error:
                    self.log_error("%s: %s", model, error)
                    raise ClientError(str(error), 422) from error
                self.reply(mesh, mime="application/octet-stream")
            elif path == "/api/projects" and method == "GET":
                self.reply(store.list())
            elif path == "/api/projects" and method == "POST":
                body = self.read_json()
                if not isinstance(body, dict):
                    raise ClientError("项目格式无效。")
                self.reply(store.create(body.get("name")), 201)
            elif path == "/api/simulation" and method == "GET":
                self.reply(sim.status("log=1" == port_path.query))
            elif path == "/api/simulation/start" and method == "POST":
                body = self.read_json()
                if not isinstance(body, dict) or not isinstance(body.get("project"), str):
                    raise ClientError("项目格式无效。")
                self.reply(sim.start(store.get(body["project"])), 202)
            elif path == "/api/simulation/stop" and method == "POST":
                self.read_json()
                self.reply(sim.stop(), 202)
            elif match := re.fullmatch(r"/api/projects/([a-f0-9]{32})(/world\.sdf)?", path):
                project_id, download = match.groups()
                if method == "GET" and download:
                    project = store.get(project_id)
                    self.reply(sdf_bytes(project), mime="application/xml",
                               attachment=f"{world_name(project)}.sdf")
                elif method == "GET":
                    self.reply(store.get(project_id))
                elif method == "PUT" and not download:
                    self.reply(store.save(project_id, self.read_json()))
                else:
                    raise ClientError("操作不可用。", 405)
            else:
                raise ClientError("找不到页面。", 404)
        except ClientError as error:
            self.reply({"error": str(error)}, error.status)
        except (BrokenPipeError, ConnectionResetError):
            return
        except (OSError, ValueError) as error:
            self.log_error("%s", error)
            self.reply({"error": "本地文件或服务读取失败，请检查启动终端。"}, 500)


def default_px4_dir():
    if value := os.environ.get("PX4_DIR"):
        return Path(value)
    install = Path("uav_sim_env/PX4-Autopilot")
    current = Path.home() / install
    return current if current.is_dir() else Path(pwd.getpwuid(os.getuid()).pw_dir) / install


def create_server(port, data, px4_dir, headless=False, *, quiet=False):
    data = data.expanduser().resolve()
    store = ProjectStore(data / "projects")
    sim = Simulation(data / "simulations", px4_dir.expanduser().resolve(), headless)
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.store = store
    server.sim = sim
    server.preview = ModelPreview(data / "model-preview", sim.model_dir)
    server.quiet = quiet
    return server


def interrupt(_signal, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--px4-dir", type=Path, default=default_px4_dir())
    parser.add_argument("--data-dir", type=Path, default=ROOT / ".data")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--headless", action="store_true", help="run Gazebo without a GUI")
    args = parser.parse_args()
    with create_server(args.port, args.data_dir, args.px4_dir, args.headless) as server:
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"Rapid Gazebo · {url}", flush=True)
        if not args.no_browser:
            threading.Timer(0.3, webbrowser.open, (url,)).start()
        signal.signal(signal.SIGTERM, interrupt)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.sim.stop(wait=True)


if __name__ == "__main__":
    main()
