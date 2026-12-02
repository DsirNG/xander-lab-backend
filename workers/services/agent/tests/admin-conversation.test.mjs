import assert from "node:assert/strict";
import test from "node:test";
import { testD1 } from "../../../scripts/test-d1.mjs";
import { D1AdminConversationMapper } from "../.test-build/mappers/d1-admin-conversation-mapper.js";
import { AdminConversationService, redactDiagnostic } from "../.test-build/services/admin-conversation-service.js";
import { handleAdminConversationRequest } from "../.test-build/controllers/admin-conversation-controller.js";

test("admin diagnostics read another owner's messages with stable cursors, tool pairing and redaction", async () => {
  const db = testD1(new URL("../migrations/", import.meta.url));
  try {
    db.sqlite.exec(`INSERT INTO agent_conversation(id,user_id,title,share_token) VALUES(275,3,'Support case','NEVER_RETURN_SHARE_TOKEN'),(276,4,'Other case',NULL);
      INSERT INTO agent_message(id,conversation_id,run_version,role,kind,content,invocation_id) VALUES
      (1,275,1,'user','message','Make the article shorter',NULL),
      (2,275,1,'assistant','answer','I will shorten it',NULL),
      (3,275,1,'tool','tool_result','{"authorization":"Bearer SECRET","api_key":"HIDDEN","nested":{"refresh_token":"HIDDEN"}}','call-1'),
      (4,276,1,'user','message','OTHER_PRIVATE',NULL);
      INSERT INTO agent_tool_invocation(conversation_id,run_version,invocation_id,tool_name,arguments_json,result_json,status)
      VALUES(275,1,'call-1','read_article','{"id":17}','{"ok":true}','SUCCEEDED');
      INSERT INTO agent_event(conversation_id,run_version,event_type,data_content) VALUES(275,1,'tool_end','{"invocationId":"call-1"}');`);
    const service = new AdminConversationService(new D1AdminConversationMapper(db.binding));
    const request = (suffix = "", role = "ADMIN", method = "GET") => new Request(`https://test/api/admin/agent-conversations/275${suffix}`, {
      method, headers: role ? { "x-user-id": "8", "x-user-role": role } : {},
    });
    assert.equal((await handleAdminConversationRequest(request("", ""), service)).status, 401);
    assert.equal((await handleAdminConversationRequest(request("", "USER"), service)).status, 403);
    assert.equal((await handleAdminConversationRequest(request("", "ADMIN", "POST"), service)).status, 405);
    for (const suffix of ["?limit=51", "?afterId=-1", "?untilId=1e3", "?section=other", "?limit=0", "?afterId=9007199254740992"])
      assert.equal((await handleAdminConversationRequest(request(suffix), service)).status, 400);
    const response = await handleAdminConversationRequest(request("?limit=1"), service);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const { data } = await response.json();
    assert.equal(data.conversation.userId, 3);
    assert.equal(data.counts.messages, 3);
    assert.equal(data.records[0].content, "Make the article shorter");
    assert.equal(data.nextAfterId, 1);
    db.sqlite.exec(`INSERT INTO agent_message(id,conversation_id,role,kind,content) VALUES(5,275,'user','message','ARRIVED_LATER');`);
    const page = await service.inspect(275, { section: "messages", afterId: 1, untilId: data.upperIds.messages, limit: 50 });
    assert.equal(page.records.length, 2);
    const serialized = JSON.stringify(page);
    for (const secret of ["SECRET", "HIDDEN", "OTHER_PRIVATE", "ARRIVED_LATER", "NEVER_RETURN_SHARE_TOKEN"]) assert.equal(serialized.includes(secret), false);
    assert.ok(serialized.includes("REDACTED"));
    const tools = await service.inspect(275, { section: "invocations", afterId: 0, untilId: null, limit: 50 });
    assert.equal(tools.records[0].invocationId, "call-1");
    assert.equal(tools.records[0].result_json, '{"ok":true}');
    const events = await service.inspect(275, { section: "events", afterId: 0, untilId: null, limit: 50 });
    assert.equal(events.records[0].eventType, "tool_end");
    db.sqlite.prepare("INSERT INTO agent_message(conversation_id,role,kind,content) VALUES(275,'user','message',?)").run("x".repeat(70000));
    const large = await service.inspect(275, { section: "messages", afterId: 5, untilId: null, limit: 50 });
    assert.equal(large.records[0].content.length, 65536);
    assert.equal(large.records[0].truncated, 1);
    assert.equal((await handleAdminConversationRequest(new Request("https://test/api/admin/agent-conversations/999", { headers: { "x-user-id": "8", "x-user-role": "ADMIN" } }), service)).status, 404);
  } finally { db.close(); }
});

test("diagnostic text removes credential-bearing URLs and headers", () => {
  const value = redactDiagnostic({ content: "Bearer abcdef https://oss.test/a?OSSAccessKeyId=secret&Signature=hidden&name=article", args: '{"headers":{"Cookie":"session=x"},"accessToken":"token-value"}' });
  const text = JSON.stringify(value);
  for (const secret of ["abcdef", "=secret", "=hidden", "session=x", "token-value"]) assert.equal(text.includes(secret), false);
  assert.ok(text.includes("name=article"));
});
