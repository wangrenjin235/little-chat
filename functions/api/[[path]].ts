import {
  MAX_MESSAGES_PER_ROOM,
  normalizeTtlHours,
  type ClearRequest,
  type JoinRequest,
  type LeaveRequest,
  type MessageRow,
  type PeerRow,
  type PostMessageRequest,
  type RecallRequest,
  type SignalRequest,
  type SignalRow,
  type SyncRequest,
} from "../../shared/protocol";
import {
  checkRateLimit,
  clearRateLimit,
  ensureSchema,
  maybeCleanupGlobal,
  maybeCleanupRoom,
  recordRateLimitFailure,
  shouldWriteHeartbeat,
  type StoredPeerState,
} from "../lib/db";
import {
  getClientIp,
  HttpError,
  json,
  readJsonBody,
  validateRoomId,
  verifyPeerToken,
  verifyRoomAccess,
  type RoomRecord,
} from "../lib/http";

export interface Env {
  DB?: D1Database;
}

const ALLOWED_POST_TYPES = new Set(["text", "file", "audio", "system", "reaction"]);
const RECALLABLE_TYPES = new Set(["text", "file", "audio"]);

function createPeerToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, "").replace(/\/+$/, "");

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  // 健康检查（检测是否已绑定 D1）
  if (path === "health" && request.method === "GET") {
    if (!env.DB) {
      return json({ ok: false, dbBound: false, error: "尚未绑定 D1 数据库 (变量名: DB)" });
    }
    try {
      await ensureSchema(env.DB);
      return json({ ok: true, dbBound: true });
    } catch (err) {
      return json({ ok: false, dbBound: true, error: String((err as Error)?.message || err) }, 500);
    }
  }

  if (!env.DB) {
    return json(
      {
        error: "服务端尚未绑定 D1 数据库：请在 Cloudflare Pages 设置 → 绑定 中添加 D1 数据库（变量名填 DB）并重试部署。",
        code: "DB_NOT_BOUND",
      },
      503
    );
  }

  try {
    await ensureSchema(env.DB);
    const db = env.DB;
    const now = Date.now();

    // 1. 查询房间元信息
    if (path === "room-info" && request.method === "GET") {
      const roomId = validateRoomId(url.searchParams.get("roomId") || "");
      if (!roomId) return json({ error: "房间名格式不合法" }, 400);

      await maybeCleanupGlobal(db, now, true);
      const room = await db
        .prepare("SELECT room_id, is_private, ttl_hours FROM rooms WHERE room_id = ?")
        .bind(roomId)
        .first<{ room_id: string; is_private: number; ttl_hours: number }>();

      const ttlHours = normalizeTtlHours(room?.ttl_hours);
      if (room) {
        await maybeCleanupRoom(db, roomId, ttlHours, now, true);
      }

      const countRow = await db
        .prepare("SELECT COUNT(*) as cnt FROM peers WHERE room_id = ?")
        .bind(roomId)
        .first<{ cnt: number }>();

      return json({
        exists: Boolean(room),
        isPrivate: room ? room.is_private === 1 : false,
        onlineCount: countRow?.cnt || 0,
        ttlHours,
      });
    }

    // 2. 加入 / 创建房间
    if (path === "join" && request.method === "POST") {
      const body = await readJsonBody<Partial<JoinRequest>>(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      const nickname = String(body.nickname || "匿名极客").trim().slice(0, 32) || "匿名极客";
      const isPrivate = body.isPrivate ? 1 : 0;
      const passCheck = String(body.passCheck || "").slice(0, 128);
      const requestedTtl = normalizeTtlHours(body.ttlHours);

      if (!roomId || !peerId) {
        return json({ error: "缺少有效的房间名或用户标识" }, 400);
      }

      const rateKey = `join-fail:${roomId}:${getClientIp(request)}`;
      const rl = await checkRateLimit(db, rateKey, now);
      if (rl.blocked) {
        return json(
          {
            error: `密码错误次数过多，请 ${rl.retryAfterSec} 秒后再试`,
            retryAfterSec: rl.retryAfterSec,
          },
          429
        );
      }

      await maybeCleanupGlobal(db, now, false);

      const existing = await db
        .prepare(
          "SELECT room_id, is_private, pass_check, ttl_hours, cleared_at, updated_at FROM rooms WHERE room_id = ?"
        )
        .bind(roomId)
        .first<RoomRecord>();

      const effectiveTtl = existing ? normalizeTtlHours(existing.ttl_hours) : requestedTtl;
      await maybeCleanupRoom(db, roomId, effectiveTtl, now, true);

      let created = false;
      let roomIsPrivate = isPrivate === 1;
      let roomTtl = effectiveTtl;
      const clearedAt = existing?.cleared_at || 0;

      if (!existing) {
        if (isPrivate && !passCheck) {
          return json({ error: "私密房间必须设置密码" }, 400);
        }
        await db
          .prepare(
            "INSERT INTO rooms (room_id, is_private, pass_check, ttl_hours, cleared_at, updated_at) VALUES (?, ?, ?, ?, 0, ?)"
          )
          .bind(roomId, isPrivate, isPrivate ? passCheck : null, requestedTtl, now)
          .run();
        created = true;
        roomIsPrivate = isPrivate === 1;
        roomTtl = requestedTtl;
      } else {
        if (existing.is_private === 1) {
          if (!passCheck) {
            return json({ error: "该房间为私密房间，请输入房间密码", needPassword: true }, 403);
          }
          if (existing.pass_check !== passCheck) {
            await recordRateLimitFailure(db, rateKey, now);
            return json({ error: "房间密码错误，请核对后重试", wrongPassword: true }, 403);
          }
          await clearRateLimit(db, rateKey);
          roomIsPrivate = true;
          await db.prepare("UPDATE rooms SET updated_at = ? WHERE room_id = ?").bind(now, roomId).run();
        } else if (isPrivate === 1) {
          if (!passCheck) {
            return json({ error: "私密房间必须设置密码" }, 400);
          }
          const peerCnt = await db
            .prepare("SELECT COUNT(*) as cnt FROM peers WHERE room_id = ?")
            .bind(roomId)
            .first<{ cnt: number }>();
          const msgCnt = await db
            .prepare("SELECT COUNT(*) as cnt FROM messages WHERE room_id = ?")
            .bind(roomId)
            .first<{ cnt: number }>();
          if ((peerCnt?.cnt || 0) === 0 && (msgCnt?.cnt || 0) === 0) {
            await db
              .prepare("UPDATE rooms SET is_private = 1, pass_check = ?, ttl_hours = ?, updated_at = ? WHERE room_id = ?")
              .bind(passCheck, requestedTtl, now, roomId)
              .run();
            roomIsPrivate = true;
            roomTtl = requestedTtl;
          } else {
            return json({ error: "该房间当前为公开房间，请以公开模式加入或更换房间名" }, 409);
          }
        } else {
          roomIsPrivate = false;
          await db.prepare("UPDATE rooms SET updated_at = ? WHERE room_id = ?").bind(now, roomId).run();
        }
      }

      const peerToken = createPeerToken();
      await db
        .prepare(`
          INSERT INTO peers (room_id, peer_id, peer_token, nickname, typing_until, in_call, last_seen)
          VALUES (?, ?, ?, ?, 0, 0, ?)
          ON CONFLICT(room_id, peer_id) DO UPDATE SET
            peer_token = excluded.peer_token,
            nickname = excluded.nickname,
            last_seen = excluded.last_seen
        `)
        .bind(roomId, peerId, peerToken, nickname, now)
        .run();

      const [peersRes, msgsRes] = await db.batch([
        db
          .prepare("SELECT peer_id, nickname, typing_until, in_call FROM peers WHERE room_id = ? ORDER BY last_seen DESC")
          .bind(roomId),
        db
          .prepare(`
            SELECT id, peer_id, sender_name, msg_type, payload, encrypted, created_at
            FROM (
              SELECT id, peer_id, sender_name, msg_type, payload, encrypted, created_at
              FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 200
            ) ORDER BY id ASC
          `)
          .bind(roomId),
      ]);

      return json({
        ok: true,
        created,
        roomId,
        isPrivate: roomIsPrivate,
        ttlHours: roomTtl,
        clearedAt,
        peerToken,
        peers: (peersRes.results || []) as PeerRow[],
        messages: (msgsRes.results || []) as MessageRow[],
        serverTime: now,
      });
    }

    // 3. 增量同步（节流心跳 + 节流清理 + 新消息 + 在线列表 + WebRTC 信令）
    if (path === "sync" && request.method === "POST") {
      const body = await readJsonBody<Partial<SyncRequest>>(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      const peerToken = String(body.peerToken || "").trim().slice(0, 128);
      const nickname = String(body.nickname || "匿名极客").trim().slice(0, 32) || "匿名极客";
      const passCheck = String(body.passCheck || "").slice(0, 128);
      const afterId = Math.max(0, Number(body.afterId) || 0);
      const typing = Boolean(body.typing);
      const inCall = body.inCall ? 1 : 0;

      if (!roomId || !peerId) return json({ error: "参数不完整" }, 400);

      const rateKey = `join-fail:${roomId}:${getClientIp(request)}`;
      const auth = await verifyRoomAccess(db, roomId, passCheck, { key: rateKey, now });
      if (!auth.ok) {
        return json(
          { error: auth.error, ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}) },
          auth.status
        );
      }

      // 读当前 peer 心跳，按需写入以大幅降低 D1 写入行数
      const existingPeer = await db
        .prepare("SELECT peer_token, nickname, typing_until, in_call, last_seen FROM peers WHERE room_id = ? AND peer_id = ?")
        .bind(roomId, peerId)
        .first<StoredPeerState>();

      if (existingPeer?.peer_token && peerToken && existingPeer.peer_token !== peerToken) {
        return json({ error: "成员身份凭证无效" }, 403);
      }

      if (shouldWriteHeartbeat(existingPeer, { nickname, typing, inCall }, now)) {
        const typingUntil = typing ? now + 3500 : 0;
        const tokenToStore = existingPeer?.peer_token || peerToken || null;
        await db
          .prepare(`
            INSERT INTO peers (room_id, peer_id, peer_token, nickname, typing_until, in_call, last_seen)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(room_id, peer_id) DO UPDATE SET
              nickname = excluded.nickname,
              typing_until = excluded.typing_until,
              in_call = excluded.in_call,
              last_seen = excluded.last_seen
          `)
          .bind(roomId, peerId, tokenToStore, nickname, typingUntil, inCall, now)
          .run();
      }

      // 节流清理过期成员、消息、信令及空房间
      await maybeCleanupRoom(db, roomId, auth.room.ttlHours, now, false);
      await maybeCleanupGlobal(db, now, false);

      const [peersRes, msgsRes, signalsRes] = await db.batch([
        db
          .prepare("SELECT peer_id, nickname, typing_until, in_call FROM peers WHERE room_id = ? ORDER BY last_seen DESC")
          .bind(roomId),
        db
          .prepare(`
            SELECT id, peer_id, sender_name, msg_type, payload, encrypted, created_at
            FROM messages WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT 100
          `)
          .bind(roomId, afterId),
        db
          .prepare(`
            SELECT id, from_peer, to_peer, signal_type, payload, encrypted, created_at
            FROM signals
            WHERE room_id = ? AND (to_peer = ? OR to_peer = '*') AND from_peer != ?
            ORDER BY id ASC LIMIT 80
          `)
          .bind(roomId, peerId, peerId),
      ]);

      const signals = (signalsRes.results || []) as SignalRow[];
      const directIds = signals.filter((s) => s.to_peer === peerId).map((s) => s.id);
      if (directIds.length > 0) {
        const placeholders = directIds.map(() => "?").join(",");
        await db.prepare(`DELETE FROM signals WHERE id IN (${placeholders})`).bind(...directIds).run();
      }

      return json({
        ok: true,
        clearedAt: auth.room.cleared_at || 0,
        ttlHours: auth.room.ttlHours,
        peers: (peersRes.results || []) as PeerRow[],
        messages: (msgsRes.results || []) as MessageRow[],
        signals,
        serverTime: now,
      });
    }

    // 4. 发送消息（文字 / 图片 / 小文件 / 语音 / 表态事件）
    if (path === "messages" && request.method === "POST") {
      const body = await readJsonBody<Partial<PostMessageRequest>>(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      const peerToken = String(body.peerToken || "").trim().slice(0, 128);
      const senderName = String(body.senderName || "匿名极客").trim().slice(0, 32) || "匿名极客";
      const passCheck = String(body.passCheck || "").slice(0, 128);
      const msgType = ALLOWED_POST_TYPES.has(String(body.msgType)) ? String(body.msgType) : "text";
      const payload = typeof body.payload === "string" ? body.payload : JSON.stringify(body.payload || {});
      const encrypted = body.encrypted ? 1 : 0;

      if (!roomId || !peerId || !payload) return json({ error: "消息内容不能为空" }, 400);

      const rateKey = `join-fail:${roomId}:${getClientIp(request)}`;
      const auth = await verifyRoomAccess(db, roomId, passCheck, { key: rateKey, now });
      if (!auth.ok) {
        return json(
          { error: auth.error, ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}) },
          auth.status
        );
      }

      if (peerToken && !(await verifyPeerToken(db, roomId, peerId, peerToken))) {
        return json({ error: "成员身份凭证无效" }, 403);
      }

      const insertRes = await db
        .prepare(`
          INSERT INTO messages (room_id, peer_id, sender_name, msg_type, payload, encrypted, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .bind(roomId, peerId, senderName, msgType, payload, encrypted, now)
        .run();

      await db.batch([
        db.prepare("UPDATE rooms SET updated_at = ? WHERE room_id = ?").bind(now, roomId),
        db
          .prepare(`
            DELETE FROM messages
            WHERE room_id = ? AND id NOT IN (
              SELECT id FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT ?
            )
          `)
          .bind(roomId, roomId, MAX_MESSAGES_PER_ROOM),
      ]);

      return json({
        ok: true,
        message: {
          id: Number(insertRes.meta?.last_row_id || 0),
          room_id: roomId,
          peer_id: peerId,
          sender_name: senderName,
          msg_type: msgType,
          payload,
          encrypted,
          created_at: now,
        },
      });
    }

    // 5. 撤回单条消息（仅允许发送者本人撤回，彻底清除原载荷并写入撤回事件）
    if (path === "recall" && request.method === "POST") {
      const body = await readJsonBody<Partial<RecallRequest>>(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      const peerToken = String(body.peerToken || "").trim().slice(0, 128);
      const senderName = String(body.senderName || "匿名极客").trim().slice(0, 32) || "匿名极客";
      const passCheck = String(body.passCheck || "").slice(0, 128);
      const targetId = Number(body.targetId) || 0;

      if (!roomId || !peerId || targetId <= 0) {
        return json({ error: "撤回参数不完整" }, 400);
      }

      const rateKey = `join-fail:${roomId}:${getClientIp(request)}`;
      const auth = await verifyRoomAccess(db, roomId, passCheck, { key: rateKey, now });
      if (!auth.ok) {
        return json(
          { error: auth.error, ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}) },
          auth.status
        );
      }

      if (!(await verifyPeerToken(db, roomId, peerId, peerToken))) {
        return json({ error: "成员身份凭证无效，无法撤回" }, 403);
      }

      const target = await db
        .prepare("SELECT id, peer_id, msg_type FROM messages WHERE id = ? AND room_id = ?")
        .bind(targetId, roomId)
        .first<{ id: number; peer_id: string; msg_type: string }>();

      if (!target) {
        return json({ error: "消息不存在或已被清理" }, 404);
      }
      if (target.peer_id !== peerId) {
        return json({ error: "只能撤回自己发送的消息" }, 403);
      }
      if (!RECALLABLE_TYPES.has(target.msg_type)) {
        return json({ error: "该类型消息不可撤回" }, 400);
      }

      // 公开房间由服务端强制生成规范载荷，防止客户端伪造 targetId
      const isEncryptedEvent = auth.room.is_private === 1 && body.encrypted ? 1 : 0;
      const payload =
        isEncryptedEvent === 1 && typeof body.payload === "string"
          ? body.payload
          : JSON.stringify({ targetId });

      const [, insertRes] = await db.batch([
        db
          .prepare("UPDATE messages SET msg_type = 'recalled', payload = '{}', encrypted = 0 WHERE id = ? AND room_id = ? AND peer_id = ?")
          .bind(targetId, roomId, peerId),
        db
          .prepare(`
            INSERT INTO messages (room_id, peer_id, sender_name, msg_type, payload, encrypted, created_at)
            VALUES (?, ?, ?, 'recall', ?, ?, ?)
          `)
          .bind(roomId, peerId, senderName, payload, isEncryptedEvent, now),
        db.prepare("UPDATE rooms SET updated_at = ? WHERE room_id = ?").bind(now, roomId),
      ]);

      return json({
        ok: true,
        eventMessage: {
          id: Number(insertRes.meta?.last_row_id || 0),
          room_id: roomId,
          peer_id: peerId,
          sender_name: senderName,
          msg_type: "recall",
          payload,
          encrypted: isEncryptedEvent,
          created_at: now,
        },
      });
    }

    // 6. 发送 WebRTC 信令（私密房支持端到端加密载荷）
    if (path === "signal" && request.method === "POST") {
      const body = await readJsonBody<Partial<SignalRequest>>(request);
      const roomId = validateRoomId(body.roomId);
      const fromPeer = String(body.fromPeer || "").trim().slice(0, 64);
      const peerToken = String(body.peerToken || "").trim().slice(0, 128);
      const toPeer = String(body.toPeer || "*").trim().slice(0, 64);
      const passCheck = String(body.passCheck || "").slice(0, 128);
      const signalType = String(body.signalType || "").trim().slice(0, 32);
      const payload = typeof body.payload === "string" ? body.payload : JSON.stringify(body.payload || {});
      const encrypted = body.encrypted ? 1 : 0;

      if (!roomId || !fromPeer || !signalType) return json({ error: "信令参数缺失" }, 400);

      const rateKey = `join-fail:${roomId}:${getClientIp(request)}`;
      const auth = await verifyRoomAccess(db, roomId, passCheck, { key: rateKey, now });
      if (!auth.ok) {
        return json(
          { error: auth.error, ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}) },
          auth.status
        );
      }

      if (peerToken && !(await verifyPeerToken(db, roomId, fromPeer, peerToken))) {
        return json({ error: "成员身份凭证无效" }, 403);
      }

      await db
        .prepare(`
          INSERT INTO signals (room_id, from_peer, to_peer, signal_type, payload, encrypted, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .bind(roomId, fromPeer, toPeer, signalType, payload, encrypted, now)
        .run();

      return json({ ok: true });
    }

    // 7. 离开房间（私密房间校验 passCheck + 成员凭证）
    if (path === "leave" && request.method === "POST") {
      const body = await readJsonBody<Partial<LeaveRequest>>(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      const peerToken = String(body.peerToken || "").trim().slice(0, 128);
      const passCheck = String(body.passCheck || "").slice(0, 128);
      if (!roomId || !peerId) return json({ ok: true });

      const rateKey = `join-fail:${roomId}:${getClientIp(request)}`;
      const auth = await verifyRoomAccess(db, roomId, passCheck, { key: rateKey, now });
      if (!auth.ok) {
        if (auth.status === 404) return json({ ok: true });
        return json(
          { error: auth.error, ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}) },
          auth.status
        );
      }

      if (peerToken && !(await verifyPeerToken(db, roomId, peerId, peerToken))) {
        return json({ error: "成员身份凭证无效" }, 403);
      }

      await db.prepare("DELETE FROM peers WHERE room_id = ? AND peer_id = ?").bind(roomId, peerId).run();
      return json({ ok: true });
    }

    // 8. 一键清空 / 焚毁房间聊天记录（跨端同步）
    if (path === "clear" && request.method === "POST") {
      const body = await readJsonBody<Partial<ClearRequest>>(request);
      const roomId = validateRoomId(body.roomId);
      const passCheck = String(body.passCheck || "").slice(0, 128);
      if (!roomId) return json({ error: "房间名无效" }, 400);

      const rateKey = `join-fail:${roomId}:${getClientIp(request)}`;
      const auth = await verifyRoomAccess(db, roomId, passCheck, { key: rateKey, now });
      if (!auth.ok) {
        return json(
          { error: auth.error, ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}) },
          auth.status
        );
      }

      const clearedAt = Math.max(now, (auth.room.cleared_at || 0) + 1);
      await db.batch([
        db.prepare("DELETE FROM messages WHERE room_id = ?").bind(roomId),
        db.prepare("UPDATE rooms SET cleared_at = ?, updated_at = ? WHERE room_id = ?").bind(clearedAt, now, roomId),
      ]);
      return json({ ok: true, clearedAt });
    }

    return json({ error: "未找到 API 路由" }, 404);
  } catch (err) {
    if (err instanceof HttpError) {
      return json({ error: err.message, ...(err.extra || {}) }, err.status);
    }
    return json({ error: (err as Error)?.message || "服务器内部错误" }, 500);
  }
};
