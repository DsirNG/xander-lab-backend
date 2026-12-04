import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test, { afterEach, mock } from "node:test";
import { testD1 } from "../../../scripts/test-d1.mjs";
import agentWorker from "../.test-build/index.js";

const serviceToken = "agent-service-test-token";
const coreServiceToken = "core-service-test-token";
const jwtSecret = "agent-test-jwt-secret-at-least-32-bytes";
const encryptionKey = Buffer.alloc(32, 77).toString("base64");

afterEach(() => mock.restoreAll());

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signToken(sub = "42") {
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({ sub, exp: Math.floor(Date.now() / 1000) + 300, type: "access" });
  const content = `${header}.${payload}`;
  return `${content}.${createHmac("sha256", jwtSecret).update(content).digest("base64url")}`;
}

function mockCoreResolution(userId = 42) {
  mock.method(globalThis, "fetch", async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    assert.equal(request.url, "https://core.test/internal/agent/auth/resolve");
    assert.equal(request.headers.get("x-dinqor-service-token"), coreServiceToken);
    return Response.json({ userId });
  });
}

function createEnv(db) {
  return {
    DB: db.binding,
    INTERNAL_SERVICE_TOKEN: serviceToken,
    CORE_SERVICE_URL: "https://core.test",
    CORE_SERVICE_TOKEN: coreServiceToken,
    JWT_SECRET: jwtSecret,
    RUNTIME_SETTINGS_ENABLED: "true",
    RUNTIME_SETTINGS_ENCRYPTION_KEY: encryptionKey,
  };
}

function configRequest(method = "GET", withAuth = true) {
  const headers = { "x-dinqor-service-token": serviceToken };
  if (withAuth) headers.authorization = `Bearer ${signToken()}`;
  return new Request("https://agent.test/api/agent/config", { method, headers });
}

function adminRuntimePut(body) {
  return new Request("https://agent.test/api/admin/runtime-settings/agent", {
    method: "PUT",
    headers: {
      "x-dinqor-service-token": serviceToken,
      "x-user-id": "1",
      "x-user-role": "ADMIN",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test("GET /api/agent/config is publicly readable without authentication", async () => {
  const db = testD1(new URL("../migrations/", import.meta.url));
  try {
    const response = await agentWorker.fetch(configRequest("GET", false), createEnv(db));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.deepEqual(body.data, { chatEnabled: false });
  } finally {
    db.close();
  }
});

test("POST /api/agent/config returns 405", async () => {
  const db = testD1(new URL("../migrations/", import.meta.url));
  try {
    const response = await agentWorker.fetch(configRequest("POST", true), createEnv(db));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("cache-control"), "no-store");
  } finally {
    db.close();
  }
});

test("AGENT_CHAT_ENABLED defaults to false and updates live via admin runtime settings", async () => {
  const db = testD1(new URL("../migrations/", import.meta.url));
  try {
    mockCoreResolution(42);
    const env = createEnv(db);

    const initialRes = await agentWorker.fetch(configRequest(), env);
    assert.equal(initialRes.status, 200);
    assert.equal(initialRes.headers.get("cache-control"), "no-store");
    const initialBody = await initialRes.json();
    assert.deepEqual(initialBody.data, { chatEnabled: false });

    const enableRes = await agentWorker.fetch(
      adminRuntimePut({ revision: 0, values: { AGENT_CHAT_ENABLED: "true" }, reset: [] }),
      env,
    );
    assert.equal(enableRes.status, 200);

    const enabledRes = await agentWorker.fetch(configRequest(), env);
    assert.equal(enabledRes.status, 200);
    const enabledBody = await enabledRes.json();
    assert.deepEqual(enabledBody.data, { chatEnabled: true });

    const disableRes = await agentWorker.fetch(
      adminRuntimePut({ revision: 1, values: { AGENT_CHAT_ENABLED: "false" }, reset: [] }),
      env,
    );
    assert.equal(disableRes.status, 200);

    const disabledRes = await agentWorker.fetch(configRequest(), env);
    assert.equal(disabledRes.status, 200);
    const disabledBody = await disabledRes.json();
    assert.deepEqual(disabledBody.data, { chatEnabled: false });
  } finally {
    db.close();
  }
});
