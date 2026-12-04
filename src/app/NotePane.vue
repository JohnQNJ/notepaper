<script setup>
/**
 * 笔记面板容器。
 *
 * 正文区（#preview / #milkdown-editor）刻意保持静态：Milkdown 的 ProseMirror
 * 自己管理这块 DOM，模板里不加任何动态绑定，避免框架重渲染把编辑器打碎。
 */
import { ui } from "../store.js";
</script>

<template>
  <section id="notePane" class="pane" :class="{ hidden: ui.tab !== 'note' }">
    <div class="toolbar">
      <button id="listBtn" class="chip-btn" title="全部笔记">
        <svg viewBox="0 0 24 24">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </svg>
      </button>
      <span class="meta">
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v4l3 2" />
        </svg>
        <span id="updatedAt">修改于：—</span>
      </span>
      <button id="editBtn" class="chip-btn" title="编辑 / 预览">
        <svg viewBox="0 0 24 24">
          <path d="M4 20h4L19 9l-4-4L4 16v4Z" />
          <path d="M13.5 6.5l4 4" />
        </svg>
      </button>
      <button id="deleteBtn" class="chip-btn" title="删除当前笔记">
        <svg viewBox="0 0 24 24">
          <path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10 11v6M14 11v6" />
        </svg>
      </button>
    </div>

    <div id="noteList" class="note-list hidden"></div>

    <div class="note-head">
      <input id="noteTitle" class="note-title" placeholder="未命名笔记" spellcheck="false" />
      <div class="accent"></div>
    </div>

    <div class="note-body">
      <div id="preview" class="preview"></div>
      <div id="milkdown-editor" class="milkdown-editor hidden"></div>
    </div>

    <div class="foot-hint">
      <span id="hint">双击正文开始编辑 · Ctrl+V 粘贴截图</span>
      <span id="charCount">0 字</span>
    </div>
  </section>
</template>
