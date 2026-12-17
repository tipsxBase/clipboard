---
sidebar_position: 5
---

# 开发指南

如果您是开发者，想要为本项目贡献代码或自行构建，请参考以下指南。

## 技术栈

本项目采用现代化的技术栈构建，兼顾性能与开发体验：

- **核心框架**: [Tauri v2](https://v2.tauri.app/) (Rust + Webview)
- **前端框架**: [React 19](https://react.dev/) + TypeScript
- **样式方案**: [Tailwind CSS v4](https://tailwindcss.com/)
- **UI 组件库**: [Radix UI](https://www.radix-ui.com/) + [Lucide Icons](https://lucide.dev/)
- **数据库**: SQLite (通过 `rusqlite` 驱动)

## 运行与验证

知识库支持 MilkO Markdown、源码和富文本三种模式，使用同一份 Markdown 正文。工作区插件通过宿主接口保存私有集合。

在主仓库运行 `pnpm build`、`pnpm exec vitest run --dir src --maxWorkers=2`、`node --test plugin-sdk/*.check.mjs scripts/*.test.mjs` 和 `cargo test --manifest-path src-tauri/Cargo.toml`。完整桌面验收还需要检查平台权限、插件启停和重启后的数据恢复。

## 环境准备

在开始之前，请确保您的开发环境已安装以下工具：

1.  **Rust**: 请通过 [rustup](https://rustup.rs/) 安装最新稳定版。
2.  **Node.js**: 推荐 24.18，与绘图插件构建及验收环境一致。
3.  **pnpm**: 包管理工具 (`npm install -g pnpm`)。
4.  **系统依赖**:
    - **macOS**: 需要安装 Xcode Command Line Tools (`xcode-select --install`)。
    - **Linux**: 需要安装 `libwebkit2gtk-4.0-dev`, `build-essential`, `curl`, `wget`, `libssl-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev` 等依赖。

## 快速开始

1.  **克隆仓库**

    ```bash
    git clone https://github.com/tipsxBase/clipboard.git
    cd clipboard
    ```

2.  **安装依赖**

    ```bash
    pnpm install
    ```

    桌面构建无需绘图包或独立编辑器仓库。用户通过[插件市场](./plugins.mdx)按需安装。仅验证真实编辑器时需要同级仓库的发行文件。按主仓库的 `src-tauri/plugin-releases/README.md` 准备测试文件，运行 `node scripts/prepare-views.mjs` 做只读校验。

3.  **启动开发模式**

    此命令将同时启动前端开发服务器和 Tauri 后端，并启用热重载。

    ```bash
    pnpm tauri dev
    ```

## 构建发布

构建生产环境的应用程序包：

```bash
pnpm tauri build
```

构建产物将位于 `src-tauri/target/release/bundle/` 目录下。

GitHub Release 工作流构建 macOS（Apple Silicon 和 Intel）及 Windows 安装包。三项打包任务成功后生成自动更新清单。

macOS 主应用的代码签名与公证由应用发布维护者负责。发布签名版本时，验证最终安装包的签名和公证结果，再用隔离测试数据复测插件子进程启动、沙箱限制和退出。插件开发、提交与市场上架无需 Apple 证书。插件审核、来源和摘要校验仍单独执行。

macOS 主窗口根据 AppKit 提供的原生按钮位置对齐工作台导航控件。验收时分别检查 `pnpm tauri dev` 和使用 CI SDK 构建的安装包。同一台 macOS 26 电脑上，用不同 SDK 链接的应用可能采用不同的原生按钮位置。调整窗口大小和退出全屏后也要复测。侧栏展开和收起时，分别双击工作台顶部的空白拖动区，确认窗口可以最大化和恢复。

## 目录结构

```
.
├── src/                 # 前端 Vue 源码
│   ├── components/      # UI 组件
│   ├── composables/     # 组合式函数 (Hooks)
│   ├── lib/             # 工具函数
│   └── views/           # 页面视图 (MainWindow, PopupWindow)
├── src-tauri/           # Rust 后端源码
│   ├── src/
│   │   ├── db.rs        # 数据库操作
│   │   ├── monitor.rs   # 剪贴板监听逻辑
│   │   └── ...
│   ├── tauri.conf.json  # Tauri 配置文件
│   └── Cargo.toml       # Rust 依赖配置
└── website/             # 文档网站 (Docusaurus)
```

## 贡献代码

欢迎提交 Pull Request！在提交之前，请确保：

1.  代码通过了类型检查 (`vue-tsc --noEmit`)。
2.  Rust 代码通过了编译 (`cargo check`)。
3.  保持代码风格一致。

## 运行与验证

- Rust 构建会准备对应平台的 OpenCode 可执行文件。聊天调用 OpenCode 原生接口，使用 Clipo 私有 SQLite，会话中注册 Clipo 的工具和两个内置 Skill。
- Monaco 源码模式和排版模式共用 Markdown 保存逻辑。
- 在项目根目录运行 `pnpm build`、`pnpm exec vitest run --dir src` 和 `cargo test --manifest-path src-tauri/Cargo.toml`。截图切换和系统权限需在 `pnpm tauri dev` 中复测，见[截图指南](./screenshot.md)。

## 插件开发

[插件市场与开发指南](./plugins.mdx)介绍文本 SDK、示例、打包、测试和提交审核。
