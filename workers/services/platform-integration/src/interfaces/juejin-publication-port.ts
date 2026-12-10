import type { PlatformArticlePage } from "./platform-article-page.js";

export interface JuejinTagCandidate {
  id: string;
  name: string;
}

export interface JuejinDraftInput {
  title: string;
  briefContent: string;
  markdownContent: string;
  categoryId: string;
  tagIds: string[];
  coverImage: string;
}

export interface JuejinPublicationPort {
  searchTags(keyword: string, limit: number): Promise<JuejinTagCandidate[]>;
  createDraft(credential: Record<string, string>, input: JuejinDraftInput): Promise<string>;
  publishDraft(credential: Record<string, string>, draftId: string): Promise<string>;
  /** Removes a published article; an already-absent article is not an error. */
  removeArticle(credential: Record<string, string>, articleId: string): Promise<void>;
  /** Lists the account's own articles so the console can browse them without leaving this site. */
  listArticles(
    credential: Record<string, string>,
    kind: "published" | "draft",
    cursor: string,
  ): Promise<PlatformArticlePage>;
}
