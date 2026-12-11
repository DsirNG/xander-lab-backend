import type { D1Binding, AdminReportQuery } from "@dinqor/worker-runtime";
import type { AdminReportRepository } from "../interfaces/admin-report-repository.js";
/** Returns operational metadata only; private messages, task bodies and provider payloads are never selected. */
export class D1AdminReportMapper implements AdminReportRepository {
  constructor(private readonly db: D1Binding) {}
  async report(q: AdminReportQuery): Promise<Record<string, unknown>> {
    const filter = q.userId === null ? "" : " AND c.user_id=?";
    const baseArgs = [q.start, q.end, ...(q.userId === null ? [] : [q.userId])];
    if (q.scope === "search") {
      const cte = `WITH search_calls AS (
        SELECT t.id AS id, c.user_id AS userId, t.tool_name AS kind, t.status AS status,
               t.created_at AS createdAt, t.completed_at AS completedAt
          FROM agent_tool_invocation t
          JOIN agent_conversation c ON c.id = t.conversation_id
         WHERE t.created_at >= ? AND t.created_at < ?${filter}
           AND t.tool_name IN ('search_web','read_webpage','search_images')
        UNION ALL
        SELECT e.id AS id, c.user_id AS userId, json_extract(e.data_content,'$.tool') AS kind,
               CASE WHEN EXISTS (
                 SELECT 1 FROM agent_event err
                  WHERE err.conversation_id = e.conversation_id
                    AND err.run_version = e.run_version
                    AND err.event_type = 'tool_error'
                    AND json_extract(err.data_content,'$.invocationId') = json_extract(e.data_content,'$.invocationId')
               ) THEN 'FAILED' ELSE 'SUCCEEDED' END AS status,
               e.created_at AS createdAt, e.created_at AS completedAt
          FROM agent_event e
          JOIN agent_conversation c ON c.id = e.conversation_id
         WHERE e.event_type = 'tool_start'
           AND json_extract(e.data_content,'$.tool') IN ('search_web','read_webpage','search_images')
           AND e.created_at >= ? AND e.created_at < ?${filter}
           AND NOT EXISTS (
             SELECT 1 FROM agent_tool_invocation t2
              WHERE t2.invocation_id = json_extract(e.data_content,'$.invocationId')
           )
      )`;
      const unionArgs = [...baseArgs, ...baseArgs];
      const results = await this.db.batch([
        this.db.prepare(
          `SELECT COUNT(*) AS messages, COUNT(DISTINCT c.user_id) AS activeUsers
             FROM agent_message m JOIN agent_conversation c ON c.id = m.conversation_id
            WHERE m.role = 'user' AND m.created_at >= ? AND m.created_at < ?${filter}`,
        ).bind(...baseArgs),
        this.db.prepare(
          `${cte} SELECT kind AS feature, COUNT(*) AS calls,
                         SUM(status = 'FAILED') AS failed, SUM(status = 'SUCCEEDED') AS succeeded
                    FROM search_calls GROUP BY kind ORDER BY calls DESC LIMIT 40`,
        ).bind(...unionArgs),
        this.db.prepare(
          `${cte} SELECT id, userId, kind, status, createdAt, completedAt
                    FROM search_calls ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?`,
        ).bind(...unionArgs, q.size, q.offset),
        this.db.prepare(`${cte} SELECT COUNT(*) AS total FROM search_calls`).bind(...unionArgs),
        this.db.prepare(
          `SELECT substr(m.created_at,1,10) AS day, COUNT(DISTINCT c.user_id) AS activeUsers, COUNT(*) AS messages
             FROM agent_message m JOIN agent_conversation c ON c.id = m.conversation_id
            WHERE m.role = 'user' AND m.created_at >= ? AND m.created_at < ?${filter}
            GROUP BY day ORDER BY day`,
        ).bind(...baseArgs),
      ]);
      return {
        summary: Object.fromEntries(
          Object.entries(results[0].results?.[0] ?? {}).map(([key, value]) => [key, Number(value ?? 0)]),
        ),
        breakdown: results[1].results ?? [],
        records: results[2].results ?? [],
        total: Number(results[3].results?.[0]?.total ?? 0),
        trend: results[4].results ?? [],
        supplierBalance: null,
      };
    }
    const tools = "";
    const args = baseArgs;
    const results = await this.db.batch([
      this.db
        .prepare(
          `SELECT COUNT(*) AS messages,COUNT(DISTINCT c.user_id) AS activeUsers FROM agent_message m JOIN agent_conversation c ON c.id=m.conversation_id WHERE m.role='user' AND m.created_at>=? AND m.created_at<?${filter}`,
        )
        .bind(...args),
      this.db
        .prepare(
          `SELECT t.tool_name AS feature,COUNT(*) AS calls,SUM(t.status='FAILED') AS failed,SUM(t.status='SUCCEEDED') AS succeeded FROM agent_tool_invocation t JOIN agent_conversation c ON c.id=t.conversation_id WHERE t.created_at>=? AND t.created_at<?${filter}${tools} GROUP BY t.tool_name ORDER BY calls DESC LIMIT 40`,
        )
        .bind(...args),
      this.db
        .prepare(
          `SELECT t.id,c.user_id AS userId,t.tool_name AS kind,t.status,t.created_at AS createdAt,t.completed_at AS completedAt FROM agent_tool_invocation t JOIN agent_conversation c ON c.id=t.conversation_id WHERE t.created_at>=? AND t.created_at<?${filter}${tools} ORDER BY t.id DESC LIMIT ? OFFSET ?`,
        )
        .bind(...args, q.size, q.offset),
      this.db
        .prepare(
          `SELECT COUNT(*) AS total FROM agent_tool_invocation t JOIN agent_conversation c ON c.id=t.conversation_id WHERE t.created_at>=? AND t.created_at<?${filter}${tools}`,
        )
        .bind(...args),
      this.db
        .prepare(
          `SELECT substr(m.created_at,1,10) AS day,COUNT(DISTINCT c.user_id) AS activeUsers,COUNT(*) AS messages FROM agent_message m JOIN agent_conversation c ON c.id=m.conversation_id WHERE m.role='user' AND m.created_at>=? AND m.created_at<?${filter} GROUP BY day ORDER BY day`,
        )
        .bind(...args),
    ]);
    return {
      summary: Object.fromEntries(
        Object.entries(results[0].results?.[0] ?? {}).map(([key, value]) => [
          key,
          Number(value ?? 0),
        ]),
      ),
      breakdown: results[1].results ?? [],
      records: results[2].results ?? [],
      total: Number(results[3].results?.[0]?.total ?? 0),
      trend: results[4].results ?? [],
      supplierBalance: null,
    };
  }

  async generationTasks(q: AdminReportQuery): Promise<Record<string, unknown>> {
    const userFilter = q.userId === null ? "" : " AND c.user_id=?";
    const args = [q.start, q.end, ...(q.userId === null ? [] : [q.userId])];
    const [rows, total] = await this.db.batch([
      this.db.prepare(`
        SELECT e.id, c.user_id AS userId, c.id AS conversationId, e.run_version AS runVersion,
          json_extract(e.data_content,'$.invocationId') AS invocationId,
          json_extract(e.data_content,'$.tool') AS tool,
          json_extract(e.data_content,'$.requestedCount') AS requestedCount,
          json_extract(e.data_content,'$.request') AS request,
          e.created_at AS createdAt,
          (SELECT r.data_content FROM agent_event r
            WHERE r.conversation_id=e.conversation_id AND r.run_version=e.run_version
              AND r.event_type IN ('tool_result','tool_error')
              AND json_extract(r.data_content,'$.invocationId')=json_extract(e.data_content,'$.invocationId')
            ORDER BY r.id DESC LIMIT 1) AS outcome
        FROM agent_event e JOIN agent_conversation c ON c.id=e.conversation_id
        WHERE e.event_type='tool_start' AND json_extract(e.data_content,'$.tool') IN ('image_generate','image_edit')
          AND e.created_at>=? AND e.created_at<?${userFilter}
        ORDER BY e.id DESC LIMIT ? OFFSET ?
      `).bind(...args, q.size, q.offset),
      this.db.prepare(`
        SELECT COUNT(*) AS total FROM agent_event e
        JOIN agent_conversation c ON c.id=e.conversation_id
        WHERE e.event_type='tool_start' AND json_extract(e.data_content,'$.tool') IN ('image_generate','image_edit')
          AND e.created_at>=? AND e.created_at<?${userFilter}
      `).bind(...args),
    ]);
    return {
      records: (rows.results ?? []).map((row) => {
        let outcome: unknown = null;
        try { outcome = row.outcome ? JSON.parse(String(row.outcome)) : null; } catch { /* Ignore malformed legacy event. */ }
        return { ...row, outcome };
      }),
      total: Number(total.results?.[0]?.total ?? 0),
    };
  }
}
