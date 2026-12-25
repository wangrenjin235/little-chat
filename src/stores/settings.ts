import { defineStore } from "pinia";
import { ref } from "vue";
import type { TtlHours } from "../../shared/protocol";
import { requestNotificationPermission } from "../services/notify";

export interface RecentRoom {
  roomId: string;
  isPrivate: boolean;
  ttlHours?: TtlHours;
  ts: number;
}

export function isTouchDevice(): boolean {
  if (typeof window === "undefined") return false;
  return (
    Boolean(window.matchMedia?.("(max-width: 820px)")?.matches) ||
    "ontouchstart" in window
  );
}

export function generateRandomNick(): string {
  const adj = ["星河", "清风", "量子", "极光", "漫游", "云端", "微光", "像素", "深海", "流萤"];
  const noun = ["旅人", "猫头鹰", "极客", "白鲸", "代码手", "冲浪者", "探索者", "海豚", "黑客", "飞行员"];
  return adj[Math.floor(Math.random() * adj.length)] + noun[Math.floor(Math.random() * noun.length)];
}

export function generateRandomRoom(): string {
  const words = ["alpha", "nova", "echo", "zen", "pulse", "orbit", "pixel", "spark", "cloud", "wave"];
  const w = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${w}-${num}`;
}

export function getAvatarColor(name: string): string {
  const palette = [
    "#2563eb",
    "#0891b2",
    "#059669",
    "#7c3aed",
    "#db2777",
    "#d97706",
    "#dc2626",
    "#4f46e5",
  ];
  let hash = 0;
  const str = String(name || "?");
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length];
}

export function getInitial(name: string): string {
  const cleaned = String(name || "?").trim();
  return cleaned ? cleaned.slice(0, 1).toUpperCase() : "?";
}

export function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toTimeString().slice(0, 5);
}

export function formatDateDivider(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return "今天";
  const yesterday = new Date(now.getTime() - 86_400_000);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return "昨天";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(key: string, val: string): void {
  try {
    localStorage.setItem(key, val);
  } catch {
    // ignore storage quota errors
  }
}

function safeRemoveItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export const useSettingsStore = defineStore("settings", () => {
  const theme = ref<"dark" | "light">(
    safeGetItem("chitchat-theme") === "light" ? "light" : "dark"
  );
  const soundOn = ref<boolean>(safeGetItem("chitchat-sound") !== "0");
  const desktopNotify = ref<boolean>(safeGetItem("chitchat-notify") === "1");
  const enterToSend = ref<boolean>(
    safeGetItem("chitchat-enter-send") !== null
      ? safeGetItem("chitchat-enter-send") === "1"
      : !isTouchDevice()
  );
  const nickname = ref<string>(safeGetItem("chitchat-nick") || generateRandomNick());
  const customIceRaw = ref<string>(safeGetItem("chitchat-ice-servers") || "");
  const recentRooms = ref<RecentRoom[]>(loadRecentRooms());

  function loadRecentRooms(): RecentRoom[] {
    try {
      const parsed = JSON.parse(safeGetItem("chitchat-recent") || "[]");
      return Array.isArray(parsed) ? (parsed as RecentRoom[]) : [];
    } catch {
      return [];
    }
  }

  function applyTheme(next: "dark" | "light") {
    theme.value = next;
    safeSetItem("chitchat-theme", next);
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", next);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "dark" ? "#0b101b" : "#ffffff");
    }
  }

  function toggleTheme() {
    applyTheme(theme.value === "dark" ? "light" : "dark");
  }

  function toggleSound(): boolean {
    soundOn.value = !soundOn.value;
    safeSetItem("chitchat-sound", soundOn.value ? "1" : "0");
    return soundOn.value;
  }

  async function toggleDesktopNotify(): Promise<{ enabled: boolean; denied: boolean }> {
    if (!desktopNotify.value) {
      const perm = await requestNotificationPermission();
      if (perm !== "granted") {
        desktopNotify.value = false;
        safeSetItem("chitchat-notify", "0");
        return { enabled: false, denied: true };
      }
      desktopNotify.value = true;
      safeSetItem("chitchat-notify", "1");
      return { enabled: true, denied: false };
    }
    desktopNotify.value = false;
    safeSetItem("chitchat-notify", "0");
    return { enabled: false, denied: false };
  }

  function toggleEnterToSend(): boolean {
    enterToSend.value = !enterToSend.value;
    safeSetItem("chitchat-enter-send", enterToSend.value ? "1" : "0");
    return enterToSend.value;
  }

  function setNickname(next: string) {
    const cleaned = next.trim().slice(0, 24);
    if (!cleaned) return;
    nickname.value = cleaned;
    safeSetItem("chitchat-nick", cleaned);
  }

  function saveRecentRoom(roomId: string, isPrivate: boolean, ttlHours: TtlHours = 24) {
    const filtered = recentRooms.value.filter((r) => r.roomId !== roomId);
    filtered.unshift({ roomId, isPrivate, ttlHours, ts: Date.now() });
    recentRooms.value = filtered.slice(0, 6);
    safeSetItem("chitchat-recent", JSON.stringify(recentRooms.value));
  }

  function clearRecentRooms() {
    recentRooms.value = [];
    safeRemoveItem("chitchat-recent");
  }

  function saveCustomIceServers(raw: string): { ok: boolean; cleared?: boolean; error?: string } {
    const trimmed = raw.trim();
    if (!trimmed) {
      customIceRaw.value = "";
      safeRemoveItem("chitchat-ice-servers");
      return { ok: true, cleared: true };
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return { ok: false, error: "格式错误：请填写合法的 JSON 数组" };
      }
      customIceRaw.value = trimmed;
      safeSetItem("chitchat-ice-servers", trimmed);
      return { ok: true };
    } catch {
      return { ok: false, error: "格式错误：请填写合法的 JSON 数组" };
    }
  }

  function getIceServers(): RTCIceServer[] {
    if (!customIceRaw.value.trim()) return [];
    try {
      const parsed = JSON.parse(customIceRaw.value);
      return Array.isArray(parsed) ? (parsed as RTCIceServer[]) : [];
    } catch {
      return [];
    }
  }

  return {
    theme,
    soundOn,
    desktopNotify,
    enterToSend,
    nickname,
    customIceRaw,
    recentRooms,
    applyTheme,
    toggleTheme,
    toggleSound,
    toggleDesktopNotify,
    toggleEnterToSend,
    setNickname,
    saveRecentRoom,
    clearRecentRooms,
    saveCustomIceServers,
    getIceServers,
  };
});
