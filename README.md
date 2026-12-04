# 小便签 notepaper

一个使用 **Tauri 2 + Rust** 编写的桌面小便签。无边框粉色渐变窗口，支持待办清单、Markdown 笔记、截图粘贴、可自定义存储位置，数据完全保存在本地。

## 功能特性

- **待办 / 笔记双 Tab**：轻量待办清单与 Markdown 笔记共存
- **默认即时编辑**：打开即进入 milkup 即时渲染编辑态，所见即所得，可一键切换阅读态
- **Markdown 实时预览**：粗体、斜体、删除线、高亮（`==文本==`）、标题、行内代码、代码块、引用、表格、列表、任务列表、链接、图片、分隔线、行内/块级公式（KaTeX）
- **表格快速编辑**：输入 `|a|b|` 回车自动建表，光标落到首个空单元格；当前单元格有描边高亮，选中单元格区域有半透明覆盖；光标在表内时浮出工具栏，支持增删行/列、上移下移行、左移右移列、左中右对齐
- **源码内联编辑**：像 Typora 一样，光标进入链接、图片、粗体、斜体、删除线、行内代码、高亮、标题、分隔线、公式时，正文里直接展开对应 Markdown 源码（`[文本](url)`、`**文本**`、`# 标题`、`---`、`$x^2$` 等）可原地修改；光标移开、或按空格/回车后立刻折回渲染态，不弹任何浮层，源码也不会被序列化转义
- **代码块渲染**：编辑态与阅读态都带语法高亮（语言角标 + 主题配色），阅读态额外提供一键复制；支持 JS/TS、Python、Rust、Java、Go、C/C++、C#、HTML/XML、CSS、Shell、SQL、JSON 等
- **可编辑主题**：粉樱、暗夜、薄荷、素纸四套主题保存在数据目录的 `themes/*.json`，支持自定义 CSS 变量及单独导入导出
- **截图粘贴**：在编辑区按 `Ctrl+V`，剪贴板截图自动落盘，并以**相对路径**（`images/xxx.png`）插入 Markdown
- **HTML 粘贴转 Markdown**：从浏览器/Office 复制富文本，粘贴时自动转换为标题、列表、加粗、链接、表格、引用等 Markdown 语法；纯文本（含网址）按字面插入，不会被自动转成链接
- **图片右键菜单**：网络图片可「保存图片到本地」——下载到图片目录、按 alt 文本重命名并改写成相对路径；本地图片可打开所在目录、复制地址、复制图片、删除图片
- **文件拖拽**：把图片或任意文件拖进窗口，自动插入绝对路径（图片会直接以 Markdown 图片渲染）
- **数据备份**：设置中一键导出/导入 zip 备份，包含 `data.json`、主题与数据目录内的图片，可整体迁移到另一台电脑
- **多笔记管理**：新建、切换、删除，标题即笔记名
- **自动保存**：输入后 450ms 防抖写入本地 JSON，`Ctrl+S` 立即保存
- **存储位置可配置**：数据目录、图片目录均可在设置中更改，切换数据目录时自动迁移已有数据
- **窗口置顶**：标题栏一键置顶，可设置启动时自动置顶
- **窗口状态记忆**：正常关闭时记录窗口位置和大小，下次启动自动恢复
- **Windows 窗口材质**：支持自动、无、Mica、Acrylic、Mica Alt，旧系统自动回退，原生明暗随主题同步
- **无边框圆角窗口**：DWM 原生阴影 + Windows 11 原生圆角，拖动标题栏移动，支持缩放、最小化、关闭
- **无启动白屏**：窗口在数据与主题渲染完成后才显示，启动过程不出现空白窗口
- **完全离线**：无网络请求，无云同步，数据只在本机

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面容器 | Tauri 2.12 |
| 后端 | Rust 1.92（MSVC toolchain） |
| 渲染引擎 | WebView2（Windows 10/11 自带） |
| 前端 | Vue 3（`<script setup>`，仅用于界面外壳与面板）+ 原生 DOM |
| 构建 | Vite（`@vitejs/plugin-vue`，`npm run build:web` 产物在 `dist/`） |
| Markdown 阅读态 | 手写轻量解析器（`src/lib/markdown.js`） |
| Markdown 编辑态 | [milkup-editor](https://github.com/JohnQNJ/milkup-editor)（内置子项目 `milkup-editor/`，自研 ProseMirror 内核，按需懒加载，不进首屏包） |
| 界面分工 | Vue 只渲染外壳与面板；ProseMirror 编辑器、阅读态预览、粘贴、备份等仍由原生模块接管，模板中不给这些容器加动态绑定，避免框架重渲染打碎编辑器 DOM |
| 代码高亮 | 阅读态用自研正则分词（`src/lib/highlight.js`）；编辑态代码块由 milkup 内置的 CodeMirror 负责 |
| 公式 | 编辑态由 milkup 用 KaTeX 即时渲染；阅读态用 `remark-math` 解析 `$...$` / `$$...$$` 后交给 KaTeX。KaTeX 按需动态载入（约 260KB 单独分包），首屏不含公式相关代码 |
| 存储 | 本地 JSON 文件（原子写入） |

## 快速开始

环境要求：Rust（MSVC toolchain）、Node.js 18+、WebView2 运行时（Windows 11 自带）。

编辑器内核以子项目形式内置在 `milkup-editor/`（构建产物 `milkup-editor/dist` 不进仓库），首次拉取后先初始化并构建它：

```powershell
npm run setup:milkup
npm install
npm run dev
```

之后如果改动了 `milkup-editor/src` 下的代码，重新执行 `npm run build:milkup` 即可。

## 打包安装程序

```powershell
npm run build
```

产物位于：

- `src-tauri/target/release/bundle/nsis/notepaper_0.2.0_x64-setup.exe`（NSIS 安装包，推荐）
- `src-tauri/target/release/bundle/msi/notepaper_0.2.0_x64_en-US.msi`（MSI 安装包）
- `src-tauri/target/release/notepaper.exe`（免安装可执行文件）

安装包未做代码签名，首次安装时 Windows SmartScreen 可能提示"未知发布者"，点"更多信息 → 仍要运行"即可。

## 数据与设置

| 内容 | 默认位置 |
| --- | --- |
| 应用设置 | `%APPDATA%\com.notepaper.sticky\settings.json` |
| 窗口位置与大小 | `%APPDATA%\com.notepaper.sticky\window.json` |
| 笔记与待办 | `%APPDATA%\com.notepaper.sticky\data.json` |
| 粘贴的截图 | `%APPDATA%\com.notepaper.sticky\images\` |
| 主题 | `%APPDATA%\com.notepaper.sticky\themes\*.json` |

在应用右上角齿轮进入设置：

- **主题**：粉樱（默认）、暗夜、薄荷、素纸。主题 JSON 可直接编辑，也可单独导入导出；变量同时控制整窗配色、控件样式、字体与 Markdown 预览，详见 [自定义主题](docs/THEMES.md)
- **窗口材质**：选择自动、无、Mica、Acrylic 或 Mica Alt；系统直接绘制原生背景，不使用背景图片，详见 [Windows 窗口材质](docs/WINDOW_MATERIALS.md)
- **数据存储位置**：选择任意可写目录。切换时会迁移已有 `data.json` 和主题文件（不覆盖目标已有文件），并把当前内容写入新位置
- **图片存储位置**：截图可以保存到任意磁盘目录；保存在数据目录内时，Markdown 中使用 `images/xxx.png` 这样的相对路径；目录在数据目录外时退化为绝对路径
- **数据备份**：导出 zip（`data.json` + `themes/**` + 数据目录内的图片 + `manifest.json`），导入时覆盖当前数据并自动保留 `data.json.bak`
- **启动时窗口置顶**：保存到 `settings.json`，下次启动自动应用
- **恢复默认路径**：清空自定义目录，回到应用数据目录

图片在 Markdown 中的写法：

```markdown
![](images/img_1795453005952.png)   <!-- 数据目录内的截图，相对路径，可随备份迁移 -->
![](D:\Pictures\shot.png)           <!-- 拖拽进来的外部图片，绝对路径 -->
```

旧版本保存的 `asset.localhost` 图片链接会在启动时自动改写为相对路径。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 保存 | `Ctrl+S` |
| 撤销 / 重做 | `Ctrl+Z` / `Ctrl+Shift+Z` |
| 粗体 / 斜体 | `Ctrl+B` / `Ctrl+I` |
| 删除线 / 高亮 | `Ctrl+Shift+S` / `Ctrl+Shift+H` |
| 行内代码 | ``Ctrl+` `` |
| 普通段落 / 1–6 级标题 | `Ctrl+0` / `Ctrl+1`…`Ctrl+6` |
| 引用 | `Ctrl+Shift+Q` |
| 有序 / 无序列表 | `Ctrl+Shift+O` / `Ctrl+Shift+U` |
| 围栏代码块 | `Ctrl+Shift+C` |
| 插入分割线 | `Ctrl+Shift+-` |
| 插入 3×3 表格 | `Ctrl+Shift+T` |
| 插入公式块 | `Ctrl+Shift+M` |
| 切换源码视图 | `Ctrl+/` |
| 手写行内语法 | 键入 `[文本](url)`、`![描述](路径)`、`**文本**`、`*文本*`、`~~文本~~`、`` `代码` ``、`==文本==`、`$公式$` 后光标停留即展开源码，按空格或回车折回渲染态；单独一段输入 `$$` 即建块级公式 |
| 表格内回车建表 | 段落中输入 `\|a\|b\|` 后按 `Enter` |
| 分隔线 | 单独一段输入 `---` 即生成；点击分隔线展开成 `---` 源码，回车折回 |
| 编辑 / 预览切换 | 标题栏铅笔按钮 |
| 粘贴截图 | `Ctrl+V`（笔记页） |
| 粘贴富文本 | `Ctrl+V`（自动 HTML → Markdown） |
| 纯文本粘贴 | `Ctrl+Shift+V`（不转换 HTML） |
| 拖拽文件 | 拖入窗口（自动插入绝对路径） |
| 标题进入正文编辑 | 标题输入框内 `Enter` |
| 添加待办 | 输入框内 `Enter` |

打开笔记即处于编辑态，阅读态通过标题栏的铅笔按钮切换，不再需要双击正文或按 `Esc`。

## Markdown 语法

| 语法 | 效果 |
| --- | --- |
| `**粗体**` | **粗体** |
| `*斜体*` | *斜体* |
| `~~删除线~~` | ~~删除线~~ |
| `==高亮==` | ==高亮== |
| `# 标题` | 一级标题（支持 1–6 级） |
| `` `行内代码` `` | 行内代码 |
| ` ```js ... ``` ` | 代码块，按语言高亮并支持一键复制 |
| `> 引用` | 引用块 |
| `\| 表格 \|` | 表格 |
| `- 列表` / `1. 列表` | 无序 / 有序列表 |
| `- [x] 任务` | 任务列表 |
| `[文本](链接)` | 链接 |
| `![描述](路径)` | 图片 |
| `---` | 分隔线 |
| `$x^2$` | 行内公式（KaTeX 渲染） |
| `$$E=mc^2$$` | 块级公式，编辑态单独输入 `$$` 即建块，写完按回车退出 |

## 目录结构

```
notepaper/
├─ src/                     # 前端源码（Vite 构建，产物在 dist/）
│  ├─ index.html            # 只保留 #app 挂载点
│  ├─ styles.css
│  ├─ main.js               # 挂载 Vue 外壳 + 启动流程、事件绑定
│  ├─ store.js              # 全局状态（reactive）与持久化入口
│  ├─ app/                  # Vue 组件：外壳、标题栏、笔记/待办/设置面板
│  ├─ lib/                  # 无状态工具：DOM、Markdown 解析、路径、提示
│  └─ features/             # 功能模块：笔记、设置、窗口、编辑器适配层、粘贴
├─ milkup-editor/           # 内置编辑器内核子项目（源码；dist 由 npm run build:milkup 生成）
├─ test/
│  └─ cdp-regression.mjs    # CDP 驱动的功能回归测试
├─ src-tauri/
│  ├─ src/lib.rs            # Rust 后端：存储、设置、主题、目录选择、图片协议
│  ├─ src/themes/           # 首次启动写入数据目录的内置主题 JSON
│  ├─ src/main.rs
│  ├─ capabilities/default.json
│  ├─ icons/
│  ├─ Cargo.toml
│  └─ tauri.conf.json
├─ docs/TECHNICAL.md        # 技术设计文档
├─ docs/THEMES.md           # 自定义主题与可编辑变量说明
├─ docs/WINDOW_MATERIALS.md # Tauri Windows 材质调研与实现说明
├─ docs/DEBUGGING.md        # CDP、DWM、真实截图与持久化调试手册
├─ vite.config.mjs
├─ package.json
└─ README.md
```

## 功能测试

`test/cdp-regression.mjs` 通过 Chrome DevTools Protocol 驱动正在运行的窗口，覆盖编辑器的关键交互：默认编辑态、任务列表、回车建表、表格工具栏（增删/移动行列、对齐）、表格内公式的阅读态渲染、代码块退出、各语法（链接、图片、粗体、斜体、删除线、行内代码、高亮、标题、分隔线、行内/块级公式）的源码内联展开与折回，图片地址下划线与多余 `!` 的回归、粘贴网址保持纯文本、公式的编辑态与阅读态 KaTeX 渲染，以及空段落序列化。

测试脚本只依赖 Node 内置的 `fetch` 与 `WebSocket`（Node 22+），无需安装额外依赖。

**1. 以 CDP 调试端口启动**

`WebView2` 需要额外传入远程调试参数：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9222'
npm run dev
```

默认数据目录是 `%APPDATA%\com.notepaper.sticky\data.json`。若不想影响真实笔记，可复制 `src-tauri/tauri.conf.json` 为 `src-tauri/tauri.test.conf.json`，把 `identifier` 改成独立值（例如 `com.notepaper.sticky.test`），再使用它启动：

```powershell
npm run dev -- --config src-tauri/tauri.test.conf.json
```

此时数据落在 `%APPDATA%\com.notepaper.sticky.test\data.json`。

**2. 运行测试**

```powershell
# 基础项（不含空段落序列化检查）
node test/cdp-regression.mjs

# 连同空段落序列化一起验证（读取落盘 data.json）
$env:NOTEPAPER_DATA_JSON="$env:APPDATA\com.notepaper.sticky.test\data.json"
node test/cdp-regression.mjs
```

端口不是 9222 时用 `CDP_PORT` 指定：

```powershell
$env:CDP_PORT='9333'; node test/cdp-regression.mjs
```

脚本逐项打印 `PASS` / `FAIL`，末尾给出汇总；全部通过时退出码为 0，否则为 1，可直接接入 CI。

> 测试会改写当前笔记内容并在确有需要时重载页面，请务必使用测试配置或不重要的数据目录运行。

## 已知限制

- 安装包未签名，未做自动更新
- 单窗口应用，暂不支持多窗口 / 多标签页
- 截图以 base64 字符串经 IPC 传给 Rust，超大图片会带来一定内存与延迟开销
- 图片目录设置在数据目录之外时，图片使用绝对路径，**不会**被打进备份包
- 自定义图片协议不做路径白名单，属于本地单机应用的取舍，详见 [技术设计文档](docs/TECHNICAL.md)
- 自定义协议地址在 Windows 上为 `http://notepaper.localhost/`，macOS/Linux 上为 `notepaper://localhost/`

## 更多文档

架构、数据模型、IPC 命令、构建细节等见 [docs/TECHNICAL.md](docs/TECHNICAL.md)；主题 JSON 格式与变量说明见 [docs/THEMES.md](docs/THEMES.md)；DWM 材质原理与版本回退见 [docs/WINDOW_MATERIALS.md](docs/WINDOW_MATERIALS.md)；CDP、DWM、真实截图和持久化排查方法见 [docs/DEBUGGING.md](docs/DEBUGGING.md)。
