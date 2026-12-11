import type { D1Binding } from "@dinqor/worker-runtime";
import { recoverStaleImageRun } from "./recover-stale-image-run.js";
import { formatCompactionDisplay, parseCompactionContent } from "../services/agent-compaction.js";
import type {
  AgentConversationRecord,
  AgentRunEvent,
  AgentRunMessage,
  AgentSpecialMessageKind,
  AgentToolInvocationFinishInput,
  AgentToolInvocationStartInput,
  AgentTurnRepository,
} from "../interfaces/agent-run-repository.js";

const CONVERSATION_COLUMNS = `
  id, user_id AS userId, title, status, error_message AS errorMessage,
  run_version AS runVersion, cancel_requested AS cancelRequested,
  plan_json AS planJson, share_token AS shareToken, is_pinned AS isPinned,
  last_read_at AS lastReadAt, last_completed_at AS lastCompletedAt,
  run_started_at AS runStartedAt,
  created_at AS createdAt, updated_at AS updatedAt`;

export class D1AgentRunMapper implements AgentTurnRepository {
  constructor(private readonly db: D1Binding) {}

  async findOwnedConversation(userId: number, conversationId: number): Promise<AgentConversationRecord | null> {
    const read = () => this.db.prepare(`
      SELECT ${CONVERSATION_COLUMNS} FROM agent_conversation WHERE id = ? AND user_id = ?
    `).bind(conversationId, userId).first<AgentConversationRecord>();
    const row = await read();
    return await recoverStaleImageRun(this.db, row) ? read() : row;
  }

  async claimTurn(
    userId: number,
    conversationId: number,
    content: string,
    attachments: unknown[],
  ): Promise<number | null> {
    const claimed = await this.db.prepare(`
      UPDATE agent_conversation
      SET status = 'running', error_message = NULL, cancel_requested = 0,
          run_version = run_version + 1,
          run_started_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          run_lease_at = NULL,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND user_id = ? AND status NOT IN ('running', 'awaiting_approval')
      RETURNING run_version AS runVersion
    `).bind(conversationId, userId).first<{ runVersion: number }>();
    if (!claimed) return null;
    await this.db.prepare(`
      INSERT INTO agent_message (conversation_id, run_version, role, kind, content, attachments_json)
      VALUES (?, ?, 'user', 'message', ?, ?)
    `).bind(conversationId, claimed.runVersion, content, JSON.stringify(attachments)).run();
    return claimed.runVersion;
  }

  async recentMessages(conversationId: number): Promise<AgentRunMessage[]> {
    const latestCompaction = await this.db.prepare(`
      SELECT id, role, kind, content, attachments_json AS attachmentsJson
      FROM agent_message
      WHERE conversation_id = ? AND kind = 'compaction'
      ORDER BY id DESC LIMIT 1
    `).bind(conversationId).first<AgentRunMessage>();

    if (!latestCompaction) {
      const result = await this.db.prepare(`
        SELECT id, role, kind, content, attachmentsJson FROM (
          SELECT id, role, kind, content, attachments_json AS attachmentsJson FROM agent_message
          WHERE conversation_id = ? AND role IN ('user', 'assistant')
            AND kind IN ('message', 'answer')
          ORDER BY id DESC LIMIT 40
        ) ORDER BY id ASC
      `).bind(conversationId).all<AgentRunMessage>();
      return result.results;
    }

    const { coversUntilId, summary } = parseCompactionContent(latestCompaction.content, latestCompaction.id);
    const tail = await this.db.prepare(`
      SELECT id, role, kind, content, attachmentsJson FROM (
        SELECT id, role, kind, content, attachments_json AS attachmentsJson FROM agent_message
        WHERE conversation_id = ? AND role IN ('user', 'assistant')
          AND kind IN ('message', 'answer')
          AND id > ?
        ORDER BY id DESC LIMIT 39
      ) ORDER BY id ASC
    `).bind(conversationId, coversUntilId).all<AgentRunMessage>();

    return [
      {
        ...latestCompaction,
        id: coversUntilId,
        content: formatCompactionDisplay(summary),
      },
      ...tail.results,
    ];
  }

  async recentToolResults(conversationId: number): Promise<unknown[]> {
    const rows = await this.db.prepare(`SELECT data_content AS content FROM agent_event WHERE conversation_id = ? AND event_type = 'tool_result' ORDER BY id DESC LIMIT 40`).bind(conversationId).all<{ content: string }>();
    const bounded: unknown[] = [];
    let chars = 0;
    for (const row of rows.results) {
      if (chars + row.content.length > 55_000) break;
      try {
        bounded.push(JSON.parse(row.content) as unknown);
        chars += row.content.length;
      } catch {
        // Skip malformed legacy event payloads.
      }
    }
    return bounded.reverse();
  }

  async appendEvent(
    conversationId: number,
    runVersion: number,
    eventType: string,
    data: unknown,
  ): Promise<number> {
    const row = await this.db.prepare(`
      INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
      SELECT ?, ?, ?, ? WHERE EXISTS (
        SELECT 1 FROM agent_conversation WHERE id = ? AND run_version = ?
          AND status = 'running' AND cancel_requested = 0
      ) RETURNING id
    `).bind(conversationId, runVersion, eventType, JSON.stringify(data), conversationId, runVersion).first<{ id: number }>();
    if (!row) throw new DOMException("The operation was aborted", "AbortError");
    return row.id;
  }

  async startToolInvocation(input: AgentToolInvocationStartInput): Promise<void> {
    await this.db.prepare(`
      INSERT INTO agent_tool_invocation (
        conversation_id, run_version, invocation_id, tool_name, arguments_json, status, started_at
      )
      SELECT ?, ?, ?, ?, ?, 'RUNNING', COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      WHERE EXISTS (
        SELECT 1 FROM agent_conversation
        WHERE id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0
      )
      ON CONFLICT(invocation_id) DO NOTHING
    `).bind(
      input.conversationId,
      input.runVersion,
      input.invocationId,
      input.toolName.slice(0, 128),
      input.argumentsJson.slice(0, 100_000),
      input.startedAt ?? null,
      input.conversationId,
      input.runVersion,
    ).run();
  }

  async finishToolInvocation(input: AgentToolInvocationFinishInput): Promise<void> {
    const resultJson = typeof input.resultJson === "string" ? input.resultJson.slice(0, 100_000) : null;
    const errorMessage = typeof input.errorMessage === "string" ? input.errorMessage.slice(0, 4_000) : null;
    if (input.toolName) {
      await this.db.prepare(`
        INSERT INTO agent_tool_invocation (
          conversation_id, run_version, invocation_id, tool_name, arguments_json, status,
          result_json, error_message, started_at, completed_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?,
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE EXISTS (SELECT 1 FROM agent_conversation WHERE id = ?)
        ON CONFLICT(invocation_id) DO UPDATE SET
          status = excluded.status,
          result_json = COALESCE(excluded.result_json, agent_tool_invocation.result_json),
          error_message = excluded.error_message,
          completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE agent_tool_invocation.status = 'RUNNING'
      `).bind(
        input.conversationId,
        input.runVersion,
        input.invocationId,
        input.toolName.slice(0, 128),
        (input.argumentsJson ?? "{}").slice(0, 100_000),
        input.status,
        resultJson,
        errorMessage,
        input.conversationId,
      ).run();
      return;
    }
    await this.db.prepare(`
      UPDATE agent_tool_invocation
      SET status = ?, result_json = COALESCE(?, result_json), error_message = ?,
          completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE invocation_id = ? AND conversation_id = ? AND run_version = ? AND status = 'RUNNING'
    `).bind(
      input.status,
      resultJson,
      errorMessage,
      input.invocationId,
      input.conversationId,
      input.runVersion,
    ).run();
  }

  async saveSpecialMessage(
    userId: number,
    conversationId: number,
    runVersion: number,
    kind: AgentSpecialMessageKind,
    content: unknown,
  ): Promise<void> {
    const serialized = typeof content === "string" && (kind === "thought" || kind === "reflection" || kind === "compaction")
      ? content
      : JSON.stringify(content);
    const row = await this.db.prepare(`
      INSERT INTO agent_message (conversation_id, run_version, role, kind, content)
      SELECT ?, ?, 'assistant', ?, ?
      WHERE EXISTS (
        SELECT 1 FROM agent_conversation
        WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0
      )
      RETURNING id
    `).bind(conversationId, runVersion, kind, serialized, conversationId, userId, runVersion)
      .first<{ id: number }>();
    if (!row) throw new Error("本轮对话已结束或被替代");
  }

  async finishTurn(userId: number, conversationId: number, runVersion: number, answer: string): Promise<{ completeEventId: number }> {
    // The answer, terminal event and ready state become visible atomically, so a
    // reconnect never observes a finished conversation with an incomplete snapshot.
    const results = await this.db.batch([
      this.db.prepare(`
        INSERT INTO agent_message (conversation_id, run_version, role, kind, content)
        SELECT ?, ?, 'assistant', 'answer', ?
        WHERE EXISTS (SELECT 1 FROM agent_conversation
          WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0)
      `).bind(conversationId, runVersion, answer, conversationId, userId, runVersion),
      this.db.prepare(`
        INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
        SELECT ?, ?, 'complete', ?
        WHERE EXISTS (SELECT 1 FROM agent_conversation
          WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0)
        RETURNING id
      `).bind(conversationId, runVersion, JSON.stringify({ status: "ready" }), conversationId, userId, runVersion),
      this.db.prepare(`
      UPDATE agent_conversation
      SET status = 'ready', error_message = NULL, cancel_requested = 0,
          last_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0
    `).bind(conversationId, userId, runVersion),
    ]);
    if (results[2].meta.changes !== 1) throw new Error("本轮对话已结束或被替代");
    const completeEventId = results[1].results?.[0]?.id;
    if (typeof completeEventId !== "number") throw new Error("智能体事件保存失败");
    return { completeEventId };
  }

  async failTurn(userId: number, conversationId: number, runVersion: number, message: string): Promise<number> {
    const results = await this.db.batch([
      this.db.prepare(`
        INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
        SELECT id, run_version, 'error', ? FROM agent_conversation
        WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0
        RETURNING id
      `).bind(JSON.stringify(message), conversationId, userId, runVersion),
      this.db.prepare(`
      UPDATE agent_conversation
      SET status = 'failed', error_message = ?, cancel_requested = 0,
          last_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0
    `).bind(message, conversationId, userId, runVersion),
    ]);
    const id = results[0].results?.[0]?.id;
    // A late worker must not report an error for an already completed or superseded run.
    return typeof id === "number" ? id : 0;
  }

  async requestCancellation(userId: number, conversationId: number, runVersion: number): Promise<boolean> {
    const result = await this.db.prepare(`UPDATE agent_conversation SET cancel_requested = 1
      WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running'`)
      .bind(conversationId, userId, runVersion).run();
    return result.meta.changes === 1;
  }

  /** Atomically takes ownership of one run version so a redelivered queue message cannot execute it twice. */
  async claimRunLease(userId: number, conversationId: number, runVersion: number): Promise<boolean> {
    const result = await this.db.prepare(`
      UPDATE agent_conversation
      SET run_lease_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running'
        AND cancel_requested = 0 AND run_lease_at IS NULL
    `).bind(conversationId, userId, runVersion).run();
    return result.meta.changes === 1;
  }

  /** Gives the lease back after a failed attempt so the queue's retry can claim the same run version. */
  async releaseRunLease(userId: number, conversationId: number, runVersion: number): Promise<void> {
    await this.db.prepare(`
      UPDATE agent_conversation
      SET run_lease_at = NULL
      WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0
    `).bind(conversationId, userId, runVersion).run();
  }

  async touchTurnLease(userId: number, conversationId: number, runVersion: number): Promise<void> {
    await this.db.prepare(`
      UPDATE agent_conversation
      SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running' AND cancel_requested = 0
    `).bind(conversationId, userId, runVersion).run();
  }

  async cancelTurn(userId: number, conversationId: number, expectedRunVersion?: number): Promise<AgentConversationRecord | null> {
    const current = await this.db.prepare(`SELECT ${CONVERSATION_COLUMNS} FROM agent_conversation
      WHERE id = ? AND user_id = ?`).bind(conversationId, userId).first<AgentConversationRecord>();
    if (!current || (current.status !== "running" && current.status !== "awaiting_approval")) return current;
    if (expectedRunVersion !== undefined && current.runVersion !== expectedRunVersion) return current;
    // Revoke this version atomically with its terminal event (and pending approval if waiting).
    // A delayed stop must never cancel a newly claimed turn.
    const statements = [];
    try {
      const tables = await this.db.prepare(`
        SELECT COUNT(*) AS count FROM sqlite_master
        WHERE type = 'table' AND name IN ('agent_approval', 'agent_tool_invocation')
      `).first<{ count: number }>();
      if ((tables?.count ?? 0) === 2) {
        if (current.status === "awaiting_approval") {
          statements.push(
            this.db.prepare(`UPDATE agent_approval
              SET status = 'REJECTED', decision_reason = '用户取消待审批操作',
                  decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE conversation_id = ? AND user_id = ? AND run_version = ? AND status = 'PENDING'`)
              .bind(conversationId, userId, current.runVersion),
            this.db.prepare(`UPDATE agent_tool_invocation
              SET status = 'FAILED', error_message = '用户取消待审批操作',
                  completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE conversation_id = ? AND run_version = ? AND status = 'WAITING_APPROVAL'`)
              .bind(conversationId, current.runVersion),
          );
        }
        statements.push(
          this.db.prepare(`UPDATE agent_tool_invocation
            SET status = 'CANCELLED', error_message = '用户停止了当前任务',
                completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE conversation_id = ? AND run_version = ? AND status = 'RUNNING'`)
            .bind(conversationId, current.runVersion),
        );
      }
    } catch {
      // Lightweight test databases without approval tables still transition conversation state cleanly.
    }
    statements.push(
      this.db.prepare(`INSERT INTO agent_event (conversation_id, run_version, event_type, data_content)
        SELECT id, run_version, 'complete', ? FROM agent_conversation
        WHERE id = ? AND user_id = ? AND run_version = ? AND status IN ('running', 'awaiting_approval')`)
        .bind(JSON.stringify({ status: "ready", cancelled: true }), conversationId, userId, current.runVersion),
      this.db.prepare(`UPDATE agent_conversation SET status = 'ready', cancel_requested = 1,
        error_message = NULL, last_completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND user_id = ? AND run_version = ? AND status IN ('running', 'awaiting_approval')`)
        .bind(conversationId, userId, current.runVersion),
    );
    await this.db.batch(statements);
    return this.findOwnedConversation(userId, conversationId);
  }

  async isCancellationRequested(userId: number, conversationId: number, runVersion: number): Promise<boolean> {
    const row = await this.db.prepare(`
      SELECT cancel_requested AS cancelRequested FROM agent_conversation
      WHERE id = ? AND user_id = ? AND run_version = ? AND status = 'running'
    `).bind(conversationId, userId, runVersion).first<{ cancelRequested: number }>();
    // Completed, deleted and superseded versions have no execution authority.
    return !row || row.cancelRequested === 1;
  }

  async listEventsAfter(conversationId: number, runVersion: number, afterEventId: number): Promise<AgentRunEvent[]> {
    const result = await this.db.prepare(`
      SELECT id, event_type AS eventType, data_content AS dataContent,
             created_at AS createdAt
      FROM agent_event WHERE conversation_id = ? AND run_version = ? AND id > ?
      ORDER BY id ASC LIMIT 100
    `).bind(conversationId, runVersion, afterEventId).all<AgentRunEvent>();
    return result.results;
  }
}
