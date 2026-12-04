export type NoteStatus = "ready" | "pending" | "indexing" | "uploading" | "cloud" | "error";

export type VoiceNote = {
  id: string;
  fileName: string;
  sender: string;
  date: string;
  time: string;
  duration?: number;
  transcript: string;
  status: NoteStatus;
  hasAudio?: boolean;
  blob?: Blob;
  error?: string;
  cloudId?: string;
};

export type Chat = {
  id: string;
  name: string;
  initials: string;
  color: string;
  importedAt: number;
  demo?: boolean;
  importing?: boolean;
  keyFingerprint?: string;
  deletion?: { removed: number; total: number };
  notes: VoiceNote[];
};

export type NoteRecord = { note: VoiceNote; position: number };
export const AUDIO_EXTENSIONS = ["opus", "ogg", "m4a", "mp3", "wav", "aac", "mpeg", "webm", "amr"];
export const MAX_VOICE_BYTES = 30 * 1024 * 1024;

export function audioMime(name: string) {
  const extension = name.split(".").pop()?.toLowerCase();
  const types: Record<string, string> = {
    opus: "audio/ogg", ogg: "audio/ogg", m4a: "audio/mp4", mp3: "audio/mpeg",
    wav: "audio/wav", aac: "audio/aac", mpeg: "audio/mpeg", webm: "audio/webm", amr: "audio/amr",
  };
  return types[extension ?? ""] ?? "application/octet-stream";
}

export function safeAudioFileName(name: string) {
  const base = name.split(/[\\/]/).pop() || "voice.ogg";
  return base.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>:"|?*]/g, "_").slice(-180);
}

export function clampSeek(value: number, duration: number) {
  if (!Number.isFinite(value) || !Number.isFinite(duration) || duration <= 0) return 0;
  return Math.max(0, Math.min(value, duration));
}

export function formatAudioTime(seconds = 0) {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

export async function fingerprintKey(key: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
