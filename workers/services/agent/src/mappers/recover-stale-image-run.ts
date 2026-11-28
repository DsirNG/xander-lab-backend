import type { D1Binding } from "@dinqor/worker-runtime";
import type { AgentConversationRecord } from "../interfaces/agent-run-repository.js";

const IMAGE_STALE_MS = 10 * 60_000;
const GENERAL_STALE_MS = 3 * 60_000;
const IMAGE_MESSAGE = "图片生成任务已中断或超时，请重试。";
const GENERAL_MESSAGE = "智能体执行超时或连接中断，请重试。";

/** Recover abandoned image and general runs; active progress and newer run versions are fenced. */
export async function recoverStaleImageRun(
  db: D1Binding,
  row: AgentConversationRecord | null,
  now = Date.now(),
): Promise<boolean> {
  if (!row || row.status !== "running") return false;
  const startedMs = Date.parse(row.runStartedAt ?? row.updatedAt);
  if (!(startedMs < now - GENERAL_STALE_MS)) return false;

  if (startedMs < now - IMAGE_STALE_MS) {
    const imageCutoff = new Date(now - IMAGE_STALE_MS).toISOString();
    const imagePredicate = `id = ? AND user_id = ? AND run_version = ? AND status = 'running'
      AND EXISTS (SELECT 1 FROM agent_event e WHERE e.conversation_id = agent_conversation.id
        AND e.run_version = agent_conversation.run_version AND e.event_type = 'tool_start'
        AND json_valid(e.data_content)
        AND json_extract(e.data_content, '$.tool') IN ('image_generate', 'prepare_presentation_image'))
      AND NOT EXISTS (SELECT 1 FROM agent_event e WHERE e.conversation_id = agent_conversation.id
        AND e.run_version = agent_conversation.run_version AND e.event_type <> 'error' AND e.created_at >= ?)`;
    const imageParams = [row.id, row.userId, row.runVersion, imageCutoff];
    const imageResults = await db.batch([
      db.prepare(`INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
        SELECT id, run_version, 'error', ? FROM agent_conversation WHERE ${imagePredicate}`)
        .bind(JSON.stringify(IMAGE_MESSAGE), ...imageParams),
      db.prepare(`UPDATE agent_conversation SET status = 'failed', error_message = ?, cancel_requested = 0,
        last_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${imagePredicate}`).bind(IMAGE_MESSAGE, ...imageParams),
    ]);
    if (imageResults[1].meta.changes === 1) return true;
  }

  const imageWindowCutoff = new Date(now - IMAGE_STALE_MS).toISOString();
  const generalCutoff = new Date(now - GENERAL_STALE_MS).toISOString();
  const generalPredicate = `id = ? AND user_id = ? AND run_version = ? AND status = 'running'
    AND NOT EXISTS (
      SELECT 1 FROM agent_event s WHERE s.conversation_id = agent_conversation.id
        AND s.run_version = agent_conversation.run_version AND s.event_type = 'tool_start'
        AND json_valid(s.data_content)
        AND json_extract(s.data_content, '$.tool') IN ('image_generate', 'prepare_presentation_image', 'blog_generate')
        AND s.created_at >= ?
        AND NOT EXISTS (
          SELECT 1 FROM agent_event r WHERE r.conversation_id = s.conversation_id
            AND r.run_version = s.run_version AND r.id > s.id
            AND r.event_type IN ('tool_result', 'tool_error')
        )
    )
    AND NOT EXISTS (SELECT 1 FROM agent_event e WHERE e.conversation_id = agent_conversation.id
      AND e.run_version = agent_conversation.run_version AND e.event_type <> 'error' AND e.created_at >= ?)`;
  const generalParams = [row.id, row.userId, row.runVersion, imageWindowCutoff, generalCutoff];
  const generalResults = await db.batch([
    db.prepare(`INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
      SELECT id, run_version, 'error', ? FROM agent_conversation WHERE ${generalPredicate}`)
      .bind(JSON.stringify(GENERAL_MESSAGE), ...generalParams),
    db.prepare(`UPDATE agent_conversation SET status = 'failed', error_message = ?, cancel_requested = 0,
      last_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ${generalPredicate}`).bind(GENERAL_MESSAGE, ...generalParams),
  ]);
  return generalResults[1].meta.changes === 1;
}
