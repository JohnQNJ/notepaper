<script setup>
/**
 * 设置面板：数据驱动。
 *
 * 面板只负责把 `state.settings` 渲染出来、把用户操作转成 `updateSettings(patch)`，
 * 落盘与原生窗口效果仍由 features/settings.js 处理；主题列表直接读 `state.themes`。
 * 备份/主题导入导出按钮的 id 保持不变，仍由 features/backup.js 绑定。
 */
import { computed } from "vue";
import { state, ui } from "../store.js";
import { availableThemes, applyTheme } from "../features/themes.js";
import {
  closeSettings,
  openFolder,
  pickFolder,
  resetDirs,
  updateSettings,
} from "../features/settings.js";

const themes = computed(() => availableThemes());
const reveal = computed(() => {
  const value = Number(state.settings.edgeSnapReveal);
  return Number.isFinite(value) ? value : 2;
});
const snapOn = computed(() => state.settings.edgeSnapEnabled !== false);

async function changeMaterial(event) {
  const value = event.target.value;
  if (await updateSettings({ windowMaterial: value })) {
    ui.settingsMsg = "窗口材质已更新。";
  }
}

async function toggleAlwaysOnTop() {
  const next = !state.settings.alwaysOnTop;
  if (await updateSettings({ alwaysOnTop: next })) {
    ui.settingsMsg = next ? "已开启启动置顶。" : "已关闭启动置顶。";
  }
}

async function toggleEdgeSnap() {
  const next = state.settings.edgeSnapEnabled === false;
  if (await updateSettings({ edgeSnapEnabled: next })) {
    ui.settingsMsg = next ? "已开启边缘吸附隐藏。" : "已关闭边缘吸附隐藏。";
  }
}

async function changeReveal(event) {
  let value = parseInt(event.target.value, 10);
  if (!Number.isFinite(value)) value = 2;
  value = Math.max(0, Math.min(500, Math.round(value)));
  event.target.value = value;
  if (await updateSettings({ edgeSnapReveal: value })) {
    ui.settingsMsg = "已更新吸附露出像素。";
  }
}

async function chooseTheme(theme) {
  if (theme.id === state.settings.theme) return;
  // 先应用再落盘，让切换有即时反馈
  state.settings.theme = theme.id;
  applyTheme(theme.id);
  if (await updateSettings({ theme: theme.id })) {
    ui.settingsMsg = "已切换到「" + theme.name + "」主题。";
  }
}
</script>

<template>
  <section id="settingsPane" class="settings-pane" :class="{ hidden: !ui.settingsOpen }">
    <div class="settings-scroll">
      <div class="settings-hero">
        <div>
          <div class="settings-title">设置</div>
          <div class="settings-sub">本地存储 · 完全离线</div>
        </div>
        <button id="settingsClose" class="chip-btn" title="返回笔记" @click="closeSettings">
          <svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17" /></svg>
        </button>
      </div>

      <div class="setting-card">
        <div class="setting-label">主题</div>
        <div class="setting-desc">
          主题以 JSON 保存在数据目录的 themes 文件夹中，可直接编辑，也会随数据备份一起导入导出。
        </div>
        <div id="themeList" class="theme-grid">
          <button
            v-for="theme in themes"
            :key="theme.id"
            type="button"
            class="theme-item"
            :class="{ active: theme.id === state.settings.theme }"
            :data-theme="theme.id"
            :title="'themes/' + theme.id + '.json'"
            @click="chooseTheme(theme)"
          >
            <span
              class="theme-swatch"
              :style="
                theme.variables && theme.variables['--app-bg']
                  ? { background: theme.variables['--app-bg'] }
                  : null
              "
            ></span>
            <span class="theme-name">{{ theme.name }}</span>
          </button>
        </div>
        <div class="setting-actions">
          <button id="importTheme" class="btn-soft">导入主题</button>
          <button id="exportTheme" class="btn-soft">导出当前主题</button>
        </div>
      </div>

      <div class="setting-card">
        <div class="setting-label">窗口材质</div>
        <div class="setting-desc">
          Windows 11 使用 DWM 系统背景；旧版本自动使用兼容的 Mica、Acrylic 或 Blur。
        </div>
        <select
          id="windowMaterial"
          class="setting-select"
          :value="state.settings.windowMaterial || 'none'"
          @change="changeMaterial"
        >
          <option value="none">无背景样式</option>
          <option value="auto">自动（系统默认）</option>
          <option value="mica">云母 Mica</option>
          <option value="acrylic">亚克力 Acrylic</option>
          <option value="micaAlt">云母 Alt（Mica Alt）</option>
        </select>
      </div>

      <div class="setting-card">
        <div class="setting-label">数据存储位置</div>
        <div class="setting-desc">笔记与待办以 data.json 保存在此目录，切换时会自动迁移已有数据。</div>
        <div id="dataDirText" class="setting-path">{{ state.settings.dataDir || "—" }}</div>
        <div class="setting-actions">
          <button id="dataDirPick" class="btn-soft" @click="pickFolder('data')">更改目录</button>
          <button id="dataDirOpen" class="btn-soft" @click="openFolder('data')">打开目录</button>
        </div>
      </div>

      <div class="setting-card">
        <div class="setting-label">图片存储位置</div>
        <div class="setting-desc">
          Ctrl+V 粘贴的截图保存到此目录，默认位于数据目录下的 images；放在数据目录内才会随备份导出。
        </div>
        <div id="imagesDirText" class="setting-path">{{ state.settings.imagesDir || "—" }}</div>
        <div class="setting-actions">
          <button id="imagesDirPick" class="btn-soft" @click="pickFolder('images')">更改目录</button>
          <button id="imagesDirOpen" class="btn-soft" @click="openFolder('images')">打开目录</button>
        </div>
      </div>

      <div class="setting-card setting-inline">
        <div class="setting-text">
          <div class="setting-label">启动时窗口置顶</div>
          <div class="setting-desc">让便签始终浮在其他窗口之上。</div>
        </div>
        <button
          id="alwaysOnTopToggle"
          class="switch"
          role="switch"
          :aria-checked="String(!!state.settings.alwaysOnTop)"
          title="切换置顶"
          @click="toggleAlwaysOnTop"
        >
          <i></i>
        </button>
      </div>

      <div class="setting-card setting-inline">
        <div class="setting-text">
          <div class="setting-label">边缘吸附隐藏</div>
          <div class="setting-desc">
            窗口拖到屏幕左、右、上边缘时自动滑出隐藏，鼠标移到对应边缘再滑入弹出。
          </div>
        </div>
        <button
          id="edgeSnapToggle"
          class="switch"
          role="switch"
          :aria-checked="String(snapOn)"
          title="切换边缘吸附隐藏"
          @click="toggleEdgeSnap"
        >
          <i></i>
        </button>
      </div>

      <div class="setting-card">
        <div class="setting-label">吸附后露出像素</div>
        <div class="setting-desc">
          隐藏后仍露出的窗口宽度，默认 2。设为 0 时窗口完全隐藏，把鼠标移到屏幕对应边缘仍可唤出。
        </div>
        <div class="setting-inline">
          <input
            id="edgeSnapReveal"
            class="setting-input"
            type="number"
            min="0"
            max="500"
            step="1"
            inputmode="numeric"
            :value="reveal"
            @change="changeReveal"
          />
          <span class="setting-unit">px</span>
        </div>
      </div>

      <div class="setting-card">
        <div class="setting-label">数据备份</div>
        <div class="setting-desc">
          导出 data.json 与数据目录内的图片为 zip；导入会覆盖当前数据，并自动保留 data.json.bak。
        </div>
        <div class="setting-actions">
          <button id="exportBackup" class="btn-soft">导出备份</button>
          <button id="importBackup" class="btn-soft">导入备份</button>
        </div>
      </div>

      <div class="settings-bottom">
        <button id="resetDirs" class="link-btn" @click="resetDirs">恢复默认路径</button>
        <span class="settings-version">小便签 v0.3.0</span>
      </div>
      <div id="settingsMsg" class="settings-msg">{{ ui.settingsMsg }}</div>
    </div>
  </section>
</template>
