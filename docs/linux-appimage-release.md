# 红果短剧 Linux AppImage 测试版 0.2.199

- 优化剧集卡片标题、信息和观看进度的可读性，精简播放结束推荐区的重复标题。
- 将榜单筛选整合到统一入口，选集新增每 20 集的范围切换和定位当前集入口。
- 设置页按功能分组，减少遥控器操作时的滚动与查找。
- 追更更新提醒取消冗余的“详情”按钮，整行可直接操作；观看历史筛选与收藏页统一样式。
- 为各页面主要文字操作按钮添加统一的 SVG 图标（设置页保留现有样式）。

发布检查使用容器、Xvfb、软件图形和软件解码，不能替代用户机器上的安装、硬件解码、显示器或扬声器验证。

AppImage 依赖系统提供 WebKitGTK 4.1、GTK 3、GStreamer 及 HEVC/AAC 解码插件。推荐在 Ubuntu 24.04 或 Debian 12 使用；其他发行版和桌面环境尚未验证。安装所需运行库：

```sh
sudo apt-get install libwebkit2gtk-4.1-0 gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-pulseaudio fonts-noto-cjk
```

下载 `hongguo-desktop-VERSION-x86_64.AppImage`，赋予执行权限后运行。没有 FUSE 时使用解包运行模式：

```sh
chmod +x hongguo-desktop-VERSION-x86_64.AppImage
./hongguo-desktop-VERSION-x86_64.AppImage --appimage-extract-and-run
```

Linux 当前不提供应用内更新。下载新版本后退出应用并替换 AppImage；账号和本地记录保存在用户数据目录。桌面版鼠标焦点高亮使用与 macOS、Windows 相同的共享 UI 实现，Linux 实体桌面仍待用户验证。
