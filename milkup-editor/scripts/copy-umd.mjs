import { copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// 让 script 标签可以直接加载 .js（.cjs 在部分静态服务器上 MIME 类型不正确）
const source = fileURLToPath(new URL("../dist/milkup-editor.umd.cjs", import.meta.url));
const target = fileURLToPath(new URL("../dist/milkup-editor.umd.js", import.meta.url));

if (!existsSync(source)) {
  throw new Error(`UMD bundle not found: ${source}`);
}

copyFileSync(source, target);
console.log("Copied milkup-editor.umd.cjs -> milkup-editor.umd.js");
