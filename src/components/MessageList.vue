<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { ArrowDown, Link2, Lock, MessageCircle } from "lucide-vue-next";
import { useRoomStore } from "../stores/room";
import { formatDateDivider } from "../stores/settings";
import MessageItem from "./MessageItem.vue";

const emit = defineEmits<{
  openInvite: [];
  previewImage: [src: string, name: string];
}>();

const room = useRoomStore();
const listEl = ref<HTMLElement | null>(null);
const showScrollBtn = ref(false);
const unreadWhileUp = ref(0);

function isNearBottom(): boolean {
  const el = listEl.value;
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 96;
}

function scrollToBottom(smooth = false) {
  const el = listEl.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  unreadWhileUp.value = 0;
  showScrollBtn.value = false;
}

function handleScroll() {
  if (isNearBottom()) {
    unreadWhileUp.value = 0;
    showScrollBtn.value = false;
  } else {
    showScrollBtn.value = true;
  }
}

function shouldShowDateDivider(index: number): boolean {
  const cur = room.messages[index];
  if (!cur) return false;
  if (index === 0) return true;
  const prev = room.messages[index - 1];
  return formatDateDivider(cur.createdAt) !== formatDateDivider(prev.createdAt);
}

function isGroupedWithPrev(index: number): boolean {
  if (index === 0) return false;
  const cur = room.messages[index];
  const prev = room.messages[index - 1];
  if (!cur || !prev) return false;
  if (cur.msgType === "system" || prev.msgType === "system") return false;
  if (cur.recalled || prev.recalled) return false;
  if (cur.peerId !== prev.peerId) return false;
  if (shouldShowDateDivider(index)) return false;
  return cur.createdAt - prev.createdAt < 120_000;
}

function handleJumpTo(targetId: number) {
  const el = listEl.value?.querySelector(`[data-msg-id="${targetId}"]`) as HTMLElement | null;
  if (!el) {
    room.notifyToast("原消息已超出当前视窗或已被清理");
    return;
  }
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("msg-jump-highlight");
  void el.offsetWidth;
  el.classList.add("msg-jump-highlight");
  setTimeout(() => el.classList.remove("msg-jump-highlight"), 1400);
}

watch(
  () => room.messages.length,
  async (newLen, oldLen) => {
    const near = isNearBottom();
    const lastMsg = room.messages[newLen - 1];
    await nextTick();
    if (newLen === 0) {
      unreadWhileUp.value = 0;
      showScrollBtn.value = false;
      return;
    }
    if (oldLen === 0 || near || lastMsg?.isMe) {
      scrollToBottom(false);
    } else if (newLen > oldLen && lastMsg && !lastMsg.isMe && lastMsg.msgType !== "system") {
      unreadWhileUp.value += newLen - oldLen;
      showScrollBtn.value = true;
    }
  }
);

function onViewportResize() {
  if (isNearBottom()) {
    setTimeout(() => scrollToBottom(false), 60);
  }
}

onMounted(() => {
  void nextTick(() => scrollToBottom(false));
  window.visualViewport?.addEventListener("resize", onViewportResize);
});

onUnmounted(() => {
  window.visualViewport?.removeEventListener("resize", onViewportResize);
});
</script>

<template>
  <div class="flex-1 relative min-h-0 flex flex-col">
    <div
      ref="listEl"
      class="flex-1 overflow-y-auto px-3 sm:px-5 py-4 flex flex-col gap-3.5"
      style="-webkit-overflow-scrolling: touch"
      role="log"
      aria-live="polite"
      @scroll="handleScroll"
    >
      <!-- 空房间欢迎卡片 -->
      <div
        v-if="room.messages.length === 0"
        class="m-auto text-center max-w-[350px] lc-surface rounded-2xl p-6"
      >
        <div
          class="w-12 h-12 mx-auto mb-3 rounded-2xl bg-[var(--primary-soft)] text-[var(--primary)] flex items-center justify-center"
        >
          <Lock v-if="room.isPrivate" class="w-6 h-6" />
          <MessageCircle v-else class="w-6 h-6" />
        </div>
        <div class="font-bold text-[15px]">已进入房间「{{ room.roomId }}」</div>
        <p class="text-[13px] text-[var(--text-muted)] my-2.5 leading-relaxed">
          {{
            room.isPrivate
              ? `本房间所有消息与音视频信令均经本地 AES-256-GCM 端到端加密，${room.ttlHours} 小时后自动焚毁。`
              : `分享链接或二维码给好友，手机或电脑打开即聊，${room.ttlHours} 小时自动焚毁。`
          }}
        </p>
        <button
          type="button"
          class="lc-btn-primary h-10 px-4 rounded-xl text-[13.5px] inline-flex items-center gap-1.5"
          @click="emit('openInvite')"
        >
          <Link2 class="w-4 h-4" />
          <span>复制邀请链接 / 二维码</span>
        </button>
      </div>

      <!-- 消息时间线 -->
      <template v-for="(msg, idx) in room.messages" :key="msg.id">
        <div
          v-if="shouldShowDateDivider(idx)"
          class="flex items-center justify-center my-1"
        >
          <span class="text-[11px] font-medium text-[var(--text-dim)] bg-[var(--bg-elev)] border border-[var(--border)] px-3 py-0.5 rounded-full">
            {{ formatDateDivider(msg.createdAt) }}
          </span>
        </div>

        <MessageItem
          :msg="msg"
          :grouped="isGroupedWithPrev(idx)"
          @preview-image="(src, name) => emit('previewImage', src, name)"
          @jump-to="handleJumpTo"
        />
      </template>
    </div>

    <!-- 回到底部 / 未读浮标 -->
    <button
      v-if="showScrollBtn"
      type="button"
      class="absolute right-4 bottom-3.5 z-10 px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 bg-[var(--bg-elev)] border border-[var(--border-strong)] text-[var(--primary)] shadow-lg"
      @click="scrollToBottom(true)"
    >
      <ArrowDown class="w-3.5 h-3.5" />
      <span>{{ unreadWhileUp > 0 ? `${unreadWhileUp} 条新消息` : "回到最新" }}</span>
    </button>
  </div>
</template>
