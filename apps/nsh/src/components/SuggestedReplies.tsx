import { Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { control, palette, radius, text } from "../theme";
import { phoneWidth } from "../ui";

export function SuggestedReplies(props: { replies: readonly string[]; testID: string; disabled: boolean; onPick: (reply: string) => void }) {
  return (
    <If when={props.replies.length > 0}>
      <View testID={props.testID} style={{ flexDirection: "row", flexWrap: "wrap", flexShrink: 1, minWidth: 0, maxWidth: "100%", gap: 8 }}>
        <Each of={props.replies} key={reply => reply}>
          {(reply, index) => (
            <BaseButton testID={`${props.testID}-${index()}`} accessibilityLabel={`Send: ${reply()}`} disabled={props.disabled} onPress={() => props.onPick(reply())}
              style={{ maxWidth: "100%", minHeight: phoneWidth() ? control.medium : control.small, justifyContent: "center", paddingHorizontal: 12, paddingVertical: 5, borderRadius: radius.large,
                borderWidth: 1, borderColor: palette().borderStrong, backgroundColor: palette().surface }}
              hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.8 }} disabledStyle={{ opacity: 0.5 }}>
              <Text style={{ fontSize: text.body, color: palette().text }}>{reply()}</Text>
            </BaseButton>
          )}
        </Each>
      </View>
    </If>
  );
}
