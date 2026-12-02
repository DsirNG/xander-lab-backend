import { adminSuccess, apiError } from "@dinqor/worker-runtime";
import type { ClusterTrafficService } from "../services/cluster-traffic-service.js";

export async function readJsonPayload(
  request: Request,
  maxBytes = 131_072,
): Promise<Record<string, unknown> | Response> {
  if (!request.body) return apiError(400, "请求内容格式不正确");
  const reader = request.body.getReader();
  let length = 0;
  let text = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBytes) return apiError(413, "请求内容过大");
      text += decoder.decode(chunk.value, { stream: true });
    }
    const parsed: unknown = JSON.parse(text + decoder.decode());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : apiError(400, "请求内容格式不正确");
  } catch {
    return apiError(400, "请求内容格式不正确");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function handleInternalClusterTrafficRequest(
  request: Request,
  service: ClusterTrafficService,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    url.pathname === "/internal/admin/gateway-traffic/ingest" &&
    request.method === "POST"
  ) {
    const body = await readJsonPayload(request);
    if (body instanceof Response) return body;
    const result = await service.ingest(body.buckets ?? [], body.errors ?? []);
    if (!result) return apiError(400, "请求内容格式不正确");
    return adminSuccess(result);
  }

  if (
    url.pathname === "/internal/admin/gateway-traffic/report" &&
    request.method === "GET"
  ) {
    const hours = Number(url.searchParams.get("hours") ?? 24);
    if (![1, 6, 24, 168].includes(hours)) {
      return apiError(400, "请求内容格式不正确");
    }
    return adminSuccess(await service.report(hours));
  }

  return null;
}
