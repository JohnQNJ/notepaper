/**
 * 窗口按钮与全局快捷键。
 *
 * 标题栏是无边框自绘的，最小化/关闭/置顶都要显式调用 Tauri 窗口 API。
 */

import { $ } from "../lib/dom.js";
import { state, ui, flushSave, saveNow } from "../store.js";
import { appWindow } from "../lib/tauri.js";
import { flashHint } from "../lib/hint.js";
import { applyAlwaysOnTop, closeSettings, updateSettings } from "./settings.js";

/** 绑定标题栏的关闭、最小化、置顶按钮。 */
export function bindWindowButtons() {
  $("#closeBtn").addEventListener("click", () => {
    if (appWindow) appWindow.close();
  });

  $("#minBtn").addEventListener("click", () => {
    if (appWindow) appWindow.minimize();
  });

  $("#pinBtn").addEventListener("click", async () => {
    if (!appWindow) return;
    const next = !ui.pinned;
    await applyAlwaysOnTop(next);
    const ok = await updateSettings({ alwaysOnTop: next });
    if (ok) flashHint(next ? "窗口已置顶" : "已取消置顶");
  });
}

/** 绑定全局快捷键与退出前保存。 */
export function bindGlobalKeys() {
  document.addEventListener("keydown", (event) => {
    // Esc 关闭设置面板（编辑态的 Esc 由 Milkdown 容器处理）
    if (event.key === "Escape" && ui.settingsOpen) {
      closeSettings();
      return;
    }
    // Ctrl+S 立即保存
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      flushSave().then(() => flashHint("已保存"));
    }
  });

  // 窗口关闭前同步落盘一次，避免防抖窗口内的修改丢失
  window.addEventListener("beforeunload", () => {
    saveNow();
  });
}
