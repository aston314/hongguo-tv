# 红果短剧 Linux AppImage 测试版 0.2.186

- 修复同剧切集时播放器重复初始化的问题，减少切集等待和重复解码尝试。
- 优化 HEVC 软解回退记忆，减少同一编码档重复触发硬解失败。
- webOS 预取下一集遇到临时网关错误时，在限定窗口内自动重试。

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
