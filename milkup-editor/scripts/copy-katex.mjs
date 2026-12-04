import { copyFileSync, cpSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// 把 KaTeX 的 CSS 与字体一起放进 dist，使用方可直接 import "milkup-editor/katex.css"
const katexDist = fileURLToPath(new URL("../node_modules/katex/dist", import.meta.url));
const outDir = fileURLToPath(new URL("../dist", import.meta.url));

if (!existsSync(katexDist)) {
  throw new Error(`KaTeX dist not found: ${katexDist}`);
}

mkdirSync(outDir, { recursive: true });
copyFileSync(`${katexDist}/katex.min.css`, `${outDir}/katex.css`);
cpSync(`${katexDist}/fonts`, `${outDir}/fonts`, { recursive: true });
console.log("Copied KaTeX CSS + fonts -> dist/katex.css, dist/fonts/");
