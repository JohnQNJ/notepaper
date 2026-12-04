# Milkup Instant Editor

从 [Milkup](https://github.com/Auto-Plugin/milkup) 的自研 Markdown 内核中抽离出来的**即时渲染编辑器**。

它把 Milkup 桌面端里的核心编辑能力打包成一个独立子项目：

- 可以在浏览器中直接打开、独立运行
- 可以作为 npm 包嵌入 Vue / React / 原生项目
- 可以只用两个 `<script>` / `<link>` 标签接入
- 也可以作为 `<milkup-editor>` Web Component 使用

底层仍然是 ProseMirror，Markdown 的解析、序列化、Schema、装饰系统、NodeView、输入规则、源码视图、搜索替换等全部来自 Milkup 内核。

---

## 快速开始

```bash
cd milkup-editor
npm install

# 启动本地 Demo（http://localhost:4317）
npm run dev

# 构建 npm 库（dist/）
npm run build:lib

# 构建可部署的 Demo（dist-demo/）
npm run build:demo

# 构建单文件 HTML（dist-standalone/index.html）
npm run build:standalone

# 全部构建
npm run build:all
```

### 直接在浏览器打开

执行：

```bash
npm run build:standalone
```

然后双击 `dist-standalone/index.html`。CSS、JS、字体、Mermaid 全部内联在一个 HTML 文件里，不需要启动服务器。

### 单独调试嵌入示例

```bash
npm run build:lib
npm run serve:examples
# 打开 http://localhost:4319/examples/embed.html
```

---

## 嵌入到其他项目

### 1. npm + ESM（推荐）

> 当前子项目尚未发布到 npm；可以在本仓库中使用 `file:` 依赖或 `npm link` 接入。

在宿主项目中：

```json
{
  "dependencies": {
    "milkup-editor": "file:../milkup-editor"
  }
}
```

```ts
import { mountMilkupEditor } from "milkup-editor";
import "milkup-editor/style.css";
import "milkup-editor/katex.css"; // 使用数学公式时需要

const editor = mountMilkupEditor("#editor", {
  content: "# Hello Milkup",
  theme: "auto", // light | dark | auto
});

editor.on("change", ({ markdown }) => {
  console.log(markdown);
});
```

`mountMilkupEditor` 会创建一层 `.milkup-root` 容器并挂载编辑器，返回的实例在标准编辑器 API 之外还包含：

```ts
editor.setTheme("dark");
editor.getResolvedTheme(); // "light" | "dark"
editor.root;               // 主题宿主元素
```

### 2. 直接使用内核

如果希望完全控制挂载位置：

```ts
import { createMilkupEditor } from "milkup-editor";
import "milkup-editor/style.css";

const editor = createMilkupEditor(document.querySelector("#editor")!, {
  content: "# Hello",
});
```

此时不会自动创建 `.milkup-root`，主题变量需要由使用方提供（可以参考 `src/styles/theme.css`），或者直接使用 `mountMilkupEditor`。

### 3. Web Component

```html
<milkup-editor
  theme="light"
  placeholder="写点什么..."
  value="# Hello"
></milkup-editor>

<script type="module">
  import "milkup-editor";
  import "milkup-editor/style.css";

  const el = document.querySelector("milkup-editor");
  el.addEventListener("milkup-change", (event) => {
    console.log(event.detail.markdown);
  });

  // 也可以：
  // el.value = "# 新内容";
  // el.theme = "dark";
  // el.editor?.setMarkdown("# 新内容");
</script>
```

### 4. script 标签 / UMD

```html
<link rel="stylesheet" href="/path/to/milkup-editor.css" />
<script src="/path/to/milkup-editor.umd.js"></script>

<div id="editor" style="height: 600px"></div>

<script>
  const editor = Milkup.mountMilkupEditor("#editor", {
    content: "# Hello Milkup",
    theme: "light",
  });
</script>
```

完整示例见 [`examples/embed.html`](./examples/embed.html)。

> 构建后同时会生成 `dist/milkup-editor.umd.cjs`（CommonJS）和 `dist/milkup-editor.umd.js`（浏览器 script 标签）两个文件。

---

## 数学公式样式

为了控制主样式包体积，KaTeX 的字体样式不再内置进 `milkup-editor/style.css`。

使用数学公式时，请额外引入（KaTeX CSS 与字体已随包提供）：

```ts
import "milkup-editor/katex.css";
```

或通过 CDN：

```html
<link
  rel="stylesheet"
  href="https://cdn.jsdelivr.net/npm/katex@0.16.28/dist/katex.min.css"
/>
```

## 主题

内置 `light` / `dark` 两套变量，并通过 `prefers-color-scheme` 支持 `auto`。

所有变量收敛在 `.milkup-root` 上，不污染宿主页面：

```css
.milkup-root {
  --primary-color: #5e81ac;
  --background-color: #eceff4;
  --text-color: #2e3440;
  /* ... */
}

.milkup-root[data-milkup-theme="dark"] {
  --background-color: #2e3440;
  --text-color: #eceff4;
}
```

可以在自己的样式里覆盖这些变量，实现品牌色或自定义主题。

---

## API

### `createMilkupEditor(container, config?)`

| 配置 | 类型 | 说明 |
| --- | --- | --- |
| `content` | `string` | 初始 Markdown |
| `readonly` | `boolean` | 只读模式 |
| `sourceView` | `boolean` | 显示全部 Markdown 语法标记 |
| `placeholder` | `string` | 占位文本 |
| `pasteConfig` | `PastePluginConfig` | 图片粘贴 / 上传策略 |
| `aiConfig` | `AICompletionConfig` | AI 续写配置 |
| `plugins` | `MilkupPlugin[]` | 自定义插件 |
| `imagePathProcessor` | `ImagePathProcessor` | 图片路径处理 |

实例方法：

| 方法 | 说明 |
| --- | --- |
| `getMarkdown()` | 获取 Markdown |
| `setMarkdown(md)` | 设置 Markdown |
| `getDoc()` | 获取 ProseMirror 文档 |
| `getState()` / `getSchema()` | 获取编辑器状态 / Schema |
| `focus()` | 聚焦 |
| `updateConfig(config)` | 更新配置（只读、源码视图等） |
| `on(event, handler)` / `off(event, handler)` | `change` / `selectionChange` / `focus` / `blur` |
| `toggleSourceView()` | 切换源码视图 |
| `getCursorOffset()` / `setCursorOffset(offset)` | 读取 / 设置光标位置 |
| `destroy()` | 销毁实例 |

> 通过 `mountMilkupEditor` 创建时，`destroy()` 还会移除宿主容器并清理系统主题监听。

---

## 目录结构

```
milkup-editor/
├── src/
│   ├── engine/              # 从 milkup/src/core 迁移的编辑器内核
│   │   ├── parser/          # Markdown -> ProseMirror
│   │   ├── serializer/      # ProseMirror -> Markdown
│   │   ├── schema/          # Markdown Schema
│   │   ├── decorations/     # 即时渲染 / 语法标记装饰
│   │   ├── plugins/         # 即时渲染、输入规则、搜索、粘贴等
│   │   ├── nodeviews/       # 代码块、Mermaid、数学、图片、列表
│   │   ├── keymap/
│   │   ├── commands/
│   │   ├── clipboard.ts
│   │   └── editor.ts
│   ├── styles/              # 编辑器样式 + 独立运行主题
│   ├── embed.ts             # 挂载封装 + Web Component
│   ├── index.ts             # 库入口
│   └── demo/                # 独立 Demo
├── examples/embed.html      # UMD script 标签接入示例
├── index.html               # Demo 入口
├── vite.config.ts           # 库构建（ESM + UMD + CSS + d.ts）
├── vite.demo.config.ts      # Demo 构建
├── vite.standalone.config.ts# 单文件 HTML 构建
└── dist/ dist-demo/ dist-standalone/
```

## 与 Milkup 原内核的差异

迁移时只做了“脱离 Electron / Vue 桌面壳”所必需的适配：

1. `window.electronAPI` 全部改为可选依赖，浏览器环境自动降级。
2. 浏览器中双击图片改为新标签页打开，不再调用 Electron 预览窗口。
3. `resolveImageSrc` 在非 Electron 环境不再把 `/` 开头的 URL 当作本地绝对路径。
4. Mermaid 主题变量改为从编辑器自身 DOM 读取，不再依赖 `html.theme-*` 全局变量。
5. 主题切换通过 `data-milkup-theme` 触发代码块 / HTML 块主题更新。
6. KaTeX CSS 从内核中移出，由使用方按需引入，避免库 CSS 内联全部字体。
7. 新增 `reset.css`，隔离宿主项目 `button / h1 / input / table` 等元素级全局样式。
8. Mermaid 与代码块主题按最近的 `.milkup-root` 实例读取，支持同一页面多个编辑器使用不同主题。
9. ESM 构建将 `mermaid` 保留为外部动态 import，宿主可按需加载；UMD 构建仍完整内联。
10. 新增 `mountMilkupEditor`、`MilkupElement`、单文件 Demo、UMD 构建与 `katex.css` 资源导出。

## 嵌入验证

仓库外的 `../embed-test` 是一个独立的 Vite + TypeScript 宿主项目，通过 `file:../milkup-editor` 安装本包，覆盖：

- 亮色 / 暗色两个实例同时存在
- Web Component 实例
- change 事件、getMarkdown、value 写入
- 主题、源码视图、只读、搜索
- Mermaid / KaTeX / 表格 / 代码块 / 任务列表
- 宿主自定义全局 `button / h1 / code / table / input` 样式后的隔离性

## License

MIT，见 [LICENSE](./LICENSE)。编辑器内核来自 [Milkup](https://github.com/Auto-Plugin/milkup)。
