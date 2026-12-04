import { mountMilkupEditor, type MilkupTheme } from "../index";
import "katex/dist/katex.min.css";
import sample from "./sample.md?raw";
import "./demo.css";

const editorHost = document.querySelector<HTMLElement>("#editor");
const themeSelect = document.querySelector<HTMLSelectElement>("#theme-select");
const sourceViewToggle = document.querySelector<HTMLInputElement>("#source-view");
const readonlyToggle = document.querySelector<HTMLInputElement>("#readonly");
const copyButton = document.querySelector<HTMLButtonElement>("#copy-markdown");
const statsEl = document.querySelector<HTMLElement>("#stats");

if (
  !editorHost ||
  !themeSelect ||
  !sourceViewToggle ||
  !readonlyToggle ||
  !copyButton ||
  !statsEl
) {
  throw new Error("Demo markup is incomplete");
}

const editor = mountMilkupEditor(editorHost, {
  content: sample,
  theme: "auto",
  placeholder: "写点什么吧...",
  pasteConfig: {
    // 浏览器中默认将粘贴/拖入的图片转成 base64
    getImagePasteMethod: () => "base64",
  },
});

function updateStats(): void {
  const markdown = editor.getMarkdown();
  const chars = markdown.replace(/\s/g, "").length;
  const lines = markdown.split("\n").length;
  statsEl!.textContent = `${chars} 字符 · ${lines} 行`;
  statsEl!.dataset.empty = markdown.trim() ? "false" : "true";
}

updateStats();
editor.on("change", updateStats);

const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
function applyDemoTheme(): void {
  document.documentElement.dataset.demoTheme = editor.getResolvedTheme();
}
applyDemoTheme();
darkMedia.addEventListener("change", applyDemoTheme);

themeSelect.addEventListener("change", () => {
  editor.setTheme(themeSelect.value as MilkupTheme);
  applyDemoTheme();
});

sourceViewToggle.addEventListener("change", () => {
  editor.updateConfig({ sourceView: sourceViewToggle.checked });
});

readonlyToggle.addEventListener("change", () => {
  editor.updateConfig({ readonly: readonlyToggle.checked });
});

copyButton.addEventListener("click", async () => {
  const markdown = editor.getMarkdown();
  try {
    await navigator.clipboard.writeText(markdown);
    copyButton.textContent = "已复制";
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = markdown;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
    copyButton.textContent = "已复制";
  }
  window.setTimeout(() => {
    copyButton.textContent = "复制 Markdown";
  }, 1500);
});

// 方便在控制台调试
(window as any).milkup = {
  editor,
  getMarkdown: () => editor.getMarkdown(),
  setMarkdown: (value: string) => editor.setMarkdown(value),
};
