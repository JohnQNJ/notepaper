/**
 * 数据备份与主题文件的导入导出。
 *
 * 备份是包含 data.json 与图片的 zip；导入前会提示覆盖，Rust 侧自动保留 data.json.bak。
 */

import { $, two } from "../lib/dom.js";
import { state, ui } from "../store.js";
import { invoke } from "../lib/tauri.js";
import { applyTheme, loadThemes } from "./themes.js";
import { reloadStoreFromDisk, updateSettings } from "./settings.js";

/** 生成带日期的备份文件名。 */
function backupName() {
  const d = new Date();
  return (
    "notepaper-backup-" +
    d.getFullYear() +
    "-" +
    two(d.getMonth() + 1) +
    "-" +
    two(d.getDate()) +
    ".zip"
  );
}

/** 导出完整数据备份。 */
async function exportBackup() {
  if (!invoke) {
    ui.settingsMsg = "浏览器预览模式下无法导出备份。";
    return;
  }
  try {
    const target = await invoke("pick_backup_target", { defaultName: backupName() });
    if (!target) return;
    ui.settingsMsg = "正在导出备份…";
    const saved = await invoke("export_backup", { target });
    ui.settingsMsg = "备份已导出：" + saved;
  } catch (error) {
    console.error("导出备份失败", error);
    ui.settingsMsg =
      "导出失败：" + (error && error.message ? error.message : String(error));
  }
}

/** 导入备份并刷新界面。 */
async function importBackup() {
  if (!invoke) {
    ui.settingsMsg = "浏览器预览模式下无法导入备份。";
    return;
  }
  try {
    const source = await invoke("pick_backup_file");
    if (!source) return;
    if (!confirm("导入会覆盖当前笔记与图片，确定继续吗？")) return;

    ui.settingsMsg = "正在导入备份…";
    const count = await invoke("import_backup", { source });
    await reloadStoreFromDisk();
    ui.settingsMsg =
      "已导入 " + count + " 个文件，笔记已刷新；原数据保留为 data.json.bak。";
  } catch (error) {
    console.error("导入备份失败", error);
    ui.settingsMsg =
      "导入失败：" + (error && error.message ? error.message : String(error));
  }
}

/** 导出当前主题为单个 JSON。 */
async function exportCurrentTheme() {
  if (!invoke) {
    ui.settingsMsg = "浏览器预览模式下无法导出主题。";
    return;
  }
  try {
    const id = state.settings.theme;
    const target = await invoke("pick_theme_target", { defaultName: id + ".json" });
    if (!target) return;
    const saved = await invoke("export_theme", { id, target });
    ui.settingsMsg = "主题已导出：" + saved;
  } catch (error) {
    console.error("导出主题失败", error);
    ui.settingsMsg =
      "导出主题失败：" + (error && error.message ? error.message : String(error));
  }
}

/** 导入主题文件并切换过去。 */
async function importTheme() {
  if (!invoke) {
    ui.settingsMsg = "浏览器预览模式下无法导入主题。";
    return;
  }
  try {
    const source = await invoke("pick_theme_file");
    if (!source) return;
    const theme = await invoke("import_theme", { source });
    await loadThemes();
    if (await updateSettings({ theme: theme.id })) {
      applyTheme(theme.id);
      ui.settingsMsg = "已导入并切换到「" + theme.name + "」主题。";
    }
  } catch (error) {
    console.error("导入主题失败", error);
    ui.settingsMsg =
      "导入主题失败：" + (error && error.message ? error.message : String(error));
  }
}

/** 绑定备份与主题导入导出按钮。 */
export function bindBackupEvents() {
  $("#exportBackup").addEventListener("click", exportBackup);
  $("#importBackup").addEventListener("click", importBackup);
  $("#exportTheme").addEventListener("click", exportCurrentTheme);
  $("#importTheme").addEventListener("click", importTheme);
}
