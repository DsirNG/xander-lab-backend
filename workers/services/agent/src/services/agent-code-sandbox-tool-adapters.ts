import { AgentCodeSandboxError } from "../mappers/http-code-sandbox-mapper.js";
import type { AgentCodeSandboxService, SandboxExecutionOutcome } from "./agent-code-sandbox-service.js";
import type { AgentToolDefinition } from "./agent-tool-registry.js";
import type { AgentTool, AgentToolContext } from "./agent-tool-runtime.js";

export const CODE_SANDBOX_TOOLS: AgentToolDefinition[] = [
  {
    name: "run_python",
    description:
      "在隔离无网的 Python 代码沙箱中运行脚本，用于精准编辑已有 PDF（含扫描图片 PDF 局部改字并完整保留原排版、红章与签名、PDF 合并/拆分/提取/批注）、精细修改 Word/Excel 表格、局部裁剪/合成图片、数据计算与 matplotlib 绘图。"
      + "传入会话中真实存在的 attachmentIds（最多 5 个），原文件只读挂载于环境变量 SANDBOX_INPUT_DIR 目录；"
      + "需要你自己肉眼查看定位或自检效果的中间裁剪图/渲染预览图（.png/.jpg/.webp，最多 4 张）写入环境变量 SANDBOX_INSPECT_DIR 目录，系统会在下一步把这些图片注入你的视觉上下文，不会打扰用户；"
      + "需要正式交付给用户下载的成品文件（如 .pdf/.docx/.xlsx/.png/.csv 等）写入环境变量 SANDBOX_OUTPUT_DIR 目录，系统会自动上传并向用户发出文件下载交付卡。"
      + "沙箱预装了 pymupdf (import fitz)、Pillow (PIL)、python-docx、openpyxl、matplotlib、reportlab、numpy、scipy，环境变量 SANDBOX_FONT_SERIF（宋体/衬线中文字体）与 SANDBOX_FONT_SANS（黑体/无衬线中文字体）指向可用中文字体路径。",
    parameters: {
      type: "object",
      properties: {
        code: {
          type: "string",
          minLength: 1,
          maxLength: 60_000,
          description: "完整可独立运行的 Python 3 脚本（每次调用都是全新干净沙箱，不共享上一次调用的内存变量或临时文件）",
        },
        attachmentIds: {
          type: "array",
          maxItems: 5,
          items: { type: "integer", minimum: 1 },
          description: "可选，需要挂载进 SANDBOX_INPUT_DIR 的当前会话真实 attachmentId 列表；绝不猜测 ID",
        },
        purpose: {
          type: "string",
          maxLength: 120,
          description: "简短说明本次运行目的，例如“渲染并裁剪签订日期区域确认坐标”或“局部替换日期为09月30日并导出PDF”",
        },
        artifactTitle: {
          type: "string",
          maxLength: 60,
          description: "当脚本向 SANDBOX_OUTPUT_DIR 写入正式交付文件时，交付卡显示的标题，例如“合同_签订日期2026年9月30日.pdf”",
        },
        artifactSummary: {
          type: "string",
          maxLength: 240,
          description: "可选，文件交付卡的简短说明",
        },
        timeoutSec: {
          type: "number",
          minimum: 2,
          maximum: 60,
          description: "可选，执行超时秒数，默认 25",
        },
      },
      required: ["code"],
      additionalProperties: false,
    },
  },
];

export const CODE_SANDBOX_INSTRUCTION =
  " When `run_python` is available and the user asks to edit an existing PDF (especially a scanned image PDF where original layout, stamps/seals, and handwritten signatures must be preserved), patch a Word/Excel file in place, crop/annotate images, or run exact data transformations, NEVER claim you cannot modify scanned PDFs or offer a plain re-typeset copy without stamps. Call `run_python` directly without writing a long pre-tool summary of planned edits (avoid repeating the same explanation before and after tool execution). Follow this visual verification workflow: "
  + "(1) Inspect first: each `run_python` call is stateless—first inspect `page.rect` via `fitz` (`pymupdf`). Scanned PDFs (such as CamScanner) often store raw camera pixel dimensions as PDF points (e.g. 2700×3600 pt instead of A4 595×842 pt), so NEVER blindly call `page.get_pixmap(dpi=200)` or `dpi=300` on a full page (which causes OOM `-9`). Instead, scale full-page thumbnails with `zoom = min(2.0, 1600 / max(page.rect.width, page.rect.height))` (`fitz.Matrix(zoom, zoom)`), and render high-detail close-ups using `clip=fitz.Rect(x0, y0, x1, y1)` so the cropped pixmap stays under ~1800 px wide. Save the cropped region into `os.environ['SANDBOX_INSPECT_DIR']` ONLY (do NOT write to `SANDBOX_OUTPUT_DIR` yet) to visually verify exact coordinates, paper background tint, CJK font style (`os.environ['SANDBOX_FONT_SERIF']` vs `os.environ['SANDBOX_FONT_SANS']`), and character spacing. "
  + "(2) Edit & self-verify: in the next `run_python` call, pass the original `attachmentIds` again, sample local surrounding paper pixels (preserve natural scan paper tint rather than harsh `#FFFFFF` when non-white), cover only the exact target glyphs without touching table borders/stamps/signatures, draw the replacement text with matching font size/color/alignment, save BOTH a close-up `clip` crop + bounded full-page thumbnail to `SANDBOX_INSPECT_DIR` AND write the final PDF to `SANDBOX_OUTPUT_DIR`. If your visual check reveals misalignment or border clipping, run `run_python` once more to refine before giving your concise final summary.";

type SandboxEventSink = (event: string, data: Record<string, unknown>) => Promise<void>;

/** Adapts run_python with durable tool lifecycle events, artifact promotion, and ephemeral visual feedback hooks. */
export function createCodeSandboxTools(
  sandboxService: AgentCodeSandboxService,
  userId: number,
  conversationId: number,
  runVersion: number,
  emit: SandboxEventSink,
  onOutcome: (outcome: SandboxExecutionOutcome) => Promise<void>,
): Map<string, AgentTool> {
  return new Map(CODE_SANDBOX_TOOLS.map((definition) => [definition.name, {
    definition: () => ({ ...definition, readOnly: false }),
    async execute(context: AgentToolContext, args: Record<string, unknown>) {
      const identity = { tool: definition.name, invocationId: context.invocationId };
      const startedAt = new Date().toISOString();
      await emit("tool_start", {
        ...identity,
        phase: "start",
        startedAt,
        args: {
          ...(typeof args.purpose === "string" && args.purpose.trim() ? { purpose: args.purpose.trim().slice(0, 120) } : {}),
          ...(Array.isArray(args.attachmentIds) ? { attachmentIds: args.attachmentIds.slice(0, 5) } : {}),
        },
      });
      try {
        const outcome = await sandboxService.execute(
          userId,
          conversationId,
          runVersion,
          context.invocationId,
          args,
          context.signal,
        );
        context.signal.throwIfAborted();
        const durableResult = {
          ok: outcome.ok,
          exitCode: outcome.exitCode,
          timedOut: outcome.timedOut,
          durationMs: outcome.durationMs,
          mountedInputs: outcome.mountedInputs,
          stdout: outcome.stdout,
          stderr: outcome.stderr,
          inspectedImageCount: outcome.inspectedImageCount,
          inspectedImages: outcome.inspectedImages,
          deliveredFiles: outcome.deliveredFiles,
          ...(outcome.artifact ? { fileCount: outcome.artifact.files.length, artifact: outcome.artifact } : {}),
          hint: outcome.hint,
        };
        await emit("tool_result", { ...identity, result: durableResult });
        await onOutcome(outcome);
        return {
          ok: true,
          data: durableResult,
          answer: outcome.artifact
            ? `已通过 Python 沙箱完成处理并生成 ${outcome.artifact.files.length} 个文件。`
            : "已完成 Python 沙箱执行。",
        };
      } catch (error) {
        const cancelled = context.signal.aborted;
        const failure = error instanceof AgentCodeSandboxError
          ? error
          : new AgentCodeSandboxError("SANDBOX_EXECUTION_FAILED", "代码沙箱暂不可用，请稍后重试", 502, true);
        await emit("tool_error", {
          ...identity,
          error: cancelled ? "已停止代码沙箱执行" : failure.message,
          errorCode: cancelled ? "SANDBOX_CANCELLED" : failure.code,
        });
        if (cancelled) context.signal.throwIfAborted();
        const failedData = {
          ok: false,
          error: failure.message,
          errorCode: failure.code,
          hint: "沙箱调用失败：请检查 attachmentIds 是否来自当前会话真实附件、代码长度是否超限，或换用其他方式处理。",
        };
        await emit("tool_result", { ...identity, result: failedData });
        return {
          ok: false,
          retryable: failure.retryable,
          errorCode: failure.code,
          data: failedData,
        };
      }
    },
  } satisfies AgentTool]));
}
