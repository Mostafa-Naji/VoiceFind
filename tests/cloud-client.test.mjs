import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import { cloudRequest, CloudRequestError } from "../app/lib/cloud-client.ts";

afterEach(() => mock.restoreAll());

test("gateway HTML errors remain recoverable and never become thousands of individual voice failures", async () => {
  mock.method(globalThis, "fetch", async () => new Response("<html>Gateway error</html>", { status: 502 }));
  await assert.rejects(cloudRequest("/api/cloud/submit", "synthetic-key"), (error) => {
    assert.ok(error instanceof CloudRequestError); assert.equal(error.code, "provider_unavailable");
    assert.equal(error.retrySafe, false, "unknown POST outcomes must not automatically create paid jobs again");
    assert.match(error.message, /502/); assert.ok(!error.message.includes("<html>")); return true;
  });
});

test("malformed successful responses and rate limits retain useful error categories", async () => {
  const responses = [new Response("not json"), new Response("", { status: 429 }), Response.json({ error: "invalid" }, { status: 401 })];
  mock.method(globalThis, "fetch", async () => responses.shift());
  for (const code of ["provider_unavailable", "rate_limit", "invalid_key"]) await assert.rejects(cloudRequest("/api/cloud/status", "synthetic-key"), (error) => error.code === code);
});

test("only an explicit server assurance permits safe retry before creation of a cloud job", async () => {
  mock.method(globalThis, "fetch", async () => Response.json({ error: "upload interrupted", code: "network_error", retrySafe: true }, { status: 503 }));
  await assert.rejects(cloudRequest("/api/cloud/submit", "synthetic-key"), (error) => error.retrySafe === true && error.code === "network_error");
});

test("the cloud timeout remains active even when a caller provides its own abort signal", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const caller = new AbortController();
  mock.method(globalThis, "fetch", async (_path, init) => new Promise((_, reject) => {
    assert.notEqual(init.signal, caller.signal);
    init.signal.addEventListener("abort", () => reject(new DOMException("Timed out", "AbortError")), { once: true });
  }));
  const result = cloudRequest("/api/cloud/status", "synthetic-key", { signal: caller.signal });
  const rejected = assert.rejects(result, (error) => error.code === "network_error");
  context.mock.timers.tick(150_000);
  await rejected;
  assert.equal(caller.signal.aborted, false);
});

test("an explicit caller pause cancels a request without pretending the API key is invalid", async () => {
  const caller = new AbortController();
  mock.method(globalThis, "fetch", async (_path, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("Paused", "AbortError")), { once: true })));
  const result = cloudRequest("/api/cloud/status", "synthetic-key", { signal: caller.signal });
  caller.abort();
  await assert.rejects(result, (error) => error.name === "AbortError");
});
