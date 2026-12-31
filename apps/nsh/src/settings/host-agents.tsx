import { View } from "nsh";
import type { ConnectorInfo } from "../../../../packages/shared/src/connector";
import { agentActivityLimits, agentActivityLine, type AgentActivity, type AgentRecord } from "../../../../packages/shared/src/mesh-agent-activity";
import { segment } from "../shared";
import { relativeTime, timestamp } from "../lib/format";
import { createResource } from "../lib/resource";
import { Badge, Note, ResourceState, Row, Section } from "../ui";
import { available } from "../components/NotInBrowser";

const agentsInfo = <View style={{ gap: 8 }}>
  <Note>What agents did on this host in the last seven days that nobody approved: each session they started directly on the host, outside the sandbox, or that runs here because the host has no sandbox, and each session they started, listed, searched, read, messaged, stopped or archived in another workspace than the asking session's. Nothing asks before either; the host records it, in its ledger of what it allowed.</Note>
  <Note>Each line names the session whose agent did it and, below, whose message it worked on, how many times in that hour, and when last. A line stays its seven days, also once its session is deleted or its person has left the workspace. On the host, pikibun mesh allowed --all lists the whole ledger.</Note>
</View>;

const times = (count: number) => (count === 1 ? "once" : count === 2 ? "twice" : `${count} times`);

export function HostAgentActivitySection(props: { connector: ConnectorInfo }) {
  const asked = available("agentActivity") === true;
  const path = () => (asked && props.connector.online && props.connector.role === "owner" ? `/api/connectors/${segment(props.connector.id)}/agent-activity` : null);
  const activity = createResource<AgentRecord>(path);
  const listed = () => activity.data()?.activity ?? [];
  const total = () => activity.data()?.total ?? listed().length;
  const dropped = () => activity.data()?.dropped;
  const cut = () => activity.data()?.total === undefined && listed().length >= agentActivityLimits.listed;
  const summary = () => (dropped() ? `The latest ${total()}` : `${total()}${cut() ? " or more" : ""} in seven days`);
  const hint = (item: AgentActivity) => [`For ${item.personName ?? item.person.slice(0, 8)}`, times(item.count), relativeTime(item.last)].join(" · ");
  return (
    <If when={path()}>
      <Section title="What agents did here" testID="host-agents" info={agentsInfo}
        action={listed().length ? <Badge testID="host-agents-summary">{summary()}</Badge> : undefined}>
        <ResourceState inline loading={activity.loading() && !activity.data()} error={activity.error()} retry={activity.refresh}>
          <If when={listed().length > 0} else={<Row title="Nothing in the last seven days" hint="No agent started a session outside the sandbox here, or reached another workspace" />}>
            <Each of={listed()} key={item => `${item.action}\n${item.person}\n${item.workspace}\n${item.session ?? ""}\n${item.fromSession ?? ""}\n${item.first}`}>
              {item => <Row testID="host-agents-entry" title={agentActivityLine(item())} hint={hint(item())} />}
            </Each>
            <If when={total() > listed().length}>
              <Row testID="host-agents-more" title={`The ${listed().length} most recent of ${total()}`} hint="On the host, pikibun mesh allowed --all lists them all" />
            </If>
            <If when={dropped()}>
              <Row testID="host-agents-dropped" title={`None from before ${timestamp(dropped()!)}`} hint="Agents did more here in seven days than this host keeps, so the oldest were dropped" />
            </If>
          </If>
        </ResourceState>
      </Section>
    </If>
  );
}
