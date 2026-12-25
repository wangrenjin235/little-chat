export const ROOM_ID_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5-]{1,48}$/;

export const MAX_PAYLOAD_BYTES = 1_900_000; // 安全低于 Cloudflare D1 单行 2MB 上限
export const MAX_ENCRYPTED_FILE_BYTES = 1_000_000; // 1MB 原文件 -> ~1.78MB 双重 Base64 密文
export const MAX_IMAGE_INPUT_BYTES = 12 * 1024 * 1024;
export const MAX_IMAGE_DATAURL_CHARS = 1_380_000; // 加密后约 1.84MB < 1.9MB
export const MAX_AUDIO_DURATION_SEC = 60;

export const ALLOWED_TTL_HOURS = [1, 6, 24] as const;
export type TtlHours = (typeof ALLOWED_TTL_HOURS)[number];

export const PEER_TTL_MS = 20_000;
export const HEARTBEAT_WRITE_INTERVAL_MS = 6_000;
export const ROOM_CLEANUP_INTERVAL_MS = 45_000;
export const GLOBAL_CLEANUP_INTERVAL_MS = 60_000;
export const SIGNAL_TTL_MS = 60_000;
export const MAX_MESSAGES_PER_ROOM = 300;

export const RATE_LIMIT_MAX_FAILS = 5;
export const RATE_LIMIT_WINDOW_MS = 5 * 60_000;

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "🎉", "🔥"] as const;

export type MsgType =
  | "text"
  | "file"
  | "audio"
  | "system"
  | "recall"
  | "recalled"
  | "reaction";

export type CallMode = "audio" | "video" | "screen";

export interface ReplyRef {
  id: number;
  senderName: string;
  preview: string;
}

export interface TextPayload {
  text: string;
  replyTo?: ReplyRef;
}

export interface FilePayload {
  name: string;
  mime: string;
  size: number;
  dataUrl: string;
  caption?: string;
  p2p?: boolean;
  replyTo?: ReplyRef;
}

export interface AudioPayload {
  mime: string;
  durationSec: number;
  size: number;
  dataUrl: string;
  replyTo?: ReplyRef;
}

export interface SystemPayload {
  text: string;
}

export interface RecallPayload {
  targetId: number;
}

export interface ReactionPayload {
  targetId: number;
  emoji: string;
  action: "add" | "remove";
}

export type MessagePayload =
  | TextPayload
  | FilePayload
  | AudioPayload
  | SystemPayload
  | RecallPayload
  | ReactionPayload
  | Record<string, never>;

export interface PeerRow {
  peer_id: string;
  nickname: string;
  typing_until: number;
  in_call: number;
}

export interface MessageRow {
  id: number;
  room_id?: string;
  peer_id: string;
  sender_name: string;
  msg_type: MsgType;
  payload: string;
  encrypted: number;
  created_at: number;
}

export interface SignalRow {
  id: number;
  from_peer: string;
  to_peer: string;
  signal_type: string;
  payload: string;
  encrypted: number;
  created_at: number;
}

export interface HealthResponse {
  ok: boolean;
  dbBound: boolean;
  error?: string;
}

export interface RoomInfoResponse {
  exists: boolean;
  isPrivate: boolean;
  onlineCount: number;
  ttlHours: TtlHours;
}

export interface JoinRequest {
  roomId: string;
  peerId: string;
  nickname: string;
  isPrivate: boolean;
  passCheck?: string;
  ttlHours?: TtlHours;
}

export interface JoinResponse {
  ok: true;
  created: boolean;
  roomId: string;
  isPrivate: boolean;
  ttlHours: TtlHours;
  clearedAt: number;
  peerToken: string;
  peers: PeerRow[];
  messages: MessageRow[];
  serverTime: number;
}

export interface SyncRequest {
  roomId: string;
  peerId: string;
  peerToken?: string;
  nickname: string;
  passCheck?: string;
  afterId: number;
  typing: boolean;
  inCall: boolean;
}

export interface SyncResponse {
  ok: true;
  clearedAt: number;
  ttlHours: TtlHours;
  peers: PeerRow[];
  messages: MessageRow[];
  signals: SignalRow[];
  serverTime: number;
}

export interface PostMessageRequest {
  roomId: string;
  peerId: string;
  peerToken?: string;
  senderName: string;
  passCheck?: string;
  msgType: Exclude<MsgType, "recall" | "recalled">;
  payload: string;
  encrypted: number;
}

export interface PostMessageResponse {
  ok: true;
  message: MessageRow;
}

export interface RecallRequest {
  roomId: string;
  peerId: string;
  peerToken?: string;
  senderName: string;
  passCheck?: string;
  targetId: number;
  payload: string;
  encrypted: number;
}

export interface RecallResponse {
  ok: true;
  eventMessage: MessageRow;
}

export interface SignalRequest {
  roomId: string;
  fromPeer: string;
  peerToken?: string;
  toPeer: string;
  passCheck?: string;
  signalType: string;
  payload: string;
  encrypted?: number;
}

export interface ClearRequest {
  roomId: string;
  passCheck?: string;
}

export interface ClearResponse {
  ok: true;
  clearedAt: number;
}

export interface LeaveRequest {
  roomId: string;
  peerId: string;
  peerToken?: string;
  passCheck?: string;
}

export function normalizeTtlHours(val: unknown): TtlHours {
  const num = Number(val);
  if (num === 1 || num === 6 || num === 24) return num;
  return 24;
}
