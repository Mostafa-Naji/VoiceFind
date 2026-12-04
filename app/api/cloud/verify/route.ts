import { assemblyFetch, cloudErrorResponse, cloudResponse, requireApiKey, requireSameOrigin } from "../provider.ts";

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const key = requireApiKey(request);
    await assemblyFetch("/v2/transcript?limit=1", key);
    return cloudResponse({ ok: true });
  } catch (error) {
    return cloudErrorResponse(error);
  }
}
