import { MAX_PAYLOAD_BYTES, ROOM_ID_RE, type TtlHours, normalizeTtlHours } from "../../shared/protocol";
import { checkRateLimit, recordRateLimitFailure } from "./db";

const utf8Encoder = new TextEncoder();

export interface RoomRecord {
  room_id: string;
  is_private: number;
  pass_check: string | null;
  ttl_hours: number;
  cleared_at: number;
  updated_at: number;
}

export class HttpError extends Error {
  status: number;
  extra?: Record<string, unknown>;

  constructor(message: string, status: number, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function validateRoomId(roomId: unknown): string {
  if (typeof roomId !== "string") return "";
  const cleaned = roomId.trim();
  return ROOM_ID_RE.test(cleaned) ? cleaned : "";
}

export async function readJsonBody<T = Record<string, unknown>>(request: Request): Promise<T> {
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > MAX_PAYLOAD_BYTES) {
    throw new HttpError("单条内容超过大小限制（约 1.8MB），大文件请使用 P2P 直传", 413);
  }
  const text = await request.text();
  if (utf8Encoder.encode(text).length > MAX_PAYLOAD_BYTES) {
    throw new HttpError("单条内容超过大小限制（约 1.8MB），大文件请使用 P2P 直传", 413);
  }
  try {
    return JSON.parse(text || "{}") as T;
  } catch {
    throw new HttpError("无效的 JSON 请求体", 400);
  }
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp && cfIp.trim()) return cfIp.trim().slice(0, 64);
  const xff = request.headers.get("X-Forwarded-For");
  if (xff && xff.trim()) return xff.split(",")[0].trim().slice(0, 64);
  return "unknown";
}

export async function verifyRoomAccess(
  db: D1Database,
  roomId: string,
  passCheck: string,
  rateLimitCtx?: { key: string; now: number }
): Promise<
  | { ok: true; room: RoomRecord & { ttlHours: TtlHours } }
  | { ok: false; status: number; error: string; retryAfterSec?: number }
> {
  if (rateLimitCtx) {
    const rl = await checkRateLimit(db, rateLimitCtx.key, rateLimitCtx.now);
    if (rl.blocked) {
      return {
        ok: false,
        status: 429,
        error: `密码错误次数过多，请 ${rl.retryAfterSec} 秒后再试`,
        retryAfterSec: rl.retryAfterSec,
      };
    }
  }

  const room = await db
    .prepare(
      "SELECT room_id, is_private, pass_check, ttl_hours, cleared_at, updated_at FROM rooms WHERE room_id = ?"
    )
    .bind(roomId)
    .first<RoomRecord>();

  if (!room) {
    return { ok: false, status: 404, error: "房间不存在或已被销毁" };
  }
  if (room.is_private === 1 && room.pass_check !== (passCheck || "")) {
    if (rateLimitCtx) {
      await recordRateLimitFailure(db, rateLimitCtx.key, rateLimitCtx.now);
    }
    return { ok: false, status: 403, error: "房间密码错误" };
  }
  return {
    ok: true,
    room: {
      ...room,
      ttlHours: normalizeTtlHours(room.ttl_hours),
    },
  };
}

export async function verifyPeerToken(
  db: D1Database,
  roomId: string,
  peerId: string,
  peerToken: string
): Promise<boolean> {
  const row = await db
    .prepare("SELECT peer_token FROM peers WHERE room_id = ? AND peer_id = ?")
    .bind(roomId, peerId)
    .first<{ peer_token: string | null }>();
  if (!row || !row.peer_token) return true;
  return row.peer_token === peerToken;
}
