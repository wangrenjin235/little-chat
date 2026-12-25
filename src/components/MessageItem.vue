<script setup lang="ts">
import { computed, ref } from "vue";
import {
  Copy,
  Download,
  FileText,
  Mic,
  Reply,
  SmilePlus,
  Undo2,
} from "lucide-vue-next";
import { QUICK_REACTIONS } from "../../shared/protocol";
import { isSafeMediaUrl, renderMarkdownSafe } from "../services/markdown";
import { type ChatMessage, useRoomStore } from "../stores/room";
import { formatSize, formatTime, getAvatarColor, getInitial } from "../stores/settings";

const props = defineProps<{
  msg: ChatMessage;
  grouped: boolean;
}>();

const emit = defineEmits<{
  previewImage: [src: string, name: string];
  jumpTo: [msgId: number];
}>();

const room = useRoomStore();
const showReactMenu = ref(false);

const renderedHtml = computed(() =>
  props.msg.msgType === "text" && !props.msg.recalled
    ? renderMarkdownSafe(props.msg.text)
    : ""
);

const isImageFile = computed(
  () =>
    props.msg.msgType === "file" &&
    Boolean(props.msg.file?.mime?.startsWith("image/")) &&
    isSafeMediaUrl(props.msg.file?.dataUrl, "image")
);

const safeFileUrl = computed(() =>
  isSafeMediaUrl(props.msg.file?.dataUrl, "file") ? props.msg.file?.dataUrl || "" : ""
);

const safeAudioUrl = computed(() =>
  isSafeMediaUrl(props.msg.audio?.dataUrl, "audio") ? props.msg.audio?.dataUrl || "" : ""
);

const reactionEntries = computed(() =>
  Object.entries(props.msg.reactions).filter(([, peers]) => peers.length > 0)
);

async function copyRaw(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  room.notifyToast(`✓ 已复制${label}`);
}

function handleBubbleClick(e: MouseEvent) {
  const target = e.target as HTMLElement | null;
  if (!target) return;
  const copyBtn = target.closest("[data-code-copy]");
  if (copyBtn) {
    const codeEl = copyBtn.closest(".code-block-wrap")?.querySelector("code");
    if (codeEl?.textContent) {
      void copyRaw(codeEl.textContent, "代码");
    }
  }
}

function startReply() {
  const preview =
    props.msg.msgType === "file"
      ? `[文件] ${props.msg.file?.name || "图片/文件"}`
      : props.msg.msgType === "audio"
        ? `[语音 ${props.msg.audio?.durationSec || 1}s]`
        : props.msg.text.replace(/\s+/g, " ").slice(0, 60);

  room.replyTarget = {
    id: props.msg.id,
    senderName: props.msg.senderName,
    preview,
  };
}

function pickReaction(emoji: string) {
  showReactMenu.value = false;
  void room.toggleReaction(props.msg.id, emoji);
}

function handleRecall() {
  void room.recallMessage(props.msg.id);
}
</script>

<template>
  <!-- 系统通知 -->
  <div v-if="msg.msgType === 'system'" class="flex justify-center my-1">
    <div class="text-xs text-[var(--text-muted)] bg-[var(--bg-elev)] border border-[var(--border)] px-3 py-1 rounded-full">
      {{ msg.text }}
    </div>
  </div>

  <!-- 已撤回消息 -->
  <div v-else-if="msg.recalled" :data-msg-id="msg.id" class="flex justify-center my-0.5">
    <div class="text-xs text-[var(--text-dim)] italic px-3 py-1 rounded-full bg-[var(--bg-panel)]/70 border border-[var(--border)]">
      {{ msg.isMe ? "你" : msg.senderName }} 撤回了一条消息
    </div>
  </div>

  <!-- 正常消息行 -->
  <div
    v-else
    :data-msg-id="msg.id"
    class="group flex gap-2 sm:gap-2.5 max-w-[90%] sm:max-w-[80%] items-end"
    :class="[
      msg.isMe ? 'self-end flex-row-reverse' : 'self-start msg-other',
      grouped ? '-mt-2' : '',
    ]"
  >
    <!-- 头像（连续同人消息隐藏占位） -->
    <div
      class="w-7 h-7 sm:w-8 sm:h-8 rounded-xl text-white text-xs sm:text-sm font-bold flex items-center justify-center shrink-0 select-none"
      :class="{ 'opacity-0 pointer-events-none': grouped }"
      :style="{ background: getAvatarColor(msg.senderName) }"
      aria-hidden="true"
    >
      {{ getInitial(msg.senderName) }}
    </div>

    <div class="flex flex-col min-w-0" :class="msg.isMe ? 'items-end' : 'items-start'">
      <!-- 发送者与时间 -->
      <div
        v-if="!grouped"
        class="flex items-center gap-2 text-[11.5px] text-[var(--text-dim)] mb-1 px-0.5"
      >
        <span class="font-semibold text-[var(--text-muted)]">
          {{ msg.senderName }}{{ msg.isMe ? " (我)" : "" }}
        </span>
        <span>{{ formatTime(msg.createdAt) }}</span>
      </div>

      <!-- 气泡 + 悬浮操作栏 -->
      <div
        class="relative flex items-end gap-1.5 max-w-full"
        :class="msg.isMe ? 'flex-row-reverse' : 'flex-row'"
      >
        <div
          class="px-3.5 py-2.5 rounded-2xl text-[14.5px] leading-relaxed break-words shadow-sm max-w-full"
          :style="
            msg.isMe
              ? { background: 'var(--bubble-me)', color: 'var(--bubble-me-text)', borderBottomRightRadius: '5px' }
              : { background: 'var(--bubble-other)', color: 'var(--bubble-other-text)', borderBottomLeftRadius: '5px' }
          "
          @click="handleBubbleClick"
        >
          <!-- 引用回复块 -->
          <button
            v-if="msg.replyTo"
            type="button"
            class="w-full text-left mb-2 px-2.5 py-1.5 rounded-lg text-xs border-0 border-l-2 bg-black/15 hover:bg-black/25 transition block"
            :class="msg.isMe ? 'border-l-white/75 text-white/90' : 'border-l-blue-400 text-[var(--text-muted)]'"
            @click.stop="emit('jumpTo', msg.replyTo.id)"
          >
            <div class="font-semibold truncate">{{ msg.replyTo.senderName }}</div>
            <div class="truncate opacity-85">{{ msg.replyTo.preview }}</div>
          </button>

          <!-- 图片消息 -->
          <template v-if="isImageFile && msg.file">
            <img
              :src="msg.file.dataUrl"
              :alt="msg.file.name || '图片'"
              class="max-w-[min(260px,64vw)] max-h-[280px] rounded-xl block cursor-zoom-in object-cover"
              @click="emit('previewImage', msg.file.dataUrl, msg.file.name || 'image.png')"
            />
            <div v-if="msg.text" class="mt-2 text-sm whitespace-pre-wrap">{{ msg.text }}</div>
          </template>

          <!-- 普通文件卡片 -->
          <template v-else-if="msg.msgType === 'file' && msg.file">
            <div class="flex items-center gap-2.5 px-2.5 py-2 rounded-xl bg-black/15 min-w-[200px]">
              <FileText class="w-6 h-6 shrink-0 opacity-90" />
              <div class="flex-1 min-w-0">
                <div class="text-[13px] font-semibold truncate" :title="msg.file.name">
                  {{ msg.file.name }}
                </div>
                <div class="text-[11px] opacity-80">
                  {{ formatSize(msg.file.size || 0) }}{{ msg.file.p2p ? " · P2P直传" : "" }}
                </div>
              </div>
              <a
                v-if="safeFileUrl"
                :href="safeFileUrl"
                :download="msg.file.name || 'file'"
                class="px-2.5 py-1.5 rounded-lg bg-white/20 hover:bg-white/30 text-inherit no-underline text-xs font-semibold inline-flex items-center gap-1 shrink-0"
              >
                <Download class="w-3.5 h-3.5" />
                <span>下载</span>
              </a>
              <span v-else class="text-[11px] opacity-70 shrink-0">已拦截不安全链接</span>
            </div>
            <div v-if="msg.text" class="mt-2 text-sm whitespace-pre-wrap">{{ msg.text }}</div>
          </template>

          <!-- 语音消息 -->
          <template v-else-if="msg.msgType === 'audio' && msg.audio">
            <div class="flex items-center gap-2 min-w-[210px] sm:min-w-[240px]">
              <div class="w-8 h-8 rounded-full bg-white/15 flex items-center justify-center shrink-0">
                <Mic class="w-4 h-4" />
              </div>
              <audio
                v-if="safeAudioUrl"
                :src="safeAudioUrl"
                controls
                preload="metadata"
                class="h-8 max-w-[190px] sm:max-w-[220px]"
              />
              <span v-else class="text-xs opacity-75">语音链接无效</span>
              <span class="text-xs font-mono opacity-85 shrink-0">{{ msg.audio.durationSec }}s</span>
            </div>
          </template>

          <!-- 文本 / Markdown 消息 -->
          <div v-else class="md-body" v-html="renderedHtml" />
        </div>

        <!-- 快捷操作条（桌面 hover 显示，移动端半透明常显） -->
        <div
          v-if="msg.id > 0"
          class="relative flex items-center gap-0.5 opacity-70 sm:opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0"
        >
          <button
            type="button"
            class="w-7 h-7 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-dim)] hover:text-[var(--primary)] bg-transparent border-none inline-flex items-center justify-center"
            title="引用回复"
            @click="startReply"
          >
            <Reply class="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            class="w-7 h-7 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-dim)] hover:text-[var(--primary)] bg-transparent border-none inline-flex items-center justify-center"
            title="快捷表态"
            @click="showReactMenu = !showReactMenu"
          >
            <SmilePlus class="w-3.5 h-3.5" />
          </button>

          <button
            v-if="msg.msgType === 'text'"
            type="button"
            class="w-7 h-7 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-dim)] hover:text-[var(--primary)] bg-transparent border-none inline-flex items-center justify-center"
            title="复制文本"
            @click="copyRaw(msg.text, '消息文本')"
          >
            <Copy class="w-3.5 h-3.5" />
          </button>

          <button
            v-if="msg.isMe"
            type="button"
            class="w-7 h-7 rounded-lg hover:bg-[var(--danger-soft)] text-[var(--text-dim)] hover:text-[var(--danger)] bg-transparent border-none inline-flex items-center justify-center"
            title="撤回消息"
            @click="handleRecall"
          >
            <Undo2 class="w-3.5 h-3.5" />
          </button>

          <!-- 快捷表态浮层 -->
          <div
            v-if="showReactMenu"
            class="absolute bottom-8 z-30 lc-surface rounded-full px-2 py-1 shadow-xl flex items-center gap-1"
            :class="msg.isMe ? 'right-0' : 'left-0'"
          >
            <button
              v-for="em in QUICK_REACTIONS"
              :key="em"
              type="button"
              class="w-7 h-7 rounded-full hover:bg-[var(--bg-hover)] bg-transparent border-none text-base flex items-center justify-center transition hover:scale-115"
              @click="pickReaction(em)"
            >
              {{ em }}
            </button>
          </div>
        </div>
      </div>

      <!-- 表态统计胶囊 -->
      <div v-if="reactionEntries.length > 0" class="flex flex-wrap gap-1 mt-1.5">
        <button
          v-for="[emoji, peerIds] in reactionEntries"
          :key="emoji"
          type="button"
          class="px-2 py-0.5 rounded-full text-xs inline-flex items-center gap-1 border transition"
          :class="
            peerIds.includes(room.peerId)
              ? 'bg-[var(--primary-soft)] border-[var(--border-strong)] text-[var(--primary)] font-semibold'
              : 'bg-[var(--bg-panel)] border-[var(--border)] text-[var(--text-muted)]'
          "
          @click="room.toggleReaction(msg.id, emoji)"
        >
          <span>{{ emoji }}</span>
          <span>{{ peerIds.length }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
