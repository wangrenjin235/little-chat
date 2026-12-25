<script setup lang="ts">
import {
  ArrowLeft,
  Globe,
  Link2,
  Lock,
  Mic,
  MonitorUp,
  Settings,
  Users,
  Video,
  Volume2,
  VolumeX,
} from "lucide-vue-next";
import { useCallStore } from "../stores/call";
import { useRoomStore } from "../stores/room";
import { useSettingsStore } from "../stores/settings";

const emit = defineEmits<{
  openInvite: [];
  openSettings: [];
  togglePeers: [];
}>();

const room = useRoomStore();
const call = useCallStore();
const settings = useSettingsStore();

function toggleSound() {
  const on = settings.toggleSound();
  room.notifyToast(on ? "已开启消息提示音" : "已关闭消息提示音");
}
</script>

<template>
  <header
    class="h-14 sm:h-[58px] px-2.5 sm:px-4 flex items-center justify-between gap-2 bg-[var(--bg-elev)] border-b border-[var(--border)] shrink-0 z-20"
  >
    <div class="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
      <button
        type="button"
        class="lc-btn-ghost w-9 sm:w-auto sm:px-2.5 h-9 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0"
        title="离开房间"
        aria-label="离开房间"
        @click="room.leaveRoom()"
      >
        <ArrowLeft class="w-4 h-4" />
        <span class="hidden md:inline">退出</span>
      </button>

      <div
        class="min-w-0 cursor-pointer select-none"
        title="点击查看房间邀请信息与二维码"
        @click="emit('openInvite')"
      >
        <div class="flex items-center gap-1.5">
          <Lock v-if="room.isPrivate" class="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <Globe v-else class="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <h2 class="m-0 text-[15px] font-bold truncate max-w-[42vw] sm:max-w-[260px]">
            {{ room.roomId }}
          </h2>
          <span
            class="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0"
            :class="
              room.connected
                ? 'bg-[var(--green-soft)] text-[var(--green)]'
                : 'bg-[var(--danger-soft)] text-[var(--danger)]'
            "
          >
            <span class="w-1.5 h-1.5 rounded-full bg-current" />
            <span class="hidden md:inline">{{ room.connected ? "已连接" : "重连中" }}</span>
          </span>
        </div>
        <div class="text-[11px] text-[var(--text-muted)] truncate">
          {{ room.isPrivate ? "端到端加密" : "公开房间" }} · {{ room.peers.length || 1 }} 人在线 · {{ room.ttlHours }}h 焚毁
        </div>
      </div>
    </div>

    <div class="flex items-center gap-1.5 shrink-0">
      <button
        type="button"
        class="h-9 px-2.5 sm:px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 bg-[var(--primary-soft)] border border-[var(--border-strong)] text-[var(--primary)]"
        title="邀请好友与扫码"
        @click="emit('openInvite')"
      >
        <Link2 class="w-3.5 h-3.5" />
        <span class="hidden sm:inline">邀请</span>
      </button>

      <!-- 桌面端外显音视频与投屏按钮 -->
      <button
        type="button"
        class="hidden md:inline-flex h-9 px-2.5 rounded-xl text-xs font-medium items-center gap-1.5 transition"
        :class="
          call.inCall && call.callMode === 'audio'
            ? 'bg-[var(--primary)] text-white border border-[var(--primary)]'
            : 'lc-btn-ghost'
        "
        title="语音通话"
        @click="call.startCall('audio')"
      >
        <Mic class="w-3.5 h-3.5" />
        <span>语音</span>
      </button>

      <button
        type="button"
        class="hidden md:inline-flex h-9 px-2.5 rounded-xl text-xs font-medium items-center gap-1.5 transition"
        :class="
          call.inCall && call.callMode === 'video'
            ? 'bg-[var(--primary)] text-white border border-[var(--primary)]'
            : 'lc-btn-ghost'
        "
        title="视频通话"
        @click="call.startCall('video')"
      >
        <Video class="w-3.5 h-3.5" />
        <span>视频</span>
      </button>

      <button
        type="button"
        class="hidden md:inline-flex h-9 px-2.5 rounded-xl text-xs font-medium items-center gap-1.5 transition"
        :class="
          call.inCall && call.callMode === 'screen'
            ? 'bg-[var(--primary)] text-white border border-[var(--primary)]'
            : 'lc-btn-ghost'
        "
        title="共享屏幕"
        @click="call.startCall('screen')"
      >
        <MonitorUp class="w-3.5 h-3.5" />
        <span>投屏</span>
      </button>

      <button
        type="button"
        class="lc-btn-ghost h-9 px-2.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5"
        title="在线成员"
        @click="emit('togglePeers')"
      >
        <Users class="w-3.5 h-3.5" />
        <span>{{ room.peers.length || 1 }}</span>
      </button>

      <button
        type="button"
        class="hidden md:inline-flex lc-btn-ghost w-9 h-9 rounded-xl items-center justify-center"
        title="开关新消息提示音"
        @click="toggleSound"
      >
        <Volume2 v-if="settings.soundOn" class="w-4 h-4" />
        <VolumeX v-else class="w-4 h-4 text-[var(--text-dim)]" />
      </button>

      <button
        type="button"
        class="lc-btn-ghost w-9 h-9 rounded-xl inline-flex items-center justify-center"
        title="房间设置"
        aria-label="房间设置"
        @click="emit('openSettings')"
      >
        <Settings class="w-4 h-4" />
      </button>
    </div>
  </header>
</template>
