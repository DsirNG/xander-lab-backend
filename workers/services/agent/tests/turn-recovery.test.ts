import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { TestD1 } from './support/d1.js';
import { D1AgentRunMapper } from '../src/mappers/d1-agent-run-mapper.js';
import assert from 'node:assert/strict';
import { call, turnFixture } from './support/turn-fixture.js';
import { runAgentRunBatch } from '../src/agent-run-queue.js';
import { D1AgentToolApprovalMapper } from '../src/mappers/d1-agent-tool-approval-mapper.js';
import { planAction } from '../src/services/agent-tool-batch.js';

function message() {
  return { userId: 42, conversationId: 7, runVersion: 1, deepThinking: false, language: {locale: 'en' as const} };
}
const old = `UPDATE agent_conversation SET run_lease_at='2020-01-01T00:00:00.000Z', updated_at='2020-01-01T00:00:00.000Z'`;
const intent = { conversationId: 7, runVersion: 1, invocationId: 'claim', toolName: 'create_blog_draft', argumentsJson: '{}' };

test('expiry fences previous writer, approval creation, terminal events, release and heartbeat', async t => {
  const { db, repo } = turnFixture(t);
  await repo.claimTurn(42, 7, 'do it', []);
  assert.ok(await repo.claimRunLease(42, 7, 1, 'first'));
  const first = repo.withLease('first');
  assert.equal(await repo.claimRunLease(42, 7, 1, 'active-duplicate'), false);
  db.raw.exec(old);
  assert.ok(await repo.claimRunLease(42, 7, 1, 'second'));
  await first.touchTurnLease(42, 7, 1);
  await repo.releaseRunLease(42, 7, 1, 'first');
  assert.equal(await first.isCancellationRequested(42, 7, 1), true);
  assert.equal(await first.startToolInvocation(intent), false);
  const approvals = new D1AgentToolApprovalMapper(db as any);
  assert.equal(await approvals.createPendingApproval({ ...intent, userId: 42, leaseOwner: 'first',
    requestFingerprint: 'stale', summaryJson: '{}', toolName: 'publish_post' }), null);
  assert.equal(db.raw.prepare('SELECT count(*) n FROM agent_approval').get()?.n, 0);
  await assert.rejects(first.appendEvent(7, 1, 'answer_delta', 'stale'));
  await assert.rejects(first.finishTurn(42, 7, 1, 'stale'));
  assert.equal(await first.failTurn(42, 7, 1, 'stale'), 0);
  assert.equal(await first.saveToolBatch(42, 7, 1, 'bad'), false);
  assert.equal(db.raw.prepare('SELECT run_lease_owner FROM agent_conversation').get()?.run_lease_owner, 'second');
  assert.equal(db.raw.prepare('SELECT run_lease_generation FROM agent_conversation').get()?.run_lease_generation, 2);
  await repo.withLease('second').finishTurn(42, 7, 1, 'winner');
  assert.deepEqual((await repo.listEventsAfter(7, 1, 0)).map(e => e.eventType), ['complete']);
});

for (const phase of ['before-model', 'after-write', 'uncertain'] as const) {
  test(`queue recovers ${phase} without replaying an external write`, async t => {
    const { db, repo, runs } = turnFixture(t);
    const dispatch = { deepThinking: false, language: {locale: 'en' as const} };
    await repo.claimTurn(42, 7, 'make a draft', [], { dispatch });
    await repo.claimRunLease(42, 7, 1, 'crashed');
    const worker = repo.withLease('crashed');
    if (phase !== 'before-model') {
      const planned = await planAction(7, 1, call('create_blog_draft', {title: 'title', content: 'article'}), 0);
      await worker.saveToolBatch(42, 7, 1, JSON.stringify({schema:1, actions:[planned.action], signatures:[planned.signature], callsExecuted:1, mutationRevision:1, ...dispatch}));
      const action = {...intent, invocationId:planned.action.invocationId};
      await worker.startToolInvocation(action);
      if (phase === 'after-write') await worker.finishToolInvocation({...action, status:'SUCCEEDED', resultJson:'{"postId":88}'});
    }
    db.raw.exec(old);
    const service = runs(['done']);
    let ack = 0, retry = 0;
    await runAgentRunBatch({queue:'test', messages:[{body:message(), ack(){ack++}, retry(){retry++}}]},
      {runs:service, approvals:{} as any}, {waitUntil(){}});
    assert.equal(ack, 1);
    assert.equal(retry, 0);
    assert.equal((await repo.findOwnedConversation(42, 7))!.status, phase === 'uncertain' ? 'failed' : 'ready');
    const expected = phase === 'before-model' ? [] : [phase === 'after-write' ? 'SUCCEEDED' : 'UNKNOWN'];
    assert.deepEqual(db.raw.prepare('SELECT status FROM agent_tool_invocation').all().map(row => row.status), expected);
    if (phase === 'uncertain') {
      assert.equal((service as any).callModel.mock.callCount(), 0);
      const events = await repo.listEventsAfter(7, 1, 0);
      assert.deepEqual(events.map(e => e.eventType), ['tool_unknown', 'error']);
    }
    if (phase === 'after-write') {
      const args = (service as any).callModel.mock.calls[0].arguments;
      assert.match(JSON.stringify(args[1]), /postId.*88/);
      assert.deepEqual(args[4], []);
    }
  });
}

test('an interrupted handoff remains dispatchable until acknowledged, with original language and reasoning settings', async t => {
  const { db, repo, runs } = turnFixture(t);
  const service = runs([]);
  await repo.claimTurn(42, 7, 'queued', [], { dispatch: { language:{ locale:'en' }, deepThinking:true } });
  db.raw.exec("UPDATE agent_turn SET created_at='2020-01-01T00:00:00.000Z'");
  const sent: unknown[] = [];
  await service.redispatchPending({mode:'queue', async enqueue(){ throw new Error('offline'); }});
  const queue = {mode:'queue' as const, async enqueue(m: unknown){ sent.push(m); return true; }};
  await service.redispatchPending(queue);
  await service.redispatchPending(queue);
  assert.deepEqual(sent, [{...message(), deepThinking:true}]);
});


test('a lost retry receipt closes the attempt, not its already failed parent', async t => {
  const { db, repo, runs } = turnFixture(t);
  await repo.claimTurn(42, 7, 'publish', []);
  await repo.claimRunLease(42, 7, 1, 'old');
  const worker = repo.withLease('old');
  const parent = { ...intent, toolName: 'publish_post' };
  await worker.startToolInvocation(parent);
  await worker.finishToolInvocation({ ...parent, status: 'FAILED' });
  await worker.startToolInvocation({ ...parent, invocationId: 'retry', parentInvocationId: parent.invocationId });
  db.raw.exec(old);
  assert.ok(await repo.claimRunLease(42, 7, 1, 'new'));
  const result = await runs([]).executeTurn(42, 7, 1, () => {}, false, undefined, {}, undefined, undefined, 'new');
  assert.equal(result.ok, false);
  assert.deepEqual(db.raw.prepare('SELECT status FROM agent_tool_invocation ORDER BY id').all().map(r => r.status), ['FAILED', 'UNKNOWN']);
  assert.equal((await repo.recentToolResults(7) as any[])[0].invocationId, 'retry');
});

test('a takeover starts only the unclaimed suffix of a checkpoint and retires its payload', async t => {
  const { db, repo, runs } = turnFixture(t);
  const dispatch = { deepThinking: false, language: {locale: 'en' as const} };
  await repo.claimTurn(42, 7, 'two drafts', [], { dispatch });
  await repo.claimRunLease(42, 7, 1, 'old');
  const worker = repo.withLease('old');
  const plans = await Promise.all(['first', 'second'].map((title, i) =>
    planAction(7, 1, call('create_blog_draft', {title, content: 'body'}), i)));
  await worker.saveToolBatch(42, 7, 1, JSON.stringify({schema: 1, actions: plans.map(p => p.action),
    signatures: plans.map(p => p.signature), callsExecuted: 2, mutationRevision: 2, ...dispatch}));
  const first = {...intent, invocationId: plans[0].action.invocationId};
  await worker.startToolInvocation(first);
  await worker.finishToolInvocation({...first, status: 'SUCCEEDED', resultJson: '{"postId":88}'});
  db.raw.exec(old);
  await repo.claimRunLease(42, 7, 1, 'new');
  const writes: string[] = [];
  const service = runs(['done'], {async execute(_user: number, _tool: string, _args: unknown, key: string) {
    writes.push(key); return {data: {postId: 89}, answer: 'saved'};
  }} as any);
  const result = await service.executeTurn(42, 7, 1, () => {}, false, undefined, {}, undefined, undefined, 'new');
  assert.equal(result.ok, true);
  assert.deepEqual(writes, [plans[1].action.invocationId]);
  assert.equal(db.raw.prepare('SELECT count(*) n FROM agent_turn WHERE batch_json IS NULL AND dispatch_json IS NULL').get()?.n, 1);
});

for (const reason of ['cancel', 'timeout']) {
  test(`an interrupted external write is not reported as a definite failure on ${reason}`, async t => {
    const { db, repo } = turnFixture(t);
    await repo.claimTurn(42, 7, 'draft', []);
    await repo.startToolInvocation(intent);
    if (reason === 'cancel') await repo.cancelTurn(42, 7, 1);
    else {
      db.raw.exec("UPDATE agent_conversation SET run_started_at='2020-01-01T00:00:00.000Z', updated_at='2020-01-01T00:00:00.000Z'");
      const row = await repo.findOwnedConversation(42, 7);
      assert.equal(row?.status, 'failed');
      assert.match(row?.errorMessage ?? '', /核对/);
    }
    assert.equal(db.raw.prepare('SELECT status FROM agent_tool_invocation').get()?.status, 'UNKNOWN');
    const receipts = await repo.recentToolResults(7) as any[];
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].result.outcomeUnknown, true);
  });
}

test('upgrading a populated 0024 database preserves history and never invents dispatch intent', async t => {
  const dir = new URL('../migrations/', import.meta.url);
  const migrations = readdirSync(dir).filter(name => name.endsWith('.sql')).sort();
  const read = (name: string) => readFileSync(new URL(name, dir), 'utf8');
  const db = new TestD1(migrations.filter(name => name < '0025').map(read).join('\n'));
  t.after(() => db.raw.close());
  db.raw.exec(`INSERT INTO agent_conversation(id,user_id,title,status,run_version) VALUES
    (1,42,'closed','ready',8), (2,42,'active','running',9), (3,42,'waiting','awaiting_approval',12);
    INSERT INTO agent_message(conversation_id,run_version,role,kind,content) VALUES (1,8,'user','message','old');
    INSERT INTO agent_tool_invocation(conversation_id,run_version,invocation_id,tool_name,arguments_json,status)
      VALUES (3,12,'existing','publish_post','{}','WAITING_APPROVAL');`);
  for (const name of migrations.filter(name => name >= '0025' && name < '0028')) db.raw.exec(read(name));
  const repo = new D1AgentRunMapper(db as any);
  assert.deepEqual(db.raw.prepare('SELECT conversation_id FROM agent_turn ORDER BY conversation_id').all().map(r => r.conversation_id), [2, 3]);
  assert.equal((await repo.recentMessages(1))[0].content, 'old');
  assert.equal(db.raw.prepare('SELECT status FROM agent_tool_invocation').get()?.status, 'WAITING_APPROVAL');
  assert.ok(await repo.saveToolBatch(42, 2, 9, 'checkpoint'));
  assert.equal(await repo.loadToolBatch(42, 2, 9), 'checkpoint');
  assert.deepEqual(await repo.pendingDispatches(), []);
  assert.deepEqual(await repo.pendingApprovalDispatches(), []);
  assert.equal(await repo.claimTurn(42, 1, 'new', []), 9);
});
