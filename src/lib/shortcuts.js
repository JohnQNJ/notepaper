/**
 * 编辑态快捷键与链接文本工具。
 *
 * `resolveEditorShortcut` 把按键事件翻译成「命令名」，由 Milkdown 模块映射到具体命令；
 * 这里不直接操作编辑器，保持与 UI 无关，便于单测与复用。
 */

/** 转义 Markdown 链接文字里的方括号与反斜杠。 */
export function escapeLinkLabel(text) {
  return String(text).replace(/[\\[\]]/g, "\\$&");
}

/** 转义 Markdown 链接地址里的括号与反斜杠。 */
export function escapeLinkDestination(url) {
  return String(url).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** 判断剪贴板文本是否是一个可直接用作链接的 http(s) 地址。 */
export function parsePasteUrl(text) {
  const raw = String(text || "").trim();
  if (!raw || /\s/.test(raw)) return "";
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch (error) {
    return "";
  }
}

/**
 * 把按键事件解析为编辑器命令名，未命中返回 null。
 *
 * 键位沿用原 textarea 版本的习惯（Typora 风格）：
 * Ctrl+B/I 粗体斜体、Ctrl+1~6 标题、Ctrl+0 正文、Ctrl+K 链接、Ctrl+T 表格、
 * Ctrl+Shift+` 行内代码、Ctrl+Shift+K 代码块、Ctrl+Shift+Q 引用、
 * Ctrl+Shift+[ 有序列表、Ctrl+Shift+] 无序列表、Alt+Shift+5 删除线。
 */
export function resolveEditorShortcut(event) {
  const modifier = event.ctrlKey || event.metaKey;
  if (event.altKey && event.shiftKey && !modifier && event.code === "Digit5") return "strike";
  if (!modifier || event.altKey) return null;

  if (event.shiftKey) {
    const commands = {
      Backquote: "inlineCode",
      KeyK: "codeFence",
      KeyQ: "quote",
      KeyV: "plainPaste",
      BracketLeft: "orderedList",
      BracketRight: "unorderedList",
    };
    return commands[event.code] || null;
  }

  if (/^Digit[0-6]$/.test(event.code)) {
    const level = Number(event.code.slice(-1));
    return level === 0 ? "paragraph" : "heading" + level;
  }
  const commands = { KeyB: "bold", KeyI: "italic", KeyK: "link", KeyT: "table" };
  return commands[event.code] || null;
}
