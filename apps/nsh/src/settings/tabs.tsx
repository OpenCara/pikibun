import { Scroll, View, type JSX } from "nsh";
import type { TabInfo } from "../lib/own-tabs";
import { control, layout, palette } from "../theme";
import { Segmented, Small } from "../ui";
import { SectionPage } from "./parts";

export function TabbedPage<T extends string>(props: {
  tab: T; onTab: (tab: T) => void; tabs: readonly TabInfo<T>[]; pages: Record<T, () => JSX.Element>; prefix: string; testID: string; header?: JSX.Element;
}) {
  return (
    <View testID={props.testID} style={{ flex: 1 }}>
      <View style={{ paddingTop: 16, borderBottomWidth: 1, borderColor: palette().border }}>
        <View style={{ width: "100%", maxWidth: layout.content, alignSelf: "center", gap: 10, paddingHorizontal: 24, paddingBottom: 12 }}>
          {props.header}
          <View style={{ flexDirection: "row", alignItems: "center", minHeight: control.small }}>
            <Scroll horizontal scrollbar={false} style={{ flex: 1 }}>
              <Segmented<T> small testID={`${props.prefix}-tabs`} value={props.tab} onChange={value => props.onTab(value)}
                options={props.tabs.map(item => ({ value: item.value, label: item.label }))} />
            </Scroll>
          </View>
          <Small testID={`${props.prefix}-tab-hint`}>{props.tabs.find(item => item.value === props.tab)!.hint}</Small>
        </View>
      </View>
      <Each of={[props.tab]} key={value => value}>
        {current => <SectionPage testID={`${props.prefix}-tab-${current()}`}>{props.pages[current()]()}</SectionPage>}
      </Each>
    </View>
  );
}
