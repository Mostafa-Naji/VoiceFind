import type { Chat, NoteRecord, VoiceNote } from "./voice-data.ts";

const DB_NAME = "voicefind-local";
const DB_VERSION = 5;
const LEGACY = "chats";
const METADATA = "chat-metadata";
const HEADERS = "chat-headers";
const NOTES = "voice-notes";
const BLOBS = "voice-blobs";
const CLEANUP = "cloud-cleanup";

export type CleanupJob = { id: string; cloudId: string; keyFingerprint: string; createdAt: number };
let database: Promise<IDBDatabase> | undefined;

function header(chat: Chat) {
  const { notes, ...rest } = chat;
  void notes;
  return rest;
}

function storedNote(note: VoiceNote, chatId: string, position: number) {
  const { blob, ...rest } = note;
  // Old releases stored object URLs in some records. They are never durable.
  delete (rest as VoiceNote & { audioUrl?: string }).audioUrl;
  return { ...rest, hasAudio: note.hasAudio ?? Boolean(blob), chatId, position };
}

export function storageError(error: unknown) {
  if (error instanceof Error && error.name === "QuotaExceededError") {
    return new Error("مساحة حفظ المحادثات غير كافية. حرّر مساحة أو احذف محادثة لا تحتاجها ثم أعد الاستيراد. لم نحذف محادثاتك السابقة.");
  }
  return error instanceof Error ? error : new Error("تعذّر حفظ المحادثة على هذا الجهاز.");
}

export async function closeChatDatabase() {
  const current = database;
  database = undefined;
  if (current) (await current).close();
}

function openDatabase(): Promise<IDBDatabase> {
  if (database) return database;
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("المتصفح لا يتيح حفظ المحادثات. افتح التطبيق في نافذة عادية في Safari أو Chrome."));
  database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error("أغلق نوافذ التطبيق القديمة ثم افتحه مجدداً لتحديث حفظ المحادثات."));
    };
    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction!;
      const store = (name: string) => db.objectStoreNames.contains(name) ? tx.objectStore(name) : db.createObjectStore(name, { keyPath: "id" });
      const legacy = store(LEGACY);
      const metadata = store(METADATA);
      const headers = store(HEADERS);
      const notes = store(NOTES);
      const blobs = store(BLOBS);
      store(CLEANUP);
      if (!notes.indexNames.contains("chatId")) notes.createIndex("chatId", "chatId");
      if (!blobs.indexNames.contains("chatId")) blobs.createIndex("chatId", "chatId");
      const oldVersion = event.oldVersion;
      if (oldVersion > 0 && oldVersion < 3) {
        const source = oldVersion < 2 ? legacy : metadata;
        const cursorRequest = source.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) { source.clear(); return; }
          const chat = cursor.value as Chat;
          headers.put(header(chat));
          (chat.notes ?? []).forEach((note, position) => {
            const finished = Boolean(note.cloudId && (note.status === "ready" || note.status === "error"));
            if (finished) queueCleanup(tx, note.cloudId!, chat.keyFingerprint ?? "");
            notes.put(storedNote({ ...note, cloudId: finished ? undefined : note.cloudId, hasAudio: note.hasAudio ?? true }, chat.id, position));
            if (note.blob) blobs.put({ id: note.id, chatId: chat.id, blob: note.blob });
          });
          cursor.continue();
        };
      } else if (oldVersion === 3) {
        const request = notes.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          const note = cursor.value as VoiceNote;
          if (note.cloudId && (note.status === "ready" || note.status === "error")) {
            queueCleanup(tx, note.cloudId, "");
            cursor.update({ ...cursor.value, cloudId: undefined });
          }
          cursor.continue();
        };
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => { db.close(); database = undefined; };
      db.onclose = () => { database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(storageError(request.error));
  }).catch((error) => { database = undefined; throw storageError(error); });
  return database;
}

async function transaction<T>(stores: string[], mode: IDBTransactionMode, operation: (tx: IDBTransaction, result: (value: T) => void) => void, signal?: AbortSignal): Promise<T> {
  const db = await openDatabase();
  if (signal?.aborted) throw new DOMException("أُوقف الحذف.", "AbortError");
  return new Promise<T>((resolve, reject) => {
    let value: T;
    const tx = db.transaction(stores, mode);
    const abort = () => { try { tx.abort(); } catch { /* Already committed. */ } };
    const clean = () => signal?.removeEventListener("abort", abort);
    signal?.addEventListener("abort", abort, { once: true });
    tx.oncomplete = () => { clean(); resolve(value); };
    tx.onabort = tx.onerror = () => { clean(); reject(signal?.aborted ? new DOMException("أُوقف الحذف.", "AbortError") : storageError(tx.error)); };
    try { operation(tx, (result) => { value = result; }); }
    catch (error) { tx.abort(); reject(storageError(error)); }
  });
}

export async function storedChats(): Promise<Chat[]> {
  return transaction([HEADERS, NOTES], "readonly", (tx, done) => {
    const chats = tx.objectStore(HEADERS).getAll();
    const notes = tx.objectStore(NOTES).getAll();
    notes.onsuccess = () => {
      const grouped = new Map<string, Array<VoiceNote & { position: number }>>();
      for (const record of notes.result) {
        const { chatId, position, ...note } = record;
        const list = grouped.get(chatId) ?? [];
        list.push({ ...note, hasAudio: note.hasAudio ?? true, position });
        grouped.set(chatId, list);
      }
      done(chats.result.filter((item: Chat) => !item.importing).map((item: Omit<Chat, "notes">) => ({
        ...item,
        notes: (grouped.get(item.id) ?? []).sort((a, b) => a.position - b.position).map(({ position, ...note }) => {
          void position;
          return { ...note, status: note.status === "uploading" || note.status === "indexing" ? (note.cloudId ? "cloud" : "pending") : note.status };
        }),
      })));
    };
  });
}

export async function getVoiceBlob(id: string): Promise<Blob | undefined> {
  return transaction([BLOBS], "readonly", (tx, done) => {
    const request = tx.objectStore(BLOBS).get(id);
    request.onsuccess = () => done(request.result?.blob);
  });
}

export async function beginChatImport(chat: Chat) {
  await transaction<void>([HEADERS], "readwrite", (tx) => { tx.objectStore(HEADERS).add({ ...header(chat), importing: true }); });
}

export async function writeImportBatch(chatId: string, records: NoteRecord[]) {
  await transaction<void>([HEADERS, NOTES, BLOBS], "readwrite", (tx) => {
    const check = tx.objectStore(HEADERS).get(chatId);
    check.onsuccess = () => {
      if (!check.result?.importing || check.result.deletion) { tx.abort(); return; }
      for (const { note, position } of records) {
        tx.objectStore(NOTES).put(storedNote(note, chatId, position));
        if (note.blob) tx.objectStore(BLOBS).put({ id: note.id, chatId, blob: note.blob });
      }
    };
  });
}

export async function finishChatImport(chat: Chat) {
  await transaction<void>([HEADERS], "readwrite", (tx) => {
    const request = tx.objectStore(HEADERS).get(chat.id);
    request.onsuccess = () => {
      if (!request.result?.importing || request.result.deletion) { tx.abort(); return; }
      tx.objectStore(HEADERS).put({ ...header(chat), importing: false });
    };
  });
}

function queueCleanup(tx: IDBTransaction, cloudId: string, keyFingerprint: string) {
  tx.objectStore(CLEANUP).put({ id: `${keyFingerprint}:${cloudId}`, cloudId, keyFingerprint, createdAt: Date.now() } satisfies CleanupJob);
}

// The existence check and note writes share a transaction. A late indexing result
// must never recreate a deleted conversation, including across browser tabs.
export async function saveIndexNotes(chatId: string, records: NoteRecord[], keyFingerprint: string): Promise<boolean> {
  return transaction<boolean>([HEADERS, NOTES, CLEANUP], "readwrite", (tx, done) => {
    const request = tx.objectStore(HEADERS).get(chatId);
    request.onsuccess = () => {
      const exists = Boolean(request.result && !request.result.importing && !request.result.deletion);
      if (exists) tx.objectStore(HEADERS).put({ ...request.result, keyFingerprint });
      for (const { note, position } of records) {
        const finished = note.status === "ready" || note.status === "error";
        if (note.cloudId && (!exists || finished)) queueCleanup(tx, note.cloudId, keyFingerprint);
        if (exists) tx.objectStore(NOTES).put(storedNote(finished ? { ...note, cloudId: undefined } : note, chatId, position));
      }
      done(exists);
    };
  });
}

export type DeletionProgress = { removed: number; total: number; stage: "preparing" | "deleting" | "finishing" | "done" };

// Commit a small first batch so Stop reacts quickly, then use larger batches
// to avoid hundreds of slow IndexedDB transactions on very large chats.
const DELETE_INITIAL_BATCH = 100;
const DELETE_FAST_BATCH = 400;

export async function removeStoredChat(id: string, keyFingerprint = "", options: {
  signal?: AbortSignal;
  onProgress?: (progress: DeletionProgress) => void;
} = {}): Promise<{ paused: boolean; progress: DeletionProgress }> {
  let progress: DeletionProgress = { removed: 0, total: 0, stage: "preparing" };
  const publish = () => options.onProgress?.({ ...progress });
  try {
    progress = await transaction<DeletionProgress>([HEADERS, NOTES, BLOBS], "readwrite", (tx, done) => {
      const headers = tx.objectStore(HEADERS);
      const request = headers.get(id);
      request.onsuccess = () => {
        if (request.result?.deletion) { done({ ...request.result.deletion, stage: "deleting" }); return; }
        const notes = tx.objectStore(NOTES).index("chatId").getAllKeys(IDBKeyRange.only(id));
        const blobs = tx.objectStore(BLOBS).index("chatId").getAllKeys(IDBKeyRange.only(id));
        blobs.onsuccess = () => {
          const deletion = { removed: 0, total: new Set([...notes.result, ...blobs.result]).size };
          // A durable marker blocks late writes across tabs and survives a
          // paused deletion. Missing headers can belong to failed imports.
          headers.put({ ...(request.result ?? { id, importing: true }), keyFingerprint: request.result?.keyFingerprint || keyFingerprint, deletion });
          done({ ...deletion, stage: "deleting" });
        };
      };
    }, options.signal);
    publish();
    while (progress.stage !== "done") {
      progress = await transaction<DeletionProgress>([LEGACY, METADATA, HEADERS, NOTES, BLOBS, CLEANUP], "readwrite", (tx, done) => {
        const headers = tx.objectStore(HEADERS);
        const request = headers.get(id);
        request.onsuccess = () => {
          const current = request.result;
          if (!current) { done({ ...progress, removed: progress.total, stage: "done" }); return; }
          const notes = tx.objectStore(NOTES);
          const blobs = tx.objectStore(BLOBS);
          const batchLimit = current.deletion.removed ? DELETE_FAST_BATCH : DELETE_INITIAL_BATCH;
          const batch = notes.index("chatId").getAll(IDBKeyRange.only(id), batchLimit);
          const advance = (count: number) => {
            const deletion = { ...current.deletion, removed: current.deletion.removed + count };
            headers.put({ ...current, deletion });
            done({ ...deletion, stage: deletion.removed >= deletion.total ? "finishing" : "deleting" });
          };
          batch.onsuccess = () => {
            if (batch.result.length) {
              for (const note of batch.result) {
                if (note.cloudId) queueCleanup(tx, note.cloudId, current.keyFingerprint || keyFingerprint);
                notes.delete(note.id);
                blobs.delete(note.id);
              }
              advance(batch.result.length);
              return;
            }
            // Clean orphaned/legacy audio too, using keys, never blob values.
            const keys = blobs.index("chatId").getAllKeys(IDBKeyRange.only(id), DELETE_FAST_BATCH);
            keys.onsuccess = () => {
              if (keys.result.length) { for (const key of keys.result) blobs.delete(key); advance(keys.result.length); return; }
              tx.objectStore(LEGACY).delete(id);
              tx.objectStore(METADATA).delete(id);
              headers.delete(id);
              done({ ...current.deletion, removed: current.deletion.total, stage: "done" });
            };
          };
        };
      }, options.signal);
      // Progress describes committed batches, not queued IDB requests.
      publish();
      if (progress.stage !== "done") await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return { paused: false, progress };
  } catch (error) {
    if (options.signal?.aborted && error instanceof Error && error.name === "AbortError") return { paused: true, progress };
    throw error;
  }
}

export async function cleanupJobs(): Promise<CleanupJob[]> {
  return transaction([CLEANUP], "readonly", (tx, done) => {
    const request = tx.objectStore(CLEANUP).getAll();
    request.onsuccess = () => done(request.result);
  });
}

export async function acknowledgeCleanup(ids: string[]) {
  await transaction<void>([CLEANUP], "readwrite", (tx) => { for (const id of ids) tx.objectStore(CLEANUP).delete(id); });
}
