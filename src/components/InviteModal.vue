<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { Check, Copy, Link2, QrCode, Shield, X } from "lucide-vue-next";
import QRCode from "qrcode";
import { useRoomStore } from "../stores/room";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const room = useRoomStore();
const includeHashKey = ref(false);
const qrDataUrl = ref("");
const copiedType = ref<"url" | "all" | null>(null);

const shareUrl = computed(() => {
  const url = new URL(location.href);
  url.searchParams.set("room", room.roomId);
  if (room.isPrivate) {
    url.searchParams.set("private", "1");
    url.hash = includeHashKey.value && room.password ? `k=${encodeURIComponent(room.password)}` : "";
  } else {
    url.searchParams.delete("private");
    url.hash = "";
  }
  return url.toString();
});

async function refreshQr() {
  if (!props.open || !room.roomId) return;
  try {
    qrDataUrl.value = await QRCode.toDataURL(shareUrl.value, {
      width: 200,
      margin: 1,
      color: { dark: "#0f172a", light: "#ffffff" },
    });
  } catch {
    qrDataUrl.value = "";
  }
}

watch([() => props.open, shareUrl], () => {
  if (props.open) void refreshQr();
});

async function copyText(text: string, type: "url" | "all", label: string) {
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
  copiedType.value = type;
  room.notifyToast(`✓ 已复制${label}`);
  setTimeout(() => {
    if (copiedType.value === type) copiedType.value = null;
  }, 1800);
}

function copyLinkOnly() {
  void copyText(
    shareUrl.value,
    "url",
    includeHashKey.value ? "免密直连链接" : "邀请链接"
  );
}

function copyLinkAndPwd() {
  const baseUrl = new URL(shareUrl.value);
  baseUrl.hash = "";
  const text = `来「Little-Chat 轻聊」和我加密聊天吧：\n链接：${baseUrl.toString()}\n房间名：${room.roomId}\n房间密码：${room.password}`;
  void copyText(text, "all", "邀请链接与密码");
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
            <QrCode class="w-4 h-4 text-[var(--primary)]" />
            <span>邀请好友加入房间</span>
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

        <div class="p-4 sm:p-5 flex flex-col gap-3.5">
          <!-- 二维码预览 -->
          <div v-if="qrDataUrl" class="flex flex-col items-center gap-2">
            <div class="p-2.5 bg-white rounded-xl shadow-sm">
              <img :src="qrDataUrl" alt="房间邀请二维码" class="w-36 h-36 block" />
            </div>
            <span class="text-xs text-[var(--text-muted)]">
              手机扫码即可打开当前房间{{ includeHashKey ? "（自动填充密码）" : "" }}
            </span>
          </div>

          <!-- 链接模式切换（私密房间） -->
          <div
            v-if="room.isPrivate"
            class="lc-panel rounded-xl p-3 flex items-center justify-between gap-3"
          >
            <div class="min-w-0">
              <div class="text-[13px] font-semibold flex items-center gap-1.5">
                <Shield class="w-3.5 h-3.5 text-blue-400" />
                <span>链接携带本地锚点密码（#k=）</span>
              </div>
              <div class="text-[11.5px] text-[var(--text-muted)] mt-0.5">
                锚点不发往服务器，好友点开自动填密并立即抹除地址栏
              </div>
            </div>
            <button
              type="button"
              role="switch"
              :aria-checked="includeHashKey"
              class="w-11 h-6 rounded-full transition relative shrink-0 border-none"
              :class="includeHashKey ? 'bg-blue-500' : 'bg-slate-600/60'"
              @click="includeHashKey = !includeHashKey"
            >
              <span
                class="block w-4.5 h-4.5 rounded-full bg-white shadow transition-transform translate-y-0"
                :class="includeHashKey ? 'translate-x-5.5' : 'translate-x-1'"
              />
            </button>
          </div>

          <!-- 链接复制框 -->
          <div class="flex gap-2">
            <input
              :value="shareUrl"
              type="text"
              readonly
              class="lc-input flex-1 min-w-0 h-10 px-3 rounded-xl text-xs font-mono"
              @focus="($event.target as HTMLInputElement).select()"
            />
            <button
              type="button"
              class="lc-btn-primary h-10 px-3.5 rounded-xl text-xs inline-flex items-center gap-1.5 shrink-0"
              @click="copyLinkOnly"
            >
              <Check v-if="copiedType === 'url'" class="w-3.5 h-3.5" />
              <Link2 v-else class="w-3.5 h-3.5" />
              <span>{{ copiedType === "url" ? "已复制" : "复制链接" }}</span>
            </button>
          </div>

          <!-- 密码分离复制 -->
          <template v-if="room.isPrivate">
            <div
              class="px-3 py-2.5 rounded-xl bg-[var(--bg-panel)] border border-dashed border-[var(--border-strong)] flex items-center justify-between text-[13px]"
            >
              <span class="text-[var(--text-muted)]">当前房间密码</span>
              <code class="font-mono font-bold text-[var(--primary)] tracking-wide">{{ room.password }}</code>
            </div>
            <button
              type="button"
              class="lc-btn-ghost w-full h-10 rounded-xl text-[13px] font-medium inline-flex items-center justify-center gap-1.5"
              @click="copyLinkAndPwd"
            >
              <Check v-if="copiedType === 'all'" class="w-4 h-4 text-emerald-400" />
              <Copy v-else class="w-4 h-4" />
              <span>一键复制「链接 + 密码」口令</span>
            </button>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>
