import { builtinExtensionNames, type BuiltinExtensionName, type HostDefaults } from "../../../../packages/shared/src/host-config";
import type { Preferences } from "../../../../packages/shared/src/mesh-preferences";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Select } from "../form";
import { CardBody, Feedback, ResourceState, Row, Section } from "../ui";
import { duration, lifetimes, NO_LIMIT, previewSizes, timeouts } from "./host-sections";

const OWN = -1;
const tools: Record<string, { label: string; names: BuiltinExtensionName[] }> = {
  none: { label: "Neither", names: [] },
  search: { label: "Tool search", names: ["pi:tool-search"] },
  code: { label: "Code mode", names: ["pi:codemode"] },
  both: { label: "Both", names: ["pi:codemode", "pi:tool-search"] },
};

const toolsOf = (names: readonly BuiltinExtensionName[] | undefined) => names === undefined ? "own"
  : Object.entries(tools).find(([, item]) => item.names.length === names.length && item.names.every(name => names.includes(name)))?.[0] ?? "own";

export function HostDefaultsSection() {
  const kept = createResource<{ preferences: Preferences }>(() => "/api/me/preferences");
  const action = createAction();
  const defaults = (): HostDefaults => kept.data()?.preferences.hostDefaults ?? {};
  function save(change: HostDefaults, dropped: (keyof HostDefaults)[]) {
    const next: Record<string, unknown> = { ...defaults(), ...change };
    for (const key of dropped) delete next[key];
    void action.run(async () => {
      await session().api("/api/me/preferences", { method: "PUT", body: { hostDefaults: Object.keys(next).length ? next : null } });
      kept.refresh();
    }, "Saved. Your hosts follow it as they hear of it, except where a host keeps its own.");
  }
  const own = { value: OWN, label: "Each host's own" };
  const timeLimit = () => defaults().commandTimeoutUnlimited ? NO_LIMIT : defaults().commandTimeoutSeconds ?? OWN;
  const warming = () => defaults().cacheWarming === undefined ? "own" : defaults().cacheWarming ? "on" : "off";
  const disabled = () => action.busy() || !kept.data();
  return (
    <Section title="Your hosts' defaults" testID="profile-host-defaults"
      info="Settings every host of yours follows, unless one is changed on a host itself: that host keeps its own until you choose Follow profile in its settings. They travel between your hosts with your other private preferences.">
      <ResourceState inline loading={kept.loading() && !kept.data()} error={kept.error()} retry={kept.refresh}>
        <Row title="Command time limit" hint="How long a command may run before it is stopped"
          trailing={<Select<number> compact testID="profile-host-time-limit" label="Command time limit" value={timeLimit()} disabled={disabled()}
            options={[own, ...timeouts.map(seconds => ({ value: seconds, label: duration(seconds) })), { value: NO_LIMIT, label: "No limit" }]}
            onChange={value => value === OWN ? save({}, ["commandTimeoutSeconds", "commandTimeoutUnlimited"])
              : value === NO_LIMIT ? save({ commandTimeoutUnlimited: true }, ["commandTimeoutSeconds"])
              : save({ commandTimeoutSeconds: value, commandTimeoutUnlimited: false }, [])} />} />
        <Row title="Service lifetime" hint="The longest a session's server keeps running after the call that started it"
          trailing={<Select<number> compact testID="profile-host-lifetime" label="Service lifetime" value={defaults().serviceLifetimeSeconds ?? OWN} disabled={disabled()}
            options={[own, ...lifetimes.map(seconds => ({ value: seconds, label: duration(seconds) }))]}
            onChange={value => value === OWN ? save({}, ["serviceLifetimeSeconds"]) : save({ serviceLifetimeSeconds: value }, [])} />} />
        <Row title="Preview size limit" hint="The largest file of a session's worktree the app shows or plays"
          trailing={<Select<number> compact testID="profile-host-preview" label="Preview size limit" value={defaults().previewMiB ?? OWN} disabled={disabled()}
            options={[own, ...previewSizes.map(mib => ({ value: mib, label: `${mib} MB` }))]}
            onChange={value => value === OWN ? save({}, ["previewMiB"]) : save({ previewMiB: value }, [])} />} />
        <Row title="Prompt cache warming" hint="Whether workspaces may keep their prompt caches warm with your hosts' model accounts"
          trailing={<Select<string> compact testID="profile-host-warming" label="Prompt cache warming" value={warming()} disabled={disabled()}
            options={[{ value: "own", label: own.label }, { value: "on", label: "Allow" }, { value: "off", label: "Off" }]}
            onChange={value => value === "own" ? save({}, ["cacheWarming"]) : save({ cacheWarming: value === "on" }, [])} />} />
        <Row title="Built-in tools" hint="Tool search and code mode, for the sessions your hosts run"
          trailing={<Select<string> compact testID="profile-host-tools" label="Built-in tools" value={toolsOf(defaults().builtinExtensions)} disabled={disabled()}
            options={[{ value: "own", label: own.label }, ...Object.entries(tools).map(([value, item]) => ({ value, label: item.label }))]}
            onChange={value => value === "own" ? save({}, ["builtinExtensions"])
              : save({ builtinExtensions: builtinExtensionNames.filter(name => tools[value]!.names.includes(name)) }, [])} />} />
      </ResourceState>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}
