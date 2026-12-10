export type SyncableBlogPlatform = "csdn" | "juejin" | "wechat_mp";

export interface PlatformBlogSyncPort {
  sync(input: {
    userId: number;
    postId: number;
    platform: SyncableBlogPlatform;
    juejinCategoryId?: string | null;
    juejinTagIds?: string[] | null;
  }): Promise<{ platform: SyncableBlogPlatform; externalId: string; url: string | null }>;
  /** Removes the article a previous sync created and clears its ledger entry. */
  unsync(input: {
    userId: number;
    postId: number;
    platform: SyncableBlogPlatform;
  }): Promise<{ platform: SyncableBlogPlatform; externalId: string }>;
}

export class PlatformBlogSyncError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "PlatformBlogSyncError";
  }
}
