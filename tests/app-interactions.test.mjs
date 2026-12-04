import assert from "node:assert/strict";
import test, { after, afterEach, beforeEach, mock } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import "fake-indexeddb/auto";
import JSZip from "jszip";
import React, { act } from "react";

// These are component tests with a simulated DOM/media API, not real-browser,
// Safari, WhatsApp, or live-provider tests.
const dom = new JSDOM('<main id="test-root"></main>', { url: "https://voicefind.test", pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
const { createRoot } = await import("react-dom/client");
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
const paused = new WeakMap();
Object.defineProperty(dom.window.HTMLMediaElement.prototype, "paused", { configurable: true, get() { return paused.get(this) ?? true; } });
Object.defineProperty(dom.window.HTMLMediaElement.prototype, "duration", { configurable: true, get() { return 25; } });
dom.window.HTMLMediaElement.prototype.play = function () {
  paused.set(this, false);
  this.dispatchEvent(new dom.window.Event("loadedmetadata"));
  this.dispatchEvent(new dom.window.Event("play"));
  return Promise.resolve();
};
dom.window.HTMLMediaElement.prototype.pause = function () { paused.set(this, true); this.dispatchEvent(new dom.window.Event("pause")); };
dom.window.HTMLMediaElement.prototype.load = function () {};

const project = fileURLToPath(new URL("../", import.meta.url));
await mkdir(join(project, ".sites-runtime"), { recursive: true });
const output = await mkdtemp(join(project, ".sites-runtime", "component-tests-"));
const bundled = await build({ stdin: { contents: 'export { default as Home } from "./app/page.tsx"; export * from "./app/lib/chat-storage.ts";', resolveDir: project, loader: "ts" }, bundle: true, platform: "node", format: "esm", write: false, external: ["react", "react/jsx-runtime", "@zip.js/zip.js"], jsx: "automatic", logLevel: "silent" });
const bundlePath = join(output, "app.mjs");
await writeFile(bundlePath, bundled.outputFiles[0].contents);
const { Home, beginChatImport, writeImportBatch, finishChatImport, storedChats, closeChatDatabase } = await import(pathToFileURL(bundlePath).href);
let root;
const container = document.getElementById("test-root");
const delay = () => new Promise((resolve) => setTimeout(resolve, 5));

async function until(predicate, message) {
  // Fake IndexedDB serializes large cursor work on this Node process. This is
  // a correctness deadline, not a real-device performance assertion.
  const deadline = performance.now() + 5000;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await act(delay);
  }
  assert.fail(`${message}; dialog: ${container.querySelector("dialog")?.textContent ?? "none"}`);
}
async function mount(language = "ar", firstOpen = false) {
  if (!firstOpen) localStorage.setItem("voicefind-guide-seen-v1", "1");
  if (language) {
    localStorage.setItem("voicefind-language-default-english-v1", "1");
    localStorage.setItem("voicefind-language", language);
  }
  root = createRoot(container);
  await act(async () => root.render(React.createElement(Home)));
  await until(() => !container.querySelector('input[type="file"]').disabled, "chat loading did not complete");
  await act(delay);
}
async function click(element) { assert.ok(element, "control exists"); await act(async () => element.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }))); }
async function setInput(element, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(element, value);
    element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    element.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
}
async function importFile(file) {
  const input = container.querySelector('input[type="file"]');
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new dom.window.Event("change", { bubbles: true })));

}
async function fixture(name, withImage = false) {
  const zip = new JSZip();
  zip.file("_chat.txt", `[27/8/2026, 10:00:00 AM] ${name}: <attached: voice.wav>`);
  zip.file("voice.wav", new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]));
  if (withImage) zip.file("IMG-0001.png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 72, 68, 82]));
  return new File([await zip.generateAsync({ type: "uint8array" })], `WhatsApp Chat with ${name}.zip`);
}

beforeEach(async () => {
  localStorage.clear();
  window.sessionStorage.clear();
  await closeChatDatabase();
  await new Promise((resolve, reject) => { const request = indexedDB.deleteDatabase("voicefind-local"); request.onsuccess = resolve; request.onerror = () => reject(request.error); });
  mock.method(globalThis, "fetch", async () => { assert.fail("component tests must never contact the real provider"); });
});
afterEach(async () => { if (root) { await act(async () => root.unmount()); root = undefined; } mock.restoreAll(); });
after(async () => { await closeChatDatabase(); dom.window.close(); await rm(output, { recursive: true, force: true }); });

test("a new install offers import without a demo, fake results or a delete action", async () => {
  await mount();
  assert.equal(container.querySelectorAll(".chat-item, .voice-card").length, 0);
  assert.equal(container.querySelector('[aria-label="البحث داخل المحادثة"]'), null);
  assert.equal(container.querySelector('[aria-label="حذف المحادثة"]'), null);
  assert.equal(container.querySelector(".start-import").disabled, false);
  assert.doesNotMatch(container.textContent, /محمد|مروحة|نتائج/);
  await importFile(new File(["invalid"], "broken.zip"));
  await until(() => Boolean(container.querySelector(".workflow-detail.step-error")), "first import error was hidden");
  assert.doesNotMatch(container.textContent, /مهمة واحدة في كل مرحلة|مهمة واحدة في كل مرة/);
  await click(container.querySelector(".dismiss-import-error"));
  assert.equal(container.querySelector(".start-import").disabled, false);
});

test("language toggle switches the primary interface and persists", async () => {
  await mount(null);
  assert.equal(container.querySelector("main").getAttribute("dir"), "ltr");
  assert.match(container.textContent, /Start with your chat/);
  assert.match(container.textContent, /Import chat/);
  await click(container.querySelector(".language-toggle"));
  assert.equal(container.querySelector("main").getAttribute("dir"), "rtl");
  assert.match(container.textContent, /ابدأ بمحادثتك/);
  assert.equal(localStorage.getItem("voicefind-language"), "ar");
  await click(container.querySelector(".language-toggle"));
  assert.equal(container.querySelector("main").getAttribute("dir"), "ltr");
  assert.equal(localStorage.getItem("voicefind-language"), "en");
  await act(async () => root.unmount());
  root = undefined;
  await mount(null);
  assert.equal(container.querySelector("main").getAttribute("dir"), "ltr");
  assert.match(container.textContent, /Start with your chat/);
});

test("existing devices are reset to English once, then the user choice is kept", async () => {
  localStorage.setItem("voicefind-language", "ar");
  await mount(null);
  assert.equal(container.querySelector("main").getAttribute("dir"), "ltr");
  assert.equal(localStorage.getItem("voicefind-language"), "en");
  await click(container.querySelector(".language-toggle"));
  assert.equal(container.querySelector("main").getAttribute("dir"), "rtl");
  assert.equal(localStorage.getItem("voicefind-language"), "ar");
  await act(async () => root.unmount());
  root = undefined;
  await mount(null);
  assert.equal(container.querySelector("main").getAttribute("dir"), "rtl");
  assert.match(container.textContent, /ابدأ بمحادثتك/);
});

test("actual import controls accept two chats, keep them after remount, and delete only the confirmed selection", async () => {
  const first = await fixture("QA One");
  const second = await fixture("QA Two");
  await mount();
  await importFile(first);
  await until(() => container.querySelector(".current-chat strong").textContent === "QA One", "first import failed");
  await importFile(second);
  await until(() => container.querySelector(".current-chat strong").textContent === "QA Two", "second import failed");
  assert.equal(container.querySelectorAll(".chat-item").length, 2);
  await act(async () => root.unmount());
  root = undefined;
  await mount();
  assert.equal(container.querySelectorAll(".chat-item").length, 2);
  assert.equal(container.querySelector(".current-chat strong").textContent, "QA Two");
  await click(container.querySelector('[aria-label="حذف المحادثة"]'));
  assert.ok(container.querySelector("dialog[open]"));
  await click(container.querySelector(".delete-actions button"));
  assert.equal((await storedChats()).length, 2, "cancel leaves both chats untouched");
  await click(container.querySelector('[aria-label="حذف المحادثة"]'));
  await click(container.querySelector(".danger-button"));
  await until(() => container.querySelectorAll(".chat-item").length === 1, "confirmed delete did not update the sidebar");
  assert.equal((await storedChats())[0].name, "QA One");
  assert.equal(container.querySelector(".current-chat strong").textContent, "QA One");
  await click(container.querySelector('[aria-label="حذف المحادثة"]'));
  await click(container.querySelector(".danger-button"));
  await until(() => Boolean(container.querySelector(".start-import")), "last delete did not return to import");
  assert.equal(container.querySelectorAll(".chat-item, .voice-card").length, 0);
  assert.doesNotMatch(container.textContent, /محمد/);
  await act(async () => root.unmount()); root = undefined;
  await mount();
  assert.ok(container.querySelector(".start-import"));
  await importFile(first);
  await until(() => container.querySelector(".current-chat strong").textContent === "QA One", "import after deleting all chats failed");
});

test("delete dialog shows committed progress, enables stopping, and resumes after remount", async () => {
  const chat = { id: "delete-ui", name: "حذف كبير", initials: "ح", color: "#19b889", importedAt: Date.now(), notes: Array.from({ length: 1200 }, (_, index) => ({
    id: `delete-ui:${index}`, fileName: `voice-${index}.opus`, sender: "تجربة", date: "27/8/2026", time: "10:00", status: "cloud", cloudId: `delete-cloud-${index}`, transcript: "", hasAudio: true,
  })) };
  await beginChatImport(chat);
  await writeImportBatch(chat.id, chat.notes.map((note, position) => ({ position, note: { ...note, blob: new Blob(["OggS0000"]) } })));
  await finishChatImport(chat);
  await mount();
  await click(container.querySelector('[aria-label="حذف المحادثة"]'));
  await click(container.querySelector(".danger-button"));
  await until(() => container.querySelector(".delete-progress progress")?.value > 0, "deletion never reported committed progress");
  const stop = container.querySelector(".delete-actions button");
  assert.equal(stop.disabled, false);
  assert.equal(stop.textContent, "إيقاف الحذف");
  assert.match(container.querySelector(".delete-progress").textContent, /المتبقي/);
  await click(stop);
  await until(() => container.querySelector(".danger-button")?.textContent === "متابعة الحذف", "stopping did not return control");
  const remaining = (await storedChats())[0];
  assert.ok(remaining.notes.length > 0 && remaining.notes.length < 1200);
  assert.equal(remaining.deletion.removed + remaining.notes.length, 1200);
  await act(async () => root.unmount()); root = undefined;
  await mount();
  assert.match(container.querySelector(".background-indexing").textContent, /الحذف غير مكتمل/);
  assert.equal(container.querySelector(".start-indexing"), null, "partly deleted chats must not start indexing again");
  await click(container.querySelector(".background-indexing button"));
  assert.match(container.querySelector(".delete-progress").textContent, new RegExp(String(remaining.deletion.removed)));
  await click(container.querySelector(".danger-button"));
  await until(() => !container.querySelector("dialog"), "resumed deletion never finished");
  assert.equal((await storedChats()).length, 0);
});

test("a failed import displays an error and leaves the import button reusable without losing previous chats", async () => {
  const first = await fixture("Keep");
  const next = await fixture("Next");
  await mount();
  await importFile(first);
  await until(() => container.querySelector(".current-chat strong").textContent === "Keep", "initial import failed");
  await importFile(new File(["not zip"], "broken.zip"));
  await until(() => Boolean(container.querySelector(".workflow-detail.step-error")), "missing error stage");
  assert.equal(container.querySelector(".import-button").disabled, false);
  assert.equal((await storedChats()).length, 1);
  await click(container.querySelector(".dismiss-import-error"));
  assert.ok(container.querySelector(".start-indexing"), "an import failure must not trap the previous conversation in a failed stage");
  await importFile(next);
  await until(() => container.querySelector(".current-chat strong").textContent === "Next", "retry import failed");
  assert.equal((await storedChats()).length, 2);
});

test("the first-open guide can be dismissed and reopened, and importing stays local", async () => {
  window.sessionStorage.setItem("voicefind-assembly-key", "synthetic-session-key");
  await mount("ar", true);
  const guide = () => container.querySelector(".guide-modal");
  assert.equal(guide().querySelectorAll(".export-steps > div").length, 4);
  await click(guide().querySelector(".modal-close"));
  await act(async () => root.unmount());
  await mount("ar", true);
  assert.equal(guide(), null);
  await click(container.querySelector(".export-help"));
  assert.ok(guide());
  await click(guide().querySelector(".modal-close"));
  await importFile(await fixture("Local"));
  await until(() => container.querySelector(".current-chat strong").textContent === "Local", "local import failed");
  assert.equal((await storedChats())[0].notes[0].status, "pending");
  assert.equal(container.querySelectorAll(".workflow-rail li").length, 3);
});

test("real player controls resume, seek, change speed, download, and share only the selected file", async () => {
  const chat = { id: "player-test", name: "الصوت التجريبي", initials: "ص", color: "#19b889", importedAt: Date.now(), notes: [{ id: "player-voice", fileName: "voice.wav", sender: "تجربة", date: "27/8/2026", time: "10:00", status: "ready", transcript: "المروحة بجانب الباب", hasAudio: true }] };
  await beginChatImport(chat);
  await writeImportBatch(chat.id, [{ position: 0, note: { ...chat.notes[0], blob: new Blob(["RIFF0000WAVE"], { type: "audio/wav" }) } }]);
  await finishChatImport(chat);
  const shared = [];
  Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
  Object.defineProperty(navigator, "share", { configurable: true, value: async (payload) => { shared.push(payload); } });
  await mount();
  await click(container.querySelector(".open-voice"));
  await until(() => Boolean(container.querySelector('a[download="voice.wav"]')), "audio was not loaded lazily");
  const audio = container.querySelector("audio");
  await click(container.querySelector('[aria-label="إيقاف الصوت مؤقتاً"]'));
  assert.equal(audio.paused, true);
  audio.currentTime = 8;
  await act(async () => audio.dispatchEvent(new dom.window.Event("timeupdate")));
  await click(container.querySelector('[aria-label="تشغيل الصوت"]'));
  assert.equal(audio.currentTime, 8, "resume must not restart at zero");
  await click(container.querySelector('[aria-label="تقديم 10 ثوانٍ"]'));
  assert.equal(audio.currentTime, 18);
  await click(container.querySelector('[aria-label="ترجيع 10 ثوانٍ"]'));
  assert.equal(audio.currentTime, 8);
  const select = container.querySelector("select");
  await act(async () => { select.value = "1.5"; select.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  assert.equal(audio.playbackRate, 1.5);
  await setInput(container.querySelector('input[type="range"]'), "20");
  assert.equal(audio.currentTime, 20);
  await click(container.querySelector(".audio-actions button"));
  assert.equal(shared.length, 1);
  assert.deepEqual(Object.keys(shared[0]), ["files"]);
  assert.equal(shared[0].files[0].name, "voice.wav");
  assert.equal(shared[0].files[0].type, "audio/wav");
  assert.match(container.querySelector("a[download]").href, /^blob:/);
  Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
  await click(container.querySelector(".audio-actions button"));
  assert.match(container.querySelector(".toast").textContent, /نزّل الصوت/);
  await setInput(container.querySelector('[aria-label="البحث داخل المحادثة"]'), "الشاحن");
  await until(() => !container.querySelector(".voice-player"), "changing the search should release the old player");
  assert.match(container.querySelector(".empty-state").textContent, /ما لقينا/);
});
