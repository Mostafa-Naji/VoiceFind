"use client";

import { useEffect, useRef, useState } from "react";
import { getVoiceBlob } from "./lib/chat-storage.ts";
import { audioMime, clampSeek, formatAudioTime, safeAudioFileName } from "./lib/voice-data.ts";
import type { VoiceNote } from "./lib/voice-data.ts";

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
type Language = "ar" | "en";
const PLAYER_COPY = {
  ar: {
    missingAudio: "الصوت غير موجود على الجهاز. أعد استيراد الملف الأصلي؛ النص المحفوظ لا يتأثر.",
    loadFailed: "تعذّر تحميل الصوت.",
    playFailed: "المتصفح لا يستطيع تشغيل هذا الملف. يمكنك تنزيله وتشغيله بتطبيق صوتي.",
    shareUnsupported: "هذا المتصفح لا يدعم مشاركة الملف مباشرة. نزّل الصوت ثم أرفقه في واتساب.",
    shareFailed: "تعذّرت المشاركة. جرّب تنزيل الصوت وإرفاقه من واتساب.",
    label: (fileName: string) => `مشغّل ${fileName}`,
    formatFailed: "تعذّر تشغيل الصيغة هنا. يبقى بإمكانك تنزيل الصوت أو مشاركته.",
    loading: "نحمّل ملف الصوت…",
    back10: "ترجيع 10 ثوانٍ",
    pause: "إيقاف الصوت مؤقتاً",
    play: "تشغيل الصوت",
    forward10: "تقديم 10 ثوانٍ",
    speed: "السرعة",
    speedAria: "سرعة الصوت",
    position: "موضع تشغيل الصوت",
    fromTo: (from: string, to: string) => `${from} من ${to}`,
    sharing: "تجهيز المشاركة…",
    share: "مشاركة / واتساب",
    download: "تنزيل الصوت ↓",
    help: "شارك هذا الملف الصوتي وحده؛ اختر واتساب من قائمة المشاركة إذا كان متاحاً.",
  },
  en: {
    missingAudio: "Audio is not available on this device. Re-import the original file; saved text is not affected.",
    loadFailed: "Could not load audio.",
    playFailed: "This browser cannot play this file. Download it and play it in an audio app.",
    shareUnsupported: "This browser cannot share the file directly. Download the audio, then attach it in WhatsApp.",
    shareFailed: "Sharing failed. Try downloading the audio and attaching it in WhatsApp.",
    label: (fileName: string) => `Player for ${fileName}`,
    formatFailed: "This format cannot play here. You can still download or share the audio.",
    loading: "Loading audio…",
    back10: "Rewind 10 seconds",
    pause: "Pause audio",
    play: "Play audio",
    forward10: "Forward 10 seconds",
    speed: "Speed",
    speedAria: "Audio speed",
    position: "Audio position",
    fromTo: (from: string, to: string) => `${from} of ${to}`,
    sharing: "Preparing share…",
    share: "Share / WhatsApp",
    download: "Download audio ↓",
    help: "Share only this audio file; choose WhatsApp from the share menu if it is available.",
  },
} as const;

export default function VoicePlayer({ note, onNotice, language = "ar" }: { note: VoiceNote; onNotice: (message: string) => void; language?: Language }) {
  const text = PLAYER_COPY[language];
  const audio = useRef<HTMLAudioElement>(null);
  const [source, setSource] = useState<{ url: string; file: File }>();
  const [loadError, setLoadError] = useState("");
  const [playbackError, setPlaybackError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(note.duration ?? 0);
  const [sharing, setSharing] = useState(false);
  const [speed, setSpeed] = useState(() => {
    try { const saved = Number(localStorage.getItem("voicefind-playback-speed")); return SPEEDS.includes(saved) ? saved : 1; }
    catch { return 1; }
  });

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    const player = audio.current;
    (async () => {
      const blob = note.blob ?? await getVoiceBlob(note.id);
      if (cancelled) return;
      if (!blob) throw new Error(text.missingAudio);
      const file = new File([blob], safeAudioFileName(note.fileName), { type: audioMime(note.fileName) });
      objectUrl = URL.createObjectURL(file);
      setSource({ url: objectUrl, file });
    })().catch((error) => { if (!cancelled) setLoadError(error instanceof Error ? error.message : text.loadFailed); });
    return () => {
      cancelled = true;
      player?.pause();
      player?.removeAttribute("src");
      player?.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [note.id, note.fileName, note.blob, text.loadFailed, text.missingAudio]);

  useEffect(() => {
    const player = audio.current;
    if (!player || !source) return;
    player.playbackRate = speed;
    // Autoplay may be denied after an asynchronous disk read on iOS. The
    // visible play control remains available without claiming a codec error.
    void player.play().catch(() => undefined);
    // A speed change must not restart paused audio.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  function updateDuration() {
    const value = audio.current?.duration;
    if (value && Number.isFinite(value)) setDuration(value);
  }

  function seek(value: number) {
    const player = audio.current;
    if (!player || !source || !duration) return;
    const target = clampSeek(value, duration);
    player.currentTime = target;
    setPosition(target);
  }

  function toggle() {
    const player = audio.current;
    if (!player || !source) return;
    if (!player.paused) player.pause();
    else {
      setPlaybackError("");
      void player.play().catch(() => setPlaybackError(text.playFailed));
    }
  }

  async function share() {
    if (!source || sharing) return;
    // Keep this call synchronous with the tap to preserve iOS user activation.
    const data: ShareData = { files: [source.file] };
    if (!navigator.share || !navigator.canShare?.(data)) {
      onNotice(text.shareUnsupported);
      return;
    }
    setSharing(true);
    try { await navigator.share(data); }
    catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) onNotice(text.shareFailed);
    } finally { setSharing(false); }
  }

  return (
    <section className="voice-player" aria-label={text.label(note.fileName)}>
      <audio ref={audio} src={source?.url} preload="metadata"
        onLoadedMetadata={updateDuration} onDurationChange={updateDuration}
        onTimeUpdate={() => setPosition(audio.current?.currentTime ?? 0)}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onError={() => { setPlaying(false); setPlaybackError(text.formatFailed); }} />
      {!source && <p className="audio-message" role="status">{loadError || text.loading}</p>}
      <div className="transport-controls" dir="ltr">
        <button type="button" onClick={() => seek(position - 10)} disabled={!source || !duration} aria-label={text.back10}>−10s</button>
        <button type="button" className="audio-toggle" onClick={toggle} disabled={!source} aria-label={playing ? text.pause : text.play}>{playing ? "Ⅱ" : "▶"}</button>
        <button type="button" onClick={() => seek(position + 10)} disabled={!source || !duration} aria-label={text.forward10}>+10s</button>
        <label className="audio-speed"><span>{text.speed}</span><select aria-label={text.speedAria} value={speed} onChange={(event) => {
          const value = Number(event.target.value);
          setSpeed(value);
          if (audio.current) audio.current.playbackRate = value;
          try { localStorage.setItem("voicefind-playback-speed", String(value)); } catch { /* Device preference only. */ }
        }}>{SPEEDS.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}</select></label>
      </div>
      <div className="audio-timeline" dir="ltr">
        <output>{formatAudioTime(position)}</output>
        <input type="range" min="0" max={Number.isFinite(duration) && duration > 0 ? duration : 0} step="0.1"
          value={clampSeek(position, duration)} disabled={!source || !duration}
          aria-label={text.position} aria-valuetext={text.fromTo(formatAudioTime(position), formatAudioTime(duration))}
          onChange={(event) => seek(Number(event.target.value))} />
        <output>{formatAudioTime(duration)}</output>
      </div>
      {playbackError && <p className="audio-message" role="status">{playbackError}</p>}
      <div className="audio-actions">
        <button type="button" onClick={() => void share()} disabled={!source || sharing}>{sharing ? text.sharing : text.share}</button>
        {source ? <a href={source.url} download={source.file.name}>{text.download}</a> : <button type="button" disabled>{text.download}</button>}
      </div>
      <small className="audio-help">{text.help}</small>
    </section>
  );
}
