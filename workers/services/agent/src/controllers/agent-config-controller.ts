import { apiError, jsonResponse } from "@dinqor/worker-runtime";
import type { AgentEnvironment } from "../interfaces/agent-environment.js";

/** Exposes non-sensitive agent feature flags controlled by backend runtime settings. */
export function handleAgentConfigRequest(
  request: Request,
  env: Pick<AgentEnvironment, "AGENT_CHAT_ENABLED">,
): Response | null {
  const { pathname } = new URL(request.url);
  if (pathname !== "/api/agent/config") return null;
  if (request.method !== "GET") {
    const response = apiError(405, "请求方法不支持");
    response.headers.set("cache-control", "no-store");
    return response;
  }
  const response = jsonResponse({
    code: 200,
    message: "success",
    data: {
      chatEnabled: env.AGENT_CHAT_ENABLED === "true",
    },
  });
  response.headers.set("cache-control", "no-store");
  return response;
}
