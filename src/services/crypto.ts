const enc = new TextEncoder();
const dec = new TextDecoder();

function getSubtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error(
      "当前页面非 HTTPS 环境，浏览器禁止使用端到端加密（部署到 Cloudflare Pages 后将自动启用 HTTPS）"
    );
  }
  return c.subtle;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface RoomSecrets {
  passCheck: string;
  aesKey: CryptoKey;
}

export async function deriveRoomSecrets(
  roomId: string,
  password: string
): Promise<RoomSecrets> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits", "deriveKey"]
  );

  // 1. 服务端校验哈希（独立盐值，保持与既有协议兼容）
  const authBits = await subtle.deriveBits(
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

  // 2. 浏览器本地 AES-256-GCM 密钥（不可导出，永不离开浏览器）
  const aesKey = await subtle.deriveKey(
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

export async function encryptJSON(
  aesKey: CryptoKey,
  data: unknown
): Promise<string> {
  const subtle = getSubtle();
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = enc.encode(JSON.stringify(data));
  const encrypted = await subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    plaintext
  );
  return JSON.stringify({
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(encrypted)),
  });
}

export async function decryptJSON<T = unknown>(
  aesKey: CryptoKey,
  payloadStr: string
): Promise<T> {
  const subtle = getSubtle();
  const parsed = JSON.parse(payloadStr) as { iv: string; ct: string };
  const iv = base64ToBytes(parsed.iv);
  const ct = base64ToBytes(parsed.ct);
  const decrypted = await subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    aesKey,
    ct as BufferSource
  );
  return JSON.parse(dec.decode(decrypted)) as T;
}

export function generateStrongPassword(length = 10): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const arr = new Uint32Array(length);
  globalThis.crypto.getRandomValues(arr);
  let pwd = "";
  for (let i = 0; i < arr.length; i++) {
    pwd += chars[arr[i] % chars.length];
  }
  return pwd;
}
