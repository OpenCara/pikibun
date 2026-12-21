import { View } from "nsh";
import type { McpConnection, McpConnectionShare } from "../../../../packages/shared/src/remote-mcp";
import { segment } from "../shared";
import { session } from "../lib/auth";
import { createAction, createResource, type Action } from "../lib/resource";
import { CheckControl } from "../form";
import { Button, CardBody, confirm, EmptyState, Feedback, FormSheet, Note, ResourceState, Row } from "../ui";
import type { SectionProps } from "./parts";
import { NotInBrowser, refusal } from "../components/NotInBrowser";

export const sharesOf = (connection: McpConnection): McpConnectionShare[] => connection.shares ?? [];

export function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

export function shareHint(share: McpConnectionShare): string {
  if (share.shared && share.pending) return "Waiting for an owner or admin of this workspace to accept it: its tools aren't offered until then";
  if (share.shared) return `Shared: every member's sessions here offer its tools${share.server ? ` (${share.server.prefix}_*)` : ""} and call them with your account`;
  return share.unavailable ?? (share.needsApproval ? "Not shared. Sharing here waits for an owner or admin to accept it" : "Not shared");
}

export function McpSharingAbout() {
  return (
    <View style={{ gap: 8 }}>
      <Note>Sharing one of your remote MCP servers with a workspace adds it to that workspace: every member's sessions there offer its tools and call them with your own account, whoever asks. What they do with it is done as you, and may spend what your account pays for.</Note>
      <Note>Its sign-in stays yours, kept encrypted, never shown to anyone. The workspace's owners and admins choose which of its tools only read, and can turn it off or remove it, but can't change its address or sign-in.</Note>
      <Note>Any member can share with their workspaces. In a workspace you own or administer, it's shared at once; in any other, it waits until one of its owners or admins accepts it.</Note>
      <Note>Sharing stops at once when you turn it off, remove the connection from your profile, or leave the workspace. One you shared as an owner or admin also stops if you stop being one.</Note>
    </View>
  );
}

export interface McpSharing {
  action: Action;
  toggle: (connection: McpConnection, share: McpConnectionShare, on: boolean) => Promise<void>;
}

export function createMcpSharing(changed: () => void): McpSharing {
  const action = createAction();
  const path = (connection: McpConnection, share: McpConnectionShare) => `/api/mcp-connections/${segment(connection.id)}/shares/${segment(share.id)}`;
  async function toggle(connection: McpConnection, share: McpConnectionShare, on: boolean) {
    const asking = !!share.needsApproval;
    if (on && !await confirm({
      title: asking ? `Ask ${share.name} to use ${connection.name}?` : `Share ${connection.name} with ${share.name}?`, confirmLabel: asking ? "Ask" : "Share",
      message: `${asking ? `Once one of ${share.name}'s owners or admins accepts it, every member` : `Every member of ${share.name}`} can use its tools in their sessions with your account on ${hostOf(connection.url)}: what they do with it is done as you. Pikibun never shows them its sign-in, and you can stop sharing it at any time.`,
    })) return;
    if (await action.run(async () => { await session().api(path(connection, share), { method: on ? "PUT" : "DELETE" }); },
      !on ? `${share.name} no longer uses ${connection.name}.`
        : asking ? `Asked ${share.name}'s owners and admins to accept ${connection.name}. Its tools are offered once one of them does.`
        : `${share.name} offers ${connection.name}'s tools to every member from their next message.`)) changed();
  }
  return { action, toggle };
}

export function McpShareRow(props: { connection: McpConnection; share: McpConnectionShare; sharing: McpSharing; title?: string; hint?: string }) {
  return (
    <Row testID={`mcp-share-${props.connection.id}-${props.share.id}`} title={props.title ?? props.share.name} hint={props.hint ?? shareHint(props.share)}
      trailing={<CheckControl testID={`mcp-share-toggle-${props.connection.id}-${props.share.id}`} label={`Share ${props.connection.name} with ${props.share.name}`}
        checked={props.share.shared} disabled={props.sharing.action.busy() || (!props.share.shared && !!props.share.unavailable)}
        onChange={on => void props.sharing.toggle(props.connection, props.share, on)} />} />
  );
}

export function ShareMineSheet(props: { workspaceId: string; workspaceName: string; close: () => void; changed: () => void; go?: SectionProps["go"] }) {
  const refused = refusal("mcp");
  const resource = createResource<{ connections: McpConnection[] }>(() => (refused ? null : "/api/mcp-connections"));
  const sharing = createMcpSharing(() => { resource.refresh(); props.changed(); });
  const shareable = () => (resource.data()?.connections ?? []).flatMap(connection => {
    const share = sharesOf(connection).find(item => item.id === props.workspaceId);
    return share ? [{ connection, share }] : [];
  });
  const openAccounts = () => { props.close(); props.go?.({ name: "settings", section: "profile", tab: "accounts" }); };
  return (
    <FormSheet open title={`Share with ${props.workspaceName}`} onClose={props.close} testID="mcp-share-mine-sheet" footer={<Button label="Done" onPress={props.close} />}>
      <McpSharingAbout />
      <If when={refused}>{reason => <NotInBrowser testID="mcp-share-mine-not-in-browser" reason={reason()} />}</If>
      <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
        <If when={shareable().length || refused}
          else={<EmptyState title="No remote MCP servers of yours"
            action={props.go ? <Button small variant="outline" label="Open Accounts" testID="mcp-share-mine-accounts" onPress={openAccounts} /> : undefined}>
            Connect your own account on a remote MCP server in your profile, under Accounts, then share it here.
          </EmptyState>}>
          <Each of={shareable()} key={item => item.connection.id}>
            {item => <McpShareRow connection={item().connection} share={item().share} sharing={sharing} title={`${item().connection.name} · ${hostOf(item().connection.url)}`}
              hint={item().connection.error ? `Its sign-in needs attention: ${item().connection.error}` : shareHint(item().share)} />}
          </Each>
        </If>
      </ResourceState>
      <If when={sharing.action.error() || sharing.action.notice()}><CardBody><Feedback error={sharing.action.error()} notice={sharing.action.notice()} /></CardBody></If>
    </FormSheet>
  );
}
