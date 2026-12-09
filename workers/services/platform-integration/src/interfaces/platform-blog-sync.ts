export type SyncableBlogPlatform = "csdn" | "juejin" | "wechat_mp";

export interface PlatformBlogSyncPort {
  sync(input: {
    userId: number;
    postId: number;
    platform: SyncableBlogPlatform;
    juejinCategoryId?: string | null;
    juejinTagIds?: string[] | null;
  }): Promise<{ platform: SyncableBlogPlatform; externalId: string; url: string | null }>;
}

export class PlatformBlogSyncError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "PlatformBlogSyncError";
  }
}
