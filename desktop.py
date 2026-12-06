#!/usr/bin/env python3
"""Rapid Gazebo for the Linux desktop."""

import argparse
import json
from pathlib import Path
import signal
import sys
from threading import Thread

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GdkPixbuf, GLib, Gtk, Pango

try:
    gi.require_version("WebKit2", "4.1")
except ValueError:
    gi.require_version("WebKit2", "4.0")
from gi.repository import WebKit2

from app import ROOT, create_server, default_px4_dir

APP_ID = "io.github.rapidgazebo.Mapping"
APP_NAME = "Rapid Gazebo 仿真建图"
APP_ICON = ROOT / "assets" / "rapid-gazebo.png"


class MappingApplication(Gtk.Application):
    def __init__(self, port, data_dir, px4_dir):
        super().__init__(application_id=APP_ID)
        self.port = port
        self.data_dir = data_dir.expanduser().resolve()
        self.px4_dir = px4_dir
        self.server = None
        self.window = None
        self.view = None

    def do_activate(self):
        if self.window:
            self.window.present()
            return

        try:
            self.server = create_server(self.port, self.data_dir, self.px4_dir, quiet=True)
        except OSError as error:
            dialog = Gtk.MessageDialog(
                message_type=Gtk.MessageType.ERROR,
                buttons=Gtk.ButtonsType.CLOSE,
                text="无法打开 Rapid Gazebo",
            )
            dialog.format_secondary_text(str(error))
            dialog.run()
            dialog.destroy()
            return

        Thread(target=self.server.serve_forever, name="rapid-gazebo-engine", daemon=True).start()

        self.window = Gtk.ApplicationWindow(application=self, title=APP_NAME)
        self.window.set_default_size(1440, 900)
        self.window.set_size_request(790, 580)
        self.window.set_icon_from_file(str(APP_ICON))
        self.window.set_titlebar(self.build_titlebar())
        self.window.connect("delete-event", self.close_window)

        cache = self.data_dir / "desktop"
        profile = WebKit2.WebsiteDataManager(
            base_data_directory=str(cache / "profile"),
            base_cache_directory=str(cache / "cache"),
        )
        context = WebKit2.WebContext.new_with_website_data_manager(profile)
        context.connect("download-started", self.download_started)
        manager = WebKit2.UserContentManager()
        manager.register_script_message_handler("rapidWindow")
        manager.connect("script-message-received::rapidWindow", self.sync_titlebar)
        manager.add_style_sheet(WebKit2.UserStyleSheet.new(
            ".topbar { display: none !important; } .studio { height: 100dvh !important; }",
            WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserStyleLevel.USER,
        ))
        self.view = WebKit2.WebView(web_context=context, user_content_manager=manager)
        self.view.connect("close", lambda _view: self.window.destroy())
        self.window.add(self.view)
        self.window.show_all()
        self.view.load_uri(f"http://127.0.0.1:{self.server.server_port}/")
        self.window.present()

    def build_titlebar(self):
        style = Gtk.CssProvider()
        style.load_from_path(str(ROOT / "assets" / "desktop.css"))
        Gtk.StyleContext.add_provider_for_screen(
            Gdk.Screen.get_default(), style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
        )
        header = Gtk.HeaderBar()
        header.set_has_subtitle(False)
        header.set_custom_title(Gtk.Box())
        header.set_show_close_button(True)
        header.set_decoration_layout(":minimize,maximize,close")
        header.get_style_context().add_class("rapid-titlebar")

        brand = Gtk.Box(spacing=8)
        mark = GdkPixbuf.Pixbuf.new_from_file_at_scale(str(APP_ICON), 40, 40, True)
        brand.pack_start(Gtk.Image.new_from_pixbuf(mark), False, False, 0)
        brand_name = Gtk.Label(label="Rapid Gazebo")
        brand_name.get_style_context().add_class("rapid-brand")
        brand.pack_start(brand_name, False, False, 0)
        left = Gtk.Box(spacing=13)
        left.pack_start(brand, False, False, 0)
        divider = Gtk.Separator(orientation=Gtk.Orientation.VERTICAL, valign=Gtk.Align.CENTER)
        divider.set_size_request(1, 22)
        left.pack_start(divider, False, False, 0)

        project = Gtk.Box(spacing=7)
        folder = Gtk.Image.new_from_icon_name("folder-symbolic", Gtk.IconSize.MENU)
        project.pack_start(folder, False, False, 0)
        self.project_title = Gtk.Label(label="正在加载", max_width_chars=25, ellipsize=Pango.EllipsizeMode.END)
        project.pack_start(self.project_title, False, False, 0)
        project.get_style_context().add_class("rapid-project")
        left.pack_start(project, False, False, 0)
        header.pack_start(left)

        save_group = Gtk.Box(spacing=13)
        self.save_status = Gtk.Label(label="•  正在加载")
        self.save_status.get_style_context().add_class("rapid-status")
        save_group.pack_start(self.save_status, False, False, 0)
        self.save_button = Gtk.Button(label="保存项目", valign=Gtk.Align.CENTER, sensitive=False)
        self.save_button.set_image(Gtk.Image.new_from_icon_name("document-save-symbolic", Gtk.IconSize.MENU))
        self.save_button.set_always_show_image(True)
        self.save_button.get_style_context().add_class("rapid-save")
        self.save_button.connect("clicked", self.save_project)
        save_group.pack_start(self.save_button, False, False, 0)
        header.pack_end(save_group)
        return header

    def sync_titlebar(self, _manager, result):
        try:
            message = json.loads(result.get_js_value().to_string())
            project, label, status = message["project"], message["label"], message["status"]
            if not all(isinstance(value, str) for value in (project, label, status)):
                return
        except (KeyError, TypeError, ValueError):
            return
        self.project_title.set_text(project or "正在加载")
        self.project_title.set_tooltip_text(project)
        self.save_status.set_text(f"•  {label}")
        colors = self.save_status.get_style_context()
        for name in ("dirty", "error"):
            colors.remove_class(name)
        if status in ("dirty", "error"):
            colors.add_class(status)
        self.save_button.set_sensitive(bool(project))

    def save_project(self, _button):
        self.view.evaluate_javascript("document.getElementById('save')?.click();", -1)

    def close_window(self, _window, _event):
        self.view.try_close()
        return True

    def download_started(self, _context, download):
        download.connect("decide-destination", self.choose_destination)

    def choose_destination(self, download, suggested_filename):
        chooser = Gtk.FileChooserNative.new(
            "保存 Gazebo 世界文件",
            self.window,
            Gtk.FileChooserAction.SAVE,
            "保存",
            "取消",
        )
        chooser.set_current_name(suggested_filename)
        chooser.set_do_overwrite_confirmation(True)
        try:
            if chooser.run() == Gtk.ResponseType.ACCEPT:
                download.set_allow_overwrite(True)
                download.set_destination(chooser.get_uri())
            else:
                download.cancel()
        finally:
            chooser.destroy()
        return True

    def do_shutdown(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()
            self.server.sim.stop(wait=True)
        Gtk.Application.do_shutdown(self)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--px4-dir", type=Path, default=default_px4_dir())
    parser.add_argument("--data-dir", type=Path, default=ROOT / ".data")
    args = parser.parse_args()
    GLib.set_prgname(APP_ID)
    GLib.set_application_name(APP_NAME)
    application = MappingApplication(args.port, args.data_dir, args.px4_dir)

    def stop():
        application.quit()
        return GLib.SOURCE_REMOVE

    for sig in (signal.SIGINT, signal.SIGTERM):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, stop)
    return application.run([sys.argv[0]])


if __name__ == "__main__":
    sys.exit(main())
