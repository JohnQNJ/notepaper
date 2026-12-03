# Milkup 技术研报

> 调研对象：[github.com/Auto-Plugin/milkup](https://github.com/Auto-Plugin/milkup)
> 调研目的：评估其「即时渲染 Markdown 编辑器」的技术选型与实现，为 notepaper 是否引入同类能力提供决策参考。
> 调研时间：2026-12

## 1. 项目概览

Milkup 是一款**跨平台桌面端 Markdown 编辑器**，主打「即时渲染（堪比 Typora）」的编辑体验，目前处于早期开发阶段。

| 项 | 值 |
| --- | --- |
| 定位 | 跨平台桌面 Markdown 编辑器（Electron 应用） |
| 最新版本 | 1.0.18 |
| 许可证 | MIT |
| 包管理 | pnpm ≥ 10 |
| Node 要求 | ≥ 20.17.0 |
| 成熟度 | 早期开发，README 明示「正处于早期开发阶段」 |
| 目标平台 | Windows（NSIS）、macOS（dmg）、Linux（AppImage） |

核心卖点（来自 README）：即时渲染、双模式编辑（即时渲染 + 高级源码编辑）、多主题及主题编辑器、本地文件管理、多文件 Tab、大纲导航、图片上传（自定义图床）、拼写检查、插件扩展（进行中）。

## 2. 技术栈全景

从 `package.json` 依赖可还原其完整技术选型：

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 桌面容器 | **Electron 37** | 主进程 `src/main`，preload `src/preload.ts`，用 esbuild 打包 |
| 渲染层 | **Vue 3** + Vite 7 | UI 框架；`description` 写明「built with Milkup core and Vue.js」 |
| 编辑器内核 | **ProseMirror 全家桶** | model/state/view/commands/history/keymap/inputrules/schema-list/dropcursor/gapcursor —— 即时渲染的基石 |
| Markdown 解析/序列化 | **unified** 生态 | remark-parse / remark-stringify / remark-rehype / rehype-raw / rehype-stringify，及 mdast/unist |
| 源码模式 | **CodeMirror 6** | codemirror + 十余种 lang-* + lsp-client —— 「高级源码编辑模式」 |
| 数学公式 | **KaTeX** | 行内/块级公式 |
| 图表 | **Mermaid** | 流程图等 |
| 导出 | **docx** | Word 导出 |
| 文件监听 | **chokidar** | 本地文件变更检测 |
| 自动更新 | **electron-updater** | 增量更新 |
| 其他依赖 | **vditor** 3.11.2、lucide-vue-next 图标、vue-draggable-plus、mitt 事件、nanoid | vditor 作为依赖存在但编辑内核为自研（见第 4 节） |
| 工程化 | esbuild / Vite / oxlint / oxfmt / electron-builder | TypeScript 全量 |

**关键判断**：Milkup 并非从零写解析器，而是站在 ProseMirror（编辑器内核）+ unified（Markdown AST）两个成熟生态之上做了一层自研编排，这是它能在早期阶段就做出「堪比 Typora」体验的核心原因。

## 3. 核心架构：Milkup Core

`src/core` 是整个项目最有价值的部分——一个与 Vue 解耦、可独立使用的 Markdown 编辑器内核（`package.json` 的 description 称之为 "Milkup core"）。其对外入口 `src/core/index.ts` 暴露了完整的模块边界：

```
src/core/
├── editor.ts          # MilkupEditor 主类（~68KB，核心编排）
├── schema/            # ProseMirror Schema：定义文档节点与 marks
├── parser/            # Markdown → ProseMirror Doc（基于 remark）
├── serializer/        # ProseMirror Doc → Markdown（基于 remark-stringify）
├── commands/          # 编辑命令（toggleStrong/setHeading/insertTable…）
├── keymap/            # 快捷键映射（DEFAULT_SHORTCUTS、动态快捷键）
├── decorations/       # Decoration 系统：标记显示/隐藏、源码视图切换
├── nodeviews/         # NodeView：代码块/数学块/图片/列表的自定义渲染
├── plugins/           # ProseMirror 插件集（见下）
├── clipboard.ts       # 剪贴板 HTML→Markdown（~38KB）
├── styles/            # 编辑器样式
├── types/             # 类型定义
└── utils/             # 工具函数
```

### 3.1 数据流：Markdown ⇄ ProseMirror Doc

Milkup 没有把 HTML 当作数据源，而是用 **ProseMirror Doc 作为编辑期的内存模型**，在边界处与 Markdown 互转：

```
磁盘 .md 文件
   │  read
   ▼
Markdown 字符串
   │  parser/  (remark-parse → mdast → 映射为 ProseMirror Doc)
   ▼
ProseMirror Doc  ◄── 编辑操作（commands / keymap / inputRules）
   │  serializer/  (Doc → remark-stringify → Markdown 字符串)
   ▼
Markdown 字符串
   │  write
   ▼
磁盘 .md 文件
```

这与 Typora 的思路一致：**编辑时操作的是结构化文档模型，而非原始字符串**，从而避免了 textarea 模式下「光标偏移映射」「撤销栈冲突」的难题。ProseMirror 自带的事务（Transaction）模型天然支持撤销/重做、选区追踪和协作。

### 3.2 即时渲染的实现机制（核心难点的解法）

这是本研报最关注的部分。Milkup 通过 **ProseMirror 的 Decoration 系统** 实现 Typora 式的「标记智能隐藏/显示」，而非像 textarea 那样重写整段 DOM。关键模块：

- **`createDecorationPlugin`**（`core/decorations`）：计算整个文档的装饰集合。提供 `findSyntaxMarkerRegions` / `findMarkRegions` / `findMathInlineRegions` 等函数，识别哪些位置是「语法标记」（如 `**`、`##`、`` ` ``），并用 Decoration 控制其可见性。
- **`getActiveRegions` / `findActiveRegions`**：根据当前光标位置，判断光标附近的标记应显示（方便编辑），远处的标记隐藏（呈现渲染效果）。这正是 Typora「光标进入 `**` 才显示星号」的实现方式。
- **`createInstantRenderPlugin`**（`core/plugins/instant-render`）：即时渲染的总开关，提供 `enableInstantRender` / `disableInstantRender` / `toggleInstantRender` / `getInstantRenderState`。
- **`toggleSourceView` / `setSourceView`**（`core/decorations`）：一键切换「源码视图（显示全部标记）」与「渲染视图（隐藏标记）」，对应 README 的双模式。
- **`createInputRulesPlugin`**（`core/plugins/input-rules`）：输入时的自动转换规则（如输入 `# ` 变标题、`- ` 变列表），用 ProseMirror 的 inputrules 实现。

**这套设计的优点**：不破坏 DOM 结构，标记只是被装饰（隐藏），源码始终完整存在于 Doc 中，序列化回 Markdown 时天然保真——解决了之前评估 notepaper 自研 contenteditable 时「往返保真」和「撤销损坏」两个最高风险点。

### 3.3 NodeView 系统

`core/nodeviews` 为复杂节点提供自定义视图：

- `CodeBlockView`：代码块（含 Mermaid 渲染，`setGlobalMermaidDefaultMode`）
- `MathBlockView` / `renderInlineMath`：KaTeX 数学公式（含 `preloadKaTeX` 懒加载）
- `ImageView`：图片节点
- `BulletListView` / `OrderedListView` / `ListItemView`：自定义列表渲染

这让代码块、公式、图片等能在编辑区内呈现为渲染后的样子，而不是纯文本。

### 3.4 命令与快捷键

- `core/commands` 导出 `toggleStrong` / `toggleEmphasis` / `toggleCodeInline` / `toggleStrikethrough` / `toggleHighlight` / `setHeading` / `setCodeBlock` / `wrapInBlockquote` / `insertTable` / `insertLink` 等。
- `core/keymap` 提供 `createKeymapPlugin`、`createDynamicKeymapPlugin`、`DEFAULT_SHORTCUTS`，支持快捷键分类（`CATEGORY_LABELS`）和自定义。
- 基于 `prosemirror-keymap` 和 `prosemirror-commands`，按键操作进入事务流，撤销一致。

### 3.5 插件化设计

`core/plugins` 下是一组独立插件：`instant-render`、`input-rules`、`syntax-fixer`（语法修复）、`heading-sync`（标题与大纲同步）、`syntax-detector`（语法检测）、`paste`（粘贴，含图片本地上传 `saveImageLocally` / `LocalImageSaver` / `ImageUploader` 抽象）、`ai-completion`（AI 补全）、`placeholder`、`line-numbers`。

这种「内核 + 插件」的结构意味着功能可按需裁剪，也便于二次开发。

## 4. vditor 在项目中的角色

`package.json` 声明依赖 `vditor ^3.11.2`，但 `src/core` 完全是自研 ProseMirror 内核，`index.ts` 也没有导出任何 vditor 相关能力。合理推断：

- vditor 可能被用于**某个非核心路径**（如特定的导出/预览/历史兼容），或作为**功能对照与参考实现**存在；
- 它**不是**即时渲染的引擎，即时渲染完全由 Milkup core 承担。

> 注：此判断基于依赖声明与 core 入口的静态分析，未逐文件确认 vditor 的引用点，引入前若需精确了解可在仓库内搜索 `from "vditor"`。

## 5. 与同类方案的对比

| 维度 | Typora | Milkdown | Vditor | **Milkup** | notepaper（现状） |
| --- | --- | --- | --- | --- | --- |
| 内核 | 自研（闭源） | ProseMirror + Remark | 自研（Lute 引擎，Go/WASM） | **ProseMirror + unified** | 手写按行解析器 |
| 开源 | 否 | 是（MIT） | 是（MIT） | 是（MIT） | — |
| 即时渲染 | ✓ | ✓ | ✓（ir 模式） | ✓ | ✗（textarea 双面板） |
| 框架耦合 | — | 框架无关 | 框架无关（原生 JS 可用） | Vue 3（core 可独立） | 原生 JS |
| 桌面容器 | Electron | — | — | **Electron** | Tauri 2 + Rust |
| 源码模式 | 有（Ctrl+/） | 有 | 有 | 有（CodeMirror 6） | 始终是源码 |
| 数据保真 | 高 | 高 | 高 | 高（Doc 模型） | 高（纯文本真源） |
| 成熟度 | 高 | 中 | 高 | **早期** | 已发布 v0.2.0 |

**关键洞察**：Milkup 的技术路线与 **Milkdown 高度同构**（都是 ProseMirror + Remark 做内核，用 Decoration 做即时渲染）。两者差别主要在外壳：Milkdown 是纯组件库，Milkup 是完整桌面应用 + 自研 core。从 notepaper 的角度看，Milkup 的价值更多是「**验证了 ProseMirror + unified 这条路线能做出桌面级 Typora 体验**」，而非直接复用其代码。

## 6. 对 notepaper 的借鉴价值与可行性

### 6.1 可借鉴的架构思想

1. **ProseMirror Doc 作为编辑期模型**：这是解决 notepaper 之前评估中「往返保真、撤销损坏、光标恢复」三大高风险点的正解。如果 notepaper 要走 Typora 路线，不应自研 contenteditable，而应直接采用 ProseMirror。
2. **Decoration 实现标记显示控制**：`findActiveRegions` 按光标位置决定标记显隐，是成熟模式，可直接复用思路。
3. **parser/serializer 边界清晰**：编辑期不碰字符串，只在读写边界转换，保证数据格式稳定。
4. **插件化 + 内核解耦**：core 与 Vue 分离，notepaper 若引入可只取内核，不引入 Vue。

### 6.2 直接复用的可行性

- Milkup core 是 TypeScript + ESM，**notepaper 前端目前无构建步骤**，直接引入需要先给前端加 bundler（Vite/esbuild）。这是一次性工程改动，但会改变 notepaper「Tauri 直接加载 src/」的简洁结构。
- Milkup core 是为 Electron + Vue 设计的，其 `paste` 插件的图片本地上传、`preload` 等与 Electron IPC 耦合，迁移到 Tauri 需要适配。
- 许可证 MIT，无法律障碍。
- **项目早期**：API 可能变动，且 bug 长尾未经验证，作为生产依赖有风险。

### 6.3 对 notepaper 的建议路径（基于本调研）

notepaper 之前已评估过三条路线。结合 Milkup 的调研，更新建议：

1. **若要 Typora 式体验**：优先考虑直接用 **Milkdown**（更成熟、纯组件库、社区验证过），而不是早期的 Milkup core。Milkup 证明了这条路线可行，Milkdown 提供更稳定的落地。
2. **若只想要轻量增强**：保持 textarea，引入覆盖层方案（如 marzipan），成本最低。
3. **Milkup 本身**：更适合作为「架构参考」研读（尤其 `core/decorations` 和 `core/plugins/instant-render` 的实现），而非直接作为依赖引入。

## 7. 风险与局限

- **早期开发**：README 与 TODO 明示早期阶段，生产可用性、长期维护意愿存疑。
- **自研内核维护成本**：ProseMirror + unified 的组合虽然强大，但内核代码（`editor.ts` 68KB、`clipboard.ts` 38KB）需要持续投入，notepaper 若 fork 需承担维护负担。
- **体积**：Electron + ProseMirror + unified + CodeMirror + KaTeX + Mermaid 的全量依赖体积远大于 notepaper 当前的 Tauri 轻量前端，启动与内存占用是量级差异。
- **vditor 依赖去向不明**：存在冗余依赖的可能，引入前需清理确认。

## 8. 信息来源

- [Milkup 仓库主页](https://github.com/Auto-Plugin/milkup)
- [Milkup package.json（main 分支）](https://raw.githubusercontent.com/Auto-Plugin/milkup/main/package.json)
- [Milkup core 入口 src/core/index.ts](https://raw.githubusercontent.com/Auto-Plugin/milkup/main/src/core/index.ts)
- Milkup 源码目录结构：`src/core/`、`src/main/`、`src/renderer/`（通过 GitHub Contents API 分析）
- 对比参考：[Milkdown](https://milkdown.dev/)、[Vditor](https://b3log.org/vditor/)、[Typora 文档](https://support.typora.io/)

> 本研报基于公开仓库的静态分析（依赖声明、目录结构、core 入口导出），未运行项目或逐行审计全部源码。关键结论（ProseMirror + unified 内核、Decoration 实现即时渲染）有明确的源码证据支撑；vditor 的具体用途标注为推断，引入前建议二次确认。
