import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

/**
 * 构建可双击打开的单文件 HTML（CSS/JS/字体全部内联）。
 * 产物：dist-standalone/index.html
 */
export default defineConfig({
  root,
  plugins: [viteSingleFile()],
  build: {
    outDir: "dist-standalone",
    emptyOutDir: true,
    target: "es2020",
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 100_000,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
