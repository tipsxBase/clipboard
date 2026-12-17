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
