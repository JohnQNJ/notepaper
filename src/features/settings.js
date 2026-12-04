/**
 * 设置面板的数据与副作用。
 *
 * 面板本身是 Vue 组件（app/SettingsPane.vue），这里只保留：
 * 打开/关闭、提交设置、目录选择、备份后的重新加载。
 * 所有设置修改都经 Rust 的 `update_settings` 落盘，并以 Rust 返回的结果为准，
 * 避免前后端各算一份导致不一致。
 */

import { state, ui, syncDataDir, flushSave, migrateImageRefs, ensureNotes } from "../store.js";
import { invoke, appWindow } from "../lib/tauri.js";
import { applyTheme, applyWindowAppearance, loadThemes } from "./themes.js";
import { closeNoteList, renderNote } from "./notes.js";

/** 打开设置面板。 */
export function openSettings() {
  ui.settingsOpen = true;
  ui.settingsMsg = "";
  document.body.classList.add("settings-open");
  closeNoteList();
  loadThemes();
}

/** 关闭设置面板。 */
export function closeSettings() {
  if (!ui.settingsOpen) return;
  ui.settingsOpen = false;
  document.body.classList.remove("settings-open");
}

/**
 * 提交部分设置。合并出完整对象后交给 Rust，成功则用返回值覆盖本地设置。
 */
export async function updateSettings(patch) {
  const next = {
    dataDir: patch.dataDir !== undefined ? patch.dataDir : state.settings.dataDir,
    imagesDir: patch.imagesDir !== undefined ? patch.imagesDir : state.settings.imagesDir,
    alwaysOnTop: patch.alwaysOnTop !== undefined ? patch.alwaysOnTop : state.settings.alwaysOnTop,
    theme: patch.theme !== undefined ? patch.theme : state.settings.theme,
    windowMaterial:
      patch.windowMaterial !== undefined ? patch.windowMaterial : state.settings.windowMaterial,
    edgeSnapEnabled:
      patch.edgeSnapEnabled !== undefined ? patch.edgeSnapEnabled : state.settings.edgeSnapEnabled,
    edgeSnapReveal:
      patch.edgeSnapReveal !== undefined ? patch.edgeSnapReveal : state.settings.edgeSnapReveal,
  };

  // 浏览器预览模式：只更新内存，不落盘
  if (!invoke) {
    state.settings = next;
    syncDataDir();
    applyTheme(state.settings.theme);
    applyWindowAppearance();
    return true;
  }

  try {
    const resolved = await invoke("update_settings", { settings: next });
    state.settings = resolved;
    syncDataDir();
    applyWindowAppearance();

    ui.pinned = !!resolved.alwaysOnTop;

    if (patch.dataDir !== undefined) await loadThemes();
    return true;
  } catch (error) {
    console.error("保存设置失败", error);
    ui.settingsMsg = "保存失败：" + (error && error.message ? error.message : String(error));
    return false;
  }
}

/** 切换窗口置顶（同时更新内存、按钮状态与原生窗口）。 */
export async function applyAlwaysOnTop(value) {
  ui.pinned = value;
  state.settings.alwaysOnTop = value;
  if (appWindow) {
    try {
      await appWindow.setAlwaysOnTop(value);
    } catch (error) {
      console.error("设置置顶失败", error);
    }
  }
}

/** 选择数据目录或图片目录，切换后立即把内存数据写到新位置。 */
export async function pickFolder(kind) {
  if (!invoke) {
    ui.settingsMsg = "浏览器预览模式下无法选择目录。";
    return;
  }
  ui.settingsMsg = "正在打开目录选择器…";
  try {
    const path = await invoke("pick_folder");
    if (!path) {
      ui.settingsMsg = "";
      return;
    }
    const patch = kind === "data" ? { dataDir: path } : { imagesDir: path };
    if (!(await updateSettings(patch))) return;

    await flushSave();
    ui.settingsMsg =
      kind === "data"
        ? "数据目录已切换，当前笔记已写入新位置。"
        : "图片目录已切换，新截图将保存到该目录。";
  } catch (error) {
    console.error("选择目录失败", error);
    ui.settingsMsg = "选择目录失败：" + (error && error.message ? error.message : String(error));
  }
}

/** 在文件管理器中打开数据目录或图片目录。 */
export async function openFolder(kind) {
  const path = kind === "data" ? state.settings.dataDir : state.settings.imagesDir;
  if (!invoke || !path) return;
  try {
    await invoke("open_folder", { path });
  } catch (error) {
    ui.settingsMsg = "打开目录失败：" + (error && error.message ? error.message : String(error));
  }
}

/** 恢复默认路径（数据目录与图片目录都交给 Rust 重新解析）。 */
export async function resetDirs() {
  if (!(await updateSettings({ dataDir: "", imagesDir: "" }))) return;
  await flushSave();
  ui.settingsMsg = "已恢复默认路径，当前笔记已写入默认目录。";
}

/** 导入备份后重新从磁盘加载数据并刷新界面。 */
export async function reloadStoreFromDisk() {
  if (!invoke) return;
  const store = await invoke("load_store");
  state.notes = Array.isArray(store.notes) ? store.notes : [];
  state.todos = Array.isArray(store.todos) ? store.todos : [];
  state.activeNote = store.activeNote || "";
  ui.editing = false;

  migrateImageRefs();
  ensureNotes();
  renderNote();
  await flushSave();
  await loadThemes();
}
