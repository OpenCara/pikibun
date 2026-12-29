import { Scroll, View } from "nsh";
import { canCreateSessions, type Workspace } from "../shared";
import type { PageRoute } from "../lib/page";
import { pageAt, partHint, placeAt, workspaceTabs, type WorkspaceAt, type WorkspacePart } from "../lib/workspace-tabs";
import { SectionPage } from "../settings/parts";
import { WorkspaceSettings } from "../settings/Workspaces";
import { palette } from "../theme";
import { Button, Segmented, Small, TabButton } from "../ui";
import { Room } from "./Room";

export function WorkspacePage(props: {
  workspace: Workspace; at: WorkspaceAt; onAt: (at: WorkspaceAt) => void; wide?: boolean; openSession: (id: string) => void; onSessions: () => void; go: (route: PageRoute) => void;
}) {
  const tab = () => workspaceTabs.find(item => item.value === props.at.tab)!;
  const page = () => pageAt(props.at);
  const tabs = () => (
    <Each of={workspaceTabs} key={item => item.value}>
      {item => <TabButton testID={`workspace-tabs-${item().value}`} label={item().label} selected={props.at.tab === item().value} onPress={() => props.onAt(placeAt(item().value))} />}
    </Each>
  );
  return (
    <View testID="workspace-page" style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 6, paddingRight: 12, borderBottomWidth: 1, borderColor: palette().border }}>
        <Scroll horizontal scrollbar={false} style={{ flex: 1 }}><View role="tablist" style={{ flexDirection: "row" }}>{tabs()}</View></Scroll>
        <If when={props.wide}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Button small variant="ghost" label="Sessions" testID="workspace-sessions" onPress={props.onSessions} />
            <If when={canCreateSessions(props.workspace.role)}>
              <Button small variant="outline" icon="plus" label="New session" testID="workspace-new-session" onPress={() => props.go({ name: "new", workspaceId: props.workspace.id })} />
            </If>
          </View>
        </If>
      </View>
      <Each of={[page()]} key={value => value}>
        {current => {
          const shown = current();
          if (shown === "room") return <Room workspace={props.workspace} openSession={props.openSession} go={props.go} />;
          return (
            <SectionPage testID={`workspace-tab-${shown}`}>
              <View style={{ gap: 10 }}>
                <If when={tab().parts}>
                  {parts => (
                    <Scroll horizontal scrollbar={false}>
                      <Segmented<WorkspacePart> small testID="workspace-parts" value={props.at.part ?? parts()[0]!.value} onChange={part => props.onAt({ tab: props.at.tab, part })}
                        options={parts().map(item => ({ value: item.value, label: item.label }))} />
                    </Scroll>
                  )}
                </If>
                <If when={partHint(props.at)}>{hint => <Small testID="workspace-tab-hint">{hint()}</Small>}</If>
              </View>
              <WorkspaceSettings workspace={props.workspace} page={shown} go={props.go} />
            </SectionPage>
          );
        }}
      </Each>
    </View>
  );
}
