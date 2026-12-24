# 红果短剧 Linux AppImage 测试版 0.2.197

- 修复设置页和账号页使用遥控器操作时，部分内容难以滚动查看、已可见按钮仍使页面跳动的问题。
- 改进 Android 和桌面版的手动账号同步反馈，显示请求、等待与同步状态，避免重复提交并保留按钮焦点。
- 统一设置及各页面文字操作按钮的圆角，聚焦前后保持一致。
- 优化仅显示图标时的侧栏宽度与顶部标识大小，为内容区留出更多空间。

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
