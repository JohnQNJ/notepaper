/**
 * Milkup Instant Editor
 *
 * 从 Milkup 自研 ProseMirror 内核中抽离的即时渲染 Markdown 编辑器。
 * - 浏览器独立运行
 * - 作为库嵌入任意项目
 * - 提供 <milkup-editor> Web Component
 */

import "./theme";

export * from "./engine";
export * from "./embed";

import { defineMilkupElement } from "./embed";

// 浏览器环境下自动注册自定义元素；SSR 环境由调用方显式调用 defineMilkupElement()
if (typeof window !== "undefined" && window.customElements) {
  defineMilkupElement();
}
