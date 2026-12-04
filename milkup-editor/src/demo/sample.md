# Milkup 即时渲染编辑器

从 **Milkup** 自研 ProseMirror 内核中抽离出来的即时渲染 Markdown 编辑引擎。它可以在浏览器里独立运行，也可以作为库嵌入任意项目。

> 即时渲染：光标不在当前语法区域时隐藏 Markdown 标记，进入区域后自动显示源码，编辑与预览保持在同一份文档里。

## 它支持什么

- 标题、段落、引用、分隔线
- **粗体**、*斜体*、~~删除线~~、==高亮==
- 有序 / 无序 / 任务列表
- 表格、代码块、Mermaid、数学公式
- 图片、HTML 块、提示容器
- 搜索替换（`Ctrl/Cmd + F`）、源码视图、只读模式

### 任务列表

- [x] 抽出独立引擎
- [x] 浏览器直接打开
- [x] 作为 npm 包嵌入
- [ ] 接入你的项目

### 表格

| 能力 | 桌面端 | 浏览器 | 嵌入 |
| --- | :---: | :---: | :---: |
| 即时渲染 | ✅ | ✅ | ✅ |
| Mermaid | ✅ | ✅ | ✅ |
| 数学公式 | ✅ | ✅ | ✅ |
| Web Component | - | ✅ | ✅ |

## 代码与图表

~~~javascript
import { mountMilkupEditor } from "milkup-editor";
import "milkup-editor/style.css";

const editor = mountMilkupEditor("#editor", {
  content: "# Hello Milkup",
  theme: "auto",
});

editor.on("change", ({ markdown }) => {
  console.log(markdown);
});
~~~

~~~mermaid
graph LR
  A[Markdown] --> B[Parser]
  B --> C[ProseMirror Doc]
  C --> D[Instant Render]
  D --> E[Markdown]
~~~

## 数学公式

行内公式 $E = mc^2$，块级公式：

$$
\int_{-\infty}^{+\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

## 提示容器

:::note
这是一个 note 容器，适合放补充说明。
:::

:::warning
即时渲染会隐藏光标外的语法标记，但底层文档始终是完整的 Markdown。
:::

## 图片

![Milkup banner](data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='720' height='160'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%235e81ac'/%3E%3Cstop offset='1' stop-color='%2388c0d0'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='720' height='160' rx='18' fill='url(%23g)'/%3E%3Ctext x='40' y='92' font-family='Arial' font-size='44' fill='white'%3Emilkup instant editor%3C/text%3E%3C/svg%3E)

---

试试把光标放到上面任意一段里，观察语法标记的显示与隐藏。
