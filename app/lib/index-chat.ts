import type { Chat, NoteRecord, VoiceNote } from "./voice-data.ts";

export type CloudResult = { id: string; status: string; text?: string; error?: string; code?: string; duration?: number };
export type IndexProgress = { ready: number; cloud: number; waiting: number; failed: number; total: number; uploading: boolean; message?: string };
type Options = {
  signal: AbortSignal;
  loadAudio: (note: VoiceNote) => Promise<Blob | undefined>;
  save: (records: NoteRecord[]) => Promise<boolean>;
  submit: (blob: Blob) => Promise<{ id: string }>;
  status: (ids: string[]) => Promise<CloudResult[]>;
  onChange: (chat: Chat) => void;
  onProgress: (progress: IndexProgress) => void;
  uploadConcurrency?: number;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
};

export function indexingProgress(notes: VoiceNote[], uploading: boolean): IndexProgress {
  const progress = { ready: 0, cloud: 0, waiting: 0, failed: 0, total: notes.length, uploading };
  for (const note of notes) {
    if (note.status === "ready") progress.ready += 1;
    else if (note.status === "cloud") progress.cloud += 1;
    else if (note.status === "error") progress.failed += 1;
    else progress.waiting += 1;
  }
  return progress;
}

export function pollingWindow<T extends { cloudId?: string }>(active: T[], after: string | undefined, size = 50) {
  if (!active.length) return [] as T[];
  const previous = after ? active.findIndex((item) => item.cloudId === after) : -1;
  const start = (previous + 1) % active.length;
  return Array.from({ length: Math.min(size, active.length) }, (_, index) => active[(start + index) % active.length]);
}

export function interruptibleWait(milliseconds: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function errorCode(error: unknown) { return error && typeof error === "object" && "code" in error ? String(error.code) : ""; }

// Upload and result collection overlap. Only tiny changed-note records are saved;
// every completed result is durably saved before its provider copy is queued for deletion.
export async function indexChat(chat: Chat, options: Options) {
  const notes: VoiceNote[] = chat.notes.map((note) => ({ ...note,
    status: note.status === "uploading" || note.status === "indexing" ? (note.cloudId ? "cloud" as const : "pending" as const) : note.status,
  }));
  const positions = new Map(notes.map((note, position) => [note.id, position]));
  const dirty = new Set<number>();
  for (const [position, note] of notes.entries()) {
    if (note.status !== chat.notes[position].status || (note.cloudId && (note.status === "ready" || note.status === "error"))) dirty.add(position);
  }
  let deleted = false;
  let failure: unknown;
  let uploadsDone = false;
  let saveChain = Promise.resolve();
  let lastPublish = 0;
  const sleep = options.wait ?? interruptibleWait;
  const publish = (force = false) => {
    if (deleted || (!force && Date.now() - lastPublish < 150)) return;
    lastPublish = Date.now();
    options.onChange({ ...chat, notes: [...notes] });
    options.onProgress(indexingProgress(notes, !uploadsDone));
  };
  const patch = (id: string, change: Partial<VoiceNote>) => {
    const position = positions.get(id);
    if (position === undefined) return;
    notes[position] = { ...notes[position], ...change };
    dirty.add(position);
  };
  const flush = () => {
    const records = [...dirty].map((position) => ({ position, note: notes[position] }));
    dirty.clear();
    if (!records.length) return saveChain;
    const operation = saveChain.then(async () => {
      const exists = await options.save(records);
      if (!exists) deleted = true;
      for (const { note, position } of records) {
        if (note.cloudId && (note.status === "ready" || note.status === "error") && notes[position].cloudId === note.cloudId && notes[position].status === note.status) {
          notes[position] = { ...notes[position], cloudId: undefined };
        }
      }
    });
    saveChain = operation.catch((error) => {
      for (const { position } of records) dirty.add(position);
      failure ??= error;
    });
    return operation;
  };
  await flush();
  const queue = notes.filter((note) => note.status !== "ready" && !note.cloudId);
  let nextUpload = 0;
  const upload = async () => {
    while (!options.signal.aborted && !failure && !deleted) {
      const target = queue[nextUpload++];
      if (!target) return;
      patch(target.id, { status: "uploading", error: undefined });
      publish();
      try {
        const blob = target.blob ?? await options.loadAudio(target);
        if (!blob) throw new Error("ملف الصوت غير موجود على الجهاز. أعد استيراد ملف المحادثة الأصلي.");
        // Do not abort a submitted request: its returned ID must be saved, even
        // if the user pauses or deletes the chat while it is in flight.
        if (options.signal.aborted || deleted) { patch(target.id, { status: "pending" }); await flush(); return; }
        let response: { id: string } | undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          try { response = await options.submit(blob); break; }
          catch (error) {
            const safe = error && typeof error === "object" && "retrySafe" in error && error.retrySafe === true;
            if (!safe || attempt === 2) throw error;
            options.onProgress({ ...indexingProgress(notes, true), message: "الاتصال متعثر قبل إنشاء المهمة؛ نعيد محاولة الرفع بأمان…" });
            await sleep(errorCode(error) === "rate_limit" ? 15_000 : 2000 * (attempt + 1), options.signal);
            if (options.signal.aborted || failure || deleted) break;
          }
        }
        if (!response) { patch(target.id, { status: "pending" }); await flush(); return; }
        if (!response.id || typeof response.id !== "string") throw Object.assign(new Error("لم يصل تأكيد المهمة؛ أوقفنا الإرسال لحماية بقية الفويسات."), { code: "provider_unavailable" });
        patch(target.id, { status: "cloud", cloudId: response.id, error: undefined });
      } catch (error) {
        if (["invalid_key", "rate_limit", "network_error", "provider_unavailable", "upload_failed", "submit_failed", "cloud_error"].includes(errorCode(error))) {
          // Stop dequeuing thousands of voices on a connection/provider outage.
          // Don't blindly retry a POST: it may already have created a paid job.
          failure = error;
          patch(target.id, { status: "pending" });
        } else patch(target.id, { status: "error", error: error instanceof Error ? error.message : "تعذّر إرسال الفويس." });
      }
      await flush();
      publish();
    }
  };
  // Five is the common provider limit; the caller can reserve one slot while
  // the original archive is being sent from the same mobile browser.
  const uploadConcurrency = Math.max(1, Math.min(5, options.uploadConcurrency ?? 5));
  const uploads = Promise.allSettled(Array.from({ length: Math.min(uploadConcurrency, queue.length) }, upload)).then((results) => {
    uploadsDone = true;
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected?.status === "rejected") failure ??= rejected.reason;
    publish(true);
  });
  let cursor = -1;
  try {
    while (!options.signal.aborted && !deleted && !failure) {
      const active = notes.filter((note) => note.status === "cloud" && note.cloudId);
      if (!active.length) {
        if (uploadsDone) break;
        await sleep(500, options.signal);
        continue;
      }
      // Positions survive completion/removal of the last polled cloud ID.
      // Otherwise a stalled prefix can repeatedly hide later ready results.
      const start = active.findIndex((note) => positions.get(note.id)! > cursor);
      const offset = start < 0 ? 0 : start;
      const window = Array.from({ length: Math.min(50, active.length) }, (_, index) => active[(offset + index) % active.length]);
      const moreInSweep = offset + window.length < active.length;
      cursor = positions.get(window.at(-1)!.id)!;
      let completed = 0;
      let retryDelay = 0;
      try {
        const groups = [window.slice(0, 25), window.slice(25)].filter((group) => group.length);
        const polls = await Promise.allSettled(groups.map(async (group) => {
          if (options.signal.aborted || deleted) return;
          const allowed = new Map(group.map((note) => [note.cloudId!, note.id]));
          const results = await options.status([...allowed.keys()]);
          for (const result of results) {
            const id = allowed.get(result.id);
            if (!id) continue;
            if (result.status === "completed") {
              patch(id, { status: "ready", transcript: (result.text ?? "").trim(), error: undefined,
                ...(Number.isFinite(result.duration) && result.duration! > 0 ? { duration: result.duration } : {}) });
              completed += 1;
            } else if (result.status === "error") {
              patch(id, { status: "error", error: result.error || "تعذّرت فهرسة الفويس." });
              completed += 1;
            } else if (result.code && !["rate_limit", "network_error", "provider_unavailable"].includes(result.code)) {
              failure = Object.assign(new Error(result.error || "تحتاج مهمة الفهرسة تدخلاً قبل المتابعة."), { code: result.code });
            } else if (result.code) {
              retryDelay = Math.max(retryDelay, result.code === "rate_limit" ? 15_000 : 5000);
            }
          }
          // Save each group immediately, even when the next group is offline.
          await flush();
          publish(true);
        }));
        const rejected = polls.find((poll) => poll.status === "rejected");
        if (rejected?.status === "rejected") throw rejected.reason;
      } catch (error) {
        if (["rate_limit", "network_error", "provider_unavailable"].includes(errorCode(error))) {
          options.onProgress({ ...indexingProgress(notes, !uploadsDone), message: errorCode(error) === "rate_limit" ? "وصل المحرك إلى حد الطلبات؛ ننتظر 15 ثانية ثم نتابع جلب النتائج تلقائياً." : "الاتصال بالنتائج متعثر؛ نعيد الجلب بعد 5 ثوانٍ. الفويسات المعروفة لا تُرفع مجدداً." });
          await sleep(errorCode(error) === "rate_limit" ? 15_000 : 5000, options.signal);
          continue;
        }
        throw error;
      }
      if (retryDelay) options.onProgress({ ...indexingProgress(notes, !uploadsDone), message: `المحرك لم يُرجع بعض النتائج بعد؛ نتابع تلقائياً خلال ${retryDelay / 1000} ثوانٍ. النتائج المكتملة محفوظة.` });
      if (!uploadsDone || notes.some((note) => note.status === "cloud")) await sleep(retryDelay || (completed ? 500 : moreInSweep ? 1000 : 4000), options.signal);
    }
  } catch (error) { failure ??= error; }
  finally {
    await uploads;
    await saveChain;
    // Failed writes retain dirty records for one final retry. A second failure
    // leaves cloud IDs intact so the results can be recovered, never deleted.
    try { await flush(); } catch (error) { failure ??= error; }
    publish(true);
  }
  if (failure) throw failure;
  return { chat: { ...chat, notes: [...notes] }, paused: options.signal.aborted, deleted };
}
