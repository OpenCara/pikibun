import { effect, signal, untracked, View } from "nsh";
import type { ModelKeySummary } from "../../../../packages/shared/src/model-keys";
import { segment } from "../shared";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Icon } from "../icons";
import { palette } from "../theme";
import { CheckControl, Field, Select, TextField } from "../form";
import { Badge, Button, CardBody, confirm, Feedback, FormSheet, Note, ResourceState, Row } from "../ui";
import { Card, GroupTitle } from "./accounts";

export interface ModelKeyLending { id: string; name: string; state: "none" | "offered" | "accepted" | "disabled" | "disallowed" }

export type KeptModelKey = ModelKeySummary & { hosts: string[]; workspaces: ModelKeyLending[] };

export interface ModelKeyList {
  keys: KeptModelKey[];
  providers: { id: string; name: string }[];
  hosts: { id: string; name: string; trusted: boolean; reached: boolean }[];
}

const lendingHint: Record<ModelKeyLending["state"], string> = {
  none: "Not lent",
  offered: "Offered: waiting for an owner or admin to accept it",
  accepted: "Lent: its members' sessions on your hosts run on it",
  disabled: "Lent, but an owner or admin turned it off",
  disallowed: "An owner or admin disallowed it",
};

export function modelKeyHint(key: KeptModelKey, providers: ModelKeyList["providers"], hosts: ModelKeyList["hosts"]): string {
  const provider = providers.find(item => item.id === key.provider)?.name ?? key.provider;
  const kept = key.hosts.map(id => hosts.find(host => host.id === id)?.name ?? id.slice(0, 8));
  const lent = key.workspaces.filter(item => item.state === "accepted" || item.state === "offered").map(item => item.name);
  return [
    `${provider}${key.kind === "subscription" ? " subscription" : ""} · …${key.hint}`,
    key.models ? key.models.join(", ") : "all its models",
    `kept by ${kept.join(", ")}`,
    ...(lent.length ? [`lent to ${lent.join(", ")}`] : []),
  ].join(" · ");
}

export function ModelKeysGroup() {
  const resource = createResource<ModelKeyList>(() => "/api/me/model-keys");
  const action = createAction();
  const adding = signal(false);
  const lending = signal<string | null>(null);
  const keys = () => resource.data()?.keys ?? [];
  const lent = () => keys().find(key => key.id === lending()) ?? null;
  async function remove(key: KeptModelKey) {
    if (action.busy()) return;
    if (!await confirm({ title: "Forget model key", destructive: true, confirmLabel: "Forget",
      message: `Forget ${key.name}? Your hosts delete it, and the workspaces it is lent to lose it. Sessions on its models fail their next request until they choose another model. The provider still accepts the key until you revoke it there.` })) return;
    void action.run(async () => {
      await session().api(`/api/me/model-keys/${segment(key.id)}`, { method: "DELETE" });
      resource.refresh();
    }, `${key.name} forgotten.`);
  }
  return (
    <View testID="model-keys" style={{ gap: 8 }}>
      <GroupTitle action={<Button small variant="outline" icon="plus" label="Add key" testID="model-key-add" disabled={action.busy()} onPress={() => adding.set(true)} />}>Models</GroupTitle>
      <Card>
        <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
          <If when={keys().length} else={<Row testID="model-keys-empty" leading={<Icon name="sparkles" size={16} color={palette().muted} />} title="No keys of yours"
            hint="Add an API key, or a Claude subscription's token, and your sessions run on its models beside your hosts' own" />}>
            <Each of={keys()} key={key => key.id}>
              {key => (
                <Row testID={`model-key-${key().id}`} leading={<Icon name="key" size={16} color={palette().muted} />} title={key().name}
                  hint={modelKeyHint(key(), resource.data()?.providers ?? [], resource.data()?.hosts ?? [])}
                  trailing={<>
                    <If when={key().kind === "subscription"}><Badge>Subscription</Badge></If>
                    <If when={key().kind === "api"}>
                      <Button small variant="ghost" label="Lend" testID={`model-key-lend-${key().id}`} disabled={action.busy()} onPress={() => lending.set(key().id)} />
                    </If>
                    <Button small variant="ghost" label="Forget" testID={`model-key-remove-${key().id}`} disabled={action.busy()} onPress={() => void remove(key())} />
                  </>} />
              )}
            </Each>
          </If>
        </ResourceState>
        <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      </Card>
      <AddModelKeySheet open={adding()} providers={resource.data()?.providers ?? []} close={() => adding.set(false)} added={resource.refresh} />
      <LendModelKeySheet modelKey={lent()} close={() => lending.set(null)} changed={resource.refresh} />
    </View>
  );
}

export function AddModelKeySheet(props: { open: boolean; providers: ModelKeyList["providers"]; close: () => void; added: () => void }) {
  const provider = signal<string | undefined>(undefined);
  const key = signal("");
  const name = signal("");
  const models = signal("");
  const action = createAction();
  effect(() => {
    if (props.open) untracked(() => { provider.set(undefined); key.set(""); name.set(""); models.set(""); action.clear(); });
  });
  function dismiss() {
    if (action.busy()) return;
    key.set("");
    props.close();
  }
  const ready = () => Boolean(provider() && key().trim());
  const subscription = () => provider() === "anthropic" && key().trim().startsWith("sk-ant-oat");
  function submit() {
    if (!ready() || action.busy()) return;
    const listed = models().split(/[\s,]+/).map(item => item.trim()).filter(Boolean);
    const body = { provider: provider(), key: key().trim(), ...(name().trim() ? { name: name().trim() } : {}), ...(listed.length ? { models: listed } : {}) };
    void action.run(async () => {
      try {
        await session().api("/api/me/model-keys", { method: "POST", body });
      } finally {
        key.set("");
      }
      props.added();
      props.close();
    });
  }
  return (
    <FormSheet open={props.open} title="Add a model key" onClose={dismiss} testID="model-key-sheet"
      footer={<>
        <Button label="Cancel" disabled={action.busy()} onPress={dismiss} />
        <Button testID="model-key-save" variant="primary" label={action.busy() ? "Adding…" : "Add"} disabled={!ready() || action.busy()} onPress={submit} />
      </>}>
      <Note>Your sessions run on this key's models beside the models your hosts are signed in to, and you choose them in the chat box's model menu. It is kept by one of your hosts, in a file only its user reads, and passed to the hosts you trust with your tokens; this device keeps none, and no log holds it.</Note>
      <Field label="Provider">
        <Select<string> label="Provider" testID="model-key-provider" value={provider()} placeholder="Choose a provider" disabled={action.busy()} onChange={value => provider.set(value)}
          options={props.providers.map(item => ({ value: item.id, label: item.name }))} />
      </Field>
      <Field label="Key" hint={provider() === "anthropic" ? "An API key, or a Claude Pro or Max subscription's token, which claude setup-token prints" : "An API key the provider gave you. One with a spending limit is safest"}>
        <TextField testID="model-key-value" value={key()} onChange={value => key.set(value)} disabled={action.busy()} masked onSubmit={submit} />
      </Field>
      <If when={subscription()}>
        <Note testID="model-key-subscription">This is a subscription: it serves your own sessions alone, on the hosts you trust, and isn't lent to a workspace.</Note>
      </If>
      <Field label="Name" hint="How the model menu and this list name it, such as Work or Personal">
        <TextField testID="model-key-name" value={name()} onChange={value => name.set(value)} disabled={action.busy()} maxLength={60} />
      </Field>
      <Field label="Models" hint="Optional: the model IDs it is for, or a beginning and *, separated by commas. Needed for a provider with more than 100 models, such as OpenRouter">
        <TextField testID="model-key-models" value={models()} onChange={value => models.set(value)} disabled={action.busy()} monospace placeholder="claude-*, gpt-5" autoCapitalize="none" autoCorrect={false} />
      </Field>
      <Feedback error={action.error()} />
    </FormSheet>
  );
}

export function LendModelKeySheet(props: { modelKey: KeptModelKey | null; close: () => void; changed: () => void }) {
  const action = createAction();
  async function toggle(key: KeptModelKey, workspace: ModelKeyLending, on: boolean) {
    if (on && !await confirm({ title: `Lend ${key.name} to ${workspace.name}?`, confirmLabel: "Lend",
      message: `Once an owner or admin of ${workspace.name} accepts it, its members' sessions on your hosts can run on ${key.name}'s models, and every request they make is paid with your key. The key stays on your hosts: nobody sees it. You can take it back at any time.` })) return;
    if (await action.run(async () => {
      await session().api(`/api/workspaces/${segment(workspace.id)}/model-keys/${segment(key.id)}`, { method: on ? "PUT" : "DELETE" });
    }, on ? `${key.name} is offered to ${workspace.name}.` : `${workspace.name} no longer has ${key.name}.`)) props.changed();
  }
  return (
    <FormSheet open={props.modelKey !== null} title={props.modelKey ? `Lend ${props.modelKey.name}` : "Lend a key"} onClose={props.close} testID="model-key-lend-sheet"
      footer={<Button label="Done" onPress={props.close} />}>
      <Note>A key lent to a workspace runs its other members' sessions on its models, on your hosts that keep it and are shared with that workspace, once one of its owners or admins accepts it. Every request is paid with your key, so lend one with a spending limit.</Note>
      <If when={props.modelKey}>
        {key => (
          <If when={key().workspaces.length} else={<Note>You have no workspace to lend it to: you lend to the workspaces where you are a member, collaborator, admin or owner.</Note>}>
            <Each of={key().workspaces} key={item => item.id}>
              {workspace => (
                <Row testID={`model-key-lend-${key().id}-${workspace().id}`} title={workspace().name} hint={lendingHint[workspace().state]}
                  trailing={<CheckControl testID={`model-key-lend-toggle-${key().id}-${workspace().id}`} label={`Lend ${key().name} to ${workspace().name}`}
                    checked={workspace().state !== "none"} disabled={action.busy()} onChange={on => void toggle(key(), workspace(), on)} />} />
              )}
            </Each>
          </If>
        )}
      </If>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </FormSheet>
  );
}
