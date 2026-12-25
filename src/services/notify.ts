const BASE_TITLE = "Little-Chat · 轻聊安全加密网页聊天室";

export function playChime(enabled: boolean): void {
  if (!enabled || typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
  } catch {
    // 忽略浏览器自动播放限制
  }
}

export function updateDocumentTitle(roomId: string, unreadCount: number): void {
  if (typeof document === "undefined") return;
  if (!roomId) {
    document.title = BASE_TITLE;
    return;
  }
  document.title =
    unreadCount > 0 ? `(${unreadCount}) ${roomId} · Little-Chat` : `${roomId} · Little-Chat`;
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (typeof Notification === "undefined") return "denied";
  if (Notification.permission === "granted") return "granted";
  try {
    return await Notification.requestPermission();
  } catch {
    return "denied";
  }
}

export function notifyDesktop(title: string, body: string, enabled: boolean): void {
  if (!enabled || typeof document === "undefined" || !document.hidden) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, {
      body,
      icon: "/favicon.svg",
      tag: "little-chat-msg",
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // 忽略受限环境异常
  }
}
