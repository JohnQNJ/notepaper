/**
 * 笔记面板：阅读态渲染、笔记列表、编辑态切换与相关事件。
 *
 * 阅读态用 mdToHtml 生成 HTML 塞进 #preview；编辑态交给 Milkdown 模块，
 * 两者通过 hidden 类互斥显示。
 */

import { $, els, formatTime } from "../lib/dom.js";
import { state, ui, activeNote, newNote, scheduleSave } from "../store.js";
import { mdToHtml, renderMath } from "../lib/markdown.js";
import { copyCode } from "../lib/highlight.js";
import { defaultHint, flashHint, refreshMeta } from "../lib/hint.js";
import {
  enterMilkdownEdit,
  exitMilkdownEdit,
  focusMilkdown,
  insertMilkdownMarkdown,
  isMilkdownReady,
  setMilkdownContent,
} from "./milkdown.js";

/** 把当前笔记渲染到阅读区（编辑态时同步给 Milkdown）。 */
export function renderNote() {
  const note = activeNote();

  if (!note) {
    els.noteTitle.value = "";
    els.preview.innerHTML = '<p class="empty">还没有笔记，点击右上角 ＋ 新建一条。</p>';
    setMilkdownContent("");
    refreshMeta(null);
    els.preview.classList.toggle("hidden", ui.editing);
    els.milkdownEditor.classList.toggle("hidden", !ui.editing);
    return;
  }

  // 避免打断用户正在输入的标题
  if (document.activeElement !== els.noteTitle || els.noteTitle.value !== note.title) {
    els.noteTitle.value = note.title;
  }

  // 编辑态：内容由 Milkdown 持有，切换笔记时同步过去
  if (ui.editing && isMilkdownReady()) setMilkdownContent(note.content);

  els.preview.innerHTML = note.content.trim()
    ? mdToHtml(note.content)
    : '<p class="empty">还没有内容，直接在这里写。</p>';
  // 公式是占位元素，KaTeX 异步加载完再补渲染
  renderMath(els.preview);
  els.preview.scrollTop = 0;
  refreshMeta(note);
  els.preview.classList.toggle("hidden", ui.editing);
  els.milkdownEditor.classList.toggle("hidden", !ui.editing);
  $("#editBtn").classList.toggle("on", ui.editing);
  els.hint.textContent = defaultHint();
}

/** 渲染「全部笔记」下拉列表。 */
export function renderNoteList() {
  els.noteList.innerHTML = "";
  const fragment = document.createDocumentFragment();

  state.notes.forEach((note) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "note-item" + (note.id === state.activeNote ? " active" : "");
    button.dataset.id = note.id;

    const name = document.createElement("span");
    name.className = "name";
    name.textContent = note.title.trim() || "未命名笔记";

    const time = document.createElement("span");
    time.className = "time";
    time.textContent = formatTime(note.updatedAt).slice(5, 16);

    button.append(name, time);
    fragment.append(button);
  });

  const add = document.createElement("button");
  add.type = "button";
  add.className = "note-add";
  add.dataset.action = "new";
  add.textContent = "＋ 新建笔记";
  fragment.append(add);

  els.noteList.append(fragment);
}

/** 关闭「全部笔记」下拉。 */
export function closeNoteList() {
  ui.noteListOpen = false;
  els.noteList.classList.add("hidden");
  $("#listBtn").classList.remove("on");
}

/** 切换编辑/阅读态。 */
export async function setEditing(next, focus) {
  if (ui.editing === next) {
    if (next && focus) focusMilkdown();
    return;
  }
  if (!next) exitMilkdownEdit(); // 退出前把 Milkdown 内容写回 note.content
  ui.editing = next;
  els.preview.classList.toggle("hidden", ui.editing);
  els.milkdownEditor.classList.toggle("hidden", !ui.editing);
  $("#editBtn").classList.toggle("on", ui.editing);
  els.hint.textContent = defaultHint();
  if (ui.editing) {
    await enterMilkdownEdit(focus);
  } else {
    renderNote();
  }
}

/** 粘贴/拖拽前确保处于编辑态（异步等待 Milkdown 就绪）。 */
export async function ensureEditing() {
  if (!ui.editing) await setEditing(true, false);
}

/** 把一段 Markdown 插入到当前光标处，并可选地提示用户。 */
export function applyInsertedText(text, hint) {
  if (!activeNote()) return;
  if (ui.editing && isMilkdownReady()) insertMilkdownMarkdown(text);
  if (hint) flashHint(hint);
}

/** 绑定笔记面板的所有交互。 */
export function bindNoteEvents() {
  // 编辑/预览切换按钮（默认已在编辑态，这里只负责切换到阅读态再切回）
  $("#editBtn").addEventListener("click", () => setEditing(!ui.editing, true));

  els.preview.addEventListener("click", (event) => {
    const copy = event.target.closest("[data-copy]");
    if (copy) {
      event.preventDefault();
      event.stopPropagation();
      copyCode(copy);
      return;
    }
    if (event.target.closest("a")) {
      event.preventDefault();
      flashHint("编辑模式下可修改链接");
    }
  });

  els.noteTitle.addEventListener("input", () => {
    const note = activeNote();
    if (!note) return;
    note.title = els.noteTitle.value;
    note.updatedAt = Date.now();
    refreshMeta(note);
    scheduleSave();
    if (ui.noteListOpen) renderNoteList();
  });

  els.noteTitle.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      setEditing(true, true);
    }
  });

  $("#listBtn").addEventListener("click", (event) => {
    event.stopPropagation();
    if (!ui.noteListOpen) {
      renderNoteList();
      ui.noteListOpen = true;
      els.noteList.classList.remove("hidden");
      $("#listBtn").classList.add("on");
    } else {
      closeNoteList();
    }
  });

  els.noteList.addEventListener("click", (event) => {
    const item = event.target.closest(".note-item");
    if (item) {
      state.activeNote = item.dataset.id;
      closeNoteList();
      renderNote();
      scheduleSave();
      return;
    }
    const add = event.target.closest("[data-action='new']");
    if (add) {
      newNote();
      closeNoteList();
      renderNote();
      els.noteTitle.value = "";
      els.noteTitle.focus();
      scheduleSave();
    }
  });

  // 点击列表外部时收起下拉
  document.addEventListener("click", (event) => {
    if (!ui.noteListOpen) return;
    if (els.noteList.contains(event.target)) return;
    if ($("#listBtn").contains(event.target)) return;
    closeNoteList();
  });

  $("#deleteBtn").addEventListener("click", () => {
    const note = activeNote();
    if (!note) return;
    const index = state.notes.indexOf(note);

    // 只剩一条时改为清空，避免出现「零笔记」的空状态
    if (state.notes.length === 1) {
      if (!confirm("清空这条笔记？")) return;
      note.title = "";
      note.content = "";
      note.updatedAt = Date.now();
      els.noteTitle.value = "";
      refreshMeta(note);
      renderNote();
      scheduleSave();
      return;
    }

    if (!confirm("删除「" + (note.title.trim() || "未命名笔记") + "」？")) return;
    state.notes.splice(index, 1);
    state.activeNote = state.notes[Math.min(index, state.notes.length - 1)].id;
    renderNote();
    scheduleSave();
    flashHint("已删除");
  });
}
