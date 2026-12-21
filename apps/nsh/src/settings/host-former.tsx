import { signal, View } from "nsh";
import type { ConnectorInfo } from "../../../../packages/shared/src/connector";
import type { FormerSession } from "../../../../packages/shared/src/mesh-former";
import { errorMessage, segment } from "../shared";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { timestamp } from "../lib/format";
import { createAction, createResource } from "../lib/resource";
import { Checkbox, Select } from "../form";
import { Badge, Button, CardBody, confirm, Feedback, Note, ResourceState, Row, Section } from "../ui";
import { available } from "../components/NotInBrowser";

export const FORMER_BATCH = 10;
const ALL = "";

interface FormerList { sessions: FormerSession[]; more: number; directory: string }
interface Brought { workspaceId: string; name: string; sessions: FormerSession[] }

const formerInfo = <View style={{ gap: 8 }}>
  <Note>The sessions the previous version of Pikibun, with a Pikibun server, left in this host's state directory. Nobody reaches them over Pikibun's network until they are brought into a workspace.</Note>
  <Note>Choose the ones to bring and the workspace to bring them into: each keeps its conversation, its files and its model, and becomes yours in that workspace, which its members reach as far as their roles allow. It no longer commits with the Git name and address it had there, and loses its session roles and schedules.</Note>
  <Note>Only the sessions you owned there, as this host's owner, are yours to bring. Another member's stays until its workspace is imported and they are recorded (pikibun mesh adopt on the host). A session that is working, whose model this host no longer offers, or a portable one stays too, with its reason.</Note>
</View>;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function HostFormerSessionsSection(props: { connector: ConnectorInfo }) {
  const data = useAppData();
  const action = createAction();
  const asked = available("formerSessions") === true;
  const path = () => (asked && props.connector.online && props.connector.role === "owner" ? `/api/connectors/${segment(props.connector.id)}/former-sessions` : null);
  const former = createResource<FormerList>(path);
  const chosen = signal<ReadonlySet<string>>(new Set());
  const from = signal(ALL);
  const workspaceId = signal("");
  const progress = signal("");
  const listed = () => former.data()?.sessions ?? [];
  const origins = () => {
    const counts = new Map<string, number>();
    for (const item of listed()) counts.set(item.workspace, (counts.get(item.workspace) ?? 0) + 1);
    return [...counts].sort(([, left], [, right]) => right - left);
  };
  const shown = () => listed().filter(item => from() === ALL || item.workspace === from());
  const bringable = () => shown().filter(item => item.outcome === "brings");
  const targets = () => data.workspaces().filter(workspace => workspace.role !== "viewer");
  const target = () => targets().find(workspace => workspace.id === workspaceId()) ?? targets()[0];
  const picked = () => listed().filter(item => chosen().has(item.session) && item.outcome === "brings");
  const everyShown = () => bringable().length > 0 && bringable().every(item => chosen().has(item.session));
  function choose(id: string, on: boolean) {
    const next = new Set(chosen());
    if (on) next.add(id); else next.delete(id);
    chosen.set(next);
  }
  function chooseShown(on: boolean) {
    const next = new Set(chosen());
    for (const item of bringable()) { if (on) next.add(item.session); else next.delete(item.session); }
    chosen.set(next);
  }
  async function bring() {
    const workspace = target();
    const sessions = picked();
    if (!workspace || !sessions.length || action.busy()) return;
    if (!await confirm({ title: `Bring ${plural(sessions.length, "session")} into ${workspace.name}?`, confirmLabel: "Bring",
      message: `They become yours in ${workspace.name}: its members reach them as far as their roles allow, and its owners and admins manage them. The previous version no longer opens them, and this can't be undone here.` })) return;
    let brought = 0;
    const stays: FormerSession[] = [];
    await action.run(async () => {
      try {
        for (let start = 0; start < sessions.length; start += FORMER_BATCH) {
          progress.set(`Bringing ${Math.min(start + FORMER_BATCH, sessions.length)} of ${sessions.length}…`);
          const answer = await session().api<Brought>(`/api/connectors/${segment(props.connector.id)}/former-sessions`, { method: "POST",
            body: { workspaceId: workspace.id, sessionIds: sessions.slice(start, start + FORMER_BATCH).map(item => item.session) } }).catch((reason: unknown) => {
            throw new Error(`${errorMessage(reason)}${start ? ` Before that, ${plural(brought, "session")} had been brought into ${workspace.name}${stays.length ? ` and ${stays.length} stayed` : ""}.` : ""}`);
          });
          for (const item of answer.sessions) { if (item.outcome === "brought") brought++; else stays.push(item); }
        }
      } finally {
        progress.set("");
        chosen.set(new Set());
        await Promise.all([former.refresh(), data.refreshSessions()]);
      }
    }, () => `Brought ${plural(brought, "session")} into ${workspace.name}.${stays.length ? ` ${plural(stays.length, "session")} stayed: ${stays.map(item => `${item.title} (${item.reason ?? "it can't be brought"})`).join("; ")}.` : ""}`);
  }
  const hint = (item: FormerSession) => [
    `Started ${timestamp(item.createdAt)}`, `${item.model.provider}/${item.model.modelId}`, item.onHost ? "on the host" : "", `owned there by ${item.member}`,
    item.outcome === "stays" ? `Stays: ${item.reason ?? "it can't be brought"}` : "",
  ].filter(Boolean).join(" · ");
  const nothing = () => !path() || (former.data() !== null && !listed().length && !former.data()!.more && !action.notice() && !action.error());
  return (
    <If when={!nothing()}>
      <Section title="Sessions from the previous version" testID="host-former" info={formerInfo}
        action={listed().length ? <Badge testID="host-former-summary" tone={listed().some(item => item.outcome === "brings") ? "warning" : "neutral"}>
          {`${listed().filter(item => item.outcome === "brings").length} to bring`}</Badge> : undefined}>
        <ResourceState inline loading={former.loading() && !former.data()} error={former.error()} retry={former.refresh}>
          <If when={listed().length > 0} else={<Row title="None left on this host" hint="Every session the previous version left here was brought" />}>
            <Row title="Bring into" hint={progress() || (picked().length ? `${plural(picked().length, "session")} chosen` : "Choose the sessions below")} trailing={<>
              <If when={targets().length > 0} else={<Badge>No workspace to bring them into</Badge>}>
                <Select<string> compact label="Workspace" testID="host-former-workspace" value={target()?.id} disabled={action.busy()}
                  options={targets().map(workspace => ({ value: workspace.id, label: workspace.name }))} onChange={value => workspaceId.set(value)} />
              </If>
              <Button small variant="primary" testID="host-former-bring" label={action.busy() ? "Bringing…" : picked().length ? `Bring ${picked().length}` : "Bring"}
                disabled={action.busy() || !picked().length || !target()} onPress={() => void bring()} />
            </>} />
            <Row title="Show" hint={`${plural(bringable().length, "session")} to bring of ${shown().length}`} trailing={<>
              <If when={origins().length > 1}>
                <Select<string> compact label="From workspace" testID="host-former-from" value={from()} disabled={action.busy()} onChange={value => from.set(value)}
                  options={[{ value: ALL, label: "Every workspace" }, ...origins().map(([id, count]) => ({ value: id, label: `Workspace ${id.slice(0, 8)} (${count})` }))]} />
              </If>
              <Checkbox label="Choose all" testID="host-former-all" checked={everyShown()} disabled={action.busy() || !bringable().length} onChange={value => chooseShown(value)} />
            </>} />
            <Each of={shown()} key={item => item.session}>
              {item => (
                <Row testID={`host-former-${item().session}`} title={item().title} hint={hint(item())}
                  trailing={<Checkbox label="Bring" testID={`host-former-choose-${item().session}`} checked={chosen().has(item().session)}
                    disabled={action.busy() || item().outcome !== "brings"} onChange={value => choose(item().session, value)} />} />
              )}
            </Each>
            <If when={(former.data()?.more ?? 0) > 0}><Row title={`And ${plural(former.data()!.more, "older session")}`} hint="Listed once these are brought" /></If>
          </If>
        </ResourceState>
        <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      </Section>
    </If>
  );
}
