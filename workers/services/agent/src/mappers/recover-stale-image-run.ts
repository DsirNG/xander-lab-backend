import type { D1Binding } from "@dinqor/worker-runtime";
import type { AgentConversationRecord } from "../interfaces/agent-run-repository.js";

const IMAGE_STALE_MS = 10 * 60_000;
const GENERAL_STALE_MS = 3 * 60_000;
export const APPROVAL_STALE_MS = 30 * 60_000;
const IMAGE_MESSAGE = "图片生成任务已中断或超时，请重试。";
const GENERAL_MESSAGE = "任务被中断（连接断开或服务异常），请重试。";
const APPROVAL_EXPIRED_MESSAGE = "工具审批已超时失效，你可以继续发送新消息或重新发起操作。";

async function hasApprovalTables(db: D1Binding): Promise<boolean> {
  try {
    const row = await db.prepare(`
      SELECT COUNT(*) AS count FROM sqlite_master
      WHERE type = 'table' AND name IN ('agent_approval', 'agent_tool_invocation')
    `).first<{ count: number }>();
    return (row?.count ?? 0) === 2;
  } catch {
    return false;
  }
}

/** Recover abandoned image, general, and expired approval runs; active progress and newer run versions are fenced. */
export async function recoverStaleImageRun(
  db: D1Binding,
  row: AgentConversationRecord | null,
  now = Date.now(),
): Promise<boolean> {
  if (!row) return false;

  if (row.status === "awaiting_approval") {
    const updatedMs = Date.parse(row.updatedAt ?? row.runStartedAt ?? "");
    if (!(updatedMs < now - APPROVAL_STALE_MS)) return false;
    const approvalCutoff = new Date(now - APPROVAL_STALE_MS).toISOString();
    const predicate = `id = ? AND user_id = ? AND run_version = ? AND status = 'awaiting_approval' AND updated_at < ?`;
    const params = [row.id, row.userId, row.runVersion, approvalCutoff];
    const statements = [];
    if (await hasApprovalTables(db)) {
      statements.push(
        db.prepare(`
          UPDATE agent_approval
          SET status = 'REJECTED', decision_reason = '审批已超时失效',
              decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE conversation_id = ? AND user_id = ? AND run_version = ? AND status = 'PENDING'
            AND EXISTS (SELECT 1 FROM agent_conversation WHERE ${predicate})
        `).bind(row.id, row.userId, row.runVersion, ...params),
        db.prepare(`
          UPDATE agent_tool_invocation
          SET status = 'FAILED', error_message = '审批已超时失效',
              completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE conversation_id = ? AND run_version = ? AND status = 'WAITING_APPROVAL'
            AND EXISTS (SELECT 1 FROM agent_conversation WHERE ${predicate})
        `).bind(row.id, row.runVersion, ...params),
      );
    }
    statements.push(
      db.prepare(`
        INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
        SELECT id, run_version, 'error', ? FROM agent_conversation WHERE ${predicate}
      `).bind(JSON.stringify(APPROVAL_EXPIRED_MESSAGE), ...params),
      db.prepare(`
        UPDATE agent_conversation
        SET status = 'ready', error_message = NULL, cancel_requested = 0,
            last_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE ${predicate}
      `).bind(...params),
    );
    const results = await db.batch(statements);
    const recovered = results.at(-1)?.meta.changes === 1;
    if (recovered) {
      console.warn("agent.run.recovered", {
        conversationId: row.id, runVersion: row.runVersion, reason: "approval_expired",
        silentMs: Number.isFinite(updatedMs) ? now - updatedMs : null,
      });
    }
    return recovered;
  }

  if (row.status !== "running") return false;
  const startedMs = Date.parse(row.runStartedAt ?? row.updatedAt);
  const updatedMs = Date.parse(row.updatedAt ?? row.runStartedAt ?? "");
  if (!(startedMs < now - GENERAL_STALE_MS) || (Number.isFinite(updatedMs) && updatedMs >= now - GENERAL_STALE_MS)) return false;

  if (startedMs < now - IMAGE_STALE_MS && (!Number.isFinite(updatedMs) || updatedMs < now - IMAGE_STALE_MS)) {
    const imageCutoff = new Date(now - IMAGE_STALE_MS).toISOString();
    const imagePredicate = `id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND updated_at < ?
      AND EXISTS (SELECT 1 FROM agent_event e WHERE e.conversation_id = agent_conversation.id
        AND e.run_version = agent_conversation.run_version AND e.event_type = 'tool_start'
        AND json_valid(e.data_content)
        AND json_extract(e.data_content, '$.tool') IN ('image_generate', 'image_edit', 'prepare_presentation_image'))
      AND NOT EXISTS (SELECT 1 FROM agent_event e WHERE e.conversation_id = agent_conversation.id
        AND e.run_version = agent_conversation.run_version AND e.event_type <> 'error' AND e.created_at >= ?)`;
    const imageParams = [row.id, row.userId, row.runVersion, imageCutoff, imageCutoff];
    const imageStatements = [];
    if (await hasApprovalTables(db)) {
      imageStatements.push(
        db.prepare(`UPDATE agent_tool_invocation
          SET status = 'FAILED', error_message = ?,
              completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE conversation_id = ? AND run_version = ? AND status = 'RUNNING'
            AND EXISTS (SELECT 1 FROM agent_conversation WHERE ${imagePredicate})`)
          .bind(IMAGE_MESSAGE, row.id, row.runVersion, ...imageParams),
      );
    }
    imageStatements.push(
      db.prepare(`INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
        SELECT id, run_version, 'error', ? FROM agent_conversation WHERE ${imagePredicate}`)
        .bind(JSON.stringify(IMAGE_MESSAGE), ...imageParams),
      db.prepare(`UPDATE agent_conversation SET status = 'failed', error_message = ?, cancel_requested = 0,
        last_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${imagePredicate}`).bind(IMAGE_MESSAGE, ...imageParams),
    );
    const imageResults = await db.batch(imageStatements);
    if (imageResults.at(-1)?.meta.changes === 1) {
      console.warn("agent.run.recovered", {
        conversationId: row.id, runVersion: row.runVersion, reason: "image_stale",
        silentMs: Number.isFinite(updatedMs) ? now - updatedMs : null, runAgeMs: now - startedMs,
      });
      return true;
    }
  }

  const imageWindowCutoff = new Date(now - IMAGE_STALE_MS).toISOString();
  const generalCutoff = new Date(now - GENERAL_STALE_MS).toISOString();
  const generalPredicate = `id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND updated_at < ?
    AND NOT EXISTS (
      SELECT 1 FROM agent_event s WHERE s.conversation_id = agent_conversation.id
        AND s.run_version = agent_conversation.run_version AND s.event_type = 'tool_start'
        AND json_valid(s.data_content)
        AND json_extract(s.data_content, '$.tool') IN ('image_generate', 'image_edit', 'prepare_presentation_image', 'blog_generate')
        AND s.created_at >= ?
        AND NOT EXISTS (
          SELECT 1 FROM agent_event r WHERE r.conversation_id = s.conversation_id
            AND r.run_version = s.run_version AND r.id > s.id
            AND r.event_type IN ('tool_result', 'tool_error')
        )
    )
    AND NOT EXISTS (SELECT 1 FROM agent_event e WHERE e.conversation_id = agent_conversation.id
      AND e.run_version = agent_conversation.run_version AND e.event_type <> 'error' AND e.created_at >= ?)`;
  const generalParams = [row.id, row.userId, row.runVersion, generalCutoff, imageWindowCutoff, generalCutoff];
  const generalStatements = [];
  if (await hasApprovalTables(db)) {
    generalStatements.push(
      db.prepare(`UPDATE agent_tool_invocation
        SET status = 'FAILED', error_message = ?,
            completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE conversation_id = ? AND run_version = ? AND status = 'RUNNING'
          AND EXISTS (SELECT 1 FROM agent_conversation WHERE ${generalPredicate})`)
        .bind(GENERAL_MESSAGE, row.id, row.runVersion, ...generalParams),
    );
  }
  generalStatements.push(
    db.prepare(`INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
      SELECT id, run_version, 'error', ? FROM agent_conversation WHERE ${generalPredicate}`)
      .bind(JSON.stringify(GENERAL_MESSAGE), ...generalParams),
    db.prepare(`UPDATE agent_conversation SET status = 'failed', error_message = ?, cancel_requested = 0,
      last_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${generalPredicate}`).bind(GENERAL_MESSAGE, ...generalParams),
  );
  const generalResults = await db.batch(generalStatements);
  const recovered = generalResults.at(-1)?.meta.changes === 1;
  if (recovered) {
    console.warn("agent.run.recovered", {
      conversationId: row.id, runVersion: row.runVersion, reason: "general_stale",
      silentMs: now - updatedMs, runAgeMs: now - startedMs,
    });
  }
  return recovered;
}
