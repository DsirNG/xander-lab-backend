import {
  adminSuccess,
  apiError,
  fetchWithServiceBinding,
  resolveOutgoingServiceToken,
  type WorkerExecutionContextLike,
  type WorkerServiceBinding,
} from "@dinqor/worker-runtime";
import { SERVICE_CATALOG } from "./service-catalog.generated.js";
import { ROUTES } from "./routes.generated.js";

export type DownstreamServiceName =
  | "core"
  | "agent"
  | "platform-integration"
  | "content-automation"
  | "bloghtml-preview"
  | "payment";

export const DOWNSTREAM_SERVICES: readonly DownstreamServiceName[] = [
  "core",
  "agent",
  "payment",
  "platform-integration",
  "content-automation",
  "bloghtml-preview",
];

export const SHARED_SYNC_TARGETS: readonly DownstreamServiceName[] = [
  "core",
  "agent",
  "content-automation",
  "platform-integration",
  "bloghtml-preview",
];

export interface ServiceGovernanceRule {
  maintenance?: boolean;
  maintenanceMessage?: string;
  upstreamUrlOverride?: string;
}

export interface GatewayDynamicConfig {
  revision: number;
  corsAllowedOrigins?: string;
  rateLimitEnabled?: boolean;
  softRateLimitPerMinute?: number;
  defaultMaintenanceMessage?: string;
  governance: Partial<Record<DownstreamServiceName, ServiceGovernanceRule>>;
}

export interface GatewayClusterEnv {
  JWT_SECRET?: string;
  CLUSTER_INTERNAL_SECRET?: string;
  CORS_ALLOWED_ORIGINS?: string;
  GATEWAY_RATE_LIMIT_ENABLED?: string;
  CORE_SERVICE_URL?: string;
  CORE_SERVICE_TOKEN?: string;
  CORE_SERVICE?: WorkerServiceBinding;
  AGENT_SERVICE_URL?: string;
  AGENT_SERVICE_TOKEN?: string;
  AGENT_SERVICE?: WorkerServiceBinding;
  PLATFORM_INTEGRATION_SERVICE_URL?: string;
  PLATFORM_INTEGRATION_SERVICE_TOKEN?: string;
  PLATFORM_INTEGRATION_SERVICE?: WorkerServiceBinding;
  CONTENT_AUTOMATION_SERVICE_URL?: string;
  CONTENT_AUTOMATION_SERVICE_TOKEN?: string;
  CONTENT_AUTOMATION_SERVICE?: WorkerServiceBinding;
  BLOGHTML_PREVIEW_SERVICE_URL?: string;
  BLOGHTML_PREVIEW_SERVICE_TOKEN?: string;
  BLOGHTML_PREVIEW_SERVICE?: WorkerServiceBinding;
  PAYMENT_SERVICE_URL?: string;
  PAYMENT_SERVICE_TOKEN?: string;
  PAYMENT_SERVICE?: WorkerServiceBinding;
}

interface PendingBucket {
  minuteUtc: string;
  service: string;
  requests: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
}

interface PendingErrorSample {
  occurredAt: string;
  traceId: string;
  service: string;
  method: string;
  routePattern: string;
  status: number;
  latencyMs: number;
  reason: string;
}

const CONFIG_CACHE_TTL_MS = 15_000;
const FLUSH_INTERVAL_MS = 15_000;
const FLUSH_BATCH_THRESHOLD = 40;

const dynamicConfigCache = new Map<
  string,
  { expiresAt: number; refreshing: boolean; config: GatewayDynamicConfig }
>();

const softRateBuckets = new Map<string, { windowMinute: number; count: number }>();
const pendingBuckets = new Map<string, PendingBucket>();
const pendingErrors: PendingErrorSample[] = [];
let pendingRequestTotal = 0;
let lastTrafficFlushMs = 0;
let flushInFlight = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cacheNamespace(env: GatewayClusterEnv): string {
  return env.CORE_SERVICE_URL || (env.CORE_SERVICE ? "service-binding:core" : "default");
}

function parseHttpsOriginUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function parseServiceBaseUrl(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const isLocalHttp =
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1");
    if (
      (url.protocol !== "https:" && !isLocalHttp) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export async function resolveDownstreamTarget(
  service: DownstreamServiceName,
  env: GatewayClusterEnv,
  overrideUrl?: string,
): Promise<{
  baseUrl: URL | null;
  token: string | undefined;
  binding: WorkerServiceBinding | undefined;
}> {
  let configuredUrl: string | undefined;
  let explicitToken: string | undefined;
  let binding: WorkerServiceBinding | undefined;

  switch (service) {
    case "core":
      configuredUrl = env.CORE_SERVICE_URL;
      explicitToken = env.CORE_SERVICE_TOKEN;
      binding = env.CORE_SERVICE;
      break;
    case "agent":
      configuredUrl = env.AGENT_SERVICE_URL;
      explicitToken = env.AGENT_SERVICE_TOKEN;
      binding = env.AGENT_SERVICE;
      break;
    case "platform-integration":
      configuredUrl = env.PLATFORM_INTEGRATION_SERVICE_URL;
      explicitToken = env.PLATFORM_INTEGRATION_SERVICE_TOKEN;
      binding = env.PLATFORM_INTEGRATION_SERVICE;
      break;
    case "content-automation":
      configuredUrl = env.CONTENT_AUTOMATION_SERVICE_URL;
      explicitToken = env.CONTENT_AUTOMATION_SERVICE_TOKEN;
      binding = env.CONTENT_AUTOMATION_SERVICE;
      break;
    case "bloghtml-preview":
      configuredUrl = env.BLOGHTML_PREVIEW_SERVICE_URL;
      explicitToken = env.BLOGHTML_PREVIEW_SERVICE_TOKEN;
      binding = env.BLOGHTML_PREVIEW_SERVICE;
      break;
    case "payment":
      configuredUrl = env.PAYMENT_SERVICE_URL;
      explicitToken = env.PAYMENT_SERVICE_TOKEN;
      binding = env.PAYMENT_SERVICE;
      break;
  }

  const overrideBase = parseHttpsOriginUrl(overrideUrl);
  const baseUrl = overrideBase ?? parseServiceBaseUrl(configuredUrl);
  const token = await resolveOutgoingServiceToken(
    explicitToken,
    env.CLUSTER_INTERNAL_SECRET,
    service,
  );
  // If an explicit HTTPS override URL is configured, route over HTTPS rather than the same-account binding.
  return {
    baseUrl,
    token,
    binding: overrideBase ? undefined : binding,
  };
}

function parseDynamicConfigFromValues(
  revision: number,
  values: Record<string, unknown>,
): GatewayDynamicConfig {
  const governance: Partial<Record<DownstreamServiceName, ServiceGovernanceRule>> = {};
  const rawGov = values.GATEWAY_MAINTENANCE_SERVICES;
  if (typeof rawGov === "string" && rawGov.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawGov);
      if (isRecord(parsed)) {
        for (const svc of DOWNSTREAM_SERVICES) {
          const entry = parsed[svc];
          if (isRecord(entry)) {
            governance[svc] = {
              maintenance: entry.maintenance === true,
              maintenanceMessage:
                typeof entry.maintenanceMessage === "string"
                  ? entry.maintenanceMessage.trim()
                  : undefined,
              upstreamUrlOverride:
                typeof entry.upstreamUrlOverride === "string" &&
                parseHttpsOriginUrl(entry.upstreamUrlOverride)
                  ? entry.upstreamUrlOverride.trim()
                  : undefined,
            };
          } else if (entry === true) {
            governance[svc] = { maintenance: true };
          }
        }
      }
    } catch {
      // Malformed JSON falls back safely to no maintenance rules.
    }
  }

  const cors =
    typeof values.CORS_ALLOWED_ORIGINS === "string" && values.CORS_ALLOWED_ORIGINS.trim()
      ? values.CORS_ALLOWED_ORIGINS.trim()
      : undefined;
  const rateEnabled =
    values.GATEWAY_RATE_LIMIT_ENABLED === "true"
      ? true
      : values.GATEWAY_RATE_LIMIT_ENABLED === "false"
        ? false
        : undefined;
  const softLimitRaw =
    typeof values.GATEWAY_SOFT_RATE_LIMIT_PER_MINUTE === "string" &&
    /^\d+$/.test(values.GATEWAY_SOFT_RATE_LIMIT_PER_MINUTE)
      ? Number(values.GATEWAY_SOFT_RATE_LIMIT_PER_MINUTE)
      : undefined;
  const defaultMsg =
    typeof values.GATEWAY_MAINTENANCE_MESSAGE === "string" &&
    values.GATEWAY_MAINTENANCE_MESSAGE.trim()
      ? values.GATEWAY_MAINTENANCE_MESSAGE.trim()
      : undefined;

  return {
    revision,
    corsAllowedOrigins: cors,
    rateLimitEnabled: rateEnabled,
    softRateLimitPerMinute:
      softLimitRaw && softLimitRaw >= 10 ? softLimitRaw : undefined,
    defaultMaintenanceMessage: defaultMsg,
    governance,
  };
}

async function fetchCoreInternalJson(
  path: string,
  env: GatewayClusterEnv,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
  const core = await resolveDownstreamTarget("core", env);
  if ((!core.baseUrl && !core.binding) || !core.token) {
    return { ok: false, status: 503, data: null };
  }
  try {
    const endpoint = new URL(path, core.baseUrl ?? "https://core.internal");
    const headers = new Headers(init.headers);
    headers.set("x-dinqor-service-token", core.token);
    if (init.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const response = await fetchWithServiceBinding(core.binding, endpoint, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    const payload: unknown = await response.json().catch(() => null);
    const data =
      isRecord(payload) && isRecord(payload.data)
        ? payload.data
        : isRecord(payload)
          ? payload
          : null;
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 502, data: null };
  }
}

export async function refreshGatewayDynamicConfig(
  env: GatewayClusterEnv,
): Promise<GatewayDynamicConfig> {
  const ns = cacheNamespace(env);
  const res = await fetchCoreInternalJson(
    "/internal/admin/cluster-settings/gateway",
    env,
  );
  if (res.ok && res.data && isRecord(res.data.values)) {
    const config = parseDynamicConfigFromValues(
      Number(res.data.revision ?? 0),
      res.data.values,
    );
    dynamicConfigCache.set(ns, {
      expiresAt: Date.now() + CONFIG_CACHE_TTL_MS,
      refreshing: false,
      config,
    });
    return config;
  }
  const fallback =
    dynamicConfigCache.get(ns)?.config ?? { revision: 0, governance: {} };
  dynamicConfigCache.set(ns, {
    expiresAt: Date.now() + CONFIG_CACHE_TTL_MS,
    refreshing: false,
    config: fallback,
  });
  return fallback;
}

/** Reads cached dynamic Gateway config synchronously and refreshes asynchronously when ctx is provided. */
export function currentGatewayDynamicConfig(
  env: GatewayClusterEnv,
  context?: WorkerExecutionContextLike,
): GatewayDynamicConfig {
  const ns = cacheNamespace(env);
  const entry = dynamicConfigCache.get(ns);
  const now = Date.now();
  if (entry && entry.expiresAt > now) {
    return entry.config;
  }
  if (context?.waitUntil && (!entry || !entry.refreshing)) {
    if (entry) entry.refreshing = true;
    else {
      dynamicConfigCache.set(ns, {
        expiresAt: now + 5_000,
        refreshing: true,
        config: { revision: 0, governance: {} },
      });
    }
    context.waitUntil(refreshGatewayDynamicConfig(env).catch(() => {}));
  }
  return entry?.config ?? { revision: 0, governance: {} };
}

export function checkSoftRateLimit(
  key: string,
  limitPerMinute: number | undefined,
): boolean {
  if (!limitPerMinute || limitPerMinute < 10) return true;
  const currentMinute = Math.floor(Date.now() / 60_000);
  if (softRateBuckets.size > 4096) {
    for (const [k, v] of softRateBuckets) {
      if (v.windowMinute < currentMinute) softRateBuckets.delete(k);
    }
  }
  const slot = softRateBuckets.get(key);
  if (!slot || slot.windowMinute !== currentMinute) {
    softRateBuckets.set(key, { windowMinute: currentMinute, count: 1 });
    return true;
  }
  if (slot.count >= limitPerMinute) return false;
  slot.count += 1;
  return true;
}

export function recordGatewayTraffic(
  sample: {
    service: string;
    method: string;
    routePattern: string;
    status: number;
    latencyMs: number;
    traceId: string;
    errorReason?: string;
  },
  env: GatewayClusterEnv,
  context?: WorkerExecutionContextLike,
): void {
  const now = new Date();
  const minuteUtc = `${now.toISOString().slice(0, 16)}:00Z`;
  const bucketKey = `${minuteUtc}|${sample.service}`;
  let bucket = pendingBuckets.get(bucketKey);
  if (!bucket) {
    if (pendingBuckets.size > 512) pendingBuckets.clear();
    bucket = {
      minuteUtc,
      service: sample.service,
      requests: 0,
      status2xx: 0,
      status4xx: 0,
      status5xx: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0,
    };
    pendingBuckets.set(bucketKey, bucket);
  }
  bucket.requests += 1;
  if (sample.status >= 500) bucket.status5xx += 1;
  else if (sample.status >= 400) bucket.status4xx += 1;
  else bucket.status2xx += 1;
  bucket.totalLatencyMs += sample.latencyMs;
  if (sample.latencyMs > bucket.maxLatencyMs) {
    bucket.maxLatencyMs = sample.latencyMs;
  }
  pendingRequestTotal += 1;

  if (sample.status >= 500 && pendingErrors.length < 40) {
    pendingErrors.push({
      occurredAt: now.toISOString(),
      traceId: sample.traceId,
      service: sample.service,
      method: sample.method,
      routePattern: sample.routePattern,
      status: sample.status,
      latencyMs: Math.round(sample.latencyMs * 10) / 10,
      reason: sample.errorReason ?? `http_${sample.status}`,
    });
  }

  const elapsed = now.getTime() - lastTrafficFlushMs;
  if (
    context?.waitUntil &&
    !flushInFlight &&
    (pendingRequestTotal >= FLUSH_BATCH_THRESHOLD ||
      elapsed >= FLUSH_INTERVAL_MS ||
      (sample.status >= 500 && elapsed >= 3_000))
  ) {
    context.waitUntil(flushGatewayTraffic(env).catch(() => {}));
  }
}

export async function flushGatewayTraffic(env: GatewayClusterEnv): Promise<void> {
  if (flushInFlight || (pendingBuckets.size === 0 && pendingErrors.length === 0)) {
    return;
  }
  flushInFlight = true;
  const buckets = [...pendingBuckets.values()];
  const errors = pendingErrors.splice(0, pendingErrors.length);
  pendingBuckets.clear();
  pendingRequestTotal = 0;
  lastTrafficFlushMs = Date.now();

  try {
    await fetchCoreInternalJson("/internal/admin/gateway-traffic/ingest", env, {
      method: "POST",
      body: JSON.stringify({ buckets, errors }),
    });
  } finally {
    flushInFlight = false;
  }
}

export async function fanoutSharedSettings(
  revision: number,
  values: Record<string, unknown>,
  env: GatewayClusterEnv,
): Promise<Record<string, "ok" | "unconfigured" | "failed">> {
  const entries = await Promise.all(
    SHARED_SYNC_TARGETS.map(async (target) => {
      const dest = await resolveDownstreamTarget(target, env);
      if ((!dest.baseUrl && !dest.binding) || !dest.token) {
        return [target, "unconfigured"] as const;
      }
      try {
        const endpoint = new URL(
          "/internal/admin/shared-runtime-settings",
          dest.baseUrl ?? `https://${target}.internal`,
        );
        const res = await fetchWithServiceBinding(dest.binding, endpoint, {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-dinqor-service-token": dest.token,
          },
          body: JSON.stringify({ revision, values }),
          redirect: "manual",
          signal: AbortSignal.timeout(5_000),
        });
        return [target, res.ok ? "ok" : "failed"] as const;
      } catch {
        return [target, "failed"] as const;
      }
    }),
  );
  return Object.fromEntries(entries);
}

async function probeWorkerService(
  service: DownstreamServiceName,
  env: GatewayClusterEnv,
  overrideUrl?: string,
) {
  const dest = await resolveDownstreamTarget(service, env, overrideUrl);
  if ((!dest.baseUrl && !dest.binding) || !dest.token) {
    return {
      status: "unconfigured" as const,
      latencyMs: null,
      database: "unknown",
      appliedMigrations: null,
      runtimeSettings: null,
      bootstrap: {
        serviceAuthReady: Boolean(dest.token),
        masterKeyConfigured: false,
        jwtSecretReady: false,
      },
    };
  }
  const started = performance.now();
  try {
    const endpoint = new URL(
      "/internal/admin/diagnostics",
      dest.baseUrl ?? `https://${service}.internal`,
    );
    const response = await fetchWithServiceBinding(dest.binding, endpoint, {
      method: "GET",
      headers: { "x-dinqor-service-token": dest.token },
      redirect: "manual",
      signal: AbortSignal.timeout(3_500),
    });
    const latencyMs = Math.round((performance.now() - started) * 10) / 10;
    const body: unknown = await response.json().catch(() => null);
    if (isRecord(body)) {
      return {
        status: response.ok ? ("ready" as const) : ("degraded" as const),
        latencyMs,
        database: typeof body.database === "string" ? body.database : "unknown",
        appliedMigrations:
          typeof body.appliedMigrations === "number"
            ? body.appliedMigrations
            : null,
        runtimeSettings: isRecord(body.runtimeSettings)
          ? body.runtimeSettings
          : null,
        bootstrap: isRecord(body.bootstrap) ? body.bootstrap : null,
      };
    }
    return {
      status: response.ok ? ("ready" as const) : ("unavailable" as const),
      latencyMs,
      database: "unknown",
      appliedMigrations: null,
      runtimeSettings: null,
      bootstrap: null,
    };
  } catch {
    return {
      status: "unavailable" as const,
      latencyMs: Math.round((performance.now() - started) * 10) / 10,
      database: "unavailable",
      appliedMigrations: null,
      runtimeSettings: null,
      bootstrap: null,
    };
  }
}

export async function handleGatewayTopologyRequest(
  env: GatewayClusterEnv,
): Promise<Response> {
  await flushGatewayTraffic(env).catch(() => {});
  const dynamicConfig = await refreshGatewayDynamicConfig(env);

  const [probes, trafficRes, sharedRes] = await Promise.all([
    Promise.all(
      DOWNSTREAM_SERVICES.map(async (svc) => [
        svc,
        await probeWorkerService(
          svc,
          env,
          dynamicConfig.governance[svc]?.upstreamUrlOverride,
        ),
      ] as const),
    ),
    fetchCoreInternalJson("/internal/admin/gateway-traffic/report?hours=24", env),
    fetchCoreInternalJson("/internal/admin/cluster-settings/shared", env),
  ]);

  const probeMap = Object.fromEntries(probes);
  const byServiceTraffic = new Map<string, Record<string, unknown>>();
  if (trafficRes.ok && trafficRes.data && Array.isArray(trafficRes.data.byService)) {
    for (const row of trafficRes.data.byService) {
      if (isRecord(row) && typeof row.service === "string") {
        byServiceTraffic.set(row.service, row);
      }
    }
  }

  const jwtReady = Boolean(
    env.JWT_SECRET && new TextEncoder().encode(env.JWT_SECRET).byteLength >= 32,
  );
  const clusterSecretReady = Boolean(
    env.CLUSTER_INTERNAL_SECRET &&
      new TextEncoder().encode(env.CLUSTER_INTERNAL_SECRET).byteLength >= 32,
  );

  const services = SERVICE_CATALOG.map((item) => {
    if (item.name === "gateway") {
      return {
        ...item,
        health: {
          status: jwtReady ? "ready" : "degraded",
          latencyMs: 0,
          database: "none",
          appliedMigrations: null,
          runtimeSettings: {
            enabled: true,
            encryptionReady: true,
            revision: dynamicConfig.revision,
            sharedRevision: Number(sharedRes.data?.revision ?? 0),
          },
          bootstrap: {
            serviceAuthReady: clusterSecretReady || Boolean(env.CORE_SERVICE_TOKEN),
            masterKeyConfigured: clusterSecretReady,
            jwtSecretReady: jwtReady,
          },
        },
        governance: {
          maintenance: false,
          maintenanceMessage: dynamicConfig.defaultMaintenanceMessage ?? null,
          upstreamUrlOverride: null,
        },
        traffic24h: trafficRes.data?.summary ?? null,
      };
    }

    if (item.kind === "external") {
      return {
        ...item,
        health: {
          status: item.name !== "storage" && probeMap.agent?.status === "ready" ? "external_managed" : "unknown",
          latencyMs: null,
          database: "none",
          appliedMigrations: null,
          runtimeSettings: null,
          bootstrap: null,
        },
        governance: {
          maintenance: false,
          maintenanceMessage: null,
          upstreamUrlOverride: null,
        },
        traffic24h: null,
      };
    }

    const svc = item.name as DownstreamServiceName;
    const rule = dynamicConfig.governance[svc] ?? {};
    const probe = probeMap[svc];
    return {
      ...item,
      health: {
        ...probe,
        status: rule.maintenance ? "maintenance" : probe.status,
      },
      governance: {
        maintenance: Boolean(rule.maintenance),
        maintenanceMessage: rule.maintenanceMessage ?? null,
        upstreamUrlOverride: rule.upstreamUrlOverride ?? null,
      },
      traffic24h: byServiceTraffic.get(svc) ?? {
        service: svc,
        requests: 0,
        status2xx: 0,
        status4xx: 0,
        status5xx: 0,
        avgLatencyMs: 0,
        maxLatencyMs: 0,
      },
    };
  });

  const readyCount = services.filter(
    (s) => s.health.status === "ready" || s.health.status === "external_managed",
  ).length;
  const maintenanceCount = services.filter((s) => s.governance.maintenance).length;

  return adminSuccess({
    generatedAt: new Date().toISOString(),
    summary: {
      totalServices: services.length,
      workerServices: DOWNSTREAM_SERVICES.length + 1,
      readyServices: readyCount,
      maintenanceServices: maintenanceCount,
      publicRouteCount: ROUTES.length,
      sharedRevision: Number(sharedRes.data?.revision ?? 0),
      gatewayRevision: dynamicConfig.revision,
    },
    services,
  });
}

export async function handleGatewayTrafficReportRequest(
  request: Request,
  env: GatewayClusterEnv,
): Promise<Response> {
  await flushGatewayTraffic(env).catch(() => {});
  const url = new URL(request.url);
  const hours = Number(url.searchParams.get("hours") ?? 24);
  const safeHours = [1, 6, 24, 168].includes(hours) ? hours : 24;
  const report = await fetchCoreInternalJson(
    `/internal/admin/gateway-traffic/report?hours=${safeHours}`,
    env,
  );
  if (!report.ok || !report.data) {
    return apiError(503, "集群配置中心暂不可用");
  }

  const routesByService = Object.fromEntries(
    DOWNSTREAM_SERVICES.map((svc) => [
      svc,
      ROUTES.filter((r) => r.service === svc).map((r) => ({
        method: r.method,
        path: r.path,
      })),
    ]),
  );

  return adminSuccess({
    ...report.data,
    routesByService,
  });
}

export async function handleServiceGovernanceUpdateRequest(
  request: Request,
  targetService: string,
  operatorId: number,
  env: GatewayClusterEnv,
): Promise<Response> {
  if (!DOWNSTREAM_SERVICES.includes(targetService as DownstreamServiceName)) {
    return apiError(404, "目标服务不存在");
  }
  const svc = targetService as DownstreamServiceName;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "请求内容格式不正确");
  }
  if (!isRecord(body)) return apiError(400, "请求内容格式不正确");

  const maintenance =
    body.maintenance === undefined ? undefined : body.maintenance;
  if (maintenance !== undefined && typeof maintenance !== "boolean") {
    return apiError(400, "请求内容格式不正确");
  }
  const maintenanceMessage =
    typeof body.maintenanceMessage === "string"
      ? body.maintenanceMessage.trim()
      : undefined;
  if (maintenanceMessage && maintenanceMessage.length > 200) {
    return apiError(400, "请求内容格式不正确");
  }
  const upstreamUrlOverride =
    typeof body.upstreamUrlOverride === "string"
      ? body.upstreamUrlOverride.trim()
      : undefined;
  if (upstreamUrlOverride && !parseHttpsOriginUrl(upstreamUrlOverride)) {
    return apiError(400, "上游服务地址必须使用无凭据的 HTTPS 协议");
  }

  const currentRes = await fetchCoreInternalJson(
    "/internal/admin/cluster-settings/gateway",
    env,
  );
  if (!currentRes.ok || !currentRes.data) {
    return apiError(503, "集群配置中心暂不可用");
  }
  const currentRevision = Number(currentRes.data.revision ?? 0);
  const currentValues = isRecord(currentRes.data.values)
    ? currentRes.data.values
    : {};
  const existingConfig = parseDynamicConfigFromValues(
    currentRevision,
    currentValues,
  );
  const nextGovernance: Record<string, ServiceGovernanceRule> = {
    ...existingConfig.governance,
  };
  const previousRule = nextGovernance[svc] ?? {};
  const updatedRule: ServiceGovernanceRule = {
    maintenance: maintenance ?? Boolean(previousRule.maintenance),
    ...(maintenanceMessage !== undefined
      ? maintenanceMessage
        ? { maintenanceMessage }
        : {}
      : previousRule.maintenanceMessage
        ? { maintenanceMessage: previousRule.maintenanceMessage }
        : {}),
    ...(upstreamUrlOverride !== undefined
      ? upstreamUrlOverride
        ? { upstreamUrlOverride }
        : {}
      : previousRule.upstreamUrlOverride
        ? { upstreamUrlOverride: previousRule.upstreamUrlOverride }
        : {}),
  };
  if (
    !updatedRule.maintenance &&
    !updatedRule.maintenanceMessage &&
    !updatedRule.upstreamUrlOverride
  ) {
    delete nextGovernance[svc];
  } else {
    nextGovernance[svc] = updatedRule;
  }

  const saveRes = await fetchCoreInternalJson(
    "/internal/admin/cluster-settings/gateway",
    env,
    {
      method: "PUT",
      body: JSON.stringify({
        revision: currentRevision,
        operator: operatorId,
        values: {
          GATEWAY_MAINTENANCE_SERVICES: JSON.stringify(nextGovernance),
        },
        reset: [],
      }),
    },
  );
  if (!saveRes.ok || !saveRes.data) {
    return apiError(
      saveRes.status === 409 ? 409 : 503,
      saveRes.status === 409
        ? "Runtime settings changed; refresh before saving"
        : "集群配置中心暂不可用",
    );
  }

  const rawValues = isRecord(saveRes.data.rawValues)
    ? saveRes.data.rawValues
    : { ...currentValues, GATEWAY_MAINTENANCE_SERVICES: JSON.stringify(nextGovernance) };
  const nextConfig = parseDynamicConfigFromValues(
    Number(saveRes.data.revision ?? currentRevision + 1),
    rawValues,
  );
  dynamicConfigCache.set(cacheNamespace(env), {
    expiresAt: Date.now() + CONFIG_CACHE_TTL_MS,
    refreshing: false,
    config: nextConfig,
  });

  return adminSuccess({
    service: svc,
    revision: nextConfig.revision,
    governance: nextConfig.governance[svc] ?? {
      maintenance: false,
      maintenanceMessage: null,
      upstreamUrlOverride: null,
    },
  });
}

export async function handleSharedSyncCommand(
  env: GatewayClusterEnv,
): Promise<Response> {
  const sharedRes = await fetchCoreInternalJson(
    "/internal/admin/cluster-settings/shared",
    env,
  );
  if (!sharedRes.ok || !sharedRes.data) {
    return apiError(503, "集群配置中心暂不可用");
  }
  const revision = Number(sharedRes.data.revision ?? 0);
  const values = isRecord(sharedRes.data.values) ? sharedRes.data.values : {};
  const syncResults = await fanoutSharedSettings(revision, values, env);
  return adminSuccess({ revision, syncResults });
}

export function updateCachedGatewayConfigFromView(
  env: GatewayClusterEnv,
  savedView: Record<string, unknown>,
): void {
  if (!Array.isArray(savedView.fields)) return;
  const ns = cacheNamespace(env);
  const previous = dynamicConfigCache.get(ns)?.config;
  const values: Record<string, unknown> = {};
  for (const field of savedView.fields) {
    if (
      isRecord(field) &&
      typeof field.key === "string" &&
      typeof field.value === "string" &&
      field.source === "admin"
    ) {
      values[field.key] = field.value;
    }
  }
  const next = parseDynamicConfigFromValues(
    Number(savedView.revision ?? previous?.revision ?? 0),
    values,
  );
  dynamicConfigCache.set(ns, {
    expiresAt: Date.now() + CONFIG_CACHE_TTL_MS,
    refreshing: false,
    config: next,
  });
}
