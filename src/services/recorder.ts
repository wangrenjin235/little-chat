import { MAX_AUDIO_DURATION_SEC, MAX_ENCRYPTED_FILE_BYTES } from "../../shared/protocol";

export interface RecordedAudio {
  blob: Blob;
  mime: string;
  durationSec: number;
  size: number;
  dataUrl: string;
}

const PREFERRED_MIMES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];

export function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  if (typeof MediaRecorder.isTypeSupported !== "function") return "";
  for (const mime of PREFERRED_MIMES) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取语音数据失败"));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsDataURL(blob);
  });
}

export class VoiceRecorder {
  private mediaRecorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: BlobPart[] = [];
  private startedAt = 0;
  private chosenMime = "";
  private cancelled = false;
  private maxDurationTimer: ReturnType<typeof setTimeout> | null = null;

  static isSupported(): boolean {
    return (
      typeof MediaRecorder !== "undefined" &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia)
    );
  }

  async start(onMaxDuration?: () => void): Promise<void> {
    if (!VoiceRecorder.isSupported()) {
      throw new Error("当前浏览器环境不支持语音录制（需 HTTPS 与麦克风权限）");
    }

    this.chunks = [];
    this.cancelled = false;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (this.cancelled) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("录音已取消");
    }
    this.stream = stream;
    this.chosenMime = pickSupportedAudioMime();

    try {
      this.mediaRecorder = this.chosenMime
        ? new MediaRecorder(this.stream, { mimeType: this.chosenMime })
        : new MediaRecorder(this.stream);
    } catch {
      try {
        this.chosenMime = "";
        this.mediaRecorder = new MediaRecorder(this.stream);
      } catch {
        this.cleanupStream();
        throw new Error("无法初始化语音录制器，请检查浏览器音频编码支持");
      }
    }

    this.mediaRecorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    this.startedAt = Date.now();
    this.mediaRecorder.start(200);

    if (onMaxDuration) {
      const limitMs = MAX_AUDIO_DURATION_SEC * 1000;
      this.maxDurationTimer = setTimeout(() => {
        if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
          onMaxDuration();
        }
      }, limitMs);
    }
  }

  async stop(): Promise<RecordedAudio> {
    if (!this.mediaRecorder || this.mediaRecorder.state === "inactive") {
      this.cleanupStream();
      throw new Error("当前没有正在进行的录音");
    }

    const recorder = this.mediaRecorder;
    return new Promise<RecordedAudio>((resolve, reject) => {
      recorder.onstop = async () => {
        this.cleanupStream();
        if (this.cancelled) {
          reject(new Error("录音已取消"));
          return;
        }
        const durationSec = Math.max(
          1,
          Math.min(MAX_AUDIO_DURATION_SEC, Math.round((Date.now() - this.startedAt) / 1000))
        );
        const mime = this.chosenMime || recorder.mimeType || "audio/webm";
        const blob = new Blob(this.chunks, { type: mime });
        this.chunks = [];

        if (blob.size === 0) {
          reject(new Error("录音时间太短，未采集到有效语音"));
          return;
        }
        if (blob.size > MAX_ENCRYPTED_FILE_BYTES) {
          reject(new Error("语音文件过大，请缩短录音时长"));
          return;
        }

        try {
          const dataUrl = await blobToDataUrl(blob);
          resolve({ blob, mime, durationSec, size: blob.size, dataUrl });
        } catch (err) {
          reject(err);
        }
      };

      recorder.onerror = () => {
        this.cleanupStream();
        reject(new Error("语音录制异常中断"));
      };

      recorder.stop();
    });
  }

  cancel(): void {
    this.cancelled = true;
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.stop();
      } catch {
        // 忽略停止异常
      }
    }
    this.chunks = [];
    this.cleanupStream();
  }

  private cleanupStream(): void {
    if (this.maxDurationTimer) {
      clearTimeout(this.maxDurationTimer);
      this.maxDurationTimer = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.mediaRecorder = null;
  }
}
