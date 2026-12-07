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

1. 打开示例项目「室内练习场」，或点击「新建项目」。新项目自动生成固定在原点的 10 × 10 m 外围墙。选中外围墙后可以对称调整尺寸。
2. 选择矩形障碍物、直线墙、实体障碍物或圆柱体，在 2D 或 3D 画布拖动绘制。画圆柱体时从圆心向外拖动设定半径。右侧可编辑对象的尺寸、高度、颜色和适用的墙厚。开启「外围墙透明」可透视墙内场景，仿真碰撞仍然生效。透明屋顶默认开启，关闭后导出的世界也会移除屋顶。
3. 在 3D 视图拖动物体可移动，拖动白色尺寸控制点可调整大小。左键拖动空白处旋转，按住滚轮拖动平移，滚动滚轮缩放。
4. 在右侧选择机型。可拖动起点设置位置，或直接输入坐标和朝向。3D 中会加载所选机型的本地网格，可点击「聚焦起点模型」查看。
5. 点击「启动 Gazebo」。编辑器保存项目、生成 SDF 并启动 Gazebo 和 PX4。初始机型为 X500 3D LiDAR，起点为 `(-4, 0, 0)`。右侧也可停止仿真、导出世界文件、查看运行日志。

桌面标题栏中的「文字」可调整界面字体比例，设置会保留。三维机型读取需要 C++、pkg-config、`libsdformat14-dev` 和 `libgz-common5-graphics-dev`，也就是 Gazebo Harmonic 的开发库。软件会在首次预览时构建本地读取器。

项目会自动保存到本地，使用「已保存项目」重新打开。默认数据位于项目下的 `.data/`，其中 `projects/` 保存地图，`simulations/` 保存每次运行的 SDF 和日志。

仿真使用独立的 Gazebo Transport 分区。需要从外部桥接传感器时，请从「运行日志」首行获取 `GZ_PARTITION` 和 `GZ_IP`，在启动桥接程序的终端中设置相同值。导出的 SDF 包含可碰撞的场景几何。编辑器通过 PX4 启动参数传入机型与起点。

绘图快捷键为 `V`（选择）、`R`（矩形障碍物）、`L`（直线墙）、`B`（实体障碍物）、`C`（圆柱体）。按住空格拖动鼠标可平移画布。
