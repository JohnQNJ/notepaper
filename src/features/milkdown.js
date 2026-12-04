/**
 * Milkdown 即时渲染（IR）编辑器。
 *
 * 阅读态由轻量 mdToHtml 渲染 #preview；编辑态懒加载 Milkdown 并挂载到
 * #milkdown-editor。Milkdown 及 gfm/表格等运行时约 760KB，必须保持动态 import，
 * 让首屏只加载主包（main.js）。
 *
 * 本模块在 Milkdown 之上补了几处「原生 DOM + ProseMirror」能力，刻意不引入
 * 官方 @milkdown/components（它们运行时依赖 Vue + CodeMirror，会把编辑器内核
 * 交给框架管理；本项目只用 Vue 渲染外壳，编辑器仍由 ProseMirror 直接持有）：
 *   1. 表格：顶层段落输入 |a|b| 后回车 → 自动建表，光标落到第一个空白单元格；
 *      选中表格时显示悬浮工具栏（增删行列、移动行列、对齐）。
 *   2. 代码块：接入 plugin-trailing 保证文档末尾总有一个空段落，回车到代码块
 *      末尾可直接退出到下方段落继续输入。
 *   3. 源码内联展开：Typora 风格——光标进入链接、图片、粗体、斜体、删除线、
 *      行内代码、`==高亮==`、标题、分隔线时，正文里直接显示对应 Markdown 源码
 *      可改；光标离开或按回车后折回渲染态，且源码不会被序列化转义。
 *      不使用任何浮层 tooltip。
 *   4. 高亮：`==文本==` 在 commonmark/gfm 里没有对应 mark，这里补了自定义
 *      schema + remark 解析/序列化，阅读态与编辑态都渲染成 <mark>。
 *   5. 空段落：过滤掉 commonmark 的 remarkPreserveEmptyLinePlugin，使空段落
 *      序列化为普通空行而非 <br /> 占位符。
 *
 * 数据流：编辑内容经 markdownUpdated 写回 note.content → 防抖保存；图片始终
 * 保持相对路径，只在渲染时由 NodeView 转成协议 URL。
 */

import { els, now } from "../lib/dom.js";
import { activeNote, scheduleSave, ui, requestPlainPaste } from "../store.js";
import { decodeStoredPath, imageSrc, isRelativeRef, joinDataPath } from "../lib/image-path.js";
import { refreshMeta, flashHint } from "../lib/hint.js";
import { invoke } from "../lib/tauri.js";
import { resolveEditorShortcut } from "../lib/shortcuts.js";
import { normalizeLang } from "../lib/highlight.js";
import "./editor-ui.css";

let editor = null;
let booting = null;
// 程序化 replaceAll 时抑制 markdownUpdated 的写回，避免切换笔记时把旧内容存错
let silent = false;
// 源码展开态：srcKind 是语法种类，srcFrom 是纯文本源码片段的起始位置（-1 未展开）
let srcKind = "";
let srcFrom = -1;
// 展开时被替换掉的其它 mark（如 ***x*** 的 emphasis），折回时补回
let srcExtraMarks = [];
// 折回源码后抑制一次自动展开的光标位置，避免「刚折回又立刻展开」的抖动
let suppressExpandAt = -1;
// 只有鼠标点在分隔线上才展开它的源码：输入规则刚建出的 <hr> 也会被选中，
// 不区分的话刚打出 `---` 就立刻被还原成源码
let hrClickPending = false;
// 块级公式同理：只有鼠标点中公式才展开（叶子节点靠选区触发，不能纯按选区判断）
let mathClickPending = false;
// 编辑器 UI 插件暴露的刷新函数（切换编辑/预览态时由外部调用）
let uiRefreshFn = null;

/** 懒加载得到的 Milkdown 运行时（分包），未进入编辑态时为 null。 */
const M = {
  core: null,
  commonmark: null,
  gfm: null,
  history: null,
  listener: null,
  utils: null,
  trailing: null,
  proseState: null,
  proseView: null,
  proseInput: null,
  tables: null,
  tokenizeCode: null,
  katex: null,
  remarkMath: null,
};

async function loadMilkdown() {
  const [
    core,
    cm,
    gfm,
    historyMod,
    listenerMod,
    utils,
    trailing,
    proseState,
    proseView,
    proseInput,
    tables,
    codeHl,
    mathMod,
    katexMod,
    _katexCss,
  ] = await Promise.all([
    import("@milkdown/core"),
    import("@milkdown/preset-commonmark"),
    import("@milkdown/preset-gfm"),
    import("@milkdown/plugin-history"),
    import("@milkdown/plugin-listener"),
    import("@milkdown/kit/utils"),
    import("@milkdown/kit/plugin/trailing"),
    import("@milkdown/kit/prose/state"),
    import("@milkdown/kit/prose/view"),
    import("@milkdown/kit/prose/inputrules"),
    import("@milkdown/kit/prose/tables"),
    import("./code-highlight.js"),
    import("remark-math"),
    import("katex"),
    import("katex/dist/katex.min.css"),
  ]);
  M.core = core;
  M.commonmark = cm;
  M.gfm = gfm;
  M.history = historyMod.history;
  M.listener = listenerMod;
  M.utils = utils;
  M.trailing = trailing.trailing;
  M.proseState = proseState;
  M.proseView = proseView;
  M.proseInput = proseInput;
  M.tables = tables;
  M.tokenizeCode = codeHl.tokenizeCode;
  M.remarkMath = mathMod.default ?? mathMod;
  M.katex = katexMod.default ?? katexMod;
}

/**
 * 编辑器装饰：代码块语法高亮 + 标记光标所在的表格单元格。
 *
 * 代码高亮用 Decoration 叠加 tok-* 类，代码本身仍是可编辑纯文本；没有采用官方
 * @milkdown/components/code-block —— 它内部依赖 Vue 与 CodeMirror，会违背项目
 * 「无框架」约定并显著撑大懒加载分包。这里复用阅读态同一套分词规则。
 *
 * 单元格标记参考官方 table-block 示例的 cell 高亮：ProseMirror 只给「区域选择」
 * 加 .selectedCell，普通光标落在单元格里没有任何标记，用户难以判断当前在哪一格。
 */
function makeEditorDecorationsPlugin(deps) {
  const { Plugin, Decoration, DecorationSet } = deps;

  return new Plugin({
    props: {
      decorations(state) {
        const decorations = [];

        // 1) 代码块语法高亮
        state.doc.descendants((node, pos) => {
          if (node.type.name !== "code_block") return true;
          const lang = normalizeLang(node.attrs.language || node.attrs.lang || "");
          const code = node.textContent;
          if (!code) return false;
          // code_block 的内容从 pos + 1 开始，文本与文档位置一一对应
          const base = pos + 1;
          for (const token of M.tokenizeCode(code, lang)) {
            decorations.push(
              Decoration.inline(base + token.from, base + token.to, { class: token.cls })
            );
          }
          return false;
        });

        // 2) 光标所在的表格单元格
        const { $from } = state.selection;
        for (let depth = $from.depth; depth > 0; depth--) {
          const name = $from.node(depth).type.name;
          if (name !== "table_cell" && name !== "table_header") continue;
          const start = $from.before(depth);
          decorations.push(
            Decoration.node(start, start + $from.node(depth).nodeSize, {
              class: "np-cell-active",
            })
          );
          break;
        }

        // 3) 展开中的源码：整体用等宽字体弱化，和普通正文区分开
        const src = readSource(state);
        if (src) {
          decorations.push(Decoration.inline(src.deco[0], src.deco[1], { class: "np-source" }));
        }

        return DecorationSet.create(state.doc, decorations);
      },
    },
  });
}

/**
 * 构造表格悬浮工具栏的 ProseMirror 插件。
 * 所有 Milkdown 依赖通过参数注入，保证本模块顶层不静态 import @milkdown/*，
 * 从而不破坏主包与懒加载分包的边界。
 */
function makeEditorUiPlugin(deps) {
  const { ctx, commandsCtx, Plugin, tables } = deps;

  let tableBar = null;
  let activeView = null;

  function ensureDom() {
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

    tableBar.addEventListener("click", (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (!act) return;
      runTableAction(act);
      if (activeView) activeView.focus();
    });

    window.addEventListener("resize", positionTableBar);
  }

  function runTableAction(act) {
    if (!activeView) return;
    const { state, dispatch } = activeView;
    const cmds = ctx.get(commandsCtx);
    if (!cmds) return;
    switch (act) {
      case "rowBefore": cmds.call("AddRowBefore"); break;
      case "rowAfter": cmds.call("AddRowAfter"); break;
      case "colBefore": cmds.call("AddColBefore"); break;
      case "colAfter": cmds.call("AddColAfter"); break;
      case "alignL": cmds.call("SetAlign", "left"); break;
      case "alignC": cmds.call("SetAlign", "center"); break;
      case "alignR": cmds.call("SetAlign", "right"); break;
      case "delRow": tables.deleteRow(state, dispatch); break;
      case "delCol": tables.deleteColumn(state, dispatch); break;
      // 行列交换直接重排表格子节点：prosemirror-tables 的 moveTableRow /
      // moveTableColumn 对 Milkdown 的表格结构会抛错（getSelectionRangeInRow
      // 取到空数组），这里自行处理，同时天然保证表头行不被挪动。
      case "rowUp": moveRowBy(state, dispatch, -1); break;
      case "rowDown": moveRowBy(state, dispatch, 1); break;
      case "colLeft": moveColBy(state, dispatch, -1); break;
      case "colRight": moveColBy(state, dispatch, 1); break;
      default: break;
    }
  }

  function tableDepth(state) {
    const $from = state.selection.$from;
    for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "table") return d;
    return 0;
  }

  function positionEl(el, x, y) {
    el.style.left = Math.max(4, Math.min(x, window.innerWidth - el.offsetWidth - 4)) + "px";
    el.style.top = Math.max(4, y) + "px";
  }

  function positionTableBar() {
    if (!activeView || !tableBar || tableBar.hidden) return;
    const t = tableDomUnderCursor(activeView);
    if (!t) return;
    const r = t.getBoundingClientRect();
    const y = r.top - tableBar.offsetHeight - 6 > 4 ? r.top - tableBar.offsetHeight - 6 : r.bottom + 6;
    positionEl(tableBar, r.left, y);
  }

  function tableDomUnderCursor(view) {
    const sel = view.state.selection;
    const c = view.coordsAtPos(sel.from);
    const tables = view.dom.querySelectorAll("table");
    for (const t of tables) {
      const r = t.getBoundingClientRect();
      if (c.left >= r.left && c.left <= r.right && c.top >= r.top && c.top <= r.bottom) return t;
    }
    return tables[0] || null;
  }

  function update(view) {
    activeView = view;
    ensureDom();
    if (!ui.editing || !tableDepth(view.state)) {
      tableBar.hidden = true;
      return;
    }
    tableBar.hidden = false;
    positionTableBar();
  }

  // 暴露给外部（切换编辑/预览态时刷新显隐）
  uiRefreshFn = () => {
    if (activeView) update(activeView);
  };

  return new Plugin({
    view(editorView) {
      activeView = editorView;
      return {
        update(view) {
          update(view);
        },
        destroy() {
          tableBar?.remove();
        },
      };
    },
  });
}

/* ---------------------------------------------------- 源码内联展开（Typora 风格） */

// 行内 mark 的源码语法。顺序即展开优先级：强标记排在弱标记前，
// 避免 ***x*** 被拆成 emphasis 后丢掉 strong。
const MARK_SOURCES = [
  { kind: "strong", mark: "strong", delim: "**", re: /^\*\*([\s\S]+?)\*\*/ },
  { kind: "strike", mark: "strike_through", delim: "~~", re: /^~~([\s\S]+?)~~/ },
  { kind: "highlight", mark: "highlight", delim: "==", re: /^==([^=\n]+)==/ },
  { kind: "inlineCode", mark: "inlineCode", delim: "`", re: /^`([^`\n]+)`/ },
  { kind: "emphasis", mark: "emphasis", delim: "*", re: /^\*(?!\*)([^*\n]+)\*/ },
];

// 链接展开后是 `[文本](url)`，内容不是「定界符 + 文本」，单独描述
const LINK_SOURCE = { kind: "link", mark: "link", re: /^\[([^\[\]\n]*)\]\(([^()\s]*)\)/ };
// 图片是行内节点（不是 mark），源码比链接多一个 `!`
const IMAGE_SOURCE = { kind: "image", re: /^!\[([^\[\]\n]*)\]\(([^()\s]*)\)/ };
// 公式也是节点：行内 `$tex$`、块级 `$$tex$$`。和链接一样不锚定结尾，
// 这样光标停在源码后面（敲了空格/继续输入）时还能回读到源码并折回
const MATH_INLINE_SOURCE = { kind: "mathInline", re: /^\$([^$\n]+)\$/ };
const MATH_BLOCK_SOURCE = { kind: "mathBlock", re: /^\$\$([^$\n]*)\$\$/ };
// 按种类的源码描述表，readSource 统一按前缀正则回读
const SOURCE_DEFS = {
  link: LINK_SOURCE,
  image: IMAGE_SOURCE,
  mathInline: MATH_INLINE_SOURCE,
  mathBlock: MATH_BLOCK_SOURCE,
};
// 分隔线展开成只含 `---` 的普通段落
const HR_TEXT_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const HEADING_MARKER_RE = /^(#{1,6})\s/;

/** 清空展开态（不触碰文档）。 */
function resetSource() {
  srcKind = "";
  srcFrom = -1;
  srcExtraMarks = [];
}

/** 取 pos 所在的指定类型块级节点（标题/分隔线的光标可能已经离开该块）。 */
function blockAt(state, pos, typeName) {
  if (pos < 0 || pos > state.doc.content.size) return null;
  const $pos = state.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name === typeName) return { node, start: $pos.start(depth) };
  }
  return null;
}

/**
 * 读取当前展开中的源码；返回 null 表示已不是合法源码形态。
 * `deco` 是要弱化显示的区间（标题只标 `# `，其余标整段源码），
 * `inside` 表示光标是否还在展开范围内。
 */
function readSource(state) {
  if (srcFrom < 0) return null;
  const sel = state.selection;
  const wrap = (from, to) => ({ from, to, inside: sel.from >= from && sel.to <= to });

  if (srcKind === "heading") {
    const block = blockAt(state, srcFrom, "heading");
    if (!block) return null;
    const marker = HEADING_MARKER_RE.exec(block.node.textContent);
    if (!marker) return null;
    const to = block.start + block.node.content.size;
    return {
      kind: srcKind,
      ...wrap(block.start, to),
      deco: [block.start, block.start + marker[0].length],
    };
  }

  if (srcKind === "hr") {
    const block = blockAt(state, srcFrom, "paragraph");
    if (!block) return null;
    const text = block.node.textContent;
    if (!HR_TEXT_RE.test(text)) return null;
    const to = block.start + text.length;
    return { kind: srcKind, ...wrap(block.start, to), deco: [block.start, to] };
  }

  const def =
    SOURCE_DEFS[srcKind] || MARK_SOURCES.find((x) => x.kind === srcKind);
  if (!def) return null;
  if (srcFrom > state.doc.content.size) return null;
  const tail = state.doc.textBetween(
    srcFrom,
    Math.min(state.doc.content.size, srcFrom + 512),
    "\n"
  );
  const m = def.re.exec(tail);
  if (!m) return null;
  const to = srcFrom + m[0].length;
  return { kind: srcKind, def, match: m, ...wrap(srcFrom, to), deco: [srcFrom, to] };
}

/** 取某个位置起始的行内节点的 marks。 */
function marksAt(state, pos) {
  const node = state.doc.nodeAt(pos);
  return node && node.isText ? node.marks : [];
}

/**
 * 把光标所在的 mark 换成可编辑源码。
 * 触发条件是光标前一个字符带该 mark —— 覆盖「点进格式内部」和「停在格式末尾」
 * 两种 Typora 场景；光标在格式左侧时不展开，免得刚渲染出来又被拆开。
 */
function expandMarkSource(view, def) {
  const { state } = view;
  const sel = state.selection;
  const type = state.schema.marks[def.mark];
  // 失焦（点标题、笔记列表、切窗口）后不再展开，否则刚折回又会被拆开
  if (!type || !sel.empty || !view.hasFocus()) return false;
  if (state.selection.$from.parent.type.name === "code_block") return false;

  const before = state.doc.resolve(sel.from).nodeBefore;
  const mark = before && type.isInSet(before.marks);
  if (!mark) return false;

  const markedBefore = (pos) => {
    const nb = pos > 0 ? state.doc.resolve(pos).nodeBefore : null;
    return !!(nb && type.isInSet(nb.marks));
  };
  const markedAfter = (pos) => {
    if (pos >= state.doc.content.size) return false;
    const na = state.doc.resolve(pos).nodeAfter;
    return !!(na && type.isInSet(na.marks));
  };

  let from = sel.from;
  while (from > 0 && markedBefore(from)) from--;
  let to = sel.from;
  while (to < state.doc.content.size && markedAfter(to)) to++;
  if (to <= from) return false;

  const text = state.doc.textBetween(from, to, "\n");
  if (!text) return false;

  const isLink = def.kind === "link";
  const source = isLink ? `[${text}](${mark.attrs.href || ""})` : def.delim + text + def.delim;
  // 内容里本身带定界符时（例如删除线文本含 `~`），源码回读会截错范围，
  // 折回时会丢字符，这种情况干脆不展开
  const round = def.re.exec(source);
  if (!round || round[0] !== source || round[1] !== text) return false;
  // 光标统一落到源码末尾：继续输入等于「离开格式」，按空格/回车即折回渲染态，
  // 要改源码内容用方向键或点击进去
  const caret = from + source.length;

  const extras = marksAt(state, from).filter((m) => m.type !== type && !m.type.spec.code);
  const tr = state.tr.replaceWith(from, to, state.schema.text(source));
  tr.setSelection(M.proseState.TextSelection.create(tr.doc, caret));
  tr.setMeta("addToHistory", false);
  srcKind = def.kind;
  srcFrom = from;
  srcExtraMarks = extras;
  view.dispatch(tr);
  return true;
}

/** 光标停在图片右侧时展开成 `![alt](src)`。 */
function expandImageSource(view) {
  const { state } = view;
  const sel = state.selection;
  if (!sel.empty || !view.hasFocus()) return false;

  const before = state.doc.resolve(sel.from).nodeBefore;
  if (!before || before.type.name !== "image") return false;

  const from = sel.from - before.nodeSize;
  const source = `![${before.attrs.alt || ""}](${before.attrs.src || ""})`;
  const tr = state.tr.replaceWith(from, sel.from, state.schema.text(source));
  tr.setSelection(M.proseState.TextSelection.create(tr.doc, from + source.length));
  tr.setMeta("addToHistory", false);
  srcKind = "image";
  srcFrom = from;
  view.dispatch(tr);
  return true;
}

/** 光标贴在内联公式右侧、或点中公式节点时展开成 `$tex$`。 */
function expandMathInlineSource(view) {
  const { state } = view;
  const sel = state.selection;
  const { NodeSelection } = M.proseState;
  if (!M.proseState || !view.hasFocus()) return false;

  let node = null;
  let from = -1;
  if (sel.empty) {
    const before = state.doc.resolve(sel.from).nodeBefore;
    if (before && before.type.name === "math_inline") {
      node = before;
      from = sel.from - before.nodeSize;
    }
  } else if (NodeSelection && sel instanceof NodeSelection && sel.node?.type.name === "math_inline") {
    node = sel.node;
    from = sel.from;
  }
  if (!node) return false;
  const tex = node.attrs.value || "";
  if (!tex) return false;

  const source = `$${tex}$`;
  const tr = state.tr.replaceWith(from, from + node.nodeSize, state.schema.text(source));
  tr.setSelection(M.proseState.TextSelection.create(tr.doc, from + source.length));
  tr.setMeta("addToHistory", false);
  srcKind = "mathInline";
  srcFrom = from;
  view.dispatch(tr);
  return true;
}

/**
 * 把块级公式换成只含 `$$tex$$` 的段落。
 * 触发方式有两种：点中公式节点（NodeSelection），或光标落在公式内部。
 */
function expandMathBlockSource(view) {
  const { state } = view;
  const sel = state.selection;
  if (!M.proseState || !view.hasFocus()) return false;
  if (!mathClickPending) return false;
  const { NodeSelection } = M.proseState;

  let blockStart = -1;
  let blockEnd = -1;
  let tex = "";
  if (sel.empty && sel.$from.parent.type.name === "math_block") {
    blockStart = sel.$from.before();
    blockEnd = blockStart + sel.$from.parent.nodeSize;
    tex = sel.$from.parent.attrs.value || "";
  } else if (sel.empty && !sel.$from.parent.inlineContent) {
    // 点块级叶子节点拿到的是 GapCursor，节点在游标前后
    const $pos = sel.$from;
    const target =
      $pos.nodeAfter?.type.name === "math_block"
        ? { node: $pos.nodeAfter, start: $pos.pos }
        : $pos.nodeBefore?.type.name === "math_block"
          ? { node: $pos.nodeBefore, start: $pos.pos - $pos.nodeBefore.nodeSize }
          : null;
    if (!target) return false;
    blockStart = target.start;
    blockEnd = blockStart + target.node.nodeSize;
    tex = target.node.attrs.value || "";
  } else if (NodeSelection && sel instanceof NodeSelection && sel.node?.type.name === "math_block") {
    blockStart = sel.from;
    blockEnd = sel.to;
    tex = sel.node.attrs.value || "";
  } else {
    return false;
  }
  // 段落里放不下换行，多行公式保持节点形态
  if (/[\n\r]/.test(tex)) return false;

  const source = `$$${tex}$$`;
  const paragraph = state.schema.nodes.paragraph.create(null, state.schema.text(source));
  const tr = state.tr.replaceWith(blockStart, blockEnd, paragraph);
  // 光标停在 `$$` 之间，方便直接接着写公式（回车折回）
  tr.setSelection(
    M.proseState.TextSelection.create(tr.doc, blockStart + 3 + tex.length)
  );
  tr.setMeta("addToHistory", false);
  srcKind = "mathBlock";
  srcFrom = blockStart + 1;
  view.dispatch(tr);
  return true;
}

/** 光标进入标题时把 `#` 标记插回标题内容前面。 */
function expandHeadingSource(view) {
  const { state } = view;
  const sel = state.selection;
  if (!sel.empty || !view.hasFocus()) return false;

  const { $from } = sel;
  let depth = 0;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === "heading") {
      depth = d;
      break;
    }
  }
  if (!depth) return false;

  const marker = "#".repeat($from.node(depth).attrs.level || 1) + " ";
  const start = $from.start(depth);
  const tr = state.tr.insertText(marker, start);
  tr.setSelection(M.proseState.TextSelection.create(tr.doc, sel.from + marker.length));
  tr.setMeta("addToHistory", false);
  srcKind = "heading";
  srcFrom = start;
  view.dispatch(tr);
  return true;
}

/** 选中分隔线节点时把它换成只含 `---` 的普通段落。 */
function expandHrSource(view) {
  const { state } = view;
  const sel = state.selection;
  const { NodeSelection } = M.proseState;
  if (!NodeSelection || !(sel instanceof NodeSelection) || !view.hasFocus()) return false;
  if (!sel.node || sel.node.type.name !== "hr" || !hrClickPending) return false;

  const text = "---";
  const paragraph = state.schema.nodes.paragraph.create(null, state.schema.text(text));
  const tr = state.tr.replaceWith(sel.from, sel.to, paragraph);
  tr.setSelection(M.proseState.TextSelection.create(tr.doc, sel.from + text.length));
  tr.setMeta("addToHistory", false);
  srcKind = "hr";
  // +1 跳过段落自身的起始位置，和展开源码里其它 kind 一样记「内容起点」
  srcFrom = sel.from + 1;
  view.dispatch(tr);
  return true;
}

/** 光标停住时按优先级尝试展开：链接 → 图片/公式 → 行内 mark → 标题。 */
function expandAtCaret(view) {
  if (!view.hasFocus()) return false;
  if (expandMarkSource(view, LINK_SOURCE)) return true;
  if (expandImageSource(view)) return true;
  if (expandMathInlineSource(view)) return true;
  for (const def of MARK_SOURCES) if (expandMarkSource(view, def)) return true;
  if (expandMathBlockSource(view)) return true;
  return expandHeadingSource(view);
}

/** 把 mark/链接/图片的源码折回渲染态。 */
function collapseMarkSource(view, src, caretAtEnd) {
  const { state } = view;
  const schema = state.schema;
  const m = src.match;
  if (!m[1]) return false;

  let node = null;
  if (src.kind === "link") {
    if (!m[2] || !schema.marks.link) return false;
    node = schema.text(m[1], [schema.marks.link.create({ href: m[2] }), ...srcExtraMarks]);
  } else {
    const type = schema.marks[src.def.mark];
    if (!type) return false;
    node = schema.text(m[1], [type.create(), ...srcExtraMarks]);
  }
  srcExtraMarks = [];

  const tr = state.tr.replaceWith(src.from, src.to, node);
  if (caretAtEnd) placeCaretAtEnd(tr, src.from + node.nodeSize);
  tr.setMeta("addToHistory", false);
  view.dispatch(tr);
  return true;
}

/** 把 `![alt](src)` 源码折回图片节点。 */
function collapseImageSource(view, src, caretAtEnd) {
  const { state } = view;
  const type = state.schema.nodes.image;
  const m = src.match;
  if (!type || !m[2]) return false;

  // attrs 都声明了 validate:'string'，title 不能传 null
  const node = type.create({ src: m[2], alt: m[1], title: "" });
  const tr = state.tr.replaceWith(src.from, src.to, node);
  if (caretAtEnd) placeCaretAtEnd(tr, src.from + node.nodeSize);
  tr.setMeta("addToHistory", false);
  view.dispatch(tr);
  return true;
}

/** 去掉标题里的 `#` 标记；顺手把标记数量变化同步成标题级别。 */
function collapseHeadingSource(view, src, caretAtEnd) {
  const { state } = view;
  const block = blockAt(state, src.from, "heading");
  if (!block) return false;
  const marker = /^(#{1,6})\s?/.exec(block.node.textContent);
  if (!marker) return false;

  const start = block.start;
  const tr = state.tr.delete(start, start + marker[0].length);
  const level = marker[1].length;
  if (level !== block.node.attrs.level) {
    tr.setNodeMarkup(start - 1, undefined, { ...block.node.attrs, level });
  }

  // 非「回车折回」时不动光标：删除标记后 ProseMirror 会自动把光标往前推
  if (caretAtEnd) {
    placeCaretAtEnd(tr, start + Math.max(0, block.node.content.size - marker[0].length));
  }
  tr.setMeta("addToHistory", false);
  view.dispatch(tr);
  return true;
}

/** 把 `---` 段落折回分隔线节点。 */
function collapseHrSource(view, src) {
  const { state } = view;
  const block = blockAt(state, src.from, "paragraph");
  const type = state.schema.nodes.hr;
  if (!block || !type) return false;

  const start = block.start;
  const end = start + block.node.content.size;
  const tr = state.tr.replaceWith(start - 1, end + 1, type.create());
  // 分隔线在文档末尾时后面没有可放光标的文本块，补一个空段落
  if (!tr.doc.resolve(start).parent.inlineContent) {
    tr.insert(start, state.schema.nodes.paragraph.create());
  }
  tr.setSelection(M.proseState.TextSelection.create(tr.doc, start));
  tr.setMeta("addToHistory", false);
  view.dispatch(tr);
  return true;
}

/** 把公式源码折回 math_inline / math_block 节点。 */
function collapseMathSource(view, src, caretAtEnd) {
  const { state } = view;
  const m = src.match;
  if (!m) return false;

  if (src.kind === "mathBlock") {
    const block = blockAt(state, src.from, "paragraph");
    const type = state.schema.nodes.math_block;
    if (!block || !type) return false;
    const start = block.start;
    const end = start + block.node.content.size;
    const tr = state.tr.replaceWith(start - 1, end + 1, type.create({ value: m[1] }));
    if (!tr.doc.resolve(start).parent.inlineContent) {
      tr.insert(start, state.schema.nodes.paragraph.create());
    }
    if (caretAtEnd) placeCaretAtEnd(tr, start);
    tr.setMeta("addToHistory", false);
    view.dispatch(tr);
    return true;
  }

  const type = state.schema.nodes.math_inline;
  if (!type || !m[1]) return false;
  const node = type.create({ value: m[1] });
  const tr = state.tr.replaceWith(src.from, src.to, node);
  if (caretAtEnd) placeCaretAtEnd(tr, src.from + node.nodeSize);
  tr.setMeta("addToHistory", false);
  view.dispatch(tr);
  return true;
}

/** 把光标放到 end，并抑制该位置的自动展开。 */
function placeCaretAtEnd(tr, end) {
  tr.setSelection(M.proseState.TextSelection.create(tr.doc, end));
  suppressExpandAt = end;
}

/**
 * 把展开中的源码折回渲染态。
 * caretAtEnd=true 时光标停到折回后的内容末尾（回车折回用），否则保留原有光标。
 * 不写入撤销历史，避免 Ctrl+Z 变成展开/折回的开关。
 */
function collapseSource(view, caretAtEnd) {
  const src = readSource(view.state);
  const kind = src ? src.kind : srcKind;
  resetSource();
  if (!src) return false;
  suppressExpandAt = -1;

  if (kind === "heading") return collapseHeadingSource(view, src, caretAtEnd);
  if (kind === "hr") return collapseHrSource(view, src);
  if (kind === "image") return collapseImageSource(view, src, caretAtEnd);
  if (kind === "mathInline" || kind === "mathBlock") return collapseMathSource(view, src, caretAtEnd);
  return collapseMarkSource(view, src, caretAtEnd);
}

/** 光标/内容变化后的展开与折回判断。 */
function checkSource(view) {
  if (!view || view.isDestroyed || !ui.editing) return;
  const { state } = view;
  const sel = state.selection;

  if (srcFrom >= 0) {
    const src = readSource(state);
    if (!src) {
      resetSource();
      return;
    }
    // 光标跑出源码范围（按空格、方向键、点击别处）→ 折回渲染态
    if (!src.inside) collapseSource(view, false);
    return;
  }

  if (suppressExpandAt >= 0) {
    if (sel.empty && sel.from === suppressExpandAt) return;
    suppressExpandAt = -1;
  }

  // 分隔线/公式是叶子或原子节点，点中后是 NodeSelection，只能这样触发展开
  if (!sel.empty) {
    expandHrSource(view) || expandMathInlineSource(view) || expandMathBlockSource(view);
    return;
  }
  expandAtCaret(view);
}

/** 折回展开中的源码（切换笔记、退出编辑态前调用）。 */
function collapseSourceNow() {
  if (!editor || srcFrom < 0) return;
  const { editorViewCtx } = M.core;
  editor.action((ctx) => {
    collapseSource(ctx.get(editorViewCtx), false);
  });
}

/**
 * 源码内联展开插件：每次视图更新后判断光标是否该展开/折回。
 * 这些格式在 Milkdown 里是 mark 或叶子节点，挂不了 NodeView，所以直接改写文档来
 * 模拟 Typora 的内联源码；展开与折回都标了 addToHistory:false。
 */
function makeInlineSourcePlugin(deps) {
  const { Plugin } = deps;
  let scheduled = false;

  return new Plugin({
    view(editorView) {
      // 焦点离开编辑器（点笔记列表、标题、切到别的窗口）时折回源码，
      // 顺带触发一次内容写回，避免展开态下未折叠的源码丢失或未存盘。
      const onBlur = () => {
        queueMicrotask(() => {
          if (srcFrom >= 0) collapseSourceNow();
        });
      };
      editorView.dom.addEventListener("blur", onBlur);
      // 记下「刚点过分隔线」，只在这种情况展开 <hr> 的源码
      const onMouseDown = (event) => {
        if (!(event.target instanceof HTMLElement) || event.target.tagName !== "HR") return;
        hrClickPending = true;
        // 选中分隔线不一定会触发 update（选区没变化时 ProseMirror 不派发事务），
        // 所以这里自己排一次检查
        queueMicrotask(() => checkSource(editorView));
        setTimeout(() => {
          hrClickPending = false;
        }, 0);
      };
      editorView.dom.addEventListener("mousedown", onMouseDown);
      // 块级公式放在 click 里展开：mousedown 展开会被紧接着的鼠标选区同步覆盖掉
      const onClick = (event) => {
        if (!(event.target instanceof HTMLElement)) return;
        if (!event.target.closest('div[data-type="math_block"]')) return;
        mathClickPending = true;
        checkSource(editorView);
        setTimeout(() => {
          mathClickPending = false;
        }, 0);
      };
      editorView.dom.addEventListener("click", onClick);
      return {
        update() {
          if (scheduled) return;
          scheduled = true;
          // update 里直接 dispatch 会重入，放到微任务
          queueMicrotask(() => {
            scheduled = false;
            checkSource(editorView);
          });
        },
        destroy() {
          editorView.dom.removeEventListener("blur", onBlur);
          editorView.dom.removeEventListener("mousedown", onMouseDown);
        },
      };
    },
  });
}

/**
 * 把 Milkdown 的空段落占位符 `<br />` 还原成真正的空行。
 *
 * commonmark 的 paragraphSchema 序列化空段落时会写出 EMPTY_LINE_PLACEHOLDER
 * （见 preset-commonmark/src/node/paragraph.ts），以便重新加载时由
 * remarkPreserveEmptyLinePlugin 折回空段落。但这样存盘的 Markdown 会混入
 * `<br />`，阅读态里还会被转义成可见文本。Markdown 本身无法表达空段落，
 * 所以这里直接丢掉占位行（连同其前一行空行），退回纯 `\n` 分隔。
 *
 * 围栏代码块内的内容原样保留，避免误删代码里的 `<br />`。
 */
function normalizeMarkdown(markdown) {
  const lines = String(markdown || "").split("\n");
  const out = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (!inFence && /^[ \t]*<br\s*\/?>[ \t]*$/i.test(line)) {
      if (out.length && out[out.length - 1] === "") out.pop();
      continue;
    }
    // 表格单元格里的公式会被 remark 当成需要转义的文本，序列化成 `\$d\$`，
    // 重新载入就不再是公式了；这里还原回 `$d$`
    out.push(inFence ? line : line.replace(/\\\$/g, "$"));
  }
  return out.join("\n");
}

/* ------------------------------------------------------- `==高亮==` 自定义 mark */

// remark 解析出来的自定义 mdast 节点类型，名称与 mark 一致
const HIGHLIGHT_NODE = "highlight";

/**
 * 序列化 `==文本==`。
 * remark-stringify 不认识自定义节点，必须注册 handler，否则序列化时直接抛错。
 */
function toMarkdownHighlight(node, _parent, state, info) {
  const exit = state.enter(HIGHLIGHT_NODE);
  const tracker = state.createTracker(info);
  let value = tracker.move("==");
  value += tracker.move(
    state.containerPhrasing(node, { before: value, after: "==", ...tracker.current() })
  );
  value += tracker.move("==");
  exit();
  return value;
}

/** 把 mdast 文本节点里的 `==文本==` 拆成 highlight 节点（行内代码等内容无 children，不受影响）。 */
function splitHighlightNodes(nodes) {
  const out = [];
  for (const node of nodes) {
    if (node.type === "text" && typeof node.value === "string" && node.value.includes("==")) {
      out.push(...splitHighlightText(node.value));
      continue;
    }
    if (node.children) node.children = splitHighlightNodes(node.children);
    out.push(node);
  }
  return out;
}

function splitHighlightText(value) {
  const parts = [];
  let cursor = 0;
  while (cursor < value.length) {
    const open = value.indexOf("==", cursor);
    if (open < 0) break;
    const close = value.indexOf("==", open + 2);
    if (close < 0) break;
    const inner = value.slice(open + 2, close);
    if (!inner || inner.includes("\n")) {
      cursor = open + 2;
      continue;
    }
    if (open > cursor) parts.push({ type: "text", value: value.slice(cursor, open) });
    parts.push({ type: HIGHLIGHT_NODE, children: [{ type: "text", value: inner }] });
    cursor = close + 2;
  }
  if (!parts.length) return [{ type: "text", value }];
  if (cursor < value.length) parts.push({ type: "text", value: value.slice(cursor) });
  return parts;
}

/**
 * remark 插件：解析 `==x==` 并补上序列化扩展。
 * 序列化扩展要挂到 processor 的 data 上——remark-stringify 的 compiler 在
 * stringify 时才读 `toMarkdownExtensions`，此时插件已经挂载完成。
 */
function remarkHighlight() {
  const self = this;
  const prev = self.data("toMarkdownExtensions") || [];
  self.data("toMarkdownExtensions", [
    ...prev,
    { handlers: { [HIGHLIGHT_NODE]: toMarkdownHighlight } },
  ]);

  return (tree) => {
    if (tree.children) tree.children = splitHighlightNodes(tree.children);
  };
}

/**
 * 输入规则是否可以把刚输入的 Markdown 语法转成 mark。
 * 代码块里不转；行内代码里的字符（用户用反引号包住的 `==`、`[x](y)` 等）也保持字面量。
 */
function canConvertInline(state) {
  const { $from } = state.selection;
  if ($from.parent.type.name === "code_block") return false;
  const marks = state.storedMarks ?? $from.marks();
  return !marks.some((mark) => mark.type.spec.code);
}

async function createEditor() {
  await loadMilkdown();

  const { Editor, rootCtx, defaultValueCtx, commandsCtx } = M.core;
  const { commonmark, imageSchema } = M.commonmark;
  const { gfm } = M.gfm;
  const { listener, listenerCtx } = M.listener;
  const { $view, $prose, $inputRule } = M.utils;
  const { Plugin } = M.proseState;

  const imageNode = imageSchema && (imageSchema.node || imageSchema);

  // 图片右键菜单：网络图片可保存到本地（改相对路径），本地图片可打开所在目录
  const imageMenu = document.createElement("div");
  imageMenu.className = "np-menu";
  imageMenu.hidden = true;
  document.body.append(imageMenu);

  let menuImage = null;
  const closeImageMenu = () => {
    imageMenu.hidden = true;
    menuImage = null;
  };
  const openImageMenu = (event, target) => {
    menuImage = target;
    const remote = /^https?:/i.test(target.url);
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
    const left = Math.max(4, Math.min(event.clientX, window.innerWidth - box.width - 4));
    const top = Math.max(4, Math.min(event.clientY, window.innerHeight - box.height - 4));
    imageMenu.style.left = left + "px";
    imageMenu.style.top = top + "px";
  };

  document.addEventListener("mousedown", (event) => {
    if (imageMenu.hidden) return;
    if (event.target instanceof Node && imageMenu.contains(event.target)) return;
    closeImageMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeImageMenu();
  });

  const updateImageNode = (pos, src, expectedSrc) => {
    if (!editor) return;
    editor.action((ctx) => {
      const view = ctx.get(M.core.editorViewCtx);
      const { state } = view;
      let target = pos;
      let node = state.doc.nodeAt(target);
      // 右键菜单停留期间文档可能已经变化，位置对不上就按图片地址回找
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
      view.dispatch(state.tr.setNodeMarkup(target, undefined, { ...node.attrs, src }));
    });
  };

  imageMenu.addEventListener("click", async (event) => {
    const act = event.target.closest?.("[data-act]")?.dataset.act;
    if (!act || !menuImage) return;
    const target = menuImage;
    closeImageMenu();

    if (act === "save") {
      flashHint("正在保存图片…");
      try {
        if (!invoke) throw new Error("当前环境不支持下载图片");
        const saved = await invoke("save_image_from_url", { url: target.url, name: target.alt || null });
        const relative = saved && saved.relative ? saved.relative : "";
        if (!relative) throw new Error("保存失败");
        updateImageNode(target.pos, relative, target.url);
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
        const response = await fetch(target.dom.src);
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
      if (!editor) return;
      editor.action((ctx) => {
        const view = ctx.get(M.core.editorViewCtx);
        const node = view.state.doc.nodeAt(target.pos);
        if (!node || node.type.name !== "image") return;
        view.dispatch(view.state.tr.delete(target.pos, target.pos + node.nodeSize));
      });
      flashHint("已删除图片");
    }
  });

  const imageView = $view(imageNode, () => (node, view, getPos) => {
    const img = document.createElement("img");
    img.src = imageSrc(node.attrs.src || "");
    img.alt = node.attrs.alt || "";
    if (node.attrs.title) img.title = node.attrs.title;
    img.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openImageMenu(event, {
        pos: getPos(),
        url: node.attrs.src || "",
        alt: node.attrs.alt || "",
        dom: img,
      });
    });
    return { dom: img, ignoreMutation: () => true };
  });

  const editorUi = $prose((ctx) =>
    makeEditorUiPlugin({ ctx, commandsCtx, Plugin, tables: M.tables })
  );

  const editorDecorations = $prose(() =>
    makeEditorDecorationsPlugin({
      Plugin,
      Decoration: M.proseView.Decoration,
      DecorationSet: M.proseView.DecorationSet,
    })
  );

  const inlineSource = $prose(() => makeInlineSourcePlugin({ Plugin }));

  // `==高亮==`：commonmark / gfm 都没有对应 mark，必须自定义 schema，
  // 并给 remark 补上解析与序列化，否则 `==` 只会存成会被转义的纯文本。
  const highlightSchema = M.utils.$markSchema(HIGHLIGHT_NODE, () => ({
    parseDOM: [{ tag: "mark" }],
    toDOM: () => ["mark", 0],
    parseMarkdown: {
      match: (node) => node.type === HIGHLIGHT_NODE,
      runner: (state, node, markType) => {
        if (state.hasMark(markType)) {
          state.next(node.children);
          return;
        }
        state.openMark(markType);
        state.next(node.children);
        state.closeMark(markType);
      },
    },
    toMarkdown: {
      match: (mark) => mark.type.name === HIGHLIGHT_NODE,
      runner: (state, mark) => {
        state.withMark(mark, HIGHLIGHT_NODE);
      },
    },
  }));
  const highlightRemark = M.utils.$remark("highlightRemark", () => remarkHighlight);

  // 手写 `==文本==` 后自动变成高亮
  const highlightInputRule = $inputRule(() => {
    const { InputRule } = M.proseInput;
    return new InputRule(/==([^=\n]+)==$/, (state, match, start, end) => {
      if (srcFrom >= 0) return null;
      if (!canConvertInline(state)) return null;
      const type = state.schema.marks[HIGHLIGHT_NODE];
      if (!type) return null;
      return state.tr
        .replaceWith(start, end, state.schema.text(match[1], [type.create()]))
        .setStoredMarks([]);
    });
  });

  // 手写 `[文本](url)` 后自动变成真正的链接。
  // 不加这条规则时，输入的语法会留在文档里当纯文本，序列化时被转义成
  // `\[文本]\(url)`，看起来就像「链接被转义了」。
  // `![alt](src)` → 图片节点。不用 commonmark 自带的 insertImageInputRule：
  // 它的正则没有锚定结尾，敲空格时会把 `![x](a.png) ` 里除首字符外的部分整段吃掉，
  // 留下一个孤零零的 `!`；这里补上 `$` 锚定，并在源码展开态里禁用。
  const imageInputRule = $inputRule(() => {
    const { InputRule } = M.proseInput;
    return new InputRule(/!\[([^\[\]\n]*)\]\(([^()\s]*)\)$/, (state, match, start, end) => {
      if (srcFrom >= 0) return null;
      if (!canConvertInline(state)) return null;
      const type = state.schema.nodes.image;
      if (!type) return null;
      return state.tr.replaceWith(start, end, type.create({ src: match[2], alt: match[1], title: "" }));
    });
  });

  // 链接/图片地址里手打 `_x_` 不能被转成斜体，否则 `.../_astro/HTML_CSS_...`
  // 这类地址会把下划线吃掉。这条规则必须排在 commonmark 之前才能抢到处理权。
  const urlEmphasisGuard = $inputRule(() => {
    const { InputRule } = M.proseInput;
    const guard = /!?\[[^\]\n]*\]\([^)\s]*$/;
    return new InputRule(/(?:^|[^_])(_{1,2}[^_\n]+_{1,2})$/, (state, match, start, end) => {
      if (srcFrom >= 0) return null;
      const before = state.doc.textBetween(Math.max(0, start - 200), start, "\n");
      if (!guard.test(before)) return null;
      return state.tr.insertText(match[0].slice(-1), end);
    });
  });

  const linkInputRule = $inputRule(() => {
    const { InputRule } = M.proseInput;
    return new InputRule(/\[([^\]\n]+)\]\(([^()\s]+)\)$/, (state, match, start, end) => {
      // 源码展开态里不能再触发，否则会把正在编辑的 URL 提前折成链接、吞掉刚输入的字符
      if (srcFrom >= 0) return null;
      // 代码块/行内代码里不转换
      if (!canConvertInline(state)) return null;
      // `![alt](src)` 交给图片规则，链接规则抢先把 `[alt](src)` 转掉会留下一个多余的 `!`
      if (start > 0 && state.doc.textBetween(start - 1, start) === "!") return null;
      const linkType = state.schema.marks.link;
      if (!linkType) return null;
      const [, label, href] = match;
      // setStoredMarks([]) 很关键：转换后光标停在链接末尾，若不清空存储标记，
      // 接下来输入的空格和文字会继续继承 link mark，整段被吞进链接里。
      // ProseMirror 的 addStep 会把 storedMarks 置空，所以只影响紧随其后的输入。
      return state.tr
        .replaceWith(start, end, state.schema.text(label, [linkType.create({ href })]))
        .setStoredMarks([]);
    });
  });

  // 公式输入规则：不复用 plugin-math 自带的两条，它们不看源码展开态，
  // 会在 `$$x$$` 这类源码里把中间的 `$x$` 提前吃成行内公式
  const mathInlineInputRule = $inputRule(() => {
    const { InputRule } = M.proseInput;
    return new InputRule(/\$([^$\n]+)\$$/, (state, match, start, end) => {
      if (srcFrom >= 0 || !canConvertInline(state)) return null;
      const type = state.schema.nodes.math_inline;
      // 内容首尾是空格的不算公式，避免「$5 和 $10」
      if (!type || /^\s|\s$/.test(match[1])) return null;
      return state.tr.replaceWith(start, end, type.create({ value: match[1] }));
    });
  });

  const mathBlockInputRule = $inputRule(() => {
    const { InputRule } = M.proseInput;
    return new InputRule(/^\$\$\s$/, (state, match, start, end) => {
      if (srcFrom >= 0 || !canConvertInline(state)) return null;
      const type = state.schema.nodes.math_block;
      if (!type) return null;
      // 直接换成只含 `$$$$` 的源码段落并进入展开态，比先建节点再等选区触发更稳
      const $from = state.doc.resolve(start);
      const blockStart = $from.before($from.depth);
      const blockEnd = $from.after($from.depth);
      const paragraph = state.schema.nodes.paragraph.create(null, state.schema.text("$$$$"));
      const tr = state.tr.replaceWith(blockStart, blockEnd, paragraph);
      tr.setSelection(M.proseState.TextSelection.create(tr.doc, blockStart + 3));
      srcKind = "mathBlock";
      srcFrom = blockStart + 1;
      return tr;
    });
  });

  // 兜底：光标停在格式末尾时输入空格，空格不应继承该 mark。
  // 覆盖「点进已有链接再把光标挪到末尾」这类不经过输入规则的路径。
  const markBoundary = $prose(() => {
    const { Plugin: P } = M.proseState;
    return new P({
      props: {
        handleTextInput(view, from, to, text) {
          if (text !== " " || from !== to) return false;
          const { state } = view;
          const $pos = state.doc.resolve(from);
          const before = $pos.nodeBefore;
          if (!before || !before.marks.length) return false;
          // 只处理「在这里结束」的 mark：光标后面还有同样 mark 说明空格在格式内部
          const live = before.marks.filter(
            (mark) => !$pos.nodeAfter || !mark.type.isInSet($pos.nodeAfter.marks)
          );
          if (!live.length) return false;

          let tr = state.tr.insertText(" ", from, to);
          for (const mark of live) tr = tr.removeMark(from, from + 1, mark.type);
          view.dispatch(tr);
          return true;
        },
      },
    });
  });

  // 公式：remark-math 负责 `$...$` / `$$...$$` 的解析与序列化，KaTeX 负责渲染。
  // 没有用 @milkdown/plugin-math —— 它停在 7.5.9，与 7.23 的 ctx 不兼容
  const mathInlineSchema = M.utils.$nodeSchema("math_inline", () => ({
    group: "inline",
    inline: true,
    atom: true,
    attrs: { value: { default: "" } },
    parseDOM: [
      {
        tag: 'span[data-type="math_inline"]',
        getAttrs: (el) => ({ value: el.dataset.value ?? "" }),
      },
    ],
    toDOM: (node) => {
      const span = document.createElement("span");
      span.dataset.type = "math_inline";
      span.dataset.value = node.attrs.value;
      M.katex.render(node.attrs.value, span, { throwOnError: false });
      return span;
    },
    parseMarkdown: {
      match: (node) => node.type === "inlineMath",
      runner: (state, node, type) => {
        state.addNode(type, { value: node.value });
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === "math_inline",
      runner: (state, node) => {
        state.addNode("inlineMath", undefined, node.attrs.value);
      },
    },
  }));

  const mathBlockSchema = M.utils.$nodeSchema("math_block", () => ({
    group: "block",
    atom: true,
    defining: true,
    isolating: true,
    marks: "",
    attrs: { value: { default: "" } },
    parseDOM: [
      {
        tag: 'div[data-type="math_block"]',
        preserveWhitespace: "full",
        getAttrs: (el) => ({ value: el.dataset.value ?? "" }),
      },
    ],
    toDOM: (node) => {
      const div = document.createElement("div");
      div.dataset.type = "math_block";
      div.dataset.value = node.attrs.value;
      M.katex.render(node.attrs.value, div, { throwOnError: false, displayMode: true });
      return div;
    },
    parseMarkdown: {
      match: (node) => node.type === "math",
      runner: (state, node, type) => {
        state.addNode(type, { value: node.value });
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === "math_block",
      runner: (state, node) => {
        state.addNode("math", undefined, node.attrs.value);
      },
    },
  }));

  const mathRemark = M.utils.$remark("npMath", () => M.remarkMath);

  const instance = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, els.milkdownEditor);
      ctx.set(defaultValueCtx, activeNote() ? activeNote().content : "");
      ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
        if (silent) return;
        // 源码展开态里是纯文本源码，序列化会被转义成 `\[文本](url)` / `\*\*文本\*\*`。
        // 折回时会重新触发一次写回，所以这里先跳过，避免把转义结果存进笔记。
        if (srcFrom >= 0) return;
        const note = activeNote();
        if (!note) return;
        note.content = normalizeMarkdown(markdown);
        note.updatedAt = now();
        refreshMeta(note);
        scheduleSave();
      });
    })
    .use(urlEmphasisGuard)
    .use(commonmark)
    .use(gfm)
    .use(mathInlineSchema)
    .use(mathBlockSchema)
    .use(mathRemark)
    .use(highlightSchema)
    .use(highlightRemark)
    .use(M.history)
    .use(listener)
    .use(M.trailing)
    .use(imageView)
    .use(editorUi)
    .use(editorDecorations)
    // commonmark 定义了 insertImageInputRule 却没挂进 preset（7.23.1），
    // 不补挂的话手写 `![alt](url)` 只会被下面的链接规则吃掉，永远变不成图片
    .use(imageInputRule)
    .use(linkInputRule)
    .use(highlightInputRule)
    .use(mathInlineInputRule)
    .use(mathBlockInputRule)
    .use(markBoundary)
    .use(inlineSource)
    .create();

  // 快捷键与任务勾选都挂在编辑器容器上（快捷键需捕获阶段，注册在 document）
  document.addEventListener("keydown", onMilkdownShortcut, true);
  els.milkdownEditor.addEventListener("click", onMilkdownClick);

  const pm = els.milkdownEditor.querySelector(".ProseMirror");
  if (pm) pm.classList.add("preview"); // 复用 .preview 的排版与主题样式

  return instance;
}

/** 懒创建编辑器；并发调用共享同一个创建过程。 */
export async function ensureMilkdown() {
  if (editor) return editor;
  if (!booting) booting = createEditor().then((instance) => (editor = instance));
  return booting;
}

/** 编辑器是否已就绪（粘贴等场景据此判断能否直接插入）。 */
export function isMilkdownReady() {
  return !!editor;
}

/** 用 Markdown 整体替换编辑器内容（切换笔记时使用）。 */
export function setMilkdownContent(markdown) {
  if (!editor) return;
  resetSource();
  suppressExpandAt = -1;
  silent = true;
  try {
    editor.action(M.utils.replaceAll(markdown));
  } finally {
    Promise.resolve().then(() => {
      silent = false;
    });
  }
}

/** 让编辑器获得焦点。 */
export function focusMilkdown() {
  if (!editor) return;
  const { editorViewCtx } = M.core;
  editor.action((ctx) => {
    ctx.get(editorViewCtx).focus();
  });
}

/** 切换编辑/预览态后，刷新浮层 UI 的显隐。 */
export function refreshEditorUi() {
  if (uiRefreshFn) uiRefreshFn();
}

/** 在当前光标/选区处插入一段 Markdown（会被解析为对应节点）。 */
export function insertMilkdownMarkdown(md, inline) {
  if (!editor) return;
  editor.action(M.utils.insert(md, inline));
}

/**
 * 按纯文本插入（不经过 Markdown 解析）。
 * 粘贴网址必须走这里：解析成 Markdown 会被 gfm 自动识别成链接，
 * 与「先展开图片源码再粘地址」的操作冲突。
 */
export function insertMilkdownText(text) {
  if (!editor) return;
  const { editorViewCtx } = M.core;
  const raw = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { state } = view;
    const { from, to } = state.selection;
    const lines = raw.split("\n");
    const tr = state.tr;
    tr.insertText(lines[0], from, to);
    let pos = from + lines[0].length;
    for (let i = 1; i < lines.length; i += 1) {
      // 拆段：拆完新段落的内容起点在 pos + 2
      tr.split(pos, 1, [{ type: state.schema.nodes.paragraph }]);
      pos += 2;
      if (lines[i]) {
        tr.insertText(lines[i], pos);
        pos += lines[i].length;
      }
    }
    view.dispatch(tr.scrollIntoView());
  });
}

/** 用 Markdown 替换指定范围（选中文本转链接等）。 */
export function replaceMilkdownRange(md, range) {
  if (!editor) return;
  editor.action(M.utils.replaceRange(md, range));
}

/** 读取当前选区文本与范围，供粘贴智能链接判断使用。 */
export function getMilkdownSelection() {
  if (!editor) return null;
  const { editorViewCtx } = M.core;
  let result = null;
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { from, to } = view.state.selection;
    result = { from, to, text: view.state.doc.textBetween(from, to, "\n") };
  });
  return result;
}

/** 执行 Milkdown 命令（命令名来自 @milkdown/preset-*）。 */
export function callMilkdownCommand(key, payload) {
  if (!editor) return;
  editor.action(M.utils.callCommand(key, payload));
}

/**
 * 在文档里定位一段文本的起始位置。
 * 不能直接用选区坐标推：全选（AllSelection）时 sel.from 是文本块边界而不是正文位置，
 * 插入后拿不到真实起点。这里按文本块内容直接找，最稳。
 */
function locateText(doc, text) {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (!node.isTextblock) return true;
    const idx = node.textBetween(0, node.content.size, "\n").indexOf(text);
    if (idx < 0) return true;
    found = pos + 1 + idx;
    return false;
  });
  return found;
}

/**
 * Ctrl+K：在光标处插入源码形态的 `[文本](url)`，并选中 URL 部分方便直接粘贴。
 * 插入后保持展开态，光标离开或按空格/回车时折回渲染好的链接。
 */
function insertLinkSource() {
  if (!editor) return;
  const { editorViewCtx } = M.core;
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { state } = view;
    const sel = state.selection;
    // 标签里不能带方括号/圆括号，否则源码正则认不出来
    const label = state.doc.textBetween(sel.from, sel.to, " ").replace(/[\[\]()]/g, "");
    const href = "https://";
    const source = `[${label}](${href})`;
    const tr = state.tr.insertText(source, sel.from, sel.to);
    const start = locateText(tr.doc, source);
    if (start < 0) {
      view.dispatch(tr);
      return;
    }
    const urlFrom = start + label.length + 3; // `[` + label + `](`
    tr.setSelection(M.proseState.TextSelection.create(tr.doc, urlFrom, urlFrom + href.length));
    tr.setMeta("addToHistory", false);
    srcKind = "link";
    srcFrom = start;
    view.dispatch(tr);
    view.focus();
  });
}

/**
 * 回车的特殊处理：
 *  - 链接源码展开中 → 先折回链接，再让回车照常拆段；
 *  - 顶层段落内容是 |a|b| 形式 → 转成表格，光标落到第一个空白单元格；
 *  - 光标在代码块末尾 → 退出到下方段落（plugin-trailing 保证末尾总有段落）。
 * 返回 true 表示已接管，调用方应 preventDefault。
 */
function handleEnterKey() {
  if (!editor) return false;
  const { editorViewCtx } = M.core;
  let handled = false;
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { state } = view;
    const { $from } = state.selection;

    // 0) 源码展开态：折回渲染态后不拦截，回车继续拆段
    if (srcFrom >= 0) {
      if (collapseSource(view, true)) return;
      resetSource();
    }

    // 1) 顶层段落是表格行语法
    let paraDepth = 0;
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type.name === "paragraph") {
        paraDepth = d;
        break;
      }
    }
    if (paraDepth > 0 && $from.node(paraDepth - 1).type.name === "doc") {
      const text = $from.node(paraDepth).textContent.trim();
      if (/^\|([^|\n]+(?:\|[^|\n]+)+)\|$/.test(text)) {
        createTableFromParagraph(view, paraDepth, text);
        handled = true;
        return;
      }
    }

    // 2) 代码块末尾 → 退出到下方段落
    let codeDepth = 0;
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type.name === "code_block") {
        codeDepth = d;
        break;
      }
    }
    if (codeDepth > 0) {
      const codeEnd = $from.after(codeDepth);
      if (state.selection.to >= codeEnd - 1) {
        exitCodeBlock(view, codeDepth);
        handled = true;
      }
    }
  });
  return handled;
}

/** 找到光标所在表格在文档中的深度，找不到返回 0。 */
function tableDepthOf(state) {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === "table") return d;
  }
  return 0;
}

/**
 * 上/下移动当前行（delta = ±1）。
 * 表头行固定在第一位，既不参与移动，也不允许被挤走。
 */
function moveRowBy(state, dispatch, delta) {
  const depth = tableDepthOf(state);
  if (!depth) return false;
  const { $from } = state.selection;
  const table = $from.node(depth);
  const from = $from.index(depth);
  const to = from + delta;
  if (from <= 0 || to <= 0 || to >= table.childCount) return false;

  const rows = [];
  table.forEach((row) => rows.push(row));
  const [moved] = rows.splice(from, 1);
  rows.splice(to, 0, moved);

  const start = $from.before(depth);
  const tr = state.tr.replaceWith(start, start + table.nodeSize, table.type.create(table.attrs, rows));
  dispatch(tr);
  return true;
}

/** 左/右移动当前列（delta = ±1），逐行重排单元格。 */
function moveColBy(state, dispatch, delta) {
  const depth = tableDepthOf(state);
  if (!depth) return false;
  const { $from } = state.selection;
  const table = $from.node(depth);
  const rowIndex = $from.index(depth);
  const from = $from.index(depth + 1);
  const to = from + delta;
  const row = table.child(rowIndex);
  if (from < 0 || to < 0 || to >= row.childCount) return false;

  const rows = [];
  table.forEach((r) => {
    const cells = [];
    r.forEach((cell) => cells.push(cell));
    if (cells.length > to) {
      const [moved] = cells.splice(from, 1);
      cells.splice(to, 0, moved);
    }
    rows.push(r.type.create(r.attrs, cells));
  });

  const start = $from.before(depth);
  const tr = state.tr.replaceWith(start, start + table.nodeSize, table.type.create(table.attrs, rows));
  dispatch(tr);
  return true;
}

/** 把当前表格行段落替换成一张表，并把光标放到第一个 body 单元格。 */
function createTableFromParagraph(view, paraDepth, text) {
  const schema = view.state.schema;
  const p = schema.nodes.paragraph;
  const cells = text.replace(/^\|/, "").replace(/\|$/, "").split("|").map((s) => s.trim());
  const headerCells = cells.map((c) =>
    schema.nodes.table_header.create(null, p.create(null, c ? schema.text(c) : null))
  );
  const bodyCells = cells.map(() => schema.nodes.table_cell.create(null, p.create(null)));
  const tableNode = schema.nodes.table.create(null, [
    schema.nodes.table_header_row.create(null, headerCells),
    schema.nodes.table_row.create(null, bodyCells),
  ]);
  const { state } = view;
  const start = state.selection.$from.before(paraDepth);
  const end = state.selection.$from.after(paraDepth);
  const tr = state.tr.replaceWith(start, end, tableNode);
  let firstBody = null;
  tr.doc.descendants((node, pos) => {
    if (firstBody == null && node.type.name === "table_cell") {
      firstBody = pos + 1;
      return false;
    }
    return true;
  });
  if (firstBody != null) tr.setSelection(M.proseState.TextSelection.near(tr.doc.resolve(firstBody)));
  view.dispatch(tr);
  view.focus();
}

/** 把光标从代码块移到其后的第一个块级节点（通常是 trailing 补的空段落）。 */
function exitCodeBlock(view, codeDepth) {
  const { state } = view;
  const { $from } = state.selection;
  const codeEnd = $from.after(codeDepth);
  const doc = state.doc;
  let target = null;
  doc.nodesBetween(codeEnd, doc.content.size, (node, pos) => {
    if (target == null && node.isBlock && node.type.name !== "code_block") {
      target = pos + 1;
      return false;
    }
    return true;
  });
  const p = state.schema.nodes.paragraph;
  const tr = target == null ? state.tr.insert(codeEnd, p.create(null)) : state.tr;
  const selPos = target == null ? codeEnd + 1 : target;
  tr.setSelection(M.proseState.TextSelection.near(tr.doc.resolve(selPos)));
  view.dispatch(tr);
  view.focus();
}

/**
 * 编辑态快捷键：把原 textarea 版本的键位映射到 Milkdown 命令，
 * 保证重构后用户的操作习惯不变。
 */
export function onMilkdownShortcut(event) {
  if (!ui.editing) return;

  // 回车的特殊接管（建表 / 退出代码块）
  if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Enter") {
    if (handleEnterKey()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
  }

  const cmd = resolveEditorShortcut(event);

  // Ctrl+Shift+V：只记录标记，真正处理在 paste 事件里
  if (cmd === "plainPaste") {
    requestPlainPaste();
    return;
  }

  if (cmd) {
    event.preventDefault();
    event.stopPropagation();

    if (cmd === "link") {
      insertLinkSource();
      return;
    }

    if (/^heading[1-6]$/.test(cmd)) {
      callMilkdownCommand("WrapInHeading", Number(cmd.slice(-1)));
      return;
    }

    const map = {
      bold: "ToggleStrong",
      italic: "ToggleEmphasis",
      strike: "ToggleStrikeThrough",
      inlineCode: "ToggleInlineCode",
      quote: "WrapInBlockquote",
      orderedList: "WrapInOrderedList",
      unorderedList: "WrapInBulletList",
      codeFence: "CreateCodeBlock",
      table: "InsertTable",
      paragraph: "TurnIntoText",
    };
    if (map[cmd]) {
      const payload = cmd === "table" ? { row: 3, col: 3 } : cmd === "codeFence" ? "" : undefined;
      callMilkdownCommand(map[cmd], payload);
    }
    return;
  }

  // 选中文本 + 输入 ` ~ = → 包裹为行内代码 / 删除线 / 高亮
  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    const marker = { "`": "`", "~": "~~", "=": "==" }[event.key];
    if (marker) {
      const sel = getMilkdownSelection();
      if (sel && sel.text && !sel.text.includes("\n")) {
        event.preventDefault();
        event.stopPropagation();
        replaceMilkdownRange(marker + sel.text + marker, { from: sel.from, to: sel.to });
      }
    }
  }
}

/**
 * 点击任务列表左侧的复选框区域，切换该项的 checked 状态。
 * Milkdown 的 gfm 只输出 data-checked 属性、不渲染 input，所以由这里代理点击。
 */
function onMilkdownClick(event) {
  if (!ui.editing) return;
  const target = event.target;
  if (!target || !target.closest) return;

  const li = target.closest("li[data-checked]");
  if (!li) return;

  // 只响应最左侧 20px 的复选框区域，点正文不切换
  const rect = li.getBoundingClientRect();
  if (event.clientX - rect.left > 20) return;
  event.preventDefault();
  if (!editor) return;

  const { editorViewCtx } = M.core;
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const $pos = view.state.doc.resolve(view.posAtDOM(li, 0));
    let liPos = null;
    let liNode = null;
    for (let d = $pos.depth; d >= 0; d--) {
      const node = $pos.node(d);
      if (node && node.attrs && node.attrs.checked != null) {
        liNode = node;
        liPos = $pos.before(d);
        break;
      }
    }
    if (!liNode) return;
    view.dispatch(
      view.state.tr.setNodeMarkup(liPos, null, { ...liNode.attrs, checked: !liNode.attrs.checked })
    );
  });
}

/** 进入编辑态：确保编辑器就绪、同步内容、显示容器。 */
export async function enterMilkdownEdit(focus) {
  const note = activeNote();
  await ensureMilkdown();
  if (note) setMilkdownContent(note.content);
  els.milkdownEditor.classList.remove("hidden");
  refreshEditorUi();
  if (focus) focusMilkdown();
}

/** 退出编辑态：把编辑器内容写回 note 并隐藏容器。 */
export function exitMilkdownEdit() {
  if (editor) {
    // 源码展开态要先折回渲染态，否则 getMarkdown() 读到的是被转义的源码
    collapseSourceNow();
    const note = activeNote();
    if (note) {
      silent = true;
      note.content = normalizeMarkdown(editor.action(M.utils.getMarkdown()));
      note.updatedAt = now();
      silent = false;
      refreshMeta(note);
      scheduleSave();
    }
  }
  els.milkdownEditor.classList.add("hidden");
  refreshEditorUi();
}
