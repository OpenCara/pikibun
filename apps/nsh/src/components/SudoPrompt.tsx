import { signal, Text, View } from "nsh";
import type { SudoPromptView } from "../../../../packages/shared/src/types";
import { sealSudoPassword } from "../../../../packages/shared/src/sudo-seal";
import { segment } from "../shared";
import { session } from "../lib/auth";
import { createAction } from "../lib/resource";
import { TextField } from "../form";
import { Icon } from "../icons";
import { monospace, palette, radius, text, weight } from "../theme";
import { Button, Feedback, Small } from "../ui";

export function SudoPrompt(props: { sessionId: string; prompt: SudoPromptView; hostName?: string; canAnswer: boolean; privateWorkspace: boolean; readsOnly?: boolean }) {
  const password = signal("");
  const action = createAction();
  const tone = () => palette().tones.warning;
  const declines = () => props.canAnswer && !props.readsOnly;
  const answers = () => declines() && props.privateWorkspace;
  function answer(decline: boolean) {
    const typed = password();
    if (action.busy() || (!decline && !typed)) return;
    password.set("");
    void action.run(async () => {
      const key = props.prompt.key;
      const body = decline ? { id: props.prompt.id, decline: true }
        : key ? { id: props.prompt.id, sealed: await sealSudoPassword(key, props.prompt.id, typed) } : { id: props.prompt.id, password: typed };
      await session().api(`/api/sessions/${segment(props.sessionId)}/sudo`, { method: "POST", body });
    });
  }
  return (
    <View testID="sudo-prompt" role="alert" style={{ gap: 8, padding: 12, borderRadius: radius.large, borderWidth: 1, borderColor: tone().text, backgroundColor: tone().background }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="lock" size={16} color={tone().text} />
        <Text style={{ flex: 1, fontSize: text.body, fontWeight: weight.medium, color: palette().text }}>
          {`sudo asks for ${props.canAnswer ? "your" : "the host owner's"} password${props.hostName ? ` on ${props.hostName}` : ""}`}
        </Text>
      </View>
      <Small>{`sudo's prompt: “${props.prompt.prompt}”${props.prompt.command ? ", while this command ran:" : ""}`}</Small>
      <If when={props.prompt.command}>
        {command => (
          <View selectable style={{ borderRadius: radius.medium, backgroundColor: palette().code, paddingHorizontal: 10, paddingVertical: 6 }}>
            <Text testID="sudo-command" style={{ fontFamily: monospace, fontSize: text.small, color: palette().text }}>{command()}</Text>
          </View>
        )}
      </If>
      <If when={answers()}
        else={<Small>{props.canAnswer ? (props.readsOnly ? "A browser only reads your personal sessions. Answer it in Pikibun's app instead."
          : "sudo takes a password only in your personal sessions and in a workspace you are alone in. Decline it here, and run the command in a terminal instead.")
          : "Waiting for the host's owner to answer it. Only they can, and only in their own sessions."}</Small>}>
        <TextField testID="sudo-password" masked autoFocus value={password()} onChange={value => password.set(value)} onSubmit={() => answer(false)}
          placeholder="Your password" accessibilityLabel="Your password for sudo" autoCapitalize="none" autoCorrect={false} maxLength={1024} disabled={action.busy()} />
        <Small>It goes to this one sudo command on the host and nowhere else: not into the chat, the transcript or the agent's context, and nothing keeps it. The agent can ask through sudo too, so answer only for a command you expect.</Small>
      </If>
      <If when={declines()}>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Button small variant="ghost" label="Decline" testID="sudo-decline" disabled={action.busy()} onPress={() => answer(true)} />
          <If when={answers()}>
            <Button small variant="primary" label="Send to sudo" testID="sudo-send" disabled={action.busy() || !password()} onPress={() => answer(false)} />
          </If>
        </View>
      </If>
      <Feedback error={action.error()} />
    </View>
  );
}
