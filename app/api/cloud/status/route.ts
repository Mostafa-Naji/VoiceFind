import { assemblyFetch, CloudProviderError, cloudErrorResponse, cloudResponse, readTranscriptIds, requireApiKey, requireSameOrigin } from "../provider.ts";

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const key = requireApiKey(request);
    const ids = await readTranscriptIds(request);
    const results = await Promise.all(ids.map(async (id) => {
      try {
        const transcript = await assemblyFetch(`/v2/transcript/${encodeURIComponent(id)}`, key);
        if (!["queued", "processing", "completed", "error"].includes(String(transcript.status)) || (transcript.status === "completed" && transcript.text !== null && typeof transcript.text !== "string")) {
          throw new CloudProviderError("نتيجة المحرك غير مكتملة؛ سنعيد جلبها دون فقد المهمة.", 503, "provider_unavailable");
        }
        return {
          id,
          status: transcript.status,
          text: typeof transcript.text === "string" ? transcript.text : "",
          error: typeof transcript.error === "string" ? transcript.error : "",
          duration: typeof transcript.audio_duration === "number" ? transcript.audio_duration : undefined,
        };
      } catch (error) {
        if (error instanceof CloudProviderError && error.code === "not_found") {
          return { id, status: "error", text: "", error: "لم تعد هذه المهمة موجودة على المحرك السحابي. أعد إرسال الفويس." };
        }
        if (error instanceof CloudProviderError) return { id, status: "retry", code: error.code, error: error.message };
        throw error;
      }
    }));
    return cloudResponse({ results });
  } catch (error) {
    return cloudErrorResponse(error);
  }
}
