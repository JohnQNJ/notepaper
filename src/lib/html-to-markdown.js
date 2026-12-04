/**
 * HTML → Markdown 轻量转换。
 *
 * 用于从浏览器、Office、聊天工具复制富文本后粘贴的场景：
 * 只保留标题、段落、强调、代码、链接、图片、列表、引用、表格等常用结构。
 */

/** 这些标签的内容对 Markdown 无意义，直接跳过。 */
const HTML_SKIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "head",
  "meta",
  "link",
  "input",
  "button",
  "select",
  "textarea",
  "svg",
  "canvas",
  "iframe",
]);

function tidyBlock(text) {
  return String(text)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function tidyInline(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

function wrapInline(text, marker) {
  const value = tidyInline(text);
  return value ? marker + value + marker : "";
}

function renderHtmlChildren(node, options) {
  let output = "";
  node.childNodes.forEach((child) => {
    output += renderHtmlNode(child, options);
  });
  return output;
}

function renderHtmlChildrenExcept(node, excluded) {
  let output = "";
  node.childNodes.forEach((child) => {
    if (child.nodeType === 1 && excluded.includes(child.tagName.toLowerCase())) return;
    output += renderHtmlNode(child, {});
  });
  return output;
}

function renderHtmlList(list, ordered) {
  const lines = [];
  let index = 1;
  Array.from(list.children).forEach((child) => {
    if (child.tagName.toLowerCase() !== "li") return;
    const marker = ordered ? index++ + ". " : "- ";
    const content = tidyInline(renderHtmlChildrenExcept(child, ["ul", "ol"]));
    lines.push(marker + content);
    Array.from(child.children).forEach((nested) => {
      const tag = nested.tagName.toLowerCase();
      if (tag === "ul" || tag === "ol") {
        renderHtmlList(nested, tag === "ol")
          .split("\n")
          .filter(Boolean)
          .forEach((line) => lines.push("  " + line));
      }
    });
  });
  return lines.join("\n");
}

function renderHtmlTable(table) {
  const rows = Array.from(table.querySelectorAll("tr"))
    .map((row) =>
      Array.from(row.children)
        .filter((cell) => ["td", "th"].includes(cell.tagName.toLowerCase()))
        .map((cell) => tidyInline(renderHtmlChildren(cell, {})).replace(/\|/g, "\\|"))
    )
    .filter((cells) => cells.length);
  if (!rows.length) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const pad = (row) => row.concat(Array(width - row.length).fill(""));
  const lines = [
    "| " + pad(rows[0]).join(" | ") + " |",
    "| " + Array(width).fill("---").join(" | ") + " |",
  ];
  rows.slice(1).forEach((row) => lines.push("| " + pad(row).join(" | ") + " |"));
  return lines.join("\n");
}

function renderHtmlNode(node, options) {
  if (node.nodeType === 3) return node.nodeValue.replace(/\s+/g, " ");
  if (node.nodeType !== 1) return "";
  const tag = node.tagName.toLowerCase();
  if (HTML_SKIP_TAGS.has(tag)) return "";

  const heading = /^h([1-6])$/.exec(tag);
  if (heading) {
    return (
      "\n\n" +
      "#".repeat(Number(heading[1])) +
      " " +
      tidyInline(renderHtmlChildren(node, options)) +
      "\n\n"
    );
  }

  switch (tag) {
    case "p":
      return "\n\n" + tidyInline(renderHtmlChildren(node, options)) + "\n\n";
    case "br":
      return "  \n";
    case "hr":
      return "\n\n---\n\n";
    case "div":
    case "section":
    case "article":
    case "header":
    case "footer":
    case "main":
    case "aside":
    case "figure":
      return "\n" + renderHtmlChildren(node, options) + "\n";
    case "strong":
    case "b":
      return wrapInline(renderHtmlChildren(node, options), "**");
    case "em":
    case "i":
      return wrapInline(renderHtmlChildren(node, options), "*");
    case "del":
    case "s":
    case "strike":
      return wrapInline(renderHtmlChildren(node, options), "~~");
    case "code":
      return "`" + node.textContent.replace(/`/g, "'") + "`";
    case "pre": {
      const code = node.textContent.replace(/\n$/, "");
      return "\n\n```\n" + code + "\n```\n\n";
    }
    case "a": {
      const label = tidyInline(renderHtmlChildren(node, options));
      const href = node.getAttribute("href") || "";
      if (!href || /^javascript:/i.test(href)) return label;
      return "[" + (label || href) + "](" + href + ")";
    }
    case "img": {
      const src = node.getAttribute("src") || "";
      if (!src) return "";
      return "![" + (node.getAttribute("alt") || "") + "](" + src + ")";
    }
    case "blockquote": {
      const inner = tidyBlock(renderHtmlChildren(node, options));
      return (
        "\n\n" +
        inner
          .split("\n")
          .map((line) => (line ? "> " + line : ">"))
          .join("\n") +
        "\n\n"
      );
    }
    case "ul":
      return "\n" + renderHtmlList(node, false) + "\n";
    case "ol":
      return "\n" + renderHtmlList(node, true) + "\n";
    case "table":
      return "\n\n" + renderHtmlTable(node) + "\n\n";
    case "span":
    case "font":
    case "small":
    case "mark":
    case "sup":
    case "sub": {
      let inner = renderHtmlChildren(node, options);
      const style = (node.getAttribute("style") || "").toLowerCase();
      if (/font-weight\s*:\s*(bold|[6-9]00)/.test(style)) inner = wrapInline(inner, "**");
      if (/font-style\s*:\s*italic/.test(style)) inner = wrapInline(inner, "*");
      if (/line-through/.test(style)) inner = wrapInline(inner, "~~");
      return inner;
    }
    default:
      return renderHtmlChildren(node, options);
  }
}

function htmlToMarkdown(html) {
  if (!html || !html.trim()) return "";
  const doc = new DOMParser().parseFromString(String(html), "text/html");
  if (!doc.body) return "";
  return tidyBlock(renderHtmlChildren(doc.body, {}));
}

export { htmlToMarkdown };
