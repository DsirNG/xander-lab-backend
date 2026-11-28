import assert from "node:assert/strict";
import test from "node:test";
import { handleRuntimeSettings, resolveRuntimeSettings, SETTINGS_FIELDS } from "@dinqor/worker-runtime/settings";
import { testD1 } from "../../../scripts/test-d1.mjs";
import coreWorker from "../.test-build/index.js";
import { signJwtToken } from "../.test-build/auth.js";
const key = Buffer.alloc(32, 91).toString("base64");
const request = (owner, input, role = "ADMIN") => new Request(`https://test/api/admin/runtime-settings/${owner}`, {
  headers: { "x-user-id": "1", "x-user-role": role, "content-type": "application/json" },
  ...(input ? { method: "PUT", body: JSON.stringify(input) } : {}),
});
test("runtime configuration is encrypted, audited, revision guarded and isolated to its owning service", async () => {
  for (const owner of Object.keys(SETTINGS_FIELDS)) {
    const db = testD1(new URL(`../../${owner}/migrations/`, import.meta.url));
    try {
      const env = { DB: db.binding, RUNTIME_SETTINGS_ENABLED: "true", RUNTIME_SETTINGS_ENCRYPTION_KEY: key, ALIYUN_OSS_ACCESS_KEY_SECRET: "environment-secret" };
      const name = owner === "payment" ? "ALIPAY_PRIVATE_KEY" : "ALIYUN_OSS_ACCESS_KEY_SECRET";
      let view = await (await handleRuntimeSettings(request(owner), env, owner)).json();
      assert.equal(view.data.revision, 0);
      assert.equal(JSON.stringify(view).includes("environment-secret"), false);
      if (name === "ALIYUN_OSS_ACCESS_KEY_SECRET") {
        const secretField = view.data.fields.find((f) => f.key === name);
        assert.equal(secretField.value, "");
        assert.equal(secretField.maskedValue, "envi••••cret");
      }
      const input = { revision: 0, values: { [name]: "write-only-secret" }, reset: [] };
      const saved = await handleRuntimeSettings(request(owner, input), env, owner);
      assert.equal(saved.status, 200);
      assert.equal(saved.headers.get("cache-control"), "no-store");
      const savedBody = await saved.json();
      assert.equal(JSON.stringify(savedBody).includes("write-only-secret"), false);
      assert.equal(savedBody.data.fields.find((f) => f.key === name).maskedValue, "writ••••cret");
      assert.equal((await resolveRuntimeSettings(env, owner))[name], "write-only-secret");
      assert.equal(env[name], name === "ALIYUN_OSS_ACCESS_KEY_SECRET" ? "environment-secret" : undefined);
      const row = db.sqlite.prepare("SELECT * FROM admin_runtime_settings").get();
      assert.equal(row.encrypted_values.includes("write-only-secret"), false);
      assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM admin_runtime_settings_audit").get().n, 1);
      assert.equal((await handleRuntimeSettings(request(owner, input), env, owner)).status, 409);
      assert.equal((await handleRuntimeSettings(request(owner, { revision: 1, values: { JWT_SECRET: "forbidden" }, reset: [] }), env, owner)).status, 400);
      assert.equal((await handleRuntimeSettings(request(owner, { revision: 1, values: { [name]: "" }, reset: [] }), env, owner)).status, 200);
      assert.equal((await resolveRuntimeSettings(env, owner))[name], "");
      assert.equal((await handleRuntimeSettings(request(owner, { revision: 2, values: {}, reset: [name] }), env, owner)).status, 200);
      assert.equal((await resolveRuntimeSettings(env, owner))[name], env[name]);
      assert.equal((await handleRuntimeSettings(request(owner, undefined, "USER"), env, owner)).status, 403);
      const wrong = { ...env, RUNTIME_SETTINGS_ENCRYPTION_KEY: Buffer.alloc(32, 12).toString("base64") };
      await assert.rejects(resolveRuntimeSettings(wrong, owner));
    } finally { db.close(); }
  }
});
test("configuration bounds, JSON formatting, concurrent first saves and missing encryption fail safely", async () => {
  const db = testD1(new URL("../migrations/", import.meta.url));
  try {
    const env = { DB: db.binding, RUNTIME_SETTINGS_ENABLED: "true", RUNTIME_SETTINGS_ENCRYPTION_KEY: key };
    for (const values of [{ BILLING_GRANT_REGISTER: "-1" }, { BILLING_ENABLED: "maybe" }, { BILLING_MODEL_PRICES_JSON: "invalid" }]) {
      assert.equal((await handleRuntimeSettings(request("core", { revision: 0, values, reset: [] }), env, "core")).status, 400);
    }
    const input = { revision: 0, values: { BILLING_MODEL_PRICES_JSON: '{\n "model": {}\n}', BILLING_GRANT_REGISTER: "2000" }, reset: [] };
    const responses = await Promise.all([1, 2].map(() => handleRuntimeSettings(request("core", input), env, "core")));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    assert.equal((await resolveRuntimeSettings(env, "core")).BILLING_GRANT_REGISTER, "2000");
    const failed = await handleRuntimeSettings(request("core", { revision: 1, values: { BILLING_ENABLED: "false" }, reset: [] }), { ...env, RUNTIME_SETTINGS_ENCRYPTION_KEY: "" }, "core");
    assert.equal(failed.status, 503);
    assert.equal(db.sqlite.prepare("SELECT revision FROM admin_runtime_settings").get().revision, 1);
  } finally { db.close(); }
});
test("Core ignores projected admin headers, validates live bearer identity and applies billing changes", async () => {
  const db = testD1(new URL("../migrations/", import.meta.url));
  try {
    db.sqlite.exec("INSERT INTO sys_user(id,username,role) VALUES(1,'admin','ADMIN'),(2,'user','USER')");
    const env = { DB: db.binding, INTERNAL_SERVICE_TOKEN: "service", JWT_SECRET: "runtime-settings-test-secret-with-32-bytes", RUNTIME_SETTINGS_ENABLED: "true", RUNTIME_SETTINGS_ENCRYPTION_KEY: key };
    const call = (path, token, input) => coreWorker.fetch(new Request(`https://core.test/api/admin/${path}`, {
      headers: { "x-dinqor-service-token": "service", "x-user-id": "1", "x-user-role": "ADMIN", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(input ? { method: "PUT", body: JSON.stringify(input) } : {}),
    }), env, { waitUntil() {} });
    assert.equal((await call("runtime-settings/core")).status, 401);
    const user = await signJwtToken("2", env.JWT_SECRET, { role: "USER", ver: 0, type: "access" }, 600);
    assert.equal((await call("runtime-settings/core", user)).status, 403);
    const admin = await signJwtToken("1", env.JWT_SECRET, { role: "ADMIN", ver: 0, type: "access" }, 600);
    assert.equal((await call("runtime-settings/core", admin, { revision: 0, values: { BILLING_GRANT_REGISTER: "7500" }, reset: [] })).status, 200);
    const settings = await (await call("billing/settings", admin)).json();
    assert.equal(settings.data.grantRegister, 7500);
    const ingest = await coreWorker.fetch(new Request("https://core.test/internal/admin/gateway-traffic/ingest", {
      method: "POST",
      headers: { "x-dinqor-service-token": "service", "content-type": "application/json" },
      body: JSON.stringify({
        buckets: [{ minuteUtc: `${new Date().toISOString().slice(0, 16)}:00Z`, service: "agent", requests: 5, status2xx: 4, status4xx: 0, status5xx: 1, totalLatencyMs: 125, maxLatencyMs: 60 }],
        errors: [{ occurredAt: new Date().toISOString(), traceId: "tr-1", service: "agent", method: "POST", routePattern: "/api/agent/conversations", status: 503, latencyMs: 60, reason: "upstream_503" }],
      }),
    }), env, { waitUntil() {} });
    assert.equal(ingest.status, 200);
    const report = await (await coreWorker.fetch(new Request("https://core.test/internal/admin/gateway-traffic/report?hours=24", {
      headers: { "x-dinqor-service-token": "service" },
    }), env, { waitUntil() {} })).json();
    assert.equal(report.data.summary.totalRequests, 5);
    assert.equal(report.data.summary.status5xx, 1);
    assert.equal(report.data.recentErrors[0].traceId, "tr-1");
  } finally { db.close(); }
});
