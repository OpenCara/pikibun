import type { BrokeredToolDefinition } from "./tool-definitions.js";

export const workspaceMemoryLimits = Object.freeze({
  instructionsChars: 16_000,
  memoryChars: 32_000,
  noteChars: 2_000,
  pendingNotes: 200,
  listedNotes: 50,
  resolvedAtOnce: 50,
});

export const DEFAULT_MEMORY_FOLDER = ".pikibun";
export const repositoryMemoryFiles = Object.freeze({ instructions: "instructions.md", memory: "memory.md" });
export const repositoryMemoryLimits = Object.freeze({ folderChars: 200, fileBytes: 1024 * 1024 });

export function validMemoryFolder(value: unknown): value is string {
  if (typeof value !== "string" || value.length > repositoryMemoryLimits.folderChars) return false;
  return value === "" || value.split("/").every(part => /^[A-Za-z0-9._-]{1,100}$/.test(part) && part !== "." && part !== "..");
}

export const memoryFilePath = (folder: string, file: string): string => (folder ? `${folder}/${file}` : file);

export interface RepositoryMemorySource {
  name: string;
  ref: string | null;
  folder: string;
  commit: string;
}

export interface RepositoryMemoryPlace {
  name: string | null;
  ref: string | null;
  folder: string;
}

export const memoryNoteStatuses = ["pending", "accepted", "dismissed"] as const;
export type MemoryNoteStatus = (typeof memoryNoteStatuses)[number];
export const memoryNoteResolutions = ["accepted", "dismissed"] as const;

export interface WorkspaceMemory {
  instructions: string;
  memory: string;
  revision: number;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface WorkspaceMemoryNote {
  id: string;
  sessionId: string | null;
  sessionTitle?: string;
  authorId: string;
  text: string;
  status: MemoryNoteStatus;
  createdAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
}

export interface WorkspaceMemoryView {
  memory: WorkspaceMemory;
  notes: WorkspaceMemoryNote[];
  pendingNotes: number;
  enabled: boolean;
  admin: boolean;
  database?: boolean;
  repository?: RepositoryMemoryPlace;
}

export interface WorkspaceMemoryPrompt {
  instructions: string;
  memory: string;
  revision: number;
  pendingNotes: number;
  repository?: RepositoryMemorySource;
}

export const memoryReadActions = ["read", "notes"] as const;
export const memoryWriteActions = ["note", "update", "resolve"] as const;
export const memoryToolActions = [...memoryReadActions, ...memoryWriteActions] as const;

const noteIds = "^[A-Za-z0-9_-]{1,64}(?:,[A-Za-z0-9_-]{1,64}){0,49}$";

export const memoryToolDescription = "Read and add to this workspace's memory: what its sessions should know about its projects, kept by Pikibun across sessions, "
  + "as Claude Projects keep a project's knowledge. It acts as the person whose message you are working on. "
  + "read: the workspace's instructions and memory, its revision, and how many notes wait. "
  + "note {text}: propose a note for the memory (a decision, a convention, a lesson, where something lives, what a finished sub-task found), "
  + `at most ${workspaceMemoryLimits.noteChars} characters, self-contained, without secrets; the workspace's owners and admins accept or dismiss it. `
  + "notes: the notes waiting, with their ids. "
  + "update {revision, memory?, instructions?, accept?} (owners and admins): replace the memory or the instructions with new text, as of revision (the one read returned; "
  + "a newer one refuses, so read again and merge), and with accept, note ids separated by commas, mark the notes it took in as accepted. "
  + "resolve {notes, status} (owners and admins): mark notes (ids separated by commas) accepted or dismissed without changing the memory. "
  + "Where the workspace keeps its memory in one of its repositories instead, read gives that repository's files and the commit read, "
  + "and the other actions are refused: a change to the memory is then a pull request that edits its file. "
  + "Nothing here changes in a Read-only message.";

export const memoryToolDefinition: BrokeredToolDefinition = {
  kind: "brokered", name: "memory", extensions: ["piki:memory"],
  description: memoryToolDescription,
  parameters: {
    action: { type: "string", required: true, enum: [...memoryToolActions], invalid: `action is one of ${memoryToolActions.join(", ")}` },
    text: { type: "string", maxLength: workspaceMemoryLimits.noteChars, description: "The note: one self-contained fact, decision or lesson.",
      invalid: `text is a note of at most ${workspaceMemoryLimits.noteChars} characters` },
    memory: { type: "string", maxLength: workspaceMemoryLimits.memoryChars, description: "The workspace's whole new memory, in Markdown.",
      invalid: `memory is at most ${workspaceMemoryLimits.memoryChars} characters` },
    instructions: { type: "string", maxLength: workspaceMemoryLimits.instructionsChars, description: "The workspace's whole new instructions, in Markdown.",
      invalid: `instructions is at most ${workspaceMemoryLimits.instructionsChars} characters` },
    revision: { type: "integer", minimum: 0, description: "The revision read returned, which the update replaces.", invalid: "revision is the revision read returned" },
    accept: { type: "string", pattern: noteIds, description: "Note ids separated by commas, which this update took in.", invalid: "accept is note ids separated by commas, as notes lists them" },
    notes: { type: "string", pattern: noteIds, description: "Note ids separated by commas, as notes lists them.", invalid: "notes is note ids separated by commas, as notes lists them" },
    status: { type: "string", enum: [...memoryNoteResolutions], description: "accepted or dismissed.", invalid: `status is one of ${memoryNoteResolutions.join(", ")}` },
  },
  target: ["action", "notes", "status"],
  route: "memory", write: false,
  instructions: "This workspace keeps a memory across its sessions, with the memory tool. Its current text is in your instructions under Workspace memory; "
    + "where it isn't, read it with memory {action: \"read\"} before you start a task. "
    + "When you learn something later sessions should know (a decision, a convention, a pitfall, where something lives), and when you finish a task, "
    + "above all one another session gave you, propose it with memory {action: \"note\", text}: a short, self-contained note, never a secret; "
    + "where your instructions say this workspace keeps its memory in a repository, propose it instead as a pull request that edits the memory's file there. "
    + "Don't note what the repositories' own files already say.",
};

export function parseWorkspaceMemoryPrompt(value: unknown): WorkspaceMemoryPrompt | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { instructions, memory, revision, pendingNotes } = value as Record<string, unknown>;
  const text = (item: unknown, limit: number) => typeof item === "string" && item.length <= limit && !item.includes("\0");
  if (!text(instructions, workspaceMemoryLimits.instructionsChars) || !text(memory, workspaceMemoryLimits.memoryChars)) return undefined;
  if (!Number.isSafeInteger(revision) || (revision as number) < 0 || !Number.isSafeInteger(pendingNotes) || (pendingNotes as number) < 0) return undefined;
  const repository = (value as Record<string, unknown>).repository;
  const source = repository === undefined ? undefined : parseRepositoryMemorySource(repository);
  if (repository !== undefined && !source) return undefined;
  return { instructions: instructions as string, memory: memory as string, revision: revision as number, pendingNotes: pendingNotes as number, ...(source ? { repository: source } : {}) };
}

function parseRepositoryMemorySource(value: unknown): RepositoryMemorySource | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { name, ref, folder, commit } = value as Record<string, unknown>;
  const line = (item: unknown, limit: number) => typeof item === "string" && item.length > 0 && item.length <= limit && !/[\x00-\x1f\x7f]/.test(item);
  if (!line(name, 300) || (ref !== null && !line(ref, 255)) || !validMemoryFolder(folder) || typeof commit !== "string" || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit)) return undefined;
  return { name: name as string, ref: ref as string | null, folder, commit };
}

const onBranch = (ref: string | null): string => (ref ? `branch ${ref}` : "its default branch");

function repositoryMemoryPrompt(prompt: WorkspaceMemoryPrompt & { repository: RepositoryMemorySource }, options: { tool: boolean }): string[] {
  const { name, ref, folder, commit } = prompt.repository;
  const instructionsFile = memoryFilePath(folder, repositoryMemoryFiles.instructions);
  const memoryFile = memoryFilePath(folder, repositoryMemoryFiles.memory);
  const parts: string[] = [];
  const instructions = prompt.instructions.trim();
  const memory = prompt.memory.trim();
  if (instructions) parts.push(`Workspace instructions, from ${instructionsFile} in ${name} (${onBranch(ref)}), which this workspace keeps for every session here:\n${instructions}`);
  if (memory) parts.push(`Workspace memory, from ${memoryFile} in ${name} (${onBranch(ref)}, commit ${commit.slice(0, 12)}), what earlier sessions here learned and this workspace kept. `
    + `It may be out of date: where it disagrees with the files, trust the files and say so.\n${memory}`);
  else if (options.tool) parts.push(`Workspace memory: ${memoryFile} in ${name} (${onBranch(ref)}) is empty or missing so far.`);
  if (options.tool) parts.push(`This workspace keeps its memory in that repository, not in Pikibun: memory {action: "read"} reads those files, and the memory tool changes nothing there. `
    + `To propose something later sessions should know, edit ${memoryFile} in a clone of ${name} and open a pull request against ${onBranch(ref)}, `
    + "in the same pull request as the change it describes where there is one. Leave its merge to the people who review that repository.");
  return parts;
}

export function workspaceMemoryPrompt(prompt: WorkspaceMemoryPrompt, options: { tool: boolean; sessions: boolean }): string {
  const instructions = prompt.instructions.trim();
  const memory = prompt.memory.trim();
  if (prompt.repository) {
    const parts = repositoryMemoryPrompt(prompt as WorkspaceMemoryPrompt & { repository: RepositoryMemorySource }, options);
    if (options.sessions && parts.length) parts.push(sessionsPointer);
    return parts.join("\n\n");
  }
  const parts: string[] = [];
  if (instructions) parts.push(`Workspace instructions, which this workspace's owners and admins wrote for every session here:\n${instructions}`);
  if (memory) parts.push(`Workspace memory (revision ${prompt.revision}), what earlier sessions here learned and this workspace's owners and admins kept. `
    + `It may be out of date: where it disagrees with the files, trust the files and say so.\n${memory}`);
  else if (options.tool) parts.push("Workspace memory: this workspace's memory is empty so far.");
  if (options.tool && prompt.pendingNotes > 0) parts.push(`${prompt.pendingNotes} proposed ${prompt.pendingNotes === 1 ? "note waits" : "notes wait"} for this workspace's owners and admins `
    + "(memory {action: \"notes\"}); they are not part of the memory yet.");
  if (options.sessions && (instructions || memory || options.tool)) parts.push(sessionsPointer);
  return parts.join("\n\n");
}

const sessionsPointer = "This workspace's earlier sessions are its history: to find what one of them did or decided, "
  + "search them with sessions {action: \"search\", query} and read the one that matches, rather than asking the person again.";
