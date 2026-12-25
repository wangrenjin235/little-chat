import type { CallMode, SignalRow } from "../../shared/protocol";

export interface ReceivedP2PFile {
  senderId: string;
  senderName: string;
  name: string;
  size: number;
  mime: string;
  url: string;
}

export interface ChitRTCOptions {
  sendSignal: (toPeer: string, signalType: string, payload: unknown) => Promise<void>;
  getSelfPeerId: () => string;
  getPeerName: (peerId: string) => string;
  getIceServers?: () => RTCIceServer[];
  onRemoteStream?: (peerId: string, stream: MediaStream) => void;
  onRemoteLeave?: (peerId: string) => void;
  onLocalStream?: (stream: MediaStream, mode: CallMode) => void;
  onCallStateChange?: (active: boolean, mode: CallMode | null) => void;
  onTrackStateChange?: () => void;
  onFileProgress?: (msg: string, transferId?: string | null) => void;
  onFileReceived?: (file: ReceivedP2PFile) => void;
  onToast?: (msg: string) => void;
  iceRestartDelayMs?: number;
  p2pHandshakeTimeoutMs?: number;
}

interface FilePeerEntry {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  timeoutId?: ReturnType<typeof setTimeout>;
  cancelled: boolean;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.miwifi.com:3478" },
  { urls: "stun:stun.l.google.com:19302" },
];

export class ChitRTC {
  private sendSignal: ChitRTCOptions["sendSignal"];
  private getSelfPeerId: ChitRTCOptions["getSelfPeerId"];
  private getPeerName: ChitRTCOptions["getPeerName"];
  private getIceServersFn?: () => RTCIceServer[];
  private onRemoteStream?: ChitRTCOptions["onRemoteStream"];
  private onRemoteLeave?: ChitRTCOptions["onRemoteLeave"];
  private onLocalStream?: ChitRTCOptions["onLocalStream"];
  private onCallStateChange?: ChitRTCOptions["onCallStateChange"];
  private onTrackStateChange?: ChitRTCOptions["onTrackStateChange"];
  private onFileProgress?: ChitRTCOptions["onFileProgress"];
  private onFileReceived?: ChitRTCOptions["onFileReceived"];
  private onToast?: ChitRTCOptions["onToast"];
  private iceRestartDelayMs: number;
  private p2pHandshakeTimeoutMs: number;

  localStream: MediaStream | null = null;
  inCall = false;
  callMode: CallMode | null = null;
  audioMuted = false;
  videoMuted = false;
  facingMode: "user" | "environment" = "user";

  private callPeers = new Map<string, RTCPeerConnection>();
  private filePeers = new Map<string, FilePeerEntry>();
  private pendingCallIce = new Map<string, RTCIceCandidateInit[]>();
  private pendingFileIce = new Map<string, RTCIceCandidateInit[]>();
  private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private objectUrls = new Set<string>();

  constructor(opts: ChitRTCOptions) {
    this.sendSignal = opts.sendSignal;
    this.getSelfPeerId = opts.getSelfPeerId;
    this.getPeerName = opts.getPeerName;
    this.getIceServersFn = opts.getIceServers;
    this.onRemoteStream = opts.onRemoteStream;
    this.onRemoteLeave = opts.onRemoteLeave;
    this.onLocalStream = opts.onLocalStream;
    this.onCallStateChange = opts.onCallStateChange;
    this.onTrackStateChange = opts.onTrackStateChange;
    this.onFileProgress = opts.onFileProgress;
    this.onFileReceived = opts.onFileReceived;
    this.onToast = opts.onToast;
    this.iceRestartDelayMs = opts.iceRestartDelayMs ?? 4_000;
    this.p2pHandshakeTimeoutMs = opts.p2pHandshakeTimeoutMs ?? 20_000;
  }

  getCallPeerForTest(peerId: string): RTCPeerConnection | undefined {
    return this.callPeers.get(peerId);
  }

  getFilePeerForTest(key: string): FilePeerEntry | undefined {
    return this.filePeers.get(key);
  }

  getActiveFilePeerCountForTest(): number {
    return this.filePeers.size;
  }

  getIceServers(): RTCIceServer[] {
    if (this.getIceServersFn) {
      const custom = this.getIceServersFn();
      if (Array.isArray(custom) && custom.length > 0) {
        return [...custom, ...DEFAULT_ICE_SERVERS];
      }
    }
    return DEFAULT_ICE_SERVERS;
  }

  // ==================== 音视频 & 屏幕共享 ====================
  async startCall(mode: CallMode = "video"): Promise<void> {
    if (!navigator.mediaDevices) {
      throw new Error("当前浏览器环境不支持音视频设备（需 HTTPS）");
    }

    if (this.inCall && mode === "screen") {
      await this.switchToScreen();
      return;
    }

    let stream: MediaStream;
    if (mode === "screen") {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        mic.getAudioTracks().forEach((t) => stream.addTrack(t));
      } catch {
        // 没有麦克风时允许纯投屏
      }
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (this.inCall) void this.hangup();
        };
      }
    } else if (mode === "video") {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: this.facingMode },
        audio: true,
      });
    } else {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }

    this.localStream = stream;
    this.inCall = true;
    this.callMode = mode;
    this.audioMuted = false;
    this.videoMuted = mode === "audio";

    this.onLocalStream?.(stream, mode);
    this.onCallStateChange?.(true, mode);

    await this.sendSignal("*", "call-join", { mode });
  }

  private findSendableVideoSender(pc: RTCPeerConnection): RTCRtpSender | null {
    const activeSender = pc.getSenders().find((s) => s.track && s.track.kind === "video");
    if (activeSender) return activeSender;
    if (typeof pc.getTransceivers === "function") {
      const tr = pc
        .getTransceivers()
        .find(
          (t) =>
            t.sender &&
            t.receiver?.track?.kind === "video" &&
            (t.direction === "sendrecv" || t.direction === "sendonly")
        );
      if (tr) return tr.sender;
    }
    return null;
  }

  private async renegotiatePeer(remotePeerId: string, pc: RTCPeerConnection): Promise<void> {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.sendSignal(remotePeerId, "call-offer", { sdp: offer });
  }

  async switchToScreen(): Promise<void> {
    if (!this.inCall) return this.startCall("screen");
    const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const newTrack = screenStream.getVideoTracks()[0];
    if (!newTrack || !this.localStream) return;

    const oldVideoTracks = this.localStream.getVideoTracks();
    oldVideoTracks.forEach((t) => {
      t.onended = null;
      t.stop();
      this.localStream?.removeTrack(t);
    });
    this.localStream.addTrack(newTrack);

    for (const [remotePeerId, pc] of this.callPeers.entries()) {
      const sender = this.findSendableVideoSender(pc);
      if (sender) {
        await sender.replaceTrack(newTrack);
      } else {
        pc.addTrack(newTrack, this.localStream);
        await this.renegotiatePeer(remotePeerId, pc);
      }
    }

    this.callMode = "screen";
    this.videoMuted = false;
    this.onLocalStream?.(this.localStream, "screen");
    this.onCallStateChange?.(true, "screen");

    newTrack.onended = () => {
      if (!this.inCall || !this.localStream) return;
      if (!this.localStream.getVideoTracks().includes(newTrack)) return;

      this.localStream.removeTrack(newTrack);
      for (const pc of this.callPeers.values()) {
        const sender = pc.getSenders().find((s) => s.track === newTrack);
        if (sender) {
          sender.replaceTrack(null).catch(() => {});
        }
      }
      this.callMode = "audio";
      this.videoMuted = true;
      this.onLocalStream?.(this.localStream, "audio");
      this.onCallStateChange?.(true, "audio");
      this.onToast?.("已停止屏幕共享");
    };
  }

  async switchCameraFacingMode(): Promise<"user" | "environment"> {
    if (!this.inCall || !this.localStream || this.callMode !== "video") {
      throw new Error("仅视频通话中支持切换前后摄像头");
    }
    const nextMode: "user" | "environment" =
      this.facingMode === "user" ? "environment" : "user";

    const camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: nextMode },
      audio: false,
    });
    const newTrack = camStream.getVideoTracks()[0];
    if (!newTrack) {
      throw new Error("未能获取到摄像头画面");
    }

    const oldVideoTracks = this.localStream.getVideoTracks();
    oldVideoTracks.forEach((t) => {
      t.onended = null;
      t.stop();
      this.localStream?.removeTrack(t);
    });
    newTrack.enabled = !this.videoMuted;
    this.localStream.addTrack(newTrack);

    for (const [remotePeerId, pc] of this.callPeers.entries()) {
      const sender = this.findSendableVideoSender(pc);
      if (sender) {
        await sender.replaceTrack(newTrack);
      } else {
        pc.addTrack(newTrack, this.localStream);
        await this.renegotiatePeer(remotePeerId, pc);
      }
    }

    this.facingMode = nextMode;
    this.onLocalStream?.(this.localStream, "video");
    return nextMode;
  }

  toggleMuteAudio(): boolean {
    if (!this.localStream) return false;
    this.audioMuted = !this.audioMuted;
    this.localStream.getAudioTracks().forEach((t) => {
      t.enabled = !this.audioMuted;
    });
    return this.audioMuted;
  }

  toggleCamera(): boolean {
    if (!this.localStream) return false;
    const tracks = this.localStream.getVideoTracks();
    if (!tracks.length) {
      this.onToast?.("当前为纯语音通话，没有启用摄像头");
      return true;
    }
    this.videoMuted = !this.videoMuted;
    tracks.forEach((t) => {
      t.enabled = !this.videoMuted;
    });
    return this.videoMuted;
  }

  async hangup(): Promise<void> {
    if (!this.inCall) return;
    this.inCall = false;
    this.callMode = null;

    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.reconnectTimers.clear();
    this.pendingCallIce.clear();

    for (const [peerId, pc] of this.callPeers.entries()) {
      pc.close();
      this.onRemoteLeave?.(peerId);
    }
    this.callPeers.clear();

    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      this.localStream = null;
    }

    this.onCallStateChange?.(false, null);
    try {
      await this.sendSignal("*", "call-leave", {});
    } catch {
      // 忽略离开时的网络异常
    }
  }

  createCallPC(remotePeerId: string): RTCPeerConnection {
    const existing = this.callPeers.get(remotePeerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({ iceServers: this.getIceServers() });
    this.callPeers.set(remotePeerId, pc);

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => pc.addTrack(track, this.localStream!));
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal(remotePeerId, "call-ice", { candidate: e.candidate }).catch(() => {});
      }
    };

    pc.ontrack = (e) => {
      const stream = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
      if (e.track) {
        e.track.onmute = () => this.onTrackStateChange?.();
        e.track.onunmute = () => this.onTrackStateChange?.();
        e.track.onended = () => this.onTrackStateChange?.();
      }
      this.onRemoteStream?.(remotePeerId, stream);
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "disconnected") {
        if (this.reconnectTimers.has(remotePeerId)) return;
        const timer = setTimeout(() => {
          this.reconnectTimers.delete(remotePeerId);
          if (!this.inCall || this.callPeers.get(remotePeerId) !== pc) return;
          if (pc.iceConnectionState === "disconnected") {
            pc.restartIce?.();
            this.renegotiatePeer(remotePeerId, pc).catch(() => {});
          }
        }, this.iceRestartDelayMs);
        this.reconnectTimers.set(remotePeerId, timer);
      } else if (
        pc.iceConnectionState === "connected" ||
        pc.iceConnectionState === "completed"
      ) {
        const timer = this.reconnectTimers.get(remotePeerId);
        if (timer) {
          clearTimeout(timer);
          this.reconnectTimers.delete(remotePeerId);
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        const timer = this.reconnectTimers.get(remotePeerId);
        if (timer) {
          clearTimeout(timer);
          this.reconnectTimers.delete(remotePeerId);
        }
        this.pendingCallIce.delete(remotePeerId);
        this.callPeers.delete(remotePeerId);
        this.onRemoteLeave?.(remotePeerId);
      }
    };

    return pc;
  }

  private async flushCallIce(remotePeerId: string, pc: RTCPeerConnection): Promise<void> {
    const queued = this.pendingCallIce.get(remotePeerId);
    if (!queued || queued.length === 0) return;
    this.pendingCallIce.delete(remotePeerId);
    for (const candidate of queued) {
      await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
    }
  }

  private async flushFileIce(key: string, pc: RTCPeerConnection): Promise<void> {
    const queued = this.pendingFileIce.get(key);
    if (!queued || queued.length === 0) return;
    this.pendingFileIce.delete(key);
    for (const candidate of queued) {
      await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
    }
  }

  // ==================== P2P 大文件直传 ====================
  async sendFileP2P(file: File, targetPeerIds: string[]): Promise<string> {
    if (!targetPeerIds || targetPeerIds.length === 0) {
      throw new Error("当前房间没有其他在线成员，无法进行 P2P 大文件直传");
    }

    const transferId = `f_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const meta = {
      transferId,
      name: file.name,
      size: file.size,
      mime: file.type || "application/octet-stream",
    };

    this.onFileProgress?.(`正在与 ${targetPeerIds.length} 位在线成员建立 P2P 传输通道...`, transferId);

    for (const remotePeerId of targetPeerIds) {
      const key = `${remotePeerId}:${transferId}`;
      const pc = new RTCPeerConnection({ iceServers: this.getIceServers() });
      const dc = pc.createDataChannel("file-transfer");
      dc.binaryType = "arraybuffer";

      const entry: FilePeerEntry = { pc, dc, cancelled: false };
      entry.timeoutId = setTimeout(() => {
        if (entry.cancelled || dc.readyState === "open") return;
        this.cleanupFilePeer(key);
        if (this.filePeers.size === 0) {
          this.onFileProgress?.("", null);
        }
        this.onToast?.(`P2P 通道握手超时（${this.getPeerName(remotePeerId)}），严格内网请在设置中配置 TURN`);
      }, this.p2pHandshakeTimeoutMs);

      this.filePeers.set(key, entry);

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          this.sendSignal(remotePeerId, "file-ice", { transferId, candidate: e.candidate }).catch(() => {});
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          if (!entry.cancelled) {
            this.cleanupFilePeer(key);
            if (this.filePeers.size === 0) this.onFileProgress?.("", null);
          }
        }
      };

      dc.onopen = async () => {
        if (entry.timeoutId) {
          clearTimeout(entry.timeoutId);
          entry.timeoutId = undefined;
        }
        try {
          dc.send(JSON.stringify({ kind: "meta", ...meta }));
          const chunkSize = 16 * 1024;
          let offset = 0;

          while (offset < file.size) {
            if (entry.cancelled || dc.readyState !== "open") return;
            if (dc.bufferedAmount > 512 * 1024) {
              await new Promise((r) => setTimeout(r, 30));
              continue;
            }
            const slice = file.slice(offset, offset + chunkSize);
            const buf = await slice.arrayBuffer();
            if (entry.cancelled) return;
            dc.send(buf);
            offset += buf.byteLength;
            const pct = Math.min(100, Math.round((offset / file.size) * 100));
            this.onFileProgress?.(
              `P2P 发送中 (${this.getPeerName(remotePeerId)}): ${file.name} ${pct}%`,
              transferId
            );
          }

          if (entry.cancelled) return;
          dc.send(JSON.stringify({ kind: "done", transferId }));
          this.onFileProgress?.("", null);
          this.onToast?.(`✓ 文件已通过 P2P 发送给 ${this.getPeerName(remotePeerId)}`);
          setTimeout(() => this.cleanupFilePeer(key), 1500);
        } catch (err) {
          this.cleanupFilePeer(key);
          this.onFileProgress?.("", null);
          this.onToast?.(`P2P 文件发送中断: ${(err as Error).message}`);
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await this.sendSignal(remotePeerId, "file-offer", { transferId, sdp: offer });
      } catch (err) {
        this.cleanupFilePeer(key);
        if (this.filePeers.size === 0) this.onFileProgress?.("", null);
        throw err;
      }
    }

    return transferId;
  }

  cancelFileTransfer(transferId: string): void {
    const suffix = `:${transferId}`;
    for (const [key, entry] of this.filePeers.entries()) {
      if (key.endsWith(suffix)) {
        entry.cancelled = true;
        this.cleanupFilePeer(key);
      }
    }
    this.onFileProgress?.("", null);
    this.onToast?.("已取消 P2P 文件传输");
  }

  private cleanupFilePeer(key: string): void {
    const entry = this.filePeers.get(key);
    if (!entry) return;
    if (entry.timeoutId) clearTimeout(entry.timeoutId);
    entry.cancelled = true;
    try {
      entry.dc?.close();
    } catch {
      // ignore
    }
    try {
      entry.pc.close();
    } catch {
      // ignore
    }
    this.filePeers.delete(key);
    this.pendingFileIce.delete(key);
  }

  revokeAllObjectUrls(): void {
    for (const url of this.objectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    this.objectUrls.clear();
  }

  // ==================== 统一处理收到的信令 ====================
  async handleSignal(sig: SignalRow, decryptedPayload?: Record<string, unknown>): Promise<void> {
    const fromPeer = sig.from_peer;
    let data: Record<string, unknown> = {};
    if (decryptedPayload) {
      data = decryptedPayload;
    } else {
      try {
        data = typeof sig.payload === "string" ? (JSON.parse(sig.payload) as Record<string, unknown>) : {};
      } catch {
        return;
      }
    }

    switch (sig.signal_type) {
      case "call-join": {
        if (!this.inCall) {
          this.onToast?.(`📞 ${this.getPeerName(fromPeer)} 发起了通话，点击加入即可连线`);
          return;
        }
        const pc = this.createCallPC(fromPeer);
        await this.renegotiatePeer(fromPeer, pc);
        break;
      }

      case "call-offer": {
        if (!this.inCall || !data.sdp) return;
        const pc = this.createCallPC(fromPeer);
        if (pc.signalingState === "have-remote-offer") {
          return;
        }
        if (pc.signalingState === "have-local-offer") {
          const polite = String(this.getSelfPeerId() || "") < String(fromPeer);
          if (!polite) return;
          await pc.setLocalDescription({ type: "rollback" });
        }
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp as RTCSessionDescriptionInit));
        await this.flushCallIce(fromPeer, pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await this.sendSignal(fromPeer, "call-answer", { sdp: answer });
        break;
      }

      case "call-answer": {
        const pc = this.callPeers.get(fromPeer);
        if (pc && data.sdp && (!pc.signalingState || pc.signalingState === "have-local-offer")) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp as RTCSessionDescriptionInit));
          await this.flushCallIce(fromPeer, pc);
        }
        break;
      }

      case "call-ice": {
        const candidate = data.candidate as RTCIceCandidateInit | undefined;
        if (!candidate) return;
        const pc = this.callPeers.get(fromPeer);
        if (!pc || !pc.remoteDescription) {
          const list = this.pendingCallIce.get(fromPeer) || [];
          list.push(candidate);
          this.pendingCallIce.set(fromPeer, list);
          return;
        }
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
        break;
      }

      case "call-leave": {
        const timer = this.reconnectTimers.get(fromPeer);
        if (timer) {
          clearTimeout(timer);
          this.reconnectTimers.delete(fromPeer);
        }
        this.pendingCallIce.delete(fromPeer);
        const pc = this.callPeers.get(fromPeer);
        if (pc) {
          pc.close();
          this.callPeers.delete(fromPeer);
          this.onRemoteLeave?.(fromPeer);
        }
        break;
      }

      case "file-offer": {
        const transferId = String(data.transferId || "");
        const sdp = data.sdp as RTCSessionDescriptionInit | undefined;
        if (!transferId || !sdp) return;
        const key = `${fromPeer}:${transferId}`;
        const pc = new RTCPeerConnection({ iceServers: this.getIceServers() });
        let completed = false;
        const entry: FilePeerEntry = { pc, dc: null, cancelled: false };
        entry.timeoutId = setTimeout(() => {
          if (entry.cancelled || completed || entry.dc?.readyState === "open") return;
          this.cleanupFilePeer(key);
          if (this.filePeers.size === 0) this.onFileProgress?.("", null);
          this.onToast?.(`接收 P2P 文件握手超时（${this.getPeerName(fromPeer)}）`);
        }, this.p2pHandshakeTimeoutMs);
        this.filePeers.set(key, entry);

        pc.onicecandidate = (e) => {
          if (e.candidate) {
            this.sendSignal(fromPeer, "file-ice", { transferId, candidate: e.candidate }).catch(() => {});
          }
        };

        pc.onconnectionstatechange = () => {
          if ((pc.connectionState === "failed" || pc.connectionState === "closed") && !completed && !entry.cancelled) {
            this.cleanupFilePeer(key);
            if (this.filePeers.size === 0) this.onFileProgress?.("", null);
          }
        };

        pc.ondatachannel = (ev) => {
          const dc = ev.channel;
          entry.dc = dc;
          if (entry.timeoutId) {
            clearTimeout(entry.timeoutId);
            entry.timeoutId = undefined;
          }
          dc.binaryType = "arraybuffer";
          let state: {
            meta: { name: string; size: number; mime: string };
            chunks: BlobPart[];
            received: number;
          } | null = null;

          dc.onclose = () => {
            if (!completed && !entry.cancelled) {
              this.cleanupFilePeer(key);
              if (this.filePeers.size === 0) this.onFileProgress?.("", null);
            }
          };

          dc.onmessage = (msgEv) => {
            if (typeof msgEv.data === "string") {
              const ctrl = JSON.parse(msgEv.data) as {
                kind: string;
                name?: string;
                size?: number;
                mime?: string;
              };
              if (ctrl.kind === "meta") {
                state = {
                  meta: {
                    name: ctrl.name || "file",
                    size: ctrl.size || 0,
                    mime: ctrl.mime || "application/octet-stream",
                  },
                  chunks: [],
                  received: 0,
                };
                this.onFileProgress?.(`正在接收 P2P 文件: ${state.meta.name} 0%`, transferId);
              } else if (ctrl.kind === "done" && state) {
                completed = true;
                const blob = new Blob(state.chunks, { type: state.meta.mime });
                const url = URL.createObjectURL(blob);
                this.objectUrls.add(url);
                this.onFileProgress?.("", null);
                this.onFileReceived?.({
                  senderId: fromPeer,
                  senderName: this.getPeerName(fromPeer),
                  name: state.meta.name,
                  size: state.meta.size,
                  mime: state.meta.mime,
                  url,
                });
                setTimeout(() => this.cleanupFilePeer(key), 1000);
              }
            } else if (state) {
              const buf = msgEv.data as ArrayBuffer;
              state.chunks.push(buf);
              state.received += buf.byteLength;
              const pct =
                state.meta.size > 0
                  ? Math.min(100, Math.round((state.received / state.meta.size) * 100))
                  : 100;
              this.onFileProgress?.(`正在接收 P2P 文件: ${state.meta.name} ${pct}%`, transferId);
            }
          };
        };

        try {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          await this.flushFileIce(key, pc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await this.sendSignal(fromPeer, "file-answer", { transferId, sdp: answer });
        } catch {
          this.cleanupFilePeer(key);
          if (this.filePeers.size === 0) this.onFileProgress?.("", null);
        }
        break;
      }

      case "file-answer": {
        const transferId = String(data.transferId || "");
        const key = `${fromPeer}:${transferId}`;
        const entry = this.filePeers.get(key);
        if (entry && data.sdp && (!entry.pc.signalingState || entry.pc.signalingState === "have-local-offer")) {
          await entry.pc.setRemoteDescription(
            new RTCSessionDescription(data.sdp as RTCSessionDescriptionInit)
          );
          await this.flushFileIce(key, entry.pc);
        }
        break;
      }

      case "file-ice": {
        const transferId = String(data.transferId || "");
        const candidate = data.candidate as RTCIceCandidateInit | undefined;
        if (!transferId || !candidate) return;
        const key = `${fromPeer}:${transferId}`;
        const entry = this.filePeers.get(key);
        if (!entry || !entry.pc.remoteDescription) {
          const list = this.pendingFileIce.get(key) || [];
          list.push(candidate);
          this.pendingFileIce.set(key, list);
          return;
        }
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
        break;
      }
    }
  }
}
