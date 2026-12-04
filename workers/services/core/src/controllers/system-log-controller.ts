import { apiError, jsonResponse } from "@dinqor/worker-runtime";
import type { IdentityAuthService } from "../services/identity-auth-service.js";
import type { SystemLogService } from "../services/system-log-service.js";
import { resolveCurrentUser, type IdentityAuthEnvironment } from "./identity-auth-controller.js";

function success(data: unknown): Response {
  return jsonResponse({ code: 200, message: "success", data });
}

export async function handleSystemLogAdminRequest(
  request: Request,
  env: IdentityAuthEnvironment,
  auth: IdentityAuthService,
  service: SystemLogService,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/admin/system-logs") return null;
  if (request.method !== "GET" && request.method !== "DELETE") return null;

  const operator = await resolveCurrentUser(request, env, auth);
  if (operator instanceof Response) return operator;
  if (operator.role !== "ADMIN") return apiError(403, "无权访问");

  if (request.method === "DELETE") {
    const rawHours = url.searchParams.get("olderThanHours");
    const olderThanHours = rawHours && /^\d+$/.test(rawHours) ? Number(rawHours) : undefined;
    return success(await service.clear(olderThanHours));
  }

  const rawPage = Number(url.searchParams.get("page") ?? "1");
  const rawSize = Number(url.searchParams.get("size") ?? "20");
  const rawHours = Number(url.searchParams.get("hours") ?? "24");
  const page = Number.isSafeInteger(rawPage) ? Math.max(1, rawPage) : 1;
  const size = Number.isSafeInteger(rawSize) ? Math.min(100, Math.max(1, rawSize)) : 20;
  const hours = Number.isSafeInteger(rawHours) ? rawHours : 24;
  return success(
    await service.list({
      page,
      size,
      hours,
      service: url.searchParams.get("service")?.trim() || undefined,
      level: url.searchParams.get("level")?.trim() || undefined,
      statusGroup: url.searchParams.get("statusGroup")?.trim() || undefined,
      keyword: url.searchParams.get("keyword")?.trim() || undefined,
    }),
  );
}
