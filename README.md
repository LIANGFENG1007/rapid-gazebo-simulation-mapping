# Rapid Gazebo Simulation Mapping

在本机绘制可运行的 Gazebo 场景，选择 PX4 机型并布置起点，再从编辑器启动仿真。所有长度以米计，画布采用 Gazebo 的 ENU 坐标，X 向右，Y 向上。

## 安装并打开桌面软件

需要 Linux、Python 3.10+、GTK 3 和 WebKitGTK。Ubuntu 22.04 上缺少桌面运行库时，可安装 `python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.0`。软件在独立窗口运行。

```bash
/usr/bin/python3 install_desktop.py
```

双击桌面上的「Rapid Gazebo 仿真建图」，也可从应用菜单打开。终端启动命令为 `/usr/bin/python3 desktop.py`。

启动仿真需要 Gazebo Harmonic（Gazebo Sim 8）和已构建的 PX4 SITL。软件默认查找 `~/uav_sim_env/PX4-Autopilot`，也可以通过环境变量 `PX4_DIR` 或参数指定。

```bash
/usr/bin/python3 desktop.py --px4-dir /path/to/PX4-Autopilot
```

如果 PX4 尚未构建，可在 PX4 仓库里先执行 `make px4_sitl`。模型列表来自该构建里的 Gazebo 机型和对应模型文件。

## 编辑与仿真

1. 打开示例项目「室内练习场」，或点击「新建项目」创建空白场景。
2. 在 2D 画布选择矩形围墙、直线墙或实体障碍物，按下并拖动鼠标绘制。选择已有对象后可拖动移动，矩形角点可拖动改尺寸。右侧可设置墙厚、墙高、尺寸和颜色。
3. 点击「3D 预览」，拖动旋转，滚轮缩放。切回 2D 可继续编辑。
4. 在右侧选择机型。拖动画布中的橙色标记调整模型起点，或直接输入 X、Y、离地高度和朝向。
5. 点击「启动 Gazebo」。编辑器保存项目、生成 SDF 并启动 Gazebo 和 PX4。初始机型为 X500 3D LiDAR，起点为 `(-4, 0, 0)`。右侧也可停止仿真、导出世界文件、查看运行日志。

项目会自动保存到本地，使用「已保存项目」重新打开。默认数据位于项目下的 `.data/`，其中 `projects/` 保存地图，`simulations/` 保存每次运行的 SDF 和日志。

仿真使用独立的 Gazebo Transport 分区。需要从外部桥接传感器时，请从「运行日志」首行获取 `GZ_PARTITION` 和 `GZ_IP`，在启动桥接程序的终端中设置相同值。导出的 SDF 包含可碰撞的场景几何。编辑器通过 PX4 启动参数传入机型与起点。

绘图快捷键为 `V`（选择）、`R`（矩形围墙）、`L`（直线墙）、`B`（实体障碍物）。按住空格拖动鼠标可平移画布。
