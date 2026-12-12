# A person's own model providers

Status: **proposed**, nothing of it is built. A person sets up model providers on their profile (a provider and an
API key), chooses one of its models in the chat box, and the host that runs the message runs it with that key. Today
a host offers only the models Pi on it is signed in to, and everyone who runs a session there uses its owner's
accounts. Every choice below that is the owner's to make is marked **Proposed**; the
[decisions for the owner](#decisions-for-the-owner) list them.

Built beside this note, in the same pull request: a host now tells members the reasoning levels each of its models
runs at (`MeshModel.thinkingLevels` and `thinkingLevel`, in its `sessions` answer), so the chat box's **Reasoning**
chip and `/thinking` work on the mesh. Before, the answer held a model's provider, ID and name only, and the chip
never showed.

## What is there today

- **A host's models are its own.** The connector reads Pi's `auth.json` and `models.json` on its computer and offers
  the models with a sign-in (`LocalModels.manifest` in `apps/runner/src/local-pi.ts`), less those its owner turned
  off. A member who runs a session there spends the host owner's account.
- **Model sign-ins never leave the host** ([connections](connections.md#what-isnt-here-yet)), and in the mesh a
  person's secrets live on the hosts they trust and never go to another person's host
  ([decision 6](mesh.md#decisions), [credentials](mesh-credentials.md#the-hosts-a-person-trusts)).
- **Pi takes a key per request.** `Models.streamSimple(model, context, { apiKey })` uses that key for the request
  whatever the host has stored for the provider, and Pi's built-in catalog lists every built-in provider's models
  without a sign-in (`getModels(provider)`), with their reasoning levels. So a host can run a model it has no account
  for, given a key, without writing anything to `auth.json`.

## Where the key is kept

**Proposed**: on the device it was typed on, and nowhere else at rest.

- **In the device's own storage**, beside its logs: `model-keys.json` in what the device keeps (Native Shell's data
  folder, a browser's IndexedDB), with the person's ID, as `preferences.json` is. A file of another person is read
  as none. Each entry: an ID, the provider, the key, a name the person gives it, and when it was added.
- **Never in a log, and not passed between the person's devices.** Private preferences travel through the person's
  hosts ([how](mesh-preferences.md#how-they-travel)); a key would then rest on every one of their hosts, which is
  what keeping it on the device avoids. A person types it on each device they chat from.
- **Not in a backup.** A backup is a file people copy to drives and messages; sealed, but guessable offline from a
  weak passphrase. A restored device asks for its keys again.

The alternative is to keep it like a Git token, on the person's trusted hosts ([credentials](mesh-credentials.md)),
added from the profile and synced between those hosts. A session on the person's own host would then need no key
from the app, and scheduled prompts would keep working; but the key would still have to travel for a session on
another person's host, which is the point of the request. Both can come: the device's copy first, the hosts' later.

## How it reaches the host

**Proposed**: with the message that uses it, and only then.

- **The chat box sends it.** A message (`submit`, and a side question, `ask`) whose model is one of the person's own
  carries `options.key` beside `options.model`. The door adds it from the device's storage as it passes the message
  to the host (`POST /api/sessions/:session/submit` in `packages/client/src/mesh-api.ts`); the screens never hold
  it. It crosses the connection iroh encrypts between the device and the host, as a Git token does.
- **The host keeps it in memory, for that session and that provider**, and gives it to Pi with each of the
  session's requests to the provider. It isn't written to disk: not to the session's record, its transcript, the
  host's logs or its prompt-cache refreshes, which keep a request's options to replay them (the key is added below
  that layer, in `cache-warming.ts`'s terms).
- **It lasts until the host restarts or the session is packed or moved.** The next message from the person's app
  brings it again. Until then, anything that runs the session without a message from the app (a scheduled prompt, a
  message from another session through the `sessions` tool, a retry after a restart) fails its model request with
  the reason in words: this model runs on its person's own key, which the host no longer holds; send a message from
  the app.
- **A session starts on one of the host's own models**, as today, and the first message switches it to the chosen
  one. A session's starting model is what its host reopens it with after a restart, and a host can't open one on a
  model it has no key for.

## Which models are offered

- **The host says which it can run with a key.** The `sessions` request gains `providers`, the IDs of the providers
  the asking person holds keys for (at most 16), and the answer gains `keyed`: the models of Pi's built-in catalog for
  those providers, with their reasoning levels, at most 200. A provider is offered only if it is one of Pi's built-in
  providers that take an API key (Anthropic, OpenAI, Google, OpenRouter, xAI, Groq, Mistral, DeepSeek and the rest);
  one an extension or `models.json` defines isn't, as its address and its use of the key are the host's own.
- **The chat box lists them apart**: the host's models, then "Your keys" with the provider's name. A model the host
  also offers on its own account is listed twice, and the person picks whose account pays.
- **Refused before anything runs**: a key for a provider the host doesn't run with keys, a model outside that
  provider's catalog, a reasoning level the model doesn't take, and a key that isn't printable ASCII without spaces
  or is over 4 KiB.

## Who it serves

- **Proposed: only the session's owner sends a key.** A member who may write to someone else's session and chooses
  their own key is refused in words. While the owner's key is held, every message in that session that uses that
  provider's models runs with it, a member's included, as they use the session's model today.
- **A conversation on a model the host doesn't offer never falls back to the host's account.** Without a key held,
  its requests fail as above, even where the host is signed in to that provider and only turned the model off.
- **Proposed: a person's own hosts get the key without asking; another person's host after a question.** The first
  time the chat box would send a key to a host that isn't the person's, it says whose host it is and that they can
  read the key, and sends it once the person agrees; the device remembers that answer for that host. This departs
  from [decision 6](mesh.md#decisions) (a secret never goes to another person's host), and is the reason for this
  note.

## The app

- **Settings › Profile › Model providers**: the list of the device's keys, each with its provider, its name and the
  key's last four characters; **Add** (a provider from Pi's list, the key, a name) and **Remove**. The door's names:
  `GET` and `POST /api/me/model-keys`, `DELETE /api/me/model-keys/:id`.
- **The chat box**: the model picker as above, with the **Reasoning** chip for a keyed model as for any other; the
  question before a key first goes to another person's host.

## What it doesn't protect against

- **The host's owner reads the key**: in the host's memory, and by pointing the provider somewhere else in Pi's
  `models.json` on that computer. Sending a key to a host trusts its owner with it until the person replaces the key.
- **A key wider than its use.** A provider's key usually spends without a limit; a person who lends one to another
  person's host should make one with a spending limit for it.
- **The device's storage**, which anyone who reads it reads, as with the device's own key.

## Phases

1. Reasoning levels in the `sessions` answer and the chat box (built, above).
2. The device's keys: `model-keys.json`, `MeshClient.modelKeys` and `setModelKeys`, the door's names, and the
   profile's section.
3. The host: `providers` and `keyed` in the `sessions` request and answer; `options.key` in the runner's chat options
   (`apps/runner/src/session.ts`), the session's keys in memory, and the wrapper around its `Models` that adds them and
   refuses a model the host doesn't offer without one.
4. The chat box's picker, the door adding the key to `submit` and `ask`, and the question before another person's
   host. User docs: [sessions](../sessions.md#chat-options) and [models and tools](../models-and-tools.md).

## Decisions for the owner

1. Keys on the device only (above), or on the person's trusted hosts as Git tokens are, or both.
2. Sending a key to another person's host at all, and if so after a question remembered per host.
3. Only the session's owner sends a key for their session.
4. Keys left out of a backup.
5. A held key lasts until the host restarts or the session is packed or moved, and nothing that runs without the app
   (scheduled prompts, other sessions) gets one.
