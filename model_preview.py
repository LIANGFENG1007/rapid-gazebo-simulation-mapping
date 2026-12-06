"""Convert local Gazebo model visuals into a mesh for the editor."""

from functools import lru_cache
from hashlib import sha256
from pathlib import Path
import shlex
import shutil
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock


SOURCE = Path(__file__).resolve().parent / "tools" / "model_preview.cc"


class PreviewError(RuntimeError):
    pass


class ModelPreview:
    def __init__(self, directory, models):
        self.directory = directory
        self.models = models
        self.build_lock = Lock()

    def executable(self):
        version = sha256(SOURCE.read_bytes()).hexdigest()[:12]
        binary = self.directory / f"model-preview-{version}"
        with self.build_lock:
            if binary.is_file():
                return binary
            if not shutil.which("c++") or not shutil.which("pkg-config"):
                raise PreviewError("找不到 C++ 编译器或 pkg-config，无法读取三维机型。")
            try:
                flags = subprocess.check_output(
                    ["pkg-config", "--cflags", "--libs", "sdformat14", "gz-common5-graphics"],
                    text=True, stderr=subprocess.PIPE, timeout=5,
                )
            except (subprocess.SubprocessError, OSError) as error:
                raise PreviewError("缺少 Gazebo Harmonic 的模型开发库。") from error

            self.directory.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(dir=self.directory) as directory:
                working = Path(directory) / "model-preview"
                try:
                    subprocess.run(
                        ["c++", "-O2", str(SOURCE), "-o", str(working), *shlex.split(flags)],
                        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=60,
                    )
                except (subprocess.SubprocessError, OSError) as error:
                    raise PreviewError("无法构建 Gazebo 模型读取器。") from error
                working.replace(binary)
        return binary

    @lru_cache(maxsize=2)
    def read(self, name):
        model = self.models / name / "model.sdf"
        if not model.is_file():
            raise PreviewError("找不到所选机型的本地模型文件。")
        binary = self.executable()
        with TemporaryDirectory(dir=self.directory) as directory:
            output = Path(directory) / "preview.mesh"
            try:
                subprocess.run(
                    [str(binary), str(self.models), str(model), str(output)],
                    check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=25,
                )
                return output.read_bytes()
            except (subprocess.SubprocessError, OSError) as error:
                raise PreviewError("无法读取所选机型的三维网格。") from error
