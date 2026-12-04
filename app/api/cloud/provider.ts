const ASSEMBLY_BASE = "https://api.eu.assemblyai.com";

export class CloudProviderError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 500, code = "cloud_error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function requireSameOrigin(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") throw new CloudProviderError("الطلب غير مسموح.", 403, "forbidden");
  const origin = request.headers.get("origin");
  if (!origin) return;
  try {
    if (new URL(origin).origin !== new URL(request.url).origin) {
      throw new CloudProviderError("الطلب غير مسموح.", 403, "forbidden");
    }
  } catch (error) {
    if (error instanceof CloudProviderError) throw error;
    throw new CloudProviderError("الطلب غير صالح.", 400, "bad_request");
  }
}

export function requireApiKey(request: Request) {
  const key = request.headers.get("x-voicefind-cloud-key")?.trim() ?? "";
  if (key.length < 20 || key.length > 300 || !/^[a-zA-Z0-9_-]+$/.test(key)) {
    throw new CloudProviderError("مفتاح الفهرسة السحابية غير صالح.", 401, "invalid_key");
  }
  return key;
}

export function validateTranscriptId(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9-]{8,100}$/.test(value);
}

export async function readLimitedBytes(request: Request, maximum: number) {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum)) {
    throw new CloudProviderError("حجم الطلب يتجاوز الحد المسموح.", 413, "file_too_large");
  }
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > maximum) {
        await reader.cancel().catch(() => undefined);
        throw new CloudProviderError("حجم الطلب يتجاوز الحد المسموح.", 413, "file_too_large");
      }
      pieces.push(result.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const piece of pieces) { bytes.set(piece, offset); offset += piece.byteLength; }
  return bytes;
}

export async function readTranscriptIds(request: Request) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new CloudProviderError("نوع الطلب غير صالح.", 415, "bad_request");
  let body: { ids?: unknown };
  try { body = JSON.parse(new TextDecoder().decode(await readLimitedBytes(request, 8192))); }
  catch (error) {
    if (error instanceof CloudProviderError) throw error;
    throw new CloudProviderError("محتوى الطلب غير صالح.", 400, "bad_request");
  }
  if (!body || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > 25 || !body.ids.every(validateTranscriptId)) {
    throw new CloudProviderError("قائمة مهام الفهرسة غير صالحة.", 400, "bad_ids");
  }
  return Array.from(new Set(body.ids as string[]));
}

export function isAudioBytes(bytes: Uint8Array) {
  if (bytes.length < 8) return false;
  const signature = new TextDecoder().decode(bytes.subarray(0, 12));
  return signature.startsWith("OggS") || signature.startsWith("ID3") || signature.startsWith("#!AMR")
    || (signature.startsWith("RIFF") && signature.slice(8, 12) === "WAVE")
    || signature.slice(4, 8) === "ftyp"
    || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    || (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3);
}

export function cloudResponse(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" } });
}

export async function assemblyFetch(path: string, key: string, init: RequestInit = {}) {
  if (!path.startsWith("/v2/") || path.includes("..")) throw new CloudProviderError("مسار المحرك غير صالح.", 400, "bad_request");
  let response: Response;
  try {
    const headers = new Headers(init.headers);
    headers.set("Authorization", key);
    response = await fetch(`${ASSEMBLY_BASE}${path}`, {
      ...init,
      headers,
      // workerd supports only manual/follow. "error" throws synchronously,
      // before contacting AssemblyAI. Never follow redirects with the key.
      redirect: "manual",
      signal: AbortSignal.timeout(init.method && init.method !== "GET" ? 120_000 : 20_000),
    });
  } catch {
    throw new CloudProviderError("تعذّر الاتصال بمحرك الفهرسة. حاول مجدداً.", 503, "network_error");
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new CloudProviderError("محرك الفهرسة أعاد توجيهاً غير متوقع. لم نرسل المفتاح إلى عنوان آخر.", 503, "provider_unavailable");
  }

  let text: string;
  try { text = await response.text(); }
  catch { throw new CloudProviderError("انقطع الاتصال أثناء جلب نتيجة الفهرسة. سنحاول مجدداً.", 503, "network_error"); }
  let data: Record<string, unknown> = {};
  let validJson = false;
  try {
    const parsed: unknown = text ? JSON.parse(text) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) { data = parsed as Record<string, unknown>; validJson = true; }
  } catch {
    data = text ? { error: text.slice(0, 180) } : {};
  }

  if (!response.ok) {
    const providerDetail = typeof data.error === "string" ? data.error : "";
    if (response.status === 429 || (response.status === 403 && /rate|limit|too many/i.test(providerDetail))) {
      throw new CloudProviderError("وصل الحساب إلى حد الطلبات. انتظر قليلاً ثم تابع.", 429, "rate_limit");
    }
    if (response.status === 401 || response.status === 403) {
      throw new CloudProviderError("مفتاح AssemblyAI غير صحيح أو لا يملك صلاحية.", 401, "invalid_key");
    }
    if (response.status === 404) {
      throw new CloudProviderError("لم تعد مهمة الفهرسة موجودة على المحرك السحابي.", 404, "not_found");
    }
    if (response.status >= 500) {
      throw new CloudProviderError("محرك الفهرسة مشغول حالياً. حاول بعد قليل.", 503, "provider_unavailable");
    }
    const detail = typeof data.error === "string" ? data.error.slice(0, 160) : "تعذّر إرسال الفويس.";
    throw new CloudProviderError(detail, 400, "provider_rejected");
  }
  if (!validJson && !(init.method === "DELETE" && !text)) throw new CloudProviderError("وصل رد غير مكتمل من محرك الفهرسة؛ نعيد جلبه دون حذف المهمة.", 503, "provider_unavailable");
  return data;
}

export function cloudErrorResponse(error: unknown) {
  const cloudError = error instanceof CloudProviderError
    ? error
    : new CloudProviderError("حصل خطأ غير متوقع في الفهرسة السحابية.");
  return cloudResponse({ error: cloudError.message, code: cloudError.code }, cloudError.status);
}
