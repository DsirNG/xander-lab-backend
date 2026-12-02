import type { D1Binding } from "@dinqor/worker-runtime";
import type { AdminConversationRepository, DiagnosticQuery } from "../interfaces/admin-conversation-repository.js";

// Fixed SQL fragments only; the caller cannot choose tables or columns.
const sections = {
  messages: {
    table: "agent_message",
    columns: "id,run_version AS runVersion,role,kind,tool_name AS toolName,invocation_id AS invocationId,created_at AS createdAt",
    text: ["content", "attachments_json"],
  },
  invocations: {
    table: "agent_tool_invocation",
    columns: "id,run_version AS runVersion,invocation_id AS invocationId,tool_name AS toolName,status,started_at AS startedAt,completed_at AS completedAt,created_at AS createdAt",
    text: ["arguments_json", "result_json", "error_message"],
  },
  events: {
    table: "agent_event",
    columns: "id,run_version AS runVersion,event_type AS eventType,created_at AS createdAt",
    text: ["data_content"],
  },
} as const;

/** Read-only support view; never selects share tokens, credentials or attachment download URLs separately. */
export class D1AdminConversationMapper implements AdminConversationRepository {
  constructor(private readonly db: D1Binding) {}

  async inspect(id: number, query: DiagnosticQuery): Promise<Record<string, unknown> | null> {
    const conversation = await this.db.prepare(`SELECT id,user_id AS userId,title,status,
      error_message AS errorMessage,run_version AS runVersion,
      substr(plan_json,1,65536) AS planJson,length(plan_json)>65536 AS planTruncated,
      created_at AS createdAt,updated_at AS updatedAt FROM agent_conversation WHERE id=?`).bind(id).first();
    if (!conversation) return null;
    const totals = await this.db.batch(Object.values(sections).map(({ table }) =>
      this.db.prepare(`SELECT COUNT(*) AS total,COALESCE(MAX(id),0) AS upperId FROM ${table} WHERE conversation_id=?`).bind(id)));
    const counts = Object.fromEntries(Object.keys(sections).map((key, index) => [key, Number(totals[index].results?.[0]?.total ?? 0)]));
    const upperIds = Object.fromEntries(Object.keys(sections).map((key, index) => [key, Number(totals[index].results?.[0]?.upperId ?? 0)]));
    const untilId = Math.min(query.untilId ?? upperIds[query.section], upperIds[query.section]);
    const section = sections[query.section];
    const textColumns = section.text.map(column => `substr(${column},1,65536) AS ${column}`).join(",");
    const truncated = section.text.map(column => `COALESCE(length(${column}),0)>65536`).join(" OR ");
    const result = await this.db.prepare(`SELECT ${section.columns},${textColumns},(${truncated}) AS truncated
      FROM ${section.table} WHERE conversation_id=? AND id>? AND id<=? ORDER BY id LIMIT ?`)
      .bind(id, query.afterId, untilId, query.limit + 1).all();
    const rows = result.results ?? [];
    const records = rows.slice(0, query.limit);
    return { conversation, counts, upperIds, section: query.section, records, untilId,
      nextAfterId: rows.length > query.limit ? Number(records[records.length - 1].id) : null,
      fieldLimit: 65536, generatedAt: new Date().toISOString() };
  }
}
