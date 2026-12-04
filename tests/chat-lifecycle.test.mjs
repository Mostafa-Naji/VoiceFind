import assert from "node:assert/strict";
import test, { beforeEach, mock } from "node:test";
import { openAsBlob } from "node:fs";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import "fake-indexeddb/auto";
import JSZip from "jszip";
import { BlobReader, ZipReader } from "@zip.js/zip.js";
import { acknowledgeCleanup, beginChatImport, cleanupJobs, closeChatDatabase, finishChatImport, getVoiceBlob, removeStoredChat, saveIndexNotes, storedChats, writeImportBatch } from "../app/lib/chat-storage.ts";
import { importChatArchive, parseMessageLines, readZipEntryBlob, validateArchiveEntries } from "../app/lib/import-chat.ts";
import { indexChat, pollingWindow } from "../app/lib/index-chat.ts";
import { audioMime, clampSeek, fingerprintKey, formatAudioTime, safeAudioFileName } from "../app/lib/voice-data.ts";

const voice = new Uint8Array([79, 103, 103, 83, 0, 2, 1, 2, 3, 4, 5, 6]);
const wait = () => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

beforeEach(async () => {
  await closeChatDatabase();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase("voicefind-local");
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
});

async function archive(name = "علي", count = 2) {
  const zip = new JSZip();
  const lines = [];
  for (let index = 0; index < count; index += 1) {
    const file = `PTT-20260827-WA${String(index).padStart(4, "0")}.opus`;
    zip.file(file, voice);
    lines.push(`[27/8/2026, 10:15:00 AM] ${name}: <attached: ${file}>`);
  }
  zip.file("_chat.txt", lines.join("\n"));
  return new File([await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })], `WhatsApp Chat with ${name}.zip`);
}

// A real disk-backed, sparse ZIP. Its large STORE member contains zero bytes;
// only headers and the tiny chat/audio payload occupy disk blocks. ZIP64 is
// emitted when sizes/offsets exceed 32 bits. No gigabyte buffer is allocated.
async function sparseArchive(paddingSize) {
  const folder = await mkdtemp(join(tmpdir(), "voicefind-large-"));
  const path = join(folder, "large.zip");
  const handle = await open(path, "w");
  const zeroChunk = Buffer.alloc(1024 ** 2);
  let paddingCrc = 0;
  for (let left = paddingSize; left > 0; left -= zeroChunk.length) paddingCrc = crc32(zeroChunk.subarray(0, Math.min(left, zeroChunk.length)), paddingCrc);
  const text = Buffer.from("[27/8/2026, 10:15:00 AM] محمد: <attached: voice.opus>");
  const members = [
    { name: "large-video.mp4", size: paddingSize, checksum: paddingCrc },
    { name: "_chat.txt", size: text.length, checksum: crc32(text), data: text },
    { name: "voice.opus", size: voice.length, checksum: crc32(voice), data: voice },
  ];
  const extra = (values) => {
    if (!values.length) return Buffer.alloc(0);
    const result = Buffer.alloc(4 + values.length * 8);
    result.writeUInt16LE(1, 0); result.writeUInt16LE(values.length * 8, 2);
    values.forEach((value, index) => result.writeBigUInt64LE(BigInt(value), 4 + index * 8));
    return result;
  };
  let offset = 0;
  const directory = [];
  try {
    for (const member of members) {
      const filename = Buffer.from(member.name);
      const largeSize = member.size >= 0xffffffff;
      const largeOffset = offset >= 0xffffffff;
      const localExtra = extra(largeSize ? [member.size, member.size] : []);
      const centralExtra = extra([...(largeSize ? [member.size, member.size] : []), ...(largeOffset ? [offset] : [])]);
      const local = Buffer.alloc(30 + filename.length + localExtra.length);
      local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(largeSize || largeOffset ? 45 : 20, 4);
      local.writeUInt16LE(0x800, 6); local.writeUInt32LE(member.checksum, 14);
      local.writeUInt32LE(largeSize ? 0xffffffff : member.size, 18); local.writeUInt32LE(largeSize ? 0xffffffff : member.size, 22);
      local.writeUInt16LE(filename.length, 26); local.writeUInt16LE(localExtra.length, 28);
      filename.copy(local, 30); localExtra.copy(local, 30 + filename.length);
      await handle.write(local, 0, local.length, offset);
      if (member.data) await handle.write(member.data, 0, member.data.length, offset + local.length);
      const central = Buffer.alloc(46 + filename.length + centralExtra.length);
      central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(45, 4); central.writeUInt16LE(largeSize || largeOffset ? 45 : 20, 6);
      central.writeUInt16LE(0x800, 8); central.writeUInt32LE(member.checksum, 16);
      central.writeUInt32LE(largeSize ? 0xffffffff : member.size, 20); central.writeUInt32LE(largeSize ? 0xffffffff : member.size, 24);
      central.writeUInt16LE(filename.length, 28); central.writeUInt16LE(centralExtra.length, 30);
      central.writeUInt32LE(largeOffset ? 0xffffffff : offset, 42);
      filename.copy(central, 46); centralExtra.copy(central, 46 + filename.length);
      directory.push(central);
      offset += local.length + member.size;
    }
    const central = Buffer.concat(directory);
    await handle.write(central, 0, central.length, offset);
    const needs64 = offset >= 0xffffffff;
    const endParts = [];
    if (needs64) {
      const end64 = Buffer.alloc(56);
      end64.writeUInt32LE(0x06064b50, 0); end64.writeBigUInt64LE(44n, 4); end64.writeUInt16LE(45, 12); end64.writeUInt16LE(45, 14);
      end64.writeBigUInt64LE(BigInt(members.length), 24); end64.writeBigUInt64LE(BigInt(members.length), 32);
      end64.writeBigUInt64LE(BigInt(central.length), 40); end64.writeBigUInt64LE(BigInt(offset), 48);
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0); locator.writeBigUInt64LE(BigInt(offset + central.length), 8); locator.writeUInt32LE(1, 16);
      endParts.push(end64, locator);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(needs64 ? 0xffff : members.length, 8); end.writeUInt16LE(needs64 ? 0xffff : members.length, 10);
    end.writeUInt32LE(needs64 ? 0xffffffff : central.length, 12); end.writeUInt32LE(needs64 ? 0xffffffff : offset, 16);
    const tail = Buffer.concat([...endParts, end]);
    await handle.write(tail, 0, tail.length, offset + central.length);
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  } finally { await handle.close(); }
  const nativeBlob = await openAsBlob(path);
  const diskSize = (await stat(path)).size;
  // This Node runtime truncates openAsBlob().size to 32 bits. For the ZIP64
  // fixture, expose the real disk file through the same slice/arrayBuffer API.
  // This checks 64-bit archive parsing, not a browser's >4 GB File implementation.
  const rangeHandle = nativeBlob.size === diskSize ? undefined : await open(path, "r");
  const file = rangeHandle ? {
    size: diskSize,
    slice(start, end) {
      return { size: end - start, async arrayBuffer() {
        const data = new Uint8Array(end - start);
        let read = 0;
        while (read < data.length) {
          const { bytesRead } = await rangeHandle.read(data, read, data.length - read, start + read);
          if (!bytesRead) throw new Error("Unexpected end of sparse fixture");
          read += bytesRead;
        }
        return data.buffer;
      } };
    },
  } : nativeBlob;
  Object.defineProperty(file, "name", { value: "WhatsApp Chat with الكبيرة.zip" });
  const slice = file.slice.bind(file);
  const reads = [];
  file.arrayBuffer = () => assert.fail("must not buffer the full archive");
  file.stream = () => assert.fail("must not stream the full archive");
  file.slice = (start, end) => {
    reads.push(end - start);
    assert.ok(end - start <= 16 * 1024 ** 2, "all reads must be bounded before allocation");
    return slice(start, end);
  };
  return { file, reads, diskSize, nativeBlob: !rangeHandle, cleanup: async () => { await rangeHandle?.close(); await rm(folder, { recursive: true, force: true }); } };
}

for (const gigabytes of [1.25, 4.25]) {
  test(`imports a ${gigabytes} GiB disk-backed ZIP without reading the large video or buffering the archive`, async (t) => {
    const fixture = await sparseArchive(gigabytes * 1024 ** 3);
    try {
      assert.ok(fixture.file.size > gigabytes * 1024 ** 3, `disk size ${fixture.diskSize}; Blob size ${fixture.file.size}`);
      const tail = new DataView(await fixture.file.slice(fixture.file.size - 22, fixture.file.size).arrayBuffer());
      assert.equal(tail.getUint32(0, true), 0x06054b50, "sparse fixture ends with a valid ZIP directory record");
      const chat = await importChatArchive(fixture.file, () => {});
      assert.equal(chat.name, "الكبيرة");
      assert.equal(chat.notes.length, 1);
      assert.equal(chat.notes[0].sender, "محمد");
      assert.deepEqual(new Uint8Array(await (await getVoiceBlob(chat.notes[0].id)).arrayBuffer()), voice);
      await closeChatDatabase();
      assert.equal((await storedChats())[0].notes.length, 1);
      const bytesRead = fixture.reads.reduce((sum, bytes) => sum + bytes, 0);
      assert.ok(bytesRead < 1024 ** 2, `read only the directory and selected entries, got ${bytesRead} bytes`);
      t.diagnostic(`ZIP size: ${fixture.file.size} bytes; actual requested reads: ${bytesRead} bytes; ZIP64: ${gigabytes > 4}; native Blob: ${fixture.nativeBlob}`);
    } finally { await fixture.cleanup(); }
  });
}

async function savedChat(id = "chat-one", count = 1, status = "pending") {
  const chat = { id, name: id, initials: "م", color: "#19b889", importedAt: Date.now(), notes: Array.from({ length: count }, (_, index) => ({
    id: `${id}:${index}`, fileName: `voice-${index}.opus`, sender: "محمد", date: "27/8/2026", time: "10:00", transcript: status === "ready" ? "المروحة" : "", status, hasAudio: true,
    ...(status === "cloud" ? { cloudId: `cloud-id-${index}` } : {}),
  })) };
  await beginChatImport(chat);
  await writeImportBatch(chat.id, chat.notes.map((note, position) => ({ note: { ...note, blob: new Blob([voice]) }, position })));
  await finishChatImport(chat);
  return chat;
}

test("imports a second chat with colliding filenames without replacing the first, and survives reopening", async () => {
  const first = await importChatArchive(await archive("محمد", 14), () => {});
  await saveIndexNotes(first.id, [{ position: 0, note: { ...first.notes[0], status: "ready", transcript: "المروحة في المستودع", cloudId: "cloud-first" } }], "fingerprint");
  const progress = [];
  const second = await importChatArchive(await archive("علي", 3), (message) => progress.push(message));
  assert.notEqual(first.id, second.id);
  assert.equal(first.notes[0].fileName, second.notes[0].fileName);
  assert.notEqual(first.notes[0].id, second.notes[0].id);
  await closeChatDatabase();
  const chats = await storedChats();
  assert.equal(chats.length, 2);
  assert.equal(chats.find((chat) => chat.id === first.id).notes[0].transcript, "المروحة في المستودع");
  assert.equal(chats.find((chat) => chat.id === second.id).notes.length, 3);
  assert.equal(chats.find((chat) => chat.id === second.id).name, "علي");
  assert.equal(chats[0].notes[0].blob, undefined, "metadata loading must not load all audio into memory");
  assert.equal(chats[0].notes[0].audioUrl, undefined);
  assert.ok(progress.at(-1).includes("3"));
  assert.equal((await getVoiceBlob(first.notes[0].id)).size, voice.length);
});

test("reselecting the exact same ZIP remains importable with unique identities", async () => {
  const file = await archive();
  const a = await importChatArchive(file, () => {});
  const b = await importChatArchive(file, () => {});
  assert.notEqual(a.id, b.id);
  assert.equal((await storedChats()).length, 2);
});

test("invalid imports and failed partial imports leave existing results untouched", async () => {
  const original = await savedChat("keep", 1, "ready");
  await assert.rejects(importChatArchive(new File(["broken"], "bad.zip"), () => {}));
  await assert.rejects(importChatArchive(await archive("فشل", 13), (message) => { if (message.startsWith("حُفظ")) throw new Error("simulated interruption"); }), /simulated interruption/);
  const chats = await storedChats();
  assert.deepEqual(chats.map((chat) => chat.id), [original.id]);
  assert.equal(chats[0].notes[0].transcript, "المروحة");
});

test("storage preflight checks only required audio and never removes existing conversations", async () => {
  const original = await savedChat("keep-quota", 1, "ready");
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const storage = { estimate: async () => ({ quota: 1024, usage: 0 }) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { storage } });
  try {
    await assert.rejects(importChatArchive(await archive(), () => {}), /مساحة حفظ التطبيق/);
    assert.deepEqual((await storedChats()).map((chat) => chat.id), [original.id]);
    storage.estimate = async () => { throw new Error("not supported"); };
    await importChatArchive(await archive(), () => {});
    assert.equal((await storedChats()).length, 2, "unavailable estimates must not block a valid import");
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
    else delete globalThis.navigator;
  }
});

test("corrupted audio fails its checksum and rolls back only the new import", async () => {
  const original = await savedChat("keep-crc", 1, "ready");
  const zip = new JSZip();
  zip.file("voice.opus", voice);
  zip.file("_chat.txt", "[27/8/2026, 10:00:00 AM] محمد: voice.opus");
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "STORE" });
  bytes[30 + "voice.opus".length] ^= 0xff;
  await assert.rejects(importChatArchive(new File([bytes], "broken-audio.zip"), () => {}), /تالف/);
  assert.deepEqual((await storedChats()).map((chat) => chat.id), [original.id]);
  assert.equal((await getVoiceBlob(original.notes[0].id)).size, voice.length);
});

test("flushes large voices by byte budget before collecting twelve recordings", async () => {
  const zip = new JSZip();
  const payload = new Uint8Array(13 * 1024 ** 2);
  const lines = [];
  for (let index = 0; index < 3; index++) {
    zip.file(`large-${index}.opus`, payload);
    lines.push(`[27/8/2026, 10:00:00 AM] محمد: large-${index}.opus`);
  }
  zip.file("_chat.txt", lines.join("\n"));
  const file = new File([await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })], "large-voices.zip");
  const savedCounts = [];
  const chat = await importChatArchive(file, (message) => { if (message.startsWith("حُفظ")) savedCounts.push(Number(message.match(/\d+/)[0])); });
  assert.deepEqual(savedCounts, [1, 2, 3], "each large recording must be committed before reading the next");
  assert.equal((await getVoiceBlob(chat.notes[2].id)).size, payload.length);
});

test("rejects a huge central directory before allocating its declared range", async () => {
  const size = 17 * 1024 ** 2 + 22;
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0); endRecord.writeUInt16LE(1, 8); endRecord.writeUInt16LE(1, 10);
  endRecord.writeUInt32LE(size - 22, 12);
  const file = { name: "malicious-directory.zip", size, slice(start, end) {
    assert.ok(end - start < 1024 ** 2, "do not allocate the attacker-declared directory");
    const bytes = Buffer.alloc(end - start);
    if (start === 0) bytes.writeUInt32LE(0x02014b50, 0);
    if (end === size) endRecord.copy(bytes, bytes.length - 22);
    return new Blob([bytes]);
  } };
  await assert.rejects(importChatArchive(file, () => {}), /فهرس الملفات/);
  assert.deepEqual(await storedChats(), []);
});

test("deleting a chat immediately deletes its local text and audio and leaves the other chat intact", async () => {
  const first = await savedChat("delete", 2, "cloud");
  const second = await savedChat("keep", 1, "ready");
  await removeStoredChat(first.id, "only-a-key-hash");
  await closeChatDatabase();
  assert.deepEqual((await storedChats()).map((chat) => chat.id), [second.id]);
  assert.equal(await getVoiceBlob(first.notes[0].id), undefined);
  assert.ok(await getVoiceBlob(second.notes[0].id));
  const jobs = await cleanupJobs();
  assert.equal(jobs.length, 2);
  assert.deepEqual(Object.keys(jobs[0]).sort(), ["cloudId", "createdAt", "id", "keyFingerprint"]);
  await acknowledgeCleanup([jobs[0].id]);
  assert.equal((await cleanupJobs()).length, 1, "unconfirmed provider deletes must remain queued");
});

test("large deletion never reads audio values or iterates per-record cursors", async (t) => {
  const chat = await savedChat("large-delete", 2000, "cloud");
  const keep = await savedChat("unrelated", 1, "ready");
  const original = IDBIndex.prototype.getAll;
  const values = mock.method(IDBIndex.prototype, "getAll", function (...args) {
    assert.notEqual(this.objectStore.name, "voice-blobs", "audio bytes must not be loaded for deletion");
    return original.apply(this, args);
  });
  const cursors = mock.method(IDBIndex.prototype, "openCursor", () => assert.fail("bulk deletion must not use per-record cursor round trips"));
  const started = performance.now();
  try { await removeStoredChat(chat.id, "fingerprint"); }
  finally { values.mock.restore(); cursors.mock.restore(); }
  t.diagnostic(`Deleted 2000 simulated records in ${Math.round(performance.now() - started)} ms; not a Safari benchmark`);
  assert.deepEqual((await storedChats()).map((item) => item.id), [keep.id]);
  assert.equal((await cleanupJobs()).length, 2000);
  assert.equal(await getVoiceBlob(chat.notes.at(-1).id), undefined);
  assert.ok(await getVoiceBlob(keep.notes[0].id));
});

test("deletion reports only committed batches, pauses, and resumes after reopening without resurrecting notes", async () => {
  const chat = await savedChat("pause-delete", 230, "cloud");
  const keep = await savedChat("keep-paused", 1, "ready");
  const controller = new AbortController();
  const progress = [];
  const result = await removeStoredChat(chat.id, "fingerprint", {
    signal: controller.signal,
    onProgress(value) { progress.push(value); if (value.removed === 100) controller.abort(); },
  });
  assert.equal(result.paused, true);
  assert.deepEqual(progress.map((value) => value.removed), [0, 100]);
  await closeChatDatabase();
  const remaining = (await storedChats()).find((item) => item.id === chat.id);
  assert.deepEqual(remaining.deletion, { removed: 100, total: 230 });
  assert.equal(remaining.notes.length, 130);
  assert.equal((await cleanupJobs()).length, 100);
  assert.equal(await getVoiceBlob(chat.notes[0].id), undefined);
  assert.ok(await getVoiceBlob(remaining.notes[0].id));
  assert.equal(await saveIndexNotes(chat.id, [{ position: 0, note: { ...chat.notes[0], cloudId: "late-paused" } }], "fingerprint"), false);
  assert.equal((await storedChats()).find((item) => item.id === chat.id).notes.length, 130);
  const resumed = [];
  assert.equal((await removeStoredChat(chat.id, "fingerprint", { onProgress(value) { resumed.push(value); } })).paused, false);
  assert.equal(resumed[0].removed, 100);
  assert.deepEqual(resumed.at(-1), { removed: 230, total: 230, stage: "done" });
  assert.deepEqual((await storedChats()).map((item) => item.id), [keep.id]);
  assert.equal((await cleanupJobs()).length, 231);
});

test("cancelling an in-flight deletion batch rolls back that batch and its cleanup jobs", async () => {
  const chat = await savedChat("abort-batch", 130, "cloud");
  const controller = new AbortController();
  const original = IDBObjectStore.prototype.delete;
  const deletion = mock.method(IDBObjectStore.prototype, "delete", function (...args) {
    const request = original.apply(this, args);
    if (this.name === "voice-notes") request.addEventListener("success", () => controller.abort(), { once: true });
    return request;
  });
  let result;
  try { result = await removeStoredChat(chat.id, "fingerprint", { signal: controller.signal }); }
  finally { deletion.mock.restore(); }
  assert.equal(result.paused, true);
  assert.equal(result.progress.removed, 0);
  assert.equal((await storedChats())[0].notes.length, 130);
  assert.equal((await cleanupJobs()).length, 0);
  assert.ok(await getVoiceBlob(chat.notes[0].id));
});

test("cancelling before deletion starts does not mark or change the conversation", async () => {
  const chat = await savedChat("cancel-before");
  const controller = new AbortController(); controller.abort();
  assert.equal((await removeStoredChat(chat.id, "", { signal: controller.signal })).paused, true);
  const saved = (await storedChats())[0];
  assert.equal(saved.deletion, undefined);
  assert.equal(saved.notes.length, 1);
});

test("late writes cannot resurrect a deleted chat and still remember cloud cleanup", async () => {
  const chat = await savedChat();
  await removeStoredChat(chat.id);
  const exists = await saveIndexNotes(chat.id, [{ position: 0, note: { ...chat.notes[0], status: "cloud", cloudId: "cloud-late" } }], "fingerprint");
  assert.equal(exists, false);
  assert.equal((await storedChats()).length, 0);
  assert.equal((await cleanupJobs())[0].cloudId, "cloud-late");
});

test("indexing fetches searchable results while the last upload is still unfinished; pause preserves progress", async () => {
  const chat = await savedChat("overlap", 6);
  const controller = new AbortController();
  const lastUpload = deferred();
  const ready = deferred();
  let submissions = 0;
  let visible;
  const run = indexChat(chat, {
    signal: controller.signal, wait,
    loadAudio: (note) => getVoiceBlob(note.id),
    save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
    submit: async () => { const id = ++submissions; if (id === 6) await lastUpload.promise; return { id: `cloud-overlap-${id}` }; },
    status: async (ids) => ids.map((id) => ({ id, status: "completed", text: "المروحة جاهزة", duration: 21 })),
    onChange: (updated) => { visible = updated; if (submissions === 6 && updated.notes.some((note) => note.status === "ready")) ready.resolve(); },
    onProgress() {},
  });
  await ready.promise;
  assert.equal(submissions, 6);
  assert.ok(visible.notes.some((note) => note.transcript.includes("المروحة")));
  controller.abort();
  lastUpload.resolve();
  const result = await run;
  assert.equal(result.paused, true);
  await closeChatDatabase();
  const reloaded = (await storedChats())[0];
  assert.ok(reloaded.notes.some((note) => note.status === "ready"));
  assert.ok(reloaded.notes.some((note) => note.cloudId === "cloud-overlap-6"));
  assert.equal(reloaded.notes.length, 6);
});

test("deleting during an in-flight upload keeps the chat deleted after the response arrives", async () => {
  const chat = await savedChat("inflight");
  const submitted = deferred();
  const response = deferred();
  const controller = new AbortController();
  const run = indexChat(chat, {
    signal: controller.signal, wait,
    loadAudio: (note) => getVoiceBlob(note.id), save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
    submit: async () => { submitted.resolve(); await response.promise; return { id: "cloud-inflight" }; },
    status: async () => [], onChange() {}, onProgress() {},
  });
  await submitted.promise;
  controller.abort();
  await removeStoredChat(chat.id);
  response.resolve();
  const result = await run;
  assert.equal(result.deleted, true);
  assert.equal((await storedChats()).length, 0);
  assert.equal((await cleanupJobs())[0].cloudId, "cloud-inflight");
});

test("completed indexing keeps the conversation and original audio after reopening", async () => {
  const chat = await savedChat("finished", 3, "cloud");
  const result = await indexChat(chat, {
    signal: new AbortController().signal, wait, loadAudio: async () => undefined,
    save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
    submit: async () => { assert.fail("existing cloud jobs must never be reuploaded"); },
    status: async (ids) => ids.map((id, index) => ({ id, status: "completed", text: index === 0 ? "" : "تم الحفظ" })),
    onChange() {}, onProgress() {},
  });
  assert.ok(result.chat.notes.every((note) => note.status === "ready"), "speechless voices are completed, not endlessly retried");
  await closeChatDatabase();
  const reloaded = (await storedChats())[0];
  assert.equal(reloaded.notes.length, 3);
  assert.ok(reloaded.notes.every((note) => note.status === "ready"));
  assert.ok(await getVoiceBlob(reloaded.notes[0].id));
  assert.equal((await cleanupJobs()).length, 3);
});

test("a failed result save never schedules cloud deletion or loses the previous cloud ID", async () => {
  const chat = await savedChat("full-disk", 1, "cloud");
  await assert.rejects(indexChat(chat, {
    signal: new AbortController().signal, wait, loadAudio: async () => undefined,
    save: async () => { throw new DOMException("disk full", "QuotaExceededError"); },
    submit: async () => { assert.fail("not needed"); },
    status: async (ids) => ids.map((id) => ({ id, status: "completed", text: "keep this result" })),
    onChange() {}, onProgress() {},
  }), /disk full/);
  assert.equal((await cleanupJobs()).length, 0);
  assert.equal((await storedChats())[0].notes[0].cloudId, "cloud-id-0");
});

test("a non-retryable provider failure stops safely without dropping its cloud ID or other completed results", async () => {
  const chat = await savedChat("provider-blocked", 2, "cloud");
  await assert.rejects(indexChat(chat, {
    signal: new AbortController().signal, wait, loadAudio: async () => undefined,
    save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
    submit: async () => { assert.fail("existing jobs must not be resubmitted"); },
    status: async (ids) => [{ id: ids[0], status: "completed", text: "saved first" }, { id: ids[1], status: "retry", code: "provider_rejected", error: "account needs attention" }],
    onChange() {}, onProgress() {},
  }), /account needs attention/);
  const notes = (await storedChats())[0].notes;
  assert.equal(notes[0].transcript, "saved first");
  assert.equal(notes[1].cloudId, "cloud-id-1");
});

test("polling rotates beyond a stalled first window in a 7151-job conversation", async () => {
  const active = Array.from({ length: 7151 }, (_, index) => ({ cloudId: `large-cloud-${index}` }));
  const seen = new Set();
  let after;
  for (let batch = 0; batch < 144; batch += 1) {
    const window = pollingWindow(active, after);
    assert.ok(window.length <= 50);
    window.forEach((item) => seen.add(item.cloudId));
    after = window.at(-1).cloudId;
  }
  assert.equal(seen.size, 7151);
});

test("polling advances when its last result completes despite a stalled prefix", async () => {
  const chat = await savedChat("cursor-removal", 120, "cloud");
  const controller = new AbortController();
  const seen = new Set();
  const delays = [];
  let rounds = 0;
  await indexChat(chat, {
    signal: controller.signal,
    wait: async (ms) => { delays.push(ms); if (++rounds === 3) controller.abort(); },
    loadAudio: async () => undefined,
    save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
    submit: async () => assert.fail("existing jobs must not upload again"),
    status: async (ids) => ids.map((id) => {
      seen.add(id);
      return { id, status: id === "cloud-id-49" ? "completed" : "processing", text: "ready" };
    }),
    onChange() {}, onProgress() {},
  });
  assert.equal(seen.size, 120, "the completed cursor must not send the next scan back to the stalled prefix");
  assert.deepEqual(delays, [500, 1000, 4000], "scan unseen windows faster, then back off between sweeps");
});

test("a network outage stops new submissions instead of marking the entire queue as failed", async () => {
  const chat = await savedChat("outage", 100);
  let submissions = 0;
  await assert.rejects(indexChat(chat, {
    signal: new AbortController().signal, wait, loadAudio: (note) => getVoiceBlob(note.id),
    save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
    submit: async () => { submissions++; await wait(); throw Object.assign(new Error("offline"), { code: "network_error" }); },
    status: async () => [], onChange() {}, onProgress() {},
  }), /offline/);
  assert.ok(submissions <= 8);
  assert.ok((await storedChats())[0].notes.every((note) => note.status === "pending"));
});

test("an upload proven not to have created a job can retry safely and still publish its result", async () => {
  const chat = await savedChat("safe-retry", 1);
  let attempts = 0;
  const progress = [];
  const result = await indexChat(chat, {
    signal: new AbortController().signal, wait, loadAudio: (note) => getVoiceBlob(note.id),
    save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
    submit: async () => { if (++attempts === 1) throw Object.assign(new Error("upload interrupted"), { code: "network_error", retrySafe: true }); return { id: "cloud-recovered" }; },
    status: async () => [{ id: "cloud-recovered", status: "completed", text: "وصلت النتيجة" }],
    onChange() {}, onProgress(value) { progress.push(value); },
  });
  assert.equal(attempts, 2);
  assert.equal(result.chat.notes[0].status, "ready");
  assert.equal((await storedChats())[0].notes[0].transcript, "وصلت النتيجة");
  assert.ok(progress.some((value) => value.message?.includes("بأمان")));
});

test("safe retries are bounded and a manual pause never causes another submission", async () => {
  for (const pause of [false, true]) {
    const chat = await savedChat(`retry-bound-${pause}`, 1);
    const controller = new AbortController();
    let attempts = 0;
    const run = indexChat(chat, {
      signal: controller.signal, wait, loadAudio: (note) => getVoiceBlob(note.id),
      save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
      submit: async () => { attempts++; if (pause) controller.abort(); throw Object.assign(new Error("unavailable"), { code: "network_error", retrySafe: true }); },
      status: async () => [], onChange() {}, onProgress() {},
    });
    if (pause) assert.equal((await run).paused, true);
    else await assert.rejects(run, /unavailable/);
    assert.equal(attempts, pause ? 1 : 3);
    assert.equal((await storedChats()).find((item) => item.id === chat.id).notes[0].status, "pending");
  }
});

test("two result batches overlap and the faster batch is saved and shown immediately", async () => {
  const chat = await savedChat("parallel-poll", 50, "cloud");
  const slow = deferred(), visible = deferred();
  const controller = new AbortController();
  let calls = 0;
  const run = indexChat(chat, {
    signal: controller.signal, wait, loadAudio: async () => undefined,
    save: (records) => saveIndexNotes(chat.id, records, "fingerprint"),
    submit: async () => { assert.fail("already uploaded"); },
    status: async (ids) => { calls++; if (ids[0] === "cloud-id-0") await slow.promise; return ids.map((id) => ({ id, status: "completed", text: "ready" })); },
    onChange(updated) { if (updated.notes.filter((note) => note.status === "ready").length === 25) visible.resolve(); }, onProgress() {},
  });
  await visible.promise;
  assert.equal(calls, 2);
  assert.equal((await storedChats())[0].notes.filter((note) => note.status === "ready").length, 25);
  controller.abort(); slow.resolve(); await run;
});

test("migrates the existing v3 7151-note store without dropping text, cloud jobs, or audio", async () => {
  const legacy = await new Promise((resolve, reject) => {
    const request = indexedDB.open("voicefind-local", 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of ["chats", "chat-metadata", "chat-headers", "voice-notes", "voice-blobs"]) {
        const store = db.createObjectStore(name, { keyPath: "id" });
        if (name === "voice-notes" || name === "voice-blobs") store.createIndex("chatId", "chatId");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise((resolve, reject) => {
    const tx = legacy.transaction(["chat-headers", "voice-notes", "voice-blobs"], "readwrite");
    tx.objectStore("chat-headers").put({ id: "legacy", name: "القديمة", initials: "ق", color: "#19b889", importedAt: 1 });
    for (let position = 0; position < 7151; position += 1) {
      tx.objectStore("voice-notes").put({ id: `old-${position}`, chatId: "legacy", position, fileName: "voice.opus", sender: "محمد", date: "20/8/2026", time: "10:00", transcript: position === 0 ? "المروحة" : "", status: position === 0 ? "ready" : "cloud", cloudId: `cloud-old-${position}` });
    }
    tx.objectStore("voice-blobs").put({ id: "old-0", chatId: "legacy", blob: new Blob([voice]) });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  legacy.close();
  const chats = await storedChats();
  assert.equal(chats[0].notes.length, 7151);
  assert.equal(chats[0].notes[0].transcript, "المروحة");
  assert.equal(chats[0].notes.at(-1).cloudId, "cloud-old-7150");
  assert.equal(chats[0].notes[0].hasAudio, true);
  assert.ok(await getVoiceBlob("old-0"));
  assert.equal(chats[0].notes[0].cloudId, undefined);
  assert.equal((await cleanupJobs())[0].cloudId, "cloud-old-0");
});

test("parses Android Arabic digits and iOS multiline exports", () => {
  const result = parseMessageLines("٢٧/٨/٢٠٢٦، ١٠:١٥ م - محمد: PTT-1.opus\n[27/8/2026, 10:16:00 PM] Ali: first line\nsecond line");
  assert.equal(result.length, 2);
  assert.equal(result[0].sender, "محمد");
  assert.ok(result[0].stamp.includes("10:15"));
  assert.equal(result[1].body, "first line\nsecond line");
});

test("rejects traversal and oversized expanded archive members before decompression", () => {
  assert.throws(() => validateArchiveEntries([{ filename: "../safe.opus", directory: false, uncompressedSize: 10 }]), /غير آمنة/);
  assert.throws(() => validateArchiveEntries([{ filename: "large.opus", directory: false, uncompressedSize: 31 * 1024 * 1024 }]), /30 MB/);
  assert.throws(() => validateArchiveEntries([{ filename: "_chat.txt", directory: false, uncompressedSize: 26 * 1024 * 1024 }]), /كبير/);
  assert.throws(() => validateArchiveEntries([{ filename: "voice.opus", directory: false, uncompressedSize: 10, symlink: true }]), /غير آمنة/);
  assert.throws(() => validateArchiveEntries([{ filename: "voice.opus", directory: false, uncompressedSize: 10, encrypted: true }]), /كلمة مرور/);
  assert.doesNotThrow(() => validateArchiveEntries([{ filename: "large-video.mp4", directory: false, uncompressedSize: 5 * 1024 ** 3 }]), "irrelevant media is never expanded and must not trigger an archive-wide 2 GB limit");
});

test("streamed ZIP extraction stops at the actual byte limit, independent of archive metadata", async () => {
  const zip = new JSZip();
  zip.file("voice.opus", new Uint8Array(200_000));
  const loaded = new ZipReader(new BlobReader(new Blob([await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })])), { useWebWorkers: false });
  try {
    const [entry] = await loaded.getEntries();
    await assert.rejects(readZipEntryBlob(entry, 1024), /يتجاوز/);
    await assert.rejects(readZipEntryBlob({ ...entry, uncompressedSize: 100 }, 300_000), /يتجاوز/);
  } finally { await loaded.close(); }
});

test("compressed voices also decode with the bundled fallback when native deflate-raw is unavailable", async () => {
  const file = await archive("قديم", 1);
  const network = mock.method(globalThis, "fetch", async () => { assert.fail("fallback decompression must not fetch external code or send the archive"); });
  const loaded = new ZipReader(new BlobReader(file), { useWebWorkers: false, useCompressionStream: false });
  try {
    const entries = await loaded.getEntries();
    const entry = entries.find((item) => item.filename.endsWith(".opus"));
    const blob = await readZipEntryBlob(entry, 1024);
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), voice);
  } finally { await loaded.close(); network.mock.restore(); }
});

for (const version of [1, 2]) {
  test(`preserves pre-v3 conversations and blobs while migrating database v${version}`, async () => {
    const legacy = await new Promise((resolve, reject) => {
      const request = indexedDB.open("voicefind-local", version);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("chats", { keyPath: "id" });
        if (version === 2) {
          db.createObjectStore("chat-metadata", { keyPath: "id" });
          db.createObjectStore("voice-blobs", { keyPath: "id" }).createIndex("chatId", "chatId");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const note = { id: "legacy-voice", fileName: "voice.opus", sender: "محمد", date: "20/8/2026", time: "10:00", transcript: "المروحة محفوظة", status: "ready" };
    await new Promise((resolve, reject) => {
      const tx = legacy.transaction(version === 1 ? ["chats"] : ["chat-metadata", "voice-blobs"], "readwrite");
      const store = version === 1 ? "chats" : "chat-metadata";
      tx.objectStore(store).put({ id: "legacy-chat", name: "قبل التحديث", initials: "ق", color: "#19b889", importedAt: 1,
        notes: [{ ...note, ...(version === 1 ? { blob: new Blob([voice]) } : {}) }] });
      if (version === 2) tx.objectStore("voice-blobs").put({ id: note.id, chatId: "legacy-chat", blob: new Blob([voice]) });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    legacy.close();
    const chats = await storedChats();
    assert.equal(chats[0].notes[0].transcript, "المروحة محفوظة");
    assert.equal((await getVoiceBlob(note.id)).size, voice.length);
  });
}

test("player seeking is bounded and filenames/types remain safe for sharing", async () => {
  assert.equal(clampSeek(-10, 60), 0);
  assert.equal(clampSeek(90, 60), 60);
  assert.equal(clampSeek(Infinity, 60), 0);
  assert.equal(clampSeek(10, NaN), 0);
  assert.equal(formatAudioTime(59.9), "0:59");
  assert.equal(formatAudioTime(60), "1:00");
  assert.equal(audioMime("PTT.OPUS"), "audio/ogg");
  assert.equal(audioMime("voice.m4a"), "audio/mp4");
  assert.equal(safeAudioFileName("../../voice\u202e.opus"), "voice_.opus");
  assert.match(await fingerprintKey("sample-key"), /^[a-f0-9]{64}$/);
});
