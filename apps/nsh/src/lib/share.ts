import { platform } from "nsh";

export interface ShareContent {
  title?: string;
  text?: string;
  url?: string;
  files?: string[];
}

export interface ShareResult {
  action: "shared" | "dismissed";
  target: string | null;
}

export interface ShareModule {
  available(): Promise<boolean>;
  show(content: ShareContent): Promise<ShareResult>;
}

const MODULE = "nsh-extra";
export const SHARE_TARGETS: readonly string[] = Object.freeze(["ios", "macos", "android"]);

let configured: ShareModule | null | undefined;
let loading: Promise<ShareModule | null> | undefined;

export function configureShare(module: ShareModule | null | undefined): void {
  configured = module;
  loading = undefined;
}

export function shareModule(): Promise<ShareModule | null> {
  if (configured !== undefined) return Promise.resolve(configured);
  loading ??= (async () => {
    if (!SHARE_TARGETS.includes(platform.os)) return null;
    try {
      const { Share } = await import(MODULE) as { Share?: ShareModule };
      return Share ?? null;
    } catch {
      return null;
    }
  })();
  return loading;
}

export async function shareSheet(): Promise<ShareModule | null> {
  const share = await shareModule();
  if (!share) return null;
  return await share.available().catch(() => false) ? share : null;
}
