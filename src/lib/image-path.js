/**
 * 图片路径处理。
 *
 * 设计约定：
 * - 落盘数据里图片只保存 **相对数据目录的路径**（如 `images/a.png`），
 *   这样整个数据目录可以随备份搬走，不会写死某台机器的绝对路径。
 * - 渲染时才把相对路径拼成 Rust 注册的 `notepaper://` 协议 URL。
 *
 * 数据目录由 store 在设置变化时通过 `setDataDir()` 注入，避免本模块直接依赖应用状态。
 */

// Windows 上 WebView2 会把自定义协议映射为 `http://notepaper.localhost/`。
const IMAGE_ORIGIN = /Windows/i.test(navigator.userAgent)
  ? "http://notepaper.localhost/"
  : "notepaper://localhost/";

let dataDir = "";

/** 更新当前数据目录（切换数据目录后需要重新调用）。 */
export function setDataDir(dir) {
  dataDir = String(dir || "");
}

/** 读取当前数据目录。 */
export function getDataDir() {
  return dataDir;
}

/** 把本地绝对路径转成 WebView 可加载的协议 URL。 */
export function toImageUrl(path) {
  return IMAGE_ORIGIN + encodeURIComponent(String(path).replace(/\\/g, "/"));
}

/** 判断一个图片地址是否是「相对数据目录」的路径。 */
export function isRelativeRef(value) {
  const url = String(value || "").trim();
  if (!url) return false;
  if (/^(https?:|data:|asset:|notepaper:|file:)/i.test(url)) return false;
  if (url.startsWith("//") || url.startsWith("\\\\") || url.startsWith("/")) return false;
  if (/^[a-zA-Z]:[\\/]/.test(url)) return false;
  return true;
}

/** 把相对路径拼到数据目录下，得到本地绝对路径。 */
export function joinDataPath(relative) {
  const base = dataDir.replace(/[\\/]+$/, "");
  const rest = String(relative || "").replace(/^[\\/]+/, "");
  if (!base) return rest;
  return base + "/" + rest;
}

/** 把历史版本保存的 asset/notepaper/file URL 还原成本地绝对路径。 */
export function decodeStoredPath(value) {
  let url = String(value || "").trim().replace(/^<|>$/g, "");
  try {
    url = decodeURIComponent(url);
  } catch (error) {
    // 保持原样
  }
  if (/^file:\/\//i.test(url)) {
    return url.replace(/^file:\/\//i, "").replace(/^\//, "").replace(/\//g, "\\");
  }
  const prefix = /^https?:\/\/(?:asset|notepaper)\.localhost\/|^notepaper:\/\/localhost\//i;
  if (prefix.test(url)) {
    return url.replace(prefix, "").replace(/\//g, "\\");
  }
  if (/^[a-zA-Z]:[\\/]/.test(url) || url.startsWith("\\\\")) return url;
  return null;
}

/** 把数据目录内的绝对路径转回相对路径；不在数据目录内则返回 null。 */
export function relativeToDataDir(absolutePath) {
  if (!dataDir) return null;
  const normalize = (path) => String(path).replace(/\//g, "\\").replace(/\\+$/, "");
  const base = normalize(dataDir).toLowerCase();
  const full = normalize(absolutePath);
  if (!full.toLowerCase().startsWith(base + "\\")) return null;
  return full.slice(base.length + 1).replace(/\\/g, "/");
}

/**
 * 把 Markdown 里的图片地址解析为可直接加载的 URL。
 * 相对路径按当前数据目录拼接；绝对路径与远程地址保持原语义。
 */
export function imageSrc(url) {
  const raw = String(url || "").trim().replace(/^<|>$/g, "");
  if (/^(https?:|data:|asset:|notepaper:)/i.test(raw)) return raw;
  if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith("\\\\") || raw.startsWith("file:")) {
    return toImageUrl(raw.replace(/^file:\/*/i, ""));
  }
  if (isRelativeRef(raw)) {
    if (!dataDir) return raw;
    return toImageUrl(joinDataPath(raw));
  }
  return raw;
}
