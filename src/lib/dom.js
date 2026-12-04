/**
 * DOM 与通用工具。
 *
 * 界面由 Vue 渲染，元素在挂载后才存在，因此 `els` 用 getter 在每次访问时查询。
 * 现在只剩「由原生模块接管」的几个容器还需要这里引用（编辑器、预览、标题等），
 * 其余面板一律改由组件按 id / 状态渲染。
 */

export const $ = (selector) => document.querySelector(selector);

/** 页面关键元素引用表（与组件模板中的 id 一一对应）。 */
export const els = {
  get noteTitle() {
    return $("#noteTitle");
  },
  get preview() {
    return $("#preview");
  },
  get milkdownEditor() {
    return $("#milkdown-editor");
  },
  get noteList() {
    return $("#noteList");
  },
  get updatedAt() {
    return $("#updatedAt");
  },
  get hint() {
    return $("#hint");
  },
  get charCount() {
    return $("#charCount");
  },
};

/** 生成一个足够唯一的本地 id（时间戳 + 随机后缀）。 */
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/** 当前时间戳。 */
export const now = () => Date.now();

/** 数字补零到两位，用于格式化时间。 */
export function two(n) {
  return String(n).padStart(2, "0");
}

/** 把时间戳格式化为 `YYYY-MM-DD HH:mm:ss`，无效时间返回 —。 */
export function formatTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return (
    d.getFullYear() +
    "-" +
    two(d.getMonth() + 1) +
    "-" +
    two(d.getDate()) +
    " " +
    two(d.getHours()) +
    ":" +
    two(d.getMinutes()) +
    ":" +
    two(d.getSeconds())
  );
}

/** HTML 转义，防止用户内容被当作标签解析。 */
export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}
