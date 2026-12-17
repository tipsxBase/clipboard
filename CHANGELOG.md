# Clipo v0.10.2

## 简体中文

- 富文本编辑器支持更长的 Markdown 文章、独立 HTML 锚点和粗体中的行内代码。超长文章优先打开源码，仍可手动切换到富文本。
- 在富文本和 MilkO 中，单击文内链接可跳到对应章节。悬停可查看网址，编辑时按住 ⌘ 或 Ctrl 单击可用默认浏览器打开网页，只读时直接单击即可。
- MilkO 代码块的行号和高亮随主题切换。目录按钮与标题对齐，滚动长文时工具栏保持可见。

## English

- Rich Editor now supports longer Markdown notes, standalone HTML anchors and inline code inside bold text. Very large notes open in Source first and can still switch to Rich Editor.
- In Rich Editor and MilkO, click an internal link to jump to a section. Hover to preview a web address. Cmd-click or Ctrl-click to open it in your default browser while editing, or click once in read-only mode.
- MilkO code block line numbers and highlighting now follow the theme. The outline button aligns with the title, and the toolbar stays visible as you scroll.

# Clipo v0.10.1

## 简体中文

- 左侧图标栏恢复使用 HTML `title` 显示名称，提示的位置和延迟由系统决定。插件更新数量、下载进度圆环和错误反馈均保留。
- 针对 macOS 上反复移入移出图标时报告的闪退，已移除图标栏的自定义原生提示。闪退根因尚未完全确认。若旧版在更新时退出，可从本页下载安装包，退出 Clipo 后覆盖安装。

## English

- The left navigation rail now uses HTML `title` text. The system controls when and where it appears. Plugin update counts, download progress rings and error messages remain available.
- We removed custom native tooltips from the rail following reports of macOS crashes when moving the pointer across icons. The root cause is still unconfirmed. If an earlier version quits during an update, download the installer from this page, quit Clipo and install over the existing app.

# Clipo v0.10.0

## 简体中文

- **设置** 现在有独立页面和可折叠的分类侧栏。切换分类时保留已编辑的内容，有改动时才显示「保存更改」和「取消」。离开前会提醒你处理未保存的偏好和未完成的同步设置。
- **检查更新** 启动后如果已手动检查，Clipo 会跳过本次启动自动检查，避免下载图标又变回检查状态。悬停只显示提示，确认后才下载。
- **故障排查** 新增更新和原生提示日志，过滤更新插件的原始响应，保留当前日志及最多两份历史日志。此前报告的 macOS 闪退原因仍在排查。如遇异常退出，请记下时间并查找 `[clipo_update]` 记录。

## English

- **Settings** now has a dedicated page with a collapsible sidebar. Edits persist across categories. Save Changes and Cancel appear when needed. Clipo warns you before leaving with unsaved preferences or unfinished sync setup.
- **Update checks** now skip the scheduled startup check if you already checked manually. The download button stays available. Hovering shows the tooltip, and downloading requires confirmation.
- **Diagnostics** now trace update steps and native tooltips without logging raw updater responses. Clipo keeps the current log and up to two previous logs. The cause of the reported macOS crash is still under investigation. If the app quits unexpectedly, note the time and look for `[clipo_update]` entries.

# Clipo v0.9.0

## 简体中文

- 知识库 Markdown 编辑器统一了组件和样式命名。新建折叠块使用 `clipo-details`，标题级别保存在 `data-clipo-toggle` 中。
- **升级提示** 旧版折叠块不会自动迁移，富文本模式无法识别旧标记。请先备份含折叠块的笔记，再在源码模式中将对应 `<details>` 标签的类名改为 `clipo-details`。若有标题级别属性，将属性名改为 `data-clipo-toggle`，保留原值。

## English

- The knowledge base Markdown editor now uses consistent component and style names. New fold blocks use `clipo-details` and store the heading level in `data-clipo-toggle`.
- **Upgrade note** Rich Editor no longer recognizes the previous fold markup. There is no automatic migration. Back up affected notes, then use Source mode to change the class on each fold’s `<details>` tag to `clipo-details`. If a heading level is present, rename its attribute to `data-clipo-toggle` and keep the value.

# Clipo v0.8.1

## 简体中文

- **应用更新**：在左下角检查更新。发现新版本后，点击并确认才开始下载。下载期间可继续使用 Clipo，圆环显示进度。下载失败可重试，校验完成后可立即安装并重启，也可稍后安装。
- **插件管理**：点击左下角的「插件」，在「已安装」「插件市场」「可用更新」之间切换。支持搜索、查看权限、导入插件包和切换本地保留版本。切换页面时下载会继续。
- **菜单提示**：左侧菜单图标的提示统一显示在右侧。修复 Excalidraw 和 Draw.io 收起侧栏后提示被画布遮挡的问题，以及 macOS 上部分提示文字被截断的问题。

## English

- **App updates** — Check for updates at the bottom left. Downloads start after confirmation and run in the background. Follow the progress ring, retry a failed download, or install a verified update now or later.
- **Plugin management** — Open **Plugins** above **Settings** to search installed plugins, browse the catalog, and find available updates. Inspect permissions, import packages, or switch to a version kept locally. Downloads continue when you switch pages.
- **Menu tooltips** — Tooltips appear to the right of each icon. They stay visible over Excalidraw and Draw.io when the sidebar is collapsed. This release also fixes clipped tooltip text on macOS.

# Clipo v0.8.0

## 简体中文

### 插件与绘图

- 在「设置 → 插件」统一管理已安装的插件。打开「插件市场」并点击「刷新官方索引」，即可查看签名校验通过的版本。安装和更新后需手动启用。
- Excalidraw 和 Draw.io 支持独立工作区、多画稿和自动保存。也可在富文本编辑器的「更多」菜单插入绘图，之后从笔记中的图片重新编辑。
- macOS 支持从本地导入第三方文本插件和工作区工具。开发者可以使用 [SDK](plugin-sdk/README.md) 打包 `.clpx`，通过宿主控件和私有存储管理多条记录。任务清单 1.1.0 是本地示例，未上架市场。

### 笔记、同步与录屏

- 在 MilkO Markdown、源码和富文本之间切换。MilkO 和富文本支持可折叠目录，源码模式使用 Monaco。改进 macOS 上的撤销、全选和段落拖动操作。
- 在设置中选择 WebDAV、兼容 S3 的服务或本地文件夹，按需启用加密同步。请妥善保存加密密码。
- 录屏时可单独选择麦克风、系统音频或同时使用两者。默认关闭音频。

### 升级提示

绘图编辑器按需下载。若之前仅使用内嵌版本，请从市场安装并重新启用。已保存的画稿保留在本机。分享绘图 PNG 时请注意，图片包含可编辑的场景数据。

第三方集合按插件 ID 和已授权内容摘要分别保存。重装相同内容并授权可恢复记录。切换版本会使用独立的数据空间。任务清单 1.0.0 的临时任务无法迁移。

## English

### Plugins and drawing

- Manage installed plugins in **Settings → Plugins**. Choose **Plugin catalog → Refresh official catalog** to check the signed index. Enable a plugin after installing or updating it.
- Excalidraw and Draw.io each have a workspace with multiple drawings and autosave. In the rich editor, open **More** to insert a drawing. Reopen the image in the note to edit it.
- On macOS, import third-party text plugins and workspace tools locally. Use the [SDK](plugin-sdk/README.md) to package `.clpx` files and manage collections with host controls and private storage. Checklist 1.1.0 is a local sample and is absent from the online catalog.

### Notes, sync and recording

- Switch between MilkO Markdown, Source and Rich Editor. MilkO and Rich Editor have collapsible outlines. Source uses Monaco. Undo, Select All and block dragging have been improved on macOS.
- Set up encrypted sync with WebDAV, S3-compatible storage or a local folder. Keep your encryption password safe.
- Record microphone audio, system audio or both. Both options start off.

### Upgrade notes

Drawing editors download on demand. If you previously used only a bundled editor, install it from the catalog and enable it again. Saved drawings stay on your device. Drawing PNGs contain editable scene data, including when shared.

Third-party collections are scoped to the plugin ID and approved content digest. Reinstall and authorize identical content to recover records. Other versions use separate storage. Temporary tasks from Checklist 1.0.0 cannot be migrated.
