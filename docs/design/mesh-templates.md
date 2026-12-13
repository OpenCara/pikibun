# A person's workspace templates

A template is a workspace's settings and extensions, saved under a name by the person it belongs to. A new workspace
can start as a copy of one. It is the last step of [keeping a person's settings with them](personal-records.md#what-comes-next).

## Copies, not links

A workspace is its log, which its members' hosts keep and judge, and whose settings its owners and admins change.
A template that kept changing the workspaces started from it would need a writer in each of their logs, outside the
roles that log gives. So a template is used once, as a copy:

- **Starting a workspace from one founds a new log**, as [a copy of an export](mesh-exports.md#read-again-as-a-copy)
  does, with the template's settings in its founding (the first 256, the rest set right after) and its extensions
  offered by the person who starts it.
- **After that they are apart.** A change to the workspace leaves the template as it is, a change to the template
  (saving it again) leaves the workspaces started from it, and removing it removes none of them.

## What a template carries

**Proposed**: what a copy of an export carries, read from the workspace's log at the moment it is saved
(`templateParts` in `packages/shared/src/mesh-templates.ts`):

- **Every setting**, but `import.source` and the `reserved.import.member.` records, which tie a workspace to the
  sessions a Pikibun server made, and none cleared (`null`). That takes in the network policy, the repositories, the
  instructions, the memory's place, tool groups and the rest of what the workspace's settings hold.
- **The extensions** an owner or admin answered, with whether each is on, chosen as the log chooses among offers
  (`workspaceExtensions`).
- **Nothing else**: no members, no sessions, no history, and nothing a member offered of their own (a host, a
  credential, a model key, an MCP server, a document, a skill or a plugin), which stays with that member's hosts.

A template takes at most 256 KiB of JSON, 1,024 settings and the extensions a workspace takes. Its name is 1 to 80
characters with no control character; one of the same name (in any case) is replaced. A person keeps at most 32.

**Proposed**: a new workspace has the extensions on or off as the template had them. A copy of an export turns off
any but Pikibun's own and those a new workspace offers itself, as anyone could have changed the file. A template
comes only from the person's own hosts, which already sign anything for them, so it is trusted as they are
(`foundCopy(..., own)`).

## Where it is kept, and how it travels

- **On the person's hosts**, as [personal records](personal-records.md) (`mesh/templates/`), sealed where the host
  seals its secrets, and in no log. A template holds no secret, as every member reads a workspace's settings, but
  which workspaces a person copies, and when, is theirs.
- **A host saves one from its own copy of the workspace's log** (`template-save`, with the workspace and the name),
  so that a large one never travels in a request, which is bounded at 64 KiB. It refuses a workspace it doesn't keep,
  or one the person isn't a member of, and the app's door asks another host then.
- **Every host of the person has them**, trusted with their tokens or not, as with the library of skills. A host
  passes the IDs, names and times of its templates and the ones it removed (`templates-sync`) when they change and
  with its preferences every five minutes at most. The host it told fetches each it lacks from it, one at a time
  (`template-get`, at most 1 MiB an answer). A newer template of one name replaces an older one there too.
  A removed one is remembered for 90 days and doesn't come back from a host that missed the removal.
- **Only the person's own devices ask**: every `template*` action is refused to another person's device, and to a
  browser ([a browser's own asks](mesh-browser.md)), as a browser founds no copy.

## The app and the command line

| Name | What the app's door does |
|---|---|
| `GET /api/me/templates` | The templates, from the first host of the person's that answers |
| `POST /api/me/templates` | Has a host save a workspace (`workspace`, its ID) as a template under `name` |
| `DELETE /api/me/templates/:template` | Removes it on every host that answers |
| `POST /api/workspaces` with `template` | Fetches the template from a host and founds the new workspace on the device as a copy of it |

In the app: **Settings › Profile › Workspace templates** lists them, saves a workspace as one, and removes one once
confirmed. **New workspace** offers each beside the presets under **Starts as**, and says what it carries.

```
pikibun mesh templates                          the templates this host keeps
pikibun mesh template save WORKSPACE NAME       save a workspace as a template
pikibun mesh template use TEMPLATE NAME         found a new workspace as a copy of one, by its name or ID
pikibun mesh template remove TEMPLATE           remove one
```

## What it doesn't protect against

- **A template is as current as when it was saved.** A setting that names something that has since gone (a
  repository, a host for the database) is copied as it was.
- **A device of the person's that lies** can save, change or remove their templates, as it can do anything as them.

## What was checked

`tests/mesh-templates.test.ts`, with hosts and an app on one computer over loopback with no relay:

- A template leaves out the import records and cleared settings, keeps the extensions with whether each is on, and
  is refused with a wrong ID, an empty, padded, multi-line or overlong name, a key no log takes, an import record, an
  extension that isn't one, a `from` without a name, another field, or more than 256 KiB.
- A host keeps one template of a name, the latest, with a new ID when replaced, through a merge too; a removed one
  doesn't come back.
- A phone saves a workspace as a template through the door, which a host makes from its log. Both of the person's
  hosts keep it, and another person's device is refused. The phone starts a new workspace from it with its settings
  and its extensions on or off as they were, and a later change to the first workspace leaves the copy as it is. A
  template no host keeps is refused. The command line on the other host founds one from its own copy. Removing it
  removes it from both hosts.

`tests/settings.test.tsx`: Profile saves a workspace as a template and removes one once confirmed; New workspace
starts one as a copy of a template. `tests/mesh-browser.test.ts`: no `template*` action is a browser's.
`tests/mesh-app-map.test.ts`: the map and its table.

## Not checked

- **Two computers, and a relay.**
- **A template near its bound**, and a host that misses a template's removal for longer than 90 days.
