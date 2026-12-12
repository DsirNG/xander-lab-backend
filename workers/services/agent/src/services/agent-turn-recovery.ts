import type { AgentActionReceipt, AgentTurnRepository } from "../interfaces/agent-run-repository.js";
import { boundedToolResults } from "./agent-tool-projection.js";
import { journalIdentity, readToolBatch, type ToolBatchCheckpoint } from "./agent-tool-batch.js";

function projectedReceipt(receipt: AgentActionReceipt) {
  const { invocationId, attemptId, status, tool, resultJson } = receipt;
  let result: unknown = null;
  try { if (resultJson) result = JSON.parse(resultJson); }
  catch { result = { truncated: true }; } // Legacy journals could cut through a JSON field.
  return { invocationId: attemptId ?? invocationId, status, tool, result };
}

export type RecoveredTurn = { started: boolean; generation?: number; batch?: ToolBatchCheckpoint; receipts?: unknown[]; uncertain?: boolean };

/** Only an action with no durable intent is safe to start after a crash. Never infer
 * a negative result from a missing HTTP response or from absence of a UI event. */
export async function recoverQueuedTurn(repository: AgentTurnRepository, conversationId: number, runVersion: number): Promise<RecoveredTurn> {
  const state = await repository.recoveryState?.(conversationId, runVersion);
  if (!state) return { started: false };
  const { started, receipts } = state;
  const batch = state.batch ? readToolBatch(state.batch) : undefined;
  const completed = new Set<string>();
  let uncertain = false;
  for (const receipt of receipts) {
    if (receipt.status === "RUNNING") {
      await repository.finishToolInvocation({ conversationId, runVersion, invocationId: receipt.attemptId ?? receipt.invocationId,
        status: "UNKNOWN", errorMessage: "工具执行结果暂时无法确认，请先核对操作记录，避免重复操作。" });
    }
    if (receipt.status !== "SUCCEEDED") uncertain = true;
    completed.add(receipt.invocationId);
  }
  if (uncertain) return { started, uncertain: true };
  if (batch) {
    const actions = batch.actions.filter(a => !completed.has(journalIdentity(conversationId, runVersion, a)));
    if (actions.length) return { started, generation: state.generation, batch: { ...batch, actions } };
  }
  // A continuation model response may have been lost. Summarize durable receipts with
  // tools disabled instead of asking a fresh model to recreate the old plan.
  return { started, generation: state.generation, receipts: receipts.length ? boundedToolResults(receipts.map(projectedReceipt), 32_000) : undefined };
}
