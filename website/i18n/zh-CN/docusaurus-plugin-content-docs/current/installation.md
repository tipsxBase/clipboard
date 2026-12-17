---
sidebar_position: 2
---

# 安装指南

Clipo 支持主流的桌面操作系统。请根据您的系统选择合适的安装方式。

## 下载安装包

请访问我们的 [GitHub Releases](https://github.com/tipsxBase/clipboard/releases) 页面下载最新版本的安装包。

### macOS 用户

- **下载**: 根据您的 Mac 芯片类型（Apple Silicon 或 Intel）选择对应的 `.dmg` 文件。
- **安装**: 双击 `.dmg` 文件，将应用图标拖入 `Applications` 文件夹。
- **权限**: 首次运行时，系统可能会提示需要辅助功能权限（用于监听剪贴板快捷键），请按照提示在“系统设置 -> 隐私与安全性 -> 辅助功能”中授权。

### Windows 用户

- **下载**: 选择 `.msi` 安装程序或 `.exe` 文件。
- **安装**: 双击运行安装程序，按照向导完成安装。

### Linux 用户

新的 GitHub 版本提供 macOS 和 Windows 安装包。Linux 用户可参考[开发指南](./development.md)从源码构建。

## 常见问题

### macOS: 提示“应用已损坏，无法打开”

如果您在打开应用时遇到“应用已损坏，无法打开”或“应该将它移到废纸篓”的提示，这通常是因为 macOS 对未公证应用的安全性限制。

解决方法：

1. 打开 **终端 (Terminal)** 应用。
2. 运行以下命令（请确保路径与您的安装位置一致）：
   ```bash
   sudo xattr -cr /Applications/Clipo.app
   ```
3. 输入您的系统密码（输入时不会显示）。
4. 再次尝试打开应用。

或者，您可以尝试在 Finder 中**右键点击**应用图标，选择**打开**，然后在弹出的对话框中点击**打开**。

### Windows: Microsoft Defender SmartScreen 警告

在 Windows 上，您可能会看到一个蓝色的窗口提示 **“Windows 已保护你的电脑”**。这是因为应用尚未获得高信誉证书。

安装方法：

1. 点击弹窗中的 **“更多信息” (More info)** 链接。
2. 点击底部的 **“仍要运行” (Run anyway)** 按钮。

### Windows: WebView2 启动失败

如果你遇到如下报错：

```
failed to create webview: WebView2 error: WindowsErrorError { code: HRESULT(0x80004002), ... }
```

这说明你的系统未安装 WebView2 Runtime。Edge 浏览器和 WebView2 是两个独立组件，安装 Edge 浏览器并不会自动安装 WebView2 Runtime。

**解决方法：**

1. 访问 [WebView2 官方下载页面](https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/) 并安装 WebView2 Runtime。
2. 安装完成后重启电脑，再次运行应用。
3. 如问题仍未解决，建议升级 Windows 10 到最新版本。

**如何检查是否已安装 WebView2：**

- 打开“控制面板” → “程序和功能”，查找 “Microsoft Edge WebView2 Runtime”。
- 或在命令行输入：
  ```
  reg query "HKLM\SOFTWARE\Microsoft\EdgeUpdate\Clients" /s | findstr WebView2
  ```
  有输出则已安装。

## 自动更新

macOS 和 Windows 版 Clipo 可以检查适用于当前平台的更新，并提示安装。

点击左下角「设置」下方的「检查更新」，也可以点击菜单栏或系统托盘中的版本号。手动检查没有更新时会提示「当前已是最新版本，暂无可用更新」。如果启动后已手动检查，Clipo 会跳过本次启动自动检查。悬停在「下载更新」上只显示版本提示。自动检查没有更新时不会打扰你。

1. 发现新版本后，左下角按钮变为「下载更新」。点击按钮，核对版本号并选择「确认下载」才会开始下载。取消后仍可稍后下载。
2. 下载期间可继续使用 Clipo。将鼠标悬停在进度圆环上可查看累计下载量。服务器提供文件大小时，还会显示总大小和百分比。
3. 下载和校验完成后，可选择「安装并重启」或「稍后」。关闭提示后，左下角保留「安装更新」按钮。更新包只保存在内存中，完全退出 Clipo 后需要重新下载。

出现重试图标时，悬停可查看失败的步骤。检查失败可以重新检查。下载或校验失败需要再次确认下载。安装失败可使用已校验的更新包重试安装。

0.8.0 及更早版本使用旧版弹窗，下载过程中可能一直显示 `0.0 MB`。这不一定表示下载停滞。安装包含此改进的版本并重启后，才会使用新版流程。

如果 Clipo 0.6.1 至 0.6.3 无法打开更新窗口，可以从 [GitHub Releases](https://github.com/tipsxBase/clipboard/releases) 下载适合当前系统的安装包，退出 Clipo 后覆盖安装。

### 排查更新问题

如果更新时应用退出，请记下发生时间和最后一步操作。在 macOS 上，用访达打开 `~/Library/Logs/com.dmxn.clipo/`，在 `Clipo.log` 和最多两份带日期的历史日志中搜索 `[clipo_update]`。日志时间为 UTC，可按进程号（`pid`）查看同一次启动的记录。其他日志可能含有隐私信息，请检查后只分享相关行。
