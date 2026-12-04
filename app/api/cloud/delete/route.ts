import { assemblyFetch, CloudProviderError, cloudErrorResponse, cloudResponse, readTranscriptIds, requireApiKey, requireSameOrigin } from "../provider.ts";

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const key = requireApiKey(request);
    const ids = await readTranscriptIds(request);
    const results = await Promise.all(ids.map(async (id) => {
      try {
        await assemblyFetch(`/v2/transcript/${encodeURIComponent(id)}`, key, { method: "DELETE" });
        return id;
      } catch (error) {
        if (error instanceof CloudProviderError && error.code === "not_found") return id;
        return null;
      }
    }));
    const deleted = results.filter((id): id is string => id !== null);
    return cloudResponse({ deleted, pending: ids.filter((id) => !deleted.includes(id)) });
  } catch (error) {
    return cloudErrorResponse(error);
  }
}
