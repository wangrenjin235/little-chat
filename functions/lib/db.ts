import {
  GLOBAL_CLEANUP_INTERVAL_MS,
  HEARTBEAT_WRITE_INTERVAL_MS,
  PEER_TTL_MS,
  RATE_LIMIT_MAX_FAILS,
  RATE_LIMIT_WINDOW_MS,
  ROOM_CLEANUP_INTERVAL_MS,
  SIGNAL_TTL_MS,
  type TtlHours,
} from "../../shared/protocol";

let schemaReady = false;
const lastRoomCleanup = new Map<string, number>();
let lastGlobalCleanup = 0;

export function resetDbCachesForTest(): void {
  schemaReady = false;
  lastRoomCleanup.clear();
  lastGlobalCleanup = 0;
}

async function addColumnIfMissing(
  db: D1Database,
  table: string,
  column: string,
  definition: string
): Promise<void> {
  const cols = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  const exists = (cols.results || []).some((c) => c.name === column);
  if (!exists) {
    try {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
    } catch (err) {
      if (!String((err as Error)?.message || "").includes("duplicate column")) {
        throw err;
      }
    }
  }
}

export async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;

  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS rooms (
        room_id TEXT PRIMARY KEY,
        is_private INTEGER NOT NULL DEFAULT 0,
        pass_check TEXT,
        ttl_hours INTEGER NOT NULL DEFAULT 24,
        cleared_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS peers (
        room_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        peer_token TEXT,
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
      CREATE INDEX IF NOT EXISTS idx_messages_room_created ON messages (room_id, created_at)
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS signals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        from_peer TEXT NOT NULL,
        to_peer TEXT NOT NULL,
        signal_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_signals_target ON signals (room_id, to_peer, id)
    `),
    db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_signals_created ON signals (created_at)
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS rate_limits (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        window_until INTEGER NOT NULL
      )
    `),
  ]);

  // 自动迁移旧版 D1 数据库
  await addColumnIfMissing(db, "rooms", "ttl_hours", "INTEGER NOT NULL DEFAULT 24");
  await addColumnIfMissing(db, "rooms", "cleared_at", "INTEGER NOT NULL DEFAULT 0");
  await addColumnIfMissing(db, "peers", "peer_token", "TEXT");
  await addColumnIfMissing(db, "signals", "encrypted", "INTEGER NOT NULL DEFAULT 0");

  schemaReady = true;
}

export async function maybeCleanupRoom(
  db: D1Database,
  roomId: string,
  ttlHours: TtlHours,
  now: number,
  force = false
): Promise<void> {
  const prev = lastRoomCleanup.get(roomId) || 0;
  if (!force && now - prev < ROOM_CLEANUP_INTERVAL_MS) return;
  lastRoomCleanup.set(roomId, now);

  const peerCutoff = now - PEER_TTL_MS;
  const msgCutoff = now - ttlHours * 3600_000;
  await db.batch([
    db.prepare("DELETE FROM peers WHERE room_id = ? AND last_seen < ?").bind(roomId, peerCutoff),
    db.prepare("DELETE FROM messages WHERE room_id = ? AND created_at < ?").bind(roomId, msgCutoff),
  ]);
}

export async function maybeCleanupGlobal(
  db: D1Database,
  now: number,
  force = false
): Promise<void> {
  if (!force && now - lastGlobalCleanup < GLOBAL_CLEANUP_INTERVAL_MS) return;
  lastGlobalCleanup = now;

  const signalCutoff = now - SIGNAL_TTL_MS;
  await db.batch([
    db.prepare("DELETE FROM signals WHERE created_at < ?").bind(signalCutoff),
    db.prepare("DELETE FROM rate_limits WHERE window_until < ?").bind(now),
    db
      .prepare(`
        DELETE FROM rooms
        WHERE (? - updated_at) > (ttl_hours * 3600000)
          AND NOT EXISTS (SELECT 1 FROM peers WHERE peers.room_id = rooms.room_id)
          AND NOT EXISTS (SELECT 1 FROM messages WHERE messages.room_id = rooms.room_id)
      `)
      .bind(now),
  ]);
}

export interface StoredPeerState {
  peer_token?: string | null;
  nickname: string;
  typing_until: number;
  in_call: number;
  last_seen: number;
}

export interface IncomingPeerState {
  nickname: string;
  typing: boolean;
  inCall: number;
}

export function shouldWriteHeartbeat(
  existing: StoredPeerState | null,
  next: IncomingPeerState,
  now: number
): boolean {
  if (!existing) return true;
  if (existing.nickname !== next.nickname) return true;
  if (existing.in_call !== next.inCall) return true;
  if (next.typing) return true;
  if (existing.typing_until > now) return true; // 刚停止输入需要清零 typing_until
  if (now - existing.last_seen >= HEARTBEAT_WRITE_INTERVAL_MS) return true;
  return false;
}

export async function checkRateLimit(
  db: D1Database,
  key: string,
  now: number
): Promise<{ blocked: boolean; retryAfterSec: number }> {
  const row = await db
    .prepare("SELECT count, window_until FROM rate_limits WHERE key = ?")
    .bind(key)
    .first<{ count: number; window_until: number }>();

  if (!row || row.window_until <= now) {
    return { blocked: false, retryAfterSec: 0 };
  }
  if (row.count >= RATE_LIMIT_MAX_FAILS) {
    return {
      blocked: true,
      retryAfterSec: Math.max(1, Math.ceil((row.window_until - now) / 1000)),
    };
  }
  return { blocked: false, retryAfterSec: 0 };
}

export async function recordRateLimitFailure(
  db: D1Database,
  key: string,
  now: number
): Promise<void> {
  const row = await db
    .prepare("SELECT count, window_until FROM rate_limits WHERE key = ?")
    .bind(key)
    .first<{ count: number; window_until: number }>();

  if (!row || row.window_until <= now) {
    await db
      .prepare(
        `INSERT INTO rate_limits (key, count, window_until) VALUES (?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET count = 1, window_until = excluded.window_until`
      )
      .bind(key, now + RATE_LIMIT_WINDOW_MS)
      .run();
  } else {
    await db
      .prepare("UPDATE rate_limits SET count = count + 1 WHERE key = ?")
      .bind(key)
      .run();
  }
}

export async function clearRateLimit(db: D1Database, key: string): Promise<void> {
  await db.prepare("DELETE FROM rate_limits WHERE key = ?").bind(key).run();
}
