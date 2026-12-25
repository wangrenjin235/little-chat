<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from "vue";
import {
  Code2,
  FileText,
  Image as ImageIcon,
  Mic,
  MonitorUp,
  Paperclip,
  Phone,
  Plus,
  Send,
  Smile,
  Square,
  Video,
  X,
} from "lucide-vue-next";
import { MAX_AUDIO_DURATION_SEC } from "../../shared/protocol";
import { VoiceRecorder } from "../services/recorder";
import { useCallStore } from "../stores/call";
import { useRoomStore } from "../stores/room";
import { formatSize, useSettingsStore } from "../stores/settings";

const room = useRoomStore();
const call = useCallStore();
const settings = useSettingsStore();

const draft = ref("");
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const imageInputEl = ref<HTMLInputElement | null>(null);
const fileInputEl = ref<HTMLInputElement | null>(null);

const dragOver = ref(false);
const showMobileDrawer = ref(false);
const showEmojiPicker = ref(false);

const recording = ref(false);
const startingRecording = ref(false);
const recordSec = ref(0);
let recorder: VoiceRecorder | null = null;
let recordTimer: ReturnType<typeof setInterval> | null = null;

const EMOJI_LIST = [
  "😀", "😄", "😂", "🤣", "😊", "😍", "🥳", "😎",
  "🤔", "😅", "😭", "😤", "🤯", "😴", "🫡", "🤗",
  "👍", "👎", "👏", "🙌", "🤝", "🙏", "💪", "✌️",
  "❤️", "🧡", "💛", "💚", "💙", "💜", "🔥", "✨",
  "🎉", "🚀", "💡", "⚡", "📌", "📎", "🔒", "🔑",
  "✅", "❌", "⚠️", "❓", "💬", "💻", "📱", "🎧",
  "☕", "🍵", "🍕", "🎂", "🍺", "🌟", "🌈", "🐱",
  "🐶", "🦊", "🐳", "🦉", "🎯", "🏆", "🎁", "💯",
];

function autoResize() {
  const el = textareaEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(120, el.scrollHeight) + "px";
}

function handleInput() {
  autoResize();
  room.setTyping(draft.value.trim().length > 0);
}

async function handleSend() {
  if (room.sending) return;
  showEmojiPicker.value = false;

  if (room.pendingAttachments.length > 0) {
    const caption = draft.value;
    const captionSent = await room.sendPendingAttachments(caption);
    if (captionSent) {
      draft.value = "";
      await nextTick();
      autoResize();
    }
    return;
  }

  const text = draft.value.trim();
  if (!text) return;
  draft.value = "";
  await nextTick();
  autoResize();

  try {
    await room.sendText(text);
  } catch (err) {
    room.notifyToast(`发送失败: ${(err as Error).message}`);
    draft.value = text;
    await nextTick();
    autoResize();
  }
}

function handleKeydown(e: KeyboardEvent) {
  if (settings.enterToSend && e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void handleSend();
  } else if (e.key === "Escape") {
    if (showEmojiPicker.value) {
      showEmojiPicker.value = false;
    } else if (room.replyTarget) {
      room.replyTarget = null;
    }
  }
}

function handlePaste(e: ClipboardEvent) {
  const items = e.clipboardData?.items;
  if (!items) return;
  const files: File[] = [];
  for (const item of items) {
    if (item.kind === "file") {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length > 0) {
    e.preventDefault();
    room.addPendingFiles(files);
  }
}

function handleDrop(e: DragEvent) {
  dragOver.value = false;
  const files = e.dataTransfer?.files;
  if (files && files.length > 0) {
    room.addPendingFiles(files);
  }
}

function onFilesPicked(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    room.addPendingFiles(input.files);
    showMobileDrawer.value = false;
  }
  input.value = "";
}

function insertCodeSnippet() {
  showMobileDrawer.value = false;
  draft.value = `${draft.value}${draft.value ? "\n" : ""}\`\`\`\n在这里粘贴代码\n\`\`\``;
  void nextTick(() => {
    autoResize();
    textareaEl.value?.focus();
  });
}

function insertEmoji(em: string) {
  draft.value += em;
  void nextTick(() => {
    autoResize();
    textareaEl.value?.focus();
  });
}

async function startRecording() {
  if (recording.value || startingRecording.value) return;
  startingRecording.value = true;
  showMobileDrawer.value = false;
  showEmojiPicker.value = false;
  recorder = new VoiceRecorder();
  try {
    await recorder.start(() => {
      void finishRecording();
    });
    recording.value = true;
    recordSec.value = 0;
    recordTimer = setInterval(() => {
      recordSec.value++;
    }, 1000);
  } catch (err) {
    recorder = null;
    room.notifyToast((err as Error).message || "无法启动录音");
  } finally {
    startingRecording.value = false;
  }
}

async function finishRecording() {
  if (!recorder || !recording.value) return;
  if (recordTimer) {
    clearInterval(recordTimer);
    recordTimer = null;
  }
  recording.value = false;
  const activeRecorder = recorder;
  recorder = null;
  try {
    const audio = await activeRecorder.stop();
    await room.sendAudioMessage(audio);
  } catch (err) {
    room.notifyToast((err as Error).message || "语音发送失败");
  }
}

function cancelRecording() {
  if (recordTimer) {
    clearInterval(recordTimer);
    recordTimer = null;
  }
  recording.value = false;
  recorder?.cancel();
  recorder = null;
}

function triggerCall(mode: "audio" | "video" | "screen") {
  showMobileDrawer.value = false;
  void call.startCall(mode);
}

function onGlobalKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    showEmojiPicker.value = false;
  }
}

onMounted(() => window.addEventListener("keydown", onGlobalKeydown));
onUnmounted(() => {
  window.removeEventListener("keydown", onGlobalKeydown);
  cancelRecording();
});
</script>

<template>
  <div class="shrink-0 flex flex-col">
    <!-- 正在输入 & P2P 传输进度条 -->
    <div
      v-if="room.typingNames.length > 0 || call.transferProgress"
      class="px-4 py-1.5 flex items-center justify-between gap-2 text-xs text-[var(--text-muted)] bg-[var(--bg)]"
    >
      <div class="truncate">
        <span v-if="room.typingNames.length > 0">
          {{ room.typingNames.join("、") }} 正在输入...
        </span>
      </div>
      <div v-if="call.transferProgress" class="flex items-center gap-2 shrink-0">
        <span class="text-[var(--primary)] font-mono truncate max-w-[60vw]">
          {{ call.transferProgress }}
        </span>
        <button
          v-if="call.activeTransferId"
          type="button"
          class="px-2 py-0.5 rounded-md bg-[var(--danger-soft)] text-[var(--danger)] border border-red-500/30 text-[11px] font-medium"
          @click="call.cancelFileTransfer()"
        >
          取消
        </button>
      </div>
    </div>

    <!-- 底部输入区 -->
    <div
      class="relative bg-[var(--bg-elev)] border-t border-[var(--border)] px-3 sm:px-4 pt-2.5 transition"
      :class="dragOver ? 'ring-2 ring-inset ring-blue-500 bg-[var(--primary-soft)]' : ''"
      style="padding-bottom: calc(10px + var(--safe-bottom))"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="handleDrop"
    >
      <!-- 引用回复提示条 -->
      <div
        v-if="room.replyTarget"
        class="mb-2 px-3 py-1.5 rounded-xl bg-[var(--bg-panel)] border-l-3 border-l-blue-500 border border-[var(--border)] flex items-center justify-between gap-2 text-xs"
      >
        <div class="min-w-0">
          <span class="font-semibold text-[var(--primary)]">回复 {{ room.replyTarget.senderName }}：</span>
          <span class="text-[var(--text-muted)] truncate">{{ room.replyTarget.preview }}</span>
        </div>
        <button
          type="button"
          class="w-6 h-6 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-dim)] bg-transparent border-none inline-flex items-center justify-center shrink-0"
          title="取消回复 (Esc)"
          @click="room.replyTarget = null"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>

      <!-- 多附件待发预览栏 -->
      <div
        v-if="room.pendingAttachments.length > 0"
        class="mb-2.5 flex items-center gap-2 overflow-x-auto pb-1"
      >
        <div
          v-for="att in room.pendingAttachments"
          :key="att.id"
          class="relative lc-panel rounded-xl p-1.5 flex items-center gap-2 shrink-0 max-w-[210px]"
        >
          <img
            v-if="att.isImage && att.previewUrl"
            :src="att.previewUrl"
            :alt="att.name"
            class="w-11 h-11 rounded-lg object-cover shrink-0"
          />
          <div
            v-else
            class="w-11 h-11 rounded-lg bg-[var(--primary-soft)] text-[var(--primary)] flex items-center justify-center shrink-0"
          >
            <FileText class="w-5 h-5" />
          </div>
          <div class="min-w-0 pr-5">
            <div class="text-xs font-semibold truncate">{{ att.name }}</div>
            <div class="text-[10.5px] text-[var(--text-muted)] flex items-center gap-1">
              <span>{{ formatSize(att.size) }}</span>
              <span
                class="px-1 rounded text-[10px]"
                :class="
                  att.channel === 'p2p'
                    ? 'bg-purple-500/20 text-purple-300'
                    : 'bg-emerald-500/20 text-emerald-400'
                "
              >
                {{ att.channel === "p2p" ? "P2P" : "加密" }}
              </span>
            </div>
          </div>
          <button
            type="button"
            class="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/50 text-white border-none inline-flex items-center justify-center"
            title="移除附件"
            @click="room.removePendingAttachment(att.id)"
          >
            <X class="w-3 h-3" />
          </button>
        </div>
      </div>

      <!-- Emoji 选择器浮层 -->
      <div
        v-if="showEmojiPicker"
        class="absolute bottom-full left-3 mb-2 z-40 lc-surface rounded-2xl p-2.5 shadow-2xl w-[min(320px,92vw)]"
      >
        <div class="grid grid-cols-8 gap-1">
          <button
            v-for="em in EMOJI_LIST"
            :key="em"
            type="button"
            class="h-8 rounded-lg hover:bg-[var(--bg-hover)] bg-transparent border-none text-lg flex items-center justify-center"
            @click="insertEmoji(em)"
          >
            {{ em }}
          </button>
        </div>
      </div>

      <!-- 桌面端工具栏 -->
      <div class="hidden md:flex items-center gap-1.5 mb-2">
        <button
          type="button"
          class="lc-btn-ghost px-2.5 py-1 rounded-lg text-xs inline-flex items-center gap-1 text-[var(--text-muted)]"
          title="选择图片（支持多选与 Ctrl+V 粘贴截图）"
          @click="imageInputEl?.click()"
        >
          <ImageIcon class="w-3.5 h-3.5" /> 图片
        </button>
        <button
          type="button"
          class="lc-btn-ghost px-2.5 py-1 rounded-lg text-xs inline-flex items-center gap-1 text-[var(--text-muted)]"
          title="发送文件（≤1MB 加密直发，更大自动走 P2P）"
          @click="fileInputEl?.click()"
        >
          <Paperclip class="w-3.5 h-3.5" /> 文件
        </button>
        <button
          type="button"
          class="lc-btn-ghost px-2.5 py-1 rounded-lg text-xs inline-flex items-center gap-1 text-[var(--text-muted)]"
          title="录制语音消息"
          @click="startRecording"
        >
          <Mic class="w-3.5 h-3.5" /> 语音条
        </button>
        <button
          type="button"
          class="lc-btn-ghost px-2.5 py-1 rounded-lg text-xs inline-flex items-center gap-1 text-[var(--text-muted)]"
          title="插入 Emoji"
          @click="showEmojiPicker = !showEmojiPicker"
        >
          <Smile class="w-3.5 h-3.5" /> 表情
        </button>
        <button
          type="button"
          class="lc-btn-ghost px-2.5 py-1 rounded-lg text-xs inline-flex items-center gap-1 text-[var(--text-muted)]"
          title="插入代码块"
          @click="insertCodeSnippet"
        >
          <Code2 class="w-3.5 h-3.5" /> 代码
        </button>
        <span class="ml-auto text-[11px] text-[var(--text-dim)]">
          {{ settings.enterToSend ? "Enter 发送 · Shift+Enter 换行" : "Enter 换行 · 点击按钮发送" }} · 支持粘贴/拖拽多文件
        </span>
      </div>

      <!-- 语音录制条 -->
      <div
        v-if="recording"
        class="flex items-center justify-between gap-2 h-11 px-3 rounded-xl bg-[var(--danger-soft)] border border-red-500/35"
      >
        <div class="flex items-center gap-2 text-sm font-medium text-[var(--danger)]">
          <span class="w-2.5 h-2.5 rounded-full bg-red-500 lc-pulse" />
          <span>正在录音 {{ String(Math.floor(recordSec / 60)).padStart(2, "0") }}:{{ String(recordSec % 60).padStart(2, "0") }} / 01:00</span>
          <span class="text-xs opacity-75 hidden sm:inline">（最长 {{ MAX_AUDIO_DURATION_SEC }} 秒）</span>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="lc-btn-ghost h-8 px-3 rounded-lg text-xs font-medium"
            @click="cancelRecording"
          >
            取消
          </button>
          <button
            type="button"
            class="lc-btn-primary h-8 px-3 rounded-lg text-xs inline-flex items-center gap-1"
            @click="finishRecording"
          >
            <Square class="w-3 h-3 fill-current" />
            <span>发送语音</span>
          </button>
        </div>
      </div>

      <!-- 常规文字输入行 -->
      <div v-else class="flex items-end gap-2">
        <button
          type="button"
          class="md:hidden lc-btn-ghost w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0 transition-transform"
          :class="showMobileDrawer ? 'rotate-45 !border-[var(--border-strong)] !text-[var(--primary)]' : ''"
          aria-label="展开更多功能"
          @click="showMobileDrawer = !showMobileDrawer; showEmojiPicker = false"
        >
          <Plus class="w-5 h-5" />
        </button>

        <button
          type="button"
          class="md:hidden lc-btn-ghost w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0"
          aria-label="录制语音消息"
          @click="startRecording"
        >
          <Mic class="w-4 h-4" />
        </button>

        <textarea
          ref="textareaEl"
          v-model="draft"
          rows="1"
          :placeholder="room.pendingAttachments.length > 0 ? '添加图片/文件说明（可选）...' : '发消息...'"
          enterkeyhint="send"
          class="lc-input flex-1 min-w-0 resize-none max-h-[120px] min-h-[40px] px-3 py-2 rounded-xl text-[15px] leading-snug"
          @focus="showMobileDrawer = false"
          @input="handleInput"
          @keydown="handleKeydown"
          @paste="handlePaste"
        />

        <button
          type="button"
          :disabled="room.sending || (!draft.trim() && room.pendingAttachments.length === 0)"
          class="lc-btn-primary h-10 px-4 rounded-xl text-sm inline-flex items-center gap-1.5 shrink-0"
          @click="handleSend"
        >
          <Send class="w-4 h-4" />
          <span class="hidden sm:inline">{{ room.sending ? "发送中" : "发送" }}</span>
        </button>
      </div>

      <!-- 手机端折叠九宫格抽屉 -->
      <div
        v-if="showMobileDrawer"
        class="md:hidden grid grid-cols-3 gap-2.5 mt-3 pt-3 border-t border-[var(--border)]"
      >
        <button
          type="button"
          class="lc-panel rounded-xl py-3 flex flex-col items-center gap-1.5 text-xs"
          @click="imageInputEl?.click()"
        >
          <ImageIcon class="w-5 h-5 text-emerald-400" />
          <span>发图片</span>
        </button>
        <button
          type="button"
          class="lc-panel rounded-xl py-3 flex flex-col items-center gap-1.5 text-xs"
          @click="fileInputEl?.click()"
        >
          <Paperclip class="w-5 h-5 text-blue-400" />
          <span>传文件</span>
        </button>
        <button
          type="button"
          class="lc-panel rounded-xl py-3 flex flex-col items-center gap-1.5 text-xs"
          @click="showEmojiPicker = !showEmojiPicker; showMobileDrawer = false"
        >
          <Smile class="w-5 h-5 text-amber-400" />
          <span>Emoji</span>
        </button>
        <button
          type="button"
          class="lc-panel rounded-xl py-3 flex flex-col items-center gap-1.5 text-xs"
          @click="triggerCall('audio')"
        >
          <Phone class="w-5 h-5 text-green-400" />
          <span>语音通话</span>
        </button>
        <button
          type="button"
          class="lc-panel rounded-xl py-3 flex flex-col items-center gap-1.5 text-xs"
          @click="triggerCall('video')"
        >
          <Video class="w-5 h-5 text-purple-400" />
          <span>视频通话</span>
        </button>
        <button
          type="button"
          class="lc-panel rounded-xl py-3 flex flex-col items-center gap-1.5 text-xs"
          @click="triggerCall('screen')"
        >
          <MonitorUp class="w-5 h-5 text-cyan-400" />
          <span>共享屏幕</span>
        </button>
      </div>

      <input ref="imageInputEl" type="file" accept="image/*" multiple hidden @change="onFilesPicked" />
      <input ref="fileInputEl" type="file" multiple hidden @change="onFilesPicked" />
    </div>
  </div>
</template>
