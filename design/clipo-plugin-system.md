# Clipo 完整插件系统设计

2026-12-16 · 方案 B · macOS 开放独立文本包和本地第三方工作区视图，绘图仅接受宿主明确校验的官方版本

[当前开发契约](#当前开发契约) · [产品体验](#产品体验) · [运行架构](#运行架构) · [开发契约](#开发契约) · [数据与权限](#数据与权限) · [工作区和编辑器](#工作区和编辑器) · [交付与验收](#交付与验收)

专项设计：[P3 工作区与 UI 扩展](clipo-plugin-workspace-p3.md)（[P3.0 独立原型](clipo-plugin-workspace-p3.md#p30-原型记录)已完成 macOS 基础联调，[P3.1 工作区外壳](clipo-plugin-workspace-p3.md#当前实现)已接入主窗口，P3.2 接入画板，P3.3–P3.4 接入一级导航和集合服务，P3.5 接入独立 Excalidraw，P3.6 接入 Draw.io，P3.7 接入两种编辑器的笔记绘图）

## 首批迁移记录

[静态命令注册表](../src/features/plugins/textCommands.ts)只接受随应用编译的可信模块。[快捷操作适配器](../src/hooks/useQuickActions.ts)在列表和预览中按原有位置合并命令。点击时转换函数只接收文本，宿主负责复制及反馈。现有记录的可用范围与原操作一致。注册时拒绝重复插件和重复插件命令 ID。

| 随包插件 | 迁移的原命令 | 行为 |
| --- | --- | --- |
| [大小写](../src/features/plugins/bundled/letterCase.ts) | text.copyUpper、text.copyLower | 复制转换后的文本 |
| [Markdown](../src/features/plugins/bundled/markdown.ts) | text.wrapCodeBlock、code.wrapCodeBlock、url.copyMarkdownLink | 从文本或代码复制围栏代码块，将网址复制为链接 |

这些模块仍在主窗口信任域内，随应用更新，无独立启停或第三方加载入口。当前原生复制命令仍然直接复制。JSON Format 和每日笔记使用独立运行时及确认预览。迁移到该运行时前需验证敏感记录处理和原有复制交互。原地去空白、文件路径、OCR 和外部应用调用仍由核心处理。

本地 OpenSpec 变更 establish-plugin-foundation 覆盖本次迁移和后续进程验证，add-local-plugin-lifecycle 依赖前者的隔离验收。P2 对应 add-knowledge-editor-plugins。三项变更位于仓库忽略的 openspec/changes 下。

## 当前开发契约

### P4 独立分发

- [开发教程和市场](../website/i18n/zh-CN/docusaurus-plugin-content-docs/current/plugins.mdx)、[SDK 与审核流程](../plugin-sdk/README.md)和[客户端](../src/features/plugins/LocalPlugins.tsx)共用[内置示例](../website/static/plugins/index.json)。用户点击「刷新官方索引」后从[独立市场仓库](https://github.com/tipsxBase/clipo-plugins)读取最新目录。统一目录收录行数统计 1.0.0、 Excalidraw 1.4.1 和 Draw.io 1.1.1。主应用与官网仍需独立发布。
- [本地宿主](../src-tauri/src/plugins/local.rs)按用途分别接受文本权限 selectedText、临时视图权限 workspace.view 或集合视图权限 workspace.view 和 storage.private。文件位于 `~/.clipo/plugins/<id>/<version>/main.js`。每个 ID 以 current.json 保存 activeVersion、enabled 和 approvedDigest。安装、更新、回退均须重新启用。相同版本拒绝覆盖。卸载移除安装记录和各版本的 main.js。禁止官方前缀、路径穿越和链接目录。启动时只读取清单和摘要。仅 main 视图可使用 local_plugins，单个请求包含可选的 action 对象，返回本地插件列表。plugin_preview 可选传入 local 对象，内含 id 和 digest。宿主在执行、交付、复制前均复核授权和原始记录。
- macOS 脚本子进程在读入请求前执行[系统沙箱策略](../src-tauri/src/plugins/isolation.rs)，失败直接退出。文件、监听和启动进程拒绝探针已验证。系统沙箱初始化接口有系统升级兼容风险。Windows、Linux 未开放外部文本插件。macOS 主应用的签名、公证和发行包复测见[主应用发布指南](../website/i18n/zh-CN/docusaurus-plugin-content-docs/current/development.md#构建发布)。插件作者无需提供 Apple 证书。
- [独立绘图包](../src-tauri/src/plugins/view_package.rs)支持 macOS 与 Windows 按需下载和手动导入 `.clpx` 和旧版 `.clipoview`。主应用不包含任何版本的编辑器，启动时不下载。已校验的独立安装可离线使用。具体边界见 [P3 绘图设计](clipo-plugin-workspace-p3.md)。
- 绘图 SDK、Excalidraw 和 Draw.io 分别独立构建。[发行与验收说明](../src-tauri/plugin-releases/README.md)列出可选测试文件。Cargo 无需准备绘图包。宿主保留固定身份、版本、包与安装记录摘要、CSP 哈希及约 211 KiB 的 Draw.io 静态资源索引。第三方视图使用宿主控件，不能加载 HTML。

#### 插件管理

左下角设置上方的「插件」打开独立页面 `/plugins`，共用工作区的侧栏、收起按钮和历史导航。「已安装」是默认页，按安装状态统一展示内置、文件导入和市场下载的插件。启用与停用的条目均可搜索，未安装的条目不出现。卸载后立即移出列表。按名称和完整标识筛选时，空列表与无匹配结果分别提示。安装及官方包缺失修复位于「插件市场」。右上角提供统一的导入入口和手动刷新按钮。切换页面清空搜索，不触发网络请求。首次主动刷新通过后显示下载操作。插件侧栏底部保留投稿指南，索引验签在后台完成。刷新失败时显示提示并保留上次有效列表。重启时会在本地重新验签并恢复列表。

「可用更新」与导航角标共用最近验签通过的索引和当前安装状态，仅列出版本更高的兼容条目。缺包走市场修复。绘图插件与文本插件分别通过 `download_plugin_view`、`download_text_plugin` 的进度通道上报已接收字节占包大小的百分比，100% 后继续校验。切换页面不会取消下载。「已安装」和「可用更新」可切换本地保留版本，切换后需重新授权。点击卡片查看版本、发布者和权限，无法与目录摘要匹配的本地包不借用同名发布者身份。

#### CLPX 统一安装包

[SDK 规范](../plugin-sdk/README.md#clpx-local-package-contract)定义标准 ZIP32 / Deflate 格式。根目录使用现有字段的单行 manifest.json，入口为 main.js 或 index.html，视图可含 assets/ 下的具名文件。单个包与解压总量分别限制为 128 MiB，最多 4,096 个普通文件。脚本恢复清单注释后的总量限 256 KiB。官方身份不会因压缩方式变化获得额外权限。

主视图调用 `import_plugin_package`，由宿主打开原生选择器，取消返回 null。成功返回 text、standalone、clipo.canvas 或 clipo.drawio，客户端刷新对应安装状态并进入「已安装」。不接收前端传入的任意文件路径。[读取器](../src-tauri/src/plugins/archive.rs)限制文件、路径和大小，核对目录、CRC 与实际内容，拒绝不支持的清单与双入口。全程不按归档路径解压到磁盘。文本沿用受限 JS 安装，绘图沿用原包校验与停用后切换机制。旧格式入口继续兼容。首批三个包已通过签名索引发布，旧在线目录仅供兼容。

#### 第三方独立工作区视图

macOS 本地导入使用[开发 SDK](../plugin-sdk/README.md#standalone-workspace-views)和[任务清单示例](../plugin-sdk/checklist.ts)。包仅含 manifest.json 和 main.js。`contributes.view.type` 为 `standalone` 时只允许 `workspace.view`，为 `collection` 时按顺序声明 `workspace.view`、`storage.private`。可选 activity 在启用后注册一级菜单，省略则从「插件 → 已安装」打开。沿用四种宿主图标。第三方脚本禁止 clipo.*、HTML、混用文本权限和额外能力。旧 JS 和线上脚本入口只接受 selectedText。市场签名策略和官方绘图安装保持不变。

- [安装记录](../src-tauri/src/plugins/local.rs)沿用 current.json。local_plugins 列表给视图条目返回 contributes。宿主分别核对视图和文本授权。默认停用，更新或切换版本需要重新启用。启用只注册入口，用户打开后才会执行。
- 仅 main 可调用 [plugin_view_event](../src-tauri/src/plugins/standalone.rs)，请求包含 id、digest 和 event。临时视图首次 state 和 action 为 null，values 为空。后续提交上一轮状态、操作键及当前表单字符串。每次在独立 QuickJS 子进程运行，输出仅为 state 和 blocks。执行前后校验当前包、用途及授权。停用、安装替换、卸载或更新中的旧调用会被取消，重新启用同一摘要也不能接收旧响应。
- [工作区组件](../src/features/workspace/StandaloneView.tsx)使用宿主渲染标题、纯文本、列表、输入框、按钮和勾选框。Rust 检查结构、大小、交互键和组件类型。最多 128 个组件、16 个输入框，状态限 64 KiB，请求与响应各限 256 KiB。输入在提交前留在表单，失败保留旧结果可重试。无剪贴板、网络或笔记权限。切换模块保留输入，关页销毁临时状态并丢弃迟到响应。独立工具间不共享会话。
- 集合由[宿主适配器](../src/features/workspace/scriptSession.ts)接入通用侧栏。首次打开空集合自动创建默认记录，否则打开最近修改的记录。仅 main 可调用 [plugin_view_collection](../src-tauri/src/plugins/standalone/records.rs)，提交 `id`、`digest`、`request`。支持 `list`（搜索、排序、分页）、`get`、`create`（初始值限定为字符串 `"null"`）、`rename`、`duplicate`、`delete`，拒绝直接 `update`。已有记录的变更须匹配 revision。
- 集合调用 `plugin_view_event` 时附带 `record.key`，动作提交还须携带 `record.revision`。客户端 event.state 必须为 null，Rust 从数据库读取状态。脚本只收到当前记录 JSON、动作和表单值。渲染请求不写入，动作返回后复核授权、控件、状态及版本，在事务中保存 state 并给主视图返回最新 record 摘要。失败保留原界面和输入。冲突时重新加载，禁止自动覆盖。
- 本地集合使用 `local/<id>/<已授权内容摘要>` 命名空间，复用 plugin_private 加密保存名称和内容，每个空间配额 20 MiB。停用、卸载保留记录。相同内容重新安装并授权后可恢复，不同版本隔离。任务清单 1.1.0 只保存添加、勾选和清除后的任务数组，不保存输入框草稿。1.0.0 的临时任务不能跨版本恢复。
- 运行 `node --test plugin-sdk/workspace.check.mjs`、`node plugin-sdk/build-checklist.mjs` 检查并重建示例。桌面用例见[真实沙箱测试](../src-tauri/tests/plugin_host.rs)和[工作区测试](../src/features/workspace/WorkspacePage.test.tsx)。暂未开放线上投稿、任意第三方页面或其他平台。

**任务清单 1.1.0 桌面验收（2026-12-17）**  macOS 隔离开发版通过两次完整进程重启验证。首次退出前在两张清单中保存三项任务并留下一段未提交输入。重启后打开插件，最近修改的清单优先显示，草稿为空，任务与勾选状态保留。只修改第二张清单并再次退出，重启后该更改仍在，第一张清单未变化。测试使用主窗口自动化和真实沙箱，文件选择器固定指向示例包。未覆盖发行包、原生文件选择器或异常断电。

#### 官方绘图版本切换

`editor_release` 提供当前版本、状态和可回退目标。绘图的 `plugin_status` 使用同一校验。无记录返回 `available`。有效记录指向缺失或损坏的文件时返回 `missing`，不显示已启用入口，不允许访问集合或打开新会话。用户可在「插件市场」点击「刷新官方索引」后下载安装，或点击「导入插件包」。修复时先撤销原授权，避免恢复文件意外复用旧授权。

`import_plugin_view` 接受指定插件的原版或兼容更新。设置页提供本地校验通过、低于当前版本的最高版本作为回退目标，`rollback_plugin_view` 提交前再次校验。无本地旧包可手动导入旧文件。旧版不在线分发。切换有效安装须先停用且无活动视图，成功后重新启用。复用原安装记录的 `package` 和原加密表，不新增版本字段。版本和固定摘要见[宿主发行清单](../src-tauri/src/plugins/package.rs)。

#### 统一签名索引、下载与审核

用户主动刷新时，[宿主](../src-tauri/src/plugins/market.rs)与[官网](../website/src/components/PluginCatalog.tsx)请求同一份 [packages.json](https://raw.githubusercontent.com/tipsxBase/clipo-plugins/main/registry/packages.json)。首批序号 1 包含行数统计 1.0.0、Excalidraw 1.4.1、Draw.io 1.1.1。旧 index.json、views.json 与旧文件仅供旧客户端，验签失败保留原列表，不请求旧源。首用无缓存时保留内置示例。

- [Rust 验签](../src-tauri/src/plugins/signed.rs)和[官网 WebCrypto 验签](../plugin-sdk/signed.ts)分别固定相同的 Ed25519 公钥。按[发布规范](https://github.com/tipsxBase/clipo-plugins/blob/main/CLPX.md)验证 UTF-8 协议标识行、十进制 sequence 和原始 payload 字符串，行间使用 LF，再校验条目。市场签名表示维护者审核，不证明作者身份，也不替用户启用插件。提交源码仍走[投稿流程](https://github.com/tipsxBase/clipo-plugins/blob/main/CONTRIBUTING.md)。
- 主视图调用 `plugin_market(cached)`。true 仅恢复本地缓存，false 主动刷新，返回条目列表或无缓存。索引限 256 KiB、15 秒。应用资料目录 `plugin-catalog.json` 原子保存最新签名信封及记住下架版本所需的历史信封。拒绝序号倒退、同序号异文、版本回退及同版替换。官网仅在当前页面记忆历史。缓存被删除或整体恢复成历史副本时，无法证明曾看到更高序号。下架会移除可下载项，已安装版本继续由用户管理。
- 安装时由 macOS 主视图调用 `download_text_plugin(id, version)`，或由 macOS、Windows 主视图调用 `download_plugin_view(plugin, version, progress)`。宿主从已验签条目构造 [view-packages](https://github.com/tipsxBase/clipo-plugins/tree/view-packages) 下的版本化文件名，拒绝重定向与非 200 响应。下载限 240 秒，文本包最多 512 KiB，绘图包最多 128 MiB。两端检查 size 和 sha256。宿主还会验证解压后的清单、权限和 contentSha256，绘图额外核验 scriptHash 和 recordHash。提交时重查当前索引、安装状态和活动会话，冲突则终止。
- 绘图版本目录保存 `release.json` 签名凭据。原四版仍可凭宿主校验值离线导入。后续版本可通过同一官方身份、原权限及兼容资源结构的签名条目获得信任，离线重开须通过凭据和完整文件复核。手动导入这些新版本时须已有匹配的签名索引。变更接口、权限、资源布局或公钥仍须审定和升级宿主。独立文本包仅支持 selectedText。安装、更新、修复和回退均需重新启用。
- 在 src-tauri 目录运行 `cargo test --locked --lib signed_market_end_to_end -- --ignored` 匿名复核公开包并在临时资料目录测试安装和回退。前置条件见[发行指南](../src-tauri/plugin-releases/README.md)。

### P0 到 P3 的随包契约

以下旧入口继续工作。后文未列入当前实现的部分为长期设计。

### 开发与打包

- [预览版 TypeScript API](../src/features/plugins/textApi.ts) 定义同步转换函数 TextTransform、静态清单 TextPluginManifest 和打包函数 packageTextPlugin。输入为单条文本或日期，输出必须是原始字符串。入口为独立的 JS 函数表达式，不能依赖外部模块或闭包。异步返回值与对象会被拒绝。
- [JSON Format 源文件](../src-tauri/src/plugins/json-format.js) 是可从本地安装的完整样例。首行是双斜杠、一个空格和单行 JSON。清单依次包含 id、name、version、apiVersion 和 permissions。JSON Format 分别为 clipo.json-format、JSON Format、1.0.0、1 和只含 selectedText 的数组。正文使用 LF 换行，保留文件末尾换行。
- 调用 packageTextPlugin(manifest, expression) 可生成单文件内容。参见[字节一致性测试](../src/features/plugins/textCommands.test.ts)。宿主对照应用内嵌字节进行校验，修改代码、清单、换行或 BOM 都会导致拒绝。新的非官方文本包使用上面的 P4 独立入口。清单匹配或计算摘要本身不授予信任。
- [安装记录](../src-tauri/src/plugins/package.rs) 位于 StoragePaths 根目录下的 json-format.plugin.json、daily.plugin.json、canvas.plugin.json 和 drawio.plugin.json。旧 selection.plugin.json 保留在磁盘上，当前宿主不读取或执行。临时文件写完并同步后原子落盘。默认停用。插件页统一使用「安装」「启用」「停用」「卸载」，权限范围在各插件说明中展示。点击「启用」即授权，创建每日笔记仍须逐次确认。启用后记录 enabled 及 approvedDigest（包的 SHA-256）。停用清除授权，卸载移除记录。启动时重新验证包和摘要，错误摘要视为停用，未知或损坏的包标为失效。拒绝覆盖已安装的包。

[Draw.io](clipo-plugin-workspace-p3.md#p36-drawio) 使用 clipo.drawio 1.1.0 或 1.1.1，声明 workspace.view、storage.private 和 editor.drawing。其清单、页面和固定发行包摘要一并参与授权，插件标识仅在创建会话时由主视图选择。其后宿主按会话解析存储空间。

集合视图的列表由宿主渲染为独立侧栏，与知识库共用折叠按钮、拖动分隔线和宽度偏好。插件子视图仅占右侧内容区。普通独立视图不显示集合侧栏。

[画板](../src-tauri/plugin-releases/README.md)使用相同清单字段，首行是 HTML 注释。clipo.canvas 1.4.0 和 1.4.1 通过 contributes 声明 Excalidraw 活动和 collection 视图，权限为 workspace.view、storage.private 和 editor.drawing，安装仅接受与宿主锁定内容完全匹配的官方包，授权绑定页面模板与完整资源页的 SHA-256 摘要。前端通过可信适配器注册视图，工作区不接收剪贴板或笔记正文。详见[集合接口](clipo-plugin-workspace-p3.md#一级导航和集合服务)。

### 受限扩展与阶段归属

P3.7 的[笔记绘图接口](../src-tauri/src/plugins/ui/drawing.rs)仅开放给上述两个官方编辑器，版本切换后须重新启用授权。

| 调用方 | 命令 | 返回与限制 |
| --- | --- | --- |
| 主视图 | `drawing_list(plugin)` | 已授权集合的画稿摘要，供用户选取副本 |
| 主视图 | `drawing_open(id, source)` | new 指定插件，copy 指定插件和 key，image 指定本地图片 src。宿主从图片恢复插件身份，返回命名空间 |
| 绘图子视图 | `drawing_seed()` | 仅当前场景或空值，不能读取工作区私有数据 |
| 绘图子视图 | `drawing_render(nonce, scene, preview)` | 仅匹配本会话待处理的一次请求，失败传空值 |
| 主视图 | `drawing_finish(id)` | 限时 15 秒等待回执，校验后复核授权并写新 PNG，返回路径。宿主校验目标后只改草稿 |

P2 交付创建提案机制和编辑器选区适配器。每日笔记归入 P3，当前开发版保留已有的分组菜单原型，待统一菜单注册与回收接入。

| 包与入口 | 授权 | 传入 JS | 宿主行为 |
| --- | --- | --- | --- |
| [每日笔记](../src-tauri/src/plugins/daily.js) · 分组菜单 | knowledge.proposeCreate | 本地 YYYY-MM-DD 日期 | 展示目标分组、标题和正文，确认后创建。模板采用日期一级标题加两个换行，避免未编辑任务列表触发保真拦截 |

JSON Format 和每日笔记使用同一安装流程和各自独立的启用与摘要记录。错误包、未启用状态、撤权、主窗口关闭和过期会话均不能提交。当前 SDK 的作用是声明单输入转换，表中的权限由宿主限定，JS 不持有数据库或编辑器接口。

[工作区宿主](../src-tauri/src/plugins/workspace.rs)在 Rust 内生成随机确认令牌，前端只关联请求号。新工作区请求替换旧请求。每日提案确认时在[同一事务](../src-tauri/src/db/plugin_notes.rs)核验分组 ID 和名称、写入正文及索引、写入 plugin_note_receipts。相同令牌重试返回同一条目 ID，新的提案可同名。防重记录只有令牌、笔记 ID 和创建时间，新创建时清理超过一天的记录。重启后不恢复未确认提案。成功后刷新知识库，已有脏草稿时不切换文章。

选区大小写转换仅作为测试样例保留，不随应用提供。当前没有选区操作入口。以下为预留能力。

[编辑适配器](../src/features/plugins/selection.ts)将富文本限定为单段或标题中的一个无标记文本范围，比较原文档和原生选区。源码模式复核 Monaco 模型版本、实例与单选区。输入法组合、图片粘贴、保存中、只读和源码候选冲突时限制操作。替换沿用原生撤销栈与 Markdown 保存检查。

### 主窗口与宿主

[宿主命令](../src-tauri/src/plugins/mod.rs)由主视图调用。下表只有 private_storage 允许已授权的画板子视图调用，该命令拒绝宿主视图。

| 命令 | 输入 | 结果与约束 |
| --- | --- | --- |
| plugin_status | plugin 可选，默认 json，支持 daily 和 canvas | available、disabled、enabled、invalid 四种状态 |
| plugin_change | plugin、action 和可选的 local 文件内容 | install、enable、disable、uninstall 成功后返回状态，撤销旧会话 |
| plugin_preview | id、text、token | 分发前核对普通文本与数据库内容，只给 JS 传文本。返回前复核，结果按纯文本渲染 |
| plugin_cancel | token | 取消匹配的调用，关闭主窗口时也清理会话 |
| plugin_confirm | token | 再次校验原记录、启用状态与有效期，消费一次后走宿主复制命令。拒绝前端自行指定结果 |
| plugin_contributions | plugin | 已授权且本地文件校验通过的官方视图声明 |
| collection_request | id、request | 主视图向当前集合会话请求列表、单条、创建、更新、复制、改名或删除 |
| collection_select | id、key | 先保存再打开，null 恢复最近记录或空白编辑器 |
| private_storage | request 包含 op 和对应字段，限定已授权的当前画板子视图 | latest 取最近键、list 取摘要、get 取内容、put 和 delete 校验版本，参见[私有存储](clipo-plugin-workspace-p3.md#多画稿与私有存储) |
| board_open | id、plugin（canvas 或 drawio） | 仅主视图，每个编辑器最多一个会话，分别校验授权后等待就绪 |
| board_layout | id、sequence、bounds | 仅处理更新的序号，空矩形参数 null 隐藏视图 |
| board_flush | id | 请求画板提交当前场景，以本次随机标识匹配响应。失败或超时保留标签 |
| board_close | id | 作废指定实例并回收原生视图 |
| workspace_preview | request、target（daily 的分组 ID 和名称） | 仅返回令牌、可选标题及预览正文 |
| workspace_cancel | request | 取消匹配请求，丢弃迟到结果 |
| workspace_confirm | token | 只接受有效令牌。创建返回笔记 ID |

剪贴板与工作区各保留一个活动调用。子进程按顺序启动，排队请求在启动前复核取消状态。迟到结果按实例身份丢弃。预览有效期从发起起算 120 秒。确认与撤权串行执行，撤权不会撤回已完成的复制。

### 运行和验收

[运行时](../src-tauri/src/plugins/runtime.rs)复用主程序及已批准的 --clipo-plugin-host 参数，进入子进程时跳过应用初始化。每次调用启动一个新进程，清空继承环境。私有管道采用四字节大端长度和 UTF-8 JSON，协议版本 1，每进程一问一答，单帧不超过 4 MiB。输入和源码各不超过 256 KiB，输出不超过 512 KiB。QuickJS 堆上限 16 MiB，栈上限 512 KiB，750 ms 后触发中断检查，父进程 3 秒后强制终止并回收。未注入系统接口。以上限制不提供操作系统级沙箱保证。

| 验收项 | 如何复查 | 结果 |
| --- | --- | --- |
| [安装与数据库会话](../src-tauri/src/plugins/tests.rs) | src-tauri 下运行 cargo test --lib plugins:: | macOS 通过，覆盖授权摘要、安装失败保留、敏感和过期数据、撤权、取消、单次确认 |
| [真实子进程](../src-tauri/tests/plugin_host.rs) | src-tauri 下运行 cargo test --test plugin_host | macOS 通过，覆盖大整数和重复键、无原生绑定、资源上限、异常退出、超时及恢复 |
| [菜单与管理](../src/features/plugins/PluginFlow.test.tsx) | 根目录运行 pnpm exec vitest run src/features/plugins | jsdom 与模拟 Tauri 接口通过，含严格模式和撤权 |
| macOS 桌面联调 | 临时 Tauri 调试构建、独立数据库、停用后台采集 | 实际预览、取消、系统复制和粘贴保留 9007199254740993。验证停用、重启、包变更失效、独立授权、每日创建、保留旧草稿、双模式替换、撤销及保存后的 SQLite 正文 |
| 桌面发行验收 | Windows、Linux 原生运行上述测试，在各平台安装发行包复查进程启动、权限与回收 | Windows 和 Linux 的系统隔离待验收，独立文本包仅在 macOS 开放 |

## 产品体验

目标是让第三方独立开发、安装、升级和卸载功能，无需修改 Clipo 源码。所有插件共用包格式、运行时、SDK、授权和分发路径。简单操作可用 SDK 辅助函数生成普通插件。官方示范插件也受同一规则约束。现有内置功能继续随应用交付，用户不安装任何插件也能使用今天的全部能力。

以三个任务约束设计，按列出的顺序验证。

| 用户任务 | 从哪里启动 | 插件做什么 | Clipo 负责什么 |
| --- | --- | --- | --- |
| 格式化一条 JSON | 剪贴板列表或预览的快捷操作 | 将本次文本转成格式化文本 | 检查敏感标记、预览、用户点击后复制，保留原记录 |
| 创建今天的笔记 | 知识库分组菜单 | 根据本地日期生成标题和模板 | 显示分组及正文，确认后创建，刷新树并提供打开入口 |
| 查看本组未完成任务 | 知识库侧栏的插件视图 | 解析获准文档中的任务，在隔离视图中按来源分组展示 | 分页、打开原文、处理撤权及未保存草稿 |

第三个任务验证完整视图和持续交互。今天的笔记只承诺创建防重试，同名文档可在宿主确认页提示用户打开已有项，不将标题当唯一键。当前详情面板已有字数统计，故用任务视图验证更有价值的扩展能力。

### 管理与日常使用

- 左下角独立的「插件」管理页在空状态下提供「浏览插件市场」入口。列表显示名称、来源、版本、运行状态和最近一次失败原因，可查看权限、停用、更新、回退、卸载。搜索和状态筛选仅在当前页面生效。
- 安装时先展示静态信息、来源可信度、所需数据及可产生的操作。安装后默认未启用。启用时逐项展示权限范围，拒绝必要权限则继续停用。授权和写入确认是两个独立动作。
- 快捷操作中内置项保持原顺序，插件项单独分组并显示提供者。同名命令可区分，键盘和鼠标走同一分发入口。无适用命令时隐藏分组。运行中显示进度、允许取消，错误只影响该操作。
- 工作区图标栏保留剪贴板、知识库、聊天和底部设置。声明 activity 的插件单独显示，其他独立视图从「插件」页进入。知识库面板留在当前模块。遵循现有桌面工作台的窗口控制、历史导航和离开确认。
- 停用后撤掉入口和订阅，关闭该插件的临时预览。若正位于独立插件页面，显示宿主占位页和返回按钮。历史记录指向已卸载视图时也可返回。卸载保留用户创建的笔记，私有数据单独询问是否清除。

## 运行架构

### 现有接入点

当前代码使用 React、TypeScript、Tauri 2 和 SQLite。下表以代码为准，右列均为拟议改动。

| 现有实现 | 接入方式 |
| --- | --- |
| [App.tsx](../src/App.tsx) 按窗口标签加载界面 | 仅 main 挂载插件 UI 客户端。popup、截图和录屏窗口不加载插件 |
| [RootLayout](../src/components/root-layout/index.tsx)、[路由](../src/router/route.tsx) | 在布局层维护注册表快照，增加一条通用插件视图路由，禁止插件直接改路由表 |
| [useQuickActions](../src/hooks/useQuickActions.ts)、[QuickActionMenu](../src/components/QuickActionMenu.tsx) | 合并宿主描述的命令。列表与预览共享适配器，保留内置复制、更新、打开行为 |
| [知识库 hook](../src/features/knowledge/hooks/useKnowledge.ts) | 将聊天创建笔记后的刷新逻辑抽成通用失效处理，保留原事件兼容，避免重复刷新 |
| [知识库编辑器](../src/features/knowledge/components/KnowledgeMarkdownEditor.tsx) | 现有句柄仅提供 readForSave 和 confirmSaved。另建内部选区适配器，保存句柄不对插件开放 |
| [AppState](../src-tauri/src/state.rs)、[数据库](../src-tauri/src/db.rs) | 独立托管 PluginManager，注入窄接口服务，共享数据库实例。插件不持有 AppState 或连接 |
| [存储路径](../src-tauri/src/storage_paths.rs) | 沿用 StoragePaths 解析的根目录，插件包、暂存区、私有数据分开管理 |
| [Agent 工具](../src-tauri/src/opencode_tools.rs)、[审批](../src-tauri/src/opencode_approval.rs) | 复用底层业务校验，分离调用身份。插件不能继承 Agent 审批或直接调用 MCP |

### 信任边界

```text
主窗口 React（可信）             Rust 主进程（可信）             插件进程（不可信）
命令菜单 / 视图 / 编辑器  ←→  PluginManager
       受限 Tauri 命令          ├─ 注册表与生命周期
                               ├─ 权限检查、调用上下文
                               ├─ 领域服务 → SQLite
                               └─ 进程监督器 ←→ 私有管道 ←→ JS 引擎 + 单个插件
```

当前在主程序的独立子进程中嵌入 QuickJS，每次调用后退出。若后续支持长时间活跃的视图，再根据冷启动、峰值内存和并发实测决定实例复用与回收策略。系统沙箱和跨平台打包尚未验证。

[当前窗口能力](../src-tauri/capabilities/default.json)涉及剪贴板、文件和系统操作，[应用配置](../src-tauri/tauri.conf.json)中 CSP 为 null。主窗口禁止动态导入插件、执行插件字符串或挂载第三方 React 组件。浏览器 Worker 也不作为第三方代码的权限边界。

- 辅助进程只装载宿主传入且已校验的包字节。无 Node、DOM、Tauri、通用模块加载器、原生模块、任意文件或网络 API。不继承密钥、数据库句柄和多余文件描述符。引擎限制堆、栈和执行时间，父进程独立监控并可强制结束。
- 进程隔离主要解决崩溃和卡死。第三方安装开放前，分别验证 macOS、Windows、Linux 下的系统级文件、网络与进程限制。无法满足隔离要求的平台仅允许运行随应用校验的官方包，明确提示原因，不回退到主窗口执行。
- Rust 校验调用来源窗口、会话、参数和授权。主窗口重载从 Rust 获取注册表快照及序号，发现序号缺口重新拉取。React 重挂载不得重复启动实例。隐藏主窗口取消交互租约，保持宿主草稿，首期无后台插件任务。

### 模块归属建议

| 拟议位置 | 单一职责 |
| --- | --- |
| packages/plugin-api | 类型、definePlugin、defineAction、错误分类和文档 |
| packages/plugin-testkit | 模拟宿主、授权和冲突测试，复用协议样例 |
| src-tauri/src/plugins | 包校验、注册表、会话、权限、RPC、资源回收、诊断 |
| 独立 Rust 辅助程序 clipo-plugin-host | JS 引擎、SDK 桥接、消息编解码，不链接数据库业务逻辑 |
| src/features/plugins | 管理页、确认页、命令适配、视图渲染、注册表客户端 |
| src/features/knowledge、src/features/clipboard | 各自拥有领域适配器和交互规则，避免插件模块复制业务逻辑 |

## 开发契约

### 包和加载

一个包交付静态清单、单一 JS 入口、可选翻译和受限图标资源。清单要能静态描述稳定身份、发布者、版本、兼容的 SDK 范围、贡献点与权限需求。字段名及项目配置另行评审，这里只定义数据语义。构建时打包依赖，宿主提供 SDK 桥，不安装运行时依赖，不执行安装脚本。

安装依次执行大小与条目数检查、解包到隔离暂存区、拒绝越界路径及链接、检查重复名称与大小写冲突、验证内容摘要和来源、检查兼容性与贡献冲突，最后原子切换到不可变版本目录。失败保留旧版。摘要只证明内容一致，发布者身份需另行验证。未验证的本地包不可冒用官方身份或覆盖其他来源。启动前重新核对摘要。

命令、菜单和视图入口从静态清单发现，打开菜单不执行 JS。宿主仅支持预定义上下文条件，如文本条目、可编辑选区、当前分组。条件由宿主判断，禁止执行表达式。运行时注册只能绑定已声明的贡献，缺失、重名或越界时整个激活批次失败。全局身份由宿主拼接安装身份和局部 ID，核心保留命名空间。

### SDK 示意

以下是后续接口草案，尚无可导入的软件包。P1 的单文本处理接口见[当前开发契约](#当前开发契约)。辅助函数只生成普通插件的激活和清理逻辑，发布时仍经过同一清单和权限校验。

```ts
import { defineAction } from '@clipo/plugin-api';

export default defineAction('format-json', ({ text }) => {
  return { kind: 'textPreview', text: formatJsonPreservingNumbers(text) };
});
```

这里的格式化函数由插件提供，应保留大整数和重复键，格式错误时只返回位置提示。返回预览不自动修改历史或系统剪贴板。

```ts
import { definePlugin } from '@clipo/plugin-api';

export default definePlugin({
  activate(ctx) {
    ctx.commands.register('daily-note', async (action) => {
      const day = action.localDate;
      return ctx.knowledge.proposeCreate({
        group: action.currentGroup,
        title: day,
        markdown: '# ' + day + '\n\n- [ ] ',
      });
    });
  },
});
```

日期取用户触发时宿主的本地日历日。分组引用仅在本次操作内有效。proposeCreate 返回待确认的操作描述，宿主在命令返回后显示确认页。注册、订阅、视图均归属于激活会话，宿主统一清理。可选 deactivate 只做有限收尾，不能阻塞撤权。

| SDK 能力 | 输入与返回 | 阶段 |
| --- | --- | --- |
| commands.register | 局部 ID 与处理函数，返回可释放句柄 | 后续 SDK |
| defineAction | 宿主裁剪后的本次文本 → 纯文本预览 | 后续 SDK |
| knowledge.proposeCreate | 宿主绑定分组和日期标题，插件返回 Markdown → 创建提案 | P2 |
| editor.replaceSelection | 保留契约，当前无可调用的编辑插件 | P2 |
| [图片块与附件](clipo-plugin-workspace-p3.md#sdk-边界) | 注册编辑行为、受限读取、暂存与单节点替换提案 | P3 |
| workspace.registerView | 绑定已声明的视图行为，返回可释放句柄。复杂界面在隔离 WebView 内渲染 | P3 |
| knowledge.list / read | 已授权分组、游标 → 摘要页，文档引用 → 已保存正文 | P3 |
| events.subscribe | 允许的事件类型、处理函数 → 可释放订阅 | P3 |
| storage.get / put / remove | 本插件私有键和值 → 结果或配额错误 | P3 |

### 生命周期与协议

```text
已安装且停用 → 授权通过 → 就绪（仅静态入口）
                          ↓ 首次调用
                       激活中 → 运行中 → 空闲回收 → 就绪
                          ↓ 出错    ↓ 停用或撤权
                       故障隔离     撤销会话 → 清理 → 停用
```

- 并发首次调用共享一个激活任务。激活完成后按实例串行执行命令，响应和取消独立处理，避免等待 RPC 时互相阻塞。活跃视图保持实例。关闭最后一个视图后允许回收，内存状态不保证跨激活保留。
- 管道采用长度前缀加 UTF-8 JSON。先校验帧长再分配。握手协商协议版本，失败直接退出。请求带请求号、操作类型、上下文引用和参数，响应只含对应请求号及结果或结构化错误。身份取自父进程持有的管道映射，忽略插件自报身份。64 位数据库 ID 对外使用不透明字符串。
- Rust 保存实例代次、调用关联、截止时间、允许的方法及资源范围。未知方法、乱序重复响应、超限帧和已撤销引用不可产生副作用。严禁持数据库锁等待 JS、UI 或用户审批。用户确认期间只保留不可变提案，释放运行任务。
- 停用先禁止新请求并递增代次，再撤销待确认提案、取消任务、移除订阅与视图、限时清理和终止进程。提交与撤权按同一实例顺序串行裁决，已经提交的写入保留并告知用户，晚到的结果丢弃。
- 错误至少区分权限拒绝、上下文过期、内容冲突、参数错误、资源超限、超时、取消、宿主不可用和版本不兼容。仅只读操作允许自动重试。崩溃后移除动态贡献，显示手动重试，禁止自动重启循环。
- SDK 与管道协议分别版本化。首期 SDK 标记为预览，发布稳定版前冻结语义和兼容测试。稳定版同主版本只增兼容能力，缺少必要能力时安装前拒绝，升级应用后不兼容的包停用并保留数据。

## 数据与权限

权限按「清单声明 ∩ 用户授权 ∩ 当前调用范围 ∩ 宿主业务规则」判定。每次读取、订阅、投递和提交都检查。只要一项缺失就拒绝。界面隐藏仅用来帮助用户理解可用性。

| 操作 | 允许的数据与时效 | 拒绝或需要再次确认的情况 |
| --- | --- | --- |
| 处理单条剪贴板文本 | 用户明确点选的一条普通文本，单次调用 | 敏感项、文件、图片、删除、内容已变更、无持久 ID |
| 处理选区 | 当前编辑器本次选取的纯文本 | 不返回全文，切换文档、模式或修改选区即过期 |
| 修改选区 | 原选区内的一次可撤销编辑 | 用户先看差异，拒绝后草稿保持原状 |
| 创建笔记 | 一次指定分组的创建提案 | 必须确认最终分组、标题及正文，不隐含读取权限 |
| 读取分组 | 单独授权的分组内的活动文档 | 不含回收站、未保存草稿、外部分组目标和原始附件 |
| 订阅变更 | 仅活跃视图授权范围内的失效通知 | 不向插件转发原始 Tauri 事件或全文 |
| 私有存储 | 当前安装身份的有界 JSON 数据 | 不接受路径、不跨插件、不存宿主凭据，超限拒写 |

首期禁止直接联网、执行系统命令、遍历文件、监听全量剪贴板、调用其他插件、直接删除或覆盖文档。AI、MCP、外部链接、远程图片和自动化写入均可能成为数据外发通道，后续逐项设计。敏感标记不能识别所有秘密，授权页需说明普通文本也可能包含私人内容。撤权只能阻止后续访问，无法撤回已经交付的数据。

### 剪贴板调用时序

1. 主窗口从注册表读到匹配文本类型的静态命令。用户点击时，可信适配器提交命令、条目 ID 及用户看到的内容指纹。插件无权指定其他条目。
2. Rust 复用 db.rs 中 get_agent_clipboard_text 的非敏感文本过滤条件，检查指纹。只向插件投影文本，剔除来源应用、备注、集合、HTML 和时间等字段。不存在和不可访问使用相同错误。
3. 插件返回文本预览。宿主校验长度、代次和来源有效性后以纯文本呈现，用户可复制或取消。复制复用现有 set_clipboard_item 路径，遵守原有监控和去重逻辑。预览过期后禁止复制。
4. 插件没有写系统剪贴板的 API。首期不订阅 clipboard-update，避免把复制结果再次触发为插件输入。

### 知识库写入

- 创建时沿用 [knowledge_groups.sql](../src-tauri/src/knowledge_groups.sql) 的分组约束。参照 create_approved_knowledge_item，将分组身份和显示名称的复核与插入放在同一事务。确认页由宿主控制，正文按纯文本预览，阻止未经授权的外部资源加载。分组改名、删除或授权变化后要求重新发起。
- 每份提案由 Rust 生成唯一编号，绑定安装身份、代次、目标和内容摘要。宿主确认只允许消费一次。将执行结果及防重记录与创建写入同一 SQLite 事务，提交后丢失回包时可查询结果。拒绝和过期不创建笔记。防重记录不含正文，超过有效期的提案永不再次执行。
- 提交成功后发布领域变更通知，宿主统一使分组列表、搜索、标签和相关缓存失效。避免同一创建同时走聊天和插件两条刷新路径。打开新笔记仍经过离开确认，取消跳转不撤销已创建的笔记。
- 现有 update_knowledge_item 按 ID 和活动状态更新，不能检测旧快照覆盖。开放已保存文档更新前，先给所有写入路径引入统一版本检查，包括原生编辑、改名、移动、回收和恢复。事务内比较预期版本并递增，同时更新正文、字数、FTS 和关联索引，失败整体回滚。禁止以显示时间或前端缓存代替版本。持有脏草稿时拒绝外部更新，返回冲突并提供重新读取或另存入口。此能力不属于 P1–P3。

### 分组查询和事件

分页游标绑定安装身份、分组、查询条件和授权代次。宿主按稳定顺序分页，读取正文时再次检查文档归属。跨组移动后，原分组收到失效通知，不能得知目标分组。若开发者需要反向链接、标签或统计，过滤须发生在聚合与分页之前。任务视图只解析已保存内容，明确提示可能不包含当前草稿。

事件按提交顺序生成，单实例有界排队，同一资源的连续失效可合并。队列溢出时要求视图重新查询，禁止静默丢失后继续显示为最新。首次加载先订阅再读快照，加载中收到失效则重查。视图关闭释放订阅，撤权时同时销毁实例并清除宿主缓存。后续若开放自动化，必须先设计来源追踪与循环抑制。

### 状态持久化与升级

| 数据 | 建议位置与约束 |
| --- | --- |
| 安装版本、来源、摘要、启停与故障状态 | 宿主维护的安装记录，唯一活动版本，重启只恢复静态入口 |
| 授权 | 绑定安装身份、版本摘要、能力和资源范围。新摘要重新确认，旧授权不可自动扩展 |
| 私有数据 | 按安装身份隔离，独立于不可变包目录。相同名称重新安装不能自动继承 |
| 临时会话、选择引用和未确认提案 | 只在内存中，退出或主窗口重载失效 |
| 已提交写入的防重结果 | 与知识库同库，仅保存必要标识及结果，限定保留期限 |

更新先暂存、验包和比对权限，再暂停旧实例并切换活动版本。以安装记录作为唯一生效依据，进程中断后仅加载已完整提交且摘要匹配的版本。若新版需迁移私有数据，在副本上执行并将数据版本和包版本一并切换。失败恢复上一个匹配组合，回退前提示新版私有数据差异。用户撤销过的权限不得因回退恢复。业务笔记和剪贴板记录不随包回滚。

## 工作区和编辑器

### 自定义视图

P3 采用 QuickJS、隔离 WebView 和统一 Plugin SDK。菜单、工具栏、状态项和可信确认由宿主渲染。复杂页面和面板允许插件在独立 WebView 中使用自己的 DOM、样式、框架和绘图技术。纯 UI 插件无需启动 QuickJS，混合插件可按需委托计算。详见 [P3 工作区与 UI 扩展设计](clipo-plugin-workspace-p3.md)。

以「本组未完成任务」为例，用户在侧栏打开视图，宿主让用户选择允许访问的分组。插件逐页读取内容，输出任务文本和来源引用。点击任务后宿主验证引用并沿用知识库导航。正文变化后重新计算列表。首次实现只跳转文档，不承诺定位到行或回写复选框。

原生视图必须单独验证 IPC、资源、网络、焦点、遮挡和无障碍。未通过隔离验收的平台继续限制第三方包，禁止将插件脚本直接注入主窗口。

### 编辑器扩展

P3 同时支持文档内交互和独立视图。首个复杂编辑器样例为 [Excalidraw 正文内绘图](clipo-plugin-workspace-p3.md#正文内交互)。静态时由宿主显示标准 Markdown 图片，激活后在正文下方加载非模态隔离画布。用户可继续编辑正文、展开或收起画布。源码模式保留图片链接。

[附件与保存](clipo-plugin-workspace-p3.md#附件与保存)采用单次授权、不可变附件和按引用替换。完成绘图只修改草稿中的目标图片，保存笔记后持久化。停用插件仍可看图。现有纯文本适配器不负责图片、空段落插入或结构化块编辑。

以下规则适用于文本命令和围栏块。

1. 对选区命令，宿主为 OrcaSourceDocument 和 OrcaRichDocument 分别实现捕获、验证、应用。原生位置留在编辑器内部，插件只拿一次性引用与纯文本。禁止对整篇 Markdown 做字符串查找替换。
2. 引用绑定文档、编辑会话、模式、内容修订和选区。打开宿主菜单时保留逻辑选区，避免焦点切换造成误判。输入法组合中、保存中、只读或不能无损映射的范围不提供操作。首版富文本只支持单个普通文本范围，跨节点和复杂标记拒绝。
3. 用户接受差异后重新核验引用，通过编辑器自身事务应用为一次可撤销修改。保留滚动位置，更新脏状态。源码模式保持源码，富文本模式沿用现有 [Markdown 校验](../src/features/knowledge/source-editor/orca/knowledgeSave.ts)。保存受阻时保留草稿及原有恢复入口，只有数据库保存成功后才能 confirmSaved。
4. 后续斜杠命令复用同一命令系统。自定义代码块先采用围栏语言标识加只读预览，保留原始 Markdown。禁用、超时或缺少插件时展示源码。禁止插件直接替换 Tiptap schema、Monaco 实例或 Orca 序列化逻辑。

## 交付与验收

各阶段沿用同一契约。P0 静态命令迁移进度见首批迁移记录，以下为各阶段完整验收条件。

| 阶段 | 可交付结果 | 进入下一阶段的条件 |
| --- | --- | --- |
| P0 架构验证 | 静态注册表、内置命令适配、辅助进程原型、协议样例 | 无插件时行为不变，主窗口与其他窗口不重复启动。验证死循环、崩溃、内存限制及三平台打包可行性 |
| P1 本地完整闭环 | SDK 预览、安装管理、授权、进程监督、JSON 插件 | 列表和预览均能调用，敏感项不可读，撤权和卸载立即生效。通过隔离验收的平台才开放本地第三方包 |
| P2 知识库和编辑 | 创建提案、选区适配器、宿主审批、事务防重 | 并发确认只创建一次，切换分组或编辑后旧结果失效，两种编辑模式可撤销并通过源码保真测试 |
| [P3 工作区与 UI 扩展](clipo-plugin-workspace-p3.md#交付与验收) | 工作区外壳、隔离 WebView、统一 SDK、交互图片块、受管附件、每日笔记、分组查询、事件与私有存储 | 每日笔记随启停注册和移除分组菜单。看板、图谱和 Excalidraw 通过验收。原位编辑、跨标签返回、撤销和停用后阅读分别验证。跨组无越权，停用无残留，恢复不丢草稿 |
| P4 开发工具 | 脚手架、调试、开发教程、兼容性套件 | 独立开发者可用公开 SDK 重建示范插件 |
| P5 生态开放 | 扩大受审分发范围 | 复用 P4 签名目录，新增身份和权限须重新评审 |

### 测试与观测

- Rust 单测与集成测试覆盖包路径、伪造身份、会话过期、取消与提交竞态、数据库回滚、权限缩小、重复请求和异常进程退出。协议样例同时由 Rust 与 TypeScript 读取，验证未知字段、版本和大整数处理。
- Vitest 覆盖菜单排序、重复挂载、键盘焦点、设置页授权、视图失效、主窗口隐藏恢复和未保存导航。复用 pnpm test:source-editor 验证源码往返、表格、折叠、图片、中文输入以及大文档。
- 桌面实测覆盖普通启动、托盘启动、快捷粘贴、截图、录屏和退出。零插件启动不创建辅助进程，打开菜单不启动 JS。比较无插件、单个冷启动、多个视图并发时的启动耗时、命令延迟分位数、峰值内存和退出残留。性能预算在原型测量后确定。
- 诊断仅记录安装标识、版本、阶段、错误码、耗时和资源计数。禁止默认记录正文、选区、命令参数、私有数据、任意插件日志或完整路径。安装故障时管理页仍应可用，支持逐个停用和重试。

### 配置范围

P2 已批准 knowledge.proposeCreate 与 editor.replaceSelection 两个权限值。已批准并使用 rquickjs、sha2、内部进程参数、上述清单字段和启用及授权记录。未增加外部辅助程序打包项或可调资源设置。后续新增项目配置仍需逐项批准。现有 Tauri 窗口权限不能直接充当每个插件的数据授权。

用户操作见[中文指南](../website/i18n/zh-CN/docusaurus-plugin-content-docs/current/user-guide.md)及[英文指南](../website/docs/user-guide.md)。

## P4 本地验收记录

2026-12-16 在 macOS 开发构建中完成独立文本包、离线市场和同构建绘图包验证。维护者可用以下命令复查。

- 在仓库根目录运行 `node --test plugin-sdk/*.check.mjs`、`pnpm exec vitest run src/features/plugins src/features/workspace` 和 `pnpm build`。在 website 下运行 `pnpm build`。对照两种语言的下载文件和客户端原始脚本摘要。
- 在 src-tauri 下运行 `cargo test --lib plugins::`、`cargo test --test plugin_host -- --test-threads=1`、`cargo test --test plugin_isolation` 和 `cargo run --example workspace_board`。在允许初始化系统沙箱的独立测试环境中运行。并发测试中子进程与编辑器均出现过超时，最终构建首次串行执行行数统计也出现过一次超时。原参数复跑通过，根因未确认。
- 2026-12-16 按需安装验收已替代早期随包回退测试。无编辑器仓库和绘图包的源码副本可离线构建，复用已有编译依赖及 OpenCode 缓存。macOS 真实下载后验证安装和升级，独立 WebView 用相同摘要的包验证五次启动、回退、缺包拒绝及 3 条加密记录。设置按钮与选择器使用模拟 IPC。Windows 实机及 Windows、Linux 外部文本插件隔离仍待验证。

- 2026-12-16 签名索引序号 1 和三个 CLPX 已发布。Rust 验证线上下载及临时安装，官网共享模块在 Node 中复核所有包。临时密钥和模拟后续版验证同权限包可通过、脚本和记录摘要不符时拒绝。未用正式密钥签署测试版本。官网与主应用仅完成本地构建。
