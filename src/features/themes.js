/**
 * 主题：CSS 变量注入与设置面板里的主题列表。
 *
 * 主题以 JSON 存在数据目录的 themes 文件夹，由 Rust 侧读取（内置 4 套兜底）。
 * 应用方式是把变量写到 documentElement 的内联样式上，并同步 data-theme /
 * color-scheme，让 `prefers-color-scheme` 相关的原生控件与 Mica 材质也跟着变。
 */

import { state } from "../store.js";
import { invoke } from "../lib/tauri.js";

/** 允许主题覆盖的 CSS 变量白名单，避免主题文件注入任意样式。 */
export const THEME_VARIABLES = [
  "--plum",
  "--plum-2",
  "--ink",
  "--ink-soft",
  "--line",
  "--card",
  "--stroke",
  "--app-bg",
  "--accent-bar",
  "--surface",
  "--surface-strong",
  "--popover-bg",
  "--shadow",
  "--tint",
  "--tint-strong",
  "--switch-off",
  "--scroll-thumb",
  "--scroll-thumb-hover",
  "--on-ink",
  "--danger",
  "--ui-font",
  "--preview-font",
  "--mono-font",
  "--code-bg",
  "--code-head",
  "--code-text",
  "--token-keyword",
  "--token-string",
  "--token-number",
  "--token-comment",
  "--token-fn",
  "--token-tag",
  "--token-attr",
  "--token-bool",
];

/** Rust 读取失败时使用的内置主题（颜色由 styles.css 中的选择器提供）。 */
const FALLBACK_THEMES = [
  { id: "sakura", name: "粉樱", colorScheme: "light", variables: {}, builtin: true },
  { id: "midnight", name: "暗夜", colorScheme: "dark", variables: {}, builtin: true },
  { id: "mint", name: "薄荷", colorScheme: "light", variables: {}, builtin: true },
  { id: "paper", name: "素纸", colorScheme: "light", variables: {}, builtin: true },
];

/** 当前可用主题（优先使用数据目录中的主题）。 */
export function availableThemes() {
  return state.themes.length ? state.themes : FALLBACK_THEMES;
}

/** 应用指定主题：先清掉旧变量，再写入新值。 */
export function applyTheme(themeId) {
  const themes = availableThemes();
  const selected =
    themes.find((item) => item.id === themeId) ||
    themes.find((item) => item.id === "sakura") ||
    FALLBACK_THEMES[0];

  const root = document.documentElement;
  THEME_VARIABLES.forEach((name) => root.style.removeProperty(name));
  Object.entries(selected.variables || {}).forEach(([name, value]) => {
    if (THEME_VARIABLES.includes(name)) root.style.setProperty(name, value);
  });

  root.dataset.theme = selected.id;
  root.dataset.themeScheme = selected.colorScheme === "dark" ? "dark" : "light";
  root.style.colorScheme = selected.colorScheme || "light";
}

/** 把窗口材质设置同步到根节点，供 CSS 选择器切换背景。 */
export function applyWindowAppearance() {
  const materials = ["none", "auto", "mica", "acrylic", "micaAlt"];
  document.documentElement.dataset.windowMaterial = materials.includes(state.settings.windowMaterial)
    ? state.settings.windowMaterial
    : "none";
}

/**
 * 从数据目录加载主题并应用当前设置。
 * 注意：这里不再顺带刷新设置面板，调用方按需自行渲染，避免模块间循环依赖。
 */
export async function loadThemes() {
  if (invoke) {
    try {
      state.themes = await invoke("list_themes");
    } catch (error) {
      console.error("读取主题失败", error);
      state.themes = [];
    }
  }
  // 当前主题不存在时回落到默认，避免界面没有变量
  if (!availableThemes().some((theme) => theme.id === state.settings.theme)) {
    state.settings.theme = "sakura";
  }
  applyTheme(state.settings.theme);
}
