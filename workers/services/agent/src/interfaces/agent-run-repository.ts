export interface AgentConversationRecord {
  id: number;
  userId: number;
  title: string;
  status: string;
  errorMessage: string | null;
  runVersion: number;
  cancelRequested: number;
  planJson: string | null;
  shareToken: string | null;
  isPinned: number;
  lastReadAt: string | null;
  lastCompletedAt: string | null;
  /** UTC start time of the current or most recently started run. */
  runStartedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRunMessage {
  id: number;
  role: "user" | "assistant";
  kind?: string;
  content: string;
  attachmentsJson: string | null;
}

export interface AgentRunEvent {
  id: number;
  eventType: string;
  dataContent: string;
  createdAt?: string;
}

export type AgentSpecialMessageKind = "quiz" | "artifact" | "thought" | "reflection" | "compaction";

export interface AgentToolInvocationStartInput {
  conversationId: number;
  runVersion: number;
  invocationId: string;
  toolName: string;
  argumentsJson: string;
  startedAt?: string;
}

export interface AgentToolInvocationFinishInput {
  conversationId: number;
  runVersion: number;
  invocationId: string;
  toolName?: string;
  argumentsJson?: string;
  status: "SUCCEEDED" | "FAILED" | "CANCELLED";
  resultJson?: string | null;
  errorMessage?: string | null;
}

export interface AgentTurnRepository {
  findOwnedConversation(userId: number, conversationId: number): Promise<AgentConversationRecord | null>;
  claimTurn(userId: number, conversationId: number, content: string, attachments: unknown[]): Promise<number | null>;
  recentMessages(conversationId: number): Promise<AgentRunMessage[]>;
  recentToolResults?(conversationId: number): Promise<unknown[]>;
  appendEvent(conversationId: number, runVersion: number, eventType: string, data: unknown): Promise<number>;
  startToolInvocation?(input: AgentToolInvocationStartInput): Promise<void>;
  finishToolInvocation?(input: AgentToolInvocationFinishInput): Promise<void>;
  saveSpecialMessage(
    userId: number,
    conversationId: number,
    runVersion: number,
    kind: AgentSpecialMessageKind,
    content: unknown,
  ): Promise<void>;
  finishTurn(userId: number, conversationId: number, runVersion: number, answer: string): Promise<{ completeEventId: number }>;
  failTurn(userId: number, conversationId: number, runVersion: number, message: string): Promise<number>;
  requestCancellation?(userId: number, conversationId: number, runVersion: number): Promise<boolean>;
  /** Refreshes updated_at while the turn orchestrator is actively reasoning or streaming so watchdogs do not reclaim live turns. */
  touchTurnLease?(userId: number, conversationId: number, runVersion: number): Promise<void>;
  /** Takes exclusive ownership of one run version before a queued executor starts it; false means another executor owns it. */
  claimRunLease?(userId: number, conversationId: number, runVersion: number): Promise<boolean>;
  /** Returns the lease after a failed attempt so a queue retry can claim the same run version again. */
  releaseRunLease?(userId: number, conversationId: number, runVersion: number): Promise<void>;
  cancelTurn(userId: number, conversationId: number, expectedRunVersion?: number): Promise<AgentConversationRecord | null>;
  isCancellationRequested(userId: number, conversationId: number, runVersion: number): Promise<boolean>;
  listEventsAfter(conversationId: number, runVersion: number, afterEventId: number): Promise<AgentRunEvent[]>;
}
