import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import { AgentRunService } from "../.test-build/services/agent-run-service.js";
import { AgentWebResearchService, DEEP_WEB_RESEARCH_BUDGET, WEB_RESEARCH_BUDGET } from "../.test-build/services/agent-web-research-service.js";

afterEach(() => mock.restoreAll());

test("multiple delegate_subtask calls in one step execute concurrently with isolated billing keys", async () => {
  const state = {
    conversation: { id: 7, userId: 42, status: "ready", runVersion: 0 },
    messages: [],
    events: [],
    nextId: 1,
  };
  const repo = {
    async findOwnedConversation() { return { ...state.conversation }; },
    async claimTurn(_u, _c, content) {
      state.conversation.status = "running";
      state.conversation.runVersion += 1;
      state.messages.push({ id: 1, role: "user", content });
      return state.conversation.runVersion;
    },
    async recentMessages() { return state.messages; },
    async appendEvent(conversationId, runVersion, eventType, data) {
      const id = state.nextId++;
      state.events.push({ id, conversationId, runVersion, eventType, data });
      return id;
    },
    async startToolInvocation() { return true; },
    async finishToolInvocation() {},
    async saveSpecialMessage() {},
    async finishTurn(_u, conversationId, runVersion, answer) {
      state.conversation.status = "ready";
      state.messages.push({ id: 2, role: "assistant", content: answer });
      const id = state.nextId++;
      state.events.push({ id, conversationId, runVersion, eventType: "complete", data: { status: "ready" } });
      return { completeEventId: id };
    },
    async failTurn() { return 1; },
    async cancelTurn() { return null; },
    async isCancellationRequested() { return false; },
    async listEventsAfter() { return []; },
  };

  let inFlightQueries = 0;
  let maxConcurrentQueries = 0;
  const charges = [];
  const contentTools = {
    async execute(_userId, name, args) {
      inFlightQueries++;
      maxConcurrentQueries = Math.max(maxConcurrentQueries, inFlightQueries);
      await new Promise((resolve) => setTimeout(resolve, 25));
      inFlightQueries--;
      return {
        data: { matched: name, search: args.search },
        answer: `Found ${name} for ${args.search}`,
      };
    },
  };

  const service = new AgentRunService(
    repo,
    { async candidates() { return { managed: true, endpoints: [{ providerId: 1, baseUrl: "https://api.openai.com/v1", apiKey: "sk-test", model: "gpt-4.1", apiStyle: "RESPONSES" }] }; } },
    { async ensureAvailable() { return true; }, async chargeTokens(c) { charges.push(c); } },
    ...Array(9).fill(undefined),
    contentTools,
  );

  mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    const inputText = JSON.stringify(body.input);
    let events;
    if (body.instructions.includes("只读取证子智能体")) {
      const isPosts = inputText.includes("调研历史博客");
      if (!inputText.includes("Found query_")) {
        const toolName = isPosts ? "query_posts" : "query_plans";
        const search = isPosts ? "D1" : "Weekly";
        events = [
          { type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: `sub_${toolName}`, name: toolName, arguments: "" } },
          { type: "response.function_call_arguments.done", output_index: 0, call_id: `sub_${toolName}`, name: toolName, arguments: JSON.stringify({ search }) },
          { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 3 } } },
        ];
      } else {
        events = [
          { type: "response.output_text.delta", delta: isPosts ? "子结论A：已有 D1 历史文章。" : "子结论B：已有 Weekly 计划。" },
          { type: "response.completed", response: { usage: { input_tokens: 12, output_tokens: 4 } } },
        ];
      }
    } else if (!inputText.includes("Tool output for call_id=")) {
      // Parent step 1: dispatch 2 subtasks in parallel!
      events = [
        { type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "del_1", name: "delegate_subtask", arguments: "" } },
        { type: "response.function_call_arguments.done", output_index: 0, call_id: "del_1", name: "delegate_subtask", arguments: JSON.stringify({ objective: "调研历史博客", tools: ["query_posts"] }) },
        { type: "response.output_item.added", output_index: 1, item: { type: "function_call", call_id: "del_2", name: "delegate_subtask", arguments: "" } },
        { type: "response.function_call_arguments.done", output_index: 1, call_id: "del_2", name: "delegate_subtask", arguments: JSON.stringify({ objective: "调研发文计划", tools: ["query_plans"] }) },
        { type: "response.completed", response: { usage: { input_tokens: 20, output_tokens: 8 } } },
      ];
    } else {
      assert.match(inputText, /子结论A/);
      assert.match(inputText, /子结论B/);
      events = [
        { type: "response.output_text.delta", delta: "综合两路并发调研：已有 D1 博客与 Weekly 计划。" },
        { type: "response.completed", response: { usage: { input_tokens: 30, output_tokens: 10 } } },
      ];
    }
    return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  });

  const v = await service.claimTurn(42, 7, "同时帮我查历史博客和发文计划", []);
  const res = await service.executeTurn(42, 7, v, () => {}, true);
  assert.deepEqual(res, { ok: true });
  assert.equal(maxConcurrentQueries, 2, "Subtask read-only queries must run concurrently");
  const bizKeys = charges.map((c) => c.bizKey);
  assert.equal(new Set(bizKeys).size, bizKeys.length, `Billing keys must be unique: ${bizKeys.join(", ")}`);
  assert.ok(bizKeys.includes("conv:7:run:1:subtask:p1:1"));
  assert.ok(bizKeys.includes("conv:7:run:1:subtask:p2:1"));
  assert.ok(!bizKeys.some((k) => k.includes("delegate-synthesis")), "Parallel subtasks skip redundant child synthesis");
  const subtaskEvents = state.events.filter((e) => e.eventType === "tool_result" && e.data.tool === "delegate_subtask");
  assert.equal(subtaskEvents.length, 2);
  assert.notEqual(subtaskEvents[0].data.invocationId, subtaskEvents[1].data.invocationId);
  assert.equal(state.messages.at(-1).content, "综合两路并发调研：已有 D1 博客与 Weekly 计划。");
});

test("deepThinking unlocks expanded web research search and page-read budgets", async () => {
  const service = new AgentWebResearchService({
    async search(input) { return [{ title: input.query, url: `https://docs.openai.com/${encodeURIComponent(input.query)}`, snippet: "ok" }]; },
    async read(url) { return { url, content: "content ".repeat(300) }; },
  });
  const standard = service.createSession();
  const deep = service.createSession({ deepThinking: true });
  assert.deepEqual(standard.budget, WEB_RESEARCH_BUDGET);
  assert.deepEqual(deep.budget, DEEP_WEB_RESEARCH_BUDGET);

  const signal = new AbortController().signal;
  for (let i = 0; i < 6; i++) {
    const res = await deep.search({ query: `topic-${i}` }, signal);
    assert.equal(res.results.length, 1);
  }
  for (let i = 0; i < 8; i++) {
    const res = await deep.read({ url: `https://docs.openai.com/page-${i}` }, signal);
    assert.equal(res.results.length, 1);
  }
});
