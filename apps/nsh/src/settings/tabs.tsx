import { effect, Scroll, signal, untracked, View, type JSX, type Signal } from "nsh";
import { shownTab, takeTab, type TabInfo } from "../lib/settings-tabs";
import { control, layout, palette } from "../theme";
import { Segmented, Small } from "../ui";
import { SectionPage } from "./parts";

export function createTab<T extends string>(section: string, id: () => string | undefined, tabs: readonly TabInfo<T>[]): Signal<T> {
  const tab = signal<T>(tabs[0]!.value);
  effect(() => {
    const wanted = takeTab(section, untracked(id));
    if (wanted && tabs.some(item => item.value === wanted)) untracked(() => tab.set(wanted as T));
  });
  effect(() => {
    const shown = tab();
    untracked(() => shownTab.set({ section, ...(id() ? { id: id()! } : {}), tab: shown }));
  });
  return tab;
}

export function TabbedPage<T extends string>(props: {
  tab: Signal<T>; tabs: readonly TabInfo<T>[]; pages: Record<T, () => JSX.Element>; prefix: string; testID: string; header?: JSX.Element;
}) {
  const tab = props.tab;
  return (
    <View testID={props.testID} style={{ flex: 1 }}>
      <View style={{ paddingTop: 16, borderBottomWidth: 1, borderColor: palette().border }}>
        <View style={{ width: "100%", maxWidth: layout.content, alignSelf: "center", gap: 10, paddingHorizontal: 24, paddingBottom: 12 }}>
          {props.header}
          <View style={{ flexDirection: "row", alignItems: "center", minHeight: control.small }}>
            <Scroll horizontal scrollbar={false} style={{ flex: 1 }}>
              <Segmented<T> small testID={`${props.prefix}-tabs`} value={tab()} onChange={value => tab.set(value)}
                options={props.tabs.map(item => ({ value: item.value, label: item.label }))} />
            </Scroll>
          </View>
          <Small testID={`${props.prefix}-tab-hint`}>{props.tabs.find(item => item.value === tab())!.hint}</Small>
        </View>
      </View>
      <Each of={[tab()]} key={value => value}>
        {current => <SectionPage testID={`${props.prefix}-tab-${current()}`}>{props.pages[current()]()}</SectionPage>}
      </Each>
    </View>
  );
}
