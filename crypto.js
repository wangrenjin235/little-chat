/**
 * 浏览器端 AES-256-GCM 端到端加密模块（基于原生 Web Crypto API）
 * - 密码仅在本地通过 PBKDF2 派生：
 *   1) passCheck：仅用于服务端验证房间密码是否正确（无法反推明文密码或解密密钥）
 *   2) aesKey：256 位 AES-GCM 密钥，永远不会离开浏览器
 */
window.ChitCrypto = (() => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function assertCryptoAvailable() {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error("当前页面非 HTTPS 环境，浏览器禁止使用端到端加密（部署到 Cloudflare 后会自动启用 HTTPS）");
    }
  }

  function bytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
  }

  function base64ToBytes(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function bytesToHex(bytes) {
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  async function deriveRoomSecrets(roomId, password) {
    assertCryptoAvailable();
    const baseKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(password),
      "PBKDF2",
      false,
      ["deriveBits", "deriveKey"]
    );

    // 1. 派生服务端校验哈希（独立盐值）
    const authBits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: enc.encode(`chitchat-auth-v1:${roomId}`),
        iterations: 100_000,
        hash: "SHA-256",
      },
      baseKey,
      256
    );
    const passCheck = bytesToHex(new Uint8Array(authBits));

    // 2. 派生浏览器本地 AES-256-GCM 加密密钥（独立盐值）
    const aesKey = await crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: enc.encode(`chitchat-aes-v1:${roomId}`),
        iterations: 100_000,
        hash: "SHA-256",
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );

    return { passCheck, aesKey };
  }

  async function encryptJSON(aesKey, data) {
    assertCryptoAvailable();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = enc.encode(JSON.stringify(data));
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      aesKey,
      plaintext
    );
    return JSON.stringify({
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(encrypted)),
    });
  }

  async function decryptJSON(aesKey, payloadStr) {
    assertCryptoAvailable();
    const parsed = typeof payloadStr === "string" ? JSON.parse(payloadStr) : payloadStr;
    const iv = base64ToBytes(parsed.iv);
    const ct = base64ToBytes(parsed.ct);
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      aesKey,
      ct
    );
    return JSON.parse(dec.decode(decrypted));
  }

  return {
    deriveRoomSecrets,
    encryptJSON,
    decryptJSON,
    bytesToBase64,
    base64ToBytes,
  };
})();
