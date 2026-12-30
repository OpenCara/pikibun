import { signal, View } from "nsh";
import { hostDescriptionLimit, type HostDescription } from "../../../../packages/shared/src/host-descriptions";
import { segment, type ConnectorInfo, type MeshHost, type Workspace } from "../shared";
import { createConnections } from "../hosts";
import { session } from "../lib/auth";
import { createAction } from "../lib/resource";
import { connectorVersionLine, connectorVersionShown, newestConnector } from "../lib/connector-version";
import { Field, TextField } from "../form";
import { Badge, Button, CardBody, Feedback, FormSheet, Note, ResourceState, Row, Section, Small } from "../ui";

export function WorkspaceHosts(props: { workspace: Workspace; admin: boolean }) {
  const base = () => `/api/workspaces/${segment(props.workspace.id)}/connectors`;
  const resource = createConnections(base);
  const action = createAction();
  const editing = signal<ConnectorInfo | null>(null);
  const text = signal("");
  const said = (host: ConnectorInfo): HostDescription => (host as Partial<MeshHost>).mesh?.descriptions?.[props.workspace.id] ?? {};
  const path = (host: ConnectorInfo) => `${base()}/${segment(host.id)}/description`;
  const newest = () => newestConnector();
  const version = (host: ConnectorInfo) => connectorVersionShown(host, newest(), host.role === "owner" ? "own" : "member");
  const edit = (host: ConnectorInfo) => { action.clear(); text.set(said(host).text ?? said(host).owners ?? ""); editing.set(host); };
  const answer = (host: ConnectorInfo, body: { accept: string } | { text: string } | null, notice: string) => action.run(async () => {
    await session().api(path(host), body ? { method: "PUT", body } : { method: "DELETE" });
    resource.refresh();
  }, notice);
  const accept = (host: ConnectorInfo, owners: string) => {
    if (!action.busy()) void answer(host, { accept: owners }, `Sessions here now read ${host.ownerName}'s description of ${host.name}.`);
  };
  async function save() {
    const host = editing();
    if (!host || action.busy()) return;
    const next = text().trim();
    const { owners, text: standing } = said(host);
    if (next && next === standing) { editing.set(null); return; }
    const saved = await (!next ? answer(host, null, `The workspace says nothing of its own about ${host.name} now.`)
      : next === owners ? answer(host, { accept: owners }, `Sessions here now read ${host.ownerName}'s description of ${host.name}.`)
        : answer(host, { text: next }, `Sessions here now read the workspace's description of ${host.name}.`));
    if (saved) editing.set(null);
  }
  return (
    <Section title="Hosts" testID="workspace-hosts" info={<View style={{ gap: 8 }}>
      <Note>What each host here is for, which this workspace's agents read when they choose where a session runs. A host's owner writes it on the host's page under Machines.</Note>
      <Note>An owner or admin accepts it for the workspace, or writes another in its place. Until then agents don't read it. An owner's or admin's own host needs no answer.</Note>
      <Note>Where the owner changes a description you accepted, the accepted one stays until you accept the new one.</Note>
      <Note>Owners and admins also see which version of pikibun each host runs, where its connector tells them (older connectors don't, and show as unknown), and whether it is older than the newest release this app knows of.</Note>
    </View>}>
      <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
        <If when={resource.data()?.connectors.length} else={<CardBody><Small>No member has a host here yet</Small></CardBody>}>
          <Each of={resource.data()?.connectors ?? []} key={host => host.id}>
            {host => (
              <>
                <Row testID={`workspace-host-${host().id}`} title={host().name} hint={`${host().ownerName} · ${said(host()).text ?? "No description"}`} trailing={<>
                  <If when={said(host()).from === "workspace"}><Badge>Workspace's own</Badge></If>
                  <If when={props.admin}>
                    <Badge testID={`workspace-host-version-${host().id}`} tone={version(host()).behind ? "warning" : "neutral"}>{connectorVersionLine(host(), newest())}</Badge>
                  </If>
                  <If when={props.admin}>
                    <Button small variant="outline" label={said(host()).text ? "Edit" : "Describe"} testID={`workspace-host-describe-${host().id}`} disabled={action.busy()} onPress={() => edit(host())} />
                  </If>
                </>} />
                <If when={said(host()).waiting}>
                  <Row testID={`workspace-host-waiting-${host().id}`} title={`${host().ownerName} describes ${host().name} as`} hint={said(host()).owners}
                    trailing={props.admin
                      ? <Button small variant="primary" label="Accept" testID={`workspace-host-accept-${host().id}`} disabled={action.busy()} onPress={() => accept(host(), said(host()).owners!)} />
                      : <Badge>Waiting</Badge>} />
                </If>
              </>
            )}
          </Each>
        </If>
      </ResourceState>
      <If when={!editing() && (action.error() || action.notice())}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      <FormSheet open={editing() !== null} title={`Describe ${editing()?.name ?? "host"}`} onClose={() => { if (!action.busy()) editing.set(null); }} testID="workspace-host-sheet"
        footer={<>
          <Button label="Cancel" disabled={action.busy()} onPress={() => editing.set(null)} />
          <Button variant="primary" label={action.busy() ? "Saving…" : "Save"} testID="workspace-host-save" disabled={action.busy()} onPress={() => void save()} />
        </>}>
        <Field label="Description in this workspace" hint="In place of its owner's, here only. Leave it empty to take back what the workspace said or accepted">
          <TextField testID="workspace-host-text" value={text()} onChange={value => text.set(value)} maxLength={hostDescriptionLimit} multiline autoFocus />
        </Field>
        <Feedback error={action.error()} />
      </FormSheet>
    </Section>
  );
}
