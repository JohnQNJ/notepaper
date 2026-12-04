<script setup>
/** 标题栏：拖拽区域 + 窗口按钮。置顶状态由 ui.pinned 驱动。 */
import { ui } from "../store.js";
import { openSettings } from "../features/settings.js";
</script>

<template>
  <header class="titlebar">
    <div class="drag-area" data-tauri-drag-region>
      <span class="app-dot" data-tauri-drag-region></span>
      <span class="app-name" data-tauri-drag-region>小便签</span>
    </div>
    <div class="win-actions">
      <button id="settingsBtn" class="icon-btn" title="设置" @click="openSettings">
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="3.2" />
          <path
            d="M19.4 13.6a7.6 7.6 0 0 0 0-3.2l1.7-1.3-1.9-3.3-2 .8a7.6 7.6 0 0 0-2.8-1.6L14 3h-4l-.4 2a7.6 7.6 0 0 0-2.8 1.6l-2-.8-1.9 3.3 1.7 1.3a7.6 7.6 0 0 0 0 3.2l-1.7 1.3 1.9 3.3 2-.8a7.6 7.6 0 0 0 2.8 1.6l.4 2h4l.4-2a7.6 7.6 0 0 0 2.8-1.6l2 .8 1.9-3.3Z"
          />
        </svg>
      </button>
      <button
        id="pinBtn"
        class="icon-btn"
        :class="{ on: ui.pinned }"
        :title="ui.pinned ? '取消置顶' : '窗口置顶'"
      >
        <svg viewBox="0 0 24 24">
          <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6Z" />
          <path d="M12 14v7" />
        </svg>
      </button>
      <button id="minBtn" class="icon-btn" title="最小化">
        <svg viewBox="0 0 24 24"><path d="M6 12h12" /></svg>
      </button>
      <button id="closeBtn" class="icon-btn" title="关闭">
        <svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17" /></svg>
      </button>
    </div>
  </header>
</template>
