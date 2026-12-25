import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import {
  MAX_ENCRYPTED_FILE_BYTES,
  MAX_IMAGE_DATAURL_CHARS,
  MAX_IMAGE_INPUT_BYTES,
  type AudioPayload,
  type ClearResponse,
  type FilePayload,
  type JoinResponse,
  type MessageRow,
  type PeerRow,
  type PostMessageResponse,
  type ReactionPayload,
  type RecallPayload,
  type RecallResponse,
  type ReplyRef,
  type SignalRow,
  type SyncResponse,
  type SystemPayload,
  type TextPayload,
  type TtlHours,
} from "../../shared/protocol";
import { apiRequest, ApiError } from "../services/api";
import { decryptJSON, deriveRoomSecrets, encryptJSON } from "../services/crypto";
import { notifyDesktop, playChime, updateDocumentTitle } from "../services/notify";
import type { RecordedAudio } from "../services/recorder";
import { useCallStore } from "./call";
import { formatSize, useSettingsStore } from "./settings";

export interface ChatMessage {
  id: number;
  peerId: string;
  senderName: string;
  isMe: boolean;
  msgType: "text" | "file" | "audio" | "system";
  text: string;
  file?: FilePayload;
  audio?: AudioPayload;
  replyTo?: ReplyRef;
  recalled: boolean;
  reactions: Record<string, string[]>;
  createdAt: number;
}

export interface PendingAttachment {
  id: string;
  file: File;
  name: string;
  size: number;
  mime: string;
  isImage: boolean;
  previewUrl?: string;
  channel: "encrypted" | "p2p";
}

export interface ToastItem {
  id: number;
  text: string;
}

export interface SyncDelayInput {
  idleMs: number;
  hidden: boolean;
  inCall: boolean;
  typing: boolean;
  consecutiveErrors: number;
}

export function computeSyncDelayMs(input: SyncDelayInput): number {
  if (input.consecutiveErrors > 0) {
    const backoff = 2000 * Math.pow(2, input.consecutiveErrors - 1);
    return Math.min(15_000, backoff);
  }
  if (input.hidden) return 5_000;
  if (input.inCall || input.typing || input.idleMs < 20_000) return 1_200;
  if (input.idleMs < 60_000) return 2_500;
  return 4_000;
}

export function extractAndClearInviteHash(
  hash: string,
  href: string,
  replaceUrlFn?: (nextUrl: string) => void
): string {
  if (!hash || !hash.startsWith("#")) return "";
  const params = new URLSearchParams(hash.slice(1));
  const key = params.get("k");
  if (!key) return "";

  try {
    const url = new URL(href);
    url.hash = "";
    if (replaceUrlFn) {
      replaceUrlFn(url.toString());
    } else if (typeof history !== "undefined") {
      history.replaceState(null, "", url.toString());
    }
  } catch {
    // ignore malformed URL
  }
  return key;
}

function getOrCreatePeerId(): string {
  try {
    let id = sessionStorage.getItem("chitchat-peer-id");
    if (!id) {
      id =
        "p_" +
        Math.random().toString(36).slice(2, 10) +
        Date.now().toString(36).slice(-4);
      sessionStorage.setItem("chitchat-peer-id", id);
    }
    return id;
  } catch {
    return "p_" + Math.random().toString(36).slice(2, 10);
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsDataURL(file);
  });
}

function compressImageToDataUrl(file: File, maxEdge = 1600, quality = 0.84): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const result = String(reader.result || "");
      if (file.type === "image/gif" && file.size <= 1.4 * 1024 * 1024) {
        resolve(result);
        return;
      }
      if (typeof Image === "undefined" || typeof document === "undefined") {
        resolve(result);
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(result);
      img.onload = () => {
        let { width, height } = img;
        if (width > maxEdge || height > maxEdge) {
          const ratio = Math.min(maxEdge / width, maxEdge / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(result);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outMime =
          file.type === "image/png" && file.size < 600_000 ? "image/png" : "image/jpeg";
        resolve(canvas.toDataURL(outMime, quality));
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
  });
}

export const useRoomStore = defineStore("room", () => {
  const settings = useSettingsStore();
  const call = useCallStore();

  const peerId = ref(getOrCreatePeerId());
  const peerToken = ref("");
  const inRoom = ref(false);
  const roomId = ref("");
  const isPrivate = ref(false);
  const password = ref("");
  const passCheck = ref("");
  const aesKey = shallowRef<CryptoKey | null>(null);
  const ttlHours = ref<TtlHours>(24);
  const clearedAt = ref(0);
  const lastMsgId = ref(0);
  const peers = ref<PeerRow[]>([]);
  const messages = ref<ChatMessage[]>([]);
  const connected = ref(true);
  const sending = ref(false);
  const typingActive = ref(false);
  const replyTarget = ref<ReplyRef | null>(null);
  const pendingAttachments = ref<PendingAttachment[]>([]);
  const toasts = ref<ToastItem[]>([]);
  const unreadHiddenCount = ref(0);

  const seenMsgIds = new Set<number>();
  const seenSignalIds = new Set<number>();
  const recallingIds = new Set<number>();
  let localTempId = -1;
  let toastSeq = 0;
  let sessionEpoch = 0;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let syncAbortController: AbortController | null = null;
  let syncInFlight = false;
  let lastActivityAt = Date.now();
  let consecutiveErrors = 0;
  let typingTimeout: ReturnType<typeof setTimeout> | null = null;
  let lifecycleBound = false;

  const typingNames = computed(() => {
    const now = Date.now();
    return peers.value
      .filter((p) => p.peer_id !== peerId.value && p.typing_until > now)
      .map((p) => p.nickname);
  });

  const incomingCallers = computed(() =>
    peers.value.filter((p) => p.peer_id !== peerId.value && p.in_call === 1)
  );

  function markActivity() {
    lastActivityAt = Date.now();
  }

  function notifyToast(text: string) {
    const id = ++toastSeq;
    toasts.value = [...toasts.value.slice(-2), { id, text }];
    setTimeout(() => {
      toasts.value = toasts.value.filter((t) => t.id !== id);
    }, 2800);
  }

  function getPeerName(pid: string): string {
    const found = peers.value.find((p) => p.peer_id === pid);
    return found ? found.nickname : "房间成员";
  }

  function pushLocalSystemNotice(text: string) {
    messages.value.push({
      id: localTempId--,
      peerId: "system",
      senderName: "系统",
      isMe: false,
      msgType: "system",
      text,
      recalled: false,
      reactions: {},
      createdAt: Date.now(),
    });
  }

  function clearLocalMessages() {
    call.revokeObjectUrls();
    messages.value = [];
    seenMsgIds.clear();
    replyTarget.value = null;
  }

  function applyPeersUpdate(nextPeers: PeerRow[], detectChanges: boolean) {
    if (detectChanges && peers.value.length > 0) {
      const prevMap = new Map(peers.value.map((p) => [p.peer_id, p.nickname]));
      const nextMap = new Map(nextPeers.map((p) => [p.peer_id, p.nickname]));

      for (const [pid, nick] of nextMap.entries()) {
        if (pid !== peerId.value && !prevMap.has(pid)) {
          pushLocalSystemNotice(`${nick} 加入了房间`);
        }
      }
      for (const [pid, nick] of prevMap.entries()) {
        if (pid !== peerId.value && !nextMap.has(pid)) {
          pushLocalSystemNotice(`${nick} 离开了房间`);
        }
      }
    }
    peers.value = nextPeers;
  }

  async function encryptPayloadIfPrivate(obj: unknown): Promise<{ payload: string; encrypted: number }> {
    if (isPrivate.value && aesKey.value) {
      return {
        payload: await encryptJSON(aesKey.value, obj),
        encrypted: 1,
      };
    }
    return {
      payload: JSON.stringify(obj),
      encrypted: 0,
    };
  }

  async function decryptRowPayload<T = Record<string, unknown>>(
    payloadStr: string,
    encrypted: number
  ): Promise<T | null> {
    try {
      if (encrypted === 1 && aesKey.value) {
        return await decryptJSON<T>(aesKey.value, payloadStr);
      }
      return JSON.parse(payloadStr) as T;
    } catch {
      return null;
    }
  }

  function applyRecallToMessage(targetId: number) {
    const target = messages.value.find((m) => m.id === targetId);
    if (!target) return;
    target.recalled = true;
    target.text = "";
    target.file = undefined;
    target.audio = undefined;
    target.reactions = {};
  }

  function applyReactionToMessage(targetId: number, emoji: string, actorPeerId: string, action: "add" | "remove") {
    const target = messages.value.find((m) => m.id === targetId);
    if (!target || target.recalled) return;
    const current = new Set(target.reactions[emoji] || []);
    if (action === "add") current.add(actorPeerId);
    else current.delete(actorPeerId);

    const nextReactions = { ...target.reactions };
    if (current.size > 0) {
      nextReactions[emoji] = Array.from(current);
    } else {
      delete nextReactions[emoji];
    }
    target.reactions = nextReactions;
  }

  async function ingestServerMessages(
    rows: MessageRow[],
    notifySound: boolean,
    advanceCursor = true
  ): Promise<number> {
    let addedOtherVisible = 0;
    let lastOtherSender = "";
    let lastOtherPreview = "";

    for (const row of rows) {
      if (advanceCursor && row.id > lastMsgId.value) lastMsgId.value = row.id;
      if (seenMsgIds.has(row.id)) continue;
      seenMsgIds.add(row.id);

      // 防止长会话 Set 无限膨胀（保留最近 600 条）
      if (seenMsgIds.size > 600) {
        const first = seenMsgIds.values().next().value;
        if (first !== undefined) seenMsgIds.delete(first);
      }

      if (row.msg_type === "recalled") {
        messages.value.push({
          id: row.id,
          peerId: row.peer_id,
          senderName: row.sender_name,
          isMe: row.peer_id === peerId.value,
          msgType: "text",
          text: "",
          recalled: true,
          reactions: {},
          createdAt: row.created_at,
        });
        continue;
      }

      const decoded = await decryptRowPayload<Record<string, unknown>>(row.payload, row.encrypted);

      if (row.msg_type === "recall") {
        const p = decoded as RecallPayload | null;
        if (p?.targetId) applyRecallToMessage(Number(p.targetId));
        continue;
      }

      if (row.msg_type === "reaction") {
        const p = decoded as ReactionPayload | null;
        if (p?.targetId && p.emoji) {
          applyReactionToMessage(
            Number(p.targetId),
            String(p.emoji).slice(0, 8),
            row.peer_id,
            p.action === "remove" ? "remove" : "add"
          );
        }
        continue;
      }

      const isMe = row.peer_id === peerId.value;
      const base: ChatMessage = {
        id: row.id,
        peerId: row.peer_id,
        senderName: row.sender_name,
        isMe,
        msgType: row.msg_type === "file" || row.msg_type === "audio" || row.msg_type === "system"
          ? row.msg_type
          : "text",
        text: "",
        recalled: false,
        reactions: {},
        createdAt: row.created_at,
      };

      if (!decoded) {
        base.msgType = "text";
        base.text = "⚠️ [无法解密该条消息：密钥不匹配]";
      } else if (row.msg_type === "file") {
        const fp = decoded as unknown as FilePayload;
        base.file = fp;
        base.text = fp.caption || "";
        base.replyTo = fp.replyTo;
      } else if (row.msg_type === "audio") {
        const ap = decoded as unknown as AudioPayload;
        base.audio = ap;
        base.replyTo = ap.replyTo;
      } else if (row.msg_type === "system") {
        base.text = String((decoded as unknown as SystemPayload).text || "");
      } else {
        const tp = decoded as unknown as TextPayload;
        base.text = String(tp.text || "");
        base.replyTo = tp.replyTo;
      }

      messages.value.push(base);

      if (!isMe && base.msgType !== "system") {
        addedOtherVisible++;
        lastOtherSender = base.senderName;
        lastOtherPreview = isPrivate.value
          ? "收到一条加密消息"
          : base.msgType === "file"
            ? `[文件] ${base.file?.name || ""}`
            : base.msgType === "audio"
              ? `[语音 ${base.audio?.durationSec || 1}s]`
              : base.text.slice(0, 60);
      }
    }

    if (addedOtherVisible > 0) {
      markActivity();
      if (notifySound) {
        playChime(settings.soundOn);
        if (typeof document !== "undefined" && document.hidden) {
          unreadHiddenCount.value += addedOtherVisible;
          updateDocumentTitle(roomId.value, unreadHiddenCount.value);
          notifyDesktop(
            `${roomId.value} · ${lastOtherSender}`,
            lastOtherPreview,
            settings.desktopNotify
          );
        }
      }
    }

    return addedOtherVisible;
  }

  async function sendEncryptedSignal(toPeer: string, signalType: string, payloadObj: unknown) {
    markActivity();
    const { payload, encrypted } = await encryptPayloadIfPrivate(payloadObj);
    await apiRequest("signal", {
      roomId: roomId.value,
      fromPeer: peerId.value,
      peerToken: peerToken.value,
      toPeer,
      passCheck: passCheck.value,
      signalType,
      payload,
      encrypted,
    });
  }

  async function decryptSignalPayload(sig: SignalRow): Promise<Record<string, unknown> | null> {
    return decryptRowPayload<Record<string, unknown>>(sig.payload, sig.encrypted);
  }

  function appendLocalP2PFile(f: {
    senderId: string;
    senderName: string;
    name: string;
    size: number;
    mime: string;
    url: string;
  }) {
    playChime(settings.soundOn);
    messages.value.push({
      id: localTempId--,
      peerId: f.senderId,
      senderName: f.senderName,
      isMe: false,
      msgType: "file",
      text: "",
      file: {
        name: f.name,
        size: f.size,
        mime: f.mime,
        dataUrl: f.url,
        p2p: true,
      },
      recalled: false,
      reactions: {},
      createdAt: Date.now(),
    });
    notifyToast(`✓ 收到来自 ${f.senderName} 的 P2P 文件：${f.name}`);
  }

  async function joinRoom(opts: {
    roomId: string;
    nickname: string;
    isPrivate: boolean;
    password: string;
    ttlHours: TtlHours;
    autoStartSync?: boolean;
  }): Promise<JoinResponse> {
    const cleanRoom = opts.roomId.trim();
    const cleanNick = opts.nickname.trim();
    let derivedPassCheck = "";
    let derivedKey: CryptoKey | null = null;

    if (opts.isPrivate) {
      const secrets = await deriveRoomSecrets(cleanRoom, opts.password);
      derivedPassCheck = secrets.passCheck;
      derivedKey = secrets.aesKey;
    }

    const res = await apiRequest<JoinResponse>("join", {
      roomId: cleanRoom,
      peerId: peerId.value,
      nickname: cleanNick,
      isPrivate: opts.isPrivate,
      passCheck: derivedPassCheck,
      ttlHours: opts.ttlHours,
    });

    sessionEpoch++;
    if (syncAbortController) {
      syncAbortController.abort();
      syncAbortController = null;
    }
    syncInFlight = false;

    settings.setNickname(cleanNick);
    roomId.value = res.roomId;
    isPrivate.value = res.isPrivate;
    password.value = res.isPrivate ? opts.password : "";
    passCheck.value = derivedPassCheck;
    peerToken.value = res.peerToken || "";
    aesKey.value = derivedKey;
    ttlHours.value = res.ttlHours;
    clearedAt.value = Number(res.clearedAt) || 0;
    lastMsgId.value = 0;
    seenMsgIds.clear();
    seenSignalIds.clear();
    recallingIds.clear();
    messages.value = [];
    peers.value = res.peers || [];
    connected.value = true;
    consecutiveErrors = 0;
    unreadHiddenCount.value = 0;
    replyTarget.value = null;
    inRoom.value = true;
    markActivity();

    settings.saveRecentRoom(res.roomId, res.isPrivate, res.ttlHours);
    updateDocumentTitle(res.roomId, 0);

    try {
      const nextUrl = new URL(location.href);
      nextUrl.searchParams.set("room", res.roomId);
      if (res.isPrivate) nextUrl.searchParams.set("private", "1");
      else nextUrl.searchParams.delete("private");
      nextUrl.hash = "";
      history.replaceState(null, "", nextUrl.toString());
    } catch {
      // ignore in non-browser test environments
    }

    call.initForRoom({
      sendSignal: sendEncryptedSignal,
      getSelfPeerId: () => peerId.value,
      getPeerName,
      getIceServers: () => settings.getIceServers(),
      onFileReceived: appendLocalP2PFile,
      onToast: notifyToast,
      onActivity: markActivity,
    });

    if (res.messages && res.messages.length > 0) {
      await ingestServerMessages(res.messages, false);
    }

    bindLifecycleListeners();
    if (opts.autoStartSync !== false) {
      startSyncLoop();
    }

    return res;
  }

  async function applySyncResponse(res: SyncResponse, expectedEpoch = sessionEpoch) {
    if (!inRoom.value || expectedEpoch !== sessionEpoch) return;
    connected.value = true;
    consecutiveErrors = 0;
    if (res.ttlHours) ttlHours.value = res.ttlHours;

    applyPeersUpdate(res.peers || [], true);

    const serverClearedAt = Number(res.clearedAt) || 0;
    const hasNewMessages = Boolean(res.messages && res.messages.length > 0);

    if (serverClearedAt > clearedAt.value) {
      clearedAt.value = serverClearedAt;
      clearLocalMessages();
      notifyToast("🔥 房间聊天记录已被清空");
    }

    if (hasNewMessages && serverClearedAt >= clearedAt.value) {
      await ingestServerMessages(res.messages, true, true);
    }

    if (res.signals && res.signals.length > 0) {
      markActivity();
      for (const sig of res.signals) {
        if (!inRoom.value || expectedEpoch !== sessionEpoch) return;
        if (seenSignalIds.has(sig.id)) continue;
        seenSignalIds.add(sig.id);
        if (seenSignalIds.size > 400) {
          const first = seenSignalIds.values().next().value;
          if (first !== undefined) seenSignalIds.delete(first);
        }
        const decrypted = await decryptSignalPayload(sig);
        if (!decrypted) continue;
        if (!inRoom.value || expectedEpoch !== sessionEpoch) return;
        await call.handleIncomingSignal(sig, decrypted).catch(() => {});
      }
    }
  }

  async function runSyncOnce() {
    if (!inRoom.value || syncInFlight) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      connected.value = false;
      scheduleNextSync();
      return;
    }

    const myEpoch = sessionEpoch;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    syncAbortController = controller;
    syncInFlight = true;
    try {
      const res = await apiRequest<SyncResponse>(
        "sync",
        {
          roomId: roomId.value,
          peerId: peerId.value,
          peerToken: peerToken.value,
          nickname: settings.nickname,
          passCheck: passCheck.value,
          afterId: lastMsgId.value,
          typing: typingActive.value,
          inCall: call.inCall,
        },
        controller?.signal
      );
      if (!inRoom.value || myEpoch !== sessionEpoch) return;
      await applySyncResponse(res, myEpoch);
    } catch (err) {
      if (!inRoom.value || myEpoch !== sessionEpoch) return;
      connected.value = false;
      consecutiveErrors++;
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        notifyToast(err.message);
      }
    } finally {
      if (syncAbortController === controller) {
        syncAbortController = null;
      }
      if (myEpoch === sessionEpoch) {
        syncInFlight = false;
        scheduleNextSync();
      }
    }
  }

  function scheduleNextSync(customDelayMs?: number) {
    if (syncTimer) clearTimeout(syncTimer);
    if (!inRoom.value) return;

    const delay =
      customDelayMs !== undefined
        ? customDelayMs
        : computeSyncDelayMs({
            idleMs: Date.now() - lastActivityAt,
            hidden: typeof document !== "undefined" && Boolean(document.hidden),
            inCall: call.inCall,
            typing: typingActive.value,
            consecutiveErrors,
          });

    syncTimer = setTimeout(() => {
      void runSyncOnce();
    }, delay);
  }

  function startSyncLoop() {
    scheduleNextSync(1000);
  }

  function triggerImmediateSync() {
    if (!inRoom.value) return;
    markActivity();
    scheduleNextSync(50);
  }

  function setTyping(active: boolean) {
    typingActive.value = active;
    if (typingTimeout) clearTimeout(typingTimeout);
    if (active) {
      markActivity();
      typingTimeout = setTimeout(() => {
        typingActive.value = false;
      }, 2500);
    }
  }

  async function postRoomMessage(
    msgType: "text" | "file" | "audio" | "system" | "reaction",
    contentObj: unknown
  ) {
    markActivity();
    const { payload, encrypted } = await encryptPayloadIfPrivate(contentObj);
    const res = await apiRequest<PostMessageResponse>("messages", {
      roomId: roomId.value,
      peerId: peerId.value,
      peerToken: peerToken.value,
      senderName: settings.nickname,
      passCheck: passCheck.value,
      msgType,
      payload,
      encrypted,
    });
    if (res.message) {
      // 不在此处推进 lastMsgId，避免跳过并发期间其他成员更小 ID 的消息
      await ingestServerMessages([res.message], false, false);
    }
  }

  async function sendText(rawText: string) {
    const text = rawText.trim();
    if (!text || sending.value) return;
    sending.value = true;
    typingActive.value = false;
    try {
      const payload: TextPayload = { text };
      if (replyTarget.value) {
        payload.replyTo = { ...replyTarget.value };
      }
      await postRoomMessage("text", payload);
      replyTarget.value = null;
    } finally {
      sending.value = false;
    }
  }

  function addPendingFiles(fileList: FileList | File[]) {
    const arr = Array.from(fileList);
    for (const file of arr) {
      const isImage = Boolean(file.type && file.type.startsWith("image/"));
      const channel: "encrypted" | "p2p" =
        (isImage && file.size <= MAX_IMAGE_INPUT_BYTES) || file.size <= MAX_ENCRYPTED_FILE_BYTES
          ? "encrypted"
          : "p2p";
      const previewUrl =
        isImage && typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(file)
          : undefined;
      pendingAttachments.value.push({
        id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        name: file.name || (isImage ? "screenshot.png" : "file"),
        size: file.size,
        mime: file.type || "application/octet-stream",
        isImage,
        previewUrl,
        channel,
      });
    }
  }

  function removePendingAttachment(id: string) {
    const idx = pendingAttachments.value.findIndex((a) => a.id === id);
    if (idx === -1) return;
    const item = pendingAttachments.value[idx];
    if (item.previewUrl) {
      try {
        URL.revokeObjectURL(item.previewUrl);
      } catch {
        // ignore
      }
    }
    pendingAttachments.value.splice(idx, 1);
  }

  function clearPendingAttachments() {
    for (const item of pendingAttachments.value) {
      if (item.previewUrl) {
        try {
          URL.revokeObjectURL(item.previewUrl);
        } catch {
          // ignore
        }
      }
    }
    pendingAttachments.value = [];
  }

  async function sendSingleAttachment(item: PendingAttachment, caption?: string) {
    const file = item.file;
    const reply = replyTarget.value ? { ...replyTarget.value } : undefined;

    if (item.isImage && file.size <= MAX_IMAGE_INPUT_BYTES) {
      const dataUrl = await compressImageToDataUrl(file);
      if (dataUrl.length > MAX_IMAGE_DATAURL_CHARS) {
        throw new Error(`图片「${item.name}」压缩后仍偏大，请换用更小图片`);
      }
      await postRoomMessage("file", {
        name: item.name,
        mime: item.mime,
        size: file.size,
        dataUrl,
        caption: caption || undefined,
        replyTo: reply,
      } satisfies FilePayload);
      return;
    }

    if (file.size <= MAX_ENCRYPTED_FILE_BYTES) {
      const dataUrl = await readFileAsDataUrl(file);
      await postRoomMessage("file", {
        name: item.name,
        mime: item.mime,
        size: file.size,
        dataUrl,
        caption: caption || undefined,
        replyTo: reply,
      } satisfies FilePayload);
      return;
    }

    const remotePeers = peers.value
      .filter((p) => p.peer_id !== peerId.value)
      .map((p) => p.peer_id);
    if (!remotePeers.length) {
      throw new Error("超过 1MB 的大文件需走 P2P 直传，请等待对方在线后再发送");
    }
    await call.sendFileP2P(file, remotePeers);
    pushLocalSystemNotice(`已发起 P2P 大文件传输：${item.name} (${formatSize(file.size)})`);
  }

  async function sendPendingAttachments(caption = ""): Promise<boolean> {
    if (pendingAttachments.value.length === 0 || sending.value) return false;
    sending.value = true;
    const cleanCaption = caption.trim();
    let captionUsed = false;

    try {
      while (pendingAttachments.value.length > 0) {
        const current = pendingAttachments.value[0];
        await sendSingleAttachment(current, !captionUsed ? cleanCaption : undefined);
        captionUsed = true;
        removePendingAttachment(current.id);
      }
      replyTarget.value = null;
      return true;
    } catch (err) {
      notifyToast((err as Error).message || "附件发送失败");
      return captionUsed;
    } finally {
      sending.value = false;
    }
  }

  async function sendAudioMessage(audio: RecordedAudio) {
    if (sending.value) return;
    sending.value = true;
    try {
      const payload: AudioPayload = {
        mime: audio.mime,
        durationSec: audio.durationSec,
        size: audio.size,
        dataUrl: audio.dataUrl,
        replyTo: replyTarget.value ? { ...replyTarget.value } : undefined,
      };
      await postRoomMessage("audio", payload);
      replyTarget.value = null;
    } catch (err) {
      notifyToast(`语音发送失败: ${(err as Error).message}`);
    } finally {
      sending.value = false;
    }
  }

  async function toggleReaction(targetId: number, emoji: string) {
    const target = messages.value.find((m) => m.id === targetId);
    if (!target || target.recalled || targetId <= 0) return;
    const hasMine = (target.reactions[emoji] || []).includes(peerId.value);
    const action: "add" | "remove" = hasMine ? "remove" : "add";
    await postRoomMessage("reaction", { targetId, emoji, action } satisfies ReactionPayload);
  }

  async function recallMessage(targetId: number) {
    const target = messages.value.find((m) => m.id === targetId);
    if (!target || !target.isMe || target.recalled || targetId <= 0) return;
    if (recallingIds.has(targetId)) return;
    recallingIds.add(targetId);
    try {
      const { payload, encrypted } = await encryptPayloadIfPrivate({ targetId } satisfies RecallPayload);
      const res = await apiRequest<RecallResponse>("recall", {
        roomId: roomId.value,
        peerId: peerId.value,
        peerToken: peerToken.value,
        senderName: settings.nickname,
        passCheck: passCheck.value,
        targetId,
        payload,
        encrypted,
      });
      applyRecallToMessage(targetId);
      if (res.eventMessage) {
        await ingestServerMessages([res.eventMessage], false, false);
      }
      notifyToast("已撤回该条消息");
    } catch (err) {
      notifyToast(`撤回失败: ${(err as Error).message}`);
    } finally {
      recallingIds.delete(targetId);
    }
  }

  async function clearRoom() {
    const res = await apiRequest<ClearResponse>("clear", {
      roomId: roomId.value,
      passCheck: passCheck.value,
    });
    clearedAt.value = Number(res.clearedAt) || Math.max(Date.now(), clearedAt.value + 1);
    clearLocalMessages();
    notifyToast("🔥 房间历史记录已焚毁");
  }

  function updateNickname(next: string) {
    const cleaned = next.trim().slice(0, 24);
    if (!cleaned) return;
    settings.setNickname(cleaned);
    notifyToast(`昵称已改为：${cleaned}`);
    triggerImmediateSync();
  }

  function exportHistory(format: "md" | "txt"): string {
    const header =
      format === "md"
        ? `# Little-Chat 房间记录：${roomId.value}\n\n导出时间：${new Date().toLocaleString()}\n房间模式：${isPrivate.value ? "私密端到端加密" : "公开房间"}\n\n---\n\n`
        : `Little-Chat 房间记录：${roomId.value}\n导出时间：${new Date().toLocaleString()}\n====================================\n\n`;

    const lines = messages.value
      .filter((m) => m.msgType !== "system")
      .map((m) => {
        const time = new Date(m.createdAt).toLocaleString();
        let body: string;
        if (m.recalled) {
          body = "[已撤回]";
        } else if (m.msgType === "file") {
          body = `[文件] ${m.file?.name || "未命名"} (${formatSize(m.file?.size || 0)})${m.text ? ` — ${m.text}` : ""}`;
        } else if (m.msgType === "audio") {
          body = `[语音消息 ${m.audio?.durationSec || 1}s]`;
        } else {
          body = m.text;
        }
        const replyLine = m.replyTo
          ? format === "md"
            ? `> 回复 ${m.replyTo.senderName}：${m.replyTo.preview}\n\n`
            : `  (回复 ${m.replyTo.senderName}: ${m.replyTo.preview})\n`
          : "";
        return format === "md"
          ? `### ${m.senderName} · ${time}\n\n${replyLine}${body}\n`
          : `[${time}] ${m.senderName}:\n${replyLine}${body}\n`;
      });

    return header + lines.join("\n");
  }

  function sendBeforeUnloadLeave() {
    if (!inRoom.value || !roomId.value) return;
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon(
        "/api/leave",
        new Blob(
          [
            JSON.stringify({
              roomId: roomId.value,
              peerId: peerId.value,
              peerToken: peerToken.value,
              passCheck: passCheck.value,
            }),
          ],
          { type: "application/json" }
        )
      );
    }
  }

  async function leaveRoom() {
    const prevRoom = roomId.value;
    const prevPass = passCheck.value;
    const prevToken = peerToken.value;
    sessionEpoch++;
    inRoom.value = false;
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (syncAbortController) {
      syncAbortController.abort();
      syncAbortController = null;
    }
    syncInFlight = false;
    clearPendingAttachments();
    await call.teardown();

    if (prevRoom) {
      apiRequest("leave", {
        roomId: prevRoom,
        peerId: peerId.value,
        peerToken: prevToken,
        passCheck: prevPass,
      }).catch(() => {});
    }

    roomId.value = "";
    password.value = "";
    passCheck.value = "";
    peerToken.value = "";
    aesKey.value = null;
    clearedAt.value = 0;
    lastMsgId.value = 0;
    seenMsgIds.clear();
    seenSignalIds.clear();
    recallingIds.clear();
    messages.value = [];
    peers.value = [];
    replyTarget.value = null;
    unreadHiddenCount.value = 0;
    updateDocumentTitle("", 0);

    // 清理地址栏 ?room 与 ?private，避免退回大厅误显示「好友邀请」横幅
    try {
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete("room");
      cleanUrl.searchParams.delete("private");
      cleanUrl.hash = "";
      history.replaceState(null, "", cleanUrl.toString());
    } catch {
      // ignore in non-browser test environments
    }
  }

  function bindLifecycleListeners() {
    if (lifecycleBound || typeof window === "undefined") return;
    lifecycleBound = true;

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && inRoom.value) {
        unreadHiddenCount.value = 0;
        updateDocumentTitle(roomId.value, 0);
        triggerImmediateSync();
      }
    });

    window.addEventListener("online", () => {
      if (inRoom.value) {
        consecutiveErrors = 0;
        triggerImmediateSync();
      }
    });

    window.addEventListener("offline", () => {
      if (inRoom.value) connected.value = false;
    });

    window.addEventListener("beforeunload", sendBeforeUnloadLeave);
  }

  return {
    peerId,
    inRoom,
    roomId,
    isPrivate,
    password,
    passCheck,
    aesKey,
    ttlHours,
    clearedAt,
    lastMsgId,
    peers,
    messages,
    connected,
    sending,
    typingActive,
    typingNames,
    incomingCallers,
    replyTarget,
    pendingAttachments,
    toasts,
    unreadHiddenCount,
    notifyToast,
    getPeerName,
    joinRoom,
    leaveRoom,
    applySyncResponse,
    runSyncOnceForTest: runSyncOnce,
    startSyncLoop,
    triggerImmediateSync,
    setTyping,
    sendText,
    addPendingFiles,
    removePendingAttachment,
    clearPendingAttachments,
    sendPendingAttachments,
    sendAudioMessage,
    toggleReaction,
    recallMessage,
    clearRoom,
    updateNickname,
    exportHistory,
    sendEncryptedSignal,
    decryptSignalPayload,
  };
});
