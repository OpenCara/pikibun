import { View, type JSX } from "nsh";
import { TabRow } from "../components/TabRow";
import { createResource } from "../lib/resource";
import { youTabs, type YouTab } from "../lib/own-tabs";
import type { PageRoute } from "../lib/page";
import { ConnectedAccountsSection } from "../settings/accounts";
import { Appearance, ThisApp } from "../settings/Appearance";
import { LibrarySection } from "../settings/library";
import { Notifications } from "../settings/Notifications";
import { AdvancedSettings, SectionPage } from "../settings/parts";
import { BackupSection, DevicesSection, PersonSection, ProfileDetails, RecoverySection, SessionDefaults } from "../settings/Profile";
import { TemplatesSection } from "../settings/templates";
import { Small } from "../ui";

export function YouPage(props: { tab: YouTab; onTab: (tab: YouTab) => void; go: (route: PageRoute) => void }) {
  const recovery = createResource<{ made: boolean; kept: boolean }>(() => "/api/me/recovery");
  const pages: Record<YouTab, () => JSX.Element> = {
    profile: () => <><ProfileDetails /><AdvancedSettings testID="profile-advanced" items={["Person"]}><PersonSection /></AdvancedSettings></>,
    devices: () => <><DevicesSection /><RecoverySection onForgotten={recovery.refresh} /><BackupSection /></>,
    accounts: () => <ConnectedAccountsSection />,
    sessions: () => <><SessionDefaults /><LibrarySection /><TemplatesSection /></>,
    preferences: () => <><Appearance /><Notifications /><ThisApp /></>,
  };
  return (
    <View testID="you-page" style={{ flex: 1 }}>
      <TabRow<YouTab> testID="you-tabs" tabs={youTabs} tab={props.tab} onTab={props.onTab} waits={tab => (tab === "devices" && recovery.data()?.kept ? "your recovery code isn't written down yet" : undefined)} />
      <Each of={[props.tab]} key={value => value}>
        {current => (
          <SectionPage testID={`you-tab-${current()}`}>
            <Small testID="you-tab-hint">{youTabs.find(item => item.value === current())!.hint}</Small>
            {pages[current()]()}
          </SectionPage>
        )}
      </Each>
    </View>
  );
}
