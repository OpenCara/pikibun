export const FAKE_IP_RANGE = "a local proxy's fake-IP addresses (198.18.0.0/15: Clash, mihomo, sing-box, Surge)";

export function fakeIpReach(unsandboxed: boolean | undefined): string {
  return unsandboxed
    ? "the remote MCP servers this host keeps, and the Git LFS files it downloads for sessions, are reached through them. A workspace's network policy doesn't apply to either"
    : "sessions reach any host the workspace's network policy allows through them, not only hosts it names exactly and package registries; and the remote MCP servers this host keeps, which the policy doesn't cover, and the Git LFS files it downloads for sessions, are reached through them too";
}
