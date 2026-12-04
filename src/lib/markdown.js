/**
 * 轻量 Markdown 渲染器（阅读态使用）。
 *
 * 只覆盖便签常用语法：标题、段落、列表、任务列表、引用、表格、围栏代码块、
 * 行内强调/链接/图片。编辑态由 Milkdown 负责，这里不参与。
 * 图片地址经 imageSrc() 解析为可加载的协议 URL。
 */

import { escapeHtml } from "./dom.js";
import { imageSrc } from "./image-path.js";
import { renderCodeBlock } from "./highlight.js";

// CommonMark 可反斜杠转义的 ASCII 标点
const RE_MD_ESCAPE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;

// KaTeX 约 270KB，只有真的出现公式时才加载，不进首屏主包
let katexPromise = null;

function loadKatex() {
  katexPromise ||= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([mod]) => mod.default ?? mod
  );
  return katexPromise;
}

/**
 * 把公式占位元素替换成 KaTeX 渲染结果。
 * 阅读态先由 mdToHtml 输出空的 [data-tex] 占位，插入 DOM 后再调用这里补齐。
 */
export function renderMath(root) {
  if (!root) return;
  const nodes = root.querySelectorAll("[data-tex]");
  if (!nodes.length) return;
  loadKatex()
    .then((katex) => {
      nodes.forEach((el) => {
        katex.render(el.dataset.tex, el, {
          throwOnError: false,
          displayMode: el.dataset.display === "1",
        });
      });
    })
    .catch(() => {});
}

function renderInline(source) {
  if (!source) return "";
  const codes = [];
  let text = String(source).replace(/`([^`]+)`/g, (_m, code) => {
    codes.push("<code>" + escapeHtml(code) + "</code>");
    return "\u0000" + (codes.length - 1) + "\u0000";
  });

  // 行内公式 $...$：内容不以空格开头/结尾，避免把「$5 和 $10」误判成公式
  text = text.replace(/\$([^$\n]+)\$/g, (match, tex) => {
    if (/^\s|\s$/.test(tex)) return match;
    codes.push('<span class="np-math" data-tex="' + escapeHtml(tex) + '"></span>');
    return "\u0000" + (codes.length - 1) + "\u0000";
  });

  text = escapeHtml(text);

  // 还原 Markdown 反斜杠转义（序列化器会给纯文本里的 []() : 等加反斜杠）。
  // 先用占位符保护起来，避免 `\*a\*` 这类被还原后又被强调语法吃掉。
  const escapes = [];
  text = text.replace(RE_MD_ESCAPE, (_m, ch) => {
    escapes.push(ch);
    return "\u0001" + (escapes.length - 1) + "\u0001";
  });

  text = text.replace(/!\[([^\]]*)\]\(([^)]*)\)/g, (_m, alt, url) => {
    return '<img alt="' + alt + '" src="' + imageSrc(url) + '" />';
  });
  text = text.replace(/\[((?:\\.|[^\]])+)\]\(((?:\\.|[^)])*)\)/g, (_m, label, url) => {
    const href = url.trim().replace(/^<|>$/g, "").replace(/\\([\\()])/g, "$1");
    const textLabel = label.replace(/\\([\\[\]])/g, "$1");
    return '<a href="' + href + '">' + textLabel + "</a>";
  });
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  text = text.replace(/==([^=]+)==/g, "<mark>$1</mark>");

  text = text.replace(/\u0000(\d+)\u0000/g, (_m, index) => codes[Number(index)]);
  return text.replace(/\u0001(\d+)\u0001/g, (_m, index) => escapes[Number(index)]);
}

const RE_UL = /^\s*[-*+]\s+(.*)$/;
const RE_OL = /^\s*\d+[.)]\s+(.*)$/;
const RE_QUOTE = /^\s*>\s?/;
// 分隔行允许只有 1 个 `-`：Milkdown 序列化对齐表格时会输出 `| :- |` 这种短横线
const RE_TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isBlockStart(line) {
  return (
    /^\s*```/.test(line) ||
    /^#{1,6}\s+/.test(line) ||
    RE_QUOTE.test(line) ||
    RE_UL.test(line) ||
    RE_OL.test(line)
  );
}

function mdToHtml(markdown) {
  const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
  let html = "";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    const fence = line.match(/^\s*```\s*([\w+#.-]*)\s*$/);
    if (fence) {
      const buffer = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        buffer.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      html += renderCodeBlock(buffer.join("\n"), fence[1]);
      continue;
    }

    // 块级公式 $$...$$：支持单行与跨行
    if (/^\s*\$\$/.test(line)) {
      let body = line.replace(/^\s*\$\$/, "");
      const buffer = [];
      for (;;) {
        const close = body.indexOf("$$");
        if (close >= 0) {
          buffer.push(body.slice(0, close));
          i += 1;
          break;
        }
        buffer.push(body);
        i += 1;
        if (i >= lines.length) break;
        body = lines[i];
      }
      html +=
        '<div class="np-math-block" data-tex="' +
        escapeHtml(buffer.join("\n").trim()) +
        '" data-display="1"></div>';
      continue;
    }

    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      html += "<h" + level + ">" + renderInline(heading[2].trim()) + "</h" + level + ">";
      i += 1;
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      html += "<hr/>";
      i += 1;
      continue;
    }

    if (line.indexOf("|") !== -1 && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1])) {
      const headers = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].indexOf("|") !== -1 && lines[i].trim() !== "") {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      html += "<table><thead><tr>";
      headers.forEach((cell) => {
        html += "<th>" + renderInline(cell) + "</th>";
      });
      html += "</tr></thead><tbody>";
      rows.forEach((row) => {
        html += "<tr>";
        headers.forEach((_cell, index) => {
          html += "<td>" + renderInline(row[index] || "") + "</td>";
        });
        html += "</tr>";
      });
      html += "</tbody></table>";
      continue;
    }

    if (RE_QUOTE.test(line)) {
      const buffer = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) {
        buffer.push(lines[i].replace(RE_QUOTE, ""));
        i += 1;
      }
      html += "<blockquote>" + mdToHtml(buffer.join("\n")) + "</blockquote>";
      continue;
    }

    if (RE_UL.test(line) || RE_OL.test(line)) {
      const ordered = RE_OL.test(line);
      const pattern = ordered ? RE_OL : RE_UL;
      let items = "";
      while (i < lines.length && pattern.test(lines[i])) {
        const raw = lines[i].match(pattern)[1];
        const task = raw.match(/^\[( |x|X)\]\s+(.*)$/);
        if (task) {
          items +=
            '<li class="task"><span class="task-box' +
            (task[1].toLowerCase() === "x" ? " done" : "") +
            '"></span><span>' +
            renderInline(task[2]) +
            "</span></li>";
        } else {
          items += "<li>" + renderInline(raw) + "</li>";
        }
        i += 1;
      }
      html += ordered ? "<ol>" + items + "</ol>" : "<ul>" + items + "</ul>";
      continue;
    }

    const buffer = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !isBlockStart(lines[i]) &&
      !(lines[i].indexOf("|") !== -1 && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1]))
    ) {
      buffer.push(lines[i]);
      i += 1;
    }
    html += "<p>" + renderInline(buffer.join("\n")).replace(/\n/g, "<br/>") + "</p>";
  }

  return html;
}

export { mdToHtml, renderInline };
