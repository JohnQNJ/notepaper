// 前端打包脚本：用 esbuild 把 src/main.js bundle 到 dist/，并复制静态资源。
// Tauri 通过 frontendDist=../dist 加载产物。dev 模式用 --watch 增量构建。
import { context } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

const watch = process.argv.includes("--watch");

const ctx = await context({
  entryPoints: ["src/main.js"],
  bundle: true,
  outdir: "dist",
  entryNames: "[name]",
  chunkNames: "chunks/[name]-[hash]",
  // esm + splitting：把 Milkdown 等动态 import 拆成独立 chunk，首屏只加载主包，进入编辑才按需加载。
  format: "esm",
  splitting: true,
  target: "es2020",
  sourcemap: true,
  logLevel: "info",
});

function copyStatic() {
  // styles.css 已由 main.js 顶部 import 经 esbuild 抽进 main.css，无需单独复制。
  mkdirSync("dist", { recursive: true });
  copyFileSync("src/index.html", "dist/index.html");
}

if (watch) {
  copyStatic();
  await ctx.watch();
  console.log("[build-frontend] watching for changes...");
  await new Promise(() => {});
} else {
  await ctx.rebuild();
  copyStatic();
  await ctx.dispose();
  console.log("[build-frontend] build done -> dist/");
}
