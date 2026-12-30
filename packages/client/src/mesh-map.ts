export type MeshFate = "logs" | "host" | "device" | "gone" | "waits";
export type MeshStep = "7" | "open" | "later";

export interface MeshMapRow {
  method: string;
  path: string;
  fate: MeshFate;
  step?: MeshStep;
  added?: true;
  what: string;
  instead?: string;
}

export const meshSteps: Record<MeshStep, string> = {
  "7": "step 7: relays of our own, backups and exports",
  open: "an open question of the design",
  later: "it went with the Pikibun server, and no step of the move builds it again",
};

const rows: MeshMapRow[] = [];

function add(fate: MeshFate, methods: string, path: string, what: string, more: { step?: MeshStep; added?: true; instead?: string } = {}): void {
  for (const method of methods.split(" ")) rows.push({ method, path, fate, what, ...more });
}

const logs = (methods: string, path: string, what: string, added?: true) => add("logs", methods, path, what, added ? { added } : {});
const host = (methods: string, path: string, what: string, added?: true) => add("host", methods, path, what, added ? { added } : {});
const device = (methods: string, path: string, what: string, added?: true) => add("device", methods, path, what, added ? { added } : {});
const gone = (methods: string, path: string, what: string, instead: string) => add("gone", methods, path, what, { instead });
const waits = (step: MeshStep, methods: string, path: string, what: string) => add("waits", methods, path, what, { step });

const W = "/api/workspaces/:workspace";
const S = "/api/sessions/:session";
const C = "/api/connectors/:host";

logs("GET", "/api/me", "Who this device is: its person's name and ID, from their log");
logs("PATCH", "/api/me", "The person's name and the name and address their commits are made with, settings in their log; and their sessions' environment and instructions, private preferences of theirs");
logs("GET", "/api/me/devices", "The person's devices, from their log");
logs("DELETE", "/api/me/devices/:device", "Removing a device, signed into the person's log");
logs("PUT DELETE", "/api/me/claims/github", "Which GitHub account a person says is theirs: a setting in their log that names a public gist of that account, which names their identity. One of their hosts publishes the gist, and a host checks another person's", true);
logs("POST", "/api/me/devices/codes", "A code that enrols another device, which this device answers for", true);
logs("POST", "/api/codes/open", "Whether a code this device showed is still unused", true);
logs("GET DELETE", "/api/me/recovery", "The recovery code, on the device that made the person, until it is forgotten there", true);
logs("GET POST", "/api/me/backup", "A person's backup: what one would hold, and making one on this device, sealed with a passphrase the device never keeps, with the backup keys of the person's hosts that are up (`backup-keys`)", true);
logs("PUT DELETE", `${C}/shares/:workspace`, "Offering one of the person's hosts to a workspace, and withdrawing that: an offer in the workspace's log, accepted with it where the person is an owner or admin");
logs("GET", `${W}/offers`, "What a workspace's members offer it, and what its owners and admins answered", true);
logs("PUT", `${W}/offers/:offer`, "An owner's or admin's answer to an offer: accepted, disabled or disallowed", true);
host("GET", "/api/waiting", "What waits for the person beside their sessions, from every workspace: messages of its room that mention them and they haven't answered, and, for an owner or admin, who asked to join and what members offer", true);
logs("POST", "/api/sync", "Fetching the logs from the peers that are up, now", true);
logs("GET POST", "/api/workspaces", "The workspaces this device keeps, and founding one, empty or as a copy of one of the person's templates");
logs("POST", "/api/workspaces/join", "Joining a workspace by a code an owner or admin of it shows", true);
logs("PATCH", W, "A workspace's name");
logs("GET", `${W}/members`, "A workspace's members and their roles");
logs("PATCH DELETE", `${W}/members/:person`, "A member's role, their removal, and leaving");
logs("POST", `${W}/invitations`, "A code that admits one person with a role, which this device answers for", true);
logs("POST", `${W}/hand-over`, "Handing a workspace to another member, by founding its successor", true);
logs("GET", `${W}/network`, "A workspace as a network, named by its log's ID: its members' devices, which of them an owner or admin turned off or deleted, and whether it takes requests to join", true);
logs("PUT", `${W}/network/devices/:device`, "Turning a member's device off in a workspace, deleting it from it, or turning it on: a setting in its log that its hosts honour from someone above the device's person", true);
logs("GET PUT", `${W}/network/requests`, "Whether a workspace takes requests to join by its link, a setting in its log, and who waits: asked of its owners' and admins' hosts, which keep the requests", true);
logs("POST DELETE", `${W}/network/requests/:person`, "Letting in someone who asked to join, with a role in the workspace's log, or refusing them on the hosts that keep their request", true);
logs("GET", `${W}/network/link`, "A workspace's link to ask to join by: its ID and where its owners' and admins' hosts are reached", true);
logs("GET PUT", `${W}/relays`, "The relays a workspace's owners and admins name for every device of its members, a setting in its log, and the relay each member's host is reached at", true);
logs("GET", "/api/relays/workspaces", "The relays this device's workspaces name, which it uses", true);
logs("POST", "/api/workspaces/ask", "Asking to join a workspace by its network's link, of the hosts it names, and learning the answer", true);
logs("PUT", `${W}/follow`, "Choosing which successor to follow where a workspace's first owner named two", true);
logs("GET POST", `${W}/tool-groups`, "A workspace's tool groups, settings in its log");
logs("PATCH DELETE", `${W}/tool-groups/:group`, "A workspace's tool groups, settings in its log");
logs("GET PUT", `${W}/room`, "A workspace's room: which host keeps it, a setting in its log, starting it on one and closing it ([the room](rooms-and-agents.md#the-room))", true);
logs("GET POST", `${W}/agents`, "A workspace's agents, each a setting in its log: a name for instructions, tools, and the models, reasoning levels and hosts it runs on ([a workspace's agents](rooms-and-agents.md#a-workspaces-agents))", true);
logs("PUT DELETE", `${W}/agents/:agent`, "Changing one of a workspace's agents, its name too, and removing it: sessions started as it before keep what it was", true);
logs("PUT", `${W}/members/:person/tool-group`, "The tool group a member is in, a setting in the workspace's log");
logs("GET PUT", `${W}/transcripts`, "Whether a workspace's new sessions show brief tool output, a setting in its log. A session is always sent with its latest entries first");
logs("GET PUT", `${W}/child-sessions`, "Whether the sessions that sessions start choose their models, a setting in the workspace's log");
logs("GET PUT", `${W}/cache-warming`, "How a workspace's sessions keep their models' prompt caches warm, a setting in its log");
logs("GET PUT", `${W}/packing`, "Whether a workspace's archived sessions are packed by their hosts after a week, a setting in its log");
logs("GET PUT", `${W}/memory-store`, "Where a workspace keeps its memory: its database, or a branch and folder of one of its repositories ([memory kept in a repository](workspace-memory-repository.md)), a setting in its log", true);
logs("GET PUT", `${W}/attachments`, "How large a file attached in a workspace may be, a setting in its log");
logs("GET", "/api/connectors", "The hosts of this person and of their workspaces' members: the devices of kind host in their logs");
logs("DELETE", C, "Removing a host of one's own: a device removed in its person's log");

host("GET POST", "/api/me/backup/account", "A person's backup kept by their account: which of their hosts is signed in to an account service and what it keeps, and a backup sealed on this device kept there through that host", true);
host("GET", "/api/me/backup/keys", "Which of a person's hosts didn't answer for their backup keys, and whose key none of those that did holds (`backup-keys`)", true);
host("GET POST", "/api/git/accounts", "A person's tokens for Git hosts, each kept by their own hosts and asked of them");
host("PUT DELETE", "/api/git/accounts/github", "A person's token for github.com, kept by their own hosts");
host("POST", "/api/git/accounts/github/device", "Signing in to GitHub by a code shown on a device: one of the person's hosts asks GitHub for the code with Pikibun's OAuth app, which needs no secret, and keeps the token it grants");
host("POST", "/api/git/accounts/github/device/:code", "Whether GitHub granted the sign-in yet, asked by the host it started on");
host("DELETE", "/api/git/accounts/:account", "Forgetting a token, on every host of the person's that keeps it");
host("GET", "/api/git/accounts/:account/repositories", "What a github.com token reaches, or one repository any forge's token reads, asked of the forge by a host that keeps it");
host("GET POST", "/api/me/model-keys", "A person's keys for model providers, each kept by their own hosts and passed between the hosts they trust, which run their sessions on its models", true);
host("DELETE", "/api/me/model-keys/:key", "Forgetting a model key, on every host of the person's that keeps it", true);
host("GET POST", "/api/me/library", "A person's library of skills and plugins, kept by their hosts and passed between all of them, which give it to every session of the person's own", true);
host("DELETE", "/api/me/library/:item", "Taking a skill or a plugin out of a person's library, on every host of theirs that answers", true);
host("GET POST", "/api/me/templates", "A person's workspace templates: a workspace's settings and extensions, saved by one of their hosts from its log and passed between all of them", true);
host("DELETE", "/api/me/templates/:template", "Removing a workspace template, on every host of the person's that answers", true);
logs("GET", `${W}/model-keys`, "The model keys members lend a workspace: offers in its log, each kept by its lender's hosts, which run the members' sessions on it", true);
logs("PUT DELETE", `${W}/model-keys/:key`, "Lending a model key to a workspace, and taking it back: an offer in the workspace's log", true);
logs("GET", "/api/trusted-hosts", "The hosts a person trusts with their tokens, a setting in their log: tokens go between those hosts");
logs("PUT DELETE", "/api/trusted-hosts/:host", "The hosts a person trusts with their tokens, a setting in their log: tokens go between those hosts");
logs("GET", "/api/served-hosts", "The other members' hosts on which a person's own sessions are served by the tokens their own hosts keep, and which act for them on the workspace's other hosts, a setting in their log", true);
logs("PUT DELETE", "/api/served-hosts/:host", "Letting a person's tokens serve their own sessions on another member's host, and that host act for them on the workspace's other hosts, and stopping: it asks one of the person's hosts, which keeps the tokens", true);
logs("GET PUT DELETE", `${W}/extensions`, "A workspace's extensions: offers in its log, each a package pinned to a version and a digest or one of Pikibun's own, which its owners and admins accept, disable or disallow");
logs("GET POST", `${W}/skills`, "The skills and plugins members offer a workspace: offers in its log, each naming its files by their digest, which one of the offering person's hosts keeps and gives to the other members' hosts", true);
logs("DELETE", `${W}/skills/:offer`, "Taking a skill or a plugin back, by whoever offered it", true);
logs("GET POST", `${W}/connections`, "The accounts members lend a workspace: offers in its log, each used by its lender's hosts");
logs("DELETE", `${W}/connections/:connection`, "Taking a lent account back, by whoever lent it");
host("GET", `${W}/connections/:connection/repositories`, "What a lent github.com account reaches, asked by its lender of a host that keeps it");
host("GET", `${W}/connectors`, "A workspace's hosts, named by its members' logs and each asked what it offers");
host("GET", `${W}/models`, "The models a workspace's hosts offer the asking person");
host("GET POST", "/api/sessions", "The sessions each host of each workspace keeps, and starting one on a host");
host("GET", S, "A session's record, from its host's list, with what this person may do in it");
host("GET", `${S}/view`, "A session's view");
host("GET", `${S}/entries`, "Earlier entries of a conversation");
host("GET", `${S}/events`, "A session's watch: its view, then what changed");
host("POST", `${S}/submit`, "A message to a session");
host("POST", `${S}/ask`, "A side ask");
host("POST", `${S}/stop`, "Stopping a session's work");
host("POST", `${S}/withdraw`, "Taking a queued message back");
host("POST", `${S}/revert`, "Rewinding a conversation to a message");
host("POST", `${S}/restart`, "Restarting a session, by its owner");
host("GET", `${S}/files`, "A session's files");
host("GET", `${S}/changes`, "What Git sees in a session's worktree");
host("GET", `${S}/images`, "An image of a message");
host("GET", `${S}/artifacts`, "A session's artifacts");
host("GET", `${S}/resources`, "What a session uses of its host");
host("POST", `${S}/uploads`, "A file attached to a message");
host("GET POST", `${S}/grants`, "A session's roles, kept on its host");
host("DELETE", `${S}/grants/:person`, "Taking a session role away");
host("PATCH", S, "A session's title, and brief tool output for everyone, kept on its host");
host("POST", `${S}/archive`, "Archiving a session, kept on its host");
host("POST", `${S}/unarchive`, "Archiving a session, kept on its host");
host("POST", `${S}/pack`, "Packing an archived session's files, by its owner");
host("POST", `${S}/tunnel/stop`, "Taking a session's tunnel offline");
host("POST", `${S}/sudo`, "A session's sudo prompt, answered by its host's own person in their own session");
host("POST", `${S}/translate`, "A message translated by the model its reader chose, which the session's host runs: refused where the host doesn't offer that model, and kept in no transcript", true);
host("GET", `${S}/audit`, "A session's activity: what its host recorded of who changed it");

device("PUT", "/api/workspaces/order", "The order of the workspaces in the list, one of a person's private preferences: kept on this device and passed to their own hosts, in no log");
device("PUT", `${W}/hidden`, "Hiding a workspace from the list, one of a person's private preferences: kept on this device and passed to their own hosts, in no log");
device("POST", `${S}/media/release`, "Letting go of a file from a session's worktree that a message, the Files tab, a copy or a download held: one no message keeps is dropped at once, the others once the device keeps more than its limit", true);
device("GET PUT", "/api/me/preferences", "A person's private preferences (the theme, the language, the order of the workspaces and which are hidden, their sessions' environment and instructions, the host, model and reasoning level a new session starts with, their hosts' defaults, and the model and language messages are translated with): kept on this device and passed to their own hosts, in no log", true);

const lent = "an account a member lends the workspace (/api/workspaces/:workspace/connections), which its lender's hosts push the sessions' own branches with";
gone("GET POST", `${W}/push-identities`, "A workspace's push identities", lent);
gone("DELETE", `${W}/push-identities/:identity`, "A workspace's push identities", lent);
gone("POST", `${W}/push-identities/:identity/authorize`, "A workspace's push identities", lent);
const enrolled = "a device is enrolled by a code from one of its person's devices, or founds a person";
gone("GET", "/api/health", "What a Pikibun server offers for signing in", "the app asks no Pikibun server what it is");
gone("GET", "/api/auth/github", "Signing in with GitHub", enrolled);
gone("POST", "/api/auth/github/start", "Signing in with GitHub for an invitation", enrolled);
gone("POST", "/api/auth/password/login", "Signing in with a password", enrolled);
gone("POST", "/api/auth/password/signup", "Making an account with a password", enrolled);
gone("POST", "/api/auth/native/code", "Signing an app in with a code from a Pikibun server", enrolled);
gone("POST", "/api/auth/native/local", "Signing in to a Pikibun server on this computer", enrolled);
gone("GET", "/api/auth/local", "The sign-in link of a Pikibun server on this computer", enrolled);
gone("GET", "/api/auth/csrf", "A browser session's request token", "a request is signed by the device's key, or arrives on a connection iroh authenticated");
gone("POST", "/api/auth/logout", "Signing out", "a device leaves by being removed in its person's log");
gone("POST", "/api/me/username", "Choosing a username", "a person has a name in their log, and no account");
gone("POST DELETE", "/api/me/password", "An account's password", "a person has no account");
gone("POST", "/api/me/app-codes", "A code that signs an app in to a Pikibun server", "a code that enrols a device (/api/me/devices/codes)");
gone("GET DELETE", "/api/me/app-codes/:code", "A code that signs an app in to a Pikibun server", "a code that enrols a device (/api/me/devices/codes)");
const administration = "nobody administers a mesh: a workspace's owners remove its members, and a person removes their own devices";
gone("GET", "/api/admin/overview", "A Pikibun server's administration", administration);
gone("GET", "/api/admin/users", "A Pikibun server's accounts", administration);
gone("GET", "/api/admin/workspaces", "A Pikibun server's workspaces", administration);
gone("GET", "/api/admin/hosts", "A Pikibun server's hosts", administration);
gone("POST", "/api/admin/users/:user/suspend", "Suspending an account", administration);
gone("POST", "/api/admin/users/:user/unsuspend", "Suspending an account", administration);
gone("POST", "/api/connectors/pairings", "Pairing a host by a code from a Pikibun server", "a host is enrolled into its person's devices by a code (pikibun mesh enrol)");
gone("DELETE", `${C}/permanent`, "Deleting a host from a Pikibun server", "a host is a device, removed in its person's log");
const invited = "an owner or admin shows a code that admits one person with a role (/api/workspaces/:workspace/invitations)";
gone("GET PUT DELETE", `${W}/invite-link`, "A workspace's invite link", invited);
gone("GET", `${W}/join-requests`, "Requests to join a workspace", invited);
gone("POST", `${W}/join-requests/:person/accept`, "Requests to join a workspace", invited);
gone("DELETE", `${W}/join-requests/:person`, "Requests to join a workspace", invited);
gone("GET", "/api/join-requests", "One's own requests to join", invited);
gone("DELETE", "/api/join-requests/:workspace", "One's own requests to join", invited);
gone("GET POST DELETE", "/api/invite", "Joining by an invite link", "joining by a code (/api/workspaces/join)");
gone("POST", `${W}/members`, "Adding a member by their account's ID", invited);
const deleted = "nobody deletes a workspace's log: a member leaves it, and its first owner hands it over";
gone("DELETE", W, "Deleting a workspace", deleted);
gone("GET", "/api/deleted-workspaces", "Deleted workspaces", deleted);
gone("POST", "/api/deleted-workspaces/:workspace/restore", "Restoring a deleted workspace", deleted);
gone("DELETE", "/api/deleted-workspaces/:workspace", "Deleting a workspace for good", deleted);

host("GET", "/api/source-accounts", "A person's document accounts, each kept by one of their own hosts, which reads with it");
host("PUT DELETE", "/api/source-accounts/:provider", "Keeping a Notion, Google Drive or Feishu account by its secret on one of a person's hosts, and forgetting any document account");
gone("GET", "/api/source-accounts/:provider/oauth/start", "Signing in to a document provider on a page that came back to a Pikibun server", "a host signs in itself: its sign-in page comes back to the host's own computer (POST /api/source-accounts/:provider/sign-in)");
host("POST", "/api/source-accounts/:provider/sign-in", "Signing one of a person's hosts in to Notion, Google Drive, Dropbox or OneDrive on the provider's page, which comes back to 127.0.0.1 on the host's computer");
host("POST", "/api/source-accounts/sign-in/finish", "Ending a document provider's sign-in with the address its page went to, where the browser isn't on the host's computer");
const mcp = "A person's remote MCP servers and their sign-ins";
host("GET POST", "/api/mcp-connections", "A person's remote MCP servers, each kept with its sign-in by one of their own hosts, which calls it");
host("DELETE", "/api/mcp-connections/:connection", "Forgetting an MCP server and its sign-in, on the host that keeps it");
host("POST", "/api/mcp-connections/:connection/discover", "Asking an MCP server for its tools again, by the host that keeps it");
host("PUT", "/api/mcp-connections/:connection/read-only", "Which of an MCP server's tools only read, kept by the host that keeps it");
host("PUT", "/api/mcp-connections/:connection/own-sessions", "Whether a person's own sessions use an MCP server of theirs, in every workspace, kept by the host that keeps it", true);
host("POST", "/api/mcp-connections/:connection/sign-in", "Signing in to an MCP server with OAuth: the host that keeps it gives the address to open, and waits for that page to come back to it");
host("POST", "/api/mcp-connections/:connection/sign-in/finish", "Ending an OAuth sign-in with the address its page went to, where the browser isn't on the host's computer");
waits("later", "POST", "/api/mcp-servers/oauth/app/finish", mcp);
waits("later", "GET POST PUT PATCH", "/api/mcp-connections/*", mcp);
waits("later", "DELETE", "/api/mcp-connections/:connection/*", mcp);

logs("GET POST", `${W}/repositories`, "A workspace's repositories, each a setting in its log");
logs("DELETE", `${W}/repositories/:repository`, "A workspace's repositories, each a setting in its log");
logs("PUT", `${W}/repositories/:repository/lfs`, "Git LFS for one of a workspace's repositories, in its setting");
logs("PUT", `${W}/repositories/:repository/push-policy`, "Whether sessions may push to one of a workspace's repositories' default branch, in its setting, which the pushing host checks", true);
logs("GET PUT", `${W}/github-reach`, "Whether a member's own messages in their own sessions reach any GitHub repository their account can, beyond the workspace's: a setting in their log, off until they turn it on", true);
waits("later", "PUT", `${W}/repositories/:repository/:setting`, "Who pushes to a repository's default branch, and whose account reads it");
logs("GET POST", `${W}/sources`, "The documents members lend a workspace: offers in its log, each read through its lender's host with the account that host keeps");
logs("DELETE", `${W}/sources/:source`, "Taking a lent document back, by whoever lent it");
gone("PUT", `${W}/sources/:source/read-as`, "Whose account reads a workspace's source", "a document is read with the account of the member who lent it, on their host");
const servers = "A workspace's MCP servers";
logs("GET", `${W}/mcp-servers`, "The MCP servers members lend a workspace: offers in its log, each called through its lender's host");
logs("PUT DELETE", `${W}/mcp-servers/:connection`, "Lending an MCP server to a workspace, and taking it back: an offer in the workspace's log");
waits("later", "POST", `${W}/mcp-servers`, servers);
waits("later", "GET POST PATCH", `${W}/mcp-servers/*`, servers);
waits("later", "DELETE", `${W}/mcp-servers/:connection/*`, servers);
logs("GET PUT", `${W}/network-policy`, "A workspace's network policy, a setting in its log");
const database = "A workspace's database";
waits("later", "GET PUT DELETE", `${W}/database`, database);
waits("later", "POST", `${W}/database/import`, database);
waits("later", "PUT", `${W}/database/automatic-backups`, database);
waits("later", "PUT DELETE", `${W}/database/consent`, database);
waits("later", "GET", `${W}/build-caches`, "A workspace's build caches");
waits("later", "PUT DELETE", `${W}/build-caches/:cache`, "A workspace's build caches");
host("GET PUT", `${W}/memory`, "A workspace's memory: its instructions and what its sessions learned, kept in the workspace's database by the host that keeps it; where one of its repositories keeps it instead, the `GET` says where, and the `PUT` is refused");
host("POST", `${W}/memory/notes`, "Accepting or dismissing the notes agents proposed for a workspace's memory, on the host that keeps its database");
logs("GET PUT", `${W}/database-home`, "Which host keeps a workspace's database: the hosts its members offered, and the one an owner or admin chose, settings and offers in its log", true);
const schedules = "A workspace's schedules that belong to no session, kept in its database by the host that keeps it, which starts each run on the host the schedule names";
host("GET POST", `${W}/schedules`, schedules);
host("PATCH DELETE", `${W}/schedules/:schedule`, schedules);
host("POST", `${W}/schedules/:schedule/run`, schedules);
logs("GET", `${W}/auto-mode`, "Whether Auto chooses each message's model in a workspace: an extension of its log, which the session's host answers by choosing among its own models");
logs("GET PUT", `${W}/auto-mode/models`, "The models a member lets Auto choose for their own messages in a workspace, a setting in their log");
waits("later", "POST", `${W}/preset`, "A workspace's presets");
logs("GET", `${W}/export`, "A workspace's export, made on this device as one file: its members, roles, settings, offers and their answers and the history of its log, as this device keeps them, and the sessions its members' hosts list");

const hostSettings = "Other people who manage a host: a host answers for its settings to its own person's devices alone";
logs("PATCH", C, "Renaming or describing one of the person's hosts: settings in their log that name the device, shown instead of the name it was enrolled with, and say what it is for");
logs("PUT DELETE", `${W}/connectors/:host/description`, "An owner's or admin's word on what a workspace says a host is for: accepting its owner's description, replacing it, or neither, a setting in the workspace's log ([host descriptions](host-descriptions.md))", true);
host("PATCH", `${C}/config`, "A host's own settings, which the host keeps and changes for its own person's devices");
host("PATCH", `${C}/models`, "Which of its models a host offers, which it keeps and changes for its own person's devices");
waits("open", "PUT DELETE", `${C}/admins/:person`, hostSettings);
host("PUT DELETE", `${C}/host-grants/:workspace`, "Host commands, and sessions on the host, for the members a host's person grants them to: kept by the host and asked of it");
host("GET", `${C}/extensions`, "Which extensions one of the person's own hosts has, and which of its workspaces' it lacks or fetches on first use");
waits("later", "PATCH", `${C}/extensions`, "A host's settings for extensions, which a host of the mesh takes from its connector's flags");
host("POST", `${C}/extensions/requests`, "Installing or removing an extension on one of the person's own hosts, which the host does while it is asked");
host("GET", `${C}/directories`, "Browsing the directories of one of the person's own hosts");
host("GET POST", `${C}/former-sessions`, "The sessions the previous version, with a Pikibun server, left on one of the person's own hosts, and bringing theirs into a workspace", true);
host("GET", `${C}/agent-activity`, "What agents did on one of the person's own hosts in the last seven days outside the sandbox or across workspaces, from the host's ledger of what it allowed", true);

host("POST", `${S}/fork`, "A session started on the same host with another's conversation up to an entry");
host("POST", `${S}/media`, "Playing a video or a sound, or showing an image or a 3D model, from a session's files, or downloading any of them: read from its host in parts and kept on this device while it is shown, each message's copy kept for when that message is shown again");
host("POST", `${S}/migrate`, "Moving a session to another host: its host sets it aside for the other, which makes it again and tells the first, which archives its own");
host("GET", `${S}/migrations`, "A session's moves under way: none, since a move is one step");
gone("POST", `${S}/migrations/:migration/cancel`, "Cancelling a session's move", "a move is one step: nothing waits between the host that sets a session aside and the one that makes it again");
host("POST", `${S}/backup`, "A session's backup, made by its host and kept by a host of its owner's, in its own state or with the storage provider set on it");
host("GET", `${S}/backups`, "A session's backups, asked of its owner's hosts");
gone("GET", `${S}/backups/:backup/download`, "Downloading a session's backup", "a backup is a file its owner's host keeps, in its state or with the storage provider set on it (pikibun mesh storage)");
host("POST", `${S}/backups/:backup/restore`, "A session made again from a backup, on the host the first is on or another");
const room = "The messages of a workspace's room, kept by its host, each with how the threads of the agents it mentions go";
host("GET POST", `${W}/room/messages`, room, true);
host("GET PUT", `${W}/room/storage`, "How the host that keeps a workspace's room keeps it: how much, and whether the messages' text is encrypted there, which owners and admins choose", true);
host("PATCH DELETE", `${W}/room/messages/:message`, "Changing a message's text, and deleting it", true);
host("POST", `${W}/room/messages/:message/threads/:agent`, "Starting the thread of an agent a message mentions, by its author, where it didn't start: on the host the message names, or on another it then names", true);
host("GET", `${S}/reply`, "The start of a session's last reply, or all of it with full=1, and the replies it suggests, read from its view in brief", true);
host("GET", `${S}/export`, "A session's export, made by its host for whoever may read the session: its conversation, its record, its activity, and the messages and schedules it has");
host("GET", `${S}/connections`, "The sessions a session started and the messages between it and others, on its host");
host("GET POST", `${S}/schedules`, "A session's schedules, kept and run by its host");
host("PATCH DELETE", `${S}/schedules/:schedule`, "A session's schedules, kept and run by its host");
host("POST", `${S}/schedules/:schedule/run`, "A session's schedules, kept and run by its host");
host("GET", `${S}/pull-request`, "A pull request's files and commits, read in the app from the session's host, with the credential that pushed");
const shared = "A page for someone who is no member";
waits("open", "PUT", `${S}/audience-sharing`, shared);
host("GET PUT DELETE", `${S}/link`, "A session's read-only share link: a secret its host keeps beside the session's roles, which its owner makes and its owner or a manager turns off");
host("POST", `${S}/link/excerpts`, "A read-only share link of some of a session's messages, which its owner chose: a secret its host keeps beside the session's roles", true);
host("DELETE", `${S}/link/excerpts/:excerpt`, "Turning off a share link of some of a session's messages, by its owner or a manager", true);
host("GET", "/api/shared", "The session a share link opens, asked of its host with the link's secret: its title, its owner's name, whether it is archived, and how many messages a link of some of them shows");
host("GET", "/api/shared/view", "What a share link's reader sees: the session's shared conversation, or the messages a link of some of them names, as a viewer would, without side asks or who sent each message");
waits("open", "GET", "/api/shared/artifacts", shared);
host("GET", "/api/notifications/config", "A person's notification preferences and the browsers told of them, kept by their own hosts, with the Web Push key of the one that pushes to their browsers");
host("PUT", "/api/notifications/preferences", "Which events a person is told of, and whether sessions' titles show, kept by each of their own hosts");
host("POST", "/api/notifications/devices", "A browser's push subscription, kept by one of its person's own hosts, which sends it Web Push itself. The iPhone and iPad app is refused: nothing pushes to it");
host("DELETE", "/api/notifications/devices/:device", "Removing a browser's push subscription from the host that keeps it");
host("POST", "/api/notifications/test", "A test notification, pushed by the person's own hosts to their browsers");
host("POST", "/api/notifications/handled", "Which notifications this device took from a feed, told to the hosts that keep them");
host("GET", "/api/notifications/feed", "What the sessions a person owns or last sent a message to need of them, read from each host that runs them");

export const meshMap: readonly MeshMapRow[] = rows;

function matches(pattern: string, path: string): boolean {
  const wanted = pattern.split("/");
  const given = path.split("/");
  for (let index = 0; index < wanted.length; index++) {
    const part = wanted[index]!;
    if (part === "*") return given.length > index;
    const segment = given[index];
    if (segment === undefined || (part.startsWith(":") ? segment === "" : segment !== part)) return false;
  }
  return given.length === wanted.length;
}

export function findMeshRow(method: string, path: string): MeshMapRow | undefined {
  const at = path.search(/[?#]/);
  const plain = at < 0 ? path : path.slice(0, at);
  const named = meshMap.filter(row => row.method === method && matches(row.path, plain));
  return named.find(row => !row.path.includes(":") && !row.path.includes("*")) ?? named.find(row => !row.path.includes("*")) ?? named[0];
}

export function meshMapCounts(): Record<MeshFate, number> {
  const counts: Record<MeshFate, number> = { logs: 0, host: 0, device: 0, gone: 0, waits: 0 };
  for (const row of meshMap) counts[row.fate]++;
  return counts;
}

export function meshRefusal(row: MeshMapRow): string {
  if (row.fate === "gone") return `${row.what} went with the Pikibun server: ${row.instead ?? "nothing takes its place"}.`;
  return `${row.what}: not on the mesh yet (${meshSteps[row.step ?? "open"]}).`;
}
