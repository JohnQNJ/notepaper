import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  server: {
    port: 4317,
    open: true,
  },
  build: {
    outDir: "dist-demo",
    emptyOutDir: true,
    target: "es2020",
    chunkSizeWarningLimit: 6000,
  },
});
