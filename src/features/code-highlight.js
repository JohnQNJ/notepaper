/**
 * 编辑态代码高亮的「范围分词器」。
 *
 * 阅读态由 highlight.js 直接产出 HTML；编辑态不能替换节点内容（会破坏光标与
 * 输入），所以这里只输出 [{from, to, cls}] 区间，交给 ProseMirror 的 Decoration
 * 叠加高亮，代码块本身仍是可编辑的纯文本。
 *
 * 分词规则与 highlight.js 保持一致，复用同一套关键字与注释风格，因此两处的
 * 着色结果基本等价。
 */

import { CODE_KEYWORDS, HASH_COMMENT_LANGS, normalizeLang } from "../lib/highlight.js";

const MARKUP_LANGS = new Set(["html", "xml", "svg", "vue"]);
const CSS_LANGS = new Set(["css", "scss", "less"]);

/** 收集正则各分组命中的区间。pick(match) 返回类名或空。 */
function collect(re, code, pick) {
  const out = [];
  re.lastIndex = 0;
  let match;
  while ((match = re.exec(code))) {
    // 零长匹配会让 lastIndex 卡住，直接跳过
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    const cls = pick(match);
    if (cls) out.push({ from: match.index, to: match.index + match[0].length, cls });
  }
  return out;
}

function tokenizeMarkup(code) {
  const out = [];
  const re = /(<!--[\s\S]*?-->)|(<\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)(\/?>)/g;
  let match;
  while ((match = re.exec(code))) {
    if (match[1]) {
      out.push({ from: match.index, to: match.index + match[1].length, cls: "tok-comment" });
      continue;
    }
    // 标签名
    const tagStart = match.index + match[2].length;
    if (match[3]) out.push({ from: tagStart, to: tagStart + match[3].length, cls: "tok-tag" });

    // 属性名与属性值
    const attrsStart = tagStart + match[3].length;
    const attrRe = /([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g;
    let attr;
    while ((attr = attrRe.exec(match[4]))) {
      const base = attrsStart + attr.index;
      out.push({ from: base, to: base + attr[1].length, cls: "tok-attr" });
      const valueStart = base + attr[1].length + attr[2].length;
      out.push({ from: valueStart, to: valueStart + attr[3].length, cls: "tok-string" });
    }
  }
  return out;
}

function tokenizeCss(code) {
  const re =
    /(\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([\w-]+)(?=\s*:)|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vw|vh|s|ms|deg)?\b)/g;
  return collect(re, code, (m) =>
    m[1] ? "tok-comment" : m[2] ? "tok-string" : m[3] ? "tok-attr" : "tok-number"
  );
}

function tokenizeGeneric(code, lang) {
  const comment = HASH_COMMENT_LANGS.has(lang)
    ? "#[^\\n]*"
    : lang === "sql"
      ? "--[^\\n]*"
      : "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/";
  const re = new RegExp(
    "(" +
      comment +
      ")" +
      "|(\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*'|`(?:[^`\\\\]|\\\\.)*`)" +
      "|(\\b(?:0[xX][0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b)" +
      "|(\\b(?:true|false|null|True|False|None|undefined|nil)\\b)" +
      "|([A-Za-z_$][\\w$]*)(?=\\s*\\()" +
      "|([A-Za-z_$][\\w$]*\\b)",
    "g"
  );
  return collect(re, code, (m) => {
    if (m[1]) return "tok-comment";
    if (m[2]) return "tok-string";
    if (m[3]) return "tok-number";
    if (m[4]) return "tok-bool";
    if (m[5]) return CODE_KEYWORDS.has(m[5]) ? "tok-keyword" : "tok-fn";
    if (m[6]) return CODE_KEYWORDS.has(m[6]) ? "tok-keyword" : "";
    return "";
  });
}

/**
 * 把一段代码切成高亮区间。
 * @param {string} code 代码原文
 * @param {string} lang 语言标识（可为空）
 * @returns {{from:number,to:number,cls:string}[]} 按 from 升序，互不重叠
 */
function tokenizeCode(code, lang) {
  if (!code) return [];
  const key = normalizeLang(lang);
  let tokens;
  if (MARKUP_LANGS.has(key)) tokens = tokenizeMarkup(code);
  else if (CSS_LANGS.has(key)) tokens = tokenizeCss(code);
  else if (!key) return [];
  else tokens = tokenizeGeneric(code, key);

  tokens.sort((a, b) => a.from - b.from || a.to - b.to);
  // 去掉被前一个区间包含的重叠项，避免 Decoration 嵌套错乱
  const result = [];
  let cursor = 0;
  for (const token of tokens) {
    if (token.from < cursor || token.to <= token.from) continue;
    result.push(token);
    cursor = token.to;
  }
  return result;
}

export { tokenizeCode };
