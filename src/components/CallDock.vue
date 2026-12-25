<script setup lang="ts">
import { computed, onMounted, onUnmounted, type Directive } from "vue";
import {
  Camera,
  CameraOff,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  PhoneOff,
  SwitchCamera,
} from "lucide-vue-next";
import { useCallStore } from "../stores/call";
import { useRoomStore } from "../stores/room";
import { getAvatarColor, getInitial, useSettingsStore } from "../stores/settings";

const call = useCallStore();
const room = useRoomStore();
const settings = useSettingsStore();

interface TileItem {
  id: string;
  label: string;
  name: string;
  stream: MediaStream;
  muted: boolean;
  hasVideo: boolean;
}

const vSrcObject: Directive<HTMLMediaElement, MediaStream | null> = {
  mounted(el, binding) {
    el.srcObject = binding.value;
    el.play?.().catch(() => {});
  },
  updated(el, binding) {
    if (el.srcObject !== binding.value) {
      el.srcObject = binding.value;
    }
    el.play?.().catch(() => {});
  },
};

function hasLiveVideo(stream: MediaStream | null): boolean {
  if (!stream) return false;
  return stream.getVideoTracks().some((t) => t.readyState === "live" && t.enabled && !t.muted);
}

const tiles = computed<TileItem[]>(() => {
  // 依赖 streamVersion 响应轨道增删或开关
  void call.streamVersion;
  const list: TileItem[] = [];
  if (call.localStream) {
    list.push({
      id: "local",
      label: `${settings.nickname} (我)`,
      name: settings.nickname,
      stream: call.localStream,
      muted: true,
      hasVideo: !call.videoMuted && hasLiveVideo(call.localStream),
    });
  }
  for (const [peerId, stream] of Object.entries(call.remoteStreams)) {
    const name = room.getPeerName(peerId);
    list.push({
      id: peerId,
      label: name,
      name,
      stream,
      muted: false,
      hasVideo: hasLiveVideo(stream),
    });
  }
  return list;
});

const fullscreenTile = computed(() =>
  call.fullscreenTileId ? tiles.value.find((t) => t.id === call.fullscreenTileId) || null : null
);

const statusText = computed(() => {
  if (call.callMode === "screen") return "屏幕共享中";
  if (call.callMode === "video") return "视频通话中";
  return "语音通话中";
});

function onKeydown(e: KeyboardEvent) {
  if (call.fullscreenTileId && e.key === "Escape") {
    call.setFullscreenTile(null);
  }
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <section
    v-if="call.inCall"
    class="bg-[#060911] border-b border-[var(--border)] px-3 py-2.5 shrink-0"
    aria-label="实时音视频通话"
  >
    <div class="flex items-center justify-between gap-2 flex-wrap mb-2.5">
      <div class="flex items-center gap-2 text-xs sm:text-[13px] text-slate-200 font-medium">
        <span class="w-2 h-2 rounded-full bg-emerald-400 lc-pulse" />
        <span>{{ statusText }}</span>
        <span class="text-slate-400 text-[11.5px] hidden sm:inline">（点击画面可放大查看）</span>
      </div>

      <div class="flex items-center gap-1.5 flex-wrap">
        <button
          type="button"
          class="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 border transition"
          :class="
            call.audioMuted
              ? 'bg-slate-600 text-slate-200 border-slate-500'
              : 'bg-slate-800 text-slate-100 border-slate-600/50 hover:bg-slate-700'
          "
          @click="call.toggleMute()"
        >
          <MicOff v-if="call.audioMuted" class="w-3.5 h-3.5" />
          <Mic v-else class="w-3.5 h-3.5" />
          <span>{{ call.audioMuted ? "已静音" : "静音" }}</span>
        </button>

        <button
          type="button"
          class="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 border transition"
          :class="
            call.videoMuted
              ? 'bg-slate-600 text-slate-200 border-slate-500'
              : 'bg-slate-800 text-slate-100 border-slate-600/50 hover:bg-slate-700'
          "
          @click="call.toggleCamera()"
        >
          <CameraOff v-if="call.videoMuted" class="w-3.5 h-3.5" />
          <Camera v-else class="w-3.5 h-3.5" />
          <span>{{ call.videoMuted ? "开摄像头" : "摄像头" }}</span>
        </button>

        <button
          v-if="call.callMode === 'video'"
          type="button"
          class="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-slate-800 text-slate-100 border border-slate-600/50 hover:bg-slate-700"
          title="切换前后摄像头"
          @click="call.switchCamera()"
        >
          <SwitchCamera class="w-3.5 h-3.5" />
          <span class="hidden sm:inline">翻转镜头</span>
        </button>

        <button
          type="button"
          class="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-slate-800 text-slate-100 border border-slate-600/50 hover:bg-slate-700"
          @click="call.switchToScreen()"
        >
          <MonitorUp class="w-3.5 h-3.5" />
          <span>投屏</span>
        </button>

        <button
          type="button"
          class="px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 bg-red-600 text-white border border-red-500 hover:bg-red-500"
          @click="call.hangup()"
        >
          <PhoneOff class="w-3.5 h-3.5" />
          <span>挂断</span>
        </button>
      </div>
    </div>

    <!-- 媒体画格网格 -->
    <div class="grid gap-2 max-h-[240px] overflow-y-auto" style="grid-template-columns: repeat(auto-fit, minmax(156px, 1fr))">
      <div
        v-for="tile in tiles"
        :key="tile.id"
        class="group relative bg-slate-900 rounded-xl overflow-hidden border border-slate-700/60 aspect-video flex items-center justify-center cursor-pointer"
        @click="tile.hasVideo && call.setFullscreenTile(tile.id)"
      >
        <video
          v-src-object="tile.stream"
          autoplay
          playsinline
          :muted="tile.muted || call.fullscreenTileId === tile.id"
          class="w-full h-full object-cover"
          :class="{ hidden: !tile.hasVideo }"
        />

        <!-- 纯语音或关闭摄像头时展示彩色头像卡 -->
        <div
          v-if="!tile.hasVideo"
          class="flex flex-col items-center justify-center gap-2 p-3 text-center"
        >
          <div
            class="w-12 h-12 rounded-2xl text-white font-bold text-lg flex items-center justify-center shadow-lg ring-4 ring-emerald-500/20"
            :style="{ background: getAvatarColor(tile.name) }"
          >
            {{ getInitial(tile.name) }}
          </div>
          <span class="text-[11px] text-emerald-400 font-medium">语音连线中</span>
        </div>

        <span class="absolute left-2 bottom-2 text-[11px] bg-black/65 text-white px-2 py-0.5 rounded-md">
          {{ tile.label }}
        </span>

        <button
          v-if="tile.hasVideo"
          type="button"
          class="absolute right-2 top-2 w-7 h-7 rounded-lg bg-black/60 text-white opacity-0 group-hover:opacity-100 transition inline-flex items-center justify-center border-none"
          title="全屏放大"
          @click.stop="call.setFullscreenTile(tile.id)"
        >
          <Maximize2 class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    <!-- 全屏放大视图 -->
    <Teleport to="body">
      <div
        v-if="fullscreenTile"
        class="fixed inset-0 z-[110] bg-black/92 backdrop-blur-md flex flex-col items-center justify-center p-3 sm:p-6"
        @click.self="call.setFullscreenTile(null)"
      >
        <div class="w-full max-w-6xl flex items-center justify-between mb-3 text-white">
          <span class="text-sm font-semibold">{{ fullscreenTile.label }}</span>
          <button
            type="button"
            class="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs inline-flex items-center gap-1.5 border border-white/15"
            @click="call.setFullscreenTile(null)"
          >
            <Minimize2 class="w-4 h-4" />
            <span>退出放大 (Esc)</span>
          </button>
        </div>
        <video
          v-src-object="fullscreenTile.stream"
          autoplay
          playsinline
          :muted="fullscreenTile.muted"
          class="w-full max-w-6xl max-h-[82vh] rounded-2xl bg-black object-contain shadow-2xl"
        />
      </div>
    </Teleport>
  </section>
</template>
