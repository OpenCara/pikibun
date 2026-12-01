export interface SessionLink {
  url: string;
  createdAt: string;
}

declare module "./types.js" {
  interface SessionRecord {
    linkShared?: boolean;
  }
}
