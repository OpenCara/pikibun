import { mount, signal, Text, View } from "nsh";
import { Root } from "../../src/Root";
import { setHostLauncher } from "../../src/lib/this-computer";
import { provideStandIn } from "./mesh";

const sent = signal<string[]>([]);

provideStandIn({ enrolled: true, removed: false, recoverySaved: true });
setHostLauncher(() => {
  const messages: ((value: unknown) => void)[] = [];
  const emit = (value: unknown) => setTimeout(() => { for (const listener of messages) listener(value); }, 1);
  const identity = { device: "d1", person: "u1" };
  emit({ type: "ready" });
  return {
    send: message => {
      const request = message as { type: string; id: number };
      sent.update(list => [...list, request.type]);
      if (request.type === "inspect") {
        emit({ type: "result", id: request.id, ok: true, inspection: { platform: "darwin", stateDir: "/Users/ada/.local/share/pikibun/connector", mode: "sandboxed", sandbox: "seatbelt",
          prerequisites: [], models: [{ provider: "anthropic", modelId: "claude-sonnet", name: "Claude Sonnet" }], identity } });
      } else if (request.type === "start") {
        emit({ type: "status", state: "starting" });
        emit({ type: "result", id: request.id, ok: true });
        emit({ type: "status", state: "connected", identity });
      } else emit({ type: "result", id: request.id, ok: true });
    },
    onMessage: listener => { messages.push(listener); },
    onOutput: () => undefined,
    onExit: () => undefined,
    end: () => undefined,
    kill: () => undefined,
  };
});

mount(() => (
  <View style={{ flex: 1 }}>
    <Text>{`host requests: ${sent().join(",")}`}</Text>
    <Root />
  </View>
));
