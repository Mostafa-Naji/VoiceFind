"use client";

import { useEffect, useRef } from "react";
import type { Chat } from "./lib/voice-data.ts";
import type { DeletionProgress } from "./lib/chat-storage.ts";

type Language = "ar" | "en";
const DELETE_COPY = {
  ar: {
    title: (name: string) => `حذف محادثة «${name}»؟`,
    description: (count: number) => `سيُحذف النص و${count} ملفاً صوتياً من هذا الجهاز فقط، ولن تتأثر محادثاتك الأخرى أو واتساب الأصلي. لا يمكن التراجع عن الحذف.`,
    cloud: "إذا كانت هناك مهام سحابية، نحتفظ بمعرّفاتها فقط لإعادة طلب حذفها عند توفر الاتصال والمفتاح الأصلي. قد يستمر تنظيفها بعد الحذف المحلي.",
    copy: "نلغي أيضاً النسخة الآمنة غير المكتملة في هذه الجلسة. النسخ التي اكتمل إرسالها تبقى حتى تُحذف من الصفحة المحمية.",
    stopping: "نوقف الدفعة الحالية…",
    preparing: "نحضّر قائمة الملفات…",
    finishing: "نُنهي حذف المحادثة…",
    deleting: "جارٍ حذف الملفات…",
    stopped: "الحذف متوقف",
    progressAria: "تقدم حذف المحادثة",
    progress: (removed: number, total: number) => `حُذف ${removed} من ${total} ملف وسجله · المتبقي ${Math.max(0, total - removed)}`,
    stopHint: "الإيقاف يحافظ على المتبقي، ولا يُرجع الملفات المحذوفة.",
    stop: "إيقاف الحذف",
    close: "إغلاق",
    cancel: "إلغاء",
    deletingButton: "جارٍ الحذف…",
    resume: "متابعة الحذف",
    confirm: "حذف المحادثة نهائياً",
  },
  en: {
    title: (name: string) => `Delete "${name}"?`,
    description: (count: number) => `The text and ${count} audio files will be deleted from this device only. Your other chats and original WhatsApp chat are not affected. This cannot be undone.`,
    cloud: "If cloud jobs exist, we keep only their IDs so deletion can be requested again when the connection and original key are available. Cloud cleanup may continue after local deletion.",
    copy: "We also cancel the unfinished ZIP copy in this session. Completed copies remain until they are deleted from the protected page.",
    stopping: "Stopping the current batch…",
    preparing: "Preparing the file list…",
    finishing: "Finishing chat deletion…",
    deleting: "Deleting files…",
    stopped: "Deletion paused",
    progressAria: "Chat deletion progress",
    progress: (removed: number, total: number) => `Deleted ${removed} of ${total} files and records · remaining ${Math.max(0, total - removed)}`,
    stopHint: "Stopping keeps the remaining files, but does not restore deleted ones.",
    stop: "Stop deletion",
    close: "Close",
    cancel: "Cancel",
    deletingButton: "Deleting…",
    resume: "Continue deletion",
    confirm: "Delete chat permanently",
  },
} as const;

export default function DeleteChatDialog({ chat, busy, progress, stopping, error, onCancel, onConfirm, language = "ar" }: {
  chat: Chat; busy: boolean; onCancel: () => void; onConfirm: () => void;
  progress: DeletionProgress | null; stopping: boolean; error: string; language?: Language;
}) {
  const text = DELETE_COPY[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const current = progress ?? (chat.deletion ? { ...chat.deletion, stage: "deleting" } : null);
  const percent = current?.total ? Math.min(current.stage === "done" ? 100 : 99, Math.floor(current.removed / current.total * 100)) : 0;
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog ref={dialog} className="delete-dialog" aria-labelledby="delete-chat-title" aria-describedby="delete-chat-description"
      onCancel={(event) => { event.preventDefault(); onCancel(); }}>
      <h2 id="delete-chat-title">{text.title(chat.name)}</h2>
      <p id="delete-chat-description">{text.description(chat.notes.length)}</p>
      <p>{text.cloud}</p>
      <p>{text.copy}</p>
      {current && <div className="delete-progress" role="status" aria-live="polite">
        <strong>{stopping ? text.stopping : busy ? current.stage === "preparing" ? text.preparing : current.stage === "finishing" ? text.finishing : text.deleting : text.stopped} <span>{percent}٪</span></strong>
        <progress aria-label={text.progressAria} value={percent} max={100} />
        <p>{text.progress(current.removed, current.total)}</p>
        <small>{text.stopHint}</small>
      </div>}
      {error && <p role="alert">{error}</p>}
      <div className="delete-actions">
        <button type="button" onClick={onCancel} disabled={stopping} autoFocus>{busy ? text.stop : chat.deletion ? text.close : text.cancel}</button>
        <button type="button" className="danger-button" onClick={onConfirm} disabled={busy}>{busy ? text.deletingButton : chat.deletion ? text.resume : text.confirm}</button>
      </div>
    </dialog>
  );
}
