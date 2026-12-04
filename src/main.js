/**
 * 应用入口：挂载 Vue 外壳并启动。
 *
 * 这里只做三件事：
 * 1. 引入样式（含 Milkdown 的 ProseMirror 基础样式）并挂载根组件
 * 2. 绑定各面板的事件、全局监听
 * 3. 启动流程：加载数据与设置 → 应用主题 → 迁移旧图片路径 → 渲染 → 显示窗口
 *
 * 结构：
 * - app/      Vue 组件（外壳、标题栏、各面板容器）
 * - lib/      纯逻辑（Markdown、高亮、HTML→MD、图片路径、快捷键）
 * - store.js  状态与持久化（reactive，组件与旧逻辑共用）
 * - features/ Milkdown、笔记、主题、设置、备份、粘贴、窗口
 */

import "./styles.css";
import "@milkdown/kit/prose/view/style/prosemirror.css";
import "@milkdown/kit/prose/gapcursor/style/gapcursor.css";
import "@milkdown/kit/prose/tables/style/tables.css";

import { createApp } from "vue";
import App from "./app/App.vue";

import { invoke, appWindow } from "./lib/tauri.js";
import {
  state,
  ui,
  syncDataDir,
  flushSave,
  ensureNotes,
  migrateImageRefs,
} from "./store.js";
import { applyWindowAppearance, loadThemes } from "./features/themes.js";
import { renderNote, bindNoteEvents } from "./features/notes.js";
import { enterMilkdownEdit } from "./features/milkdown.js";
import { bindBackupEvents } from "./features/backup.js";
import { bindDragDrop, handlePaste } from "./features/paste.js";
import { bindGlobalKeys, bindWindowButtons } from "./features/window.js";

// 先渲染外壳：后续模块在绑定事件时直接按 id 查询这些元素
createApp(App).mount("#app");

/* ---------------- 启动耗时标记 ---------------- */

// 相对 navigationStart 的耗时，可在控制台通过 window.__startupTiming 读取
const startupTiming = {};
window.__startupTiming = startupTiming;

function markStartup(name) {
  startupTiming[name] = Math.round(performance.now() * 10) / 10;
}

markStartup("mainScript");
try {
  new PerformanceObserver((list) => {
    list.getEntries().forEach((entry) => markStartup(entry.name));
  }).observe({ type: "paint", buffered: true });
} catch (error) {
  // 不支持 paint 观察的环境忽略
}

/* ---------------- 全局监听 ---------------- */

function bindGlobalEvents() {
  bindWindowButtons();
  bindGlobalKeys();
  bindNoteEvents();
  bindBackupEvents();
  bindDragDrop();

  // 粘贴统一在捕获阶段拦截，见 features/paste.js
  document.addEventListener("paste", handlePaste, true);
}

/* ---------------- 启动 ---------------- */

async function boot() {
  markStartup("boot");
  bindGlobalEvents();

  if (invoke) {
    const [store, settings] = await Promise.all([
      invoke("load_store").catch((error) => {
        console.error("读取数据失败", error);
        return null;
      }),
      invoke("get_settings").catch((error) => {
        console.error("读取设置失败", error);
        return null;
      }),
    ]);

    if (store) {
      state.notes = Array.isArray(store.notes) ? store.notes : [];
      state.todos = Array.isArray(store.todos) ? store.todos : [];
      state.activeNote = store.activeNote || "";
    }
    if (settings) {
      state.settings = settings;
      ui.pinned = !!settings.alwaysOnTop;
    }
    // 图片路径模块需要知道当前数据目录
    syncDataDir();
    markStartup("ipcDone");
  } else {
    state.settings.dataDir = "预览模式（未连接 Tauri）";
    state.settings.imagesDir = "预览模式（未连接 Tauri）";
    syncDataDir();
  }

  await loadThemes();
  markStartup("themesDone");

  applyWindowAppearance();
  markStartup("appearanceDone");

  // 旧版本存过绝对图片路径的，改写为相对路径
  if (migrateImageRefs()) await flushSave();

  ensureNotes();
  renderNote();
  // 默认进入编辑态：懒加载 Milkdown 并挂载当前笔记内容。
  // 不 await，避免 ~760KB 的编辑器分包阻塞窗口首帧显示。
  enterMilkdownEdit(false).catch((error) => console.error("编辑器加载失败", error));
  markStartup("renderDone");
}

/** 窗口以 visible:false 创建，首帧内容准备好后再显示，避免启动白屏。 */
async function revealWindow() {
  if (!appWindow) return;
  try {
    await appWindow.show();
    await appWindow.setFocus();
  } catch (error) {
    console.error("显示窗口失败", error);
  }
  markStartup("windowShown");
}

boot()
  .catch((error) => console.error("启动失败", error))
  .finally(revealWindow);
