import assert from "node:assert/strict";
import test from "node:test";
import { ExternalPublicationService } from "../.test-build/services/external-publication-service.js";
import { PlatformPublicationError } from "../.test-build/mappers/platform-integration-publication-mapper.js";

function harness({ publishImpl } = {}) {
  const state = {
    record: { status: "SUCCEEDED", externalId: "old-draft-id", url: "https://mp.weixin.qq.com/", token: null },
    publishCalls: [],
  };
  const repository = {
    async findOwnedPost(userId, postId) {
      return { id: postId, userId, title: "标题", summary: "", contentInline: "正文", contentObjectKey: null,
        category: "career", categoryName: "职场成长", coverImage: "https://cdn.test/cover.png", tags: [] };
    },
    async findSucceeded() {
      return state.record.status === "SUCCEEDED"
        ? { platform: "wechat_mp", externalId: state.record.externalId, url: state.record.url } : null;
    },
    async countCsdnPublishedSince() { return 0; },
    async claimCsdnCooldown() { return true; },
    async claimAttempt(input) {
      if (state.record.status === "SUCCEEDED" && !input.allowSucceeded) return false;
      state.record = { ...state.record, status: "PENDING", token: input.attemptToken };
      return true;
    },
    async markSucceeded(input) {
      if (state.record.status !== "PENDING" || state.record.token !== input.attemptToken) return false;
      state.record = { status: "SUCCEEDED", externalId: input.result.externalId, url: input.result.url, token: null };
      return true;
    },
    async markFailed(input) {
      if (state.record.token !== input.attemptToken) return;
      state.record = { ...state.record, status: "FAILED", token: null };
    },
  };
  const platform = {
    async publish(input) {
      state.publishCalls.push(input);
      if (publishImpl) return publishImpl(input);
      return { platform: "wechat_mp", externalId: input.existingExternalId ?? "new-draft-id", url: "https://mp.weixin.qq.com/" };
    },
  };
  return { service: new ExternalPublicationService(repository, { async read() { return ""; } }, platform), state };
}

test("non-forced sync of an already synced WeChat post is idempotent and never calls Platform", async () => {
  const { service, state } = harness();
  const result = await service.sync(1, 132, "wechat_mp");
  assert.equal(result.externalId, "old-draft-id");
  assert.equal(state.publishCalls.length, 0);
});

test("forced WeChat sync re-claims the succeeded record and passes the old draft ID for in-place update", async () => {
  const { service, state } = harness();
  const result = await service.sync(1, 132, "wechat_mp", {}, { force: true });
  assert.equal(state.publishCalls.length, 1);
  assert.equal(state.publishCalls[0].existingExternalId, "old-draft-id");
  assert.equal(state.publishCalls[0].post.coverImage, "https://cdn.test/cover.png");
  assert.equal(result.externalId, "old-draft-id");
  assert.equal(state.record.status, "SUCCEEDED");
});

test("a failed forced update restores the earlier successful record instead of marking it FAILED", async () => {
  const { service, state } = harness({
    publishImpl: () => { throw new PlatformPublicationError(502, "微信公众号接口调用失败，请检查配置或稍后重试"); },
  });
  await assert.rejects(service.sync(1, 132, "wechat_mp", {}, { force: true }), (error) => error.status === 502);
  assert.equal(state.record.status, "SUCCEEDED");
  assert.equal(state.record.externalId, "old-draft-id");
});

test("force is rejected for CSDN and Juejin because re-publishing would duplicate articles", async () => {
  const { service, state } = harness();
  await assert.rejects(service.sync(1, 132, "csdn", {}, { force: true }), (error) => error.status === 400);
  await assert.rejects(service.sync(1, 132, "juejin", {}, { force: true }), (error) => error.status === 400);
  assert.equal(state.publishCalls.length, 0);
});
