/**
 * Tauri 运行时桥接。
 *
 * 应用通过 `withGlobalTauri` 暴露 `window.__TAURI__`。在纯浏览器里打开
 * dist/index.html 时这些值会是空的，调用方据此降级为预览模式。
 */

export const tauri = window.__TAURI__ || {};

/** 调用 Rust 命令；浏览器预览下为 undefined。 */
export const invoke = tauri.core && tauri.core.invoke;

/** 当前窗口句柄，用于最小化/关闭/置顶/显示。 */
export const appWindow =
  tauri.window && tauri.window.getCurrentWindow ? tauri.window.getCurrentWindow() : null;

/** 当前 Webview 句柄，用于监听原生文件拖拽事件。 */
export const webview =
  tauri.webview && tauri.webview.getCurrentWebview ? tauri.webview.getCurrentWebview() : null;
