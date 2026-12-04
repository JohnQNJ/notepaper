/**
 * 面板切换。
 *
 * Tab 的选中态与面板显隐由组件绑定 `ui.tab` 决定，这里只改状态，
 * 并处理切回笔记时重新渲染正文。
 */

import { ui } from "../store.js";
import { closeSettings } from "./settings.js";
import { renderNote } from "./notes.js";

export function setTab(tab) {
  closeSettings();
  ui.tab = tab;
  if (tab === "note") renderNote();
}
