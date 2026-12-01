export interface AdminOverview {
  users: number;
  suspendedUsers: number;
}

export interface AdminUser {
  id: string;
  githubLogin: string | null;
  displayName: string;
  createdAt: string;
  instanceAdmin: boolean;
  suspendedAt: string | null;
}

export interface AdminList<T> {
  items: T[];
  truncated: boolean;
}

export const adminListLimit = 1000;
