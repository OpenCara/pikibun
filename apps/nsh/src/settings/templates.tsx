import { signal, View } from "nsh";
import { templateLimits, type TemplateSummary } from "../../../../packages/shared/src/mesh-templates";
import { useAppData } from "../lib/app-data";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Field, Select, TextField } from "../form";
import { Button, CardBody, confirm, Feedback, Note, ResourceState, Row, Section } from "../ui";
import { NotInBrowser, refusal } from "../components/NotInBrowser";

const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

export function TemplatesSection() {
  const data = useAppData();
  const refused = refusal("templates");
  const kept = createResource<{ templates: TemplateSummary[]; host: string | null }>(() => (refused ? null : "/api/me/templates"));
  const action = createAction();
  const saving = signal(false);
  const workspace = signal("");
  const name = signal("");
  const templates = () => kept.data()?.templates ?? [];
  const workspaces = () => data.workspaces().filter(item => !item.personal);
  function save() {
    if (action.busy() || !workspace() || !name().trim()) return;
    void action.run(async () => {
      await session().api<{ template: TemplateSummary }>("/api/me/templates", { method: "POST", body: { workspace: workspace(), name: name().trim() } });
      name.set("");
      workspace.set("");
      saving.set(false);
      kept.refresh();
    }, "Saved. New workspaces can start as a copy of it, on any device of yours.");
  }
  async function remove(template: TemplateSummary) {
    if (action.busy()) return;
    if (!await confirm({ title: `Remove ${template.name}`, destructive: true, confirmLabel: "Remove",
      message: `Remove the template ${template.name}? Workspaces started from it stay as they are.` })) return;
    void action.run(async () => {
      await session().api(`/api/me/templates/${template.id}`, { method: "DELETE" });
      kept.refresh();
    }, `${template.name} is removed.`);
  }
  return (
    <Section title="Workspace templates" testID="profile-templates"
      info="A workspace's settings and extensions, saved under a name. A new workspace can start as a copy of one; after that the workspace and the template change apart. Your hosts keep them and pass them between them; nobody else sees them."
      action={<Button small variant="outline" label="Save a workspace" testID="template-add" disabled={saving() || !workspaces().length || Boolean(refused)} onPress={() => saving.set(true)} />}>
      <If when={refused}>{reason => <NotInBrowser testID="templates-not-in-browser" reason={reason()} />}</If>
      <ResourceState inline loading={kept.loading() && !kept.data()} error={kept.error()} retry={kept.refresh}>
        <If when={templates().length} else={<If when={!refused}><CardBody><Note testID="templates-empty">No templates yet. Save a workspace's settings as one, then start new workspaces from it.</Note></CardBody></If>}>
          <Each of={templates()} key={item => item.id}>
            {item => (
              <Row testID={`template-item-${item().name}`} title={item().name}
                hint={`From ${item().from.name}: ${counted(item().settings.length, "setting")} and ${counted(item().extensions.length, "extension")}`}
                trailing={<Button small variant="ghost" label="Remove" disabled={action.busy()} testID={`template-remove-${item().name}`} onPress={() => void remove(item())} />} />
            )}
          </Each>
        </If>
      </ResourceState>
      <If when={saving()}>
        <CardBody>
          <View style={{ gap: 12 }}>
            <Field label="Workspace" hint="Its settings and extensions as they are now. Members, sessions and what members offered of their own stay with it">
              <Select<string> testID="template-workspace" label="Workspace" value={workspace() || undefined} placeholder="Choose a workspace" onChange={value => workspace.set(value)}
                options={workspaces().map(item => ({ value: item.id, label: item.name }))} />
            </Field>
            <Field label="Template name" hint="One of the same name is replaced">
              <TextField testID="template-name" value={name()} onChange={value => name.set(value)} maxLength={templateLimits.name} placeholder="Team defaults" onSubmit={save} />
            </Field>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button label={action.busy() ? "Saving…" : "Save"} testID="template-save" disabled={action.busy() || !workspace() || !name().trim()} onPress={save} />
              <Button variant="ghost" label="Cancel" onPress={() => { saving.set(false); name.set(""); workspace.set(""); }} />
            </View>
          </View>
        </CardBody>
      </If>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}
