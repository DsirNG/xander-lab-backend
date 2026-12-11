import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../.test-build/index.js';
import { createAgentRunDispatcher, runAgentRunBatch } from '../.test-build/agent-run-queue.js';

const TURN = { userId: 42, conversationId: 7, runVersion: 4, deepThinking: true, language: { locale: 'en' } };

function delivery(body, attempts = 1) {
  const state = { acks: 0, retries: 0 };
  return {
    body,
    attempts,
    state,
    ack() { state.acks += 1; },
    retry() { state.retries += 1; },
  };
}

const context = { waitUntil() {} };

test('a delivered turn runs once with its own settings and is acknowledged', async () => {
  const calls = [];
  const executor = {
    async claimRunLease(userId, conversationId, runVersion) { calls.push(['lease', userId, conversationId, runVersion]); return true; },
    async releaseRunLease() { calls.push(['release']); },
    async executeTurn(userId, conversationId, runVersion, sink, deepThinking, _abort, language) {
      sink(99, 'answer_delta', 'ignored by the queue');
      calls.push(['execute', userId, conversationId, runVersion, deepThinking, language]);
      return { ok: true };
    },
  };
  const message = delivery(TURN);
  await runAgentRunBatch({ queue: 'dinqor-agent-runs', messages: [message] }, executor, context);

  assert.deepEqual(calls, [['lease', 42, 7, 4], ['execute', 42, 7, 4, true, { locale: 'en' }]]);
  assert.equal(message.state.acks, 1);
  assert.equal(message.state.retries, 0);
});

test('a duplicate delivery loses the lease and is acknowledged without running twice', async () => {
  let leases = 0;
  const executions = [];
  const executor = {
    async claimRunLease() { leases += 1; return leases === 1; },
    async releaseRunLease() {},
    async executeTurn(_userId, _conversationId, runVersion) { executions.push(runVersion); return { ok: true }; },
  };
  const first = delivery(TURN);
  const second = delivery(TURN);
  await runAgentRunBatch({ queue: 'dinqor-agent-runs', messages: [first, second] }, executor, context);

  assert.deepEqual(executions, [4]);
  assert.equal(first.state.acks, 1);
  assert.equal(second.state.acks, 1);
  assert.equal(second.state.retries, 0);
});

test('malformed deliveries are dropped instead of poisoning the batch', async () => {
  let executions = 0;
  const executor = {
    async claimRunLease() { return true; },
    async releaseRunLease() {},
    async executeTurn() { executions += 1; return { ok: true }; },
  };
  const bodies = [
    null, 'text', [], [1, 2],
    { userId: 0, conversationId: 7, runVersion: 4, deepThinking: false },
    { userId: 42, conversationId: 7, runVersion: 4 },
    { userId: '42', conversationId: 7, runVersion: 4, deepThinking: false },
  ];
  const messages = bodies.map((body) => delivery(body));
  await runAgentRunBatch({ queue: 'dinqor-agent-runs', messages }, executor, context);

  assert.equal(executions, 0);
  for (const message of messages) {
    assert.equal(message.state.acks, 1);
    assert.equal(message.state.retries, 0);
  }
});

test('a delivery that throws gives the lease back and retries so the turn is not lost', async () => {
  const calls = [];
  const executor = {
    async claimRunLease() { calls.push('lease'); return true; },
    async releaseRunLease() { calls.push('release'); },
    async executeTurn() { throw new Error('d1 unavailable'); },
  };
  const message = delivery(TURN, 2);
  await runAgentRunBatch({ queue: 'dinqor-agent-runs', messages: [message] }, executor, context);

  assert.deepEqual(calls, ['lease', 'release']);
  assert.equal(message.state.retries, 1);
  assert.equal(message.state.acks, 0);
});

test('the dispatcher only queues when the transport is enabled and a producer is bound', async () => {
  const sent = [];
  const producer = { async send(body) { sent.push(body); } };
  const enqueue = (dispatcher) => dispatcher.enqueue(TURN);

  const inline = createAgentRunDispatcher({});
  assert.equal(inline.mode, 'inline');
  assert.equal(await enqueue(inline), false);

  const noBinding = createAgentRunDispatcher({ AGENT_RUN_TRANSPORT: 'queue' });
  assert.equal(noBinding.mode, 'inline');
  assert.equal(await enqueue(noBinding), false);

  const explicitInline = createAgentRunDispatcher({ AGENT_RUN_TRANSPORT: 'inline', AGENT_RUNS: producer });
  assert.equal(explicitInline.mode, 'inline');
  assert.equal(await enqueue(explicitInline), false);
  assert.deepEqual(sent, []);

  // A bound producer means queue execution even without the variable: a missing var must
  // never silently send long turns back into the request lifetime.
  const boundOnly = createAgentRunDispatcher({ AGENT_RUNS: producer });
  assert.equal(boundOnly.mode, 'queue');
  assert.equal(await enqueue(boundOnly), true);

  const queued = createAgentRunDispatcher({ AGENT_RUN_TRANSPORT: 'queue', AGENT_RUNS: producer });
  assert.equal(queued.mode, 'queue');
  assert.equal(await enqueue(queued), true);

  assert.deepEqual(sent, [TURN, TURN]);
});

test('the worker exports a queue handler so enqueued turns are actually consumed', () => {
  assert.equal(typeof worker.fetch, 'function');
  assert.equal(typeof worker.queue, 'function');
});

test('the deployed config pairs the run queue producer with a consumer that drains it', () => {
  // Comments in this file are full-line only, so stripping those lines leaves valid JSON.
  const raw = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')
    .replace(/^\s*\/\/.*$/gm, '');
  const config = JSON.parse(raw);
  const producers = config.queues?.producers ?? [];
  const consumers = config.queues?.consumers ?? [];

  const producer = producers.find((entry) => entry.binding === 'AGENT_RUNS');
  assert.ok(producer, 'AGENT_RUNS producer binding is required');
  const consumer = consumers.find((entry) => entry.queue === producer.queue);
  assert.ok(consumer, `no consumer drains ${producer.queue}, so queued turns would never run`);
  assert.equal(consumer.max_batch_timeout, 0, 'a turn must start immediately, not after a batch window');
});
