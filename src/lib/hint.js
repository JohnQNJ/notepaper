/**
 * 底部提示条与元信息刷新。
 *
 * 提示文字是临时的，1.8 秒后自动恢复为当前模式的默认提示。
 */

import { els, formatTime } from "./dom.js";
import { ui } from "../store.js";

let hintTimer = 0;

/** 当前模式下的默认提示文案。 */
export function defaultHint() {
  return ui.editing ? "直接在这里编辑 · Ctrl+S 立即保存" : "点 ✎ 切换编辑 · Ctrl+V 粘贴截图";
}

/** 临时显示一条提示，随后自动回落到默认提示。 */
export function flashHint(text) {
  els.hint.textContent = text;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    els.hint.textContent = defaultHint();
  }, 1800);
}

/** 刷新「修改于」与字数统计。 */
export function refreshMeta(note) {
  els.updatedAt.textContent = "修改于：" + formatTime(note ? note.updatedAt : 0);
  els.charCount.textContent = (note ? note.content.length : 0) + " 字";
}
