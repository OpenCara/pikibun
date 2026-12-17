import { untracked, View } from "nsh";
import type { TrustedHostsResponse } from "../../../../packages/shared/src/trusted-hosts";
import { segment } from "../shared";
import { session } from "../lib/auth";
import { createAction, createResource, type Action } from "../lib/resource";
import { Icon } from "../icons";
import { palette } from "../theme";
import { CheckControl } from "../form";
import { CardBody, confirm, Feedback, Note, Row, Section } from "../ui";
import { Card, GroupTitle } from "./accounts";

export interface TokenHost { id: string; name: string; trusted: boolean; reached?: boolean }

export const tokenTrustNotes = [
  "A session uses only the tokens its own host keeps: a token another of your hosts keeps doesn't reach it.",
  "A token or key you add goes to one of your hosts: the first you trust, or else the first that is up. Hosts you trust pass your Git tokens and model keys to each other, so a token kept by one is kept by all of them. Turn this on for each host whose sessions should use them.",
  "Whoever controls a host can read the tokens it keeps while they are valid: trust only hosts you control. A host you stop trusting forgets the tokens another host gave it, the next time it hears of the change.",
];

const tokenTrustInfo = <View style={{ gap: 8 }}><Note>{tokenTrustNotes[0]!}</Note><Note>{tokenTrustNotes[1]!}</Note><Note>{tokenTrustNotes[2]!}</Note></View>;

export const BROWSER_TRUST = "set from the app or one of your hosts, not a browser";

const inBrowser = () => untracked(session).mesh.kind === "browser";

export function tokenTrustHint(host: TokenHost): string {
  const hint = host.trusted ? "Trusted: keeps the same tokens and model keys as the other hosts you trust" : "Not trusted: keeps only the tokens and keys given to it, and passes them to no other host";
  const reached = host.reached === false ? `${hint} · not reached now` : hint;
  return inBrowser() ? `${reached} · ${BROWSER_TRUST}` : reached;
}

async function changeTokenTrust(action: Action, host: TokenHost, on: boolean, others: number, changed: () => void): Promise<void> {
  if (action.busy() || on === host.trusted) return;
  if (on && !await confirm({ title: `Trust ${host.name} with your tokens?`, confirmLabel: "Trust host", destructive: true,
    message: `${host.name} will keep the same Git tokens and model keys as the other hosts you trust, the ones you add later too, and its sessions will use them. Whoever controls ${host.name} can read them while they are valid.` })) return;
  const done = await action.run(async () => {
    await session().api(`/api/trusted-hosts/${segment(host.id)}`, { method: on ? "PUT" : "DELETE" });
  }, !on ? `${host.name} no longer gets your tokens. It forgets the ones another host gave it.`
    : others ? `${host.name} now keeps the tokens and model keys of the other ${others === 1 ? "host" : `${others} hosts`} you trust.`
      : `${host.name} is trusted. Trust another of your hosts too: trusted hosts pass your tokens to each other.`);
  if (done) changed();
}

function TokenTrustToggle(props: { host: TokenHost; action: Action; others: number; changed: () => void; testID: string }) {
  return (
    <CheckControl testID={props.testID} label={`Trust ${props.host.name} with my tokens`} checked={props.host.trusted} disabled={props.action.busy() || inBrowser()}
      onChange={on => void changeTokenTrust(props.action, props.host, on, props.others, props.changed)} />
  );
}

export function TokenHostsGroup(props: { hosts: TokenHost[]; changed: () => void }) {
  const action = createAction();
  const trustedOthers = (host: TokenHost) => props.hosts.filter(item => item.trusted && item.id !== host.id).length;
  return (
    <View testID="token-hosts" style={{ gap: 8 }}>
      <GroupTitle>Hosts that keep your tokens</GroupTitle>
      <Card>
        <If when={props.hosts.length} else={<Row testID="token-hosts-empty" leading={<Icon name="server" size={16} color={palette().muted} />} title="No hosts of yours"
          hint="Your tokens and keys are kept by your hosts: pair one under Hosts" />}>
          <Each of={props.hosts} key={host => host.id}>
            {host => (
              <Row testID={`token-host-${host().id}`} leading={<Icon name="server" size={16} color={palette().muted} />} title={host().name} hint={tokenTrustHint(host())}
                trailing={<TokenTrustToggle host={host()} action={action} others={trustedOthers(host())} changed={props.changed} testID={`token-host-toggle-${host().id}`} />} />
            )}
          </Each>
        </If>
        <CardBody><Note>{tokenTrustNotes[0]!}</Note></CardBody>
        <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      </Card>
    </View>
  );
}

export function HostTokenTrustSection(props: { id: string; name: string }) {
  const trusted = createResource<TrustedHostsResponse>(() => "/api/trusted-hosts");
  const action = createAction();
  const listed = () => trusted.data()?.hosts ?? [];
  const host = (): TokenHost => ({ id: props.id, name: props.name, trusted: listed().some(item => item.connectorId === props.id) });
  const others = () => listed().filter(item => item.connectorId !== props.id).length;
  return (
    <Section title="Your tokens" testID="host-token-trust" info={tokenTrustInfo}>
      <Row title="Trust with my tokens" testID="host-token-trust-row" hint={trusted.data() ? tokenTrustHint(host()) : trusted.error() ? undefined : "Loading…"}
        trailing={<If when={trusted.data()}>
          <TokenTrustToggle host={host()} action={action} others={others()} changed={trusted.refresh} testID="host-token-trust-toggle" />
        </If>} />
      <If when={trusted.error() || action.error() || action.notice()}><CardBody><Feedback error={trusted.error() || action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}
