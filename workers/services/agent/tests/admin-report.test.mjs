import assert from "node:assert/strict";
import test from "node:test";
import { adminReportQuery } from "@dinqor/worker-runtime";
import { testD1 } from "../../../scripts/test-d1.mjs";
import { D1AdminReportMapper } from "../.test-build/mappers/d1-admin-report-mapper.js";
import { AdminReportService } from "../.test-build/services/admin-report-service.js";
import { handleAdminReportRequest } from "../.test-build/controllers/admin-report-controller.js";
test("operational metadata is paginated and filtered without disclosing private content", async () => {
  const db = testD1(new URL("../migrations/", import.meta.url));
  try {
    db.sqlite
      .exec(`INSERT INTO agent_conversation(id,user_id,title) VALUES(1,2,'private title'),(2,3,'private other');
 INSERT INTO agent_message(conversation_id,role,kind,content) VALUES(1,'user','message','PRIVATE PROMPT'),(2,'user','message','OTHER PRIVATE');
 INSERT INTO agent_tool_invocation(conversation_id,run_version,invocation_id,tool_name,arguments_json,status) VALUES(1,1,'one','search_web','{"query":"PRIVATE"}','SUCCEEDED'),(2,1,'two','other_tool','{}','FAILED')`);
    const mapper = new D1AdminReportMapper(db.binding),
      q = adminReportQuery(new URL("https://test?days=30"));
    const all = await mapper.report(q);
    assert.equal(all.summary.activeUsers, 2);
    assert.equal(all.total, 2);
    assert.equal((await mapper.report({ ...q, scope: "search" })).total, 1);
    const filtered = await mapper.report({
      ...q,
      userId: 2,
      size: 1,
      offset: 0,
    });
    assert.equal(filtered.total, 1);
    assert.equal(filtered.records.length, 1);
    assert.equal(filtered.records[0].userId, 2);
    assert.equal(JSON.stringify(all).includes("PRIVATE"), false);
    const service = new AdminReportService(mapper),
      req = () => new Request("https://test/api/admin/operations/agent");
    assert.equal((await handleAdminReportRequest(req(), service)).status, 401);
    assert.equal(
      (
        await handleAdminReportRequest(
          new Request(req(), {
            headers: { "x-user-id": "2", "x-user-role": "USER" },
          }),
          service,
        )
      ).status,
      403,
    );
    const response = await handleAdminReportRequest(
      new Request(req(), {
        headers: { "x-user-id": "1", "x-user-role": "ADMIN" },
      }),
      service,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
  } finally {
    db.close();
  }
});
