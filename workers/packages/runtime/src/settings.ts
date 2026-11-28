import {
  apiError,
  adminSuccess,
  projectedAdmin,
  type D1Binding,
  type ServiceEnvironment,
} from "@dinqor/worker-runtime";

export type SettingsOwner =
  "core" | "agent" | "payment" | "content-automation" | "platform-integration";
type FieldType = "text" | "secret" | "boolean" | "integer" | "url" | "json";
interface Field {
  key: string;
  type: FieldType;
  max?: number;
  min?: number;
}
const field = (
  key: string,
  type: FieldType = "text",
  max?: number,
  min = 0,
): Field => ({ key, type, max, min });
const oss: Field[] = [
  field("ALIYUN_OSS_ENDPOINT"),
  field("ALIYUN_OSS_REGION"),
  field("ALIYUN_OSS_BUCKET"),
  field("ALIYUN_OSS_LEGACY_BUCKET"),
  field("ALIYUN_OSS_ACCESS_KEY_ID", "secret"),
  field("ALIYUN_OSS_ACCESS_KEY_SECRET", "secret"),
];
/** Only business settings are writable. Trust roots, auth/session policy and service topology stay deployment-owned. */
export const SETTINGS_FIELDS: Record<SettingsOwner, Field[]> = {
  core: [
    ...oss,
    field("BILLING_ENABLED", "boolean"),
    ...[
      "GRANT_REGISTER",
      "PRE_CHECK_MIN_BALANCE",
      "INPUT_MILLI_PER_1K_TOKEN",
      "OUTPUT_MILLI_PER_1K_TOKEN",
      "CACHED_MILLI_PER_1K_TOKEN",
      "FLAT_EMAIL_REMINDER",
      "FLAT_CSDN_PUBLISH",
      "FLAT_JUEJIN_PUBLISH",
    ].map((key) => field(`BILLING_${key}`, "integer", 1_000_000_000)),
    field("BILLING_MODEL_PRICES_JSON", "json"),
    field("ADMIN_MODEL_GATEWAY_ENABLED", "boolean"),
    field("BLOG_AGENT_WEB_SEARCH_ENABLED", "boolean"),
    field("RECITATION_ENABLED", "boolean"),
    field("RECITATION_MAX_AUDIO_BYTES", "integer", 104857600, 1),
    field("RECITATION_WORKER_BATCH_SIZE", "integer", 100, 1),
    field("RECITATION_STALE_CLAIM_SECONDS", "integer", 86400, 30),
    field("RECITATION_OSS_OBJECT_PREFIX"),
    field("WECHAT_MINIAPP_APP_ID"),
    field("WECHAT_MINIAPP_APP_SECRET", "secret"),
    field("WECHAT_MINIAPP_LOGIN_PAGE"),
    field("WECHAT_MINIAPP_CODE2SESSION_URL", "url"),
    field("WECHAT_MINIAPP_ENV_VERSION"),
  ],
  agent: [
    ...oss,
    field("AGENT_OSS_OBJECT_PREFIX"),
    field("AGENT_GENERATED_MEDIA_OSS_PREFIX"),
    field("AGENT_MEDIA_PUBLIC_BASE_URL", "url"),
    field("PPT_RENDERER_URL", "url"),
    field("PPT_RENDERER_TOKEN", "secret"),
    field("AGENT_MCP_CLIENT_ENABLED", "boolean"),
    field("AGENT_WEB_SEARCH_ENABLED", "boolean"),
    field("TAVILY_API_KEY", "secret"),
    field("AGENT_MODEL_BASE_URL", "url"),
    field("AGENT_MODEL_API_KEY", "secret"),
    field("AGENT_MODEL_NAME"),
    field("AGENT_MODEL_API_STYLE"),
    field("AGENT_IMAGE_MODEL_BASE_URL", "url"),
    field("AGENT_IMAGE_MODEL_API_KEY", "secret"),
    field("AGENT_IMAGE_MODEL_NAME"),
    field("AGENT_IMAGE_MODEL_API_STYLE"),
    field("AGENT_IMAGE_MODEL_SIZE"),
    field("WEATHER_USER_AGENT"),
    field("WEATHER_GEOCODING_URL", "url"),
    field("WEATHER_FORECAST_URL", "url"),
  ],
  payment: [
    field("WECHAT_VIRTUAL_PAY_MESSAGE_TOKEN", "secret"),
    field("WECHAT_VIRTUAL_PAY_API_BASE_URL", "url"),
    field("ALIPAY_ENABLED", "boolean"),
    field("ALIPAY_ENVIRONMENT"),
    field("ALIPAY_APP_ID"),
    field("ALIPAY_SELLER_ID"),
    field("ALIPAY_PRIVATE_KEY", "secret"),
    field("ALIPAY_PUBLIC_KEY", "secret"),
    field("ALIPAY_RETURN_URL", "url"),
    field("ALIPAY_NOTIFY_URL", "url"),
    field("ALIPAY_PRODUCTS", "json"),
    field("ALIPAY_REFUNDS_ENABLED", "boolean"),
  ],
  "content-automation": [
    ...oss,
    field("CONTENT_OSS_PUBLIC_BASE_URL", "url"),
    field("CONTENT_MEDIA_PUBLIC_BASE_URL", "url"),
    field("CONTENT_OSS_OBJECT_PREFIX"),
    field("CONTENT_MEDIA_OSS_OBJECT_PREFIX"),
    field("MAIL_FROM"),
    field("EMAIL_REMINDER_MINIMUM_LEAD_SECONDS", "integer", 86400, 1),
    field("EMAIL_REMINDER_DISPLAY_ZONE"),
  ],
  "platform-integration": [
    ...oss,
    field("PLATFORM_OSS_PREFIX"),
    field("PLATFORM_FILE_ACCESS_URL"),
    field("RESEND_API_KEY", "secret"),
    field("MAIL_FROM"),
    field("PLATFORM_SELENIUM_URL", "url"),
    field("PLATFORM_CSDN_API_KEY", "secret"),
    field("PLATFORM_CSDN_WEB_CONSOLE_SECRET", "secret"),
    field("PLATFORM_CSDN_ACCOUNT_API_KEY", "secret"),
    field("PLATFORM_CSDN_ACCOUNT_API_SECRET", "secret"),
    field("PLATFORM_CSDN_AUTHORIZATION_TIMEOUT_SECONDS", "integer", 3600, 1),
    field("PLATFORM_JUEJIN_AUTHORIZATION_TIMEOUT_SECONDS", "integer", 3600, 1),
    ...["BLOG", "CSDN", "DUAL", "JUEJIN", "OAUTH"].map((key) =>
      field(`MCP_${key}_ENABLED`, "boolean"),
    ),
    field("MCP_OAUTH_PUBLIC_BASE_URL", "url"),
    field("JUEJIN_API_BASE_URL", "url"),
    field("JUEJIN_DEFAULT_AID"),
    field("JUEJIN_CATALOG_FRESHNESS_HOURS", "integer", 8760, 1),
  ],
};
export interface RuntimeSettingsEnvironment extends ServiceEnvironment {
  RUNTIME_SETTINGS_ENABLED?: string;
  RUNTIME_SETTINGS_ENCRYPTION_KEY?: string;
}
interface SettingsRow {
  revision: number;
  encrypted_values: string;
  updated_at: string;
  updated_by: number;
}
interface SettingsRepository {
  find(): Promise<SettingsRow | null>;
  save(
    revision: number,
    cipher: string,
    operator: number,
    keys: string[],
  ): Promise<boolean>;
}
/** Queries only the current service's database. Audit contains field names, never values. */
class D1SettingsMapper implements SettingsRepository {
  private readonly db: D1Binding;
  constructor(db: D1Binding) { this.db = db; }
  find() {
    return this.db
      .prepare(
        "SELECT revision, encrypted_values, updated_at, updated_by FROM admin_runtime_settings WHERE id=1",
      )
      .first<SettingsRow>();
  }
  async save(
    revision: number,
    cipher: string,
    operator: number,
    keys: string[],
  ) {
    const now = new Date().toISOString();
    // RETURNING distinguishes a stale revision from a successful conditional write.
    const statement =
      revision === 0
        ? this.db
            .prepare(
              `INSERT INTO admin_runtime_settings(id,revision,encrypted_values,updated_at,updated_by,changed_keys)
        VALUES(1,1,?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING revision`,
            )
            .bind(cipher, now, operator, JSON.stringify(keys))
        : this.db
            .prepare(
              `UPDATE admin_runtime_settings SET revision=revision+1, encrypted_values=?, updated_at=?, updated_by=?, changed_keys=?
        WHERE id=1 AND revision=? RETURNING revision`,
            )
            .bind(cipher, now, operator, JSON.stringify(keys), revision);
    const rows = await statement.all<{ revision: number }>();
    return !!rows.results?.length;
  }
}
export class RuntimeSettingsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const encode = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const decode = (value: string) =>
  Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
class RuntimeSettingsService {
  private readonly repository: SettingsRepository;
  private readonly owner: SettingsOwner;
  private readonly env: RuntimeSettingsEnvironment;
  constructor(repository: SettingsRepository, owner: SettingsOwner, env: RuntimeSettingsEnvironment) { this.repository = repository; this.owner = owner; this.env = env; }
  private keyBytes() {
    try {
      const bytes = decode(this.env.RUNTIME_SETTINGS_ENCRYPTION_KEY ?? "");
      return bytes.length === 32 ? bytes : null;
    } catch {
      return null;
    }
  }
  private async key() {
    const bytes = this.keyBytes();
    if (!bytes)
      throw new RuntimeSettingsError(
        503,
        "Runtime settings encryption is unavailable",
      );
    return crypto.subtle.importKey(
      "raw",
      bytes.buffer as ArrayBuffer,
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    );
  }
  private async read(row: SettingsRow | null): Promise<Record<string, string>> {
    if (!row) return {};
    try {
      const [version, iv, data, extra] = row.encrypted_values.split(".");
      if (version !== "v1" || extra) throw new Error();
      const plain = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: decode(iv).buffer as ArrayBuffer,
          additionalData: new TextEncoder().encode(`runtime:${this.owner}:v1`),
        },
        await this.key(),
        decode(data).buffer as ArrayBuffer,
      );
      const values = JSON.parse(new TextDecoder().decode(plain)) as Record<
        string,
        string
      >;
      if (
        !values ||
        typeof values !== "object" ||
        Array.isArray(values) ||
        Object.entries(values).some(
          ([key, value]) =>
            !SETTINGS_FIELDS[this.owner].some((f) => f.key === key) ||
            typeof value !== "string",
        )
      )
        throw new Error();
      return values;
    } catch {
      throw new RuntimeSettingsError(
        503,
        "Runtime settings could not be decrypted",
      );
    }
  }
  async overrides() {
    return this.read(await this.repository.find());
  }
  async view() {
    const row = await this.repository.find(),
      values = await this.read(row);
    const environment = this.env as unknown as Record<string, unknown>;
    return {
      owner: this.owner,
      enabled: this.env.RUNTIME_SETTINGS_ENABLED === "true",
      encryptionReady: !!this.keyBytes(),
      revision: row?.revision ?? 0,
      updatedAt: row?.updated_at ?? null,
      updatedBy: row?.updated_by ?? null,
      fields: SETTINGS_FIELDS[this.owner].map((f) => {
        const managed = Object.hasOwn(values, f.key),
          value = managed
            ? values[f.key]
            : typeof environment[f.key] === "string"
              ? (environment[f.key] as string)
              : "";
        return {
          ...f,
          value: f.type === "secret" ? "" : value,
          configured: !!value,
          source: managed ? "admin" : "environment",
        };
      }),
    };
  }
  async save(input: Record<string, unknown>, operator: number) {
    if (this.env.RUNTIME_SETTINGS_ENABLED !== "true")
      throw new RuntimeSettingsError(503, "Runtime settings are not enabled");
    if (
      Object.keys(input).some(
        (k) => !["revision", "values", "reset"].includes(k),
      ) ||
      !Number.isSafeInteger(input.revision) ||
      Number(input.revision) < 0 ||
      !input.values ||
      typeof input.values !== "object" ||
      Array.isArray(input.values) ||
      !Array.isArray(input.reset)
    )
      throw new RuntimeSettingsError(400, "Invalid runtime settings");
    const row = await this.repository.find();
    if ((row?.revision ?? 0) !== input.revision)
      throw new RuntimeSettingsError(
        409,
        "Runtime settings changed; refresh before saving",
      );
    const values = await this.read(row),
      changes = input.values as Record<string, unknown>,
      keys = [...Object.keys(changes), ...input.reset];
    if (
      !keys.length ||
      keys.some(
        (k) =>
          typeof k !== "string" ||
          !SETTINGS_FIELDS[this.owner].some((f) => f.key === k),
      ) ||
      new Set(keys).size !== keys.length
    )
      throw new RuntimeSettingsError(400, "Invalid runtime settings fields");
    for (const [key, value] of Object.entries(changes)) {
      const spec = SETTINGS_FIELDS[this.owner].find((f) => f.key === key)!;
      if (
        typeof value !== "string" ||
        value.length > (spec.type === "json" ? 16000 : 8000) ||
        (spec.type !== "secret" &&
          spec.type !== "json" &&
          /[\u0000-\u001f\u007f]/.test(value))
      )
        throw new RuntimeSettingsError(400, "Invalid runtime settings value");
      if (value) {
        if (spec.type === "boolean" && !["true", "false"].includes(value))
          throw new RuntimeSettingsError(400, "Invalid boolean setting");
        if (
          spec.type === "integer" &&
          (!/^\d+$/.test(value) ||
            !Number.isSafeInteger(Number(value)) ||
            Number(value) < (spec.min ?? 0) ||
            Number(value) > (spec.max ?? 1e9))
        )
          throw new RuntimeSettingsError(
            400,
            "Runtime setting outside allowed range",
          );
        if (spec.type === "url") {
          try {
            const url = new URL(value);
            if (
              url.protocol !== "https:" ||
              url.username ||
              url.password ||
              url.hash
            )
              throw new Error();
          } catch {
            throw new RuntimeSettingsError(
              400,
              "Runtime URL must use HTTPS without credentials",
            );
          }
        }
        if (spec.type === "json") {
          try {
            const parsed: unknown = JSON.parse(value);
            if (!parsed || typeof parsed !== "object") throw new Error();
          } catch {
            throw new RuntimeSettingsError(400, "Invalid JSON setting");
          }
        }
        if (key === "EMAIL_REMINDER_DISPLAY_ZONE") {
          try {
            new Intl.DateTimeFormat("en", { timeZone: value });
          } catch {
            throw new RuntimeSettingsError(400, "Invalid timezone setting");
          }
        }
        if (
          key === "ALIPAY_ENVIRONMENT" &&
          !["production", "sandbox"].includes(value)
        )
          throw new RuntimeSettingsError(400, "Invalid payment environment");
        if (
          key === "WECHAT_MINIAPP_ENV_VERSION" &&
          !["release", "trial", "develop"].includes(value)
        )
          throw new RuntimeSettingsError(400, "Invalid miniapp environment");
      }
      values[key] = value;
    }
    for (const key of input.reset as string[]) delete values[key];
    if (new TextEncoder().encode(JSON.stringify(values)).byteLength > 60000)
      throw new RuntimeSettingsError(
        400,
        "Runtime settings exceed the size limit",
      );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode(`runtime:${this.owner}:v1`),
      },
      await this.key(),
      new TextEncoder().encode(JSON.stringify(values)),
    );
    if (
      !(await this.repository.save(
        Number(input.revision),
        `v1.${encode(iv)}.${encode(new Uint8Array(cipher))}`,
        operator,
        keys as string[],
      ))
    )
      throw new RuntimeSettingsError(
        409,
        "Runtime settings changed; refresh before saving",
      );
    return this.view();
  }
}
const service = (env: RuntimeSettingsEnvironment, owner: SettingsOwner) => {
  if (!env.DB)
    throw new RuntimeSettingsError(
      503,
      "Runtime settings database is unavailable",
    );
  return new RuntimeSettingsService(new D1SettingsMapper(env.DB), owner, env);
};
/** No cache: subsequent requests, scheduled runs and durable-object alarms read current settings. Never mutate the shared Worker env. */
export async function resolveRuntimeSettings<
  E extends RuntimeSettingsEnvironment,
>(env: E, owner: SettingsOwner): Promise<E> {
  if (env.RUNTIME_SETTINGS_ENABLED !== "true") return env;
  return Object.assign(
    { ...env },
    await service(env, owner).overrides(),
  ) as E;
}
export async function handleRuntimeSettings(
  request: Request,
  env: RuntimeSettingsEnvironment,
  owner: SettingsOwner,
  authorize: () => Promise<number | Response> = async () =>
    projectedAdmin(request),
): Promise<Response | null> {
  if (new URL(request.url).pathname !== `/api/admin/runtime-settings/${owner}`)
    return null;
  const admin = await authorize();
  if (admin instanceof Response) return admin;
  try {
    const settings = service(env, owner);
    if (request.method === "GET") return adminSuccess(await settings.view());
    if (request.method !== "PUT") return apiError(405, "Method not allowed");
    if (!request.body) return apiError(400, "Invalid runtime settings");
    const reader = request.body.getReader();
    let total = 0,
      text = "";
    const decoder = new TextDecoder();
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > 65536)
          return apiError(413, "Runtime settings payload is too large");
        text += decoder.decode(part.value, { stream: true });
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    let input: unknown;
    try {
      input = JSON.parse(text + decoder.decode());
    } catch {
      return apiError(400, "Invalid runtime settings");
    }
    if (!input || typeof input !== "object" || Array.isArray(input))
      return apiError(400, "Invalid runtime settings");
    return adminSuccess(
      await settings.save(input as Record<string, unknown>, admin),
    );
  } catch (error) {
    return error instanceof RuntimeSettingsError
      ? apiError(error.status, error.message)
      : apiError(503, "Runtime settings are unavailable");
  }
}
