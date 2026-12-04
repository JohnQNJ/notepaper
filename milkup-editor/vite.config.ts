import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./src/index.ts", import.meta.url));

/**
 * ESM 构建：保留 mermaid 为外部动态 import，
 * 宿主项目可以按需加载 / 代码分割 Mermaid，而不是一律塞进主 chunk。
 */
export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2020",
    sourcemap: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 6000,
    lib: {
      entry,
      formats: ["es"],
      fileName: () => "milkup-editor.mjs",
      cssFileName: "milkup-editor",
    },
    rollupOptions: {
      external: ["mermaid"],
    },
  },
});
