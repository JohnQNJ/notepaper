/**
 * 编辑态：milkup-editor 适配层。
 *
 * 上层（notes.js / paste.js / main.js）只依赖本模块导出的几个函数，
 * 内部把编辑器从 Milkdown 换成 milkup-editor（ProseMirror 自研内核）：
 * - 语法标记是真实文本 + decoration 隐藏，光标进出区域时自动显隐源码
 * - Markdown 解析/序列化由内核自带，往返已在本仓库做无损校验
 *
 * 仍然由本模块负责的「宿主集成」：
 * 1. 内容 ↔ note.content 的同步与防抖保存
 * 2. 图片相对路径 → notepaper:// 协议（imagePathProcessor）
 * 3. 表格浮动工具栏（milkup 只提供命令，没有 UI）
 * 4. 图片右键菜单（保存到本地 / 复制地址 / 复制图片 / 删除）
 */

import { els } from "../lib/dom.js";
import { activeNote, scheduleSave, ui } from "../store.js";
import { decodeStoredPath, imageSrc, isRelativeRef, joinDataPath } from "../lib/image-path.js";
import { flashHint, refreshMeta } from "../lib/hint.js";
import { invoke } from "../lib/tauri.js";
import "./editor-ui.css";

/** milkup 运行时（分包，首次进入编辑态才加载）。 */
let api = null;
/** 已挂载的编辑器实例（mountMilkupEditor 的返回值）。 */
let mounted = null;
let booting = null;
/** setMarkdown 期间不回写 note.content，避免切换笔记时写错内容。 */
let silent = false;

/* ------------------------------------------------------------ 加载与挂载 */

async function loadMilkup() {
  if (api) return api;
  booting ||= (async () => {
    const [mod] = await Promise.all([
      import("milkup-editor"),
      import("milkup-editor/style.css"),
      import("milkup-editor/katex.css"),
    ]);
    api = mod;
    return mod;
  })();
  return booting;
}

/** 编辑器是否已就绪。 */
export function isEditorReady() {
  return Boolean(mounted);
}

/**
 * 把宿主的主题变量映射到 .milkup-root。
 * 我们整套主题用的是 documentElement 上的自定义变量，milkup 用它自己的一套
 * 变量名，这里做一次桥接，避免编辑器内容和正文配色脱节。
 */
function applyThemeVars(root) {
  if (!root) return;
  const style = root.style;
  // milkup 自带 light/dark 两套变量，这里桥接到宿主主题（documentElement 上的变量）
  style.setProperty("--background-color", "transparent");
  style.setProperty("--text-color", "var(--ink)");
  style.setProperty("--primary-color", "var(--plum)");
  style.setProperty("--secondary-color", "var(--plum-2)");
  style.setProperty("--border-color", "var(--line)");
  style.setProperty("--placeholder-color", "var(--ink-soft)");
  style.setProperty("--selected-background-color", "var(--tint-strong)");
  // 代码块 / 表格 / 引用等内部表面默认是 #f6f8fa 白底，这里改成透明，
  // 让窗口背景（材质模糊或主题渐变）透出来，只保留边框区分层次
  style.setProperty("--background-color-1", "transparent");
  style.setProperty("--background-color-2", "transparent");
  style.setProperty("--background-color-3", "transparent");
  style.setProperty("--background-color-code", "transparent");
  style.setProperty("--text-color-2", "var(--ink-soft)");
  style.setProperty("--text-color-3", "var(--ink-soft)");
  style.setProperty("--hover-color", "var(--tint)");
  // 正文已经有内边距，编辑器自己别再留 32px
  style.setProperty("--milkup-editor-padding", "0px");
}

/**
 * 序列化前的清理：milkup 会把行内尾随空格保留成 NBSP，直接落盘会让
 * `#\u00a0标题` 这类标题在别的 Markdown 渲染器里失效，这里统一还原成普通空格。
 */
function sanitize(markdown) {
  return String(markdown || "").replace(/\u00a0/g, " ");
}

/** 挂载编辑器（幂等）。 */
export async function ensureEditor() {
  if (mounted) return mounted;
  const mod = await loadMilkup();
  if (mounted) return mounted;

  const note = activeNote();
  mounted = mod.mountMilkupEditor(els.milkdownEditor, {
    content: note ? note.content : "",
    theme: "auto",
    placeholder: "直接在这里编辑，Ctrl+V 粘贴截图",
    imagePathProcessor: {
      process: (path) => (isRelativeRef(path) ? imageSrc(path) : path),
      reverse: (path) => path,
    },
    // 图片粘贴统一走宿主的 paste 层（落盘 + 相对路径），内核只保留内存兜底
    pasteConfig: {
      getImagePasteMethod: () => "base64",
    },
  });

  mounted.on("change", ({ markdown }) => {
    if (silent) return;
    const note = activeNote();
    if (!note) return;
    note.content = sanitize(markdown);
    note.updatedAt = Date.now();
    refreshMeta(note);
    scheduleSave();
    // `$$` / `---` 单独成段时替换成对应块（milkup 只认闭合语法的即时渲染）
    queueMicrotask(() => {
      convertDollarParagraph();
      convertDashParagraph();
    });
  });

  applyThemeVars(mounted.root);
  installCellDecoration();
  installTableShortcut();
  installHrToggle();
  installTableBar();
  installImageMenu();
  // 开发期调试入口（生产构建会被摇掉）
  if (import.meta.env && import.meta.env.DEV) {
    window.__editor = mounted;
    window.__barActions = barActions;
  }
  return mounted;
}

/* ------------------------------------------------- 用 `|a|b|` 回车建表 */

/** 段落内容正好是 `$$` 时换成空数学块，光标落到块内。 */
function convertDollarParagraph() {
  if (!mounted) return;
  const { view } = mounted;
  const { state } = view;
  const { $from } = state.selection;
  if (!$from.parent.isTextblock || $from.parent.textContent !== "$$") return;
  const type = state.schema.nodes.math_block;
  if (!type) return;
  const start = $from.before($from.depth);
  const end = $from.after($from.depth);
  const tr = state.tr.replaceWith(start, end, type.create());
  tr.setSelection(api.TextSelection.create(tr.doc, start + 1));
  view.dispatch(tr);
}

/** 段落内容正好是 `---` / `***` / `___` 时换成分隔线，光标落到下方新段落。 */
function convertDashParagraph() {
  if (!mounted) return;
  const { view } = mounted;
  const { state } = view;
  const { $from } = state.selection;
  if ($from.parent.type.name !== "paragraph") return;
  // 点击分隔线会把它展开成 `---` 源码段落，这种段落不能再自动转回去
  if ($from.parent.attrs.hrSource) return;
  if (!/^(-{3,}|\*{3,}|_{3,})$/.test($from.parent.textContent.trim())) return;
  const { paragraph, horizontal_rule: rule } = state.schema.nodes;
  if (!rule) return;
  const start = $from.before($from.depth);
  const end = $from.after($from.depth);
  const ruleNode = rule.create();
  const tr = state.tr.replaceWith(start, end, [ruleNode, paragraph.create()]);
  tr.setSelection(api.TextSelection.create(tr.doc, start + ruleNode.nodeSize + 1));
  view.dispatch(tr.scrollIntoView());
}

/**
 * milkup 没有「点分隔线展开源码」：点击 <hr> 只是普通节点选区。
 * 这里补上原编辑器的手感——点一下变回 `---` 段落，回车再由内核折回分隔线。
 */
function installHrToggle() {
  mounted.view.dom.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.tagName !== "HR") return;
    const { view } = mounted;
    const { state } = view;
    let pos = -1;
    state.doc.descendants((node, nodePos) => {
      if (pos >= 0) return false;
      if (node.type.name !== "horizontal_rule") return true;
      if (view.nodeDOM(nodePos) === target) {
        pos = nodePos;
        return false;
      }
      return true;
    });
    if (pos < 0) return;
    const node = state.doc.nodeAt(pos);
    if (!node) return;
    const paragraph = state.schema.nodes.paragraph.create({ hrSource: true }, state.schema.text("---"));
    const tr = state.tr.replaceWith(pos, pos + node.nodeSize, paragraph);
    tr.setSelection(api.TextSelection.create(tr.doc, pos + 1));
    view.dispatch(tr.scrollIntoView());
    view.focus();
  });
}

/**
 * milkup 只提供 insertTable 命令，没有「输入 |a|b| 回车建表」。
 * 这里在捕获阶段拦 Enter，把当前段落的 `|a|b|` 换成两行表格，
 * 光标落到第一个空单元格（和原编辑器行为一致）。
 */
function installTableShortcut() {
  const dom = mounted.view.dom;
  dom.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const { view } = mounted;
      const { state } = view;
      const { $from } = state.selection;

      // 数学块内回车：退出到下方新段落
      if ($from.parent.type.name === "math_block") {
        event.preventDefault();
        const end = $from.after($from.depth);
        const tr = state.tr.insert(end, state.schema.nodes.paragraph.create());
        tr.setSelection(api.TextSelection.create(tr.doc, end + 1));
        view.dispatch(tr.scrollIntoView());
        return;
      }

      if (!$from.parent.isTextblock) return;

      const text = $from.parent.textContent.trim();

      const match = text.match(/^\|(.+)\|$/);
      if (!match) return;
      const cells = match[1].split("|").map((cell) => cell.trim());
      if (cells.length < 2) return;

      const { schema } = state;
      const rowType = schema.nodes.table_row;
      const headerType = schema.nodes.table_header;
      const cellType = schema.nodes.table_cell;
      const tableType = schema.nodes.table;
      if (!rowType || !headerType || !cellType || !tableType) return;

      event.preventDefault();

      const headerCells = cells.map((cell) =>
        headerType.create(null, cell ? schema.text(cell) : null)
      );
      const bodyCells = cells.map(() => cellType.create());
      const table = tableType.create(null, [
        rowType.create(null, headerCells),
        rowType.create(null, bodyCells),
      ]);

      const blockStart = $from.before($from.depth);
      const blockEnd = $from.after($from.depth);
      const tr = state.tr.replaceWith(blockStart, blockEnd, table);

      // 光标放到第一个空单元格内
      let target = -1;
      tr.doc.descendants((node, pos) => {
        if (target >= 0) return false;
        if (node.type.name === "table_cell") {
          target = pos + 1;
          return false;
        }
        return true;
      });
      if (target >= 0) {
        tr.setSelection(api.TextSelection.create(tr.doc, target));
      }
      view.dispatch(tr.scrollIntoView());
    },
    true
  );
}

/** 进入编辑态：按需加载并挂载，然后聚焦。 */
export async function enterEditor(focus = true) {
  await ensureEditor();
  els.milkdownEditor.classList.remove("hidden");
  if (focus) mounted.focus();
}

/** 退出编辑态：把最新 Markdown 写回笔记并隐藏容器。 */
export function exitEditor() {
  if (mounted) {
    const note = activeNote();
    if (note && !silent) {
      note.content = sanitize(mounted.getMarkdown());
      note.updatedAt = Date.now();
      scheduleSave();
    }
  }
  els.milkdownEditor.classList.add("hidden");
}

/** 切换笔记时同步内容（不触发写回）。 */
export function setEditorContent(markdown) {
  if (!mounted) return;
  silent = true;
  try {
    mounted.setMarkdown(String(markdown || ""));
  } finally {
    silent = false;
  }
}

/** 聚焦编辑器。 */
export function focusEditor() {
  mounted?.focus();
}

/* ------------------------------------------------------------ 插入内容 */

/** 在光标所在块之后插入一批块级节点，并把光标移到插入内容的末尾。 */
function insertBlocks(nodes) {
  if (!mounted || !nodes) return;
  // Fragment 只有 size/childCount，没有 length，两种入参都要兼容
  const count = Array.isArray(nodes) ? nodes.length : nodes.size;
  if (!count) return;
  const { view } = mounted;
  const { state } = view;
  const { $from } = state.selection;
  const size = Array.isArray(nodes)
    ? nodes.reduce((sum, node) => sum + node.nodeSize, 0)
    : nodes.size;

  // 空文档（只有一个空段落）时直接替换掉它，避免粘贴内容上方多出空行
  const replaceEmpty =
    state.doc.childCount === 1 &&
    $from.depth === 1 &&
    $from.parent.content.size === 0;
  // 其余情况插到最外层块之后：块级内容不能塞进段落内部
  const insertPos = $from.depth > 0 ? $from.after(1) : $from.pos;
  const from = replaceEmpty ? $from.before(1) : insertPos;
  const to = replaceEmpty ? $from.after(1) : insertPos;

  const tr = state.tr.replaceWith(from, to, nodes);
  tr.setSelection(api.Selection.near(tr.doc.resolve(from + size)));
  view.dispatch(tr.scrollIntoView());
}

/** 按纯文本插入（不经过 Markdown 解析，网址不会被转成链接）。 */
export function insertEditorText(text) {
  if (!mounted) return;
  const { view } = mounted;
  const { state } = view;
  const { paragraph } = state.schema.nodes;
  const lines = String(text == null ? "" : text)
    .replace(/\r\n?/g, "\n")
    .split("\n");

  if (lines.length === 1) {
    const { from, to } = state.selection;
    view.dispatch(state.tr.insertText(lines[0], from, to).scrollIntoView());
    return;
  }

  // 多行：整段插到当前块之后，逐行成段（空行也保留）
  const nodes = lines.map((line) =>
    line
      ? paragraph.create(null, state.schema.text(line))
      : paragraph.create()
  );
  insertBlocks(nodes);
}

/** 插入一段 Markdown（走内核解析，支持图片、公式、表格等）。 */
export function insertEditorMarkdown(markdown) {
  if (!mounted) return;
  const source = String(markdown || "").trim();
  if (!source) return;
  const parsed = api.parseMarkdown(source);
  if (!parsed || !parsed.doc) return;
  insertBlocks(parsed.doc.content);
}

/* ------------------------------------------------------------ 单元格高亮 */

let cellDecorationInstalled = false;

/**
 * 光标所在单元格加描边。
 *
 * 不能直接把类挂到单元格 DOM 上：milkup 内部事务会重绘节点，ProseMirror 会把
 * class 属性重置回去，还能观察到彼此触发的重绘循环。这里用 decoration 交给
 * ProseMirror 自己维护属性，重绘后依然保留。
 */
function installCellDecoration() {
  if (cellDecorationInstalled || !mounted) return;
  const { Plugin, Decoration, DecorationSet } = api;

  const cellPlugin = new Plugin({
    props: {
      decorations(state) {
        const { $from } = state.selection;
        for (let depth = $from.depth; depth > 0; depth -= 1) {
          const node = $from.node(depth);
          if (node.type.name !== "table_cell" && node.type.name !== "table_header") continue;
          const pos = $from.before(depth);
          return DecorationSet.create(state.doc, [
            Decoration.node(pos, pos + node.nodeSize, { class: "np-cell-active" }),
          ]);
        }
        return null;
      },
    },
  });

  const { view } = mounted;
  view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, cellPlugin] }));
  cellDecorationInstalled = true;
}

/* ------------------------------------------------------------ 表格工具栏 */

let tableBar = null;
let barActions = null;

/** 找到光标所在表格的深度与节点。 */
function cursorTable(state) {
  const $from = state.selection.$from;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === "table") return { depth, table: $from.node(depth) };
  }
  return null;
}

/** 光标所在行 / 列的下标。 */
function cursorCell(state, depth) {
  const $from = state.selection.$from;
  let rowIndex = -1;
  let cellIndex = -1;
  for (let d = $from.depth; d > depth; d -= 1) {
    const name = $from.node(d).type.name;
    if (name === "table_row") rowIndex = $from.index(d - 1);
    if (name === "table_cell" || name === "table_header") cellIndex = $from.index(d - 1);
  }
  return { rowIndex, cellIndex };
}

/** 重排整个表格（表头行固定在最上方）。 */
function rebuildTable(state, dispatch, mutate) {
  const found = cursorTable(state);
  if (!found) return false;
  const { depth, table } = found;
  const rows = [];
  table.forEach((row) => rows.push(row));
  const nextRows = mutate(rows, table);
  if (!nextRows) return false;
  const tablePos = state.selection.$from.before(depth);
  dispatch(
    state.tr.replaceWith(
      tablePos,
      tablePos + table.nodeSize,
      table.type.create(table.attrs, nextRows)
    )
  );
  return true;
}

function moveRow(dir) {
  return (state, dispatch) => {
    const { depth } = cursorTable(state) || {};
    if (depth === undefined) return false;
    const { rowIndex } = cursorCell(state, depth);
    return rebuildTable(state, dispatch, (rows) => {
      const target = rowIndex + dir;
      // 第 0 行是表头，不参与移动
      if (rowIndex < 1 || target < 1 || target >= rows.length) return null;
      const next = rows.slice();
      const [moved] = next.splice(rowIndex, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };
}

function moveColumn(dir) {
  return (state, dispatch) => {
    const { depth } = cursorTable(state) || {};
    if (depth === undefined) return false;
    const { cellIndex } = cursorCell(state, depth);
    return rebuildTable(state, dispatch, (rows) => {
      const target = cellIndex + dir;
      if (cellIndex < 0 || target < 0 || target >= rows[0].childCount) return null;
      return rows.map((row) => {
        const cells = [];
        row.forEach((cell) => cells.push(cell));
        const [moved] = cells.splice(cellIndex, 1);
        cells.splice(target, 0, moved);
        return row.type.create(row.attrs, cells);
      });
    });
  };
}

function alignColumn(align) {
  return (state, dispatch) => {
    const found = cursorTable(state);
    if (!found) return false;
    const { depth, table } = found;
    const { cellIndex } = cursorCell(state, depth);
    const tablePos = state.selection.$from.before(depth);
    const tr = state.tr;
    table.forEach((row, rowOffset) => {
      row.forEach((cell, cellOffset, index) => {
        if (index !== cellIndex) return;
        const pos = tablePos + 1 + rowOffset + 1 + cellOffset;
        tr.setNodeMarkup(pos, undefined, { ...cell.attrs, align });
      });
    });
    dispatch(tr);
    return true;
  };
}

/** 判断光标是否在表格内，据此显示 / 隐藏工具栏。 */
function updateTableBar() {
  if (!tableBar || !mounted) return;
  const state = mounted.view.state;
  if (!ui.editing || !cursorTable(state)) {
    tableBar.hidden = true;
    return;
  }  const dom = mounted.view.dom;
  const coords = mounted.view.coordsAtPos(state.selection.from);
  const rect = dom.getBoundingClientRect();
  const top = coords.top - tableBar.offsetHeight - 6;
  tableBar.hidden = false;
  tableBar.style.left =
    Math.max(4, Math.min(coords.left, window.innerWidth - tableBar.offsetWidth - 4)) + "px";
  tableBar.style.top = (top > rect.top ? top : coords.bottom + 6) + "px";
}

function installTableBar() {
  if (tableBar) return;
  tableBar = document.createElement("div");
  tableBar.className = "np-table-bar";
  tableBar.hidden = true;
  tableBar.innerHTML =
    '<button data-act="rowBefore" title="上方插入行">↑行</button>' +
    '<button data-act="rowAfter" title="下方插入行">↓行</button>' +
    '<button data-act="colBefore" title="左侧插入列">←列</button>' +
    '<button data-act="colAfter" title="右侧插入列">→列</button>' +
    '<span class="sep"></span>' +
    '<button data-act="rowUp" title="上移行">⤒</button>' +
    '<button data-act="rowDown" title="下移行">⤓</button>' +
    '<button data-act="colLeft" title="左移列">⇤</button>' +
    '<button data-act="colRight" title="右移列">⇥</button>' +
    '<span class="sep"></span>' +
    '<button data-act="alignL" title="左对齐">⯇</button>' +
    '<button data-act="alignC" title="居中">≡</button>' +
    '<button data-act="alignR" title="右对齐">⯈</button>' +
    '<span class="sep"></span>' +
    '<button data-act="delRow" title="删除当前行">删行</button>' +
    '<button data-act="delCol" title="删除当前列">删列</button>';
  document.body.append(tableBar);

  barActions = {
    rowBefore: (s, d) => api.addRowBefore(s, d),
    rowAfter: (s, d) => api.addRowAfter(s, d),
    colBefore: (s, d) => api.addColumnBefore(s, d),
    colAfter: (s, d) => api.addColumnAfter(s, d),
    delRow: (s, d) => api.deleteRow(s, d),
    delCol: (s, d) => api.deleteColumn(s, d),
    rowUp: moveRow(-1),
    rowDown: moveRow(1),
    colLeft: moveColumn(-1),
    colRight: moveColumn(1),
    alignL: alignColumn("left"),
    alignC: alignColumn("center"),
    alignR: alignColumn("right"),
  };

  tableBar.addEventListener("mousedown", (event) => event.preventDefault());
  tableBar.addEventListener("click", (event) => {
    const act = event.target.closest?.("[data-act]")?.dataset.act;
    const run = barActions[act];
    if (!run || !mounted) return;
    const { view } = mounted;
    run(view.state, view.dispatch);
    view.focus();
    updateTableBar();
  });

  // 光标移动 / 内容变化时刷新位置与显隐
  mounted.view.dom.addEventListener("keyup", updateTableBar);
  mounted.view.dom.addEventListener("mouseup", updateTableBar);
  mounted.view.dom.addEventListener("focus", updateTableBar);
  document.addEventListener("scroll", updateTableBar, true);
  window.addEventListener("resize", updateTableBar);
  mounted.on("selectionChange", () => requestAnimationFrame(updateTableBar));
  mounted.on("change", () => requestAnimationFrame(updateTableBar));
  updateTableBar();
}

/* ------------------------------------------------------------ 图片右键菜单 */

let imageMenu = null;
let menuTarget = null;

function installImageMenu() {
  if (imageMenu) return;
  imageMenu = document.createElement("div");
  imageMenu.className = "np-menu";
  imageMenu.hidden = true;
  document.body.append(imageMenu);

  const close = () => {
    imageMenu.hidden = true;
    menuTarget = null;
  };

  document.addEventListener("mousedown", (event) => {
    if (imageMenu.hidden) return;
    if (event.target instanceof Node && imageMenu.contains(event.target)) return;
    close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  mounted.view.dom.addEventListener("contextmenu", (event) => {
    const block = event.target.closest?.(".milkup-image-block");
    if (!block) return;
    // posAtDOM 对块级叶子节点不稳定，直接按 DOM 反查节点位置
    let pos = -1;
    mounted.view.state.doc.descendants((child, childPos) => {
      if (pos >= 0) return false;
      if (child.type.name !== "image") return true;
      if (mounted.view.nodeDOM(childPos) === block) {
        pos = childPos;
        return false;
      }
      return true;
    });
    if (pos < 0) return;
    const node = mounted.view.state.doc.nodeAt(pos);
    if (!node || node.type.name !== "image") return;

    event.preventDefault();
    const url = node.attrs.src || "";
    const remote = /^https?:/i.test(url);
    const items = remote
      ? [["save", "保存图片到本地"], ["copyUrl", "复制图片地址"]]
      : [["reveal", "打开图片位置"], ["copyUrl", "复制图片路径"]];
    items.push(["copyImage", "复制图片"], ["deleteImage", "删除图片"]);
    imageMenu.innerHTML =
      items
        .slice(0, 2)
        .map(([act, label]) => `<button data-act="${act}">${label}</button>`)
        .join("") +
      '<span class="sep"></span>' +
      items
        .slice(2)
        .map(([act, label]) => `<button data-act="${act}">${label}</button>`)
        .join("");
    imageMenu.hidden = false;
    const box = imageMenu.getBoundingClientRect();
    imageMenu.style.left =
      Math.max(4, Math.min(event.clientX, window.innerWidth - box.width - 4)) + "px";
    imageMenu.style.top =
      Math.max(4, Math.min(event.clientY, window.innerHeight - box.height - 4)) + "px";
    menuTarget = { pos, url, alt: node.attrs.alt || "", dom: block.querySelector("img") };
  });

  imageMenu.addEventListener("click", async (event) => {
    const act = event.target.closest?.("[data-act]")?.dataset.act;
    if (!act || !menuTarget) return;
    const target = menuTarget;
    close();

    if (act === "save") {
      flashHint("正在保存图片…");
      try {
        if (!invoke) throw new Error("当前环境不支持下载图片");
        const saved = await invoke("save_image_from_url", {
          url: target.url,
          name: target.alt || null,
        });
        const relative = saved && saved.relative ? saved.relative : "";
        if (!relative) throw new Error("保存失败");
        updateImageNode(target.pos, { src: relative }, target.url);
        flashHint("已保存到本地图片目录");
      } catch (error) {
        console.error("图片保存失败", error);
        flashHint("图片保存失败：" + (error?.message || error));
      }
      return;
    }

    if (act === "copyUrl") {
      try {
        await navigator.clipboard.writeText(target.url);
        flashHint("已复制图片地址");
      } catch (error) {
        flashHint("复制失败");
      }
      return;
    }

    if (act === "copyImage") {
      try {
        const img = target.dom;
        const response = await fetch(img.src);
        const blob = await response.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
        flashHint("已复制图片");
      } catch (error) {
        console.error("复制图片失败", error);
        flashHint("复制图片失败");
      }
      return;
    }

    if (act === "reveal") {
      try {
        if (!invoke) throw new Error("当前环境不可用");
        const raw = target.url;
        let absolute = "";
        if (isRelativeRef(raw)) absolute = joinDataPath(raw);
        else if (decodeStoredPath(raw)) absolute = decodeStoredPath(raw);
        if (!absolute) throw new Error("找不到图片文件");
        const cut = Math.max(absolute.lastIndexOf("/"), absolute.lastIndexOf("\\"));
        await invoke("open_folder", { path: cut > 0 ? absolute.slice(0, cut) : absolute });
      } catch (error) {
        console.error("打开图片位置失败", error);
        flashHint("打开图片位置失败");
      }
      return;
    }

    if (act === "deleteImage") {
      const { view } = mounted;
      const node = view.state.doc.nodeAt(target.pos);
      if (!node || node.type.name !== "image") return;
      view.dispatch(view.state.tr.delete(target.pos, target.pos + node.nodeSize));
      flashHint("已删除图片");
    }
  });
}

/** 改图片节点的属性；位置失效时按原地址回找。 */
function updateImageNode(pos, attrs, expectedSrc) {
  if (!mounted) return;
  const { view } = mounted;
  const { state } = view;
  let target = pos;
  let node = state.doc.nodeAt(target);
  if (!node || node.type.name !== "image" || node.attrs.src !== expectedSrc) {
    target = -1;
    state.doc.descendants((child, childPos) => {
      if (target >= 0) return false;
      if (child.type.name === "image" && child.attrs.src === expectedSrc) {
        target = childPos;
        return false;
      }
      return true;
    });
    if (target < 0) return;
    node = state.doc.nodeAt(target);
    if (!node) return;
  }
  view.dispatch(state.tr.setNodeMarkup(target, undefined, { ...node.attrs, ...attrs }));
}
