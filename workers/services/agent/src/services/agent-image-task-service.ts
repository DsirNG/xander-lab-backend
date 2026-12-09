import type { AgentImageTask, AgentImageTaskStorage } from "../interfaces/agent-image-task.js";
import type { AgentTurnRepository } from "../interfaces/agent-run-repository.js";
import { AgentImageError, imageBatchItemArgs, type AgentImageService } from "./agent-image-service.js";

interface BatchImage {
  index: number;
  status: "completed" | "failed";
  result?: Record<string, unknown>;
  error?: string;
  details?: Record<string, unknown>;
}

interface StoredTask extends AgentImageTask {
  started: boolean;
  done: boolean;
  requestedCount: number;
  nextIndex: number;
  images: BatchImage[];
  startedAt: number;
}

const INTERRUPTED = "图片生成任务已中断，请重试。";
// Wakes the Durable Object only if its isolate was evicted mid-provider request so an orphaned call fails explicitly.
const CRASH_RECOVERY_ALARM_MS = 10 * 60_000;

/** Durable execution advances one image per alarm so each result survives worker restarts without fake timeout completion. */
export class AgentImageTaskService {
  constructor(
    private readonly storage: AgentImageTaskStorage,
    private readonly repository: AgentTurnRepository,
    private readonly images: AgentImageService,
  ) {}

  async start(task: AgentImageTask): Promise<void> {
    const existing = await this.storage.get<StoredTask>("task");
    if (existing?.done) return;
    if (!existing) {
      const requestedCount = this.images.batchCount(task.args);
      await this.storage.put("task", {
        ...task, started: false, done: false, requestedCount, nextIndex: 0, images: [],
        startedAt: Date.now(),
      } satisfies StoredTask);
    }
    if (!existing?.started) await this.storage.setAlarm(Date.now() + 1);
  }

  async alarm(): Promise<void> {
    const task = await this.storage.get<StoredTask>("task");
    if (!task || task.done) return;
    const { userId, conversationId, runVersion } = task;
    const invocationId = task.invocationId || `image-${conversationId}-${runVersion}`;
    const argumentsJson = JSON.stringify(task.args ?? {});
    const conversation = await this.repository.findOwnedConversation(userId, conversationId);
    if (!conversation || conversation.runVersion !== runVersion || conversation.status !== "running") {
      await this.finish(task);
      return;
    }
    const append = (type: string, data: unknown) => this.repository.appendEvent(conversationId, runVersion, type, data);
    if (task.started) {
      await this.settleInvocation({
        conversationId, runVersion, invocationId, toolName: "image_generate", argumentsJson,
        status: "FAILED", errorMessage: INTERRUPTED,
      });
      if (task.deferTurnCompletion && task.allowRecoverableFailure) {
        await append("tool_error", { tool: "image_generate", invocationId, error: INTERRUPTED });
        await append("tool_result", {
          tool: "image_generate",
          invocationId,
          result: { ok: false, recoverable: true, errorCode: "IMAGE_TOOL_ERROR", error: INTERRUPTED },
        });
        await this.finish(task);
        return;
      }
      await this.repository.failTurn(userId, conversationId, runVersion, INTERRUPTED);
      await this.finish(task);
      return;
    }

    const index = task.nextIndex;
    const requestedCount = task.requestedCount;
    const startedAt = new Date().toISOString();
    const ensureActive = async () => {
      if (await this.repository.isCancellationRequested(userId, conversationId, runVersion)) {
        throw new DOMException("The operation was aborted", "AbortError");
      }
    };
    await this.storage.put("task", { ...task, started: true });
    await this.storage.setAlarm(Date.now() + CRASH_RECOVERY_ALARM_MS);

    let progressQueue = Promise.resolve();
    const progress = (percent: number, stage: string) => {
      progressQueue = progressQueue.then(async () => {
        await append("tool_progress", { tool: "image_generate", invocationId, outputType: "image",
          progress: percent, estimated: percent < 100, stage, startedAt,
          requestedCount, currentIndex: index + 1, completedCount: task.images.filter(image => image.status === "completed").length });
      });
      return progressQueue;
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      if (conversation.cancelRequested) throw new AgentImageError(409, "图片生成已停止。");
      if (index === 0) {
        await this.startInvocation({ conversationId, runVersion, invocationId, argumentsJson, startedAt });
        await append("tool_start", { tool: "image_generate", invocationId, phase: "start", startedAt,
          outputType: "image", requestedCount, request: task.args });
      }
      await progress(Math.floor(index / requestedCount * 100), "generating");
      const imageStarted = Date.now();
      timer = setInterval(() => {
        const local = Math.min(0.9, 0.85 * (1 - Math.exp(-(Date.now() - imageStarted) / 35_000)));
        void progress(Math.floor((index + local) / requestedCount * 100), "generating").catch(() => { clearInterval(timer); });
      }, 2_000);

      let item: BatchImage;
      try {
        const result = await this.images.generateOne(userId, conversationId, runVersion,
          imageBatchItemArgs(task.args, index, requestedCount), undefined, ensureActive);
        item = { index, status: "completed", result };
      } catch (error) {
        if (await this.repository.isCancellationRequested(userId, conversationId, runVersion)) {
          await this.settleInvocation({
            conversationId, runVersion, invocationId, toolName: "image_generate", argumentsJson,
            status: "CANCELLED", errorMessage: "用户停止了图片生成任务",
          });
          await this.finish(task);
          return;
        }
        item = {
          index,
          status: "failed",
          error: error instanceof AgentImageError ? error.message : "图片生成失败",
          ...(error instanceof AgentImageError && error.details ? { details: error.details } : {}),
        };
      }
      clearInterval(timer);
      await progressQueue.catch(() => {});
      await ensureActive();
      const images = [...task.images, item];
      const nextIndex = index + 1;
      const updated: StoredTask = { ...task, started: false, nextIndex, images };
      await progress(Math.floor(nextIndex / requestedCount * 100), nextIndex === requestedCount ? "completed" : "generating");
      await progressQueue;

      if (nextIndex < requestedCount) {
        await this.storage.put("task", updated);
        await this.storage.setAlarm(Date.now() + 1);
        return;
      }

      const successful = images.filter((image): image is BatchImage & { result: Record<string, unknown> } =>
        image.status === "completed" && Boolean(image.result));
      if (!successful.length) {
        const message = images.find(image => image.error)?.error || "本批图片均未能生成，请检查模型配置后重试";
        const failureResult = requestedCount === 1
          ? images[0]?.details
          : images.some(image => image.details)
            ? {
                images: images.map(image => ({
                  index: image.index,
                  status: image.status,
                  error: image.error || "图片生成失败",
                  ...(image.details ?? {}),
                })),
              }
            : undefined;
        await append("tool_error", {
          tool: "image_generate",
          invocationId,
          error: message,
          ...(failureResult ? { result: failureResult } : {}),
        });
        await this.settleInvocation({
          conversationId, runVersion, invocationId, toolName: "image_generate", argumentsJson,
          status: "FAILED", errorMessage: message,
          resultJson: failureResult ? JSON.stringify(failureResult) : null,
        });
        if (task.deferTurnCompletion && task.allowRecoverableFailure) {
          await append("tool_result", {
            tool: "image_generate",
            invocationId,
            result: {
              ok: false,
              recoverable: true,
              errorCode: "IMAGE_TOOL_ERROR",
              error: message,
              ...(failureResult ?? {}),
            },
          });
          await this.finish(updated);
          return;
        }
        await this.repository.failTurn(userId, conversationId, runVersion, message);
        await this.finish(updated);
        return;
      }

      const result = requestedCount === 1
        ? successful[0].result
        : { ok: true, requestedCount, completedCount: successful.length, failedCount: requestedCount - successful.length,
          images: images.map(image => image.status === "completed"
            ? { index: image.index, status: image.status, ...image.result }
            : { index: image.index, status: image.status, error: image.error || "图片生成失败" }) };
      await append("tool_result", { tool: "image_generate", invocationId, result });
      await this.settleInvocation({
        conversationId, runVersion, invocationId, toolName: "image_generate", argumentsJson,
        status: "SUCCEEDED", resultJson: JSON.stringify(result),
      });
      if (task.deferTurnCompletion) {
        await this.finish(updated);
        return;
      }
      const answer = successful.map(({ result: image }) =>
        `![${String(image.title || "AI 生成图片")}](${String(image.url)})`).join("\n\n");
      await this.repository.finishTurn(userId, conversationId, runVersion, answer);
      await this.finish(updated);
    } catch (error) {
      clearInterval(timer);
      await progressQueue.catch(() => {});
      if (await this.repository.isCancellationRequested(userId, conversationId, runVersion)) {
        await this.settleInvocation({
          conversationId, runVersion, invocationId, toolName: "image_generate", argumentsJson,
          status: "CANCELLED", errorMessage: "用户停止了图片生成任务",
        });
        await this.finish(task);
        return;
      }
      const message = error instanceof AgentImageError ? error.message : "图片生成失败，请重试。";
      await append("tool_error", { tool: "image_generate", invocationId, error: message });
      await this.settleInvocation({
        conversationId, runVersion, invocationId, toolName: "image_generate", argumentsJson,
        status: "FAILED", errorMessage: message,
      });
      if (task.deferTurnCompletion && task.allowRecoverableFailure) {
        await append("tool_result", {
          tool: "image_generate",
          invocationId,
          result: { ok: false, recoverable: true, errorCode: "IMAGE_TOOL_ERROR", error: message },
        });
        await this.finish(task);
        return;
      }
      await this.repository.failTurn(userId, conversationId, runVersion, message);
      await this.finish(task);
    } finally {
      clearInterval(timer);
    }
  }

  private async startInvocation(input: {
    conversationId: number;
    runVersion: number;
    invocationId: string;
    argumentsJson: string;
    startedAt: string;
  }): Promise<void> {
    try {
      await this.repository.startToolInvocation?.({
        conversationId: input.conversationId,
        runVersion: input.runVersion,
        invocationId: input.invocationId,
        toolName: "image_generate",
        argumentsJson: input.argumentsJson,
        startedAt: input.startedAt,
      });
    } catch {
      // Journal persistence is best-effort on lightweight test fakes without invocation tables.
    }
  }

  private async settleInvocation(input: {
    conversationId: number;
    runVersion: number;
    invocationId: string;
    toolName: string;
    argumentsJson: string;
    status: "SUCCEEDED" | "FAILED" | "CANCELLED";
    resultJson?: string | null;
    errorMessage?: string | null;
  }): Promise<void> {
    try {
      await this.repository.finishToolInvocation?.(input);
    } catch {
      // Journal persistence is best-effort on lightweight test fakes without invocation tables.
    }
  }

  private async finish(task: StoredTask) {
    await this.storage.put("task", { ...task, done: true, started: false });
    await this.storage.deleteAlarm();
  }
}
