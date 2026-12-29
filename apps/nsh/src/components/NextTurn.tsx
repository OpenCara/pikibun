import { Text } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { useWork } from "../lib/work";
import { shortId, type YourTurn } from "../shared";
import { palette, radius, text } from "../theme";
import { TurnCount } from "../ui";
import { offerTitle } from "./YourTurn";

export function turnTitle(item: YourTurn): string {
  if (item.kind === "session") return item.session.title;
  if (item.kind === "mention") return `${item.mention.authorName} mentioned you`;
  if (item.kind === "request") return `${item.request.name || shortId(item.request.person)} asks to join`;
  return offerTitle(item.offer);
}

const isSession = (item: YourTurn, id: string) => item.kind === "session" && item.session.id === id;

export function nextTurn(items: readonly YourTurn[], sessionId: string): YourTurn | undefined {
  const next = items[(items.findIndex(item => isSession(item, sessionId)) + 1) % Math.max(items.length, 1)];
  return next && !isSession(next, sessionId) ? next : undefined;
}

export function NextTurn(props: { sessionId: string; compact?: boolean; onNext: (item: YourTurn) => void }) {
  const work = useWork();
  const items = () => work.work().yours.filter(item => work.listed(item.workspaceId));
  return (
    <If when={nextTurn(items(), props.sessionId)}>
      {next => (
        <BaseButton testID="next-turn" accessibilityLabel={`Next: ${turnTitle(next())}`} onPress={() => props.onNext(next())}
          style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 32, maxWidth: 300, paddingLeft: 6, paddingRight: 12, borderRadius: radius.medium, borderWidth: 1, borderColor: palette().borderStrong }}
          hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.8 }}>
          <TurnCount count={items().filter(item => !isSession(item, props.sessionId)).length} />
          <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: text.body, color: palette().text }}>{props.compact ? "Next" : `Next: ${turnTitle(next())}`}</Text>
        </BaseButton>
      )}
    </If>
  );
}
