import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import { POST as status } from "../app/api/cloud/status/route.ts";
import { POST as remove } from "../app/api/cloud/delete/route.ts";
import { POST as submit } from "../app/api/cloud/submit/route.ts";
import { POST as verify } from "../app/api/cloud/verify/route.ts";
import { assemblyFetch, readLimitedBytes } from "../app/api/cloud/provider.ts";

const key = "test-key-not-a-real-credential-123456789";
const origin = "https://voicefind.test";
const request = (body = { ids: ["cloud-id-1"] }, headers = {}) => new Request(`${origin}/api/cloud/status`, {
  method: "POST", headers: { "Content-Type": "application/json", "x-voicefind-cloud-key": key, Origin: origin, ...headers }, body: JSON.stringify(body),
});
afterEach(() => mock.restoreAll());

test("only failures before the transcription POST are explicitly safe to retry", async () => {
  for (const failAt of ["upload", "transcript"]) {
    mock.restoreAll();
    mock.method(globalThis, "fetch", async (url, init) => {
      if (url.endsWith("/v2/upload")) {
        await new Response(init.body).arrayBuffer();
        if (failAt === "upload") throw new Error("network outage");
        return Response.json({ upload_url: "https://cdn.assemblyai.com/upload/test-file" });
      }
      throw new Error("response lost after a potentially billable job");
    });
    const response = await submit(new Request(`${origin}/api/cloud/submit`, { method: "POST", headers: { Origin: origin, "x-voicefind-cloud-key": key }, body: new Uint8Array([79, 103, 103, 83, 0, 2, 1, 2, 3, 4]) }));
    assert.equal(response.status, 503);
    const data = await response.json();
    assert.equal(data.code, "network_error");
    assert.equal(data.retrySafe === true, failAt === "upload");
  }
});

test("malformed provider JSON and missing completed text stay retryable rather than losing a transcript", async () => {
  const responses = [new Response("<html>temporary service failure</html>"), Response.json({}), Response.json({ status: "completed" }), Response.json({ status: "completed", text: null })];
  mock.method(globalThis, "fetch", async () => responses.shift());
  for (let index = 0; index < 4; index++) {
    const data = await (await status(request())).json();
    assert.equal(data.results[0].status, index === 3 ? "completed" : "retry");
    if (index !== 3) assert.equal(data.results[0].code, "provider_unavailable");
  }
});

test("a successful empty DELETE acknowledgement still clears only the confirmed cleanup job", async () => {
  mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  assert.deepEqual(await (await remove(request())).json(), { deleted: ["cloud-id-1"], pending: [] });
});

test("rejects cross-origin requests, invalid credentials, and path-like job IDs without contacting the provider", async () => {
  const fetch = mock.method(globalThis, "fetch", async () => { assert.fail("must not call provider"); });
  assert.equal((await status(request(undefined, { Origin: "https://attacker.test" }))).status, 403);
  assert.equal((await status(request(undefined, { "Sec-Fetch-Site": "cross-site" }))).status, 403);
  assert.equal((await status(request(undefined, { "x-voicefind-cloud-key": "short" }))).status, 401);
  assert.equal((await status(request({ ids: ["../../secret"] }))).status, 400);
  assert.equal((await remove(request({ ids: Array(26).fill("cloud-id-1") }))).status, 400);
  assert.equal((await remove(request(null))).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test("rejects oversized streamed requests even without Content-Length and cancels the stream", async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(12)); },
    cancel() { cancelled = true; },
  });
  const req = new Request(`${origin}/upload`, { method: "POST", body: stream, duplex: "half" });
  await assert.rejects(readLimitedBytes(req, 20), (error) => error.status === 413);
  assert.equal(cancelled, true);
});

test("bounds JSON before parsing and rejects unsupported audio without upload", async () => {
  mock.method(globalThis, "fetch", async () => { assert.fail("must not upload"); });
  assert.equal((await status(request({ ids: ["x".repeat(9000)] }))).status, 413);
  const response = await submit(new Request(`${origin}/api/cloud/submit`, { method: "POST", headers: { Origin: origin, "x-voicefind-cloud-key": key }, body: "<html>not audio</html>" }));
  assert.equal(response.status, 415);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("partial status errors do not hide completed results from the same batch", async () => {
  mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(new URL(url).origin, "https://api.eu.assemblyai.com");
    assert.equal(new Headers(init.headers).get("Authorization"), key);
    assert.equal(init.redirect, "manual");
    if (url.endsWith("cloud-id-1")) return Response.json({ status: "completed", text: "المروحة", audio_duration: 12 });
    if (url.endsWith("cloud-id-2")) return Response.json({ error: "busy" }, { status: 429 });
    return Response.json({ error: "gone" }, { status: 404 });
  });
  const response = await status(request({ ids: ["cloud-id-1", "cloud-id-2", "cloud-id-3"] }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.results[0].text, "المروحة");
  assert.equal(body.results[0].duration, 12);
  assert.equal(body.results[1].status, "retry");
  assert.equal(body.results[1].code, "rate_limit");
  assert.equal(body.results[2].status, "error");
  assert.ok(!JSON.stringify(body).includes(key));
});

test("cloud deletion reports only confirmed deletes, tolerates missing IDs, and deduplicates requests", async () => {
  const fetch = mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, "DELETE");
    if (url.endsWith("cloud-id-1")) return Response.json({ status: "deleted" });
    if (url.endsWith("cloud-id-2")) return Response.json({ error: "missing" }, { status: 404 });
    return Response.json({ error: "unavailable" }, { status: 503 });
  });
  const response = await remove(request({ ids: ["cloud-id-1", "cloud-id-1", "cloud-id-2", "cloud-id-3"] }));
  assert.deepEqual(await response.json(), { deleted: ["cloud-id-1", "cloud-id-2"], pending: ["cloud-id-3"] });
  assert.equal(fetch.mock.callCount(), 3);
});

test("submits supported audio only to the fixed provider and returns no credential or upload URL", async () => {
  const fetch = mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/v2/upload")) {
      assert.ok(init.body instanceof ReadableStream, "audio is forwarded with backpressure, not buffered");
      assert.equal((await new Response(init.body).arrayBuffer()).byteLength, 10);
      return Response.json({ upload_url: "https://cdn.assemblyai.com/upload/test-file" });
    }
    return Response.json({ id: "cloud-new-123", status: "queued" });
  });
  const response = await submit(new Request(`${origin}/api/cloud/submit`, { method: "POST", headers: { Origin: origin, "x-voicefind-cloud-key": key }, body: new Uint8Array([79, 103, 103, 83, 0, 2, 1, 2, 3, 4]) }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: "cloud-new-123", status: "queued" });
  assert.equal(fetch.mock.callCount(), 2);
  await assert.rejects(assemblyFetch("https://attacker.test", key), /غير صالح/);
});

test("verification does not leak provider transcript lists or cache a key response", async () => {
  mock.method(globalThis, "fetch", async () => Response.json({ transcripts: [{ text: "private" }] }));
  const response = await verify(request());
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("provider redirects are rejected without forwarding the secret or following Location", async () => {
  const fetch = mock.method(globalThis, "fetch", async (_url, init) => {
    assert.equal(init.redirect, "manual");
    return new Response(null, { status: 307, headers: { Location: "https://untrusted.test" } });
  });
  const response = await verify(request());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "provider_unavailable");
  assert.equal(fetch.mock.callCount(), 1);
});

test("a truncated provider result remains retryable instead of losing the cloud job", async () => {
  mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error("connection lost")); } })));
  const response = await status(request());
  const body = await response.json();
  assert.equal(body.results[0].status, "retry");
  assert.equal(body.results[0].code, "network_error");
});

test("oversized streaming audio never creates a transcription task", async () => {
  let transcriptionCalls = 0;
  mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/v2/transcript")) { transcriptionCalls++; assert.fail("invalid stream must not be submitted"); }
    await new Response(init.body).arrayBuffer();
    return Response.json({ upload_url: "https://cdn.assemblyai.com/rejected-fixture" });
  });
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array([79,103,103,83,0,2,1,2,3,4,5,6,7,8,9,10])); },
    pull(controller) { controller.enqueue(new Uint8Array(1024 ** 2)); },
  });
  const response = await submit(new Request(`${origin}/api/cloud/submit`, { method: "POST", headers: { Origin: origin, "x-voicefind-cloud-key": key }, body: stream, duplex: "half" }));
  assert.ok(response.status >= 400);
  assert.equal(transcriptionCalls, 0);
});
