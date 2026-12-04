/**
 * 应用状态与持久化。
 *
 * 这里是**唯一**的可变数据源：笔记、待办、主题、设置以及少量 UI 状态。
 * 其他模块只读写这里导出的对象，不各自持有副本，避免状态漂移。
 *
 * 持久化策略：所有修改先落内存，再经 450ms 防抖调用 Rust 的 `save_store`，
 * 写入失败只打日志、不阻塞交互（便签场景下宁可丢一次保存也不要卡住输入）。
 */

import { reactive } from "vue";
import { invoke } from "./lib/tauri.js";
import { uid, now } from "./lib/dom.js";
import { setDataDir, decodeStoredPath, relativeToDataDir } from "./lib/image-path.js";

/** 首次启动时写入的欢迎笔记，同时充当 Markdown 语法示例。 */
const WELCOME = [
  "支持截图粘贴、Markdown 语法，**粗体**、~~删除线~~、*斜体*，还有 `行内代码`、引用与表格。",
  "",
  "# 标题",
  "",
  "```js",
  'System.out.print("hello world");',
  "```",
  "",
  "> 引用文本",
  "",
  "| 表格1 | 表格2 |",
  "| --- | --- |",
  "| 支持 | 编辑 |",
  "",
  "直接在这里编辑，Ctrl+V 直接粘贴截图。",
].join("\n");

/** 业务数据（会被序列化进 data.json）。reactive 后组件与旧逻辑共用同一份数据。 */
export const state = reactive({
  notes: [],
  todos: [],
  activeNote: "",
  themes: [],
  settings: {
    dataDir: "",
    imagesDir: "",
    alwaysOnTop: false,
    theme: "sakura",
    windowMaterial: "none",
    edgeSnapEnabled: true,
    edgeSnapReveal: 2,
  },
});

/** 纯 UI 状态（不落盘）。 */
export const ui = reactive({
  editing: true,
  tab: "note",
  settingsOpen: false,
  // 设置面板底部的操作反馈文案
  settingsMsg: "",
  pinned: false,
  noteListOpen: false,
  // Ctrl+Shift+V 与随后的 paste 事件之间的短暂标记
  plainPasteRequested: false,
});

let saveTimer = 0;
let pending = false;
let plainPasteTimer = 0;

/**
 * 把当前数据目录同步给图片路径模块。
 * 切换数据目录、以及启动加载设置之后都必须调用一次。
 */
export function syncDataDir() {
  setDataDir(state.settings.dataDir);
}

/* ---------------- 持久化 ---------------- */

/** 安排一次防抖保存（450ms 内的多次修改合并为一次写入）。 */
export function scheduleSave() {
  clearTimeout(saveTimer);
  pending = true;
  saveTimer = setTimeout(saveNow, 450);
}

/** 立即写入磁盘；没有待写内容时直接返回。 */
export async function saveNow() {
  clearTimeout(saveTimer);
  if (!invoke || !pending) return;
  pending = false;
  try {
    await invoke("save_store", { store: state });
  } catch (error) {
    console.error("保存失败", error);
  }
}

/** 标记有未保存内容并立刻落盘（用于切换目录、导入备份等需要同步的场景）。 */
export async function flushSave() {
  pending = true;
  await saveNow();
}

/* ---------------- 笔记 ---------------- */

/** 当前选中的笔记，没有则返回 null。 */
export function activeNote() {
  return state.notes.find((note) => note.id === state.activeNote) || null;
}

/** 新建一条空笔记并选中它。 */
export function newNote() {
  const note = { id: uid(), title: "", content: "", updatedAt: now() };
  state.notes.unshift(note);
  state.activeNote = note.id;
  scheduleSave();
  return note;
}

/** 保证至少有一条笔记，并修正失效的 activeNote。 */
export function ensureNotes() {
  if (!state.notes.length) {
    state.notes.push({
      id: uid(),
      title: "未命名笔记",
      content: WELCOME,
      updatedAt: now(),
    });
    state.activeNote = state.notes[0].id;
    flushSave();
    return;
  }
  if (!state.notes.some((note) => note.id === state.activeNote)) {
    state.activeNote = state.notes[0].id;
  }
}

/**
 * 把旧版本写入的绝对图片链接改写为相对数据目录的路径。
 * 返回是否发生了修改，调用方据此决定是否立即保存。
 */
export function migrateImageRefs() {
  if (!state.settings.dataDir) return false;
  syncDataDir();
  let changed = false;
  state.notes.forEach((note) => {
    const next = String(note.content || "").replace(
      /!\[([^\]]*)\]\(([^)]+)\)/g,
      (match, alt, raw) => {
        const absolute = decodeStoredPath(raw);
        if (!absolute) return match;
        const relative = relativeToDataDir(absolute);
        if (!relative) return match;
        changed = true;
        return "![" + alt + "](" + relative + ")";
      }
    );
    if (next !== note.content) note.content = next;
  });
  return changed;
}

/* ---------------- 纯文本粘贴标记 ---------------- */

/**
 * 标记「下一次粘贴按纯文本处理」。
 * 浏览器无法把修饰键一路带到 paste 事件，因此用 500ms 的短窗口做关联。
 */
export function requestPlainPaste() {
  ui.plainPasteRequested = true;
  clearTimeout(plainPasteTimer);
  plainPasteTimer = setTimeout(() => {
    ui.plainPasteRequested = false;
  }, 500);
}

/** 读取并清除纯文本粘贴标记。 */
export function consumePlainPaste() {
  const requested = ui.plainPasteRequested;
  ui.plainPasteRequested = false;
  clearTimeout(plainPasteTimer);
  return requested;
}
