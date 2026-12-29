import { Scroll, View, type JSX } from "nsh";
import { palette } from "../theme";
import { TabButton } from "../ui";

export function TabRow<T extends string>(props: {
  testID: string; tabs: readonly { value: T; label: string }[]; tab: T; onTab: (tab: T) => void; waits?: (tab: T) => string | undefined; trailing?: JSX.Element;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 6, paddingRight: 12, borderBottomWidth: 1, borderColor: palette().border }}>
      <Scroll horizontal scrollbar={false} style={{ flex: 1 }}>
        <View role="tablist" style={{ flexDirection: "row" }}>
          <Each of={props.tabs} key={item => item.value}>
            {item => <TabButton testID={`${props.testID}-${item().value}`} label={item().label} waits={props.waits?.(item().value)} selected={props.tab === item().value} onPress={() => props.onTab(item().value)} />}
          </Each>
        </View>
      </Scroll>
      {props.trailing}
    </View>
  );
}
