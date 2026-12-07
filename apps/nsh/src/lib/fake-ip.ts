export const FAKE_IP_RANGE = "a local proxy's fake-IP addresses (198.18.0.0/15: Clash, mihomo, sing-box, Surge)";

export function fakeIpReach(unsandboxed: boolean | undefined): string {
  return unsandboxed
    ? "The remote MCP servers this host keeps, and the Git LFS files it downloads for sessions, are reached through them. A workspace's network policy applies to neither."
    : "Sessions reach any host the workspace's network policy allows through them, not only hosts it names exactly and package registries. The remote MCP servers this host keeps, and the Git LFS files it downloads for sessions, are reached through them too: the network policy applies to neither.";
}

export function fakeIpWithout(unsandboxed: boolean | undefined): string {
  return unsandboxed
    ? "Without this, neither reaches such addresses."
    : "Without this, only sessions reach such addresses, and only for hosts the policy names exactly and package registries; remote MCP servers and Git LFS downloads don't reach them at all.";
}
