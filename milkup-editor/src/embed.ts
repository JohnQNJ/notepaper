import { createMilkupEditor, type MilkupConfig } from "./engine";
import type { MilkupEditor as MilkupEditorClass } from "./engine/editor";

export type MilkupTheme = "light" | "dark" | "auto";

export interface MountOptions extends MilkupConfig {
  /** 主题；auto 跟随系统 prefers-color-scheme */
  theme?: MilkupTheme;
  /** 追加到 ProseMirror 根节点上的类名 */
  editorClassName?: string;
}

export type MountedMilkupEditor = MilkupEditorClass & {
  /** 包裹编辑器、承载主题变量的宿主节点 */
  readonly root: HTMLElement;
  /** 切换主题 */
  setTheme: (theme: MilkupTheme) => void;
  /** 当前实际生效的主题（auto 已解析） */
  getResolvedTheme: () => "light" | "dark";
};

const DEFAULT_TAG_NAME = "milkup-editor";

// SSR / Node 环境下没有 HTMLElement，用空基类占位，保证模块可以安全导入
const HTMLElementBase: typeof HTMLElement =
  typeof HTMLElement !== "undefined"
    ? HTMLElement
    : (class {} as unknown as typeof HTMLElement);

function resolveTheme(theme: MilkupTheme): "light" | "dark" {
  if (theme !== "auto") return theme;
  if (typeof window === "undefined" || !window.matchMedia) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolveTarget(target: string | HTMLElement): HTMLElement {
  if (typeof target !== "string") return target;
  const element = document.querySelector<HTMLElement>(target);
  if (!element) {
    throw new Error(`milkup-editor: mount target "${target}" not found`);
  }
  return element;
}

/**
 * 在任意 DOM 容器中挂载即时渲染编辑器。
 *
 * ```ts
 * const editor = mountMilkupEditor("#editor", {
 *   content: "# Hello",
 *   theme: "auto",
 * });
 * ```
 */
export function mountMilkupEditor(
  target: string | HTMLElement,
  options: MountOptions = {}
): MountedMilkupEditor {
  const host = resolveTarget(target);
  const { theme = "auto", editorClassName, ...config } = options;

  const root = document.createElement("div");
  root.className = "milkup-root";
  root.dataset.milkupTheme = resolveTheme(theme);

  const mount = document.createElement("div");
  mount.className = "milkup-mount";
  root.appendChild(mount);
  host.appendChild(root);

  const editor = createMilkupEditor(mount, config);
  if (editorClassName) {
    editor.view.dom.classList.add(...editorClassName.split(/\s+/).filter(Boolean));
  }

  const media =
    theme === "auto" && typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
  const onSchemeChange = () => {
    const resolved = resolveTheme("auto");
    root.dataset.milkupTheme = resolved;
  };
  media?.addEventListener("change", onSchemeChange);

  const setTheme = (next: MilkupTheme) => {
    const resolved = resolveTheme(next);
    root.dataset.milkupTheme = resolved;
  };
  const getResolvedTheme = (): "light" | "dark" =>
    root.dataset.milkupTheme === "dark" ? "dark" : "light";

  const originalDestroy = editor.destroy.bind(editor);
  const mounted: MountedMilkupEditor = Object.assign(editor, {
    root,
    setTheme,
    getResolvedTheme,
    destroy: () => {
      media?.removeEventListener("change", onSchemeChange);
      originalDestroy();
      root.remove();
    },
  });

  setTheme(theme);
  return mounted;
}

/**
 * Web Component 封装，便于在任何框架/纯 HTML 中直接使用：
 *
 * ```html
 * <milkup-editor theme="light" placeholder="写点什么..."></milkup-editor>
 * ```
 */
export class MilkupElement extends HTMLElementBase {
  static get observedAttributes(): string[] {
    return ["value", "theme", "readonly", "placeholder", "source-view"];
  }

  private mounted: MountedMilkupEditor | null = null;
  private pendingValue: string | null = null;
  private syncingValue = false;

  get editor(): MountedMilkupEditor | null {
    return this.mounted;
  }

  get value(): string {
    return this.mounted?.getMarkdown() ?? this.pendingValue ?? this.getAttribute("value") ?? "";
  }

  set value(next: string) {
    this.pendingValue = next ?? "";
    if (!this.mounted) return;
    if (this.mounted.getMarkdown() === this.pendingValue) return;
    this.syncingValue = true;
    this.mounted.setMarkdown(this.pendingValue);
    this.syncingValue = false;
  }

  get theme(): MilkupTheme {
    return (this.getAttribute("theme") as MilkupTheme) || "auto";
  }

  set theme(value: MilkupTheme) {
    if (value) this.setAttribute("theme", value);
    else this.removeAttribute("theme");
  }

  get readonly(): boolean {
    return this.hasAttribute("readonly");
  }

  set readonly(value: boolean) {
    this.toggleAttribute("readonly", value);
  }

  connectedCallback(): void {
    if (this.mounted) return;

    this.classList.add("milkup-element");
    this.mounted = mountMilkupEditor(this, {
      theme: this.theme,
      content: this.pendingValue ?? this.getAttribute("value") ?? "",
      readonly: this.readonly,
      sourceView: this.hasAttribute("source-view"),
      placeholder: this.getAttribute("placeholder") || undefined,
    });

    this.mounted.on("change", ({ markdown }: { markdown: string }) => {
      if (this.syncingValue) return;
      this.pendingValue = markdown;
      this.dispatchEvent(
        new CustomEvent("milkup-change", {
          detail: { markdown },
          bubbles: true,
        })
      );
    });
  }

  disconnectedCallback(): void {
    this.mounted?.destroy();
    this.mounted = null;
  }

  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
    if (oldValue === newValue) return;
    if (!this.mounted) return;

    switch (name) {
      case "value":
        if (newValue !== null) this.value = newValue;
        break;
      case "theme":
        this.mounted.setTheme((newValue as MilkupTheme) || "auto");
        break;
      case "readonly":
        this.mounted.updateConfig({ readonly: newValue !== null });
        break;
      case "placeholder":
        this.mounted.updateConfig({ placeholder: newValue || undefined });
        break;
      case "source-view":
        this.mounted.updateConfig({ sourceView: newValue !== null });
        break;
    }
  }
}

/** 注册 <milkup-editor> 自定义元素 */
export function defineMilkupElement(tagName: string = DEFAULT_TAG_NAME): void {
  if (typeof window === "undefined" || !window.customElements) return;
  if (window.customElements.get(tagName)) return;
  window.customElements.define(tagName, class extends MilkupElement {});
}
