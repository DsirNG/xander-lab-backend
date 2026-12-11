import type { BlogManagementRepository } from "../interfaces/blog-management-repository.js";
import type {
  PlatformArticlePage,
  PlatformArticlePort,
  PlatformArticleSource,
} from "../interfaces/platform-article.js";

const MAX_PAGE_SIZE = 50;

/** 把平台账号下的文章列出来，并标出哪些是我们平台同步过去的。 */
export class PlatformArticleService {
  constructor(
    private readonly repository: BlogManagementRepository,
    private readonly platform: PlatformArticlePort,
  ) {}

  async list(
    userId: number,
    platform: PlatformArticleSource,
    kind: "published" | "draft",
    cursor: string,
    size: number,
  ): Promise<PlatformArticlePage> {
    const pageSize = Number.isSafeInteger(size) && size > 0 ? Math.min(size, MAX_PAGE_SIZE) : 20;
    const [page, synced] = await Promise.all([
      this.platform.listArticles({ userId, platform, kind, cursor, size: pageSize }),
      this.repository.syncedExternalIds(userId, platform),
    ]);
    return {
      platform,
      records: page.records.map((record) => ({
        ...record,
        postId: synced.get(record.externalId) ?? null,
      })),
      cursor: page.cursor,
      hasMore: page.hasMore,
    };
  }
}
