import { handleRuntimeSettings, resolveRuntimeSettings } from "@dinqor/worker-runtime/settings";
import { handleAdminReportRequest } from "./controllers/admin-report-controller.js";
import { handleAdminConversationRequest } from "./controllers/admin-conversation-controller.js";
import { AdminConversationService } from "./services/admin-conversation-service.js";
import { D1AdminConversationMapper } from "./mappers/d1-admin-conversation-mapper.js";
import { AdminReportService } from "./services/admin-report-service.js";
import { D1AdminReportMapper } from "./mappers/d1-admin-report-mapper.js";
import { PresentationMaterialService } from "./services/presentation-material-service.js";
import { HttpPresentationMaterialMapper } from "./mappers/http-presentation-material-mapper.js";
import { OssAgentImageUrlMapper } from "./mappers/oss-agent-image-url-mapper.js";
import { DurableAgentImageTaskMapper } from "./mappers/durable-agent-image-task-mapper.js";
export { AgentImageTaskObject } from "./controllers/agent-image-task-object.js";
export { AgentPresentationTaskObject } from "./controllers/agent-presentation-task-object.js";
import { DurableAgentPresentationMapper } from "./mappers/durable-agent-presentation-mapper.js";
import { handleAgentPresentationRequest } from "./controllers/agent-presentation-controller.js";
import { apiError, verifyServiceRequestToken, createBusinessService, type WorkerExecutionContextLike } from "@dinqor/worker-runtime";
import { handleAgentOssSmokeTestRequest } from "./controllers/agent-oss-smoke-test-controller.js";
import { handleAgentAttachmentSmokeTestRequest } from "./controllers/agent-attachment-smoke-test-controller.js";
import { handleAgentConversationRequest } from "./controllers/agent-conversation-controller.js";
import { handleAgentConfigRequest } from "./controllers/agent-config-controller.js";
import { D1AgentUserPreferencesMapper } from "./mappers/d1-agent-user-preferences-mapper.js";
import { AgentConfigService } from "./services/agent-config-service.js";
import { handleAgentAttachmentRequest } from "./controllers/agent-attachment-controller.js";
import { handleAgentApprovalRequest } from "./controllers/agent-approval-controller.js";
import { handleAgentRunRequest } from "./controllers/agent-run-controller.js";
import { handleAgentWebSocketRequest } from "./controllers/agent-websocket-controller.js";
import { handleAgentSkillRequest } from "./controllers/agent-skill-controller.js";
import { handleAgentPluginOAuthCallbackRequest, handleAgentPluginRequest } from "./controllers/agent-plugin-controller.js";
import { handleAgentMemoryRequest } from "./controllers/agent-memory-controller.js";
import { handleAgentMcpRequest } from "./controllers/agent-mcp-controller.js";
import { CoreAuthMapper } from "./mappers/core-auth-mapper.js";
import { CoreAgentBillingMapper } from "./mappers/core-agent-billing-mapper.js";
import { CoreModelGatewayMapper } from "./mappers/core-model-gateway-mapper.js";
import { CoreAgentImageModelMapper } from "./mappers/core-agent-image-model-mapper.js";
import { OpenAiAgentImageMapper } from "./mappers/openai-agent-image-mapper.js";
import { ContentAgentToolsMapper } from "./mappers/content-agent-tools-mapper.js";
import { ContentAgentPublicationMapper } from "./mappers/content-agent-publication-mapper.js";
import { D1AgentToolApprovalMapper } from "./mappers/d1-agent-tool-approval-mapper.js";
import { D1AgentConversationMapper } from "./mappers/d1-agent-conversation-mapper.js";
import { D1AgentSkillMapper } from "./mappers/d1-agent-skill-mapper.js";
import { D1AgentPluginMapper } from "./mappers/d1-agent-plugin-mapper.js";
import { D1AgentPluginConnectionMapper } from "./mappers/d1-agent-plugin-connection-mapper.js";
import { HttpAgentPluginOAuthProviderMapper } from "./mappers/http-agent-plugin-oauth-provider-mapper.js";
import { D1AgentRunMapper } from "./mappers/d1-agent-run-mapper.js";
import { D1AgentMemoryMapper } from "./mappers/d1-agent-memory-mapper.js";
import { D1AgentAttachmentMapper } from "./mappers/d1-agent-attachment-mapper.js";
import { D1AgentPlanMapper } from "./mappers/d1-agent-plan-mapper.js";
import { D1AgentMcpMapper } from "./mappers/d1-agent-mcp-mapper.js";
import { McpHttpClientMapper } from "./mappers/mcp-http-client-mapper.js";
import { ContentAgentMediaMapper } from "./mappers/content-agent-media-mapper.js";
import { OssAgentAttachmentStorageMapper } from "./mappers/oss-agent-attachment-storage-mapper.js";
import { CoreAgentRecitationMapper } from "./mappers/core-agent-recitation-mapper.js";
import { ContentAgentBlogAgentMapper } from "./mappers/content-agent-blog-agent-mapper.js";
import type { AgentEnvironment } from "./interfaces/agent-environment.js";
import { AgentAuthService } from "./services/agent-auth-service.js";
import { AgentConversationService } from "./services/agent-conversation-service.js";
import { AgentSkillService } from "./services/agent-skill-service.js";
import { AgentPluginService } from "./services/agent-plugin-service.js";
import { AgentPluginOAuthService } from "./services/agent-plugin-oauth-service.js";
import { AgentPluginCredentialCipher } from "./services/agent-plugin-credential-cipher.js";
import { AgentRunService } from "./services/agent-run-service.js";
import { AgentToolApprovalService } from "./services/agent-tool-approval-service.js";
import { AgentMemoryService } from "./services/agent-memory-service.js";
import { AgentAttachmentService } from "./services/agent-attachment-service.js";
import { HttpDocumentConverterMapper } from "./mappers/http-document-converter-mapper.js";
import { handleAdminDocumentServiceRequest } from "./controllers/admin-document-service-controller.js";
import { HttpCodeSandboxMapper } from "./mappers/http-code-sandbox-mapper.js";
import { handleAdminCodeSandboxRequest } from "./controllers/admin-code-sandbox-controller.js";
import { AgentCodeSandboxService } from "./services/agent-code-sandbox-service.js";
import { handleAdminStorageRequest } from "./controllers/admin-storage-controller.js";
import { HttpManagedStorageMapper } from "./mappers/http-managed-storage-mapper.js";
import { AgentRecitationService } from "./services/agent-recitation-service.js";
import { AgentPlanService } from "./services/agent-plan-service.js";
import { AgentMcpService } from "./services/agent-mcp-service.js";
import { AgentImageService } from "./services/agent-image-service.js";
import { AgentContentToolsService } from "./services/agent-content-tools-service.js";
import { AgentWeatherService } from "./services/agent-weather-service.js";
import { DocumentArtifactService } from "./services/document-artifact-service.js";
import { AgentWebResearchService } from "./services/agent-web-research-service.js";
import { TavilyWebResearchMapper } from "./mappers/tavily-web-research-mapper.js";
import { D1AgentWebSettingsMapper } from "./mappers/d1-agent-web-settings-mapper.js";
import { AgentWebSettingsService } from "./services/agent-web-settings-service.js";
import { handleAgentWebSettingsRequest } from "./controllers/agent-web-settings-controller.js";
import { probeExternalServices } from "./services/external-service-diagnostics.js";
import { AgentSelfLearningService } from "./services/agent-self-learning-service.js";
import { AgentAudioService } from "./services/agent-audio-service.js";
import { OpenAiAgentAudioMapper } from "./mappers/openai-agent-audio-mapper.js";

const agentService = createBusinessService<AgentEnvironment>("agent", async (request, env, context) => {

  const runtimeResponse = await handleRuntimeSettings(request, env, "agent");
  if (runtimeResponse) return runtimeResponse;
  try { env = await resolveRuntimeSettings(env, "agent"); } catch (error) { console.error("agent runtime settings resolution failed", error instanceof Error ? error.message : "unknown error"); return apiError(503, "Runtime settings are unavailable"); }
  const adminReport = await handleAdminReportRequest(request,
    new AdminReportService(new D1AdminReportMapper(env.DB)));
  if (adminReport) return adminReport;
  const diagnostic = await handleAdminConversationRequest(request,
    new AdminConversationService(new D1AdminConversationMapper(env.DB)));
  if (diagnostic) return diagnostic;
  const auth = new AgentAuthService(env.JWT_SECRET, new CoreAuthMapper(env));
  const resolveUser = () => auth.currentUserId(request);
  const agentConfigService = new AgentConfigService(env, new D1AgentUserPreferencesMapper(env.DB));
  const agentConfigResponse = await handleAgentConfigRequest(request, agentConfigService, resolveUser);
  if (agentConfigResponse) return agentConfigResponse;
  const presentations = env.PRESENTATION_TASKS && env.PPT_RENDERER_URL && env.PPT_RENDERER_TOKEN
    ? new DurableAgentPresentationMapper(env.PRESENTATION_TASKS) : undefined;
  const presentationResponse = await handleAgentPresentationRequest(request, presentations, resolveUser);
  if (presentationResponse) return presentationResponse;
  const webSettings = new AgentWebSettingsService(new D1AgentWebSettingsMapper(env.DB), env, key => new TavilyWebResearchMapper(key));
  const webSettingsResponse = await handleAgentWebSettingsRequest(request, webSettings, auth);
  if (webSettingsResponse) return webSettingsResponse;
  const contentMedia = new ContentAgentMediaMapper(env);
  const billing = new CoreAgentBillingMapper(env);
  const documentConverter = new HttpDocumentConverterMapper(env.DOCUMENT_CONVERTER_URL, env.DOCUMENT_CONVERTER_TOKEN);
  const documentAdminResponse = await handleAdminDocumentServiceRequest(request, documentConverter, auth);
  if (documentAdminResponse) return documentAdminResponse;
  const codeSandboxMapper = new HttpCodeSandboxMapper(env.CODE_SANDBOX_URL, env.CODE_SANDBOX_TOKEN);
  const codeSandboxAdminResponse = await handleAdminCodeSandboxRequest(request, codeSandboxMapper, auth);
  if (codeSandboxAdminResponse) return codeSandboxAdminResponse;
  const storageAdminResponse = await handleAdminStorageRequest(request, env, auth);
  if (storageAdminResponse) return storageAdminResponse;
  const attachmentService = new AgentAttachmentService(
    new D1AgentAttachmentMapper(env.DB),
    env.STORAGE_SERVICE_URL ? new HttpManagedStorageMapper(env, new OssAgentAttachmentStorageMapper(env)) : new OssAgentAttachmentStorageMapper(env),
    contentMedia,
    documentConverter,
  );
  const turnRepository = new D1AgentRunMapper(env.DB);
  const mcpService = new AgentMcpService(new D1AgentMcpMapper(env.DB), new McpHttpClientMapper(env), env);
  const contentTools = new AgentContentToolsService(new ContentAgentToolsMapper(env));
  const weather = new AgentWeatherService(env);
  const approvalService = new AgentToolApprovalService(
    new D1AgentToolApprovalMapper(env.DB),
    turnRepository,
    new ContentAgentPublicationMapper(env),
    mcpService,
    contentTools,
    weather,
  );
  const modelGateway = new CoreModelGatewayMapper(env);
  const pluginInstalls = new D1AgentPluginMapper(env.DB);
  const pluginOAuth = new AgentPluginOAuthService(
    new D1AgentPluginConnectionMapper(env.DB),
    pluginInstalls,
    new HttpAgentPluginOAuthProviderMapper(env),
    new AgentPluginCredentialCipher(env),
    { publicApiBase: env.PLUGIN_OAUTH_PUBLIC_API_BASE ?? null, frontendUrl: env.PLUGIN_OAUTH_FRONTEND_URL ?? null },
  );
  const pluginService = new AgentPluginService(pluginInstalls, pluginOAuth);
  const skillRepository = new D1AgentSkillMapper(env.DB);
  const skillService = new AgentSkillService(skillRepository);
  const memoryService = new AgentMemoryService(new D1AgentMemoryMapper(env.DB));
  const selfLearning = new AgentSelfLearningService(modelGateway, billing, memoryService, skillService);
  const audioService = new AgentAudioService(
    attachmentService,
    new OpenAiAgentAudioMapper(),
    env.DOCUMENT_CONVERTER_URL && env.DOCUMENT_CONVERTER_TOKEN ? documentConverter : undefined,
  );
  const codeSandboxService = new AgentCodeSandboxService(attachmentService, codeSandboxMapper);
  const runService = new AgentRunService(
    turnRepository,
    modelGateway,
    billing,
    approvalService,
    skillRepository,
    memoryService,
    attachmentService,
    new AgentRecitationService(new CoreAgentRecitationMapper(env)),
    new ContentAgentBlogAgentMapper(env),
    new AgentPlanService(new D1AgentPlanMapper(env.DB)),
    mcpService,
    new AgentImageService(new CoreAgentImageModelMapper(env), new OpenAiAgentImageMapper(), contentMedia, billing, env.AGENT_IMAGE_BATCH_MAX_COUNT),
    contentTools,
    env.IMAGE_TASKS ? new DurableAgentImageTaskMapper(env.IMAGE_TASKS) : undefined,
    new DocumentArtifactService(attachmentService, undefined, documentConverter),
    new AgentWebResearchService(undefined, async () => webSettings.runtimeProvider()),
    presentations,
    env.PPT_RENDERER_URL && env.PPT_RENDERER_TOKEN ? new PresentationMaterialService(new HttpPresentationMaterialMapper(env.PPT_RENDERER_URL, env.PPT_RENDERER_TOKEN), contentMedia) : undefined,
    selfLearning,
    audioService,
    codeSandboxService,
    pluginService,
    pluginOAuth,
  );
  approvalService.setContinuationRunner((input) => runService.continueAfterApproval(input));
  const approvalResponse = await handleAgentApprovalRequest(request, approvalService, resolveUser, context);
  if (approvalResponse) return approvalResponse;
  const attachmentResponse = await handleAgentAttachmentRequest(request, attachmentService, resolveUser);
  if (attachmentResponse) return attachmentResponse;
  const webSocketResponse = await handleAgentWebSocketRequest(request, runService, resolveUser, context);
  if (webSocketResponse) return webSocketResponse;
  const mcpResponse = await handleAgentMcpRequest(request, mcpService, auth);
  if (mcpResponse) return mcpResponse;
  const runResponse = await handleAgentRunRequest(request, runService, resolveUser, context);
  if (runResponse) return runResponse;

  const skillResponse = await handleAgentSkillRequest(request, skillService, resolveUser);
  if (skillResponse) return skillResponse;
  const pluginOAuthCallback = await handleAgentPluginOAuthCallbackRequest(request, pluginService);
  if (pluginOAuthCallback) return pluginOAuthCallback;
  const pluginResponse = await handleAgentPluginRequest(request, pluginService, resolveUser);
  if (pluginResponse) return pluginResponse;
  const memoryResponse = await handleAgentMemoryRequest(request, memoryService, resolveUser);
  if (memoryResponse) return memoryResponse;

  const conversationService = new AgentConversationService(new D1AgentConversationMapper(env.DB), attachmentService, env.AGENT_MEDIA_PUBLIC_BASE_URL, new OssAgentImageUrlMapper(env));
  return handleAgentConversationRequest(request, conversationService, resolveUser);
});

export default {
  ...agentService,
  async fetch(request: Request, env: AgentEnvironment, context: WorkerExecutionContextLike): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && (pathname === "/internal/admin/external-diagnostics" || /^\/internal\/admin\/external-diagnostics\/(storage|ppt-renderer|document-converter|code-sandbox)$/.test(pathname))) {
      if (!await verifyServiceRequestToken(request.headers.get("x-dinqor-service-token"), "agent", env)) {
        return apiError(401, "Service authentication required");
      }
      try {
        const resolved = await resolveRuntimeSettings(env, "agent");
        const singleMatch = pathname.match(/^\/internal\/admin\/external-diagnostics\/(storage|ppt-renderer|document-converter|code-sandbox)$/);
        if (singleMatch) {
          const target = singleMatch[1] as "storage" | "ppt-renderer" | "document-converter" | "code-sandbox";
          const services = await probeExternalServices(resolved, undefined, target);
          const result = services[target];
          return Response.json(
            { service: target, ...result },
            { status: result?.status === "ready" ? 200 : 503 },
          );
        }
        return Response.json({ services: await probeExternalServices(resolved) });
      } catch {
        return apiError(503, "External service diagnostics unavailable");
      }
    }
    const attachmentSmokeTest = await handleAgentAttachmentSmokeTestRequest(request, env);
    if (attachmentSmokeTest) return attachmentSmokeTest;
    const ossSmokeTest = await handleAgentOssSmokeTestRequest(request, env);
    if (ossSmokeTest) return ossSmokeTest;
    return agentService.fetch(request, env, context);
  },
};
