import { beginChatImport, finishChatImport, removeStoredChat, storageError, writeImportBatch } from "./chat-storage.ts";
import { AUDIO_EXTENSIONS, MAX_VOICE_BYTES, audioMime } from "./voice-data.ts";
import type { Chat, NoteRecord } from "./voice-data.ts";
import type { Entry, FileEntry } from "@zip.js/zip.js";

const MAX_TEXT_BYTES = 25 * 1024 * 1024;
const MAX_DIRECTORY_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif"];
const IMPORT_BATCH = 400;
const IMPORT_BATCH_BYTES = 24 * 1024 * 1024;
const IMPORT_READERS = 10;

export async function readZipEntryBlob(entry: Pick<FileEntry, "getData" | "uncompressedSize">, maximum: number, type = "application/octet-stream") {
  const pieces: Blob[] = [];
  let size = 0;
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      size += chunk.byteLength;
      // Check actual output as well as the directory's claim: never trust ZIP sizes alone.
      if (size > maximum || size > entry.uncompressedSize) throw new Error("أحد الملفات يتجاوز الحد المسموح بعد فك الضغط.");
      pieces.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
    },
  });
  try {
    await entry.getData(output, { useWebWorkers: false, checkCrc32: true, checkOverlappingEntry: true });
    if (size !== entry.uncompressedSize) throw new Error("أحد الملفات داخل ZIP غير مكتمل. أعد تنزيل الملف أو تصدير المحادثة.");
    return new Blob(pieces, { type });
  } finally {
    pieces.length = 0;
  }
}

function isAudio(name: string) { return AUDIO_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(`.${extension}`)); }
function isImage(name: string) { return IMAGE_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(`.${extension}`)); }
function isIgnored(name: string) { return /(^|[\\/])__MACOSX[\\/]|(^|[\\/])\._/.test(name); }
function formatBytes(bytes: number) { return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.ceil(bytes / 1024 ** 2))} MB`; }

function archiveError(error: unknown) {
  if (error instanceof Error) {
    if (error.name === "NotReadableError" || error.name === "NotFoundError") return new Error("تعذّرت قراءة ZIP. نزّله بالكامل من iCloud أو احفظه على الجهاز ثم أعد المحاولة.");
    if (error.message === "Split zip file") return new Error("هذا ZIP مقسّم إلى أجزاء. اجمع الأجزاء في ملف ZIP واحد ثم استورده.");
    if (error.message === "Compression method not supported") return new Error("طريقة ضغط هذا الملف غير مدعومة. أعد ضغط نص المحادثة والفويسات بصيغة ZIP العادية.");
    if (/^(?:File format is not recognized|End of .* not found|Invalid signature|Invalid CRC|Ambiguous archive|Overlapping entry)/i.test(error.message)) {
      return new Error("ملف ZIP أو أحد الفويسات تالف أو غير مكتمل. أعد تنزيله أو تصدير المحادثة. محادثاتك السابقة باقية.");
    }
  }
  return storageError(error);
}

async function checkImportSpace(audioBytes: number, count: number) {
  // Estimates may be missing or rounded. Actual IndexedDB quota errors still roll back the import.
  const estimate = typeof navigator !== "undefined" ? await navigator.storage?.estimate?.().catch(() => undefined) : undefined;
  if (estimate?.quota === undefined || estimate.usage === undefined) return;
  const required = audioBytes + count * 2048 + 5 * 1024 * 1024;
  if (required > estimate.quota - estimate.usage) {
    throw new Error(`الفويسات تحتاج نحو ${formatBytes(required)} من مساحة حفظ التطبيق. حرّر مساحة أو استخدم جهازاً بمساحة أكبر ثم أعد المحاولة. محادثاتك السابقة باقية.`);
  }
}

async function openArchive(file: Blob) {
  const { Reader, ZipReader, configure } = await import("@zip.js/zip.js");
  configure({ chunkSize: 64 * 1024 });
  // Random access reads the directory at the end, then only the selected entries.
  // Do not pass file.stream() or file.arrayBuffer(): those buffer the entire ZIP.
  class LocalFileReader extends Reader<Blob> {
    constructor() { super(file); this.size = file.size; }
    async readUint8Array(offset: number, length: number) {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > file.size) {
        throw new Error("فهرس ZIP غير صالح أو الملف غير مكتمل. أعد تنزيله أو تصديره.");
      }
      if (length > MAX_DIRECTORY_BYTES) throw new Error("فهرس الملفات داخل ZIP كبير جداً. استورد أرشيفاً يحتوي نص المحادثة والفويسات فقط.");
      const slice = file.slice(offset, offset + length);
      if (slice.size !== length) throw new Error("المتصفح لا يستطيع قراءة أجزاء هذا الملف. حدّث المتصفح أو جرّب الكمبيوتر.");
      const data = await slice.arrayBuffer();
      if (data.byteLength !== length) throw new Error("تعذّرت قراءة جزء من ZIP. احفظ الملف كاملاً على الجهاز ثم أعد المحاولة.");
      return new Uint8Array(data);
    }
  }
  return new ZipReader(new LocalFileReader(), { useWebWorkers: false, checkCrc32: true, strictness: "strict", filenameValidation: "tolerant" });
}

function clean(value: string) { return value.normalize("NFC").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ""); }
function basename(value: string) { return clean(value).split(/[\\/]/).pop() ?? value; }

export function inferChatName(fileName: string) {
  const name = clean(fileName).replace(/\.(?:txt|zip)$/i, "");
  for (const pattern of [/WhatsApp Chat with\s+(.+)/i, /WhatsApp Chat\s*[-–—]\s*(.+)/i, /محادثة واتساب مع\s+(.+)/i, /دردشة واتساب مع\s+(.+)/i]) {
    const match = name.match(pattern);
    if (match?.[1]) return match[1].trim().slice(0, 140);
  }
  return name && !/^_?chat$/i.test(name) ? name.slice(0, 140) : "محادثة مستوردة";
}

export function parseMessageLines(text: string) {
  const normalized = clean(text).replace(/\u202f/g, " ")
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)));
  const messages: Array<{ stamp: string; sender: string; body: string }> = [];
  let current: (typeof messages)[number] | undefined;
  for (const line of normalized.split(/\r?\n/)) {
    const match = line.match(/^\[([^\]]+)]\s*([^:]+):\s*([\s\S]*)$/)
      ?? line.match(/^(.+?\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM|ص|م)?)\s+-\s+([^:]+):\s*([\s\S]*)$/i);
    if (match) {
      if (current) messages.push(current);
      current = { stamp: match[1].trim().slice(0, 128), sender: match[2].trim().slice(0, 160), body: match[3].trim() };
    } else if (current) current.body += `\n${line}`;
  }
  if (current) messages.push(current);
  return messages;
}

function stampParts(stamp: string) {
  const value = stamp.replace(/,/g, " ").replace(/\s+/g, " ").trim();
  const match = value.match(/(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM|ص|م)?)/i);
  return { time: match?.[1] ?? "وقت غير معروف", date: value.replace(match?.[0] ?? "", "").trim() || "تاريخ غير معروف" };
}

export function validateArchiveEntries(entries: Array<Pick<Entry, "filename" | "directory" | "uncompressedSize"> & Partial<Pick<Entry, "symlink" | "encrypted">>>, includeImages = false) {
  if (entries.length > 50_000) throw new Error("ملف المحادثة يحتوي عدداً كبيراً جداً من الملفات. صدّر فترة أقصر.");
  for (const entry of entries) {
    const path = clean(entry.filename);
    if (basename(path).length > 255) throw new Error("أحد أسماء الملفات داخل ZIP طويل جداً.");
    if (path.includes("\0") || /(^|[\\/])\.\.([\\/]|$)/.test(path) || /^[\\/]|^[a-z]:/i.test(path) || entry.symlink) throw new Error("ملف ZIP يحتوي مسارات غير آمنة.");
    if (entry.directory) continue;
    const size = entry.uncompressedSize;
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("تعذّر التحقق من أحجام الملفات داخل ZIP.");
    if (isIgnored(path)) continue;
    if (/\.txt$/i.test(path) && size > MAX_TEXT_BYTES) throw new Error("سجل المحادثة كبير جداً. صدّر فترة أقصر.");
    if (isAudio(path) && size > MAX_VOICE_BYTES) {
      throw new Error(`الفويس «${basename(path)}» أكبر من 30 MB. استبعده من الملف وأعد المحاولة.`);
    }
    if (includeImages && isImage(path) && size > MAX_IMAGE_BYTES) throw new Error(`الصورة «${basename(path)}» أكبر من 20 MB ولا يمكن حفظها ضمن النسخة الآمنة.`);
    if ((isAudio(path) || /\.txt$/i.test(path) || (includeImages && isImage(path))) && entry.encrypted) throw new Error("ZIP محمي بكلمة مرور. استخدم ملف التصدير الأصلي غير المشفّر من واتساب.");
  }
}

export async function importChatArchive(file: Blob & { name: string }, onProgress: (message: string, counts?: { done: number; total: number }) => void): Promise<Chat> {
  if (!/\.zip$/i.test(file.name)) throw new Error("اختر ملف ZIP الناتج عن تصدير الدردشة مع الوسائط من واتساب.");
  if (!file.size || !Number.isSafeInteger(file.size)) throw new Error("اختر ملف ZIP غير فارغ ومحفوظاً بالكامل على الجهاز.");
  onProgress("نقرأ فهرس ZIP دون تحميل الملف كاملاً في الذاكرة… اترك التطبيق مفتوحاً.");
  const zip = await openArchive(file);
  try {
    const allEntries: Entry[] = [];
    for await (const entry of zip.getEntriesGenerator()) {
      allEntries.push(entry);
      if (allEntries.length > 50_000) throw new Error("ملف المحادثة يحتوي عدداً كبيراً جداً من الملفات. صدّر فترة أقصر.");
    }
    validateArchiveEntries(allEntries);
    const entries = allEntries.filter((entry): entry is FileEntry => !entry.directory && !isIgnored(entry.filename));
    const textEntries = entries.filter((entry) => /\.txt$/i.test(entry.filename));
    const textEntry = textEntries.find((entry) => /^_?chat\.txt$/i.test(basename(entry.filename)))
      ?? textEntries.find((entry) => /WhatsApp|واتساب/i.test(basename(entry.filename))) ?? textEntries[0];
    if (!textEntry) throw new Error("لم نجد سجل المحادثة TXT داخل ZIP. صدّر محادثة واحدة مع الوسائط.");
    const audioEntries = entries.filter((entry) => isAudio(entry.filename));
    if (!audioEntries.length) throw new Error("لم نجد فويسات. صدّر الدردشة مجدداً واختر إرفاق الوسائط.");
    const audioBytes = audioEntries.reduce((total, entry) => total + entry.uncompressedSize, 0);
    if (audioBytes > 8 * 1024 ** 3) throw new Error("حجم الفويسات بعد فك الضغط يتجاوز 8 GB. صدّر فترة أقصر.");
    onProgress(`وجدنا ${audioEntries.length} فويس (${formatBytes(audioBytes)}). نحفظ المحادثة أولاً…`, { done: 0, total: audioEntries.length });
    await checkImportSpace(audioBytes, audioEntries.length);
    const text = await (await readZipEntryBlob(textEntry, MAX_TEXT_BYTES, "text/plain")).text();
    const messages = parseMessageLines(text);
    const byName = new Map<string, FileEntry>();
    for (const entry of audioEntries) {
      const name = basename(entry.filename).toLowerCase();
      if (byName.has(name)) throw new Error("يوجد ملفان صوتيان بالاسم نفسه داخل ZIP. صدّر محادثة واحدة لتفادي خلط مصادر الفويسات.");
      byName.set(name, entry);
    }
    const linked = new Set<string>();
    const queued: Array<{ entry: FileEntry; sender: string; date: string; time: string }> = [];
    const extension = new RegExp(`\\.(?:${AUDIO_EXTENSIONS.join("|")})`, "gi");
    for (const message of messages) {
      let previousEnd = 0;
      for (const match of message.body.matchAll(extension)) {
        const end = match.index + match[0].length;
        // Filenames were limited to 255 characters during directory validation.
        const window = message.body.slice(Math.max(previousEnd, end - 255), end);
        previousEnd = end;
        const candidate = window.split(/[\n<>:"?*|/\\]/).at(-1)!.trim().toLowerCase();
        let entry = byName.get(candidate);
        // Some exports prepend an attachment label. Match suffixes without scanning every voice.
        if (!entry) {
          const words = candidate.split(/\s+/);
          for (let index = 1; index < words.length && !entry; index += 1) entry = byName.get(words.slice(index).join(" "));
        }
        if (!entry || linked.has(entry.filename)) continue;
        linked.add(entry.filename);
        queued.push({ entry, sender: message.sender || "غير معروف", ...stampParts(message.stamp) });
      }
    }
    for (const entry of audioEntries) if (!linked.has(entry.filename)) queued.push({ entry, sender: "غير معروف", date: "تاريخ غير معروف", time: "وقت غير معروف" });
    const fromText = inferChatName(basename(textEntry.filename));
    const name = fromText === "محادثة مستوردة" ? inferChatName(file.name) : fromText;
    const chat: Chat = { id: `chat-${crypto.randomUUID()}`, name, initials: name.slice(0, 2), color: ["#19b889", "#7c77ff", "#ef8b5f", "#4e9ee7"][Date.now() % 4], importedAt: Date.now(), notes: [] };
    try {
      await beginChatImport(chat);
      for (let offset = 0; offset < queued.length;) {
        const batch: typeof queued = [];
        let batchBytes = 0;
        while (offset + batch.length < queued.length && batch.length < IMPORT_BATCH) {
          const item = queued[offset + batch.length];
          if (batch.length && batchBytes + item.entry.uncompressedSize > IMPORT_BATCH_BYTES) break;
          batch.push(item);
          batchBytes += item.entry.uncompressedSize;
        }
        // Overlap bounded file reads without multiplying the batch's memory
        // budget. Drain every reader before rollback or closing the archive.
        const records: NoteRecord[] = new Array(batch.length);
        let next = 0;
        let failed = false;
        const readers = await Promise.allSettled(Array.from({ length: Math.min(IMPORT_READERS, batch.length) }, async () => {
          while (!failed && next < batch.length) {
            const index = next++;
            const { entry, ...source } = batch[index];
            try {
              const blob = await readZipEntryBlob(entry, MAX_VOICE_BYTES, audioMime(entry.filename));
              const position = offset + index;
              records[index] = { position, note: { id: `${chat.id}:${position}`, fileName: basename(entry.filename), ...source, transcript: "", status: "pending", hasAudio: true, blob } };
            } catch (error) { failed = true; throw error; }
          }
        }));
        const failure = readers.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        await writeImportBatch(chat.id, records);
        for (const { note } of records) {
          const { blob, ...metadata } = note;
          void blob;
          chat.notes.push(metadata);
        }
        offset += records.length;
        records.length = 0;
        onProgress(`حُفظ ${chat.notes.length} من ${queued.length} فويس (${Math.floor(chat.notes.length / queued.length * 100)}٪)… اترك التطبيق مفتوحاً.`, { done: chat.notes.length, total: queued.length });
        // Let the browser paint and release each batch's audio buffers.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      await finishChatImport(chat);
      return chat;
    } catch (error) {
      await removeStoredChat(chat.id).catch(() => undefined);
      throw storageError(error);
    }
  } catch (error) {
    throw archiveError(error);
  } finally {
    await zip.close();
  }
}
