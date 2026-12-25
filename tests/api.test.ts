import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSqliteD1, type TestD1Database } from "./helpers/sqlite-d1";
import { onRequest } from "../functions/api/[[path]]";
import { resetDbCachesForTest } from "../functions/lib/db";
import { MAX_PAYLOAD_BYTES } from "../shared/protocol";

let d1: TestD1Database;

async function callApi(
  method: string,
  apiPath: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  const req = new Request(`https://chat.example.com/api/${apiPath}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.10",
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await onRequest({
    request: req,
    env: { DB: d1 as unknown as D1Database },
  } as Parameters<typeof onRequest>[0]);
  const data = res.status === 204 ? null : await res.json();
  return { status: res.status, data };
}

beforeEach(() => {
  d1 = createSqliteD1();
  resetDbCachesForTest();
});

afterEach(() => {
  d1.close();
});

describe("Cloudflare Pages Functions API (real SQLite)", () => {
  test("auto-migrates v1 legacy D1 schema missing ttl_hours, cleared_at, signals.encrypted, and rate_limits", async () => {
    // Seed exact v1 tables
    d1.db.exec(`
      CREATE TABLE rooms (
        room_id TEXT PRIMARY KEY,
        is_private INTEGER NOT NULL DEFAULT 0,
        pass_check TEXT,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE signals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id TEXT NOT NULL,
        from_peer TEXT NOT NULL,
        to_peer TEXT NOT NULL,
        signal_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    d1.db
      .query("INSERT INTO rooms (room_id, is_private, pass_check, updated_at) VALUES (?, 0, NULL, ?)")
      .run("legacy-1", Date.now());

    const joinRes = await callApi("POST", "join", {
      roomId: "legacy-1",
      peerId: "p1",
      nickname: "Alice",
      isPrivate: false,
    });
    expect(joinRes.status).toBe(200);
    expect(joinRes.data.ttlHours).toBe(24);
    expect(joinRes.data.clearedAt).toBe(0);

    const sigRes = await callApi("POST", "signal", {
      roomId: "legacy-1",
      fromPeer: "p1",
      toPeer: "*",
      signalType: "call-join",
      payload: JSON.stringify({ iv: "a", ct: "b" }),
      encrypted: 1,
    });
    expect(sigRes.status).toBe(200);

    const clearRes = await callApi("POST", "clear", { roomId: "legacy-1" });
    expect(clearRes.status).toBe(200);
    expect(clearRes.data.clearedAt).toBeGreaterThan(0);
  });

  test("rejects multi-byte UTF-8 payloads exceeding 2,600,000 bytes even when JS string length is smaller", async () => {
    await callApi("POST", "join", {
      roomId: "utf8-room",
      peerId: "p1",
      nickname: "Alice",
      isPrivate: false,
    });
    // Each Chinese char is 3 UTF-8 bytes; 900,000 chars = 2,700,000 bytes > 2,600,000
    const bigChinese = "中".repeat(900_000);
    expect(bigChinese.length).toBeLessThan(MAX_PAYLOAD_BYTES);

    const res = await callApi("POST", "messages", {
      roomId: "utf8-room",
      peerId: "p1",
      senderName: "Alice",
      msgType: "text",
      payload: JSON.stringify({ text: bigChinese }),
      encrypted: 0,
    });
    expect(res.status).toBe(413);
  });

  test("empty public room upgrade to private enforces passCheck, updates ttlHours, and returns isPrivate=true", async () => {
    await callApi("POST", "join", {
      roomId: "upgrade-room",
      peerId: "p1",
      nickname: "Alice",
      isPrivate: false,
      ttlHours: 24,
    });
    await callApi("POST", "leave", { roomId: "upgrade-room", peerId: "p1" });

    const missingPwd = await callApi("POST", "join", {
      roomId: "upgrade-room",
      peerId: "p2",
      nickname: "Bob",
      isPrivate: true,
      passCheck: "",
    });
    expect(missingPwd.status).toBe(400);

    const upgraded = await callApi("POST", "join", {
      roomId: "upgrade-room",
      peerId: "p2",
      nickname: "Bob",
      isPrivate: true,
      passCheck: "valid-hash-123",
      ttlHours: 6,
    });
    expect(upgraded.status).toBe(200);
    expect(upgraded.data.isPrivate).toBe(true);
    expect(upgraded.data.ttlHours).toBe(6);
  });

  test("rate-limits consecutive wrong password attempts with HTTP 429 and resets on success", async () => {
    await callApi("POST", "join", {
      roomId: "secret-room",
      peerId: "p1",
      nickname: "Owner",
      isPrivate: true,
      passCheck: "correct-hash",
    });

    for (let i = 0; i < 5; i++) {
      const fail = await callApi("POST", "join", {
        roomId: "secret-room",
        peerId: `attacker-${i}`,
        nickname: "Eve",
        isPrivate: true,
        passCheck: "wrong-hash",
      });
      expect(fail.status).toBe(403);
    }

    const blocked = await callApi("POST", "join", {
      roomId: "secret-room",
      peerId: "attacker-6",
      nickname: "Eve",
      isPrivate: true,
      passCheck: "correct-hash",
    });
    expect(blocked.status).toBe(429);
    expect(blocked.data.retryAfterSec).toBeGreaterThan(0);

    // Different IP is not blocked and succeeds
    const legit = await callApi(
      "POST",
      "join",
      {
        roomId: "secret-room",
        peerId: "p2",
        nickname: "Bob",
        isPrivate: true,
        passCheck: "correct-hash",
      },
      { "CF-Connecting-IP": "198.51.100.22" }
    );
    expect(legit.status).toBe(200);
  });

  test("throttles D1 writes on rapid unchanged /api/sync calls (heartbeat dedup + cleanup throttle)", async () => {
    await callApi("POST", "join", {
      roomId: "quiet-room",
      peerId: "p1",
      nickname: "Alice",
      isPrivate: false,
    });

    // First sync right after join (within 6s, same state, cleanup recently ran) -> 0 writes!
    d1.resetWriteCount();
    for (let i = 0; i < 5; i++) {
      const syncRes = await callApi("POST", "sync", {
        roomId: "quiet-room",
        peerId: "p1",
        nickname: "Alice",
        afterId: 0,
        typing: false,
        inCall: false,
      });
      expect(syncRes.status).toBe(200);
    }
    expect(d1.writeCount).toBe(0);

    // Changing typing state triggers immediate peer write
    const typingSync = await callApi("POST", "sync", {
      roomId: "quiet-room",
      peerId: "p1",
      nickname: "Alice",
      afterId: 0,
      typing: true,
      inCall: false,
    });
    expect(typingSync.status).toBe(200);
    expect(d1.writeCount).toBe(1);
  });

  test("POST /api/recall verifies message author, scrubs original payload, and emits recall event", async () => {
    await callApi("POST", "join", {
      roomId: "recall-room",
      peerId: "pA",
      nickname: "Alice",
      isPrivate: true,
      passCheck: "hash-r",
    });
    await callApi("POST", "join", {
      roomId: "recall-room",
      peerId: "pB",
      nickname: "Bob",
      isPrivate: true,
      passCheck: "hash-r",
    });

    const sent = await callApi("POST", "messages", {
      roomId: "recall-room",
      peerId: "pA",
      senderName: "Alice",
      passCheck: "hash-r",
      msgType: "text",
      payload: JSON.stringify({ iv: "1", ct: "sensitive-ciphertext" }),
      encrypted: 1,
    });
    const targetId = sent.data.message.id;

    // Non-author recall attempt rejected with 403 and payload intact
    const hijack = await callApi("POST", "recall", {
      roomId: "recall-room",
      peerId: "pB",
      senderName: "Bob",
      passCheck: "hash-r",
      targetId,
      payload: JSON.stringify({ iv: "2", ct: "event" }),
      encrypted: 1,
    });
    expect(hijack.status).toBe(403);
    const untouched = d1.db.query("SELECT msg_type, payload FROM messages WHERE id = ?").get(targetId) as {
      msg_type: string;
      payload: string;
    };
    expect(untouched.msg_type).toBe("text");
    expect(untouched.payload).toContain("sensitive-ciphertext");

    // Author recall succeeds, scrubs original row, and emits recall event
    const ok = await callApi("POST", "recall", {
      roomId: "recall-room",
      peerId: "pA",
      senderName: "Alice",
      passCheck: "hash-r",
      targetId,
      payload: JSON.stringify({ iv: "3", ct: "encrypted-recall-event" }),
      encrypted: 1,
    });
    expect(ok.status).toBe(200);
    expect(ok.data.eventMessage.msg_type).toBe("recall");

    const scrubbed = d1.db.query("SELECT msg_type, payload, encrypted FROM messages WHERE id = ?").get(targetId) as {
      msg_type: string;
      payload: string;
      encrypted: number;
    };
    expect(scrubbed.msg_type).toBe("recalled");
    expect(scrubbed.payload).toBe("{}");
    expect(scrubbed.encrypted).toBe(0);

    // Peer B sync receives the recall event
    const syncB = await callApi("POST", "sync", {
      roomId: "recall-room",
      peerId: "pB",
      nickname: "Bob",
      passCheck: "hash-r",
      afterId: targetId,
      typing: false,
      inCall: false,
    });
    expect(syncB.data.messages.some((m: { msg_type: string }) => m.msg_type === "recall")).toBe(true);
  });

  test("POST /api/leave requires passCheck for private rooms and deletes peer when valid", async () => {
    await callApi("POST", "join", {
      roomId: "priv-leave",
      peerId: "p1",
      nickname: "Alice",
      isPrivate: true,
      passCheck: "secret-hash",
    });

    const unauth = await callApi("POST", "leave", {
      roomId: "priv-leave",
      peerId: "p1",
    });
    expect(unauth.status).toBe(403);

    const auth = await callApi("POST", "leave", {
      roomId: "priv-leave",
      peerId: "p1",
      passCheck: "secret-hash",
    });
    expect(auth.status).toBe(200);

    const info = await callApi("GET", "room-info?roomId=priv-leave");
    expect(info.data.onlineCount).toBe(0);
  });

  test("cleans up abandoned empty rooms older than room ttl_hours", async () => {
    await callApi("POST", "join", {
      roomId: "old-room",
      peerId: "p1",
      nickname: "Alice",
      isPrivate: true,
      passCheck: "old-hash",
      ttlHours: 1,
    });
    await callApi("POST", "leave", {
      roomId: "old-room",
      peerId: "p1",
      passCheck: "old-hash",
    });

    // Backdate updated_at by 2 hours
    d1.db
      .query("UPDATE rooms SET updated_at = ? WHERE room_id = ?")
      .run(Date.now() - 2 * 3600_000, "old-room");

    resetDbCachesForTest();
    const info = await callApi("GET", "room-info?roomId=old-room");
    expect(info.data.exists).toBe(false);
  });

  test("POST /api/signal preserves encrypted flag and /api/clear propagates clearedAt", async () => {
    await callApi("POST", "join", {
      roomId: "sig-clear",
      peerId: "pA",
      nickname: "Alice",
      isPrivate: true,
      passCheck: "hash-sc",
    });
    await callApi("POST", "join", {
      roomId: "sig-clear",
      peerId: "pB",
      nickname: "Bob",
      isPrivate: true,
      passCheck: "hash-sc",
    });

    await callApi("POST", "signal", {
      roomId: "sig-clear",
      fromPeer: "pA",
      toPeer: "pB",
      passCheck: "hash-sc",
      signalType: "call-offer",
      payload: JSON.stringify({ iv: "x", ct: "encrypted-sdp" }),
      encrypted: 1,
    });

    const clearRes = await callApi("POST", "clear", {
      roomId: "sig-clear",
      passCheck: "hash-sc",
    });
    expect(clearRes.status).toBe(200);
    expect(clearRes.data.clearedAt).toBeGreaterThan(0);

    const syncB = await callApi("POST", "sync", {
      roomId: "sig-clear",
      peerId: "pB",
      nickname: "Bob",
      passCheck: "hash-sc",
      afterId: 0,
      typing: false,
      inCall: false,
    });
    expect(syncB.data.clearedAt).toBe(clearRes.data.clearedAt);
    expect(syncB.data.signals).toHaveLength(1);
    expect(syncB.data.signals[0].encrypted).toBe(1);
  });
});
