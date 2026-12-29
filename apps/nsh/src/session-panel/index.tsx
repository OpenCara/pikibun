import { Text, View, type JSX } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { segment, type ConnectorInfo } from "../shared";
import { createUsername } from "../lib/people";
import { relativeTime } from "../lib/format";
import { createResource } from "../lib/resource";
import type { SessionActions } from "../lib/session-actions";
import { withUsernames, type Person } from "../../../../packages/client/src/usernames";
import { palette, radius, text, weight } from "../theme";
import { Button, CollapsibleRow, EmptyState, IconButton, ResourceState, Section, Segmented, Value } from "../ui";
import { App } from "./App";
import { Artifacts } from "./Artifacts";
import { Browser } from "./Browser";
import { Changes } from "./Changes";
import { Details } from "./Details";
import { Files } from "./Files";
import type { PanelTabProps } from "./parts";
import { Review } from "./Review";
import { Schedules } from "./Schedules";
import { TabPage } from "./parts";
import type { Stage, StagePartId, StageTabId } from "./stage";
import { createWorkspacePeople } from "../lib/people";

export interface PanelProps extends PanelTabProps {
  actions: SessionActions;
  hosts: () => ConnectorInfo[] | null;
  hostsLoading: () => boolean;
}

type AuditEvent = { id: string; actorId: string; action: string; detail: unknown; createdAt: string };

function detailText(detail: unknown, person: (id: string) => Person): string {
  let value = detail;
  if (typeof detail === "string") {
    try { value = JSON.parse(detail); } catch { return detail; }
  }
  return JSON.stringify(withUsernames(value, person), null, 2) ?? "";
}

function Activity(props: PanelProps) {
  const audit = createResource<{ events: AuditEvent[] }>(() => `/api/sessions/${segment(props.sessionId)}/audit`);
  const people = createWorkspacePeople(() => props.session()?.workspaceId ?? null);
  const name = createUsername();
  return (
    <TabPage testID="panel-activity">
      <Section title="Audit log" action={<IconButton icon="refresh" label="Refresh activity" size={28} disabled={audit.loading()} onPress={audit.refresh} />}>
        <ResourceState inline loading={audit.loading() && !audit.data()} error={audit.error()} retry={audit.refresh}>
          <If when={audit.data()?.events.length} else={<EmptyState title="No activity" />}>
            <Each of={audit.data()?.events ?? []} key={event => event.id}>
              {event => (
                <CollapsibleRow title={event().action} hint={`${name(event().actorId)} · ${relativeTime(event().createdAt)}`}>
                  <View style={{ borderRadius: radius.medium, backgroundColor: palette().code, padding: 12 }}>
                    <Value monospace>{detailText(event().detail, people().person)}</Value>
                  </View>
                </CollapsibleRow>
              )}
            </Each>
          </If>
        </ResourceState>
      </Section>
    </TabPage>
  );
}

function DetailsTab(props: PanelProps) {
  return <TabPage testID="panel-overview"><Details {...props} /></TabPage>;
}

const components: Record<StagePartId, (props: PanelProps) => JSX.Element> = {
  review: Review, changes: Changes, app: App, browser: Browser, artifacts: Artifacts, files: Files, details: DetailsTab, schedules: Schedules, activity: Activity,
};

export const stageTabs: readonly { id: StageTabId; label: string; parts: readonly { id: StagePartId; label: string }[] }[] = [
  { id: "changes", label: "Changes", parts: [{ id: "review", label: "Pull request" }, { id: "changes", label: "Worktree" }] },
  { id: "preview", label: "Preview", parts: [{ id: "app", label: "App" }, { id: "browser", label: "Browser" }, { id: "artifacts", label: "Artifacts" }] },
  { id: "files", label: "Files", parts: [{ id: "files", label: "Files" }] },
  { id: "details", label: "Details", parts: [{ id: "details", label: "About" }, { id: "schedules", label: "Schedules" }, { id: "activity", label: "Activity" }] },
];

function Tab(props: { id: string; label: string; selected: boolean; onPress: () => void }) {
  return (
    <BaseButton role="tab" testID={`stage-tab-${props.id}`} accessibilityLabel={props.label} selected={props.selected} onPress={props.onPress}
      style={{ height: 44, justifyContent: "center", paddingHorizontal: 10, borderBottomWidth: 2, borderColor: props.selected ? palette().text : "transparent" }}
      hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.7 }}>
      <Text style={{ numberOfLines: 1, fontSize: text.body, fontWeight: props.selected ? weight.semibold : weight.normal, color: props.selected ? palette().text : palette().muted }}>{props.label}</Text>
    </BaseButton>
  );
}

export function StageTabs(props: { stage: Stage; chat?: boolean; expandable?: boolean }) {
  return (
    <View testID="stage-tabs" role="tablist" style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 6, borderBottomWidth: 1, borderColor: palette().border }}>
      <If when={props.chat}><Tab id="chat" label="Chat" selected={!props.stage.working()} onPress={props.stage.talk} /></If>
      <Each of={stageTabs} key={tab => tab.id}>
        {tab => <Tab id={tab().id} label={tab().label} selected={(!props.chat || props.stage.working()) && props.stage.tab() === tab().id} onPress={() => props.stage.show(tab().id)} />}
      </Each>
      <View style={{ flex: 1 }} />
      <If when={props.expandable}>
        <IconButton testID="stage-expand" icon={props.stage.full() ? "minimize" : "maximize"} size={28} label={props.stage.full() ? "Show the conversation" : "Give the work the whole window"}
          onPress={() => props.stage.setFull(!props.stage.full())} />
      </If>
    </View>
  );
}

export function SessionStage(props: PanelProps & { stage: Stage; full: () => boolean; askToMerge?: () => void }) {
  const parts = () => {
    const tab = stageTabs.find(item => item.id === props.stage.tab())!;
    if (tab.parts.length < 2) return [];
    return tab.id === "changes" && !props.session()?.pullRequest && props.stage.part() === "changes" ? [] : tab.parts;
  };
  const merges = () => (props.stage.tab() === "changes" && props.session()?.pullRequest?.state === "open" ? props.askToMerge : undefined);
  return (
    <View testID="session-panel" accessibilityLabel="The session's work" style={{ flex: 1 }}>
      <If when={parts().length}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderColor: palette().border }}>
          <Segmented<StagePartId> small testID="stage-part" value={props.stage.part()} onChange={props.stage.open} options={parts().map(part => ({ value: part.id, label: part.label }))} />
          <View style={{ flex: 1 }} />
          <If when={merges()}>{ask => <Button small variant="outline" label="Ask to merge" testID="stage-ask-merge" onPress={() => ask()()} />}</If>
        </View>
      </If>
      <Each of={[props.stage.part()]} key={id => id}>
        {id => {
          const Part = components[id()];
          return <Part {...props} backs={props.stage.backs} expanded={props.full} />;
        }}
      </Each>
    </View>
  );
}
