import assert from "node:assert/strict";
import test from "node:test";
import { unstable_dev } from "wrangler";

test("renders the VoiceFind home page and privacy controls", async (t) => {
  const worker = await unstable_dev("dist/server/index.js", {
    config: "dist/server/wrangler.json", ip: "127.0.0.1", port: 0, local: true, logLevel: "error",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
  });
  t.after(() => worker.stop());
  const response = await worker.fetch("/", { headers: { accept: "text/html" } });

  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/html\b/i,
  );
  const html = await response.text();
  assert.match(html, /<title>VoiceFind/);
  assert.match(html, /Where&#x27;s the Voice\?|Where's the Voice\?/);
  // SSR must wait for device-local chats; the enabled import label is verified
  // after hydration in app-interactions, not before IndexedDB has been read.
  assert.match(html, /class="start-import" disabled/);
  assert.match(html, /Start with your chat/);
  assert.match(html, /How do I export a WhatsApp chat/);
  assert.doesNotMatch(html, /demo-mohammad|PTT-20260819|المروحة موجودة بالمستودع|>محمد</);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.match(response.headers.get("content-security-policy"), /object-src 'none'/);
  for (const path of ["/_vinext/image", "/_next/image", "/%5fvinext/image", "/_next/image/", "/_next%2fimage"]) {
    const denied = await worker.fetch(path);
    assert.equal(denied.status, 404, "unused image parsing must not be exposed");
  }
  for (const path of ["/admin", "/api/admin/media", "/api/archive/zip", "/api/archive/submissions"]) {
    for (const method of ["GET", "POST", "DELETE"]) assert.equal((await worker.fetch(path, { method })).status, 404);
  }
  const unauthenticated = await worker.fetch("/api/cloud/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: ["cloud-id-1"] }) });
  assert.equal(unauthenticated.status, 401);
  assert.match(unauthenticated.headers.get("cache-control"), /no-store/);
});
