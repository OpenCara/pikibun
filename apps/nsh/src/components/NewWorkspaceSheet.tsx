import { signal } from "nsh";
import { defaultWorkspacePreset, workspacePreset, workspacePresets, type WorkspacePreset } from "../../../../packages/shared/src/workspace-presets";
import type { TemplateSummary } from "../../../../packages/shared/src/mesh-templates";
import type { Workspace } from "../shared";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Field, Select, TextField } from "../form";
import { Button, Feedback, FormSheet } from "../ui";
import { available } from "./NotInBrowser";

const TEMPLATE = "template:";
const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

export function NewWorkspaceSheet(props: { open: boolean; onClose: () => void; created: (workspace: Workspace) => void }) {
  const data = useAppData();
  const name = signal("");
  const start = signal<string>(defaultWorkspacePreset);
  const templated = available("templates") === true;
  const templates = createResource<{ templates: TemplateSummary[] }>(() => (props.open && templated ? "/api/me/templates" : null));
  const action = createAction();
  const template = () => start().startsWith(TEMPLATE) ? templates.data()?.templates.find(item => `${TEMPLATE}${item.id}` === start()) : undefined;
  const preset = () => (workspacePresets as readonly string[]).includes(start()) ? start() as WorkspacePreset : defaultWorkspacePreset;
  const lost = () => start().startsWith(TEMPLATE) && !template();
  const hint = () => {
    const chosen = template();
    if (lost()) return "That template couldn't be read from your hosts just now: choose it again, or another";
    return chosen ? `A copy of your template ${chosen.name}, saved from ${chosen.from.name}: ${counted(chosen.settings.length, "setting")} and ${counted(chosen.extensions.length, "extension")}. Changing either later leaves the other as it is`
      : `${workspacePreset(preset()).summary}. Every part of it is a setting you can change afterwards`;
  };
  function create() {
    if (action.busy() || !name().trim() || lost()) return;
    const chosen = template();
    void action.run(async () => {
      const result = await session().api<{ workspace: Workspace }>("/api/workspaces", { method: "POST",
        body: { name: name().trim(), ...(chosen ? { template: chosen.id } : preset() === defaultWorkspacePreset ? {} : { preset: preset() }) } });
      name.set("");
      start.set(defaultWorkspacePreset);
      data.refreshWorkspaces();
      data.setLastWorkspaceId(result.workspace.id);
      props.onClose();
      props.created(result.workspace);
    });
  }
  return (
    <FormSheet open={props.open} title="New workspace" onClose={() => { if (!action.busy()) props.onClose(); }} testID="new-workspace-sheet"
      footer={<>
        <Button label="Cancel" disabled={action.busy()} onPress={props.onClose} />
        <Button testID="new-workspace-create" variant="primary" label={action.busy() ? "Creating…" : "Create workspace"} disabled={action.busy() || !name().trim() || lost()} onPress={create} />
      </>}>
      <Field label="Name" hint="A shared home for repositories, people, agents and sessions">
        <TextField testID="new-workspace-name" value={name()} onChange={value => name.set(value)} maxLength={120} placeholder="The field studio" autoFocus onSubmit={create} />
      </Field>
      <Field label="Starts as" hint={hint()}>
        <Select<string> testID="new-workspace-preset" label="Starts as" value={start()} disabled={action.busy()} onChange={value => start.set(value)}
          options={[
            ...workspacePresets.map(id => ({ value: id as string, label: `${workspacePreset(id).title}${id === defaultWorkspacePreset ? " (recommended)" : ""}` })),
            ...(templates.data()?.templates ?? []).map(item => ({ value: `${TEMPLATE}${item.id}`, label: `Your template: ${item.name}` })),
          ]} />
      </Field>
      <Feedback error={action.error()} />
    </FormSheet>
  );
}
