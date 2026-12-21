# A person's own model keys, on their hosts, lent to a workspace

Status: **built** for a person's own sessions on their hosts and for other members' sessions on the hosts of a person
who lent a key; a call through the lender's host from another host is [the next part](#not-built). A person's MCP
servers and document accounts serve their sessions on all their hosts through the host that keeps them, rather than
being copied ([a person's records](personal-records.md)). Every choice here that changes what people may do or what others can
read is marked **Proposed**: it is built that way, and it is the owner's to confirm.

A person keeps their own keys for model providers (an API key, or a subscription's long-lived token) on their own
hosts, from the app or the command line. Their hosts then run their sessions on those keys' models, beside the models
Pi on each host is signed in to; the hosts they trust pass the keys to each other; and a key they lend to a workspace
serves the workspace's other members' sessions on their hosts too. Before, a host offered only the models Pi on it was
signed in to, and everyone who ran a session there spent its owner's accounts.

It follows [decision 6](mesh.md#decisions), as [Git credentials](mesh-credentials.md) and
[MCP sign-ins](mesh-connections.md) do: a key is in no log, it is kept by its person's hosts and goes to no one
else's, and lending one is an offer in a workspace's log that names the key and never holds it.

Built earlier, beside the first version of this note: a host tells members the reasoning levels each of its models
runs at (`MeshModel.thinkingLevels` and `thinkingLevel`, in its `sessions` answer), so the chat box's **Reasoning**
chip and `/thinking` work on the mesh.

## What a host keeps

One sealed file for each key, in `mesh/model-keys` in the host's state directory (`0600`, in a `0700` directory),
sealed as Git credentials are: its ID, its provider, a name the person gives it, the key, the models it is limited
to, when it was added and the host it was first given to.

- **Providers**: those of Pi's built-in providers that take a plain key and need nothing else, listed in
  `modelKeyProviders` (`packages/shared/src/model-keys.ts`): Anthropic, OpenAI, Google Gemini, OpenRouter, xAI, Groq,
  Mistral, DeepSeek, Cerebras, Fireworks, Together AI, Hugging Face, Moonshot AI, Z.ai, MiniMax, NVIDIA, Vercel AI
  Gateway and OpenCode Zen. One that needs an endpoint, a region or a cloud sign-in (Bedrock, Azure, Vertex,
  Cloudflare) isn't, nor is one an extension or `models.json` defines, whose address and use of the key are the
  host's own.
- **A subscription's long-lived token** is kept as a key is: Claude's, which `claude setup-token` prints
  (`sk-ant-oat…`), runs on Pi's Anthropic provider as Claude Code's sign-in. The app and `pikibun mesh model-keys`
  call it a subscription. A sign-in that renews itself with a refresh token used once (ChatGPT's and Codex's, GitHub
  Copilot's, Gemini's) can't be kept by more than one host, so it stays Pi's sign-in on one host, which that host
  offers as it does today.
- **A key is kept as it was given.** The host doesn't ask the provider whether it works: the first message says.
  It is printable ASCII with no space, at most 4,096 characters.
- **Which models**: the provider's models in Pi's built-in catalog, or those of them the person names (exact IDs, or
  a prefix and `*`, at most 50). A key serves at most 100 models: a provider with more (OpenRouter, Vercel AI Gateway,
  Hugging Face, OpenCode Zen) is kept only with the models named.
- **At most 50 keys** a host.

## The hosts a person trusts

The hosts a person trusts with their Git tokens (`trusted.<device>` in their log, [credentials](mesh-credentials.md#the-hosts-a-person-trusts))
keep the same keys, by the same rules and with their own request, `model-keys-sync`, so that a host that doesn't know
it answers nothing and syncs its Git tokens as before:

- each sends the others what it keeps and the IDs of what it forgot (kept a year), when one is added or forgotten,
  when its person's log changes, and once an hour;
- a key forgotten on one is forgotten on all, and doesn't come back from one that still had it;
- a host that isn't trusted is sent nothing and answers no such request; a host that a full device no longer
  trusts, or that its person removed, forgets what another host gave it at every sync that finds it so, so also
  once it hears of the change after being off or restarted. It withdraws none of those keys from the workspaces
  they were lent to, since the host that was given a key still keeps it and serves the lend (#830); forgetting
  the key itself withdraws it. A host that no full device trusted or untrusted (only a browser trusted it, or its
  copy of its person's log lacks the write) forgets nothing, and says so once in its log (#823)
  ([credentials](mesh-credentials.md#the-hosts-a-person-trusts)).

**Proposed**: the same trust as Git tokens, not a setting of its own. A person who trusts a host with their tokens
trusts it with their keys.

## Whose sessions it serves

A host lists a key's models in its `sessions` answer, and takes a session or a message on one of them, for:

- **its own person**, in every workspace, for their own sessions;
- **another member of a workspace the key is lent to**, once an owner or admin accepted the offer, for their sessions
  on this host, which they reach as they do today: the host is shared with the workspace.

A key's models are named apart from the host's own: the provider is `<provider>.key-<the key's ID>`
(`anthropic.key-0123456789abcdef`), and the name is the model's with the key's name after it
(`Claude Sonnet 4.5 (Work)`). A model the host also offers on Pi's sign-in is listed twice, and the person picks whose
account pays. The host's own models come first, and the list is cut at 200.

**Proposed: a person's own key serves their own sessions in every workspace**, without lending. It is their account,
on their host.

**Proposed: a subscription isn't lent.** A personal subscription's terms usually forbid sharing it, so the app and
the command line refuse to lend a key the host recognizes as one (Claude's `sk-ant-oat…`). It still serves its
person's own sessions on every host they trust.

## How a session uses it

The session's model calls go to Pi's built-in provider for the key, with the key given for that request
(`apiKey` in the request's options, which wins over anything the host has stored for the provider). Nothing is
written to Pi's `auth.json`.

- **The key is read at each request**, from the host's files, and checked against the logs: that the session's owner
  is the host's person, or that the key is lent to the session's workspace and the offer accepted. A key forgotten,
  withdrawn, disabled or disallowed serves no request from the next one; the request fails saying why, and the next
  message can choose another model.
- **The key is added below what is recorded.** A session's prompt-cache refreshes keep a request's options to replay
  them; the key is added inside that layer, so it is in no record, no transcript and no log of the host's.
- **A session can start on a key's model**, and reopens on it after the host restarts. Opening it doesn't need the
  key: a session whose key is gone opens, and its next request says the key is gone.
- **Choosing a key's model in a message** is refused before anything runs unless the key serves that session, the
  model is one the key serves, and its reasoning level is one the model takes.

## From a person's devices

Three more `own` actions, for the devices of the host's own person and not a browser's key (as for Git tokens):

| Action | What |
|---|---|
| `model-keys` | What the host keeps, without the keys: each key's ID, provider, name, kind (`api` or `subscription`), last four characters (none for a key shorter than 12), models and when it was added; and whether its person trusts it |
| `model-key-add` | A provider, a key, a name and the models it is limited to. The key crosses the connection iroh encrypts between the device and the host, and is kept nowhere else |
| `model-key-remove` | Forgets one, and withdraws it from the workspaces it was lent to |
| `model-keys-sync` | Between two hosts their person trusts |

The app's door answers `GET` and `POST /api/me/model-keys` and `DELETE /api/me/model-keys/:key`, asking every host of
the person that says where it is reached and showing each key once with the hosts that keep it; a key added goes to
the first host the person trusts, or the first that is up. `GET`, `PUT` and `DELETE
/api/workspaces/:workspace/model-keys/:key` list what is lent to a workspace, lend a key and take it back.

**Settings → Profile → Accounts → Models** lists them, adds one (a provider, the key, a name and, optionally, the
models), forgets one, and lends one to a workspace or takes it back; a subscription offers no **Lend**.

```
pikibun mesh model-keys                                         what this host keeps
pikibun mesh model-key PROVIDER [--name NAME] [--model ID]...  keeps a key, read from standard input or --key-file
pikibun mesh model-key ID --remove
pikibun mesh model-key lend WORKSPACE ID [--withdraw]
```

## Lending one to a workspace

`pikibun mesh model-key lend`, or the app, signs [an offer](mesh-offers.md) named `model-key.` and the key's ID, whose
value names the provider, the key's name and its models, and holds nothing of the key:
`{ "kind": "model-key", "provider", "name", "models"? }`. An owner's or admin's own is accepted as it is lent; any
other member's waits for an owner or admin, who accepts, disables or disallows it. Forgetting the key withdraws it.

## What it doesn't protect against

- **The host's own user**, and anything that runs as them, reads the keys, as with Git tokens.
- **A key wider than its use.** A provider's key usually spends without a limit. A person who lends one should make
  one with a spending limit for it.
- **A lent key's spending**: every member whose session runs on it spends from it, at whatever rate their sessions
  run; nothing in Pikibun counts or caps it.

## Not built

- **A call through the lender's host.** A member's session on a host that doesn't keep the key (their own host, or
  another member's) doesn't get its models. The next part streams the model call through the lender's host over the
  endpoint's pipe, as Git is carried, the lender's host deciding as it does for a lent MCP server.
- **Keys on the device alone**, sent with the message that uses them, which the first version of this note proposed
  for sessions on another person's host. Keeping keys on hosts lets scheduled prompts and other sessions use them,
  which a key sent with a message couldn't.
- **The `sessions` tool and workspace schedules** start sessions on the host's own models only.
- **Spending limits** of Pikibun's own.
