<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { Bell, BellOff, CornerDownLeft, Moon, Settings2, Sun, Volume2, VolumeX, X } from "lucide-vue-next";
import { useRoomStore } from "../stores/room";
import { useSettingsStore } from "../stores/settings";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const settings = useSettingsStore();
const room = useRoomStore();
const iceDraft = ref("");

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) iceDraft.value = settings.customIceRaw;
  }
);

function handleSound() {
  const on = settings.toggleSound();
  room.notifyToast(on ? "已开启消息提示音" : "已关闭消息提示音");
}

async function handleDesktopNotify() {
  const res = await settings.toggleDesktopNotify();
  if (res.denied) {
    room.notifyToast("浏览器未授予通知权限，请在地址栏设置中允许通知");
  } else {
    room.notifyToast(res.enabled ? "已开启后台桌面通知" : "已关闭桌面通知");
  }
}

function handleEnterSend() {
  const on = settings.toggleEnterToSend();
  room.notifyToast(on ? "已开启按 Enter 发送" : "已切换为 Enter 换行、点按钮发送");
}

function handleSaveIce() {
  const res = settings.saveCustomIceServers(iceDraft.value);
  if (!res.ok) {
    room.notifyToast(res.error || "保存失败");
  } else if (res.cleared) {
    room.notifyToast("已恢复内置 STUN 配置");
  } else {
    room.notifyToast("✓ 自定义 ICE/TURN 配置已保存");
  }
}

function onKeydown(e: KeyboardEvent) {
  if (props.open && e.key === "Escape") emit("close");
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-[80] bg-black/65 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      @click.self="emit('close')"
    >
      <div
        class="lc-surface w-full sm:max-w-[440px] rounded-t-2xl sm:rounded-2xl overflow-hidden shadow-[var(--shadow)]"
        style="padding-bottom: var(--safe-bottom)"
      >
        <div class="flex items-center justify-between px-4 py-3.5 border-b border-[var(--border)]">
          <div class="flex items-center gap-2 font-semibold text-[15px]">
            <Settings2 class="w-4 h-4 text-[var(--primary)]" />
            <span>房间与显示设置</span>
          </div>
          <button
            type="button"
            class="lc-btn-ghost w-8 h-8 rounded-lg inline-flex items-center justify-center"
            aria-label="关闭"
            @click="emit('close')"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <div class="p-4 sm:p-5 flex flex-col divide-y divide-[var(--border)]">
          <div class="flex items-center justify-between gap-3 py-3 first:pt-0">
            <div>
              <div class="text-sm font-semibold">界面主题</div>
              <div class="text-xs text-[var(--text-muted)]">深色护眼 / 浅色明亮</div>
            </div>
            <button
              type="button"
              class="lc-btn-ghost h-9 px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
              @click="settings.toggleTheme()"
            >
              <Sun v-if="settings.theme === 'dark'" class="w-3.5 h-3.5" />
              <Moon v-else class="w-3.5 h-3.5" />
              <span>{{ settings.theme === "dark" ? "切至浅色" : "切至深色" }}</span>
            </button>
          </div>

          <div class="flex items-center justify-between gap-3 py-3">
            <div>
              <div class="text-sm font-semibold">新消息提示音</div>
              <div class="text-xs text-[var(--text-muted)]">收到他人消息时轻声提醒</div>
            </div>
            <button
              type="button"
              class="lc-btn-ghost h-9 px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
              @click="handleSound"
            >
              <Volume2 v-if="settings.soundOn" class="w-3.5 h-3.5 text-emerald-400" />
              <VolumeX v-else class="w-3.5 h-3.5 text-[var(--text-dim)]" />
              <span>{{ settings.soundOn ? "已开启" : "已静音" }}</span>
            </button>
          </div>

          <div class="flex items-center justify-between gap-3 py-3">
            <div>
              <div class="text-sm font-semibold">后台桌面通知</div>
              <div class="text-xs text-[var(--text-muted)]">切出页面时弹窗提醒（私密房隐藏正文）</div>
            </div>
            <button
              type="button"
              class="lc-btn-ghost h-9 px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
              @click="handleDesktopNotify"
            >
              <Bell v-if="settings.desktopNotify" class="w-3.5 h-3.5 text-blue-400" />
              <BellOff v-else class="w-3.5 h-3.5 text-[var(--text-dim)]" />
              <span>{{ settings.desktopNotify ? "已开启" : "已关闭" }}</span>
            </button>
          </div>

          <div class="flex items-center justify-between gap-3 py-3">
            <div>
              <div class="text-sm font-semibold">按 Enter 发送消息</div>
              <div class="text-xs text-[var(--text-muted)]">手机端建议关闭，避免误发</div>
            </div>
            <button
              type="button"
              class="lc-btn-ghost h-9 px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
              @click="handleEnterSend"
            >
              <CornerDownLeft class="w-3.5 h-3.5" />
              <span>{{ settings.enterToSend ? "已开启" : "已关闭" }}</span>
            </button>
          </div>

          <div class="pt-3.5 flex flex-col gap-2">
            <label for="customIceInput" class="text-xs font-semibold text-[var(--text-muted)]">
              自定义 WebRTC ICE / TURN（可选，JSON 数组）
            </label>
            <textarea
              id="customIceInput"
              v-model="iceDraft"
              rows="3"
              placeholder='留空使用内置 STUN；严格内网通话失败可填 [{"urls":"turn:...","username":"...","credential":"..."}]'
              class="lc-input w-full p-2.5 rounded-xl text-xs font-mono resize-y"
            />
            <button
              type="button"
              class="lc-btn-ghost h-9 px-3.5 rounded-xl text-xs font-medium self-start"
              @click="handleSaveIce"
            >
              保存 ICE 配置
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
