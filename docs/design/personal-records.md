# A person's records on their hosts: one store, synced between trusted hosts

Status: **built** for Git credentials and model keys. MCP servers, document accounts, secrets for sessions and the
other settings a person keeps in their profile come next, each in its own change, onto the same store
([what comes next](#what-comes-next)).

A person's hosts keep some things that belong to the person rather than to a workspace or a host: their
[Git tokens](mesh-credentials.md) and their [model keys](mesh-model-keys.md) so far. Each kind used to have its
own store, and the two did the same things in slightly different ways. Now both use one store,
`SealedRecords` (`apps/runner/src/mesh/personal-records.ts`). Each kind supplies what is its own: the form of its
IDs, how a kept record is read and checked, its order, and its limits.

## What the store does

- **One sealed file per record**, `<id>.json` in the kind's directory under `mesh/` in the host's state directory
  (`0600`, in a `0700` directory). It is sealed with the host's key once the host keeps one in a keychain
  ([sealed state](mesh-credentials.md)). A file that is too large, isn't a plain file or doesn't read as the kind's
  record is skipped.
- **What was removed is remembered**, in `removed.json` beside the records: each ID with when it was removed. Each
  kind sets how many are kept and for how many days (a year for tokens and keys). A host passes this list along with
  its records, so that a record removed on one host is removed on the others and doesn't come back from a host that
  still had it.
- **Changes happen one after another.** Adding, removing, merging what another host sent, and forgetting what other
  hosts gave each wait for the change before them on that host. A removal records the ID as removed before it deletes
  the file, and a merge records what the other host removed before it deletes those files. So a merge that runs at the same moment, carrying the record from a host that still had it, sees the
  removal and doesn't write the record back. Git credentials used to remove the file first and merge with no order,
  so a record could come back that way ([#783](https://github.com/OpenCara/pikibun/issues/783)). Model keys were
  fixed this way when they were built. Both now share the fix.
- **Merging** writes what this host lacks, up to the kind's limit, and drops what either host removed. A merge of
  what another host sent first checks again, once its turn comes, that this host is still trusted, and changes
  nothing otherwise. A sync whose trust was checked before an untrust, and which waited behind the forgetting it
  started, would otherwise write a record back once it was forgotten, as a CI run of the `--untrust` test showed
  ([#823](https://github.com/OpenCara/pikibun/issues/823)). A kind whose
  records change (an MCP sign-in renews its token, for example) can name when each was last changed. A newer copy
  then replaces the one kept. Tokens and keys don't change once kept, so their kinds name nothing, and a copy never
  replaces the one kept.
- **Forgetting what another host gave**: when a full device untrusted a host, or its person removed it, it drops
  every record that names another host as its origin, and keeps the ones it was given directly or that have no
  origin. The host does this at every sync that finds it untrusted, whatever it read before, so a host that was
  off or restarted when trust was taken away forgets once it hears
  ([#795](https://github.com/OpenCara/pikibun/issues/795)). It costs one listing of each kind's records, and on a
  host that was never trusted, or already forgot, it drops nothing: an untrusted host is sent nothing, a backup
  holds none of these records, and one given to the host directly names it as its origin. Dropping a record
  withdraws nothing from the workspaces it was lent to: the host that gave it still keeps it and serves the lend
  ([#830](https://github.com/OpenCara/pikibun/issues/830)). A host that no full device trusted or untrusted (only
  a browser trusted it, or its copy of its person's log lacks the write) drops nothing
  ([#823](https://github.com/OpenCara/pikibun/issues/823),
  [credentials](mesh-credentials.md#the-hosts-a-person-trusts)).

The requests that carry records between hosts stay those of each kind (`credentials-sync`, `model-keys-sync`), with
their own checks of what they are sent. A host that knows one kind and not another answers what it knows. The
store is only what each host does with its own files.

## What comes next

These follow, each in its own pull request, in this order:

1. MCP servers and document accounts serve the person's own sessions on all their hosts. **Built**: a sign-in stays
   on the host that made it, and the person's other hosts list a server's tools, call it and read a document through
   that host, as another member's host does ([connections](mesh-connections.md)). No copy is kept on another host,
   because an OAuth refresh token works only once, and so that both kinds of sign-in behave alike.
2. Environment variables for the person's own sessions. **Built** as a private preference, with the Pikibun server's
   bounds: `APP_` names and no secret's name, since a session's commands read every value
   ([preferences](mesh-preferences.md#the-environment-of-a-persons-sessions)). **Not built, for the owner to decide**:
   secrets that enter the sandbox (a token as an environment variable, an extension's settings file with an API key
   in it, such as `pi-web-access`'s `web-search.json`). The rule so far is that a secret stays outside the sandbox and
   is used there by the host. Letting one in would change that rule, and lending one to a workspace would hand it to
   every member's sessions. Until then, a host's own extension files stay a host setting (`extensionFiles`).
3. Personal instructions and session defaults, kept in the person's private preferences. **Built**: a person's own
   instructions, which their hosts add to their own sessions only, and the host, model and reasoning level they
   chatted with last, which their other devices start new sessions with
   ([preferences](mesh-preferences.md#a-persons-own-instructions)). Whether Auto chooses, and the sandbox or the
   computer per host, stay on each device.
4. A personal library of skills and plugins on the person's hosts, used by their own sessions in every workspace.
   **Built** as records of this store (`mesh/library/`), whose files are the bundles skills offered to a workspace
   are, passed between all of the person's hosts ([skills and plugins](mesh-skills.md#a-persons-own-library)).
5. Host defaults in the profile, which the person's hosts follow unless a setting is changed on the host itself.
   **Built** as a private preference, `hostDefaults`, of the host settings that let no one reach more
   ([preferences](mesh-preferences.md#host-defaults-in-the-profile)).
6. Personal workspace templates, as copies. **Built** as records of this store (`mesh/templates/`): a workspace's
   settings and extensions, which a new workspace starts as a copy of ([templates](mesh-templates.md)).

## Tests

`tests/personal-records.test.ts`:

- a store keeps records up to its limit, refuses a second record with an existing ID, and passes what another host
  lacks;
- a newer copy replaces an older one, and an older copy doesn't;
- a removed record is removed on the other host and doesn't come back from one that had it;
- a removal is remembered for the kind's days only;
- a host no longer trusted forgets what another gave it;
- changes run one after another, and a change that fails doesn't stop the next one;
- a Git credential being removed while two merges carry it back stays removed (#783), and credentials added at the
  same moment are all kept;
- a merge that waited behind a host's forgetting, and that the host's trust no longer admits, writes nothing
  back, while one it admits does (#823).

`tests/model-keys.test.ts` and the credential tests in `tests/mesh-sessions.test.ts` run unchanged on the shared
store. `tests/mesh-sessions.test.ts` also checks that a host that was off when trust was taken away forgets the Git
tokens and model keys another host gave it once it restarts and hears, as does `pikibun mesh trust --untrust` run
with no host running (#795), that neither withdraws the ones lent to a workspace, which the host that gave them
still serves (#830), and that a host only a browser trusted, or with no trust write in its copy of its person's
log, drops none of them (#823).
