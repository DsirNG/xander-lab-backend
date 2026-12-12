import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import { handleAdminCodeSandboxRequest } from "../.test-build/controllers/admin-code-sandbox-controller.js";
import { HttpCodeSandboxMapper } from "../.test-build/mappers/http-code-sandbox-mapper.js";
import { AgentAttachmentService } from "../.test-build/services/agent-attachment-service.js";
import { AgentCodeSandboxService } from "../.test-build/services/agent-code-sandbox-service.js";
import { AgentRunService } from "../.test-build/services/agent-run-service.js";

afterEach(() => mock.restoreAll());

const PNG_1X1_B64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]).toString("base64");

function createAttachmentStore() {
  const rows = new Map();
  const blobs = new Map();
  let nextId = 1;
  const service = new AgentAttachmentService({
    async create(input) {
      const row = { ...input, id: nextId++, createdAt: "2026-12-08T00:00:00.000Z" };
      rows.set(row.id, row);
      return row;
    },
    async findOwned(userId, id) {
      const row = rows.get(id);
      return row?.userId === userId ? row : null;
    },
    async findOwnedMany(userId, ids) {
      return ids.flatMap((id) => {
        const row = rows.get(id);
        return row?.userId === userId ? [row] : [];
      });
    },
  }, {
    async write(key, bytes) { blobs.set(key, new Uint8Array(bytes)); },
    async delete(key) { blobs.delete(key); },
    async signedReadUrl(key) { return `https://oss.example/${key}?signed=1`; },
    async read(key) {
      const bytes = blobs.get(key);
      if (!bytes) throw new Error("missing");
      return bytes;
    },
  });
  return { service, rows, blobs };
}

test("admin code sandbox endpoints verify admin auth, runtime info, and PDF smoke test", async () => {
  const mapper = new HttpCodeSandboxMapper("https://sandbox.example", "secret-token", async (url, init) => {
    assert.equal(init.headers.authorization, "Bearer secret-token");
    if (String(url).endsWith("/v1/sandbox/info")) {
      return new Response(JSON.stringify({
        status: "ok",
        python: "3.12.10",
        isolation: "setpriv-uid",
        packages: ["pymupdf", "pillow", "openpyxl"],
        fonts: { serif: true, sans: true },
      }), { headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({
      exitCode: 0,
      timedOut: false,
      durationMs: 42,
      mountedInputs: [],
      stdout: "ok\n",
      stderr: "",
      inspectImages: [{ name: "preview.png", contentType: "image/png", size: 67, contentBase64: PNG_1X1_B64 }],
      outputFiles: [{
        name: "sandbox-self-test.pdf",
        contentType: "application/pdf",
        size: 16,
        contentBase64: Buffer.from("%PDF-1.7-ok-test").toString("base64"),
      }],
    }), { headers: { "content-type": "application/json" } });
  });

  const adminAuth = { async currentAdminUserId() { return 1; } };
  const deniedAuth = { async currentAdminUserId() { return new Response(JSON.stringify({ code: 403 }), { status: 403 }); } };

  const denied = await handleAdminCodeSandboxRequest(new Request("https://api.example/api/admin/code-sandbox/info"), mapper, deniedAuth);
  assert.equal(denied.status, 403);

  const infoRes = await handleAdminCodeSandboxRequest(new Request("https://api.example/api/admin/code-sandbox/info"), mapper, adminAuth);
  assert.equal(infoRes.status, 200);
  const infoBody = await infoRes.json();
  assert.equal(infoBody.data.isolation, "setpriv-uid");
  assert.deepEqual(infoBody.data.fonts, { serif: true, sans: true });

  const testRes = await handleAdminCodeSandboxRequest(
    new Request("https://api.example/api/admin/code-sandbox/test", { method: "POST" }),
    mapper,
    adminAuth,
  );
  assert.equal(testRes.status, 200);
  assert.equal(testRes.headers.get("content-type"), "application/pdf");
  const pdfText = new TextDecoder().decode(await testRes.arrayBuffer());
  assert.equal(pdfText, "%PDF-1.7-ok-test");
});

test("run_python executes visual inspect -> scanned PDF edit -> multimodal self-check and artifact delivery loop", async () => {
  const { service: attachments } = createAttachmentStore();
  const scannedPdfBytes = new TextEncoder().encode("%PDF-1.4-scanned-contract-2026-10-05");
  const uploadedPdf = await attachments.upload(42, {
    name: "扫描全能王 2026-12-8 13.07.pdf",
    type: "application/pdf",
    size: scannedPdfBytes.byteLength,
    bytes: scannedPdfBytes,
  });
  const circleImg = await attachments.upload(42, {
    name: "标注日期.png",
    type: "image/png",
    size: 4,
    bytes: new Uint8Array([1, 2, 3, 4]),
  });

  const sandboxCalls = [];
  const sandboxPort = {
    configured: true,
    async info() {
      return { status: "ok", python: "3.12", isolation: "setpriv-uid", packages: ["pymupdf"], fonts: { serif: true, sans: true } };
    },
    async execute(input) {
      sandboxCalls.push(input);
      assert.equal(input.inputs.length, 1);
      assert.equal(input.inputs[0].name, "扫描全能王 2026-12-8 13.07.pdf");
      assert.equal(new TextDecoder().decode(input.inputs[0].bytes), "%PDF-1.4-scanned-contract-2026-10-05");
      if (sandboxCalls.length === 1) {
        return {
          exitCode: 0,
          timedOut: false,
          durationMs: 85,
          mountedInputs: ["扫描全能王 2026-12-8 13.07.pdf"],
          stdout: "bbox=(382, 54, 548, 82)\n",
          stderr: "",
          inspectImages: [{
            name: "date_crop.png",
            contentType: "image/png",
            size: 67,
            width: 166,
            height: 28,
            dataUrl: `data:image/png;base64,${PNG_1X1_B64}`,
          }],
          outputFiles: [],
        };
      }
      return {
        exitCode: 0,
        timedOut: false,
        durationMs: 140,
        mountedInputs: ["扫描全能王 2026-12-8 13.07.pdf"],
        stdout: "patched date to 2026年09月30日\n",
        stderr: "",
        inspectImages: [{
          name: "patched_verify.png",
          contentType: "image/png",
          size: 67,
          width: 220,
          height: 60,
          dataUrl: `data:image/png;base64,${PNG_1X1_B64}`,
        }],
        outputFiles: [{
          name: "合同_签订日期2026年9月30日.pdf",
          contentType: "application/pdf",
          size: 29,
          bytes: new TextEncoder().encode("%PDF-1.4-patched-2026-09-30\n"),
        }],
      };
    },
  };

  const sandboxService = new AgentCodeSandboxService(attachments, sandboxPort);
  const events = [];
  const savedSpecial = [];
  const state = { status: "ready", messages: [] };
  const repository = {
    async findOwnedConversation(userId, conversationId) {
      return userId === 42 && conversationId === 275
        ? { id: 275, userId: 42, status: state.status, runVersion: 2 } : null;
    },
    async claimTurn(_userId, _conversationId, content, turnAttachments) {
      state.status = "running";
      state.messages.push({
        id: state.messages.length + 1,
        role: "user",
        content,
        attachmentsJson: JSON.stringify(turnAttachments),
      });
      return 2;
    },
    async recentMessages() { return state.messages; },
    async appendEvent(_cid, _rv, eventType, data) {
      events.push({ eventType, data });
      return events.length;
    },
    async startToolInvocation() { return true; },
    async finishToolInvocation() {},
    async saveSpecialMessage(_uid, _cid, _rv, kind, payload) {
      savedSpecial.push({ kind, payload });
    },
    async finishTurn(_uid, _cid, _rv, finalAnswer) {
      state.status = "ready";
      state.finalAnswer = finalAnswer;
      return { answerEventId: 90, completeEventId: 91 };
    },
    async failTurn(_uid, _cid, _rv, msg) {
      state.status = "failed";
      state.error = msg;
      return 92;
    },
    async isCancellationRequested() { return false; },
    async cancelTurn() { return null; },
    async listEventsAfter() { return []; },
  };

  const runService = new AgentRunService(
    repository,
    {
      async candidates() {
        return {
          managed: true,
          endpoints: [{
            providerId: 1,
            baseUrl: "https://models.example/v1",
            apiKey: "test",
            model: "gpt-test",
            apiStyle: "RESPONSES",
          }],
        };
      },
    },
    { async ensureAvailable() { return true; }, async chargeTokens() {} },
    undefined, undefined, undefined,
    attachments,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    sandboxService,
  );

  const modelRequests = [];
  mock.method(globalThis, "fetch", async (_input, init) => {
    const body = JSON.parse(init.body);
    modelRequests.push(body);
    const step = modelRequests.length;
    if (step === 1) {
      const args = JSON.stringify({
        attachmentIds: [uploadedPdf.id],
        purpose: "裁剪右上角签订日期区域定位坐标",
        code: "import fitz; print('crop')",
      });
      const sse = [
        `data: ${JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "call_crop_1", name: "run_python" } })}`,
        `data: ${JSON.stringify({ type: "response.function_call_arguments.done", output_index: 0, name: "run_python", arguments: args })}`,
        `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 100, output_tokens: 40 } } })}`,
        "",
      ].join("\n\n");
      return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    }
    if (step === 2) {
      const args = JSON.stringify({
        attachmentIds: [uploadedPdf.id],
        purpose: "原位替换签订日期为2026年09月30日并导出PDF",
        artifactTitle: "合同_签订日期2026年9月30日.pdf",
        code: "import fitz; print('patch')",
      });
      const sse = [
        `data: ${JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "call_patch_2", name: "run_python" } })}`,
        `data: ${JSON.stringify({ type: "response.function_call_arguments.done", output_index: 0, name: "run_python", arguments: args })}`,
        `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 180, output_tokens: 55 } } })}`,
        "",
      ].join("\n\n");
      return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    }
    const sse = [
      `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "已将原扫描合同右上角签定时间改为 2026年09月30日，保留原有排版、印章和签名。" })}`,
      `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 220, output_tokens: 30 } } })}`,
      "",
    ].join("\n\n");
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  });

  const rv = await runService.claimTurn(42, 275, "这个日期改为9.30，然后给我pdf可以不？", [uploadedPdf, circleImg]);
  const outcome = await runService.executeTurn(42, 275, rv, () => {});
  assert.equal(outcome.ok, true);
  assert.equal(modelRequests.length, 3);
  assert.equal(sandboxCalls.length, 2);

  // Step 1 request exposes run_python tool and exact attachmentId manifest for both PDF and image.
  assert.ok(modelRequests[0].tools.some((tool) => tool.name === "run_python"));
  const step1UserContent = JSON.stringify(modelRequests[0].input);
  assert.match(step1UserContent, /attachmentId: 1, application\/pdf/);
  assert.match(step1UserContent, /attachmentId: 2, image\/png/);

  // Step 2 request receives the cropped date_crop.png image in multimodal input_image blocks!
  const step2InspectTurn = modelRequests[1].input.at(-1);
  assert.equal(step2InspectTurn.role, "user");
  assert.ok(Array.isArray(step2InspectTurn.content));
  assert.ok(step2InspectTurn.content.some(
    (part) => part.type === "input_image" && part.image_url === `data:image/png;base64,${PNG_1X1_B64}`,
  ));

  // Step 3 request receives patched_verify.png for visual self-verification!
  const step3InspectTurn = modelRequests[2].input.at(-1);
  assert.ok(step3InspectTurn.content.some(
    (part) => part.type === "input_image" && part.image_url === `data:image/png;base64,${PNG_1X1_B64}`,
  ));

  // Artifact card is durably saved and emitted, while D1 tool_result events never store base64 image blobs.
  assert.equal(savedSpecial.filter((s) => s.kind === "artifact").length, 1);
  const artifactEvent = events.find((e) => e.eventType === "artifact");
  assert.ok(artifactEvent);
  assert.equal(artifactEvent.data.files[0].path, "合同_签订日期2026年9月30日.pdf");
  assert.match(artifactEvent.data.files[0].url, /^https:\/\/oss\.example\//);

  const toolResultsJson = JSON.stringify(events.filter((e) => e.eventType === "tool_result"));
  assert.doesNotMatch(toolResultsJson, new RegExp(PNG_1X1_B64.slice(0, 24)));
  assert.match(state.finalAnswer, /2026年09月30日/);
});
