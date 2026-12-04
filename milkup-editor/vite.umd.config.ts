import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./src/index.ts", import.meta.url));

/**
 * UMD 构建：script 标签直接使用，必须把 mermaid 一起内联，
 * 因为 UMD 不支持代码分割。
 */
export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2020",
    sourcemap: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 100000,
    lib: {
      entry,
      name: "Milkup",
      formats: ["umd"],
      fileName: () => "milkup-editor.umd.cjs",
      cssFileName: "milkup-editor",
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        exports: "named",
      },
    },
  },
});
