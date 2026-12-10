import { apiError, jsonResponse } from "@dinqor/worker-runtime";
import type { CsdnPublicationService } from "../services/csdn-publication-service.js";
import type { JuejinPublicationService } from "../services/juejin-publication-service.js";
import { PlatformCredentialError } from "../services/platform-credential-service.js";

const PATH = /^\/internal\/platform-integration\/articles\/(csdn|juejin)$/;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

function positiveInteger(raw: string | null, fallback: number, max: number): number | null {
  if (raw === null || raw === "") return fallback;
  if (!/^\d{1,9}$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= max ? value : null;
}

/** Serves the account's own platform articles to the blog console through the service binding. */
export async function handlePlatformArticleRequest(
  request: Request,
  services: { csdn: CsdnPublicationService; juejin: JuejinPublicationService },
): Promise<Response | null> {
  const url = new URL(request.url);
  const match = url.pathname.match(PATH);
  if (!match) return null;
  if (request.method !== "GET") return null;

  try {
    const platform = match[1] as "csdn" | "juejin";
    const userId = positiveInteger(url.searchParams.get("userId"), 0, Number.MAX_SAFE_INTEGER);
    if (userId === null || userId < 1) throw new PlatformCredentialError(400, "站外文章列表参数非法");
    const size = positiveInteger(url.searchParams.get("size"), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    if (size === null) throw new PlatformCredentialError(400, "站外文章列表参数非法");

    if (platform === "csdn") {
      const page = positiveInteger(url.searchParams.get("cursor"), 1, 100_000);
      if (page === null) throw new PlatformCredentialError(400, "站外文章列表参数非法");
      const result = await services.csdn.listArticles(userId, page, size);
      return jsonResponse({ platform, ...result });
    }

    const kind = url.searchParams.get("kind") === "draft" ? "draft" : "published";
    const cursor = url.searchParams.get("cursor") ?? "";
    const result = await services.juejin.listArticles(userId, kind, cursor);
    return jsonResponse({ platform, kind, ...result });
  } catch (error) {
    if (error instanceof PlatformCredentialError) {
      return apiError(error.status, error.message, {
        ...(error.code ? { code: error.code } : {}),
      });
    }
    return apiError(503, "站外文章列表暂不可用");
  }
}
