<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import {
  ArrowRight,
  Clock,
  Dices,
  Eye,
  EyeOff,
  Flame,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Lock,
  Mail,
  MessageSquare,
  Mic,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  Video,
} from "lucide-vue-next";
import { ALLOWED_TTL_HOURS, type RoomInfoResponse, type TtlHours } from "../../shared/protocol";
import { apiRequest, ApiError } from "../services/api";
import { generateStrongPassword } from "../services/crypto";
import { extractAndClearInviteHash, useRoomStore } from "../stores/room";
import {
  generateRandomNick,
  generateRandomRoom,
  useSettingsStore,
} from "../stores/settings";

const settings = useSettingsStore();
const room = useRoomStore();

const nickname = ref(settings.nickname);
const roomId = ref("");
const mode = ref<"private" | "public">("private");
const password = ref("");
const showPassword = ref(false);
const ttlHours = ref<TtlHours>(24);
const errorMsg = ref("");
const submitting = ref(false);

const roomDetectHint = ref("");
const existingRoomFound = ref(false);
const invitedRoom = ref("");
const hashAutoFilled = ref(false);

const isPrivate = computed(() => mode.value === "private");

let detectTimer: ReturnType<typeof setTimeout> | null = null;

function checkRoomInfo(id: string) {
  if (detectTimer) clearTimeout(detectTimer);
  const cleaned = id.trim();
  if (!cleaned) {
    roomDetectHint.value = "";
    existingRoomFound.value = false;
    return;
  }
  detectTimer = setTimeout(async () => {
    try {
      const info = await apiRequest<RoomInfoResponse>(
        `room-info?roomId=${encodeURIComponent(cleaned)}`
      );
      if (info.exists) {
        existingRoomFound.value = true;
        const kind = info.isPrivate ? "私密加密房间" : "公开房间";
        roomDetectHint.value = `检测到已有${kind}（当前 ${info.onlineCount} 人在线 · ${info.ttlHours}h 焚毁）`;
        mode.value = info.isPrivate ? "private" : "public";
        ttlHours.value = info.ttlHours;
      } else {
        existingRoomFound.value = false;
        roomDetectHint.value = "新房间，进入后将自动创建";
      }
    } catch {
      existingRoomFound.value = false;
      roomDetectHint.value = "";
    }
  }, 300);
}

watch(roomId, (val) => {
  errorMsg.value = "";
  checkRoomInfo(val);
});

function pickRandomNick() {
  nickname.value = generateRandomNick();
}

function pickRandomRoom() {
  roomId.value = generateRandomRoom();
}

function generatePwd() {
  password.value = generateStrongPassword(10);
  showPassword.value = true;
  room.notifyToast("已生成高强度房间密码");
}

function selectRecent(r: { roomId: string; isPrivate: boolean; ttlHours?: TtlHours }) {
  roomId.value = r.roomId;
  mode.value = r.isPrivate ? "private" : "public";
  if (r.ttlHours) ttlHours.value = r.ttlHours;
  errorMsg.value = "";
}

async function handleSubmit() {
  errorMsg.value = "";
  const nick = nickname.value.trim();
  const rId = roomId.value.trim();

  if (!nick || !rId) {
    errorMsg.value = "请填写昵称和房间名称";
    return;
  }
  if (isPrivate.value && !password.value) {
    errorMsg.value = "私密房间必须填写密码";
    return;
  }

  submitting.value = true;
  try {
    await room.joinRoom({
      roomId: rId,
      nickname: nick,
      isPrivate: isPrivate.value,
      password: password.value,
      ttlHours: ttlHours.value,
    });
  } catch (err) {
    if (err instanceof ApiError && err.data?.needPassword) {
      mode.value = "private";
    }
    errorMsg.value = (err as Error).message || "加入房间失败";
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  const params = new URLSearchParams(location.search);
  const paramRoom = params.get("room");
  const paramPriv = params.get("private");
  const hashKey = extractAndClearInviteHash(location.hash, location.href);

  if (paramRoom) {
    invitedRoom.value = paramRoom;
    roomId.value = paramRoom;
    mode.value = paramPriv === "1" || Boolean(hashKey) ? "private" : "public";
    if (hashKey) {
      password.value = hashKey;
      hashAutoFilled.value = true;
    }
    checkRoomInfo(paramRoom);
  } else {
    roomId.value = generateRandomRoom();
  }
});
</script>

<template>
  <main
    class="min-h-[100dvh] relative overflow-x-hidden flex justify-center items-start sm:items-center px-4 pb-8"
    style="padding-top: calc(18px + var(--safe-top)); padding-bottom: calc(28px + var(--safe-bottom))"
  >
    <!-- 顶部氛围光晕 -->
    <div
      class="fixed w-[540px] h-[540px] -top-44 left-1/2 -translate-x-1/2 pointer-events-none z-0"
      style="background: radial-gradient(circle, rgba(59, 130, 246, 0.2), transparent 68%)"
      aria-hidden="true"
    />

    <div class="relative z-10 w-full max-w-[580px]">
      <!-- 顶部品牌栏 -->
      <header class="flex items-center justify-between mb-4 sm:mb-5">
        <div class="flex items-center gap-3">
          <div
            class="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-lg shadow-blue-600/30 shrink-0"
            style="background: linear-gradient(135deg, #2563eb 0%, #06b6d4 100%)"
          >
            <MessageSquare class="w-5 h-5" />
          </div>
          <div>
            <div class="text-lg font-bold tracking-tight">Little-Chat 轻聊</div>
            <div class="text-xs text-[var(--text-muted)]">端到端加密 · 免注册 · 手机电脑即开即聊</div>
          </div>
        </div>

        <button
          type="button"
          class="lc-btn-ghost h-9 px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
          title="切换深色/浅色主题"
          @click="settings.toggleTheme()"
        >
          <Sun v-if="settings.theme === 'dark'" class="w-4 h-4" />
          <Moon v-else class="w-4 h-4" />
          <span class="hidden sm:inline">{{ settings.theme === "dark" ? "浅色" : "深色" }}</span>
        </button>
      </header>

      <!-- 主卡片 -->
      <div class="lc-surface rounded-2xl p-5 sm:p-7 shadow-[var(--shadow)]">
        <!-- 受邀横幅 -->
        <div
          v-if="invitedRoom"
          class="flex items-center gap-3 px-3.5 py-3 mb-5 rounded-xl bg-[var(--primary-soft)] border border-[var(--border-strong)]"
        >
          <div class="w-9 h-9 rounded-lg bg-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
            <Mail class="w-5 h-5" />
          </div>
          <div class="min-w-0">
            <div class="text-sm font-bold truncate">好友邀请你加入房间「{{ invitedRoom }}」</div>
            <div class="text-xs text-[var(--text-muted)] mt-0.5">
              {{
                hashAutoFilled
                  ? "已通过安全锚点自动填充密码，确认昵称后即可直接进入"
                  : isPrivate
                    ? "这是私密加密房间，确认昵称并输入密码即可进入"
                    : "确认昵称后点击下方按钮即可立即开聊"
              }}
            </div>
          </div>
        </div>

        <div v-else class="mb-5">
          <h1 class="text-xl sm:text-[22px] font-bold tracking-tight m-0 mb-1.5">
            打开网页，即刻私密沟通
          </h1>
          <p class="text-[13.5px] text-[var(--text-muted)] m-0 leading-relaxed">
            私密房间采用浏览器本地 <strong class="text-[var(--text)]">AES-256-GCM 端到端加密</strong>，支持语音消息、多图预览、P2P 大文件、音视频通话与屏幕共享，到期自动焚毁不留痕。
          </p>
        </div>

        <form class="flex flex-col gap-3.5" autocomplete="off" @submit.prevent="handleSubmit">
          <!-- 昵称与房间名 -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="flex flex-col gap-1.5">
              <label for="nicknameInput" class="text-[13px] font-semibold text-[var(--text-muted)]">
                你的昵称
              </label>
              <div class="flex gap-2">
                <input
                  id="nicknameInput"
                  v-model="nickname"
                  type="text"
                  maxlength="24"
                  placeholder="输入昵称（支持中文）"
                  required
                  class="lc-input flex-1 min-w-0 h-[42px] px-3 rounded-xl text-[15px]"
                />
                <button
                  type="button"
                  class="lc-btn-ghost w-[42px] h-[42px] rounded-xl inline-flex items-center justify-center shrink-0"
                  title="随机昵称"
                  aria-label="随机昵称"
                  @click="pickRandomNick"
                >
                  <Dices class="w-4 h-4" />
                </button>
              </div>
            </div>

            <div class="flex flex-col gap-1.5">
              <label for="roomInput" class="text-[13px] font-semibold text-[var(--text-muted)]">
                房间名称
              </label>
              <div class="flex gap-2">
                <input
                  id="roomInput"
                  v-model="roomId"
                  type="text"
                  maxlength="48"
                  placeholder="字母 / 数字 / 中文"
                  required
                  class="lc-input flex-1 min-w-0 h-[42px] px-3 rounded-xl text-[15px]"
                />
                <button
                  type="button"
                  class="lc-btn-ghost w-[42px] h-[42px] rounded-xl inline-flex items-center justify-center shrink-0"
                  title="生成随机房间名"
                  aria-label="生成随机房间名"
                  @click="pickRandomRoom"
                >
                  <Sparkles class="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          <div
            v-if="roomDetectHint"
            class="text-xs text-[var(--green)] -mt-1.5 flex items-center gap-1"
          >
            <span>✓ {{ roomDetectHint }}</span>
          </div>

          <!-- 安全模式切换 -->
          <div class="flex flex-col gap-1.5">
            <div
              class="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border)]"
              role="tablist"
            >
              <button
                type="button"
                role="tab"
                :aria-selected="isPrivate"
                class="py-2 px-2.5 rounded-lg text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition"
                :class="
                  isPrivate
                    ? 'bg-[var(--primary-soft)] border border-[var(--border-strong)] text-[var(--primary)]'
                    : 'text-[var(--text-muted)] border border-transparent'
                "
                @click="mode = 'private'"
              >
                <Lock class="w-3.5 h-3.5" />
                私密加密房间
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="!isPrivate"
                class="py-2 px-2.5 rounded-lg text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition"
                :class="
                  !isPrivate
                    ? 'bg-[var(--primary-soft)] border border-[var(--border-strong)] text-[var(--primary)]'
                    : 'text-[var(--text-muted)] border border-transparent'
                "
                @click="mode = 'public'"
              >
                <Globe class="w-3.5 h-3.5" />
                公开免密房间
              </button>
            </div>
            <div class="text-xs text-[var(--text-dim)] px-0.5">
              {{
                isPrivate
                  ? "需凭密码进入，消息、媒体与 WebRTC 信令均在本地加密后再传输，服务端仅存密文。"
                  : "无需密码，任何人凭房间链接即可加入，适合快速临时交流。"
              }}
            </div>
          </div>

          <!-- 房间密码 -->
          <div v-if="isPrivate" class="flex flex-col gap-1.5">
            <label for="passwordInput" class="text-[13px] font-semibold text-[var(--text-muted)]">
              房间密码
            </label>
            <div class="flex gap-2">
              <input
                id="passwordInput"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                maxlength="64"
                placeholder="输入房间密码或点右侧生成"
                class="lc-input flex-1 min-w-0 h-[42px] px-3 rounded-xl text-[15px]"
              />
              <button
                type="button"
                class="lc-btn-ghost w-[42px] h-[42px] rounded-xl inline-flex items-center justify-center shrink-0"
                :title="showPassword ? '隐藏密码' : '显示密码'"
                @click="showPassword = !showPassword"
              >
                <EyeOff v-if="showPassword" class="w-4 h-4" />
                <Eye v-else class="w-4 h-4" />
              </button>
              <button
                type="button"
                class="lc-btn-ghost h-[42px] px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                @click="generatePwd"
              >
                <KeyRound class="w-3.5 h-3.5" />
                生成
              </button>
            </div>
          </div>

          <!-- 自动焚毁时长（建房时可选） -->
          <div class="flex items-center justify-between gap-2 pt-0.5">
            <span class="text-xs font-medium text-[var(--text-muted)] inline-flex items-center gap-1.5">
              <Clock class="w-3.5 h-3.5" />
              消息自动焚毁周期
            </span>
            <div class="flex gap-1.5">
              <button
                v-for="h in ALLOWED_TTL_HOURS"
                :key="h"
                type="button"
                :disabled="existingRoomFound"
                class="px-2.5 py-1 rounded-lg text-xs font-medium border transition disabled:opacity-60"
                :class="
                  ttlHours === h
                    ? 'bg-[var(--primary-soft)] border-[var(--border-strong)] text-[var(--primary)]'
                    : 'bg-[var(--bg-panel)] border-[var(--border)] text-[var(--text-muted)]'
                "
                @click="ttlHours = h"
              >
                {{ h }} 小时
              </button>
            </div>
          </div>

          <!-- 错误提示 -->
          <div
            v-if="errorMsg"
            role="alert"
            class="px-3 py-2.5 rounded-xl bg-[var(--danger-soft)] border border-red-500/35 text-[var(--danger)] text-[13px]"
          >
            {{ errorMsg }}
          </div>

          <button
            type="submit"
            :disabled="submitting"
            class="lc-btn-primary w-full h-12 rounded-xl text-[15px] inline-flex items-center justify-center gap-2 mt-1"
          >
            <span>
              {{
                submitting
                  ? isPrivate
                    ? "正在本地派生密钥..."
                    : "正在进入房间..."
                  : invitedRoom
                    ? "立即加入聊天"
                    : "进入房间"
              }}
            </span>
            <ArrowRight v-if="!submitting" class="w-4 h-4" />
          </button>
        </form>

        <!-- 最近进入过 -->
        <div
          v-if="settings.recentRooms.length > 0"
          class="mt-5 pt-3.5 border-t border-[var(--border)]"
        >
          <div class="flex items-center justify-between text-xs text-[var(--text-muted)] mb-2">
            <span>最近进入过</span>
            <button
              type="button"
              class="text-[var(--primary)] hover:underline bg-transparent border-none text-xs"
              @click="settings.clearRecentRooms()"
            >
              清空
            </button>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="r in settings.recentRooms"
              :key="r.roomId"
              type="button"
              class="lc-btn-ghost px-3 py-1.5 rounded-full text-xs inline-flex items-center gap-1.5"
              @click="selectRecent(r)"
            >
              <Lock v-if="r.isPrivate" class="w-3 h-3 text-blue-400" />
              <Globe v-else class="w-3 h-3 text-emerald-400" />
              <span>{{ r.roomId }}</span>
            </button>
          </div>
        </div>

        <!-- 特性条 -->
        <div class="mt-5 pt-3.5 border-t border-[var(--border)] flex flex-wrap gap-2 justify-center">
          <span class="lc-panel px-2.5 py-1 rounded-full text-[11.5px] text-[var(--text-muted)] inline-flex items-center gap-1">
            <ShieldCheck class="w-3.5 h-3.5 text-blue-400" /> 端到端加密
          </span>
          <span class="lc-panel px-2.5 py-1 rounded-full text-[11.5px] text-[var(--text-muted)] inline-flex items-center gap-1">
            <Mic class="w-3.5 h-3.5 text-cyan-400" /> 语音消息
          </span>
          <span class="lc-panel px-2.5 py-1 rounded-full text-[11.5px] text-[var(--text-muted)] inline-flex items-center gap-1">
            <ImageIcon class="w-3.5 h-3.5 text-emerald-400" /> 多图预览 / P2P
          </span>
          <span class="lc-panel px-2.5 py-1 rounded-full text-[11.5px] text-[var(--text-muted)] inline-flex items-center gap-1">
            <Video class="w-3.5 h-3.5 text-purple-400" /> 音视频 / 投屏
          </span>
          <span class="lc-panel px-2.5 py-1 rounded-full text-[11.5px] text-[var(--text-muted)] inline-flex items-center gap-1">
            <Flame class="w-3.5 h-3.5 text-orange-400" /> 定时焚毁
          </span>
        </div>
      </div>
    </div>
  </main>
</template>
