/**
 * Vite 配置。
 *
 * - root 指向 src/，与原来的目录结构保持一致
 * - 产物输出到项目根的 dist/，Tauri 通过 frontendDist 加载
 * - dev 服务器固定 1420 端口，供 tauri dev 的 devUrl 使用（支持 HMR）
 * - Vue 只用于界面外壳与面板，Milkdown 编辑器仍是原生模块并按需懒加载
 */
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  root: "src",
  plugins: [vue()],
  // 只用组合式 API，去掉选项式 API 与生产环境 devtools 的运行时体积
  define: {
    __VUE_OPTIONS_API__: false,
    __VUE_PROD_DEVTOOLS__: false,
  },
  // Tauri 生产环境通过自定义协议加载，使用相对路径更稳妥
  base: "./",
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "es2020",
    sourcemap: true,
  },
  // 不遮挡 Tauri 的日志输出
  clearScreen: false,
});
