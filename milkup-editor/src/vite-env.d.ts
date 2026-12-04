/// <reference types="vite/client" />

interface Window {
  /** Electron preload bridge (optional, only present in the desktop app) */
  electronAPI?: {
    platform?: string;
    openLink?: (href: string, currentFilePath?: string | null) => void;
    openExternal?: (url: string) => void;
    openImagePreview?: (src: string, alt?: string, options?: unknown) => void;
    writeToClipboard?: (payload: { text: string; html: string }) => Promise<boolean>;
    writeTextToClipboard?: (text: string) => Promise<boolean>;
    writeTempImage?: (
      file: Uint8Array,
      targetPath: string,
      currentFilePath?: string | null,
      fileName?: string,
      mimeType?: string,
      useFileNameFolder?: boolean
    ) => Promise<string>;
    [key: string]: any;
  };
  /** 当前文档路径，供图片相对路径解析使用 */
  __currentFilePath?: string | null;
}
