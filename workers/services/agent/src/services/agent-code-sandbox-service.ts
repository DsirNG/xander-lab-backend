import type { AgentAttachmentReference } from "../interfaces/agent-attachment.js";
import type { AgentCodeSandboxPort, CodeSandboxInspectImage } from "../interfaces/agent-code-sandbox.js";
import { AgentCodeSandboxError } from "../mappers/http-code-sandbox-mapper.js";
import { AgentAttachmentError, type AgentAttachmentService } from "./agent-attachment-service.js";

const MAX_CODE_CHARS = 60_000;
const MAX_INPUT_ATTACHMENTS = 5;

export interface SandboxArtifactFileEntry {
  path: string;
  content: string;
  language: string;
  contentType: string;
  url: string;
  size: number;
  attachmentId: number;
}

export interface SandboxExecutionOutcome {
  ok: boolean;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  mountedInputs: string[];
  stdout: string;
  stderr: string;
  inspectedImageCount: number;
  inspectedImages: Array<{
    name: string;
    contentType: string;
    size: number;
    width?: number;
    height?: number;
  }>;
  inspectAttachments: Array<AgentAttachmentReference & { dataUrl: string }>;
  deliveredFiles: Array<{
    name: string;
    contentType: string;
    size: number;
    attachmentId: number;
    url: string;
  }>;
  artifact?: {
    id: string;
    kind: "document";
    name: string;
    summary?: string;
    entry: string;
    files: SandboxArtifactFileEntry[];
  };
  hint: string;
}

/** Coordinates owner-verified attachment mounting, isolated Python execution, and OSS file delivery. */
export class AgentCodeSandboxService {
  constructor(
    private readonly attachments: AgentAttachmentService,
    private readonly sandbox: AgentCodeSandboxPort,
  ) {}

  get configured(): boolean {
    return this.sandbox.configured;
  }

  async execute(
    userId: number,
    conversationId: number,
    runVersion: number,
    invocationId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<SandboxExecutionOutcome> {
    signal?.throwIfAborted();
    if (!this.sandbox.configured) {
      throw new AgentCodeSandboxError("SANDBOX_UNCONFIGURED", "代码沙箱服务尚未配置", 503, false);
    }

    const code = typeof args.code === "string" ? args.code : "";
    if (!code.trim() || code.length > MAX_CODE_CHARS) {
      throw new AgentCodeSandboxError("INVALID_SANDBOX_CODE", "请提供非空且长度合法的 Python 代码", 400, false);
    }

    const rawIds = Array.isArray(args.attachmentIds) ? args.attachmentIds : [];
    if (rawIds.length > MAX_INPUT_ATTACHMENTS) {
      throw new AgentCodeSandboxError("TOO_MANY_ATTACHMENTS", "单次最多挂载 5 个附件", 400, false);
    }
    const attachmentIds: number[] = [];
    for (const value of rawIds) {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
        throw new AgentCodeSandboxError("INVALID_ATTACHMENT_ID", "请传入会话上下文中真实有效的 attachmentId", 400, false);
      }
      if (!attachmentIds.includes(value)) attachmentIds.push(value);
    }

    const inputs = [];
    for (const id of attachmentIds) {
      signal?.throwIfAborted();
      try {
        const owned = await this.attachments.readOwnedBytes(userId, id, signal);
        inputs.push({ name: owned.name, bytes: owned.bytes });
      } catch (error) {
        if (error instanceof AgentAttachmentError) {
          throw new AgentCodeSandboxError(
            "ATTACHMENT_READ_FAILED",
            error.message,
            error.status,
            error.status >= 500,
          );
        }
        throw error;
      }
    }

    const timeoutSec = typeof args.timeoutSec === "number" && Number.isFinite(args.timeoutSec)
      ? Math.min(60, Math.max(2, args.timeoutSec))
      : 25;

    const executed = await this.sandbox.execute({ code, inputs, timeoutSec }, signal);
    signal?.throwIfAborted();

    const inspectAttachments = executed.inspectImages.map((img: CodeSandboxInspectImage, index: number) => ({
      id: -(index + 1),
      name: img.name,
      url: img.dataUrl,
      dataUrl: img.dataUrl,
      contentType: img.contentType,
      size: img.size,
    }));

    const deliveredFiles: SandboxExecutionOutcome["deliveredFiles"] = [];
    const artifactFiles: SandboxArtifactFileEntry[] = [];
    for (const outFile of executed.outputFiles) {
      signal?.throwIfAborted();
      const uploaded = await this.attachments.upload(
        userId,
        {
          name: outFile.name,
          type: outFile.contentType,
          size: outFile.bytes.byteLength,
          bytes: outFile.bytes,
        },
        signal,
      );
      deliveredFiles.push({
        name: uploaded.name,
        contentType: uploaded.contentType,
        size: uploaded.size,
        attachmentId: uploaded.id,
        url: uploaded.url,
      });
      artifactFiles.push({
        path: uploaded.name,
        content: "",
        language: "",
        contentType: uploaded.contentType,
        url: uploaded.url,
        size: uploaded.size,
        attachmentId: uploaded.id,
      });
    }

    const title = typeof args.artifactTitle === "string" && args.artifactTitle.trim()
      ? args.artifactTitle.trim().slice(0, 60)
      : (artifactFiles[0]?.path ?? "处理结果");
    const summary = typeof args.artifactSummary === "string" && args.artifactSummary.trim()
      ? args.artifactSummary.trim().slice(0, 240)
      : undefined;

    const artifact = artifactFiles.length > 0
      ? {
        id: `sandbox-${conversationId}-${runVersion}-${invocationId}`,
        kind: "document" as const,
        name: title,
        ...(summary ? { summary } : {}),
        entry: artifactFiles[0].path,
        files: artifactFiles,
      }
      : undefined;

    const ok = executed.exitCode === 0 && !executed.timedOut;
    let hint: string;
    if (executed.timedOut) {
      hint = "脚本执行超时，请优化处理范围或分页处理后重试。";
    } else if (!ok) {
      hint = "脚本退出码非 0，请根据 stderr 报错修正 Python 代码后重新调用 run_python。";
    } else if (inspectAttachments.length > 0 && artifactFiles.length === 0) {
      hint = "已向你的视觉上下文注入 SANDBOX_INSPECT_DIR 中的预览图，请仔细观察坐标、字号、底色与排版，继续下一步处理并输出最终文件到 SANDBOX_OUTPUT_DIR。";
    } else if (inspectAttachments.length > 0 && artifactFiles.length > 0) {
      hint = "文件已作为交付卡生成，且预览图已附带到你的视觉上下文：请肉眼核验预览图效果（文字对齐、底色融合、印章/签名保留情况）。若发现瑕疵可再次调用 run_python 修正并重新输出；若效果无误则直接简要告知用户已完成。";
    } else if (artifactFiles.length > 0) {
      hint = "SANDBOX_OUTPUT_DIR 中的文件已作为下载交付卡发给用户；请直接简要总结处理结果，无需重复贴出卡片链接。";
    } else {
      hint = "脚本执行完成（未写入 SANDBOX_OUTPUT_DIR 文件）。如需向用户交付文件，请把结果写入 os.environ['SANDBOX_OUTPUT_DIR']。";
    }

    return {
      ok,
      exitCode: executed.exitCode,
      timedOut: executed.timedOut,
      durationMs: executed.durationMs,
      mountedInputs: executed.mountedInputs,
      stdout: executed.stdout,
      stderr: executed.stderr,
      inspectedImageCount: executed.inspectImages.length,
      inspectedImages: executed.inspectImages.map((img) => ({
        name: img.name,
        contentType: img.contentType,
        size: img.size,
        ...(img.width !== undefined ? { width: img.width } : {}),
        ...(img.height !== undefined ? { height: img.height } : {}),
      })),
      inspectAttachments,
      deliveredFiles,
      ...(artifact ? { artifact } : {}),
      hint,
    };
  }
}
