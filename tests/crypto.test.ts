import { describe, expect, test } from "bun:test";
import {
  deriveRoomSecrets,
  encryptJSON,
  decryptJSON,
  generateStrongPassword,
} from "../src/services/crypto";

describe("crypto service", () => {
  test("deriveRoomSecrets uses v1 salt compatibility and produces deterministic passCheck", async () => {
    const a = await deriveRoomSecrets("room-alpha", "Secret123!");
    const b = await deriveRoomSecrets("room-alpha", "Secret123!");
    const differentRoom = await deriveRoomSecrets("room-beta", "Secret123!");

    expect(a.passCheck).toBe(b.passCheck);
    expect(a.passCheck).toMatch(/^[0-9a-f]{64}$/);
    expect(a.passCheck).not.toBe(differentRoom.passCheck);
    expect(a.aesKey.extractable).toBe(false);
    expect(a.aesKey.algorithm.name).toBe("AES-GCM");
  });

  test("encryptJSON and decryptJSON round-trip Unicode payloads with unique random IVs", async () => {
    const { aesKey } = await deriveRoomSecrets("中文房间-01", "密码🔐+#%");
    const sample = {
      text: "你好世界 🚀 `code`",
      replyTo: { id: 12, senderName: "极客", preview: "引用测试" },
    };

    const ct1 = await encryptJSON(aesKey, sample);
    const ct2 = await encryptJSON(aesKey, sample);
    expect(ct1).not.toBe(ct2); // unique random 12-byte IV

    const parsed1 = JSON.parse(ct1);
    expect(typeof parsed1.iv).toBe("string");
    expect(typeof parsed1.ct).toBe("string");

    const dec1 = await decryptJSON<typeof sample>(aesKey, ct1);
    const dec2 = await decryptJSON<typeof sample>(aesKey, ct2);
    expect(dec1).toEqual(sample);
    expect(dec2).toEqual(sample);
  });

  test("decryptJSON rejects wrong room key or tampered ciphertext", async () => {
    const k1 = await deriveRoomSecrets("room-1", "pwd-A");
    const k2 = await deriveRoomSecrets("room-1", "pwd-B");
    const encrypted = await encryptJSON(k1.aesKey, { text: "secret" });

    await expect(decryptJSON(k2.aesKey, encrypted)).rejects.toThrow();

    const parsed = JSON.parse(encrypted);
    parsed.ct = "AAAA" + parsed.ct.slice(4);
    await expect(decryptJSON(k1.aesKey, JSON.stringify(parsed))).rejects.toThrow();
  });

  test("generateStrongPassword creates alphanumeric password of requested length", () => {
    const p1 = generateStrongPassword(12);
    const p2 = generateStrongPassword(12);
    expect(p1).toHaveLength(12);
    expect(p1).toMatch(/^[A-Za-z0-9]+$/);
    expect(p1).not.toBe(p2);
  });
});
