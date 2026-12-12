import { signal, View } from "nsh";
import type { Workspace } from "../../../../packages/shared/src/types";
import { normalRelay, PIKIBUN_RELAY, relayDescription, relayHost, relayProblem, workspaceRelaysProblem, MOST_NAMED_RELAYS } from "../../../../packages/shared/src/mesh-relays";
import { segment } from "../shared";
import { createAction, createResource } from "../lib/resource";
import { session } from "../lib/auth";
import { TextField } from "../form";
import { Badge, Button, CardBody, confirm, Feedback, Note, ResourceState, Row, Section, Small, StatusDot } from "../ui";

interface RelayHost { device: string; name: string; person: string; relay?: string; follows: boolean }
interface WorkspaceRelaysView { relays: string[]; chosen?: boolean; manages: boolean; hosts: RelayHost[] }

const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 8)}…` : id);

export function WorkspaceRelaysSection(props: { workspace: Workspace }) {
  const path = () => `/api/workspaces/${segment(props.workspace.id)}/relays`;
  const resource = createResource<WorkspaceRelaysView>(path, 30_000);
  const action = createAction();
  const draft = signal<string[] | null>(null);
  const typed = signal("");
  const view = () => resource.data();
  const named = () => draft() ?? view()?.relays ?? [];
  const changed = () => draft() !== null && JSON.stringify(draft()) !== JSON.stringify(view()?.relays ?? []);
  const typedProblem = () => (typed().trim() ? relayProblem(typed()) : undefined);
  const add = (url: string) => {
    const normal = normalRelay(url);
    if (!normal || relayProblem(url)) return;
    const next = [...named()];
    if (!next.includes(normal)) next.push(normal);
    draft.set(next);
    typed.set("");
  };
  const remove = (url: string) => draft.set(named().filter(item => item !== url));
  const save = async (relays: string[] | null) => {
    if (relays === null) {
      if (!await confirm({ title: `Use the default relay for ${props.workspace.name}?`, confirmLabel: "Use the default",
        message: "Every device of its members, hosts and apps, will be reached through Pikibun's public relay, relay.pikibun.com, as soon as it hears of this." })) return;
    } else if (!relays.length) {
      if (!await confirm({ title: `Name no relay for ${props.workspace.name}?`, confirmLabel: "Name none",
        message: "Its members' devices then use iroh's public relays, which iroh limits in rate, or those another of their workspaces names." })) return;
    } else if (!await confirm({ title: `Name these relays for ${props.workspace.name}?`, confirmLabel: "Name them",
      message: `Every device of its members, hosts and apps, will be reached through ${relays.map(url => relayHost(url) ?? url).join(", ")}, as soon as it hears of this. A relay that doesn't let them through leaves them reached only where a direct path is found: make sure each relay admits this workspace's members (a host's own relay does, and so does relay.pikibun.com, which is open to everyone).` })) return;
    void action.run(async () => {
      const answer = await session().api<WorkspaceRelaysView>(path(), { method: "PUT", body: { relays } });
      resource.replace(answer);
      draft.set(null);
    }, relays === null ? "Its members' devices use the default relay, relay.pikibun.com, again, from the time they hear of it."
      : !relays.length ? "Its members' devices use iroh's public relays, or those another of their workspaces names, from the time they hear of it." : "Saved in the workspace's log: its members' devices take these relays as they hear of it, within a minute while they are online.");
  };
  const elsewhere = () => (view()?.relays.length ? (view()?.hosts ?? []).filter(item => !item.follows) : []);
  return (
    <Section title="Relays" testID="workspace-relays" info={<View style={{ gap: 8 }}>
      <Note>Where two devices find no direct path, a relay carries what passes between them: encrypted, so it reads none of it, but it learns which devices talk, from which addresses, when and how much.</Note>
      <Note>An owner or admin names the relays every device of this workspace's members uses, hosts, apps and browsers, so that they all reach each other through the same ones and through no other. A workspace names Pikibun's public relay, relay.pikibun.com, until they choose others or remove it; a device whose workspaces all removed it uses iroh's public relays, as does any device while relay.pikibun.com doesn't answer (a browser, those its page names, unless its workspace chose relays). A device in several workspaces that name different relays is reached at whichever of them answers first.</Note>
      <Note>A host is reached through the relay its own address names: the list below says which, for each of the members' hosts.</Note>
    </View>}>
      <ResourceState inline loading={resource.loading() && !view()} error={resource.error()} retry={resource.refresh}>
        <Row title="This workspace's relays" testID="workspace-relays-current"
          hint={view()?.relays.length ? view()!.relays.map(url => relayDescription(url)).join(", ") + (view()!.chosen === false ? ", the default" : "") : "None named: its members' devices use iroh's public relays, or those another of their workspaces names"} />
        <If when={view()?.manages}>
          <CardBody>
            <View style={{ gap: 8 }}>
              <Each of={named()} key={url => url}>
                {url => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Small testID={`workspace-relay-${relayHost(url()) ?? url()}`}>{relayDescription(url())}</Small>
                    <Button small variant="ghost" label="Remove" testID={`workspace-relay-remove-${relayHost(url()) ?? url()}`} disabled={action.busy()} onPress={() => remove(url())} />
                  </View>
                )}
              </Each>
              <If when={named().length < MOST_NAMED_RELAYS}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                  <TextField flex compact testID="workspace-relays-add" value={typed()} placeholder="https://relay.example.com" keyboardType="url" autoCapitalize="none" autoCorrect={false}
                    maxLength={300} disabled={action.busy()} onChange={value => typed.set(value)} onSubmit={() => add(typed())} />
                  <Button small variant="outline" label="Add" testID="workspace-relays-add-button" disabled={action.busy() || !typed().trim() || Boolean(typedProblem())} onPress={() => add(typed())} />
                  <If when={!named().includes(PIKIBUN_RELAY)}>
                    <Button small variant="ghost" label="Add relay.pikibun.com" disabled={action.busy()} onPress={() => add(PIKIBUN_RELAY)} />
                  </If>
                </View>
              </If>
              <If when={typedProblem()}><Small tone="danger">{typedProblem()}</Small></If>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button variant="primary" testID="workspace-relays-save" label={action.busy() ? "Saving…" : named().length ? "Use these relays" : "Name no relay"}
                  disabled={action.busy() || !changed() || Boolean(workspaceRelaysProblem(named()))} onPress={() => void save(named())} />
                <If when={view()?.chosen}>
                  <Button variant="ghost" testID="workspace-relays-clear" label="Use the default" disabled={action.busy()} onPress={() => void save(null)} />
                </If>
              </View>
              <Feedback error={action.error()} notice={action.notice()} />
            </View>
          </CardBody>
        </If>
        <If when={!view()?.manages && (action.error() || action.notice())}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
        <Each of={view()?.hosts ?? []} key={item => item.device}>
          {item => (
            <Row testID={`workspace-relays-host-${item().name}`} title={item().name}
              leading={<StatusDot tone={item().follows ? "success" : "warning"} />}
              hint={`${item().relay ? `Reached through ${relayDescription(item().relay!)}` : "Reached through no relay"} · ${shortId(item().person)}`}
              trailing={view()?.relays.length && !item().follows ? <Badge tone="warning">Not on these relays</Badge> : undefined} />
          )}
        </Each>
        <If when={elsewhere().length}>
          <Row title={`${elsewhere().length} ${elsewhere().length === 1 ? "host isn't" : "hosts aren't"} on this workspace's relays yet`}
            hint="Each takes them when it next hears of this workspace's log, within a minute while it runs. One that stays elsewhere is in another workspace that names other relays, or runs a version of Pikibun from before workspaces named theirs." />
        </If>
      </ResourceState>
    </Section>
  );
}

