/**
 * 粘贴与原生文件拖拽。
 *
 * 粘贴在**捕获阶段**统一拦截，所有内容都经 Milkdown 插入，
 * 避免与 ProseMirror 默认粘贴行为重复插入。支持四类内容：
 * 1. 剪贴板图片 → 保存到图片目录后插入相对路径
 * 2. Ctrl+Shift+V 纯文本
 * 3. 选中文本 + 粘贴 URL → 智能转成链接
 * 4. HTML 富文本 → 转 Markdown；其余按纯文本
 */

import { ui, activeNote, consumePlainPaste } from "../store.js";
import { invoke, webview } from "../lib/tauri.js";
import { htmlToMarkdown } from "../lib/html-to-markdown.js";
import { flashHint } from "../lib/hint.js";
import { applyInsertedText, ensureEditing } from "./notes.js";
import { insertMilkdownText } from "./milkdown.js";

/** 可当作图片插入的扩展名。 */
const IMAGE_FILE_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** File → base64（不含 data: 前缀），供 Rust 侧写盘。 */
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** 处理 paste 事件（注册在 document 捕获阶段）。 */
export async function handlePaste(event) {
  if (ui.tab !== "note" || ui.settingsOpen) return;
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  if (!activeNote()) return;

  // 统一拦截：后续全部由我们插入
  event.preventDefault();
  event.stopPropagation();

  const plainTextRequested = consumePlainPaste();
  const items = Array.from(clipboard.items || []);
  const imageItem = items.find((entry) => entry.type && entry.type.indexOf("image/") === 0);

  // 1. 图片：保存到图片目录后以相对路径插入
  if (imageItem) {
    const file = imageItem.getAsFile();
    if (!file) return;
    await ensureEditing();
    flashHint("正在保存截图…");

    let source = "";
    try {
      const base64 = await fileToBase64(file);
      if (invoke) {
        const saved = await invoke("save_image", { data: base64 });
        source = saved && saved.relative ? saved.relative : saved && saved.path ? saved.path : "";
      } else {
        source = "data:" + file.type + ";base64," + base64;
      }
    } catch (error) {
      console.error("截图保存失败", error);
      flashHint("截图保存失败");
      return;
    }
    if (source) applyInsertedText("\n![](" + source + ")\n", "截图已插入");
    return;
  }

  await ensureEditing();
  const plain = clipboard.getData("text/plain") || "";

  // 2. 纯文本：按字面插入。不走 Markdown 解析，否则粘贴网址会被自动转成链接
  if (plainTextRequested) {
    insertMilkdownText(plain);
    return;
  }

  // 3. HTML 富文本 → Markdown
  const html = clipboard.getData("text/html");
  if (html && html.trim()) {
    let markdown = "";
    try {
      markdown = htmlToMarkdown(html);
    } catch (error) {
      console.error("HTML 转换失败", error);
    }
    if (markdown) {
      applyInsertedText("\n" + markdown + "\n", "已把 HTML 转换为 Markdown");
      return;
    }
  }

  // 兜底：纯文本按字面插入
  insertMilkdownText(plain);
}

/** 把拖入的文件路径插入正文；图片按 Markdown 图片插入。 */
async function insertDroppedFiles(paths) {
  if (ui.tab !== "note" || ui.settingsOpen) return;
  if (!activeNote()) return;
  await ensureEditing();

  const snippet = paths
    .map((file) => (IMAGE_FILE_RE.test(file) ? "![](" + file + ")" : file))
    .join("\n");
  applyInsertedText("\n" + snippet + "\n", "已插入 " + paths.length + " 个文件路径");
}

/** 监听 Tauri 原生拖拽事件，拖入时给 body 加高亮状态。 */
export function bindDragDrop() {
  if (!webview || !webview.onDragDropEvent) return;

  webview
    .onDragDropEvent((event) => {
      const payload = (event && event.payload) || {};
      if (payload.type === "enter" || payload.type === "over") {
        if (ui.tab === "note" && !ui.settingsOpen) document.body.classList.add("dragging");
      } else if (payload.type === "leave") {
        document.body.classList.remove("dragging");
      } else if (payload.type === "drop") {
        document.body.classList.remove("dragging");
        if (Array.isArray(payload.paths) && payload.paths.length) {
          insertDroppedFiles(payload.paths);
        }
      }
    })
    .catch((error) => console.error("拖拽监听失败", error));
}
