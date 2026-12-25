import { beforeEach, describe, expect, test } from "bun:test";
import { ChitRTC } from "../src/services/webrtc";

class MockTrack {
  kind: "audio" | "video";
  id: string;
  enabled = true;
  stopped = false;
  onended: (() => void) | null = null;

  constructor(kind: "audio" | "video", id?: string) {
    this.kind = kind;
    this.id = id || `${kind}_${Math.random().toString(36).slice(2, 7)}`;
  }
  stop() {
    this.stopped = true;
  }
}

class MockMediaStream {
  private tracks: MockTrack[];
  constructor(tracks: MockTrack[] = []) {
    this.tracks = [...tracks];
  }
  getTracks() {
    return [...this.tracks];
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
  addTrack(t: MockTrack) {
    this.tracks.push(t);
  }
  removeTrack(t: MockTrack) {
    this.tracks = this.tracks.filter((x) => x !== t);
  }
}

class MockDataChannel {
  binaryType = "arraybuffer";
  bufferedAmount = 0;
  readyState: "connecting" | "open" | "closed" = "connecting";
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = "closed";
    this.onclose?.();
  }
}

class MockRTCPeerConnection {
  signalingState: RTCSignalingState = "stable";
  connectionState: RTCPeerConnectionState = "connected";
  iceConnectionState: RTCIceConnectionState = "connected";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  offerCount = 0;
  rollbackCount = 0;
  restartIceCount = 0;
  addedIceCandidates: unknown[] = [];
  addTrackCalls: Array<{ track: MockTrack; stream: MockMediaStream }> = [];
  replaceTrackCalls: Array<{ from: MockTrack | null; to: MockTrack | null }> = [];
  closed = false;
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
  ontrack: ((e: { track: MockTrack; streams: MockMediaStream[] }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((ev: { channel: MockDataChannel }) => void) | null = null;
  lastCreatedDC: MockDataChannel | null = null;

  private transceivers: Array<{
    sender: { track: MockTrack | null; replaceTrack: (t: MockTrack | null) => Promise<void> };
    receiver: { track: { kind: "audio" | "video" } };
    direction: RTCRtpTransceiverDirection;
  }> = [];

  addTrack(track: MockTrack, stream: MockMediaStream) {
    this.addTrackCalls.push({ track, stream });
    const sender = {
      track: track as MockTrack | null,
      replaceTrack: async (nextTrack: MockTrack | null) => {
        this.replaceTrackCalls.push({ from: sender.track, to: nextTrack });
        sender.track = nextTrack;
      },
    };
    this.transceivers.push({
      sender,
      receiver: { track: { kind: track.kind } },
      direction: "sendrecv",
    });
    return sender;
  }
  getSenders() {
    return this.transceivers.map((t) => t.sender);
  }
  getTransceivers() {
    return [...this.transceivers];
  }
  createDataChannel() {
    const dc = new MockDataChannel();
    this.lastCreatedDC = dc;
    return dc;
  }
  async createOffer() {
    this.offerCount++;
    return { type: "offer" as const, sdp: `offer-${this.offerCount}` };
  }
  async createAnswer() {
    return { type: "answer" as const, sdp: "answer-sdp" };
  }
  async setLocalDescription(desc: RTCSessionDescriptionInit) {
    if (desc.type === "rollback") {
      this.rollbackCount++;
      this.signalingState = "stable";
      this.localDescription = null;
      return;
    }
    this.localDescription = desc;
    this.signalingState = desc.type === "offer" ? "have-local-offer" : "stable";
  }
  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    if (desc.type === "offer" && this.signalingState !== "stable") {
      throw new Error(`InvalidStateError: remote offer in ${this.signalingState}`);
    }
    if (desc.type === "answer" && this.signalingState !== "have-local-offer") {
      throw new Error(`InvalidStateError: remote answer in ${this.signalingState}`);
    }
    this.remoteDescription = desc;
    this.signalingState = desc.type === "offer" ? "have-remote-offer" : "stable";
  }
  async addIceCandidate(c: unknown) {
    if (!this.remoteDescription) {
      throw new Error("InvalidStateError: remoteDescription not set");
    }
    this.addedIceCandidates.push(c);
  }
  restartIce() {
    this.restartIceCount++;
  }
  close() {
    this.closed = true;
    this.signalingState = "closed";
  }
}

let getUserMediaCalls: MediaStreamConstraints[] = [];
let nextUserMediaStream: () => MockMediaStream;
let nextDisplayMediaStream: () => MockMediaStream;
let revokedUrls: string[] = [];
let createdUrlSeq = 0;

beforeEach(() => {
  getUserMediaCalls = [];
  revokedUrls = [];
  createdUrlSeq = 0;
  nextUserMediaStream = () => new MockMediaStream([new MockTrack("audio")]);
  nextDisplayMediaStream = () => new MockMediaStream([new MockTrack("video", "screen")]);

  Object.assign(globalThis, {
    RTCPeerConnection: MockRTCPeerConnection,
    RTCSessionDescription: class {
      constructor(d: Record<string, unknown>) {
        Object.assign(this, d);
      }
    },
    RTCIceCandidate: class {
      constructor(c: Record<string, unknown>) {
        Object.assign(this, c);
      }
    },
    MediaStream: MockMediaStream,
    navigator: {
      mediaDevices: {
        getUserMedia: async (constraints: MediaStreamConstraints) => {
          getUserMediaCalls.push(constraints);
          return nextUserMediaStream();
        },
        getDisplayMedia: async () => nextDisplayMediaStream(),
      },
    },
  });
  URL.createObjectURL = () => `blob:mock-${++createdUrlSeq}`;
  URL.revokeObjectURL = (u: string) => {
    revokedUrls.push(u);
  };
});

describe("ChitRTC upgraded engine", () => {
  test("queues call-ice and file-ice arriving before setRemoteDescription and flushes them after", async () => {
    const signals: Array<{ to: string; type: string; payload: unknown }> = [];
    const rtc = new ChitRTC({
      sendSignal: async (to, type, payload) => {
        signals.push({ to, type, payload });
      },
      getSelfPeerId: () => "pB",
      getPeerName: (id) => id,
    });

    await rtc.startCall("audio");

    // 1. Call ICE arrives BEFORE call-offer
    await rtc.handleSignal({
      id: 1,
      from_peer: "pA",
      to_peer: "pB",
      signal_type: "call-ice",
      payload: JSON.stringify({ candidate: { candidate: "cand-1" } }),
      encrypted: 0,
      created_at: Date.now(),
    });
    await rtc.handleSignal({
      id: 2,
      from_peer: "pA",
      to_peer: "pB",
      signal_type: "call-offer",
      payload: JSON.stringify({ sdp: { type: "offer", sdp: "v=0" } }),
      encrypted: 0,
      created_at: Date.now(),
    });

    const pc = rtc.getCallPeerForTest("pA") as unknown as MockRTCPeerConnection;
    expect(pc.addedIceCandidates).toHaveLength(1);

    // 2. File ICE arrives BEFORE file-offer
    await rtc.handleSignal({
      id: 3,
      from_peer: "pA",
      to_peer: "pB",
      signal_type: "file-ice",
      payload: JSON.stringify({ transferId: "tx1", candidate: { candidate: "fcand-1" } }),
      encrypted: 0,
      created_at: Date.now(),
    });
    await rtc.handleSignal({
      id: 4,
      from_peer: "pA",
      to_peer: "pB",
      signal_type: "file-offer",
      payload: JSON.stringify({ transferId: "tx1", sdp: { type: "offer", sdp: "v=0" } }),
      encrypted: 0,
      created_at: Date.now(),
    });

    const filePc = rtc.getFilePeerForTest("pA:tx1")?.pc as unknown as MockRTCPeerConnection;
    expect(filePc.addedIceCandidates).toHaveLength(1);
  });

  test("audio call -> switchToScreen renegotiates, stop cleans up, and re-share reuses sender", async () => {
    const signals: Array<{ to: string; type: string; payload: unknown }> = [];
    const stateChanges: Array<{ active: boolean; mode: string | null }> = [];
    const screen1 = new MockTrack("video", "s1");
    const screen2 = new MockTrack("video", "s2");
    let displayCount = 0;
    nextDisplayMediaStream = () => new MockMediaStream([++displayCount === 1 ? screen1 : screen2]);

    const rtc = new ChitRTC({
      sendSignal: async (to, type, payload) => {
        signals.push({ to, type, payload });
      },
      getSelfPeerId: () => "pA",
      getPeerName: (id) => id,
      onCallStateChange: (active, mode) => stateChanges.push({ active, mode }),
    });

    await rtc.startCall("audio");
    await rtc.handleSignal({
      id: 1,
      from_peer: "pB",
      to_peer: "*",
      signal_type: "call-join",
      payload: JSON.stringify({ mode: "audio" }),
      encrypted: 0,
      created_at: Date.now(),
    });
    await rtc.handleSignal({
      id: 2,
      from_peer: "pB",
      to_peer: "pA",
      signal_type: "call-answer",
      payload: JSON.stringify({ sdp: { type: "answer", sdp: "a1" } }),
      encrypted: 0,
      created_at: Date.now(),
    });
    signals.length = 0;

    await rtc.switchToScreen();
    expect(signals.some((s) => s.type === "call-offer" && s.to === "pB")).toBe(true);
    expect(stateChanges[stateChanges.length - 1]).toEqual({ active: true, mode: "screen" });

    // Apply answer, then stop sharing
    await rtc.handleSignal({
      id: 3,
      from_peer: "pB",
      to_peer: "pA",
      signal_type: "call-answer",
      payload: JSON.stringify({ sdp: { type: "answer", sdp: "a2" } }),
      encrypted: 0,
      created_at: Date.now(),
    });

    screen1.onended?.();
    const pc = rtc.getCallPeerForTest("pB") as unknown as MockRTCPeerConnection;
    expect(rtc.callMode).toBe("audio");
    expect(pc.replaceTrackCalls.some((c) => c.to === null)).toBe(true);

    // Re-share reuses video transceiver without addTrack
    const addsBefore = pc.addTrackCalls.length;
    await rtc.switchToScreen();
    expect(pc.addTrackCalls.length).toBe(addsBefore);
    expect(pc.replaceTrackCalls.some((c) => c.to === screen2)).toBe(true);
  });

  test("resolves renegotiation glare via polite/impolite rollback", async () => {
    const signalsA: Array<{ to: string; type: string; payload: unknown }> = [];
    const signalsB: Array<{ to: string; type: string; payload: unknown }> = [];
    const rtcA = new ChitRTC({
      sendSignal: async (to, type, payload) => {
        signalsA.push({ to, type, payload });
      },
      getSelfPeerId: () => "peer_a", // polite
      getPeerName: (id) => id,
    });
    const rtcB = new ChitRTC({
      sendSignal: async (to, type, payload) => {
        signalsB.push({ to, type, payload });
      },
      getSelfPeerId: () => "peer_b", // impolite
      getPeerName: (id) => id,
    });

    await rtcA.startCall("audio");
    await rtcB.startCall("audio");

    const pcA = rtcA.createCallPC("peer_b") as unknown as MockRTCPeerConnection;
    const pcB = rtcB.createCallPC("peer_a") as unknown as MockRTCPeerConnection;

    const offerA = await pcA.createOffer();
    await pcA.setLocalDescription(offerA);
    const offerB = await pcB.createOffer();
    await pcB.setLocalDescription(offerB);

    // Impolite B ignores A's offer
    await rtcB.handleSignal({
      id: 1,
      from_peer: "peer_a",
      to_peer: "peer_b",
      signal_type: "call-offer",
      payload: JSON.stringify({ sdp: offerA }),
      encrypted: 0,
      created_at: Date.now(),
    });
    expect(pcB.signalingState).toBe("have-local-offer");

    // Polite A rolls back and answers B
    await rtcA.handleSignal({
      id: 2,
      from_peer: "peer_b",
      to_peer: "peer_a",
      signal_type: "call-offer",
      payload: JSON.stringify({ sdp: offerB }),
      encrypted: 0,
      created_at: Date.now(),
    });
    expect(pcA.rollbackCount).toBe(1);
    expect(signalsA.some((s) => s.type === "call-answer")).toBe(true);
  });

  test("switchCameraFacingMode flips user <-> environment and replaces peer video track", async () => {
    const cam1 = new MockTrack("video", "front");
    const cam2 = new MockTrack("video", "rear");
    let callIdx = 0;
    nextUserMediaStream = () =>
      ++callIdx === 1
        ? new MockMediaStream([new MockTrack("audio"), cam1])
        : new MockMediaStream([cam2]);

    const rtc = new ChitRTC({
      sendSignal: async () => {},
      getSelfPeerId: () => "pA",
      getPeerName: (id) => id,
    });

    await rtc.startCall("video");
    const pc = rtc.createCallPC("pB") as unknown as MockRTCPeerConnection;

    const nextMode = await rtc.switchCameraFacingMode();
    expect(nextMode).toBe("environment");
    expect(cam1.stopped).toBe(true);
    expect(pc.replaceTrackCalls.some((c) => c.to === cam2)).toBe(true);
    expect(
      (getUserMediaCalls[1].video as MediaTrackConstraints).facingMode
    ).toBe("environment");
  });

  test("triggers restartIce and renegotiation offer after ICE disconnected timer", async () => {
    const signals: Array<{ to: string; type: string; payload: unknown }> = [];
    const rtc = new ChitRTC({
      sendSignal: async (to, type, payload) => {
        signals.push({ to, type, payload });
      },
      getSelfPeerId: () => "pA",
      getPeerName: (id) => id,
      iceRestartDelayMs: 20,
    });

    await rtc.startCall("audio");
    const pc = rtc.createCallPC("pB") as unknown as MockRTCPeerConnection;
    signals.length = 0;

    pc.iceConnectionState = "disconnected";
    pc.oniceconnectionstatechange?.();
    await new Promise((r) => setTimeout(r, 45));

    expect(pc.restartIceCount).toBe(1);
    expect(signals.some((s) => s.type === "call-offer" && s.to === "pB")).toBe(true);
  });

  test("P2P file handshake timeout cleans up and cancelFileTransfer aborts active transfer", async () => {
    const toasts: string[] = [];
    const progressLog: Array<{ msg: string; transferId: string | null }> = [];
    const rtc = new ChitRTC({
      sendSignal: async () => {},
      getSelfPeerId: () => "pA",
      getPeerName: (id) => id,
      onToast: (m) => toasts.push(m),
      onFileProgress: (msg, transferId) => progressLog.push({ msg, transferId: transferId ?? null }),
      p2pHandshakeTimeoutMs: 30,
    });

    const fakeFile = new File(["hello world"], "big.bin", { type: "application/octet-stream" });
    const txId1 = await rtc.sendFileP2P(fakeFile, ["pB"]);
    expect(rtc.getFilePeerForTest(`pB:${txId1}`)).toBeDefined();

    await new Promise((r) => setTimeout(r, 55));
    expect(rtc.getFilePeerForTest(`pB:${txId1}`)).toBeUndefined();
    expect(toasts.some((t) => t.includes("超时"))).toBe(true);

    // Explicit cancel
    const txId2 = await rtc.sendFileP2P(fakeFile, ["pC"]);
    const pc2 = rtc.getFilePeerForTest(`pC:${txId2}`)?.pc as unknown as MockRTCPeerConnection;
    rtc.cancelFileTransfer(txId2);
    expect(pc2.closed).toBe(true);
    expect(rtc.getFilePeerForTest(`pC:${txId2}`)).toBeUndefined();
    expect(progressLog[progressLog.length - 1].msg).toBe("");
  });

  test("revokeAllObjectUrls revokes Blob URLs created for received P2P files", async () => {
    const received: Array<{ url: string }> = [];
    const rtc = new ChitRTC({
      sendSignal: async () => {},
      getSelfPeerId: () => "pB",
      getPeerName: (id) => id,
      onFileReceived: (f) => received.push(f),
    });

    await rtc.handleSignal({
      id: 1,
      from_peer: "pA",
      to_peer: "pB",
      signal_type: "file-offer",
      payload: JSON.stringify({ transferId: "tx9", sdp: { type: "offer", sdp: "v=0" } }),
      encrypted: 0,
      created_at: Date.now(),
    });

    const pc = rtc.getFilePeerForTest("pA:tx9")?.pc as unknown as MockRTCPeerConnection;
    const dc = new MockDataChannel();
    pc.ondatachannel?.({ channel: dc });
    dc.onmessage?.({
      data: JSON.stringify({ kind: "meta", transferId: "tx9", name: "a.bin", size: 4, mime: "application/octet-stream" }),
    });
    dc.onmessage?.({ data: new Uint8Array([1, 2, 3, 4]).buffer });
    dc.onmessage?.({ data: JSON.stringify({ kind: "done", transferId: "tx9" }) });

    expect(received).toHaveLength(1);
    rtc.revokeAllObjectUrls();
    expect(revokedUrls).toContain(received[0].url);
  });

  test("receiver-side file-offer cleans up on handshake timeout and sendFileP2P cleans up on sendSignal failure", async () => {
    const toasts: string[] = [];
    const progressLog: string[] = [];
    let shouldFailSignal = false;
    const rtc = new ChitRTC({
      sendSignal: async () => {
        if (shouldFailSignal) throw new Error("network down");
      },
      getSelfPeerId: () => "pB",
      getPeerName: (id) => id,
      onToast: (m) => toasts.push(m),
      onFileProgress: (m) => progressLog.push(m),
      p2pHandshakeTimeoutMs: 30,
    });

    await rtc.handleSignal({
      id: 10,
      from_peer: "pA",
      to_peer: "pB",
      signal_type: "file-offer",
      payload: JSON.stringify({ transferId: "rx-timeout", sdp: { type: "offer", sdp: "v=0" } }),
      encrypted: 0,
      created_at: Date.now(),
    });
    expect(rtc.getFilePeerForTest("pA:rx-timeout")).toBeDefined();

    await new Promise((r) => setTimeout(r, 55));
    expect(rtc.getFilePeerForTest("pA:rx-timeout")).toBeUndefined();
    expect(progressLog[progressLog.length - 1]).toBe("");

    // sendSignal error during sendFileP2P must clean up created peer immediately
    shouldFailSignal = true;
    const fakeFile = new File(["data"], "f.bin");
    await expect(rtc.sendFileP2P(fakeFile, ["pC"])).rejects.toThrow("network down");
    expect(rtc.getFilePeerForTest("pC:any")).toBeUndefined();
    expect(rtc.getActiveFilePeerCountForTest()).toBe(0);
  });

  test("does not throw InvalidStateError if call-offer arrives while in have-remote-offer", async () => {
    const rtc = new ChitRTC({
      sendSignal: async () => {},
      getSelfPeerId: () => "peer_a",
      getPeerName: (id) => id,
    });
    await rtc.startCall("audio");
    const pc = rtc.createCallPC("peer_b") as unknown as MockRTCPeerConnection;
    pc.signalingState = "have-remote-offer";

    await expect(
      rtc.handleSignal({
        id: 20,
        from_peer: "peer_b",
        to_peer: "peer_a",
        signal_type: "call-offer",
        payload: JSON.stringify({ sdp: { type: "offer", sdp: "dup" } }),
        encrypted: 0,
        created_at: Date.now(),
      })
    ).resolves.toBeUndefined();
    expect(pc.rollbackCount).toBe(0);
  });
});
