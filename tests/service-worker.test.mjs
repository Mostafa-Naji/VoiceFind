import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

function workerHarness(network) {
  const listeners = new Map();
  const entries = new Map();
  const cache = {
    async match(request) { return entries.get(typeof request === "string" ? request : request.url)?.clone(); },
    async put(request, response) { entries.set(request.url, response.clone()); },
    async keys() { return [...entries.keys()].map((url) => new Request(url)); },
    async delete(request) { return entries.delete(request.url); },
  };
  const caches = { async open() { return cache; }, async match(request) { return cache.match(request); } };
  runInNewContext(source, { URL, Response, fetch: network, caches, self: { location: { origin: "https://voicefind.test" }, addEventListener: (name, fn) => listeners.set(name, fn) } });
  return {
    entries,
    async request(path, options = {}, navigate = false) {
      const request = new Request(`https://voicefind.test${path}`, options);
      if (navigate) Object.defineProperty(request, "mode", { value: "navigate" });
      let result;
      const waits = [];
      listeners.get("fetch")({ request, respondWith(value) { result = value; }, waitUntil(value) { waits.push(value); } });
      const response = await result;
      await Promise.all(waits);
      return response;
    },
  };
}

test("fingerprinted scripts are cached first while navigation refreshes the release", async () => {
  let requests = 0;
  const worker = workerHarness(async () => { requests++; return new Response("current build"); });
  const path = "/assets/page-abc12345.js";
  assert.equal(await (await worker.request(path)).text(), "current build");
  assert.equal(await (await worker.request(path)).text(), "current build");
  assert.equal(requests, 1, "no network round trip for a cached immutable script");
  await worker.request("/", {}, true);
  await worker.request("/", {}, true);
  assert.equal(requests, 3, "HTML is never cache-first");
});

test("API calls and keys bypass the cache; private responses and missing scripts are not cached as HTML", async () => {
  let requests = 0;
  const worker = workerHarness(async () => { requests++; return new Response("private", { headers: { "Cache-Control": "private, no-store" } }); });
  assert.equal(await worker.request("/api/admin/media?id=test"), undefined);
  assert.equal(await worker.request("/assets/page-abc12345.js", { headers: { "x-voicefind-cloud-key": "synthetic" } }), undefined);
  assert.equal(requests, 0);
  assert.equal(await worker.request("/admin", {}, true), undefined);
  assert.equal(await worker.request("/callback?code=fixture", {}, true), undefined);
  assert.equal(worker.entries.size, 0);
  const offline = workerHarness(async () => { throw new Error("offline"); });
  offline.entries.set("/", new Response("<html>offline shell</html>"));
  const missing = await offline.request("/assets/missing-abc12345.js");
  assert.equal(missing.status, 503);
  assert.equal(await missing.text(), "Offline");
});
