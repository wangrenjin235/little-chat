/**
 * WebRTC 实时通信模块（通过自建 Cloudflare Pages /api/signal 交换信令）
 * 支持：
 * 1) 多人实时语音通话、视频通话、屏幕共享
 * 2) P2P 大文件分片直传（RTCDataChannel）
 */
window.ChitRTC = class ChitRTC {
  constructor(opts) {
    this.sendSignal = opts.sendSignal;       // (toPeer, signalType, payload) => Promise
    this.getSelfPeerId = opts.getSelfPeerId;
    this.getPeerName = opts.getPeerName;
    this.onRemoteStream = opts.onRemoteStream;
    this.onRemoteLeave = opts.onRemoteLeave;
    this.onLocalStream = opts.onLocalStream;
    this.onCallStateChange = opts.onCallStateChange;
    this.onFileProgress = opts.onFileProgress;
    this.onFileReceived = opts.onFileReceived;
    this.onToast = opts.onToast;

    this.localStream = null;
    this.inCall = false;
    this.callMode = null; // 'audio' | 'video' | 'screen'
    this.audioMuted = false;
    this.videoMuted = false;

    this.callPeers = new Map(); // remotePeerId -> RTCPeerConnection
    this.filePeers = new Map(); // remotePeerId -> { pc, dc }
    this.incomingFiles = new Map(); // transferId -> { meta, chunks, received }
  }

  getIceServers() {
    const defaults = [
      { urls: "stun:stun.cloudflare.com:3478" },
      { urls: "stun:stun.miwifi.com:3478" },
      { urls: "stun:stun.l.google.com:19302" },
    ];
    try {
      const raw = localStorage.getItem("chitchat-ice-servers");
      if (raw && raw.trim()) {
        const custom = JSON.parse(raw);
        if (Array.isArray(custom) && custom.length > 0) {
          return [...custom, ...defaults];
        }
      }
    } catch {
      // 忽略无效自定义配置
    }
    return defaults;
  }

  // ==================== 音视频 & 屏幕共享 ====================
  async startCall(mode = "video") {
    if (!navigator.mediaDevices) {
      throw new Error("当前浏览器环境不支持音视频设备（需 HTTPS）");
    }

    // 如果已在通话中，按需切换屏幕或视频
    if (this.inCall && mode === "screen") {
      await this.switchToScreen();
      return;
    }

    let stream;
    if (mode === "screen") {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      // 同时尝试附加麦克风
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        mic.getAudioTracks().forEach((t) => stream.addTrack(t));
      } catch {
        // 没有麦克风也允许纯投屏
      }
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (this.inCall) this.hangup();
        };
      }
    } else if (mode === "video") {
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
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

    // 广播通知房间内其他成员加入通话
    await this.sendSignal("*", "call-join", { mode });
  }

  findSendableVideoSender(pc) {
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

  async renegotiatePeer(remotePeerId, pc) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.sendSignal(remotePeerId, "call-offer", { sdp: offer });
  }

  async switchToScreen() {
    if (!this.inCall) return this.startCall("screen");
    const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const newTrack = screenStream.getVideoTracks()[0];
    if (!newTrack) return;

    // 替换本地流与所有已建立连接中的视频轨
    const oldVideoTracks = this.localStream ? this.localStream.getVideoTracks() : [];
    oldVideoTracks.forEach((t) => {
      t.onended = null;
      t.stop();
      this.localStream.removeTrack(t);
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

  toggleMuteAudio() {
    if (!this.localStream) return false;
    this.audioMuted = !this.audioMuted;
    this.localStream.getAudioTracks().forEach((t) => {
      t.enabled = !this.audioMuted;
    });
    return this.audioMuted;
  }

  toggleCamera() {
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

  async hangup() {
    if (!this.inCall) return;
    this.inCall = false;
    this.callMode = null;

    for (const [peerId, pc] of this.callPeers.entries()) {
      pc.close();
      this.onRemoteLeave?.(peerId);
    }
    this.callPeers.clear();

    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }

    this.onCallStateChange?.(false, null);
    try {
      await this.sendSignal("*", "call-leave", {});
    } catch {
      // 忽略离开时的网络异常
    }
  }

  createCallPC(remotePeerId) {
    if (this.callPeers.has(remotePeerId)) {
      return this.callPeers.get(remotePeerId);
    }

    const pc = new RTCPeerConnection({ iceServers: this.getIceServers() });
    this.callPeers.set(remotePeerId, pc);

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => pc.addTrack(track, this.localStream));
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal(remotePeerId, "call-ice", { candidate: e.candidate }).catch(() => {});
      }
    };

    pc.ontrack = (e) => {
      const stream = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
      this.onRemoteStream?.(remotePeerId, stream);
    };

    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState)) {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          this.callPeers.delete(remotePeerId);
          this.onRemoteLeave?.(remotePeerId);
        }
      }
    };

    return pc;
  }

  // ==================== P2P 大文件直传 ====================
  async sendFileP2P(file, targetPeerIds) {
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

    this.onFileProgress?.(`正在与 ${targetPeerIds.length} 位在线成员建立 P2P 传输通道...`);

    for (const remotePeerId of targetPeerIds) {
      const pc = new RTCPeerConnection({ iceServers: this.getIceServers() });
      const dc = pc.createDataChannel("file-transfer");
      dc.binaryType = "arraybuffer";
      this.filePeers.set(`${remotePeerId}:${transferId}`, { pc, dc });

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          this.sendSignal(remotePeerId, "file-ice", { transferId, candidate: e.candidate }).catch(() => {});
        }
      };

      dc.onopen = async () => {
        try {
          dc.send(JSON.stringify({ kind: "meta", ...meta }));
          const chunkSize = 16 * 1024;
          let offset = 0;

          while (offset < file.size) {
            if (dc.bufferedAmount > 512 * 1024) {
              await new Promise((r) => setTimeout(r, 30));
              continue;
            }
            const slice = file.slice(offset, offset + chunkSize);
            const buf = await slice.arrayBuffer();
            dc.send(buf);
            offset += buf.byteLength;
            const pct = Math.min(100, Math.round((offset / file.size) * 100));
            this.onFileProgress?.(`P2P 发送中 (${this.getPeerName(remotePeerId)}): ${file.name} ${pct}%`);
          }

          dc.send(JSON.stringify({ kind: "done", transferId }));
          this.onFileProgress?.("");
          this.onToast?.(`✓ 文件已通过 P2P 发送给 ${this.getPeerName(remotePeerId)}`);
          setTimeout(() => {
            pc.close();
            this.filePeers.delete(`${remotePeerId}:${transferId}`);
          }, 1500);
        } catch (err) {
          this.onFileProgress?.("");
          this.onToast?.(`P2P 文件发送中断: ${err.message}`);
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this.sendSignal(remotePeerId, "file-offer", { transferId, sdp: offer });
    }
  }

  // ==================== 统一处理收到的信令 ====================
  async handleSignal(sig) {
    const fromPeer = sig.from_peer;
    let data = {};
    try {
      data = typeof sig.payload === "string" ? JSON.parse(sig.payload) : sig.payload;
    } catch {
      return;
    }

    switch (sig.signal_type) {
      case "call-join": {
        if (!this.inCall) {
          this.onToast?.(`📞 ${this.getPeerName(fromPeer)} 发起了通话，点顶部「语音/视频」即可加入`);
          return;
        }
        // 已在通话中的老成员主动向新加入成员发起 offer
        const pc = this.createCallPC(fromPeer);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await this.sendSignal(fromPeer, "call-offer", { sdp: offer });
        break;
      }

      case "call-offer": {
        if (!this.inCall) return;
        const pc = this.createCallPC(fromPeer);
        if (pc.signalingState && pc.signalingState !== "stable") {
          const polite = String(this.getSelfPeerId?.() || "") < String(fromPeer);
          if (!polite) return;
          await pc.setLocalDescription({ type: "rollback" });
        }
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await this.sendSignal(fromPeer, "call-answer", { sdp: answer });
        break;
      }

      case "call-answer": {
        const pc = this.callPeers.get(fromPeer);
        if (pc && data.sdp && (!pc.signalingState || pc.signalingState === "have-local-offer")) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        }
        break;
      }

      case "call-ice": {
        const pc = this.callPeers.get(fromPeer);
        if (pc && data.candidate) {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
        }
        break;
      }

      case "call-leave": {
        const pc = this.callPeers.get(fromPeer);
        if (pc) {
          pc.close();
          this.callPeers.delete(fromPeer);
          this.onRemoteLeave?.(fromPeer);
        }
        break;
      }

      case "file-offer": {
        const { transferId, sdp } = data;
        const pc = new RTCPeerConnection({ iceServers: this.getIceServers() });
        this.filePeers.set(`${fromPeer}:${transferId}`, { pc, dc: null });

        pc.onicecandidate = (e) => {
          if (e.candidate) {
            this.sendSignal(fromPeer, "file-ice", { transferId, candidate: e.candidate }).catch(() => {});
          }
        };

        pc.ondatachannel = (ev) => {
          const dc = ev.channel;
          dc.binaryType = "arraybuffer";
          let state = null;

          dc.onmessage = (msgEv) => {
            if (typeof msgEv.data === "string") {
              const ctrl = JSON.parse(msgEv.data);
              if (ctrl.kind === "meta") {
                state = { meta: ctrl, chunks: [], received: 0 };
                this.onFileProgress?.(`正在接收 P2P 文件: ${ctrl.name} 0%`);
              } else if (ctrl.kind === "done" && state) {
                const blob = new Blob(state.chunks, { type: state.meta.mime });
                const url = URL.createObjectURL(blob);
                this.onFileProgress?.("");
                this.onFileReceived?.({
                  senderId: fromPeer,
                  senderName: this.getPeerName(fromPeer),
                  name: state.meta.name,
                  size: state.meta.size,
                  mime: state.meta.mime,
                  url,
                });
                setTimeout(() => {
                  pc.close();
                  this.filePeers.delete(`${fromPeer}:${transferId}`);
                }, 1000);
              }
            } else if (state) {
              state.chunks.push(msgEv.data);
              state.received += msgEv.data.byteLength;
              const pct = Math.min(100, Math.round((state.received / state.meta.size) * 100));
              this.onFileProgress?.(`正在接收 P2P 文件: ${state.meta.name} ${pct}%`);
            }
          };
        };

        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await this.sendSignal(fromPeer, "file-answer", { transferId, sdp: answer });
        break;
      }

      case "file-answer": {
        const entry = this.filePeers.get(`${fromPeer}:${data.transferId}`);
        if (entry && data.sdp) {
          await entry.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        }
        break;
      }

      case "file-ice": {
        const entry = this.filePeers.get(`${fromPeer}:${data.transferId}`);
        if (entry && data.candidate) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
        }
        break;
      }
    }
  }
};
