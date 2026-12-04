import { CloudProviderError } from "./provider.ts";

export type BoundedUpload = {
  declaredSize?: number;
  stream: ReadableStream<Uint8Array>;
  prelude: Uint8Array;
  size: Promise<number>;
  cancel: (reason?: unknown) => Promise<void>;
};

export async function boundedUpload(request: Request, maximum: number): Promise<BoundedUpload> {
  const declaredText = request.headers.get("content-length") ?? request.headers.get("x-voicefind-file-size");
  const declared = declaredText && /^\d+$/.test(declaredText) ? Number(declaredText) : undefined;
  if (declaredText && declared === undefined) throw new CloudProviderError("حجم الملف غير صالح.", 400, "bad_size");
  if (declared !== undefined && (!declared || declared > maximum)) throw new CloudProviderError("حجم الملف يتجاوز الحد المسموح.", 413, "file_too_large");
  const reader = request.body?.getReader();
  if (!reader) throw new CloudProviderError("الملف فارغ.", 400, "empty_file");
  const initial: Uint8Array[] = [];
  let initialBytes = 0;
  let total = 0;
  let ended = false;
  let released = false;
  const release = () => { if (!released) { released = true; reader.releaseLock(); } };
  while (initialBytes < 16) {
    const result = await reader.read();
    if (result.done) { ended = true; break; }
    if (!result.value.byteLength) continue;
    total += result.value.byteLength;
    initialBytes += result.value.byteLength;
    if (total > maximum) {
      await reader.cancel().catch(() => undefined);
      release();
      throw new CloudProviderError("حجم الملف يتجاوز الحد المسموح.", 413, "file_too_large");
    }
    initial.push(result.value);
  }
  if (!total) { release(); throw new CloudProviderError("الملف فارغ.", 400, "empty_file"); }
  const prelude = new Uint8Array(Math.min(16, initialBytes));
  let preludeOffset = 0;
  for (const piece of initial) {
    const part = piece.subarray(0, Math.min(piece.byteLength, prelude.length - preludeOffset));
    prelude.set(part, preludeOffset);
    preludeOffset += part.byteLength;
    if (preludeOffset === prelude.length) break;
  }
  let resolveSize!: (size: number) => void;
  let rejectSize!: (error: unknown) => void;
  const size = new Promise<number>((resolve, reject) => { resolveSize = resolve; rejectSize = reject; });
  // A rejected stream can be abandoned by R2 before the caller awaits size.
  // Attach a handler here while preserving rejection for callers that do await it.
  void size.catch(() => undefined);
  let settled = false;
  const resolve = () => { if (!settled) { settled = true; resolveSize(total); } };
  const reject = (error: unknown) => { if (!settled) { settled = true; rejectSize(error); } };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of initial) controller.enqueue(piece);
      if (ended) {
        release();
        if (declared !== undefined && declared !== total) {
          const error = new CloudProviderError("حجم الملف لا يطابق الطلب.", 400, "bad_size");
          controller.error(error); reject(error); return;
        }
        controller.close(); resolve();
      }
    },
    async pull(controller) {
      if (ended) return;
      try {
        const result = await reader.read();
        if (result.done) {
          ended = true; release();
          if (declared !== undefined && declared !== total) throw new CloudProviderError("حجم الملف لا يطابق الطلب.", 400, "bad_size");
          controller.close(); resolve(); return;
        }
        total += result.value.byteLength;
        if (total > maximum) {
          await reader.cancel().catch(() => undefined); ended = true; release();
          throw new CloudProviderError("حجم الملف يتجاوز الحد المسموح.", 413, "file_too_large");
        }
        controller.enqueue(result.value);
      } catch (error) { controller.error(error); reject(error); }
    },
    async cancel(reason) {
      if (!ended) await reader.cancel(reason).catch(() => undefined);
      ended = true; release(); reject(reason ?? new Error("upload_cancelled"));
    },
  });
  return {
    stream, prelude, size, declaredSize: declared,
    async cancel(reason) {
      if (!ended) await reader.cancel(reason).catch(() => undefined);
      ended = true; release(); reject(reason ?? new Error("upload_cancelled"));
    },
  };
}
