import { resolveRuntimeSettings } from "@dinqor/worker-runtime/settings";
import { createAgentRunGraph } from "./agent-run-graph.js";
import type { AgentEnvironment } from "./interfaces/agent-environment.js";
import type { AgentEventSink } from "./services/agent-run-service.js";
import type { AgentLanguagePreferences } from "./services/response-language.js";
import type { WorkerExecutionContextLike } from "@dinqor/worker-runtime";

/**
 * One conversation turn handed to the queue. The HTTP request that claimed the turn
 * returns its SSE stream immediately; the consumer below owns the actual execution,
 * so a browser that disconnects can no longer end the turn.
 */
export interface AgentRunMessage {
  userId: number;
  conversationId: number;
  runVersion: number;
  deepThinking: boolean;
  language: AgentLanguagePreferences;
}

export interface AgentRunQueueMessageLike {
  body: unknown;
  attempts?: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface AgentRunQueueBatchLike {
  queue: string;
  messages: AgentRunQueueMessageLike[];
}

export interface AgentRunDispatcher {
  readonly mode: "inline" | "queue";
  /** Returns true when the turn was handed to the queue and must not also run inline. */
  enqueue(message: AgentRunMessage): Promise<boolean>;
}

const discardEvent: AgentEventSink = () => {};

/**
 * Resolves how a claimed turn is executed. A bound producer means queue execution unless
 * `AGENT_RUN_TRANSPORT=inline` asks for the old behaviour, so a missing variable can never
 * silently send long turns back into the request lifetime.
 */
export function createAgentRunDispatcher(env: AgentEnvironment): AgentRunDispatcher {
  const producer = env.AGENT_RUNS;
  const requested = (env.AGENT_RUN_TRANSPORT ?? "").trim().toLowerCase();
  if (!producer || requested === "inline") return { mode: "inline", enqueue: async () => false };
  return {
    mode: "queue",
    enqueue: async (message) => { await producer.send(message); return true; },
  };
}

function readAgentRunMessage(body: unknown): AgentRunMessage | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  const positive = (input: unknown) => typeof input === "number" && Number.isSafeInteger(input) && input > 0;
  if (!positive(value.userId) || !positive(value.conversationId) || !positive(value.runVersion)) return null;
  if (typeof value.deepThinking !== "boolean") return null;
  const language = value.language && typeof value.language === "object" && !Array.isArray(value.language)
    ? value.language as AgentLanguagePreferences : {};
  return {
    userId: value.userId as number,
    conversationId: value.conversationId as number,
    runVersion: value.runVersion as number,
    deepThinking: value.deepThinking,
    language,
  };
}

/**
 * The slice of `AgentRunService` the consumer needs. Kept structural so the batch
 * logic can be exercised without building the whole service graph.
 */
export interface AgentRunExecutor {
  claimRunLease(userId: number, conversationId: number, runVersion: number): Promise<boolean>;
  releaseRunLease(userId: number, conversationId: number, runVersion: number): Promise<void>;
  executeTurn(
    userId: number,
    conversationId: number,
    runVersion: number,
    onEvent: AgentEventSink,
    deepThinking?: boolean,
    abortController?: AbortController,
    language?: AgentLanguagePreferences,
    scheduleBackground?: (task: Promise<unknown>) => void,
  ): Promise<{ ok: boolean; awaitingApproval?: boolean }>;
}

/**
 * Executes one delivered batch. The queue delivers at least once, so the first step is
 * an atomic lease claim: a duplicate delivery loses the claim and is acknowledged without
 * running anything. A delivery that throws gives the lease back so its retry can run.
 */
export async function runAgentRunBatch(
  batch: AgentRunQueueBatchLike,
  executor: AgentRunExecutor,
  context: WorkerExecutionContextLike,
): Promise<void> {
  for (const message of batch.messages) {
    const run = readAgentRunMessage(message.body);
    if (!run) {
      console.error("agent.queue.invalid-message", { body: message.body });
      message.ack();
      continue;
    }
    try {
      if (!await executor.claimRunLease(run.userId, run.conversationId, run.runVersion)) {
        console.warn("agent.queue.skipped", { ...run, reason: "leased" });
        message.ack();
        continue;
      }
      const startedAt = Date.now();
      const result = await executor.executeTurn(
        run.userId, run.conversationId, run.runVersion, discardEvent,
        run.deepThinking, undefined, run.language,
        (task) => context.waitUntil(task),
      );
      console.info("agent.queue.executed", {
        ...run,
        ok: result.ok,
        awaitingApproval: result.awaitingApproval === true,
        durationMs: Date.now() - startedAt,
      });
      message.ack();
    } catch (error) {
      console.error("agent.queue.failed", {
        ...run,
        attempts: message.attempts,
        errorName: error instanceof Error ? error.name : "UnknownError",
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      try { await executor.releaseRunLease(run.userId, run.conversationId, run.runVersion); }
      catch { /* The lease expires with the run; stale recovery still closes it. */ }
      message.retry();
    }
  }
}

/**
 * Queue consumer entry point: resolves settings, builds the run graph and hands the
 * batch to the executor. A settings failure retries the whole batch instead of
 * acknowledging work away.
 */
export async function consumeAgentRuns(
  batch: AgentRunQueueBatchLike,
  env: AgentEnvironment,
  context: WorkerExecutionContextLike,
): Promise<void> {
  let resolved: AgentEnvironment;
  try {
    resolved = await resolveRuntimeSettings(env, "agent");
  } catch (error) {
    console.error("agent.queue.settings-unavailable", {
      errorMessage: error instanceof Error ? error.message : String(error),
      messages: batch.messages.length,
    });
    for (const message of batch.messages) message.retry();
    return;
  }
  await runAgentRunBatch(batch, createAgentRunGraph(resolved).runService, context);
}
