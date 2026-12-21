import { effect, Scroll, signal, Text, untracked, View, type JSX, type Signal } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { PageRoute } from "../lib/page";
import { takeRevealed } from "../lib/settings-tabs";
import { Icon } from "../icons";
import { layout, palette, radius, text } from "../theme";
import type { Action } from "../lib/resource";
import { Button, EmptyState, Feedback } from "../ui";

export interface SectionProps {
  id?: string;
  go: (route: PageRoute) => void;
}

export function SectionPage(props: { children?: JSX.Element; testID?: string }) {
  return (
    <Scroll testID={props.testID} style={{ flex: 1 }}
      contentStyle={{ gap: 32, paddingHorizontal: 24, paddingTop: 32, paddingBottom: 48, width: "100%", maxWidth: layout.content, alignSelf: "center" }}>
      {props.children}
    </Scroll>
  );
}

export function NotYetHere(props: { what: string }) {
  return (
    <EmptyState title="Coming to this app">
      {`${props.what} isn't in this app yet.`}
    </EmptyState>
  );
}

export function SettingsActions(props: { action: Action; label: string; onPress: () => void; testID?: string; disabled?: boolean }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
      <View style={{ flex: 1, minWidth: 160 }}><Feedback error={props.action.error()} notice={props.action.notice()} /></View>
      <Button testID={props.testID} variant="primary" label={props.label} disabled={props.action.busy() || props.disabled} onPress={props.onPress} />
    </View>
  );
}

function createAdvanced(items: () => readonly string[]): Signal<boolean> {
  const open = signal(false);
  effect(() => {
    if (takeRevealed(items())) untracked(() => open.set(true));
  });
  return open;
}

function AdvancedToggle(props: { title: string; items: readonly string[]; open: boolean; onToggle: () => void; framed?: boolean; testID?: string }) {
  return (
    <BaseButton testID={props.testID} role="button" accessibilityLabel={props.title} accessibilityState={{ expanded: props.open }} onPress={props.onToggle}
      style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 12, paddingHorizontal: 16, borderColor: palette().border,
        ...(props.framed ? { borderWidth: 1, borderRadius: radius.large, backgroundColor: palette().surface } : { borderTopWidth: 1 }) }}
      hoverStyle={{ backgroundColor: palette().hover }} activeStyle={{ opacity: 0.7 }}>
      <Icon name="settings" size={16} color={palette().muted} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: text.body, color: palette().text }}>{props.title}</Text>
        <If when={props.items.length}>
          <Text testID={props.testID ? `${props.testID}-hint` : undefined} style={{ fontSize: text.small, lineHeight: 19, color: palette().muted }}>{props.items.join(" · ")}</Text>
        </If>
      </View>
      <Icon name={props.open ? "chevron-down" : "chevron-right"} size={16} color={palette().muted} />
    </BaseButton>
  );
}

export function AdvancedSettings(props: { items: readonly string[]; children?: JSX.Element; testID: string }) {
  const open = createAdvanced(() => props.items);
  return (
    <View testID={props.testID} style={{ gap: 32 }}>
      <AdvancedToggle framed title="Advanced settings" items={props.items} open={open()} onToggle={() => open.update(value => !value)} testID={`${props.testID}-toggle`} />
      <If when={open()}>{props.children}</If>
    </View>
  );
}

export function AdvancedRows(props: { items: readonly string[]; children?: JSX.Element; testID: string }) {
  const open = createAdvanced(() => props.items);
  return (
    <>
      <AdvancedToggle title="Advanced" items={props.items} open={open()} onToggle={() => open.update(value => !value)} testID={`${props.testID}-toggle`} />
      <If when={open()}>{props.children}</If>
    </>
  );
}
