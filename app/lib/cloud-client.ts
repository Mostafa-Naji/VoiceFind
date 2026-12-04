export class CloudRequestError extends Error {
  code: string;
  retrySafe: boolean;
  constructor(message: string, code = "cloud_error", retrySafe = false) {
    super(message);
    this.code = code;
    this.retrySafe = retrySafe;
  }
}

export async function cloudRequest<T>(path: string, key: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("x-voicefind-cloud-key", key);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 150_000);
  init.signal?.addEventListener("abort", abort, { once: true });
  if (init.signal?.aborted) abort();
  try {
    const response = await fetch(path, { ...init, headers, signal: controller.signal, credentials: "same-origin", mode: "same-origin", redirect: "error" });
    const data = await response.json().catch(() => null) as (T & { error?: string; code?: string; retrySafe?: boolean }) | null;
    if (!response.ok) {
      const code = data?.code || (response.status === 429 ? "rate_limit" : response.status === 401 ? "invalid_key" : response.status >= 500 || response.status === 408 ? "provider_unavailable" : "cloud_error");
      const message = data?.error || (code === "invalid_key" ? "تحقق من مفتاح AssemblyAI أو صلاحية الجلسة." : `الاتصال بالخدمة غير مستقر (HTTP ${response.status}). النتائج السابقة محفوظة.`);
      throw new CloudRequestError(message, code, data?.retrySafe === true);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new CloudRequestError("وصل رد غير مكتمل. لم نحذف أي نتيجة أو مهمة محفوظة.", "provider_unavailable");
    return data;
  } catch (error) {
    if (error instanceof CloudRequestError) throw error;
    if (init.signal?.aborted) throw new DOMException("أُوقفت العملية مؤقتاً.", "AbortError");
    throw new CloudRequestError("انقطع الاتصال؛ النتائج والمهام المعروفة محفوظة. أعد المحاولة بعد استقرار الإنترنت.", "network_error");
  } finally { clearTimeout(timer); init.signal?.removeEventListener("abort", abort); }
}
