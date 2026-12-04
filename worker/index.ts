/** VoiceFind Worker entry point. */
import handler from "vinext/server/app-router-entry";

interface Env {
  ASSETS: Fetcher;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    let path: string;
    try { path = decodeURIComponent(url.pathname).replace(/\/{2,}/g, "/").replace(/\/$/, ""); }
    catch { return new Response("Bad request", { status: 400, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }); }

    // Keep retired archive and admin routes closed on every method.
    if (["/admin", "/api/admin", "/api/archive"].some((root) => path === root || path.startsWith(root + "/"))) {
      return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    // Keep the unused public parser closed, including encoded/trailing forms.
    if (path === "/_vinext/image" || path === "/_next/image") {
      return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    }

    const response = await handler.fetch(request, env, ctx);
    const secured = new Response(response.body, response);
    secured.headers.set("X-Content-Type-Options", "nosniff");
    secured.headers.set("Referrer-Policy", "no-referrer");
    secured.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    // Preserve stricter policies on protected media, including its sandbox.
    secured.headers.append("Content-Security-Policy", "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com");
    if (path.startsWith("/api/") || path === "/admin" || path.startsWith("/admin/")) secured.headers.set("Cache-Control", "private, no-store");
    return secured;
  },
};

export default worker;
