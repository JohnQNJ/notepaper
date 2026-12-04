/**
 * Markdown 代码块的语法高亮与渲染。
 *
 * 这是一个极简的、无第三方依赖的高亮器：按语言选择不同的正则分词，
 * 输出带 tok-* 类名的 span，颜色由主题 CSS 变量控制。
 * 复制按钮通过 [data-copy] 交给笔记视图代理点击。
 */

import { escapeHtml } from "./dom.js";
import { flashHint } from "./hint.js";

const CODE_LANG_LABEL = {
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  json: "JSON",
  html: "HTML",
  xml: "XML",
  svg: "SVG",
  vue: "Vue",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  rs: "Rust",
  rust: "Rust",
  py: "Python",
  python: "Python",
  java: "Java",
  kt: "Kotlin",
  kotlin: "Kotlin",
  swift: "Swift",
  go: "Go",
  c: "C",
  h: "C",
  cpp: "C++",
  "c++": "C++",
  cc: "C++",
  cs: "C#",
  csharp: "C#",
  sh: "Shell",
  bash: "Bash",
  zsh: "Zsh",
  shell: "Shell",
  powershell: "PowerShell",
  ps1: "PowerShell",
  sql: "SQL",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  md: "Markdown",
  markdown: "Markdown",
  php: "PHP",
  rb: "Ruby",
  ruby: "Ruby",
  dart: "Dart",
  lua: "Lua",
  ini: "INI",
};

const CODE_KEYWORDS = new Set(
  (
    "function fn func def class struct impl interface extends implements import from export default " +
    "return if else elif for foreach while do switch case break continue new const let var static " +
    "public private protected async await yield try catch except finally throw throws raise with " +
    "in of as is not and or typeof instanceof void int long float double string bool boolean char " +
    "byte short self this super use mod mut pub crate where trait enum type package namespace " +
    "echo then fi done esac local set typedef sizeof delete virtual override abstract final sealed " +
    "readonly get set constructor lambda val object when match loop until"
  ).split(/\s+/)
);

const HASH_COMMENT_LANGS = new Set([
  "py",
  "python",
  "sh",
  "bash",
  "zsh",
  "shell",
  "powershell",
  "ps1",
  "yaml",
  "yml",
  "toml",
  "ini",
  "rb",
  "ruby",
  "r",
]);

function normalizeLang(lang) {
  return String(lang || "")
    .trim()
    .toLowerCase()
    .replace(/^\./, "");
}

function highlightAttrs(source) {
  const re = /([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g;
  let out = "";
  let last = 0;
  let match;
  while ((match = re.exec(source))) {
    out += escapeHtml(source.slice(last, match.index));
    out += '<span class="tok-attr">' + escapeHtml(match[1]) + "</span>";
    out += escapeHtml(match[2]);
    out += '<span class="tok-string">' + escapeHtml(match[3]) + "</span>";
    last = re.lastIndex;
  }
  out += escapeHtml(source.slice(last));
  return out;
}

function highlightMarkup(code) {
  const re = /(<!--[\s\S]*?-->)|(<\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)(\/?>)/g;
  let out = "";
  let last = 0;
  let match;
  while ((match = re.exec(code))) {
    out += escapeHtml(code.slice(last, match.index));
    if (match[1]) {
      out += '<span class="tok-comment">' + escapeHtml(match[1]) + "</span>";
    } else {
      out += escapeHtml(match[2]);
      out += '<span class="tok-tag">' + escapeHtml(match[3]) + "</span>";
      out += highlightAttrs(match[4]);
      out += escapeHtml(match[5]);
    }
    last = re.lastIndex;
  }
  out += escapeHtml(code.slice(last));
  return out;
}

function highlightCss(code) {
  const re =
    /(\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([\w-]+)(?=\s*:)|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vw|vh|s|ms|deg)?\b)/g;
  let out = "";
  let last = 0;
  let match;
  while ((match = re.exec(code))) {
    out += escapeHtml(code.slice(last, match.index));
    if (match[1]) {
      out += '<span class="tok-comment">' + escapeHtml(match[1]) + "</span>";
    } else if (match[2]) {
      out += '<span class="tok-string">' + escapeHtml(match[2]) + "</span>";
    } else if (match[3]) {
      out += '<span class="tok-attr">' + escapeHtml(match[3]) + "</span>";
    } else {
      out += '<span class="tok-number">' + escapeHtml(match[4]) + "</span>";
    }
    last = re.lastIndex;
  }
  out += escapeHtml(code.slice(last));
  return out;
}

function highlightGeneric(code, lang) {
  const comment = HASH_COMMENT_LANGS.has(lang)
    ? "#[^\\n]*"
    : lang === "sql"
      ? "--[^\\n]*"
      : "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/";
  const re = new RegExp(
    "(" +
      comment +
      ")|(\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*'|`(?:[^`\\\\]|\\\\.)*`)" +
      "|(\\b(?:0[xX][0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b)" +
      "|(\\b(?:true|false|null|True|False|None|undefined|nil)\\b)" +
      "|([A-Za-z_$][\\w$]*)(?=\\s*\\()" +
      "|([A-Za-z_$][\\w$]*\\b)",
    "g"
  );
  let out = "";
  let last = 0;
  let match;
  while ((match = re.exec(code))) {
    out += escapeHtml(code.slice(last, match.index));
    if (match[1]) {
      out += '<span class="tok-comment">' + escapeHtml(match[1]) + "</span>";
    } else if (match[2]) {
      out += '<span class="tok-string">' + escapeHtml(match[2]) + "</span>";
    } else if (match[3]) {
      out += '<span class="tok-number">' + escapeHtml(match[3]) + "</span>";
    } else if (match[4]) {
      out += '<span class="tok-bool">' + escapeHtml(match[4]) + "</span>";
    } else if (match[5]) {
      out += CODE_KEYWORDS.has(match[5])
        ? '<span class="tok-keyword">' + escapeHtml(match[5]) + "</span>"
        : '<span class="tok-fn">' + escapeHtml(match[5]) + "</span>";
    } else if (CODE_KEYWORDS.has(match[6])) {
      out += '<span class="tok-keyword">' + escapeHtml(match[6]) + "</span>";
    } else {
      out += escapeHtml(match[6]);
    }
    last = re.lastIndex;
  }
  out += escapeHtml(code.slice(last));
  return out;
}

function highlightCode(code, lang) {
  if (!code) return "";
  if (lang === "html" || lang === "xml" || lang === "svg" || lang === "vue") {
    return highlightMarkup(code);
  }
  if (lang === "css" || lang === "scss" || lang === "less") {
    return highlightCss(code);
  }
  if (!lang) return escapeHtml(code);
  return highlightGeneric(code, lang);
}

function renderCodeBlock(code, lang) {
  const key = normalizeLang(lang);
  const label = CODE_LANG_LABEL[key] || (key ? key.toUpperCase() : "代码");
  return (
    '<div class="code-block">' +
    '<div class="code-head"><span class="code-lang">' +
    escapeHtml(label) +
    "</span>" +
    '<button type="button" class="code-copy" data-copy>复制</button></div>' +
    "<pre><code class=\"language-" +
    escapeHtml(key || "text") +
    '">' +
    highlightCode(code, key) +
    "</code></pre></div>"
  );
}

function copyCode(button) {
  const block = button.closest(".code-block");
  const codeEl = block ? block.querySelector("pre code") : null;
  if (!codeEl) return;

  const done = () => {
    button.textContent = "已复制";
    button.classList.add("done");
    clearTimeout(button._copyTimer);
    button._copyTimer = setTimeout(() => {
      button.textContent = "复制";
      button.classList.remove("done");
    }, 1300);
  };

  const fallback = () => {
    const area = document.createElement("textarea");
    area.value = codeEl.textContent;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    try {
      document.execCommand("copy");
      done();
    } catch (error) {
      flashHint("复制失败");
    }
    area.remove();
  };

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(codeEl.textContent).then(done).catch(fallback);
  } else {
    fallback();
  }
}

export {
  CODE_KEYWORDS,
  HASH_COMMENT_LANGS,
  highlightCode,
  normalizeLang,
  renderCodeBlock,
  copyCode,
};
