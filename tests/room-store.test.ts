import { beforeEach, describe, expect, test } from "bun:test";
import { createPinia, setActivePinia } from "pinia";
import { createSqliteD1, type TestD1Database } from "./helpers/sqlite-d1";
import { onRequest } from "../functions/api/[[path]]";
import { resetDbCachesForTest } from "../functions/lib/db";
import {
  computeSyncDelayMs,
  extractAndClearInviteHash,
  useRoomStore,
} from "../src/stores/room";
import { useCallStore } from "../src/stores/call";

function createMemoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => m.set(k, String(v)),
    removeItem: (k: string) => m.delete(k),
    clear: () => m.clear(),
  };
}

let d1: TestD1Database;
let replacedUrls: string[] = [];

beforeEach(() => {
  setActivePinia(createPinia());
  d1 = createSqliteD1();
  resetDbCachesForTest();
  replacedUrls = [];

  Object.assign(globalThis, {
    localStorage: createMemoryStorage(),
    sessionStorage: createMemoryStorage(),
    document: {
      hidden: false,
      title: "",
      documentElement: { setAttribute() {} },
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    },
    window: {
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
      removeEventListener() {},
      location: { href: "https://chat.example.com/", search: "", hash: "" },
    },
    location: { href: "https://chat.example.com/", search: "", hash: "" },
    history: {
      replaceState(_s: unknown, _t: string, url: string) {
        replacedUrls.push(url);
      },
    },
    navigator: {
      onLine: true,
      sendBeacon: () => true,
    },
    fetch: async (url: string, opts?: RequestInit) => {
      const req = new Request(`https://chat.example.com${url}`, {
        method: opts?.method || "GET",
        headers: (opts?.headers as Record<string, string>) || {},
        body: opts?.body as string | undefined,
      });
      return onRequest({
        request: req,
        env: { DB: d1 as unknown as D1Database },
      } as Parameters<typeof onRequest>[0]);
    },
  });
});

describe("room store and adaptive sync", () => {
  test("extractAndClearInviteHash decodes URL-unsafe/Unicode passwords and clears hash immediately", () => {
    const secret = "密码+1/2=3%#abc";
    const encoded = `#k=${encodeURIComponent(secret)}`;
    const parsed = extractAndClearInviteHash(
      encoded,
      `https://chat.example.com/?room=test&private=1${encoded}`,
      (nextUrl) => replacedUrls.push(nextUrl)
    );
    expect(parsed).toBe(secret);
    expect(replacedUrls).toEqual(["https://chat.example.com/?room=test&private=1"]);
  });

  test("computeSyncDelayMs implements adaptive polling and error backoff", () => {
    expect(
      computeSyncDelayMs({ idleMs: 5_000, hidden: false, inCall: false, typing: false, consecutiveErrors: 0 })
    ).toBe(1200);
    expect(
      computeSyncDelayMs({ idleMs: 30_000, hidden: false, inCall: false, typing: false, consecutiveErrors: 0 })
    ).toBe(2500);
    expect(
      computeSyncDelayMs({ idleMs: 70_000, hidden: false, inCall: false, typing: false, consecutiveErrors: 0 })
    ).toBe(4000);
    expect(
      computeSyncDelayMs({ idleMs: 70_000, hidden: false, inCall: true, typing: false, consecutiveErrors: 0 })
    ).toBe(1200);
    expect(
      computeSyncDelayMs({ idleMs: 0, hidden: true, inCall: false, typing: false, consecutiveErrors: 0 })
    ).toBe(5000);
    expect(
      computeSyncDelayMs({ idleMs: 0, hidden: false, inCall: false, typing: false, consecutiveErrors: 1 })
    ).toBe(2000);
    expect(
      computeSyncDelayMs({ idleMs: 0, hidden: false, inCall: false, typing: false, consecutiveErrors: 2 })
    ).toBe(4000);
    expect(
      computeSyncDelayMs({ idleMs: 0, hidden: false, inCall: false, typing: false, consecutiveErrors: 5 })
    ).toBe(15000);
  });

  test("aggregates reactions, handles single-message recall, and exports decrypted history", async () => {
    const room = useRoomStore();
    await room.joinRoom({
      roomId: "agg-room",
      nickname: "Alice",
      isPrivate: true,
      password: "StrongPassword1",
      ttlHours: 6,
      autoStartSync: false,
    });

    await room.sendText("第一条消息");
    await room.sendText("第二条要撤回的消息");
    expect(room.messages).toHaveLength(2);
    const firstId = room.messages[0].id;
    const secondId = room.messages[1].id;

    // Toggle reaction add -> remove
    await room.toggleReaction(firstId, "👍");
    expect(room.messages[0].reactions["👍"]).toEqual([room.peerId]);
    await room.toggleReaction(firstId, "👍");
    expect(room.messages[0].reactions["👍"] || []).toEqual([]);

    // Recall second message
    await room.recallMessage(secondId);
    expect(room.messages[1].recalled).toBe(true);
    expect(room.messages[1].text).toBe("");

    // Export markdown & txt
    const md = room.exportHistory("md");
    expect(md).toContain("第一条消息");
    expect(md).toContain("已撤回");
    expect(md).not.toContain("第二条要撤回的消息");

    const txt = room.exportHistory("txt");
    expect(txt).toContain("第一条消息");
  });

  test("encrypts private-room WebRTC signaling payloads end-to-end and decrypts on receive", async () => {
    const room = useRoomStore();
    const call = useCallStore();
    await room.joinRoom({
      roomId: "e2e-sig-room",
      nickname: "Alice",
      isPrivate: true,
      password: "SigPassword99",
      ttlHours: 24,
      autoStartSync: false,
    });

    await room.sendEncryptedSignal("p_bob", "call-offer", { sdp: { type: "offer", sdp: "secret-ip-candidate" } });

    const row = d1.db
      .query("SELECT encrypted, payload, signal_type, from_peer, to_peer, id, created_at FROM signals LIMIT 1")
      .get() as {
      id: number;
      from_peer: string;
      to_peer: string;
      signal_type: string;
      payload: string;
      encrypted: number;
      created_at: number;
    };

    expect(row.encrypted).toBe(1);
    expect(row.payload).not.toContain("secret-ip-candidate");

    const decrypted = await room.decryptSignalPayload(row);
    expect((decrypted.sdp as { sdp: string }).sdp).toBe("secret-ip-candidate");
    expect(call.inCall).toBe(false);
  });

  test("syncs remote clear without losing post-clear messages and ignores stale in-flight sync", async () => {
    const room = useRoomStore();
    await room.joinRoom({
      roomId: "clear-sync",
      nickname: "Alice",
      isPrivate: false,
      password: "",
      ttlHours: 24,
      autoStartSync: false,
    });
    await room.sendText("old msg");
    expect(room.messages).toHaveLength(1);

    // Simulate remote clear + immediate new message arriving in same sync response
    await room.applySyncResponse({
      ok: true,
      clearedAt: 5000,
      ttlHours: 24,
      peers: [{ peer_id: room.peerId, nickname: "Alice", typing_until: 0, in_call: 0 }],
      messages: [
        {
          id: 99,
          peer_id: "p_other",
          sender_name: "Bob",
          msg_type: "text",
          payload: JSON.stringify({ text: "brand new" }),
          encrypted: 0,
          created_at: 5001,
        },
      ],
      signals: [],
      serverTime: 5002,
    });

    expect(room.messages).toHaveLength(1);
    expect(room.messages[0].text).toBe("brand new");

    // Stale in-flight sync with clearedAt < 5000 must be ignored
    await room.applySyncResponse({
      ok: true,
      clearedAt: 0,
      ttlHours: 24,
      peers: [{ peer_id: room.peerId, nickname: "Alice", typing_until: 0, in_call: 0 }],
      messages: [
        {
          id: 50,
          peer_id: "p_other",
          sender_name: "Bob",
          msg_type: "text",
          payload: JSON.stringify({ text: "ghost" }),
          encrypted: 0,
          created_at: 4000,
        },
      ],
      signals: [],
      serverTime: 4001,
    });

    expect(room.messages.some((m) => m.text === "ghost")).toBe(false);
  });

  test("sending a message does NOT advance lastMsgId past unseen concurrent messages from other peers", async () => {
    const room = useRoomStore();
    await room.joinRoom({
      roomId: "concurrent-room",
      nickname: "Alice",
      isPrivate: false,
      password: "",
      ttlHours: 24,
      autoStartSync: false,
    });
    expect(room.lastMsgId).toBe(0);

    // Bob inserts message directly in DB (id = 1) while Alice hasn't synced yet
    const bobJoin = await onRequest({
      request: new Request("https://chat.example.com/api/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId: "concurrent-room", peerId: "p_bob", nickname: "Bob", isPrivate: false }),
      }),
      env: { DB: d1 as unknown as D1Database },
    } as Parameters<typeof onRequest>[0]);
    const bobJoinData = (await bobJoin.json()) as { peerToken?: string };

    await onRequest({
      request: new Request("https://chat.example.com/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: "concurrent-room",
          peerId: "p_bob",
          peerToken: bobJoinData.peerToken,
          senderName: "Bob",
          msgType: "text",
          payload: JSON.stringify({ text: "Bob concurrent msg" }),
          encrypted: 0,
        }),
      }),
      env: { DB: d1 as unknown as D1Database },
    } as Parameters<typeof onRequest>[0]);

    // Alice sends her message (gets id = 2)
    await room.sendText("Alice msg");
    // lastMsgId MUST remain 0 so next sync fetches Bob's id = 1!
    expect(room.lastMsgId).toBe(0);

    // Trigger sync -> Alice receives Bob's message (id = 1) and does not duplicate her own (id = 2)
    await room.runSyncOnceForTest();
    expect(room.messages.some((m) => m.text === "Bob concurrent msg")).toBe(true);
    expect(room.messages.filter((m) => m.text === "Alice msg")).toHaveLength(1);
    expect(room.lastMsgId).toBe(2);
  });

  test("ignores failed signal decryption, guards in-flight sync across leaveRoom, and clears URL room query on leave", async () => {
    const room = useRoomStore();
    await room.joinRoom({
      roomId: "epoch-room",
      nickname: "Alice",
      isPrivate: true,
      password: "PasswordEpoch1",
      ttlHours: 24,
      autoStartSync: false,
    });

    // Corrupted encrypted signal must decrypt to null (dropped, not {})
    const badDecrypted = await room.decryptSignalPayload({
      id: 1,
      from_peer: "p_x",
      to_peer: "*",
      signal_type: "call-leave",
      payload: JSON.stringify({ iv: "AAAA", ct: "corrupted" }),
      encrypted: 1,
      created_at: Date.now(),
    });
    expect(badDecrypted).toBeNull();

    // Leave room clears ?room and ?private from URL so Lobby doesn't falsely show invite banner
    replacedUrls.length = 0;
    (globalThis.location as { href: string }).href = "https://chat.example.com/?room=epoch-room&private=1";
    await room.leaveRoom();
    expect(replacedUrls.some((u) => !u.includes("room="))).toBe(true);

    // Late sync response from left room must not repopulate messages
    await room.applySyncResponse({
      ok: true,
      clearedAt: 9999,
      ttlHours: 24,
      peers: [{ peer_id: "p_x", nickname: "Ghost", typing_until: 0, in_call: 0 }],
      messages: [
        {
          id: 7,
          peer_id: "p_x",
          sender_name: "Ghost",
          msg_type: "text",
          payload: JSON.stringify({ text: "leaked" }),
          encrypted: 0,
          created_at: Date.now(),
        },
      ],
      signals: [],
      serverTime: Date.now(),
    });
    expect(room.messages).toHaveLength(0);
  });

  test("sendPendingAttachments retains unsent attachments when an earlier upload fails", async () => {
    const room = useRoomStore();
    await room.joinRoom({
      roomId: "attach-keep",
      nickname: "Alice",
      isPrivate: false,
      password: "",
      ttlHours: 24,
      autoStartSync: false,
    });
    // Oversized file (> 1MB) with no other peer online -> P2P fails
    const big1 = new File([new Uint8Array(1_200_000)], "big1.bin", { type: "application/octet-stream" });
    const small2 = new File(["ok"], "small2.txt", { type: "text/plain" });
    room.addPendingFiles([big1, small2]);
    expect(room.pendingAttachments).toHaveLength(2);

    const ok = await room.sendPendingAttachments("caption text");
    expect(ok).toBe(false);
    expect(room.pendingAttachments).toHaveLength(2);
  });
});
