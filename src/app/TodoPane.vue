<script setup>
/**
 * 待办面板：完全数据驱动，读写 store 里的 state.todos。
 * 交互（新增 / 勾选 / 删除）直接改状态并触发防抖保存，不再手工拼 DOM。
 */
import { computed, nextTick, ref } from "vue";
import { state, scheduleSave } from "../store.js";
import { ui } from "../store.js";
import { uid, now } from "../lib/dom.js";

const draft = ref("");
const inputRef = ref(null);

const doneCount = computed(() => state.todos.filter((todo) => todo.done).length);
const leftText = computed(() =>
  state.todos.length ? "还剩 " + (state.todos.length - doneCount.value) + " 条" : "共 0 条"
);

function addTodo() {
  const text = draft.value.trim();
  if (!text) {
    inputRef.value?.focus();
    return;
  }
  state.todos.unshift({ id: uid(), text, done: false, createdAt: now() });
  draft.value = "";
  scheduleSave();
  nextTick(() => inputRef.value?.focus());
}

function toggle(todo) {
  todo.done = !todo.done;
  scheduleSave();
}

function remove(todo) {
  state.todos = state.todos.filter((entry) => entry.id !== todo.id);
  scheduleSave();
}
</script>

<template>
  <section id="todoPane" class="pane" :class="{ hidden: ui.tab !== 'todo' }">
    <div class="todo-head">
      <span class="todo-title">今日待办</span>
      <span id="todoProgress" class="todo-progress">{{ doneCount }} / {{ state.todos.length }}</span>
    </div>

    <form id="todoForm" class="todo-form" @submit.prevent="addTodo">
      <input
        id="todoInput"
        ref="inputRef"
        v-model="draft"
        placeholder="添加一条待办，回车保存"
        maxlength="120"
        autocomplete="off"
      />
      <button type="submit" title="添加">＋</button>
    </form>

    <div id="todoList" class="todo-list">
      <p v-if="!state.todos.length" class="todo-empty">还没有待办，先写下第一件小事吧。</p>
      <div
        v-for="todo in state.todos"
        :key="todo.id"
        class="todo-item"
        :class="{ done: todo.done }"
        :data-id="todo.id"
      >
        <button
          type="button"
          class="todo-check"
          :title="todo.done ? '标记为未完成' : '标记为完成'"
          @click="toggle(todo)"
        >
          <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        </button>
        <span class="todo-text">{{ todo.text }}</span>
        <button type="button" class="todo-del" title="删除" @click="remove(todo)">
          <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13" /></svg>
        </button>
      </div>
    </div>

    <div class="foot-hint">
      <span>点击圆圈标记完成</span>
      <span id="todoLeft">{{ leftText }}</span>
    </div>
  </section>
</template>
