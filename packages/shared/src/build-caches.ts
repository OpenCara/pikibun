export const buildCacheModes = ["off", "workspace", "owner"] as const;
export type BuildCacheMode = (typeof buildCacheModes)[number];

export const buildCacheScopes = ["shared", "owner"] as const;
export type BuildCacheScope = (typeof buildCacheScopes)[number];

export const buildCacheAccesses = ["write", "read"] as const;
export type BuildCacheAccess = (typeof buildCacheAccesses)[number];

export const buildCacheLimits = Object.freeze({
  caches: 16,
  writerGroups: 16,
  gib: Object.freeze({ min: 1, max: 10_000, default: 20 }),
});

export const BUILD_CACHE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const BUILD_CACHE_ENV = /^[A-Z_][A-Z0-9_]{0,63}$/;
const RESERVED_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|PWD|OLDPWD|TMPDIR|TMP|TEMP|TERM|LANG|LANGUAGE|LC_.*|TZ|LD_.*|DYLD_.*|PYTHON.*|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|NPM_CONFIG_.*|GIT_.*|SSH_.*|SSL_.*|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|PIKIBUN.*|SANDBOX_.*|SDKROOT|CLANG_MODULE_CACHE_PATH|XDG_.*|BASH_ENV|ENV|IFS|PS[0-9]|PROMPT_COMMAND)$/;

export interface BuildCache {
  name: string;
  env: string;
  writerGroups: string[];
}

export interface StoredBuildCache extends BuildCache {
  createdAt: string;
  updatedAt: string;
}

export interface SessionBuildCache {
  name: string;
  env: string;
  scope: BuildCacheScope;
  access: BuildCacheAccess;
}

export interface SessionBuildCaches {
  caches: SessionBuildCache[];
}

export function buildCacheEnvAllowed(name: string): boolean {
  return BUILD_CACHE_ENV.test(name) && !RESERVED_ENV.test(name);
}
