---
sidebar_position: 5
---

# Development Guide

If you are a developer and want to contribute code to this project or build it yourself, please refer to the following guide.

## Tech Stack

This project is built with a modern tech stack, balancing performance and development experience:

- **Core Framework**: [Tauri v2](https://v2.tauri.app/) (Rust + Webview)
- **Frontend Framework**: [React 19](https://react.dev/) + TypeScript
- **Styling**: [Tailwind CSS v4](https://tailwindcss.com/)
- **UI Components**: [Radix UI](https://www.radix-ui.com/) + [Lucide Icons](https://lucide.dev/)
- **Database**: SQLite (via `rusqlite` driver)

## Runtime and verification

- Clipo bundles OpenCode using the platform-specific executable prepared by the Rust build. Conversations use OpenCode's native API and a private local session database. Clipo registers its own tools and runs its two local skills in the Clipo session.
- The knowledge editor supports both the rich layout and Monaco source mode. They share Markdown persistence.
- Run `pnpm build`, `pnpm exec vitest run --dir src`, and `cargo test --manifest-path src-tauri/Cargo.toml` from the repository root. Use `pnpm tauri dev` for native behaviors such as screenshot capture, window focus, and clipboard permissions. See the [desktop capture checks](./screenshot.md#implementation-and-verification).

## Prerequisites

Before starting, please ensure your development environment has the following tools installed:

1.  **Rust**: Please install the latest stable version via [rustup](https://rustup.rs/).
2.  **Node.js**: Recommended v20 or higher.
3.  **pnpm**: Package manager (`npm install -g pnpm`).
4.  **System Dependencies**:
    - **macOS**: Requires Xcode Command Line Tools (`xcode-select --install`).
    - **Linux**: Requires `libwebkit2gtk-4.0-dev`, `build-essential`, `curl`, `wget`, `libssl-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, etc.

## Quick Start

1.  **Clone Repository**

    ```bash
    git clone https://github.com/tipsxBase/clipboard.git
    cd clipboard
    ```

2.  **Install Dependencies**

    ```bash
    pnpm install
    ```

3.  **Start Development Mode**

    This command will start both the frontend development server and the Tauri backend, with hot reload enabled.

    ```bash
    pnpm tauri dev
    ```

## Build & Release

Build the production application bundle:

```bash
pnpm tauri build
```

The build artifacts will be located in the `src-tauri/target/release/bundle/` directory.

The GitHub Release workflow builds installers for macOS (Apple Silicon and Intel) and Windows. It generates the update manifest after all three builds succeed.

On macOS, the workspace aligns its navigation controls with the native window buttons using AppKit geometry. Check this alignment in both `pnpm tauri dev` and a release built with the CI SDK. On macOS 26, different linked SDKs can produce different native button positions. Repeat the check after resizing and leaving fullscreen. Double-click the empty drag area in the workspace header to check maximize and restore, with the sidebar both expanded and collapsed.

## Directory Structure

```
.
├── src/                 # Frontend React source code
│   ├── components/      # UI Components
│   ├── composables/     # Composables (Hooks)
│   ├── lib/             # Utility functions
│   └── views/           # Page Views (MainWindow, PopupWindow)
├── src-tauri/           # Rust Backend source code
│   ├── src/
│   │   ├── db.rs        # Database operations
│   │   ├── monitor.rs   # Clipboard monitoring logic
│   │   └── ...
│   ├── tauri.conf.json  # Tauri configuration
│   └── Cargo.toml       # Rust dependencies
└── website/             # Documentation Website (Docusaurus)
```

## Contributing

Pull Requests are welcome! Before submitting, please ensure:

1.  Code passes type check (`vue-tsc --noEmit`).
2.  Rust code passes compilation (`cargo check`).
3.  Keep code style consistent.
