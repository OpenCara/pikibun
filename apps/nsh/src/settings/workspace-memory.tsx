import { effect, signal, View } from "nsh";
import {
  DEFAULT_MEMORY_FOLDER, memoryFilePath, repositoryMemoryFiles, validMemoryFolder, workspaceMemoryLimits, type RepositoryMemoryPlace, type WorkspaceMemoryNote, type WorkspaceMemoryView,
} from "../../../../packages/shared/src/workspace-memory";
import type { MemoryStoreSetting } from "../../../../packages/shared/src/mesh-workspace";
import { segment, type Workspace } from "../shared";
import { session } from "../lib/auth";
import { relativeTime } from "../lib/format";
import { createAction, createResource } from "../lib/resource";
import { Field, Select, TextField } from "../form";
import { Badge, Button, CardBody, Feedback, IconButton, Note, ResourceState, Row, Section, Small } from "../ui";

export function noteLine(text: string): string {
  const lines = text.trim().split(/\r?\n/);
  return [`- ${lines[0] ?? ""}`, ...lines.slice(1).map(line => `  ${line}`)].join("\n");
}

export function withNote(memory: string, note: string): string {
  const base = memory.replace(/\s+$/, "");
  return `${base}${base ? "\n" : ""}${noteLine(note)}\n`;
}

interface MemoryRepository { id: string; host: string; fullName: string; ref?: string }

const DATABASE = "";

function MemoryStoreSettings(props: { workspace: Workspace; admin: boolean; onSaved: () => void }) {
  const path = () => `/api/workspaces/${segment(props.workspace.id)}/memory-store`;
  const resource = createResource<{ settings: MemoryStoreSetting }>(path);
  const listed = createResource<{ repositories: MemoryRepository[] }>(() => `/api/workspaces/${segment(props.workspace.id)}/repositories`);
  const action = createAction();
  const repository = signal(DATABASE);
  const branch = signal("");
  const folder = signal(DEFAULT_MEMORY_FOLDER);
  const saved = () => resource.data()?.settings;
  effect(() => {
    const current = saved();
    if (!current) return;
    repository.set(current.repository ?? DATABASE);
    branch.set(current.branch ?? "");
    folder.set(current.folder);
  });
  const repositories = () => listed.data()?.repositories ?? [];
  const chosen = () => repositories().find(item => item.id === repository());
  const changed = () => {
    const current = saved();
    if (!current) return false;
    if (repository() !== (current.repository ?? DATABASE)) return true;
    return repository() !== DATABASE && (branch().trim() !== (current.branch ?? "") || folder().trim() !== current.folder);
  };
  const folderInvalid = () => repository() !== DATABASE && !validMemoryFolder(folder().trim());
  const options = () => [{ value: DATABASE, label: "The workspace's database" }, ...repositories().map(item => ({ value: item.id, label: item.fullName }))];
  function save() {
    if (!props.admin || action.busy() || folderInvalid()) return;
    const body = repository() === DATABASE ? { repository: null } : { repository: repository(), branch: branch().trim() || null, folder: folder().trim() };
    void action.run(async () => {
      await session().api(path(), { method: "PUT", body });
      resource.refresh();
      props.onSaved();
    }, repository() === DATABASE ? "The memory is kept in the workspace's database again. Sessions use it from their next message."
      : `Sessions here read the memory from ${chosen()?.fullName ?? "that repository"} from their next message.`);
  }
  return (
    <If when={saved()}>
      <Row title="Kept in" testID="workspace-memory-store" hint={repository() === DATABASE ? "The workspace's database, which one host keeps; owners and admins edit it here"
        : `${memoryFilePath(folder().trim(), repositoryMemoryFiles.instructions)} and ${memoryFilePath(folder().trim(), repositoryMemoryFiles.memory)} in ${chosen()?.fullName ?? "a repository"}, changed by pull request there`}
        trailing={props.admin
          ? <Select<string> compact testID="workspace-memory-store-choice" label="Kept in" value={repository()} disabled={action.busy()} options={options()} onChange={next => repository.set(next)} />
          : <Badge>{repository() === DATABASE ? "Database" : chosen()?.fullName ?? "A repository"}</Badge>} />
      <If when={props.admin && repository() !== DATABASE}>
        <CardBody>
          <Field label="Branch" hint="The branch or tag sessions read it from. Protect it, since whoever may push to it changes what every session's agent is told.">
            <TextField testID="workspace-memory-store-branch" value={branch()} onChange={value => branch.set(value)} placeholder={chosen()?.ref && chosen()!.ref !== "HEAD" ? chosen()!.ref : "Its default branch"} />
          </Field>
          <Field label="Folder" hint={`Where ${repositoryMemoryFiles.instructions} and ${repositoryMemoryFiles.memory} are; empty for the repository's top.`}>
            <TextField monospace testID="workspace-memory-store-folder" value={folder()} onChange={value => folder.set(value)} placeholder={DEFAULT_MEMORY_FOLDER} />
          </Field>
        </CardBody>
      </If>
      <If when={props.admin && (changed() || action.error() || action.notice())}>
        <CardBody>
          <Feedback error={action.error() || (folderInvalid() ? "A folder is names of letters, digits, dots, dashes and underscores, separated by /." : undefined)} notice={action.notice()} />
          <If when={changed()}>
            <View style={{ flexDirection: "row" }}>
              <Button small variant="primary" label="Save where it is kept" testID="workspace-memory-store-save" disabled={action.busy() || folderInvalid()} onPress={save} />
            </View>
          </If>
        </CardBody>
      </If>
    </If>
  );
}

function RepositoryMemory(props: { place: RepositoryMemoryPlace }) {
  const files = () => `${memoryFilePath(props.place.folder, repositoryMemoryFiles.instructions)} and ${memoryFilePath(props.place.folder, repositoryMemoryFiles.memory)}`;
  return (
    <If when={props.place.name} else={<Row title="No memory" testID="workspace-memory-repository-gone" hint="The repository it was kept in is no longer one of the workspace's: choose another, or the workspace's database" />}>
      {name => (
        <CardBody>
          <Note>{`Every session's host reads ${files()} from ${name()}, on ${props.place.ref ? `branch ${props.place.ref}` : "its default branch"}, with each message. Edit them there, through a pull request: its history and review are the memory's. Agents propose changes the same way, and the memory tool only reads them.`}</Note>
        </CardBody>
      )}
    </If>
  );
}

export function WorkspaceMemorySettings(props: { workspace: Workspace }) {
  const path = () => `/api/workspaces/${segment(props.workspace.id)}/memory`;
  const resource = createResource<WorkspaceMemoryView>(path);
  const action = createAction();
  const instructions = signal("");
  const memory = signal("");
  const accepting = signal<string[]>([]);
  const view = () => resource.data();
  const admin = () => view()?.admin === true;
  effect(() => {
    const saved = view()?.memory;
    if (!saved) return;
    instructions.set(saved.instructions);
    memory.set(saved.memory);
    accepting.set([]);
  });
  const changed = () => {
    const saved = view()?.memory;
    return !!saved && (instructions() !== saved.instructions || memory() !== saved.memory || accepting().length > 0);
  };
  const tooLong = () => instructions().length > workspaceMemoryLimits.instructionsChars || memory().length > workspaceMemoryLimits.memoryChars;
  function save() {
    const saved = view()?.memory;
    if (!saved || !admin() || action.busy() || tooLong()) return;
    const body: Record<string, unknown> = { revision: saved.revision };
    if (instructions() !== saved.instructions) body.instructions = instructions();
    if (memory() !== saved.memory) body.memory = memory();
    if (accepting().length) body.accept = accepting();
    void action.run(async () => {
      await session().api(path(), { method: "PUT", body });
      resource.refresh();
    }, "Saved. Sessions here start their next message with it.");
  }
  function take(note: WorkspaceMemoryNote) {
    if (accepting().includes(note.id)) return;
    memory.set(withNote(memory(), note.text));
    accepting.update(ids => [...ids, note.id]);
  }
  function dismiss(note: WorkspaceMemoryNote) {
    if (action.busy()) return;
    void action.run(async () => {
      await session().api(`${path()}/notes`, { method: "POST", body: { notes: [note.id], status: "dismissed" } });
      resource.refresh();
    }, "Note dismissed.");
  }
  const databaseMemory = (current: () => WorkspaceMemoryView) => (
    <>
      <If when={current().database === false}><Row title="No host keeps it yet" testID="workspace-memory-no-database" hint="The memory is kept in the workspace's database: offer a host to keep it under Sessions → Database, and an owner or admin chooses it" /></If>
      <Row title="In sessions" hint={current().enabled ? "Every session's agent starts each message with these, and can propose notes"
        : "Off: add Workspace memory (piki:memory) under Extensions for sessions to use these"}
        trailing={<Badge tone={current().enabled ? "success" : "neutral"}>{current().enabled ? "On" : "Off"}</Badge>} />
      <CardBody>
        <Field label="Instructions" hint={`How to work in this workspace, for every session. ${instructions().length} of ${workspaceMemoryLimits.instructionsChars} characters.`}>
          <TextField multiline minHeight={120} testID="workspace-memory-instructions" disabled={!admin()} value={instructions()} onChange={value => instructions.set(value)}
            placeholder="Answer in English. Run pnpm check:fast before every push. Ask before changing the public API." />
        </Field>
        <Field label="Memory" hint={`What sessions here should know. ${memory().length} of ${workspaceMemoryLimits.memoryChars} characters${current().memory.revision ? `, revision ${current().memory.revision}, saved ${relativeTime(current().memory.updatedAt ?? "")}` : ""}.`}>
          <TextField multiline monospace minHeight={200} testID="workspace-memory-text" disabled={!admin()} value={memory()} onChange={value => memory.set(value)}
            placeholder="- The API server is apps/server; its migrations need both SQLite and Postgres." />
        </Field>
        <If when={!admin()}><Note>Only workspace owners and admins change these.</Note></If>
        <If when={admin() && (changed() || action.error() || action.notice())}>
          <Feedback error={action.error() || (tooLong() ? "Shorten the text to fit its limit." : undefined)} notice={action.notice()} />
          <If when={changed()}>
            <View style={{ flexDirection: "row" }}>
              <Button small variant="primary" label={accepting().length ? `Save, adding ${accepting().length} note${accepting().length === 1 ? "" : "s"}` : "Save"}
                testID="workspace-memory-save" disabled={action.busy() || tooLong()} onPress={save} />
            </View>
          </If>
        </If>
      </CardBody>
      <Row title="Proposed notes" hint={current().pendingNotes ? `${current().pendingNotes} waiting${current().pendingNotes > current().notes.length ? `, the oldest ${current().notes.length} shown` : ""}` : "None waiting"} />
      <If when={current().notes.length} else={<CardBody><Small>Notes agents propose show here until someone keeps or dismisses them.</Small></CardBody>}>
        <Each of={current().notes} key={note => note.id}>
          {note => (
            <Row title={note().text} hint={`${note().sessionTitle ? `From “${note().sessionTitle}” · ` : ""}${relativeTime(note().createdAt)}`}
              trailing={admin() ? <>
                <Button small variant="outline" label={accepting().includes(note().id) ? "Added" : "Add to memory"} disabled={action.busy() || accepting().includes(note().id)}
                  onPress={() => take(note())} />
                <Button small variant="ghost" label="Dismiss" disabled={action.busy()} onPress={() => dismiss(note())} />
              </> : undefined} />
          )}
        </Each>
      </If>
    </>
  );
  return (
    <Section title="Workspace memory" testID="workspace-memory" action={<IconButton icon="refresh" label="Refresh workspace memory" size={28} disabled={resource.loading()} onPress={resource.refresh} />}
      info={<View style={{ gap: 8 }}>
        <Note>What every session here starts with, as a project's knowledge in Claude Projects. Instructions say how to work here; the memory keeps what earlier sessions learned: decisions, conventions, pitfalls, where things live.</Note>
        <Note>Agents propose notes with the memory tool, and the notes wait here until an owner or admin adds them to the memory or dismisses them. Owners and admins can also have an agent go through them, or edit both texts here. Agents also search the workspace's earlier sessions.</Note>
        <Note>Owners and admins can keep both texts in one of the workspace's repositories instead, as instructions.md and memory.md: every session's host reads them there, and they change by pull request, with the repository's history and review.</Note>
        <Note>Every member reads them, and so does every session's model: keep secrets out.</Note>
      </View>}>
      <ResourceState inline loading={resource.loading() && !resource.data()} error={resource.error()} retry={resource.refresh}>
        <If when={view()}>
          {current => (
            <>
              <MemoryStoreSettings workspace={props.workspace} admin={admin()} onSaved={resource.refresh} />
              <If when={current().repository} else={databaseMemory(current)}>{place => <>
                <Row title="In sessions" hint={current().enabled ? "Every session's agent starts each message with these files" : "Off: add Workspace memory (piki:memory) under Extensions for sessions to use these"}
                  trailing={<Badge tone={current().enabled ? "success" : "neutral"}>{current().enabled ? "On" : "Off"}</Badge>} />
                <RepositoryMemory place={place()} />
              </>}</If>
            </>
          )}
        </If>
      </ResourceState>
      <If when={!admin() && (action.error() || action.notice())}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
    </Section>
  );
}
