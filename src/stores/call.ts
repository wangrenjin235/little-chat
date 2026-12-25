import { defineStore } from "pinia";
import { ref, shallowRef } from "vue";
import type { CallMode, SignalRow } from "../../shared/protocol";
import { ChitRTC, type ReceivedP2PFile } from "../services/webrtc";

export interface CallInitCallbacks {
  sendSignal: (toPeer: string, signalType: string, payload: unknown) => Promise<void>;
  getSelfPeerId: () => string;
  getPeerName: (peerId: string) => string;
  getIceServers: () => RTCIceServer[];
  onFileReceived: (file: ReceivedP2PFile) => void;
  onToast: (msg: string) => void;
  onActivity: () => void;
}

export const useCallStore = defineStore("call", () => {
  const inCall = ref(false);
  const callMode = ref<CallMode | null>(null);
  const audioMuted = ref(false);
  const videoMuted = ref(false);
  const facingMode = ref<"user" | "environment">("user");
  const localStream = shallowRef<MediaStream | null>(null);
  const remoteStreams = shallowRef<Record<string, MediaStream>>({});
  const fullscreenTileId = ref<string | null>(null);
  const transferProgress = ref("");
  const activeTransferId = ref<string | null>(null);
  const streamVersion = ref(0);

  let rtc: ChitRTC | null = null;
  let onToastCb: ((msg: string) => void) | null = null;
  let onActivityCb: (() => void) | null = null;

  function initForRoom(cbs: CallInitCallbacks) {
    onToastCb = cbs.onToast;
    onActivityCb = cbs.onActivity;

    rtc = new ChitRTC({
      sendSignal: cbs.sendSignal,
      getSelfPeerId: cbs.getSelfPeerId,
      getPeerName: cbs.getPeerName,
      getIceServers: cbs.getIceServers,
      onLocalStream: (stream, mode) => {
        localStream.value = stream;
        callMode.value = mode;
        videoMuted.value = rtc?.videoMuted ?? mode === "audio";
        streamVersion.value++;
      },
      onRemoteStream: (peerId, stream) => {
        remoteStreams.value = { ...remoteStreams.value, [peerId]: stream };
        streamVersion.value++;
      },
      onRemoteLeave: (peerId) => {
        const next = { ...remoteStreams.value };
        delete next[peerId];
        remoteStreams.value = next;
        if (fullscreenTileId.value === peerId) {
          fullscreenTileId.value = null;
        }
      },
      onCallStateChange: (active, mode) => {
        inCall.value = active;
        callMode.value = mode;
        if (!active) {
          localStream.value = null;
          remoteStreams.value = {};
          fullscreenTileId.value = null;
          audioMuted.value = false;
          videoMuted.value = false;
        } else if (mode === "screen") {
          videoMuted.value = false;
        }
        onActivityCb?.();
      },
      onTrackStateChange: () => {
        streamVersion.value++;
      },
      onFileProgress: (msg, txId) => {
        transferProgress.value = msg;
        activeTransferId.value = msg ? (txId ?? activeTransferId.value) : null;
      },
      onFileReceived: cbs.onFileReceived,
      onToast: cbs.onToast,
    });
  }

  async function startCall(mode: CallMode) {
    if (!rtc) return;
    try {
      await rtc.startCall(mode);
      audioMuted.value = rtc.audioMuted;
      videoMuted.value = rtc.videoMuted;
      facingMode.value = rtc.facingMode;
      onActivityCb?.();
    } catch (err) {
      onToastCb?.((err as Error)?.message || "无法启动媒体设备，请检查浏览器权限");
    }
  }

  async function switchToScreen() {
    if (!rtc) return;
    try {
      await rtc.switchToScreen();
      videoMuted.value = rtc.videoMuted;
      onActivityCb?.();
    } catch (err) {
      onToastCb?.((err as Error)?.message || "无法启动屏幕共享");
    }
  }

  async function switchCamera() {
    if (!rtc) return;
    try {
      facingMode.value = await rtc.switchCameraFacingMode();
      onToastCb?.(facingMode.value === "environment" ? "已切换至后置摄像头" : "已切换至前置摄像头");
    } catch (err) {
      onToastCb?.((err as Error)?.message || "切换摄像头失败");
    }
  }

  function toggleMute() {
    if (!rtc) return;
    audioMuted.value = rtc.toggleMuteAudio();
  }

  function toggleCamera() {
    if (!rtc) return;
    videoMuted.value = rtc.toggleCamera();
  }

  async function hangup() {
    if (!rtc) return;
    await rtc.hangup();
  }

  function setFullscreenTile(tileId: string | null) {
    fullscreenTileId.value = tileId;
  }

  async function sendFileP2P(file: File, targetPeerIds: string[]) {
    if (!rtc) throw new Error("尚未初始化实时通道");
    return rtc.sendFileP2P(file, targetPeerIds);
  }

  function cancelFileTransfer() {
    if (!rtc || !activeTransferId.value) return;
    rtc.cancelFileTransfer(activeTransferId.value);
  }

  async function handleIncomingSignal(sig: SignalRow, decryptedPayload?: Record<string, unknown>) {
    if (!rtc) return;
    await rtc.handleSignal(sig, decryptedPayload);
  }

  function revokeObjectUrls() {
    rtc?.revokeAllObjectUrls();
  }

  async function teardown() {
    if (rtc) {
      await rtc.hangup();
      rtc.revokeAllObjectUrls();
      rtc = null;
    }
    inCall.value = false;
    callMode.value = null;
    audioMuted.value = false;
    videoMuted.value = false;
    localStream.value = null;
    remoteStreams.value = {};
    fullscreenTileId.value = null;
    transferProgress.value = "";
    activeTransferId.value = null;
  }

  return {
    inCall,
    callMode,
    audioMuted,
    videoMuted,
    facingMode,
    localStream,
    remoteStreams,
    fullscreenTileId,
    transferProgress,
    activeTransferId,
    streamVersion,
    initForRoom,
    startCall,
    switchToScreen,
    switchCamera,
    toggleMute,
    toggleCamera,
    hangup,
    setFullscreenTile,
    sendFileP2P,
    cancelFileTransfer,
    handleIncomingSignal,
    revokeObjectUrls,
    teardown,
  };
});
