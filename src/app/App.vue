<script setup>
/**
 * 应用外壳：标题栏、Tab 与三个面板。
 *
 * 只有「外壳 + 待办」是数据驱动的组件；笔记正文（ProseMirror / 阅读态）与设置面板
 * 仍由原生模块接管，这里只负责渲染容器，避免框架与 ProseMirror 争抢 DOM。
 */
import { ui } from "../store.js";
import { setTab } from "../features/tabs.js";
import TitleBar from "./TitleBar.vue";
import NotePane from "./NotePane.vue";
import TodoPane from "./TodoPane.vue";
import SettingsPane from "./SettingsPane.vue";
</script>

<template>
  <div class="app">
    <TitleBar />

    <nav class="tabs">
      <button
        class="tab"
        :class="{ active: ui.tab === 'todo' }"
        data-tab="todo"
        @click="setTab('todo')"
      >
        待办
      </button>
      <button
        class="tab"
        :class="{ active: ui.tab === 'note' }"
        data-tab="note"
        @click="setTab('note')"
      >
        笔记
      </button>
    </nav>

    <main class="panes">
      <NotePane />
      <TodoPane />
      <SettingsPane />
    </main>
  </div>
</template>
