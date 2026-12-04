function dirname(filePath: string): string {
  const sep = filePath.includes("\\") ? "\\" : "/";
  const lastIndex = filePath.lastIndexOf(sep);
  return lastIndex === -1 ? "." : filePath.substring(0, lastIndex);
}

function joinPath(dir: string, relative: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  let rel = relative;
  while (rel.startsWith("./") || rel.startsWith(".\\")) {
    rel = rel.substring(2);
  }
  while (rel.startsWith("/") || rel.startsWith("\\")) {
    rel = rel.substring(1);
  }
  return (dir + sep + rel).replace(/\\/g, "/");
}

function getWindow(): (Window & { electronAPI?: any; __currentFilePath?: string | null }) | null {
  return typeof window === "undefined" ? null : (window as any);
}

function isAbsoluteLocalPath(src: string): boolean {
  if (!src) return false;

  const platform = getWindow()?.electronAPI?.platform;
  if (platform === "win32") {
    return /^[a-z]:[\\/]/i.test(src) || /^\\\\[^\\]/.test(src);
  }

  // 浏览器环境下 "/foo" 是站点绝对路径，不应转换成 file:// URL
  if (!platform) return false;

  return src.startsWith("/");
}

function toFileUrl(src: string): string {
  const normalized = src.replace(/\\/g, "/");

  if (/^\/\/[^/]/.test(normalized)) {
    return `file:${normalized}`;
  }

  if (/^[a-z]:\//i.test(normalized)) {
    return `file:///${normalized}`;
  }

  return `file://${normalized}`;
}

/** 宿主注入的图片路径处理器：把文档里的相对路径映射成宿主可加载的 URL。 */
let imagePathProcessor: {
  process: (path: string, basePath: string | null) => string;
} | null = null;

/** 注册 / 取消图片路径处理器（由编辑器实例在创建与更新配置时调用）。 */
export function setImagePathProcessor(
  processor: { process: (path: string, basePath: string | null) => string } | null
): void {
  imagePathProcessor = processor ?? null;
}

export function resolveImageSrc(src: string): string {
  if (!src) return src;

  // 宿主自定义协议优先：Tauri 里相对路径要拼成 notepaper:// 之类才能加载
  if (imagePathProcessor) {
    const resolved = imagePathProcessor.process(src, getWindow()?.__currentFilePath ?? null);
    if (resolved) return resolved;
  }

  if (
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("file://") ||
    src.startsWith("data:") ||
    src.startsWith("milkup://")
  ) {
    return src;
  }

  if (isAbsoluteLocalPath(src)) {
    return toFileUrl(src);
  }

  const currentFilePath = getWindow()?.__currentFilePath;
  if (!currentFilePath) return src;

  const absolutePath = joinPath(dirname(currentFilePath), src);
  return "file:///" + absolutePath;
}
