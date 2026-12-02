import {
  apiError,
  adminSuccess,
  deriveMasterSubkey,
  maskSecret,
  projectedAdmin,
  resolveOutgoingServiceToken,
  type D1Binding,
  type ServiceEnvironment,
} from "@dinqor/worker-runtime";

export type SettingsOwner =
  | "core"
  | "agent"
  | "payment"
  | "content-automation"
  | "platform-integration"
  | "bloghtml-preview";

export type ControlPlaneOwner = "shared" | "gateway";
export type AnySettingsOwner = SettingsOwner | ControlPlaneOwner;

type FieldType = "text" | "secret" | "boolean" | "integer" | "url" | "json";
export interface Field {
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
const storageCenter: Field[] = [
  field("STORAGE_SERVICE_URL", "url"),
  field("STORAGE_SERVICE_TOKEN", "secret"),
  field("STORAGE_SERVICE_ENABLED", "boolean"),
];
const oss: Field[] = [
  field("ALIYUN_OSS_ENDPOINT"),
  field("ALIYUN_OSS_REGION"),
  field("ALIYUN_OSS_BUCKET"),
  field("ALIYUN_OSS_LEGACY_BUCKET"),
  field("ALIYUN_OSS_ACCESS_KEY_ID", "secret"),
  field("ALIYUN_OSS_ACCESS_KEY_SECRET", "secret"),
];

/** Global profiles stored in Core D1 and distributed to downstream Workers. */
export const CONTROL_PLANE_SETTINGS_FIELDS: Record<ControlPlaneOwner, Field[]> = {
  shared: [
    ...oss,
    field("MAIL_FROM"),
    field("RESEND_API_KEY", "secret"),
  ],
  gateway: [
    field("CORS_ALLOWED_ORIGINS"),
    field("GATEWAY_RATE_LIMIT_ENABLED", "boolean"),
    field("GATEWAY_SOFT_RATE_LIMIT_PER_MINUTE", "integer", 60000, 10),
    field("GATEWAY_MAINTENANCE_SERVICES", "json"),
    field("GATEWAY_MAINTENANCE_MESSAGE"),
  ],
};

/** Services that inherit values from the global `shared` profile. */
export const SHARED_TARGET_OWNERS: readonly SettingsOwner[] = [
  "core",
  "agent",
  "content-automation",
  "platform-integration",
  "bloghtml-preview",
];

/** Only business settings are writable. Trust roots, auth/session policy and service topology stay deployment-owned. */
export const SETTINGS_FIELDS: Record<SettingsOwner, Field[]> = {
  core: [
    ...oss,
    ...storageCenter,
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
    field("DOCUMENT_CONVERTER_URL", "url"),
    field("DOCUMENT_CONVERTER_TOKEN", "secret"),
    field("STORAGE_SERVICE_URL", "url"),
    field("STORAGE_SERVICE_TOKEN", "secret"),
    field("STORAGE_ADMIN_TOKEN", "secret"),
    field("STORAGE_SERVICE_ENABLED", "boolean"),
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
    ...storageCenter,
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
    ...storageCenter,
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
  "bloghtml-preview": [
    ...oss,
    ...storageCenter,
    field("BLOG_HTML_PREVIEW_STORAGE_MODE"),
    field("BLOG_HTML_PREVIEW_PAGE_URL_PATTERN"),
    field("BLOG_HTML_PREVIEW_FRAME_ANCESTORS"),
    field("BLOG_HTML_PREVIEW_TTL_SECONDS", "integer", 86400, 60),
    field("BLOG_HTML_PREVIEW_MAX_CODE_BYTES", "integer", 2097152, 1024),
    field("BLOG_HTML_PREVIEW_RATE_LIMIT_MAX_REQUESTS", "integer", 1000, 1),
    field("BLOG_HTML_PREVIEW_RATE_LIMIT_WINDOW_SECONDS", "integer", 3600, 1),
    field("BLOG_HTML_PREVIEW_OSS_PREFIX"),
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
interface SharedSettingsRow {
  shared_revision: number;
  encrypted_values: string;
  synced_at: string;
}
interface SettingsRepository {
  find(): Promise<SettingsRow | null>;
  save(
    revision: number,
    cipher: string,
    operator: number,
    keys: string[],
  ): Promise<boolean>;
  findShared(): Promise<SharedSettingsRow | null>;
  saveShared(sharedRevision: number, cipher: string): Promise<void>;
}

const ISOLATE_CACHE_TTL_MS = 30_000;
interface CachedSettings {
  expiresAt: number;
  overrides: Record<string, string>;
  shared: Record<string, string>;
}
const isolateSettingsCache = new WeakMap<D1Binding, Map<string, CachedSettings>>();

function clearIsolateCache(db: D1Binding | undefined): void {
  if (db) isolateSettingsCache.delete(db);
}

/** Queries only the current service's database. Audit contains field names, never values. */
class D1SettingsMapper implements SettingsRepository {
  private readonly db: D1Binding;
  constructor(db: D1Binding) {
    this.db = db;
  }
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
  async findShared(): Promise<SharedSettingsRow | null> {
    try {
      return await this.db
        .prepare(
          "SELECT shared_revision, encrypted_values, synced_at FROM admin_shared_runtime_settings WHERE id=1",
        )
        .first<SharedSettingsRow>();
    } catch (error) {
      if (error instanceof Error && /no such table/i.test(error.message)) {
        return null;
      }
      throw error;
    }
  }
  async saveShared(sharedRevision: number, cipher: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db
      .prepare(
        `INSERT INTO admin_shared_runtime_settings(id,shared_revision,encrypted_values,synced_at)
         VALUES(1,?,?,?)
         ON CONFLICT(id) DO UPDATE SET shared_revision=excluded.shared_revision, encrypted_values=excluded.encrypted_values, synced_at=excluded.synced_at`,
      )
      .bind(sharedRevision, cipher, now)
      .run();
  }
}

/** Cluster-scoped settings repository backed by Core D1 (`admin_cluster_settings`). */
class D1ClusterSettingsMapper implements SettingsRepository {
  private readonly db: D1Binding;
  private readonly scope: ControlPlaneOwner;
  constructor(db: D1Binding, scope: ControlPlaneOwner) {
    this.db = db;
    this.scope = scope;
  }
  find() {
    return this.db
      .prepare(
        "SELECT revision, encrypted_values, updated_at, updated_by FROM admin_cluster_settings WHERE scope=?",
      )
      .bind(this.scope)
      .first<SettingsRow>();
  }
  async save(
    revision: number,
    cipher: string,
    operator: number,
    keys: string[],
  ) {
    const now = new Date().toISOString();
    const statement =
      revision === 0
        ? this.db
            .prepare(
              `INSERT INTO admin_cluster_settings(scope,revision,encrypted_values,updated_at,updated_by,changed_keys)
               VALUES(?,1,?,?,?,?) ON CONFLICT(scope) DO NOTHING RETURNING revision`,
            )
            .bind(this.scope, cipher, now, operator, JSON.stringify(keys))
        : this.db
            .prepare(
              `UPDATE admin_cluster_settings SET revision=revision+1, encrypted_values=?, updated_at=?, updated_by=?, changed_keys=?
               WHERE scope=? AND revision=? RETURNING revision`,
            )
            .bind(cipher, now, operator, JSON.stringify(keys), this.scope, revision);
    const rows = await statement.all<{ revision: number }>();
    return !!rows.results?.length;
  }
  async findShared(): Promise<SharedSettingsRow | null> {
    return null;
  }
  async saveShared(): Promise<void> {}
}

export class RuntimeSettingsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const encode = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const decode = (value: string) =>
  Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

function fieldsFor(owner: AnySettingsOwner): Field[] {
  if (owner === "shared" || owner === "gateway") {
    return CONTROL_PLANE_SETTINGS_FIELDS[owner];
  }
  return SETTINGS_FIELDS[owner];
}

function isRuntimeEnabled(env: RuntimeSettingsEnvironment): boolean {
  if (env.RUNTIME_SETTINGS_ENABLED === "true") return true;
  if (env.RUNTIME_SETTINGS_ENABLED !== undefined) return false;
  try {
    return decode(env.MASTER_ENCRYPTION_KEY ?? "").byteLength === 32;
  } catch {
    return false;
  }
}

async function resolveEncryptionKeyBase64(
  env: RuntimeSettingsEnvironment,
  owner: AnySettingsOwner,
): Promise<string | null> {
  if (env.RUNTIME_SETTINGS_ENCRYPTION_KEY !== undefined) {
    try {
      return decode(env.RUNTIME_SETTINGS_ENCRYPTION_KEY).byteLength === 32
        ? env.RUNTIME_SETTINGS_ENCRYPTION_KEY
        : null;
    } catch {
      return null;
    }
  }
  const derived = await deriveMasterSubkey(env.MASTER_ENCRYPTION_KEY, `runtime:${owner}:v1`);
  return derived ?? null;
}

function validateFieldValue(key: string, value: string, spec: Field): void {
  if (
    value.length > (spec.type === "json" ? 16000 : 8000) ||
    (spec.type !== "secret" &&
      spec.type !== "json" &&
      /[\u0000-\u001f\u007f]/.test(value))
  ) {
    throw new RuntimeSettingsError(400, "Invalid runtime settings value");
  }
  if (!value) return;
  if (spec.type === "boolean" && !["true", "false"].includes(value)) {
    throw new RuntimeSettingsError(400, "Invalid boolean setting");
  }
  if (
    spec.type === "integer" &&
    (!/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) < (spec.min ?? 0) ||
      Number(value) > (spec.max ?? 1e9))
  ) {
    throw new RuntimeSettingsError(400, "Runtime setting outside allowed range");
  }
  if (spec.type === "url") {
    try {
      const url = new URL(value);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.hash
      ) {
        throw new Error();
      }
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
  if (key === "ALIPAY_ENVIRONMENT" && !["production", "sandbox"].includes(value)) {
    throw new RuntimeSettingsError(400, "Invalid payment environment");
  }
  if (
    key === "WECHAT_MINIAPP_ENV_VERSION" &&
    !["release", "trial", "develop"].includes(value)
  ) {
    throw new RuntimeSettingsError(400, "Invalid miniapp environment");
  }
  if (
    key === "BLOG_HTML_PREVIEW_STORAGE_MODE" &&
    !["oss", "local-inline"].includes(value)
  ) {
    throw new RuntimeSettingsError(400, "Invalid preview storage mode");
  }
  if (key === "BLOG_HTML_PREVIEW_PAGE_URL_PATTERN" && !value.includes("%s")) {
    throw new RuntimeSettingsError(400, "Preview URL pattern must include %s");
  }
}

class RuntimeSettingsService {
  private readonly repository: SettingsRepository;
  private readonly owner: AnySettingsOwner;
  private readonly env: RuntimeSettingsEnvironment;
  constructor(
    repository: SettingsRepository,
    owner: AnySettingsOwner,
    env: RuntimeSettingsEnvironment,
  ) {
    this.repository = repository;
    this.owner = owner;
    this.env = env;
  }
  private async keyBytes(): Promise<Uint8Array | null> {
    const encoded = await resolveEncryptionKeyBase64(this.env, this.owner);
    if (!encoded) return null;
    try {
      const bytes = decode(encoded);
      return bytes.length === 32 ? bytes : null;
    } catch {
      return null;
    }
  }
  private async key() {
    const bytes = await this.keyBytes();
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
  private async decryptBlob(
    encryptedValues: string | null | undefined,
    aadLabel: string,
  ): Promise<Record<string, string>> {
    if (!encryptedValues) return {};
    const specs = fieldsFor(this.owner);
    try {
      const [version, iv, data, extra] = encryptedValues.split(".");
      if (version !== "v1" || extra) throw new Error();
      const plain = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: decode(iv).buffer as ArrayBuffer,
          additionalData: new TextEncoder().encode(aadLabel),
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
            !specs.some((f) => f.key === key) || typeof value !== "string",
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
  private async read(row: SettingsRow | null): Promise<Record<string, string>> {
    if (!row) return {};
    return this.decryptBlob(row.encrypted_values, `runtime:${this.owner}:v1`);
  }
  private async readShared(
    row: SharedSettingsRow | null,
  ): Promise<Record<string, string>> {
    if (!row) return {};
    return this.decryptBlob(
      row.encrypted_values,
      `runtime-shared:${this.owner}:v1`,
    );
  }
  async resolvedLayers(): Promise<{
    overrides: Record<string, string>;
    shared: Record<string, string>;
  }> {
    const [row, sharedRow] = await Promise.all([
      this.repository.find(),
      this.repository.findShared(),
    ]);
    const [overrides, shared] = await Promise.all([
      this.read(row),
      this.readShared(sharedRow),
    ]);
    return { overrides, shared };
  }
  async overrides() {
    return this.read(await this.repository.find());
  }
  async view() {
    const [row, sharedRow, ready] = await Promise.all([
      this.repository.find(),
      this.repository.findShared(),
      this.keyBytes(),
    ]);
    const [values, sharedValues] = await Promise.all([
      this.read(row),
      this.readShared(sharedRow),
    ]);
    const environment = this.env as unknown as Record<string, unknown>;
    const specs = fieldsFor(this.owner);
    return {
      owner: this.owner,
      enabled: isRuntimeEnabled(this.env),
      encryptionReady: !!ready,
      revision: row?.revision ?? 0,
      sharedRevision: sharedRow?.shared_revision ?? 0,
      sharedSyncedAt: sharedRow?.synced_at ?? null,
      updatedAt: row?.updated_at ?? null,
      updatedBy: row?.updated_by ?? null,
      fields: specs.map((f) => {
        const managed = Object.hasOwn(values, f.key);
        const inherited = !managed && Object.hasOwn(sharedValues, f.key);
        const value = managed
          ? values[f.key]
          : inherited
            ? sharedValues[f.key]
            : typeof environment[f.key] === "string"
              ? (environment[f.key] as string)
              : "";
        const source = managed ? "admin" : inherited ? "shared" : "environment";
        return {
          ...f,
          value: f.type === "secret" ? "" : value,
          ...(f.type === "secret" ? { maskedValue: maskSecret(value) } : {}),
          configured: !!value,
          source,
        };
      }),
    };
  }
  async save(input: Record<string, unknown>, operator: number) {
    if (!isRuntimeEnabled(this.env))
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
    const specs = fieldsFor(this.owner);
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
          typeof k !== "string" || !specs.some((f) => f.key === k),
      ) ||
      new Set(keys).size !== keys.length
    )
      throw new RuntimeSettingsError(400, "Invalid runtime settings fields");
    for (const [key, value] of Object.entries(changes)) {
      const spec = specs.find((f) => f.key === key)!;
      if (typeof value !== "string")
        throw new RuntimeSettingsError(400, "Invalid runtime settings value");
      validateFieldValue(key, value, spec);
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
    clearIsolateCache(this.env.DB);
    return this.view();
  }
  async applySharedPush(
    sharedRevision: number,
    incoming: Record<string, unknown>,
  ) {
    if (!isRuntimeEnabled(this.env))
      throw new RuntimeSettingsError(503, "Runtime settings are not enabled");
    if (!Number.isSafeInteger(sharedRevision) || sharedRevision < 0)
      throw new RuntimeSettingsError(400, "Invalid shared settings revision");
    const specs = fieldsFor(this.owner);
    const filtered: Record<string, string> = {};
    for (const [key, value] of Object.entries(incoming)) {
      const spec = specs.find((f) => f.key === key);
      if (!spec) continue;
      if (typeof value !== "string")
        throw new RuntimeSettingsError(400, "Invalid runtime settings value");
      validateFieldValue(key, value, spec);
      filtered[key] = value;
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode(
          `runtime-shared:${this.owner}:v1`,
        ),
      },
      await this.key(),
      new TextEncoder().encode(JSON.stringify(filtered)),
    );
    await this.repository.saveShared(
      sharedRevision,
      `v1.${encode(iv)}.${encode(new Uint8Array(cipher))}`,
    );
    clearIsolateCache(this.env.DB);
    return {
      synced: true,
      owner: this.owner,
      sharedRevision,
      appliedKeys: Object.keys(filtered),
    };
  }
}

const PURPOSE_KEYS_BY_OWNER: Partial<
  Record<SettingsOwner, ReadonlyArray<[string, string]>>
> = {
  core: [
    ["MODEL_PROVIDER_ENCRYPTION_KEY", "core:model-provider:v1"],
    ["WECHAT_CREDENTIAL_ENCRYPTION_KEY", "core:wechat-credential:v1"],
    ["AUTH_REFRESH_ENCRYPTION_KEY", "core:auth-refresh:v1"],
  ],
  agent: [
    ["AGENT_MCP_CREDENTIAL_ENCRYPTION_KEY", "agent:mcp-credential:v1"],
    ["AGENT_WEB_CREDENTIAL_ENCRYPTION_KEY", "agent:web-credential:v1"],
  ],
  payment: [
    ["PAYMENT_SETTINGS_ENCRYPTION_KEY", "payment:settings:v1"],
  ],
  "platform-integration": [
    ["PLATFORM_CREDENTIAL_ENCRYPTION_KEY", "platform:credential:v1"],
    ["MAIL_CREDENTIAL_ENCRYPTION_KEY", "platform:mail-credential:v1"],
  ],
};

const OUTGOING_SERVICE_TOKEN_TARGETS: ReadonlyArray<[string, string]> = [
  ["CORE_SERVICE_TOKEN", "core"],
  ["AGENT_SERVICE_TOKEN", "agent"],
  ["PAYMENT_SERVICE_TOKEN", "payment"],
  ["PLATFORM_INTEGRATION_SERVICE_TOKEN", "platform-integration"],
  ["CONTENT_AUTOMATION_SERVICE_TOKEN", "content-automation"],
  ["BLOGHTML_PREVIEW_SERVICE_TOKEN", "bloghtml-preview"],
];

/** Populates missing domain encryption keys and outgoing service tokens from MASTER_ENCRYPTION_KEY / CLUSTER_INTERNAL_SECRET without mutating env. */
export async function resolveBootstrapEnvironment<
  E extends RuntimeSettingsEnvironment,
>(env: E, owner: SettingsOwner): Promise<E> {
  const record = env as unknown as Record<string, unknown>;
  let cloned: Record<string, unknown> | null = null;
  const ensureClone = () => {
    if (!cloned) cloned = { ...record };
    return cloned;
  };

  if (env.MASTER_ENCRYPTION_KEY) {
    for (const [envKey, purpose] of PURPOSE_KEYS_BY_OWNER[owner] ?? []) {
      if (!record[envKey]) {
        const derived = await deriveMasterSubkey(env.MASTER_ENCRYPTION_KEY, purpose);
        if (derived) ensureClone()[envKey] = derived;
      }
    }
  }
  if (env.CLUSTER_INTERNAL_SECRET) {
    for (const [tokenKey, targetService] of OUTGOING_SERVICE_TOKEN_TARGETS) {
      if (targetService === owner) continue;
      if (!record[tokenKey]) {
        const signed = await resolveOutgoingServiceToken(
          undefined,
          env.CLUSTER_INTERNAL_SECRET,
          targetService,
        );
        if (signed) ensureClone()[tokenKey] = signed;
      }
    }
  }
  return (cloned ?? env) as E;
}

const service = (env: RuntimeSettingsEnvironment, owner: SettingsOwner) => {
  if (!env.DB)
    throw new RuntimeSettingsError(
      503,
      "Runtime settings database is unavailable",
    );
  return new RuntimeSettingsService(new D1SettingsMapper(env.DB), owner, env);
};

const clusterService = (
  env: RuntimeSettingsEnvironment,
  scope: ControlPlaneOwner,
) => {
  if (!env.DB)
    throw new RuntimeSettingsError(
      503,
      "Runtime settings database is unavailable",
    );
  return new RuntimeSettingsService(
    new D1ClusterSettingsMapper(env.DB, scope),
    scope,
    env,
  );
};

/** Uses a 30s per-isolate cache invalidated immediately on writes; never mutates the shared Worker env. */
export async function resolveRuntimeSettings<
  E extends RuntimeSettingsEnvironment,
>(env: E, owner: SettingsOwner): Promise<E> {
  const baseEnv = await resolveBootstrapEnvironment(env, owner);
  if (!isRuntimeEnabled(baseEnv)) return baseEnv;
  if (!baseEnv.DB)
    throw new RuntimeSettingsError(
      503,
      "Runtime settings database is unavailable",
    );

  const keyFingerprint = `${baseEnv.RUNTIME_SETTINGS_ENCRYPTION_KEY ?? ""}|${baseEnv.MASTER_ENCRYPTION_KEY ?? ""}|${owner}`;
  const now = Date.now();
  let dbMap = isolateSettingsCache.get(baseEnv.DB);
  const hit = dbMap?.get(keyFingerprint);
  if (hit && hit.expiresAt > now) {
    return Object.assign({ ...baseEnv }, hit.shared, hit.overrides) as E;
  }

  const layers = await service(baseEnv, owner).resolvedLayers();
  if (!dbMap) {
    dbMap = new Map();
    isolateSettingsCache.set(baseEnv.DB, dbMap);
  }
  dbMap.set(keyFingerprint, {
    expiresAt: now + ISOLATE_CACHE_TTL_MS,
    overrides: layers.overrides,
    shared: layers.shared,
  });
  return Object.assign({ ...baseEnv }, layers.shared, layers.overrides) as E;
}

async function readSettingsBody(request: Request): Promise<Record<string, unknown> | Response> {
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
  return input as Record<string, unknown>;
}

export async function handleRuntimeSettings(
  request: Request,
  env: RuntimeSettingsEnvironment,
  owner: SettingsOwner,
  authorize: () => Promise<number | Response> = async () =>
    projectedAdmin(request),
): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;

  if (pathname === "/internal/admin/shared-runtime-settings") {
    if (request.method !== "PUT") return apiError(405, "Method not allowed");
    const payload = await readSettingsBody(request);
    if (payload instanceof Response) return payload;
    const values = payload.values;
    if (
      typeof payload.revision !== "number" ||
      !values ||
      typeof values !== "object" ||
      Array.isArray(values)
    ) {
      return apiError(400, "Invalid runtime settings");
    }
    try {
      return adminSuccess(
        await service(env, owner).applySharedPush(
          payload.revision,
          values as Record<string, unknown>,
        ),
      );
    } catch (error) {
      return error instanceof RuntimeSettingsError
        ? apiError(error.status, error.message)
        : apiError(503, "Runtime settings are unavailable");
    }
  }

  if (pathname !== `/api/admin/runtime-settings/${owner}`) return null;
  const admin = await authorize();
  if (admin instanceof Response) return admin;
  try {
    const settings = service(env, owner);
    if (request.method === "GET") return adminSuccess(await settings.view());
    if (request.method !== "PUT") return apiError(405, "Method not allowed");
    const input = await readSettingsBody(request);
    if (input instanceof Response) return input;
    return adminSuccess(await settings.save(input, admin));
  } catch (error) {
    return error instanceof RuntimeSettingsError
      ? apiError(error.status, error.message)
      : apiError(503, "Runtime settings are unavailable");
  }
}

/** Handles Core-owned cluster scopes (`shared` and `gateway`) for both admin APIs and Gateway internal sync. */
export async function handleControlPlaneSettings(
  request: Request,
  env: RuntimeSettingsEnvironment,
  authorize: () => Promise<number | Response>,
): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;

  const internalMatch = pathname.match(
    /^\/internal\/admin\/cluster-settings\/(shared|gateway)$/,
  );
  if (internalMatch) {
    const scope = internalMatch[1] as ControlPlaneOwner;
    try {
      const settings = clusterService(env, scope);
      if (request.method === "GET") {
        if (!isRuntimeEnabled(env)) {
          return adminSuccess({
            scope,
            enabled: false,
            revision: 0,
            values: {},
          });
        }
        const [view, values] = await Promise.all([
          settings.view(),
          settings.overrides(),
        ]);
        return adminSuccess({
          scope,
          enabled: true,
          revision: view.revision,
          updatedAt: view.updatedAt,
          values,
        });
      }
      if (request.method === "PUT" && scope === "gateway") {
        const input = await readSettingsBody(request);
        if (input instanceof Response) return input;
        const operator =
          typeof input.operator === "number" && Number.isSafeInteger(input.operator)
            ? input.operator
            : 0;
        const { operator: _ignored, ...savePayload } = input;
        const saved = await settings.save(savePayload, operator);
        const values = await settings.overrides();
        return adminSuccess({ ...saved, rawValues: values });
      }
      return apiError(405, "Method not allowed");
    } catch (error) {
      return error instanceof RuntimeSettingsError
        ? apiError(error.status, error.message)
        : apiError(503, "Runtime settings are unavailable");
    }
  }

  const adminMatch = pathname.match(
    /^\/api\/admin\/runtime-settings\/(shared|gateway)$/,
  );
  if (!adminMatch) return null;
  const scope = adminMatch[1] as ControlPlaneOwner;
  const admin = await authorize();
  if (admin instanceof Response) return admin;
  try {
    const settings = clusterService(env, scope);
    if (request.method === "GET") return adminSuccess(await settings.view());
    if (request.method !== "PUT") return apiError(405, "Method not allowed");
    const input = await readSettingsBody(request);
    if (input instanceof Response) return input;
    const saved = await settings.save(input, admin);
    if (scope === "shared") {
      const sharedValues = await settings.overrides();
      if (isRuntimeEnabled(env)) {
        await service(env, "core").applySharedPush(saved.revision, sharedValues);
      }
      return adminSuccess({ ...saved, _fanoutValues: sharedValues });
    }
    return adminSuccess(saved);
  } catch (error) {
    return error instanceof RuntimeSettingsError
      ? apiError(error.status, error.message)
      : apiError(503, "Runtime settings are unavailable");
  }
}
