import { assemblyFetch, CloudProviderError, cloudErrorResponse, cloudResponse, isAudioBytes, requireApiKey, requireSameOrigin, validateTranscriptId } from "../provider.ts";
import { boundedUpload } from "../bounded-upload.ts";

const MAX_VOICE_BYTES = 30 * 1024 * 1024;

export async function POST(request: Request) {
  let mayHaveCreatedJob = false;
  try {
    requireSameOrigin(request);
    const key = requireApiKey(request);
    const audio = await boundedUpload(request, MAX_VOICE_BYTES);
    if (!isAudioBytes(audio.prelude)) {
      await audio.cancel();
      throw new CloudProviderError("الملف ليس صوتاً بصيغة مدعومة.", 415, "unsupported_audio");
    }
    // Backpressure forwards chunks instead of buffering two copies of every
    // 30 MB recording in a shared Worker isolate (up to five uploads at once).
    let uploaded: Record<string, unknown>;
    try {
      uploaded = await assemblyFetch("/v2/upload", key, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: audio.stream,
      });
      await audio.size; // Never submit a truncated/oversized stream as a job.
    } catch (error) { await audio.cancel(error); throw error; }
    const uploadUrl = typeof uploaded.upload_url === "string" ? uploaded.upload_url : "";
    if (!uploadUrl) throw new CloudProviderError("لم يستلم محرك الفهرسة ملف الصوت.", 502, "upload_failed");

    mayHaveCreatedJob = true;
    const transcript = await assemblyFetch("/v2/transcript", key, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audio_url: uploadUrl,
        language_code: "ar",
        speech_models: ["universal-2"],
        format_text: true,
        punctuate: true,
      }),
    });
    const id = typeof transcript.id === "string" ? transcript.id : "";
    if (!validateTranscriptId(id)) throw new CloudProviderError("لم يبدأ محرك الفهرسة المهمة.", 502, "submit_failed");
    return cloudResponse({ id, status: transcript.status ?? "queued" });
  } catch (error) {
    // Retry only failures proven to occur before the billable transcription
    // POST. A lost transcript response is ambiguous and must not be replayed.
    if (!mayHaveCreatedJob && error instanceof CloudProviderError && ["network_error", "provider_unavailable", "rate_limit", "upload_failed"].includes(error.code)) {
      return cloudResponse({ error: error.message, code: error.code, retrySafe: true }, error.status);
    }
    return cloudErrorResponse(error);
  }
}
