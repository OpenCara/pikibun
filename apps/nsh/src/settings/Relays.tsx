import { signal, untracked, View } from "nsh";
import {
  IROH_CHOICE, MOST_NAMED_RELAYS, normalRelay, PIKIBUN_RELAY, relayChoiceProblem, relayChoiceSummary, relayDescription, relayHost, relayMode, relayProblem, relaysChoice, sameRelayChoice,
  type RelayChoice, type RelayMode, type RelayPlace, type RelayPolicy,
} from "../../../../packages/shared/src/mesh-relays";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { deviceRelayChoice, relayPlace, saveRelayChoice, storedRelayChoice } from "../lib/relays";
import { hostsHere } from "../lib/this-computer";
import { createConnections, hostLink, PublicRelayNote } from "../hosts";
import { TextField } from "../form";
import { Button, CardBody, Feedback, Note, Row, Section, Segmented, Small, StatusDot } from "../ui";
import { SectionPage, type SectionProps } from "./parts";

export interface RelayDraft {
  mode: () => RelayMode;
  named: () => string[];
  setMode(mode: RelayMode): void;
  add(url: string): void;
  remove(url: string): void;
  reset(choice: RelayChoice): void;
  choice(): RelayChoice;
  problem(place: RelayPlace): string | undefined;
}

export function createRelayDraft(initial: RelayChoice): RelayDraft {
  const mode = signal<RelayMode>(relayMode(initial));
  const named = signal<string[]>([...initial.named]);
  const choice = (): RelayChoice => {
    const chosen = mode();
    return { iroh: chosen === "iroh" || chosen === "both", named: chosen === "named" || chosen === "both" ? named() : [] };
  };
  return {
    mode, named,
    setMode: next => mode.set(next),
    add: url => named.update(list => (list.includes(url) ? list : [...list, url])),
    remove: url => named.update(list => list.filter(item => item !== url)),
    reset(next) {
      mode.set(relayMode(next));
      named.set([...next.named]);
    },
    choice,
    problem(place) {
      if ((mode() === "named" || mode() === "both") && !named().length) return "Name at least one relay, or choose iroh's public relays";
      return relayChoiceProblem(choice(), place);
    },
  };
}

const modeHints: Record<RelayMode, string> = {
  iroh: "iroh's public relays, which iroh's makers (n0) run for everyone, rate-limited and meant for development. They read nothing, and learn which devices talk to which, from which addresses, when and how much.",
  named: "Only the relays you name: relay.pikibun.com, Pikibun's own, which carries the devices of the workspaces its administrator shares it with, or one of your own (pikibun connect --serve-relay). Only whoever runs them learns who talks to whom.",
  both: "The relays you name, and iroh's. iroh makes its home the one that answers first, so this device may still be reached through one of iroh's.",
  none: "No relay: direct paths only, on a LAN, a Tailscale or ZeroTier network, or an address the two can dial. A host elsewhere can't be reached, and can't reach this device.",
};

export function RelayEditor(props: { draft: RelayDraft; place: RelayPlace; testID: string; disabled?: boolean }) {
  const typed = signal("");
  const typedProblem = signal("");
  const modes = (): { value: RelayMode; label: string }[] => [
    { value: "iroh", label: "iroh's public" }, { value: "named", label: "Named" }, { value: "both", label: "Both" },
    ...(props.place.browser ? [] : [{ value: "none" as const, label: "None" }]),
  ];
  const naming = () => props.draft.mode() === "named" || props.draft.mode() === "both";
  const add = (text: string) => {
    const problem = relayProblem(text, props.place);
    if (problem) { typedProblem.set(problem); return; }
    if (untracked(props.draft.named).length >= MOST_NAMED_RELAYS) { typedProblem.set(`Name at most ${MOST_NAMED_RELAYS} relays`); return; }
    props.draft.add(normalRelay(text)!);
    typed.set("");
    typedProblem.set("");
  };
  return (
    <View testID={props.testID} style={{ gap: 12 }}>
      <Segmented<RelayMode> testID={`${props.testID}-mode`} value={props.draft.mode()} options={modes()} onChange={value => { if (!props.disabled) props.draft.setMode(value); }} />
      <Small>{modeHints[props.draft.mode()]}</Small>
      <If when={naming()}>
        <View style={{ gap: 8 }}>
          <Each of={props.draft.named()} key={url => url}>
            {url => (
              <View testID={`${props.testID}-named`} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}><Small>{relayDescription(url())}</Small></View>
                <Button small variant="ghost" icon="x" label="Remove" disabled={props.disabled} onPress={() => props.draft.remove(url())} />
              </View>
            )}
          </Each>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <TextField flex compact testID={`${props.testID}-url`} value={typed()} onChange={value => { typed.set(value); typedProblem.set(""); }} placeholder="https://relay.example.com"
              keyboardType="url" autoCapitalize="none" autoCorrect={false} maxLength={300} disabled={props.disabled} onSubmit={() => add(typed())} />
            <Button small variant="outline" icon="plus" label="Add" testID={`${props.testID}-add`} disabled={props.disabled || !typed().trim()} onPress={() => add(typed())} />
          </View>
          <If when={!props.place.browser && !props.draft.named().includes(PIKIBUN_RELAY)}>
            <View style={{ flexDirection: "row" }}>
              <Button small variant="ghost" icon="plus" label="Add relay.pikibun.com" testID={`${props.testID}-pikibun`} disabled={props.disabled} onPress={() => add(PIKIBUN_RELAY)} />
            </View>
          </If>
          <If when={typedProblem()}><Small tone="danger">{typedProblem()}</Small></If>
        </View>
      </If>
    </View>
  );
}

export function relaysInUse(): RelayChoice | undefined {
  const relays = session().mesh.relays?.();
  return relays === undefined ? undefined : relaysChoice(relays);
}

export function Relays(_props: SectionProps) {
  const mesh = untracked(session).mesh;
  const browser = mesh.kind === "browser";
  const place = signal<RelayPlace>(browser ? { browser: true } : {});
  void relayPlace(browser).then(found => place.set(found));
  const loaded = signal(false);
  const inUse = signal<RelayChoice | undefined>(relaysInUse());
  const draft = createRelayDraft(deviceRelayChoice() ?? inUse() ?? IROH_CHOICE);
  void storedRelayChoice().then(stored => {
    if (stored) draft.reset(stored);
    loaded.set(true);
  });
  const action = createAction();
  const connections = createConnections(() => "/api/connectors");
  const changed = () => !sameRelayChoice(draft.choice(), deviceRelayChoice() ?? inUse() ?? IROH_CHOICE);
  const policy = createResource<{ policy: RelayPolicy | null }>(() => "/api/relays/workspaces", 30_000);
  const governing = () => (policy.data()?.policy?.relays.length ? policy.data()!.policy! : undefined);
  const save = (choice: RelayChoice | undefined) => {
    let reopened: boolean | "workspace" | undefined;
    void action.run(async () => {
      reopened = mesh.useRelays ? await mesh.useRelays(choice) : undefined;
      await saveRelayChoice(choice);
      inUse.set(relaysInUse());
      if (choice) draft.reset(choice);
      else if (inUse()) draft.reset(inUse()!);
    }, () => {
      const saved = choice ? "Saved on this device." : "This device uses its default relays again.";
      const applied = reopened === "workspace" ? " Your workspaces name the relays this device uses, so it takes this choice only once none of them does."
        : reopened === true ? " It opened its endpoint again with them: it is reached through them from now on, and its connections to hosts were made afresh."
        : reopened === false ? " A request was under way, so the endpoint wasn't opened again: it takes them the next time Pikibun opens."
          : " It takes them the next time Pikibun opens.";
      return `${saved}${applied}${hostsHere ? " Local hosts that use this device's relays take them from their next start." : ""}`;
    });
  };
  const problem = () => draft.problem(place());
  const connectors = () => connections.data()?.connectors ?? [];
  const relayed = () => connectors().filter(connector => hostLink(connector)?.method === "relay");
  return (
    <SectionPage testID="settings-relays">
      <Section title="Relays" testID="relays-choice"
        info="Two devices talk directly where their networks allow, and through a relay otherwise. A relay carries what is encrypted between the two ends and reads none of it; it learns which devices talk to which, from which addresses, when and how much. This device's relays are where it is reached, and what it uses where a direct path isn't found. A host is reached at the relay its own address names, which its own setting chooses.">
        <Row title="In use now" testID="relays-in-use" hint={inUse() ? relayChoiceSummary(inUse()!) : "This build doesn't say"} />
        <If when={governing()}>
          {named => (
            <Row title="Named by your workspaces" testID="relays-workspaces" leading={<StatusDot tone={named().conflict ? "warning" : "success"} />}
              hint={`${named().from.map(item => item.name).join(", ")} ${named().from.length === 1 ? "names" : "name"} ${named().relays.map(url => relayHost(url) ?? url).join(", ")}: this device uses them, whatever is chosen below.`
                + (named().conflict ? " Those workspaces name different relays: this device is reached at whichever answers first, which another workspace's members may not be let through." : "")
                + (named().unusable?.length ? ` A browser can't use ${named().unusable!.map(url => relayHost(url) ?? url).join(", ")}.` : "")} />
          )}
        </If>
        <CardBody>
          <RelayEditor draft={draft} place={place()} testID="relays" disabled={action.busy() || !loaded()} />
          <If when={browser}>
            <Small>A browser reaches its peers only through a relay with a certificate browsers trust, so it offers no choice without one, and only through a relay the page's Content-Security-Policy lets it reach, which whoever serves the page sets. Without a choice here, it uses the relays the page names (mesh.json beside it), or iroh's.</Small>
          </If>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Button variant="primary" testID="relays-save" label={action.busy() ? "Saving…" : "Use these relays"} disabled={action.busy() || !loaded() || Boolean(problem()) || !changed()}
              onPress={() => save(draft.choice())} />
            <If when={deviceRelayChoice()}>
              <Button variant="ghost" testID="relays-default" label={browser ? "Use the page's relays" : "Use iroh's, the default"} disabled={action.busy()} onPress={() => save(undefined)} />
            </If>
          </View>
          <If when={problem() && changed()}><Small tone="danger" testID="relays-problem">{problem()!}</Small></If>
          <Feedback error={action.error()} notice={action.notice()} />
        </CardBody>
      </Section>
      <Section title="Your hosts through a relay" testID="relays-hosts"
        info="Each connected host this device reaches through a relay, and which. Hosts reached directly aren't listed.">
        <If when={relayed().length} else={<Row title={connections.data() ? "None" : "Checking…"} hint={connections.data() ? "This device reaches every connected host of yours directly, or none is connected." : undefined} />}>
          <Each of={relayed()} key={connector => connector.id}>
            {connector => (
              <Row testID={`relays-host-${connector().id}`} title={connector().name}
                hint={hostLink(connector())?.address ? relayDescription(hostLink(connector())!.address!) : "A relay iroh didn't name"}
                trailing={<Small>{relayHost(hostLink(connector())?.address) ?? "Relay"}</Small>} />
            )}
          </Each>
        </If>
        <PublicRelayNote connectors={connectors()} here />
      </Section>
      <Note testID="relays-kept">{`Kept on this device, not shared with your other devices: each chooses its own.${hostsHere ? " The hosts the app starts here use these relays too, unless one is given its own on its page under Local hosts." : ""}`}</Note>
    </SectionPage>
  );
}
