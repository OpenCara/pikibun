import { signal, View } from "nsh";
import { session } from "../lib/auth";
import { createAction, createResource } from "../lib/resource";
import { Field, TextField } from "../form";
import { Button, CardBody, confirm, Feedback, Note, ResourceState, Row, Section } from "../ui";
import { NotInBrowser, refusal } from "../components/NotInBrowser";

interface LibraryItem {
  id: string;
  kind: "skill" | "plugin";
  name: string;
  description: string;
  skills: { name: string; description: string }[];
}

export function LibrarySection() {
  const refused = refusal("library");
  const library = createResource<{ items: LibraryItem[]; host: string | null }>(() => (refused ? null : "/api/me/library"));
  const action = createAction();
  const adding = signal(false);
  const text = signal("");
  const items = () => library.data()?.items ?? [];
  function add() {
    if (action.busy() || !text().trim()) return;
    void action.run(async () => {
      await session().api<{ item: LibraryItem }>("/api/me/library", { method: "POST", body: { text: text() } });
      text.set("");
      adding.set(false);
      library.refresh();
    }, "Added to your library. Every session of yours has it from its next message.");
  }
  async function remove(item: LibraryItem) {
    if (action.busy()) return;
    if (!await confirm({ title: `Remove ${item.name}`, destructive: true, confirmLabel: "Remove",
      message: `Take the ${item.kind} ${item.name} out of your library? Your sessions lose it as your hosts hear of it.` })) return;
    void action.run(async () => {
      await session().api(`/api/me/library/${item.id}`, { method: "DELETE" });
      library.refresh();
    }, `${item.name} is out of your library.`);
  }
  return (
    <Section title="Your skills" testID="profile-library"
      info="Skills and plugins of your own, kept by your hosts and passed between all of them. Every session of yours gets them, in every workspace; nobody else's does."
      action={<Button small variant="outline" label="Add a skill" testID="library-add" disabled={adding() || Boolean(refused)} onPress={() => adding.set(true)} />}>
      <If when={refused}>{reason => <NotInBrowser testID="library-not-in-browser" reason={reason()} />}</If>
      <ResourceState inline loading={library.loading() && !library.data()} error={library.error()} retry={library.refresh}>
        <If when={items().length} else={<If when={!refused}><CardBody><Note testID="library-empty">Your library is empty. Add a skill by pasting its SKILL.md here, or a folder of files or a plugin with pikibun mesh library add FOLDER on one of your hosts.</Note></CardBody></If>}>
          <Each of={items()} key={item => item.id}>
            {item => (
              <Row testID={`library-item-${item().name}`} title={item().name}
                hint={item().kind === "plugin" ? `Plugin: ${item().skills.map(skill => skill.name).join(", ")}` : item().description}
                trailing={<Button small variant="ghost" label="Remove" disabled={action.busy()} testID={`library-remove-${item().name}`} onPress={() => void remove(item())} />} />
            )}
          </Each>
        </If>
      </ResourceState>
      <If when={adding()}>
        <CardBody>
          <View style={{ gap: 12 }}>
            <Field label="SKILL.md" hint="Its name and description between two lines of ---, then its instructions. One of the same name is replaced.">
              <TextField testID="library-text" value={text()} onChange={value => text.set(value)} multiline monospace autoCapitalize="none" autoCorrect={false}
                placeholder={"---\nname: release-notes\ndescription: Writes release notes from the merged pull requests.\n---\n"} />
            </Field>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button label={action.busy() ? "Adding…" : "Add"} testID="library-save" disabled={action.busy() || !text().trim()} onPress={add} />
              <Button variant="ghost" label="Cancel" onPress={() => { adding.set(false); text.set(""); }} />
            </View>
          </View>
        </CardBody>
      </If>
      <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}
