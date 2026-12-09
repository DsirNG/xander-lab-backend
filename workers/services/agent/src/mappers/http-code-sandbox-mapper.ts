import type {
  AgentCodeSandboxPort,
  CodeSandboxExecutionResult,
  CodeSandboxInfo,
  CodeSandboxInputFile,
  CodeSandboxInspectImage,
  CodeSandboxOutputFile,
} from "../interfaces/agent-code-sandbox.js";

const MAX_RESPONSE_BYTES = 36 * 1024 * 1024;
const MAX_SINGLE_OUTPUT_BYTES = 20 * 1024 * 1024;
const MAX_INSPECT_IMAGE_BYTES = 1024 * 1024;
const ALLOWED_INSPECT_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export class AgentCodeSandboxError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 502,
    readonly retryable = true,
  ) {
    super(message);
    this.name = "AgentCodeSandboxError";
  }
}

function encodeBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64(encoded: string, maxBytes: number): Uint8Array {
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    throw new AgentCodeSandboxError("SANDBOX_INVALID_OUTPUT", "代码沙箱返回结果无效", 502, false);
  }
  if (binary.length > maxBytes) {
    throw new AgentCodeSandboxError("SANDBOX_OUTPUT_TOO_LARGE", "代码沙箱输入或输出超出限制", 413, false);
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** Sends only owner-checked attachment bytes to the isolated Python sandbox over HTTPS. */
export class HttpCodeSandboxMapper implements AgentCodeSandboxPort {
  constructor(
    private readonly endpoint?: string,
    private readonly token?: string,
    private readonly transport: typeof fetch = fetch.bind(globalThis),
  ) {}

  get configured(): boolean {
    return Boolean(this.endpoint?.trim() && this.token?.trim());
  }

  async info(signal?: AbortSignal): Promise<CodeSandboxInfo> {
    const response = await this.request("/v1/sandbox/info", undefined, signal, 10_000);
    const raw = await this.readBounded(response, 16_384);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      throw new AgentCodeSandboxError("SANDBOX_INVALID_INFO", "代码沙箱返回结果无效", 502, true);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new AgentCodeSandboxError("SANDBOX_INVALID_INFO", "代码沙箱返回结果无效", 502, true);
    }
    const data = parsed as Record<string, unknown>;
    if (
      data.status !== "ok"
      || typeof data.python !== "string"
      || !Array.isArray(data.packages)
    ) {
      throw new AgentCodeSandboxError("SANDBOX_INVALID_INFO", "代码沙箱返回结果无效", 502, true);
    }
    const fonts = data.fonts && typeof data.fonts === "object" && !Array.isArray(data.fonts)
      ? (data.fonts as Record<string, unknown>)
      : {};
    return {
      status: "ok",
      python: data.python.slice(0, 40),
      isolation: typeof data.isolation === "string" ? data.isolation.slice(0, 40) : "unknown",
      packages: data.packages.filter((item): item is string => typeof item === "string").slice(0, 30),
      fonts: {
        serif: Boolean(fonts.serif),
        sans: Boolean(fonts.sans),
      },
    };
  }

  async execute(
    input: { code: string; inputs?: CodeSandboxInputFile[]; timeoutSec?: number },
    signal?: AbortSignal,
  ): Promise<CodeSandboxExecutionResult> {
    const inputs = (input.inputs ?? []).map((item) => ({
      name: item.name,
      contentBase64: encodeBase64(item.bytes),
    }));
    const timeoutSec = typeof input.timeoutSec === "number" && Number.isFinite(input.timeoutSec)
      ? Math.min(60, Math.max(1, input.timeoutSec))
      : 25;
    const body = JSON.stringify({
      code: input.code,
      inputs,
      timeoutSec,
    });
    const response = await this.request("/v1/sandbox/execute", body, signal, Math.round((timeoutSec + 15) * 1000));
    const raw = await this.readBounded(response, MAX_RESPONSE_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      throw new AgentCodeSandboxError("SANDBOX_INVALID_RESPONSE", "代码沙箱返回结果无效", 502, true);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new AgentCodeSandboxError("SANDBOX_INVALID_RESPONSE", "代码沙箱返回结果无效", 502, true);
    }
    const data = parsed as Record<string, unknown>;
    if (typeof data.exitCode !== "number" || typeof data.stdout !== "string" || typeof data.stderr !== "string") {
      throw new AgentCodeSandboxError("SANDBOX_INVALID_RESPONSE", "代码沙箱返回结果无效", 502, true);
    }

    const inspectImages: CodeSandboxInspectImage[] = [];
    if (Array.isArray(data.inspectImages)) {
      for (const rawImg of data.inspectImages.slice(0, 4)) {
        if (!rawImg || typeof rawImg !== "object" || Array.isArray(rawImg)) continue;
        const img = rawImg as Record<string, unknown>;
        const contentType = typeof img.contentType === "string" ? img.contentType.toLowerCase().trim() : "";
        const contentBase64 = typeof img.contentBase64 === "string" ? img.contentBase64.trim() : "";
        if (!ALLOWED_INSPECT_TYPES.has(contentType) || !contentBase64) continue;
        const decoded = decodeBase64(contentBase64, MAX_INSPECT_IMAGE_BYTES);
        if (decoded.byteLength === 0) continue;
        inspectImages.push({
          name: typeof img.name === "string" && img.name.trim() ? img.name.trim().slice(0, 120) : "inspect.png",
          contentType,
          size: decoded.byteLength,
          ...(typeof img.width === "number" && Number.isFinite(img.width) ? { width: img.width } : {}),
          ...(typeof img.height === "number" && Number.isFinite(img.height) ? { height: img.height } : {}),
          dataUrl: `data:${contentType};base64,${encodeBase64(decoded)}`,
        });
      }
    }

    const outputFiles: CodeSandboxOutputFile[] = [];
    if (Array.isArray(data.outputFiles)) {
      for (const rawFile of data.outputFiles.slice(0, 8)) {
        if (!rawFile || typeof rawFile !== "object" || Array.isArray(rawFile)) continue;
        const file = rawFile as Record<string, unknown>;
        const name = typeof file.name === "string" ? file.name.trim().slice(0, 120) : "";
        const contentType = typeof file.contentType === "string" && file.contentType.trim()
          ? file.contentType.trim().slice(0, 120)
          : "application/octet-stream";
        const contentBase64 = typeof file.contentBase64 === "string" ? file.contentBase64.trim() : "";
        if (!name || !contentBase64) continue;
        const bytes = decodeBase64(contentBase64, MAX_SINGLE_OUTPUT_BYTES);
        if (bytes.byteLength === 0) continue;
        outputFiles.push({
          name,
          contentType,
          size: bytes.byteLength,
          bytes,
        });
      }
    }

    return {
      exitCode: data.exitCode,
      timedOut: Boolean(data.timedOut),
      durationMs: typeof data.durationMs === "number" && Number.isFinite(data.durationMs) ? Math.max(0, data.durationMs) : 0,
      mountedInputs: Array.isArray(data.mountedInputs)
        ? data.mountedInputs.filter((item): item is string => typeof item === "string").slice(0, 5)
        : [],
      stdout: data.stdout.slice(0, 32_000),
      stderr: data.stderr.slice(0, 32_000),
      inspectImages,
      outputFiles,
    };
  }

  private async request(
    path: string,
    body: string | undefined,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<Response> {
    signal?.throwIfAborted();
    if (!this.endpoint || !this.token) {
      throw new AgentCodeSandboxError("SANDBOX_UNCONFIGURED", "代码沙箱服务尚未配置", 503, false);
    }
    let url: URL;
    try {
      url = new URL(this.endpoint);
      const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      if ((url.protocol !== "https:" && !isLocal) || url.username || url.password || url.search || url.hash
        || (url.pathname !== "/" && url.pathname !== "")) {
        throw new Error("Invalid endpoint");
      }
      url.pathname = path;
    } catch {
      throw new AgentCodeSandboxError("SANDBOX_UNCONFIGURED", "代码沙箱服务尚未配置", 503, false);
    }

    const requestSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await this.transport(url, {
        method: body === undefined ? "GET" : "POST",
        redirect: "manual",
        signal: requestSignal,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body,
      });
    } catch (error) {
      signal?.throwIfAborted();
      console.error("agent.code-sandbox.request-failed", {
        path,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      throw new AgentCodeSandboxError("SANDBOX_UNAVAILABLE", "代码沙箱暂不可用，请稍后重试", 503, true);
    }

    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) {
        throw new AgentCodeSandboxError("SANDBOX_BUSY", "代码沙箱服务繁忙，请稍后重试", 429, true);
      }
      if (response.status === 413 || response.status === 422 || response.status === 400) {
        throw new AgentCodeSandboxError("SANDBOX_INVALID_INPUT", "代码沙箱输入或输出超出限制", response.status === 413 ? 413 : 422, false);
      }
      throw new AgentCodeSandboxError("SANDBOX_UNAVAILABLE", "代码沙箱暂不可用，请稍后重试", 503, true);
    }
    return response;
  }

  private async readBounded(response: Response, limit: number): Promise<Uint8Array> {
    if (Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel().catch(() => {});
      throw new AgentCodeSandboxError("SANDBOX_OUTPUT_TOO_LARGE", "代码沙箱输入或输出超出限制", 413, false);
    }
    const reader = response.body!.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > limit) {
          await reader.cancel().catch(() => {});
          throw new AgentCodeSandboxError("SANDBOX_OUTPUT_TOO_LARGE", "代码沙箱输入或输出超出限制", 413, false);
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof AgentCodeSandboxError) throw error;
      throw new AgentCodeSandboxError("SANDBOX_UNAVAILABLE", "代码沙箱暂不可用，请稍后重试", 503, true);
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }
}
