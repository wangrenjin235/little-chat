<script setup lang="ts">
import { ref } from "vue";
import { Check, Download, Flame, Pencil, X } from "lucide-vue-next";
import { useRoomStore } from "../stores/room";
import { getAvatarColor, getInitial, useSettingsStore } from "../stores/settings";

defineProps<{ mobileOpen: boolean }>();
const emit = defineEmits<{ close: [] }>();

const room = useRoomStore();
const settings = useSettingsStore();

const editingNick = ref(false);
const nickDraft = ref("");
const confirmClear = ref(false);

function startEditNick() {
  nickDraft.value = settings.nickname;
  editingNick.value = true;
}

function saveNick() {
  if (nickDraft.value.trim()) {
    room.updateNickname(nickDraft.value);
  }
  editingNick.value = false;
}

function downloadExport(format: "md" | "txt") {
  const content = room.exportHistory(format);
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `little-chat-${room.roomId}-${new Date().toISOString().slice(0, 10)}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  room.notifyToast(`✓ 已导出为 .${format} 文件`);
}

async function handleClear() {
  if (!confirmClear.value) {
    confirmClear.value = true;
    setTimeout(() => {
      confirmClear.value = false;
    }, 4500);
    return;
  }
  confirmClear.value = false;
  try {
    await room.clearRoom();
    emit("close");
  } catch (err) {
    room.notifyToast(`清空失败: ${(err as Error).message}`);
  }
}
</script>

<template>
  <!-- 手机端遮罩 -->
  <div
    v-if="mobileOpen"
    class="md:hidden fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]"
    @click="emit('close')"
  />

  <aside
    aria-label="在线成员"
    class="fixed md:static top-0 right-0 bottom-0 z-50 w-[min(82vw,286px)] md:w-[264px] bg-[var(--bg-elev)] border-l border-[var(--border)] flex flex-col shrink-0 transition-transform duration-200 md:translate-x-0"
    :class="mobileOpen ? 'translate-x-0 shadow-2xl' : 'translate-x-full'"
    style="padding-top: var(--safe-top)"
  >
    <div class="h-12 px-3.5 border-b border-[var(--border)] flex items-center justify-between text-[13.5px] font-bold">
      <span>在线成员 ({{ room.peers.length || 1 }})</span>
      <button
        type="button"
        class="md:hidden lc-btn-ghost w-8 h-8 rounded-lg inline-flex items-center justify-center"
        aria-label="关闭成员列表"
        @click="emit('close')"
      >
        <X class="w-4 h-4" />
      </button>
    </div>

    <!-- 成员列表 -->
    <div class="flex-1 overflow-y-auto p-2.5 flex flex-col gap-2">
      <div
        v-for="p in room.peers"
        :key="p.peer_id"
        class="lc-panel px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-[13px]"
      >
        <span
          class="w-7 h-7 rounded-lg text-white text-xs font-bold flex items-center justify-center shrink-0"
          :style="{ background: getAvatarColor(p.nickname) }"
        >
          {{ getInitial(p.nickname) }}
        </span>
        <span class="flex-1 truncate font-medium">{{ p.nickname }}</span>
        <span
          v-if="p.peer_id === room.peerId"
          class="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--primary-soft)] text-[var(--primary)] font-semibold"
        >
          我
        </span>
        <span
          v-if="p.in_call"
          class="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--green-soft)] text-[var(--green)] font-semibold"
        >
          通话中
        </span>
      </div>
    </div>

    <!-- 底部操作区 -->
    <div
      class="p-3 border-t border-[var(--border)] flex flex-col gap-2.5"
      style="padding-bottom: calc(14px + var(--safe-bottom))"
    >
      <!-- 我的昵称（支持行内编辑） -->
      <div class="lc-panel rounded-xl px-3 py-2.5">
        <div class="text-[11px] text-[var(--text-dim)] mb-1">我的昵称</div>
        <div v-if="editingNick" class="flex items-center gap-1.5">
          <input
            v-model="nickDraft"
            type="text"
            maxlength="24"
            class="lc-input flex-1 min-w-0 h-8 px-2 rounded-lg text-xs"
            @keydown.enter="saveNick"
            @keydown.esc="editingNick = false"
          />
          <button
            type="button"
            class="lc-btn-primary w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0"
            @click="saveNick"
          >
            <Check class="w-3.5 h-3.5" />
          </button>
        </div>
        <div v-else class="flex items-center justify-between gap-2 text-[13.5px]">
          <strong class="truncate">{{ settings.nickname }}</strong>
          <button
            type="button"
            class="text-xs text-[var(--primary)] hover:underline bg-transparent border-none inline-flex items-center gap-1 shrink-0"
            @click="startEditNick"
          >
            <Pencil class="w-3 h-3" /> 修改
          </button>
        </div>
      </div>

      <!-- 导出聊天记录 -->
      <div class="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          class="lc-btn-ghost h-9 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1"
          @click="downloadExport('md')"
        >
          <Download class="w-3.5 h-3.5" /> 导出 MD
        </button>
        <button
          type="button"
          class="lc-btn-ghost h-9 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1"
          @click="downloadExport('txt')"
        >
          <Download class="w-3.5 h-3.5" /> 导出 TXT
        </button>
      </div>

      <!-- 清空焚毁（二次点击确认，无原生弹窗阻塞） -->
      <button
        type="button"
        class="w-full h-10 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 border transition"
        :class="
          confirmClear
            ? 'bg-red-600 text-white border-red-500'
            : 'bg-[var(--danger-soft)] text-[var(--danger)] border-red-500/35 hover:bg-red-600 hover:text-white'
        "
        @click="handleClear"
      >
        <Flame class="w-3.5 h-3.5" />
        <span>{{ confirmClear ? "再次点击确认清空全部记录" : "清空并焚毁房间记录" }}</span>
      </button>
    </div>
  </aside>
</template>
