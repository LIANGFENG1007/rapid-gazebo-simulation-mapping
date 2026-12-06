#!/usr/bin/env python3
"""Install the Rapid Gazebo desktop and app-menu launchers for this user."""

import os
from pathlib import Path
import pwd
import shlex
import shutil
import subprocess

from desktop import APP_ICON, APP_ID, APP_NAME, ROOT


def desktop_directory(home):
    configured = os.environ.get("XDG_CONFIG_HOME")
    paths = [home / ".config"]
    if configured:
        paths.append(Path(configured))
    for path in paths:
        dirs = path / "user-dirs.dirs"
        if not dirs.is_file():
            continue
        for line in dirs.read_text(encoding="utf-8").splitlines():
            if line.startswith("XDG_DESKTOP_DIR="):
                [value] = shlex.split(line.split("=", 1)[1])
                desk = Path(value.replace("${HOME}", str(home)).replace("$HOME", str(home)))
                if desk.is_absolute():
                    return desk
    return home / "Desktop"


def quote_exec(path):
    # The Desktop Entry string value is unescaped before the Exec arguments.
    argument = str(path).replace("%", "%%")
    argument = "".join("\\" + char if char in ('"', "`", "$", "\\") else char for char in argument)
    return '"' + argument.replace("\\", "\\\\") + '"'


def install_entry(path, text, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.tmp")
    temp.write_text(text, encoding="utf-8")
    temp.chmod(mode)
    temp.replace(path)


def main():
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    desktop = desktop_directory(home) / f"{APP_ID}.desktop"
    applications = home / ".local" / "share" / "applications" / desktop.name
    executable = f'/usr/bin/python3 {quote_exec(ROOT / "desktop.py")}'
    content = f"""[Desktop Entry]
Type=Application
Version=1.0
Name={APP_NAME}
Comment=绘制场景并启动 Gazebo 与 PX4 仿真
Exec={executable}
Icon={APP_ICON}
Terminal=false
StartupNotify=true
StartupWMClass={APP_ID}
Categories=Science;Engineering;
"""
    install_entry(desktop, content, 0o700)
    install_entry(applications, content, 0o644)

    if gio := shutil.which("gio"):
        result = subprocess.run(
            [gio, "set", str(desktop), "metadata::trusted", "true"],
            capture_output=True, text=True, check=False,
        )
        if result.returncode:
            print("桌面如提示未信任，请右键选择「允许启动」。")
    print(desktop)
    print(applications)


if __name__ == "__main__":
    main()
