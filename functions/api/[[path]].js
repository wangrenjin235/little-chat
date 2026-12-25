/**
 * Cloudflare Pages Functions 后端入口 (/api/*)
 * 仅需在 Cloudflare Pages 绑定一个 D1 数据库（变量名：DB），首次请求自动建表。
 */

const ROOM_ID_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5-]{1,48}$/;
const MAX_PAYLOAD_BYTES = 2_600_000; // ~2.5MB 单条上限（支持加密图片/小文件；更大文件走 WebRTC P2P）
const PEER_TTL_MS = 18_000;          // 18 秒无心跳视为离线
const SIGNAL_TTL_MS = 60_000;        // WebRTC 信令保留 60 秒
const MESSAGE_TTL_MS = 24 * 3600_000; // 消息 24 小时自动焚毁

let schemaReady = false;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS rooms (
        room_id TEXT PRIMARY KEY,
        is_private INTEGER NOT NULL DEFAULT 0,
        pass_check TEXT,
        cleared_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS peers (
        room_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        nickname TEXT NOT NULL,
        typing_until INTEGER NOT NULL DEFAULT 0,
        in_call INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL,
        PRIMARY KEY (room_id, peer_id)
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        msg_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages (room_id, id)
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS signals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        from_peer TEXT NOT NULL,
        to_peer TEXT NOT NULL,
        signal_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_signals_target ON signals (room_id, to_peer, id)
    `),
  ]);

  // 兼容已部署的旧版 D1 数据库，自动补齐 cleared_at 字段
  const cols = await db.prepare("PRAGMA table_info(rooms)").all();
  const hasClearedAt = (cols.results || []).some((c) => c.name === "cleared_at");
  if (!hasClearedAt) {
    try {
      await db
        .prepare("ALTER TABLE rooms ADD COLUMN cleared_at INTEGER NOT NULL DEFAULT 0")
        .run();
    } catch (err) {
      if (!String(err?.message || "").includes("duplicate column")) throw err;
    }
  }

  schemaReady = true;
}

function validateRoomId(roomId) {
  if (typeof roomId !== "string") return "";
  const cleaned = roomId.trim();
  return ROOM_ID_RE.test(cleaned) ? cleaned : "";
}

async function readJsonBody(request) {
  const text = await request.text();
  if (text.length > MAX_PAYLOAD_BYTES) {
    throw Object.assign(new Error("单条内容超过大小限制，大文件请使用 P2P 直传"), { status: 413 });
  }
  try {
    return JSON.parse(text || "{}");
  } catch {
    throw Object.assign(new Error("无效的 JSON 请求体"), { status: 400 });
  }
}

async function verifyRoomAccess(db, roomId, passCheck) {
  const room = await db
    .prepare("SELECT room_id, is_private, pass_check, cleared_at FROM rooms WHERE room_id = ?")
    .bind(roomId)
    .first();

  if (!room) {
    return { ok: false, status: 404, error: "房间不存在或已被销毁" };
  }
  if (room.is_private === 1 && room.pass_check !== (passCheck || "")) {
    return { ok: false, status: 403, error: "房间密码错误" };
  }
  return { ok: true, room };
}

async function cleanupStale(db, roomId, now) {
  const peerCutoff = now - PEER_TTL_MS;
  const signalCutoff = now - SIGNAL_TTL_MS;
  const msgCutoff = now - MESSAGE_TTL_MS;

  await db.batch([
    db.prepare("DELETE FROM peers WHERE room_id = ? AND last_seen < ?").bind(roomId, peerCutoff),
    db.prepare("DELETE FROM signals WHERE created_at < ?").bind(signalCutoff),
    db.prepare("DELETE FROM messages WHERE room_id = ? AND created_at < ?").bind(roomId, msgCutoff),
  ]);
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, "").replace(/\/+$/, "");

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  // 健康检查（允许检测是否已绑定 D1）
  if (path === "health" && request.method === "GET") {
    if (!env.DB) {
      return json({ ok: false, dbBound: false, error: "尚未绑定 D1 数据库 (变量名: DB)" });
    }
    try {
      await ensureSchema(env.DB);
      return json({ ok: true, dbBound: true });
    } catch (err) {
      return json({ ok: false, dbBound: true, error: String(err?.message || err) }, 500);
    }
  }

  if (!env.DB) {
    return json(
      {
        error: "服务端尚未绑定 D1 数据库：请在 Cloudflare Pages 设置 -> 绑定 中添加 D1 数据库（变量名填 DB）并重试部署。",
        code: "DB_NOT_BOUND",
      },
      503
    );
  }

  try {
    await ensureSchema(env.DB);
    const db = env.DB;
    const now = Date.now();

    // 1. 查询房间元信息（公开 or 私密）
    if (path === "room-info" && request.method === "GET") {
      const roomId = validateRoomId(url.searchParams.get("roomId") || "");
      if (!roomId) return json({ error: "房间名格式不合法" }, 400);

      await cleanupStale(db, roomId, now);
      const room = await db
        .prepare("SELECT room_id, is_private FROM rooms WHERE room_id = ?")
        .bind(roomId)
        .first();
      const countRow = await db
        .prepare("SELECT COUNT(*) as cnt FROM peers WHERE room_id = ?")
        .bind(roomId)
        .first();

      return json({
        exists: Boolean(room),
        isPrivate: room ? room.is_private === 1 : false,
        onlineCount: countRow?.cnt || 0,
      });
    }

    // 2. 加入 / 创建房间
    if (path === "join" && request.method === "POST") {
      const body = await readJsonBody(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      const nickname = String(body.nickname || "匿名极客").trim().slice(0, 32) || "匿名极客";
      const isPrivate = body.isPrivate ? 1 : 0;
      const passCheck = String(body.passCheck || "").slice(0, 128);

      if (!roomId || !peerId) {
        return json({ error: "缺少有效的房间名或用户标识" }, 400);
      }

      await cleanupStale(db, roomId, now);

      const existing = await db
        .prepare("SELECT room_id, is_private, pass_check, cleared_at FROM rooms WHERE room_id = ?")
        .bind(roomId)
        .first();

      let created = false;
      let roomIsPrivate = isPrivate === 1;
      const clearedAt = existing?.cleared_at || 0;
      if (!existing) {
        if (isPrivate && !passCheck) {
          return json({ error: "私密房间必须设置密码" }, 400);
        }
        await db
          .prepare("INSERT INTO rooms (room_id, is_private, pass_check, cleared_at, updated_at) VALUES (?, ?, ?, 0, ?)")
          .bind(roomId, isPrivate, isPrivate ? passCheck : null, now)
          .run();
        created = true;
        roomIsPrivate = isPrivate === 1;
      } else {
        // 如果已有房间且当前没人在线，允许原加密模式匹配；如果有人在线或房间已存在，严格校验类型与密码
        if (existing.is_private === 1) {
          if (!passCheck) {
            return json({ error: "该房间为私密房间，请输入房间密码", needPassword: true }, 403);
          }
          if (existing.pass_check !== passCheck) {
            return json({ error: "房间密码错误，请核对后重试", wrongPassword: true }, 403);
          }
          roomIsPrivate = true;
        } else if (isPrivate === 1) {
          if (!passCheck) {
            return json({ error: "私密房间必须设置密码" }, 400);
          }
          // 房间原本是公开房间，检查是否已无人且无消息，若空则允许升级为私密房间
          const peerCnt = await db.prepare("SELECT COUNT(*) as cnt FROM peers WHERE room_id = ?").bind(roomId).first();
          const msgCnt = await db.prepare("SELECT COUNT(*) as cnt FROM messages WHERE room_id = ?").bind(roomId).first();
          if ((peerCnt?.cnt || 0) === 0 && (msgCnt?.cnt || 0) === 0) {
            await db
              .prepare("UPDATE rooms SET is_private = 1, pass_check = ?, updated_at = ? WHERE room_id = ?")
              .bind(passCheck, now, roomId)
              .run();
            roomIsPrivate = true;
          } else {
            return json({ error: "该房间当前为公开房间，请以公开模式加入或更换房间名" }, 409);
          }
        } else {
          roomIsPrivate = false;
        }
      }

      await db
        .prepare(`
          INSERT INTO peers (room_id, peer_id, nickname, typing_until, in_call, last_seen)
          VALUES (?, ?, ?, 0, 0, ?)
          ON CONFLICT(room_id, peer_id) DO UPDATE SET nickname = excluded.nickname, last_seen = excluded.last_seen
        `)
        .bind(roomId, peerId, nickname, now)
        .run();

      const peers = await db
        .prepare("SELECT peer_id, nickname, typing_until, in_call FROM peers WHERE room_id = ? ORDER BY last_seen DESC")
        .bind(roomId)
        .all();

      const messages = await db
        .prepare(`
          SELECT id, peer_id, sender_name, msg_type, payload, encrypted, created_at
          FROM (
            SELECT id, peer_id, sender_name, msg_type, payload, encrypted, created_at
            FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 120
          ) ORDER BY id ASC
        `)
        .bind(roomId)
        .all();

      return json({
        ok: true,
        created,
        roomId,
        isPrivate: roomIsPrivate,
        clearedAt,
        peers: peers.results || [],
        messages: messages.results || [],
        serverTime: now,
      });
    }

    // 3. 增量同步（心跳 + 新消息 + 在线列表 + WebRTC 信令）
    if (path === "sync" && request.method === "POST") {
      const body = await readJsonBody(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      const nickname = String(body.nickname || "匿名极客").trim().slice(0, 32) || "匿名极客";
      const passCheck = String(body.passCheck || "").slice(0, 128);
      const afterId = Math.max(0, Number(body.afterId) || 0);
      const typing = Boolean(body.typing);
      const inCall = body.inCall ? 1 : 0;

      if (!roomId || !peerId) return json({ error: "参数不完整" }, 400);

      const auth = await verifyRoomAccess(db, roomId, passCheck);
      if (!auth.ok) return json({ error: auth.error }, auth.status);

      const typingUntil = typing ? now + 3500 : 0;
      await db
        .prepare(`
          INSERT INTO peers (room_id, peer_id, nickname, typing_until, in_call, last_seen)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(room_id, peer_id) DO UPDATE SET
            nickname = excluded.nickname,
            typing_until = excluded.typing_until,
            in_call = excluded.in_call,
            last_seen = excluded.last_seen
        `)
        .bind(roomId, peerId, nickname, typingUntil, inCall, now)
        .run();

      // 周期性清理离线成员和过期信令
      await cleanupStale(db, roomId, now);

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
            SELECT id, from_peer, to_peer, signal_type, payload, created_at
            FROM signals
            WHERE room_id = ? AND (to_peer = ? OR to_peer = '*') AND from_peer != ?
            ORDER BY id ASC LIMIT 80
          `)
          .bind(roomId, peerId, peerId),
      ]);

      const signals = signalsRes.results || [];
      // 仅删除定向发给当前 peer 的信令，避免重复处理；广播信令靠 TTL 过期
      const directIds = signals.filter((s) => s.to_peer === peerId).map((s) => s.id);
      if (directIds.length > 0) {
        const placeholders = directIds.map(() => "?").join(",");
        await db.prepare(`DELETE FROM signals WHERE id IN (${placeholders})`).bind(...directIds).run();
      }

      return json({
        ok: true,
        clearedAt: auth.room.cleared_at || 0,
        peers: peersRes.results || [],
        messages: msgsRes.results || [],
        signals,
        serverTime: now,
      });
    }

    // 4. 发送消息（文字 / 加密图片 / 加密小文件）
    if (path === "messages" && request.method === "POST") {
      const body = await readJsonBody(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      const senderName = String(body.senderName || "匿名极客").trim().slice(0, 32) || "匿名极客";
      const passCheck = String(body.passCheck || "").slice(0, 128);
      const msgType = ["text", "file", "system"].includes(body.msgType) ? body.msgType : "text";
      const payload = typeof body.payload === "string" ? body.payload : JSON.stringify(body.payload || {});
      const encrypted = body.encrypted ? 1 : 0;

      if (!roomId || !peerId || !payload) return json({ error: "消息内容不能为空" }, 400);

      const auth = await verifyRoomAccess(db, roomId, passCheck);
      if (!auth.ok) return json({ error: auth.error }, auth.status);

      const insertRes = await db
        .prepare(`
          INSERT INTO messages (room_id, peer_id, sender_name, msg_type, payload, encrypted, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .bind(roomId, peerId, senderName, msgType, payload, encrypted, now)
        .run();

      // 保持单房间最多保留最近 300 条消息，防止无限增长
      await db
        .prepare(`
          DELETE FROM messages
          WHERE room_id = ? AND id NOT IN (
            SELECT id FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT 300
          )
        `)
        .bind(roomId, roomId)
        .run();

      return json({
        ok: true,
        message: {
          id: insertRes.meta?.last_row_id,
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

    // 5. 发送 WebRTC 信令（音视频通话 / 屏幕共享 / P2P 大文件）
    if (path === "signal" && request.method === "POST") {
      const body = await readJsonBody(request);
      const roomId = validateRoomId(body.roomId);
      const fromPeer = String(body.fromPeer || "").trim().slice(0, 64);
      const toPeer = String(body.toPeer || "*").trim().slice(0, 64);
      const passCheck = String(body.passCheck || "").slice(0, 128);
      const signalType = String(body.signalType || "").trim().slice(0, 32);
      const payload = typeof body.payload === "string" ? body.payload : JSON.stringify(body.payload || {});

      if (!roomId || !fromPeer || !signalType) return json({ error: "信令参数缺失" }, 400);

      const auth = await verifyRoomAccess(db, roomId, passCheck);
      if (!auth.ok) return json({ error: auth.error }, auth.status);

      await db
        .prepare(`
          INSERT INTO signals (room_id, from_peer, to_peer, signal_type, payload, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `)
        .bind(roomId, fromPeer, toPeer, signalType, payload, now)
        .run();

      return json({ ok: true });
    }

    // 6. 离开房间
    if (path === "leave" && request.method === "POST") {
      const body = await readJsonBody(request);
      const roomId = validateRoomId(body.roomId);
      const peerId = String(body.peerId || "").trim().slice(0, 64);
      if (roomId && peerId) {
        await db.prepare("DELETE FROM peers WHERE room_id = ? AND peer_id = ?").bind(roomId, peerId).run();
      }
      return json({ ok: true });
    }

    // 7. 一键清空 / 焚毁房间聊天记录
    if (path === "clear" && request.method === "POST") {
      const body = await readJsonBody(request);
      const roomId = validateRoomId(body.roomId);
      const passCheck = String(body.passCheck || "").slice(0, 128);
      if (!roomId) return json({ error: "房间名无效" }, 400);

      const auth = await verifyRoomAccess(db, roomId, passCheck);
      if (!auth.ok) return json({ error: auth.error }, auth.status);

      const clearedAt = Math.max(now, (auth.room.cleared_at || 0) + 1);
      await db.batch([
        db.prepare("DELETE FROM messages WHERE room_id = ?").bind(roomId),
        db.prepare("UPDATE rooms SET cleared_at = ?, updated_at = ? WHERE room_id = ?").bind(clearedAt, now, roomId),
      ]);
      return json({ ok: true, clearedAt });
    }

    return json({ error: "未找到 API 路由" }, 404);
  } catch (err) {
    const status = err?.status || 500;
    return json({ error: err?.message || "服务器内部错误" }, status);
  }
}
