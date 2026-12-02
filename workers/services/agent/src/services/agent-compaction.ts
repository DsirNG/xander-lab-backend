import type { AgentRunMessage } from "../interfaces/agent-run-repository.js";

export const COMPACTION_PREFIX = "[早期对话摘要]";
const COMPACT_MESSAGE_THRESHOLD = 36;
const COMPACT_CHAR_THRESHOLD = 60_000;
const TAIL_MAX_MESSAGES = 17;
const TAIL_CHAR_BUDGET = 55_000;
const SINGLE_TAIL_MESSAGE_CAP = 60_000;
const MAX_SUMMARY_CHARS = 8_000;
const FULL_MESSAGE_KEEP_CHARS = 500;
const PER_MESSAGE_SUMMARY_CAP = 750;

const SALIENT_CLAUSE_PATTERN = /(?:\[\[[^\]]+\]\]|\d+|必须|不要|不能|禁止|上限|下限|预算|要求|约束|务必|只用|仅限|改为|决定|偏好|繁体|简体|英文|中文|邮箱|截止|must|never|cannot|budget|limit|constraint|require|only|prefer|deadline)/i;

export interface CompactionPayload {
  coversUntilId: number;
  summary: string;
  explicitCoverage: boolean;
}

export interface CompactHistoryOptions {
  messageThreshold?: number;
  charThreshold?: number;
  tailMaxMessages?: number;
  tailCharBudget?: number;
  maxSummaryChars?: number;
  summarizer?: (input: {
    previousSummary: string;
    messages: AgentRunMessage[];
    fallbackSummary: string;
  }) => Promise<string | null | undefined>;
}

export interface CompactHistoryResult {
  compacted: boolean;
  effectiveHistory: AgentRunMessage[];
  serializedCompaction: string | null;
  coversUntilId: number;
  summary: string | null;
}

/** Encodes the highest compacted message ID alongside summary text so D1 queries keep later messages visible. */
export function serializeCompactionPayload(coversUntilId: number, summary: string): string {
  return JSON.stringify({ coversUntilId, summary: summary.trim() });
}

/** Parses both structured JSON compaction rows and legacy plain-text compaction rows. */
export function parseCompactionContent(rawContent: string, fallbackId: number): CompactionPayload {
  const trimmed = rawContent.trim();
  const withoutPrefix = trimmed.startsWith(COMPACTION_PREFIX)
    ? trimmed.slice(COMPACTION_PREFIX.length).trim()
    : trimmed;
  if (withoutPrefix.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(withoutPrefix);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const summary = typeof record.summary === "string" ? record.summary.trim() : "";
        const explicitCoverage = typeof record.coversUntilId === "number" && Number.isSafeInteger(record.coversUntilId);
        const coversUntilId = explicitCoverage ? (record.coversUntilId as number) : fallbackId;
        if (summary) return { coversUntilId, summary, explicitCoverage };
      }
    } catch {
      // Fall back to treating malformed JSON as plain summary text.
    }
  }
  return { coversUntilId: fallbackId, summary: withoutPrefix, explicitCoverage: false };
}

export function formatCompactionDisplay(summary: string): string {
  return `${COMPACTION_PREFIX}\n${summary.trim()}`;
}

function collapseRepetition(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/(.{2,16}?)\1{4,}/gu, "$1…")
    .trim();
}

function summarizeSingleMessage(message: AgentRunMessage): string {
  const speaker = message.role === "user" ? "用户" : "助手";
  const cleaned = collapseRepetition(message.content);
  if (!cleaned) return "";
  if (cleaned.length <= FULL_MESSAGE_KEEP_CHARS) {
    return `${speaker}：${cleaned.replace(/\n+/g, " / ")}`;
  }

  const head = cleaned.slice(0, 200);
  const tail = cleaned.slice(-180);
  const middle = cleaned.slice(200, Math.max(200, cleaned.length - 180));
  const salientClauses: string[] = [];
  let salientChars = 0;
  for (const rawClause of middle.split(/[。！？!?\n；;]+/)) {
    const clause = rawClause.trim();
    if (!clause || !SALIENT_CLAUSE_PATTERN.test(clause)) continue;
    const clipped = clause.slice(0, 160);
    if (head.includes(clipped) || tail.includes(clipped) || salientClauses.includes(clipped)) continue;
    if (salientChars + clipped.length > 280) break;
    salientClauses.push(clipped);
    salientChars += clipped.length;
  }

  const parts = [head, ...salientClauses, tail].filter(Boolean);
  const combined = parts.join(" … ").replace(/\n+/g, " / ").slice(0, PER_MESSAGE_SUMMARY_CAP);
  return `${speaker}：${combined}`;
}

function mergeRollingSummary(previousSummary: string, addedLines: string[], maxChars: number): string {
  const prevLines = previousSummary
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const allLines: string[] = [];
  const seen = new Set<string>();
  for (const line of [...prevLines, ...addedLines]) {
    if (!line || seen.has(line)) continue;
    seen.add(line);
    allLines.push(line);
  }

  const joined = allLines.join("\n");
  if (joined.length <= maxChars) return joined;

  // Preserve constraint/fact-bearing lines first, then fill remaining budget with the newest lines.
  const salientIndices = new Set<number>();
  let salientBudget = Math.floor(maxChars * 0.55);
  for (let i = 0; i < allLines.length; i++) {
    if (!SALIENT_CLAUSE_PATTERN.test(allLines[i])) continue;
    if (salientBudget - allLines[i].length - 1 < 0) break;
    salientIndices.add(i);
    salientBudget -= allLines[i].length + 1;
  }

  const recentIndices = new Set<number>();
  let recentBudget = maxChars - (Math.floor(maxChars * 0.55) - salientBudget);
  for (let i = allLines.length - 1; i >= 0; i--) {
    if (salientIndices.has(i)) continue;
    if (recentBudget - allLines[i].length - 1 < 0) continue;
    recentIndices.add(i);
    recentBudget -= allLines[i].length + 1;
  }

  return allLines
    .filter((_, idx) => salientIndices.has(idx) || recentIndices.has(idx))
    .join("\n")
    .slice(0, maxChars);
}

function boundTailMessage(message: AgentRunMessage): AgentRunMessage {
  if (message.content.length <= SINGLE_TAIL_MESSAGE_CAP) return message;
  const half = Math.floor((SINGLE_TAIL_MESSAGE_CAP - 32) / 2);
  return {
    ...message,
    content: `${message.content.slice(0, half)}\n…[内容过长已截断]…\n${message.content.slice(-half)}`,
  };
}

/** Normalizes any existing compaction rows in history (including in-memory mock repositories). */
function splitExistingCompaction(history: AgentRunMessage[]): {
  previousSummary: string;
  previousCoversUntilId: number;
  rawMessages: AgentRunMessage[];
} {
  let latestCompaction: AgentRunMessage | null = null;
  for (const item of history) {
    if (item.kind === "compaction") latestCompaction = item;
  }
  if (!latestCompaction) {
    return { previousSummary: "", previousCoversUntilId: 0, rawMessages: history };
  }
  const parsed = parseCompactionContent(latestCompaction.content, latestCompaction.id);
  const rawMessages = history.filter((item) =>
    item.kind !== "compaction"
    && (!parsed.explicitCoverage || item.id === 0 || parsed.coversUntilId <= 0 || item.id > parsed.coversUntilId));
  return {
    previousSummary: parsed.summary,
    previousCoversUntilId: parsed.coversUntilId,
    rawMessages,
  };
}

/**
 * Compacts long or oversized conversation history into a rolling summary while keeping
 * recent turns intact and recording `coversUntilId` so subsequent turns never lose tail context.
 */
export async function compactHistory(
  history: AgentRunMessage[],
  options: CompactHistoryOptions = {},
): Promise<CompactHistoryResult> {
  const messageThreshold = options.messageThreshold ?? COMPACT_MESSAGE_THRESHOLD;
  const charThreshold = options.charThreshold ?? COMPACT_CHAR_THRESHOLD;
  const tailMaxMessages = options.tailMaxMessages ?? TAIL_MAX_MESSAGES;
  const tailCharBudget = options.tailCharBudget ?? TAIL_CHAR_BUDGET;
  const maxSummaryChars = options.maxSummaryChars ?? MAX_SUMMARY_CHARS;

  const { previousSummary, previousCoversUntilId, rawMessages } = splitExistingCompaction(history);
  const normalizedCurrent: AgentRunMessage[] = previousSummary
    ? [
      {
        id: previousCoversUntilId,
        role: "assistant",
        kind: "compaction",
        content: formatCompactionDisplay(previousSummary),
        attachmentsJson: null,
      },
      ...rawMessages,
    ]
    : rawMessages;

  const totalChars = normalizedCurrent.reduce((sum, item) => sum + item.content.length, 0);
  const overCount = normalizedCurrent.length >= messageThreshold && rawMessages.length > tailMaxMessages;
  const overSize = totalChars > charThreshold && rawMessages.length >= 2;

  if (!overCount && !overSize) {
    return {
      compacted: false,
      effectiveHistory: normalizedCurrent.map((item) => item.kind === "compaction" ? item : boundTailMessage(item)),
      serializedCompaction: null,
      coversUntilId: previousCoversUntilId,
      summary: previousSummary || null,
    };
  }

  // Keep up to `tailMaxMessages` recent messages within `tailCharBudget`, always preserving the latest message.
  const desiredTailCount = overCount
    ? Math.min(tailMaxMessages, Math.max(1, rawMessages.length - 20))
    : Math.min(tailMaxMessages, rawMessages.length - 1);

  let splitIndex = rawMessages.length - 1;
  let keptChars = Math.min(rawMessages[splitIndex].content.length, SINGLE_TAIL_MESSAGE_CAP);
  let keptCount = 1;

  for (let idx = rawMessages.length - 2; idx >= 1 && keptCount < desiredTailCount; idx--) {
    const msgChars = rawMessages[idx].content.length;
    if (keptChars + msgChars > tailCharBudget) break;
    keptChars += msgChars;
    keptCount++;
    splitIndex = idx;
  }

  const headToCompact = rawMessages.slice(0, splitIndex);
  const tailToKeep = rawMessages.slice(splitIndex).map(boundTailMessage);
  if (headToCompact.length === 0) {
    return {
      compacted: false,
      effectiveHistory: normalizedCurrent.map((item) => item.kind === "compaction" ? item : boundTailMessage(item)),
      serializedCompaction: null,
      coversUntilId: previousCoversUntilId,
      summary: previousSummary || null,
    };
  }

  const addedLines = headToCompact.map(summarizeSingleMessage).filter(Boolean);
  const fallbackSummary = mergeRollingSummary(previousSummary, addedLines, maxSummaryChars);
  let finalSummary = fallbackSummary;
  if (options.summarizer) {
    try {
      const modelSummary = (await options.summarizer({
        previousSummary,
        messages: headToCompact,
        fallbackSummary,
      }))?.trim();
      if (modelSummary) finalSummary = modelSummary.slice(0, maxSummaryChars);
    } catch {
      finalSummary = fallbackSummary;
    }
  }

  if (!finalSummary) {
    return {
      compacted: false,
      effectiveHistory: normalizedCurrent,
      serializedCompaction: null,
      coversUntilId: previousCoversUntilId,
      summary: previousSummary || null,
    };
  }

  const coversUntilId = headToCompact.reduce(
    (maxId, item) => (item.id > maxId ? item.id : maxId),
    previousCoversUntilId,
  );
  const serializedCompaction = serializeCompactionPayload(coversUntilId, finalSummary);
  const effectiveHistory: AgentRunMessage[] = [
    {
      id: 0,
      role: "assistant",
      kind: "compaction",
      content: formatCompactionDisplay(finalSummary),
      attachmentsJson: null,
    },
    ...tailToKeep,
  ];

  return {
    compacted: true,
    effectiveHistory,
    serializedCompaction,
    coversUntilId,
    summary: finalSummary,
  };
}
