/**
 * milkup-editor 迁移 spike（仅本地验证，不参与应用构建）。
 *
 * 目的：在不动现有 Milkdown 编辑器的前提下，验证三件事：
 * 1. 现有笔记的 Markdown 往返是否无损（自研 parser/serializer 与 remark 行为不同）
 * 2. 相对图片路径能否通过 imagePathProcessor 映射到 notepaper:// 协议
 * 3. 主题 / 源码视图 / 光标附近显源码的行为是否符合预期
 *
 * 打开方式：npm run dev 后访问 http://localhost:1420/spike.html
 */

import { mountMilkupEditor } from "milkup-editor";
import "milkup-editor/style.css";
import "milkup-editor/katex.css";
import { imageSrc, isRelativeRef, setDataDir } from "./lib/image-path.js";
import { invoke } from "./lib/tauri.js";

const SAMPLE = [
  "# 标题",
  "",
  "支持 **粗体**、*斜体*、~~删除线~~、`行内代码`、==高亮==。",
  "",
  "行内公式 $x^2 + y^2 = z^2$ 与块级公式：",
  "",
  "$$",
  "E = mc^2",
  "$$",
  "",
  "| 表格1 | 表格2 |",
  "| --- | --- |",
  "| 支持 | 编辑 |",
  "| $d$ | 公式 |",
  "",
  "- [x] 已完成的待办",
  "- [ ] 未完成的待办",
  "",
  "> 引用文本",
  "",
  "```js",
  'console.log("hello");',
  "```",
  "",
  "---",
  "",
  "![图片](images/demo.png)",
  "",
  "结尾段落。",
].join("\n");

const els = {
  editor: document.querySelector("#spike-editor"),
  input: document.querySelector("#spike-input"),
  diff: document.querySelector("#spike-diff"),
  status: document.querySelector("#spike-status"),
};

// 图片相对路径要先知道数据目录，才能在渲染时拼成 notepaper:// 协议
async function syncDataDirFromApp() {
  if (!invoke) return;
  try {
    const settings = await invoke("get_settings");
    if (settings && settings.dataDir) setDataDir(settings.dataDir);
  } catch (error) {
    console.warn("读取数据目录失败", error);
  }
}

await syncDataDirFromApp();

const editor = mountMilkupEditor(els.editor, {
  content: SAMPLE,
  theme: "auto",
  placeholder: "写点什么…",
  // 相对路径 → notepaper:// 协议；反向保持原样（落盘仍存相对路径）
  imagePathProcessor: {
    process: (path) => (isRelativeRef(path) ? imageSrc(path) : path),
    reverse: (path) => path,
  },
  pasteConfig: {
    getImagePasteMethod: () => "base64",
  },
});

/** 逐行对比，返回前若干处差异，方便判断往返是否无损。 */
function diffLines(before, after) {
  const a = String(before).replace(/\r\n?/g, "\n").split("\n");
  const b = String(after).replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max && out.length < 8; i += 1) {
    if ((a[i] ?? "<缺行>") !== (b[i] ?? "<缺行>")) {
      out.push(`第 ${i + 1} 行\n  - ${JSON.stringify(a[i] ?? null)}\n  + ${JSON.stringify(b[i] ?? null)}`);
    }
  }
  return out;
}

function roundtrip(markdown) {
  editor.setMarkdown(markdown);
  return editor.getMarkdown();
}

function runRoundtrip(markdown) {
  const before = String(markdown ?? "").replace(/\r\n?/g, "\n").trimEnd();
  const after = String(roundtrip(before) ?? "").replace(/\r\n?/g, "\n").trimEnd();
  const diff = diffLines(before, after);
  return { ok: diff.length === 0 && before === after, before, after, diff };
}

function show(result) {
  els.diff.textContent = result.ok
    ? "往返无损 ✅"
    : "存在差异 ❌\n\n" + result.diff.join("\n\n");
  els.status.textContent = result.ok ? "往返无损" : "有差异";
}

els.input.value = SAMPLE;
document.querySelector("#roundtrip").addEventListener("click", () => {
  show(runRoundtrip(els.input.value));
});
document.querySelector("#themeLight").addEventListener("click", () => editor.setTheme("light"));
document.querySelector("#themeDark").addEventListener("click", () => editor.setTheme("dark"));
let sourceViewOn = false;
document.querySelector("#sourceView").addEventListener("click", () => {
  sourceViewOn = !sourceViewOn;
  editor.updateConfig({ sourceView: sourceViewOn });
  els.status.textContent = sourceViewOn ? "源码视图：开" : "源码视图：关";
});

els.status.textContent = "就绪";

// 供 CDP 探针调用
window.__spike = {
  ready: true,
  mountVersion: "0.1.0",
  getMarkdown: () => editor.getMarkdown(),
  setMarkdown: (md) => editor.setMarkdown(md),
  roundtrip: (md) => runRoundtrip(md),
  setTheme: (theme) => editor.setTheme(theme),
  resolvedTheme: () => editor.getResolvedTheme(),
  toggleSourceView: () => editor.toggleSourceView(),
  editor,
};
