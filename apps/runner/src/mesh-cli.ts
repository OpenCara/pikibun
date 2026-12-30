import { importedSettings, importKeepsOn } from "../../../packages/shared/src/mesh-import.js";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink } from "node:fs/promises";
import { homedir, hostname, networkInterfaces } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Json } from "../../../packages/shared/src/log-rules.js";
import { decodeMeshAddress, decodeMeshCode, decodeNetworkLink, encodeMeshAddress, type MeshAddress, type MeshModel, type MeshSessionSummary } from "../../../packages/shared/src/mesh.js";
import { ownersWords } from "../../../packages/shared/src/host-descriptions.js";
import { peerState, type PeerState } from "../../../packages/shared/src/mesh-peers.js";
import type { ConsoleJoinRequests } from "../../../packages/shared/src/mesh-console.js";
import { MeshEndpoint, MeshError, type MeshPath } from "../../../packages/shared/src/mesh-endpoint.js";
import { keySigner, signingKey } from "../../../packages/shared/src/mesh-keys.js";
import { OPERATION_ID } from "../../../packages/shared/src/mesh-log.js";
import { recoveryFile, type Announced, type AskedToJoin, type Restored } from "../../../packages/shared/src/mesh-logs.js";
import { ACCOUNT_FILE, accountCodeLink, AccountBackups, accountOrigin, accountSessionText, parseAccountSession, codeSignIn, githubSignInFinish, githubSignInStart, passwordSignIn, type AccountFetch, type AccountSession } from "../../../packages/shared/src/mesh-account.js";
import { FileKeep } from "./mesh/storage.js";
import { createInterface } from "node:readline/promises";
import { backupLimits, checkBackup, keepBackup, openBackup, sealBackup, type PersonBackup } from "../../../packages/shared/src/mesh-backup.js";
import { backupKeyId, HostBackups } from "./mesh/backups.js";
import { extensionOfferName, mcpPrefix, type OfferedExtension, offeredBundle, offeredCredential, offeredExtension, offeredHost, offeredMcp, offeredModelKey, offeredSource, type LentSource, type OfferedBundle } from "../../../packages/shared/src/mesh-offers.js";
import { documentKindNames, type DocumentKind, type SourceAccount } from "../../../packages/shared/src/sources.js";
import type { McpSummary } from "./mesh/mcp/store.js";
import { BundleRefused, type BundleKind } from "../../../packages/shared/src/mesh-bundles.js";
import { readBundleDirectory } from "./mesh/bundles.js";
import { servedFromBrowserOnly, servedHosts, trustedFromBrowserOnly, trustedHosts } from "../../../packages/shared/src/mesh-trust.js";
import { githubClaim, type GithubClaim } from "../../../packages/shared/src/mesh-claims.js";
import { CredentialRefused, HostCredentials } from "./mesh/credentials.js";
import { HostModelKeys, keyedModels, ModelKeyRefused, modelKeySummary } from "./mesh/model-keys.js";
import { modelKeyProviderName } from "../../../packages/shared/src/model-keys.js";
import { meshRepositoryRemote, workspaceNetwork, type MeshRepository } from "../../../packages/shared/src/mesh-workspace.js";
import { networkModes, type NetworkPolicy } from "../../../packages/shared/src/network.js";
import type { WorkspaceOffer } from "../../../packages/shared/src/workspace-log.js";
import { parseWorkspaceExport, WORKSPACE_EXPORT_FORMAT, workspaceExportLimits } from "../../../packages/shared/src/workspace-export.js";
import { copiedWorkspace, exportLimits, isWorkspaceExport } from "../../../packages/shared/src/mesh-exports.js";
import type { TemplateSummary } from "../../../packages/shared/src/mesh-templates.js";
import { defaultStateDir } from "./connect-setup.js";
import { writePrivate } from "./private-file.js";
import { importedFrom, importFile, ImportedMembers } from "./imported-members.js";
import { processAlive } from "./lock-file.js";
import type { Allowance, Allowed, HostEnvironment, Refused } from "./mesh/allowed.js";
import { askHost, runMeshCommand, type MeshCommand } from "./mesh/control.js";
import { deviceKey, savedDeviceKey } from "./mesh/device-key.js";
import { HostMesh, LOCAL_RELAYS_ENV, meshDirectory, meshLogStore, meshRelays, readMeshStatus } from "./mesh/host.js";
import { irohTransport, meshReporter } from "./mesh/iroh.js";
import { HostLogs } from "./mesh/logs.js";
import { discover } from "./mesh/nearby.js";
import { nearbyTarget, type NearbyHost } from "../../../packages/shared/src/mesh-nearby.js";
import { meshInterfaces, meshLink, meshLinkSentence, meshNetworkNames, meshNetworkOf, type MeshInterface } from "../../../packages/shared/src/mesh-network.js";
import type { Adoption, ServerMadeWorkspace } from "./mesh/sessions.js";
import { FORMER_AT_ONCE, type FormerBrought, type FormerSessions } from "../../../packages/shared/src/mesh-former.js";
import { KEYCHAIN_FILE, keychainNames, keychainOf, sealState, StateSeal, systemKeychain, unsealState } from "./mesh/sealed.js";
import { diskEncryption, diskWarning } from "./disk-encryption.js";
import { DEFAULT_WORKSPACE_RELAYS, localRelay, relayDescription, WORKSPACE_RELAYS_SETTING, workspaceRelaysOf, workspaceRelaysProblem, workspaceRelaysValue } from "../../../packages/shared/src/mesh-relays.js";
import { ConnectorSetupError } from "./protocol.js";

const HELP = `Usage: pikibun mesh <command> [options]

Every Pikibun host is a peer of one network, carried by iroh (https://www.iroh.computer).
In it you are your devices: each host has a key of its own, and a log that your devices
sign says which keys are yours. A workspace is a log too, which its members' devices sign
and every member's host keeps. Two peers talk directly where their networks allow, and
through a relay otherwise; a relay sees who talks to whom, never what.

This host:
  status                  Its device key, whose device it is and, while it runs, the
                          address other peers reach it at
  ping ADDRESS            Reach another host at the address its "pikibun mesh status"
                          shows, and say whether that went directly (and over which
                          network: the LAN, Tailscale, ZeroTier or the internet) or
                          through a relay
  sync                    Fetch what its peers have that it lacks, now
  token                   Show this host's token. A device that finds this host on the
                          same network (its LAN, a Tailscale or ZeroTier network)
                          connects with it: an app that is nobody's device yet becomes
                          one of yours, and one that is somebody's adds this host to
                          their devices. While the host runs, also a code that does the
                          same from anywhere. It works for a day: --new makes a new
                          one, --keep one that doesn't expire, --off turns it off
  discover                Look for hosts on this computer's networks: its LAN and
                          ZeroTier networks, the Tailscale peers "tailscale status"
                          lists, and each --at ADDRESS or name

You and your devices:
  devices                 Your devices, oldest first: an older one outranks a newer one
  name NAME               The name others see for you
  enrol                   Show a code that makes another host one of your devices. With
                          --browser, one that enrols a browser, for seven days
  join CODE               Use a code: from "enrol", this host becomes a device of the
                          person who showed it; from "invite", you join that workspace.
                          Given a network's link ("link"), ask to join that workspace,
                          and wait for an owner or admin to answer
  remove DEVICE           Remove a device of yours that was enrolled after this one, or
                          this one. With --recovery-code, any of them
  recovery                Show the recovery code this host saved when it made your
                          identity. With --forget, delete the saved copy
  claim github            Say which GitHub account is yours. This host publishes a
                          public gist that names your identity, with the token it
                          keeps for github.com, and signs the gist's name into your
                          log: the people you share a workspace with read it there,
                          and their hosts check the gist. --gist ID names a gist you
                          made yourself, holding the line this command prints. With
                          --remove, take the claim back
  recover PERSON ADDRESS  Make this host a device of PERSON with your recovery code, from
                          the log a host at ADDRESS keeps (any host of a workspace they
                          are in). The code is asked for unless given
  backup FILE             Write a backup of your identity to FILE, sealed with a
                          passphrase: your person's ID, your recovery code, your log,
                          and the logs of your workspaces with their members' own.
                          With --recovery-code where this host keeps no copy of it
  restore FILE            Make this host one of your devices from a backup, by the
                          recovery code in it, with no other device of yours needed;
                          it keeps the workspaces the backup holds

Your account (optional: an account service keeps your backup, sealed with a passphrase
it never sees):
  account                 The account this host is signed in to, and the backup it keeps
  account sign-in URL     Sign in to the account service at URL: with GitHub in a browser,
                          with --username NAME and its password, or, given a
                          pikibun://auth/code link made where you are signed in, by it
  account backup          Seal a backup, as "backup" does, and keep it in the account.
                          Where it keeps one already, --replace puts this one in its place;
                          where this host holds no backup key of another of your hosts,
                          it names them, and --leave-out-keys replaces it all the same
  account restore         Restore from the backup the account keeps, as "restore" does
  account forget          Delete the backup the account keeps
  account sign-out        Sign this host out; the backup stays

Workspaces:
  workspaces              The workspaces this host keeps
  create NAME             Found a workspace, with you as its first owner
  members WORKSPACE       Its members and their roles
  invite WORKSPACE        Show a code that lets one person join it, as --role
                          (member unless given). With --member WHO, as an owner of a
                          workspace imported from a Pikibun server: the code is for
                          WHO of that server's members, with the role they had there
                          unless --role is given, and whoever uses it is recorded as
                          who WHO became
  role WORKSPACE MEMBER ROLE
                          Give a member a role: owner, admin, collaborator, member or
                          viewer; "none" removes them. Nobody changes an equal or a senior
  leave WORKSPACE         Leave it
  rename WORKSPACE NAME   Give it another name
  hand-over WORKSPACE MEMBER
                          As its first owner, hand it to MEMBER: the workspace continues
                          as a new log that they found, in which you are --role (admin
                          unless given; "none" leaves). Naming yourself starts it again
                          as a shorter log
  follow WORKSPACE SUCCESSOR
                          Where a first owner named two logs a workspace continues as,
                          say which one this host follows
  import FILE             Found a workspace from the file a Pikibun server exported,
                          with you as its first owner, and list whom to invite. You
                          are recorded as who its owner there became, or as --as WHO
                          of its members ("none" for nobody). Given a workspace's
                          export from "pikibun mesh export", found a new workspace
                          with its settings and extensions, as a copy of it
  export WORKSPACE FILE   Write the workspace's export to FILE, as JSON: its members
                          and roles, its settings, what its members offer it and the
                          answers, the history of its log, and the sessions each of
                          its members' hosts lists. With --session ID, write that
                          session's export instead: its conversation, its record and
                          its activity, from this host, or from the member's host
                          --host names
  imported WORKSPACE      Who each member of the Pikibun server's workspace that
                          WORKSPACE was imported from became here
  imported WORKSPACE WHO MEMBER
                          As an owner, record that MEMBER is who WHO was there
                          ("none" takes that away)
  setting WORKSPACE KEY [JSON]
                          Show one of its settings, or set it ("null" takes it away).
                          Owners and admins set them; a key starting with "reserved."
                          is an owner's
  repositories WORKSPACE  The repositories its sessions clone
  repository WORKSPACE ADDRESS
                          As an owner or admin, add one by its HTTPS address. --ref
                          names the branch or tag sessions start from, --lfs has them
                          download its Git LFS files, and --provider says what the host
                          is where it isn't github.com, gitlab.com, bitbucket.org or
                          dev.azure.com: github-enterprise, gitlab, gitea or git. With
                          --remove, take it away, named by its address, its name or its ID
  network WORKSPACE [open|off|allowlist DOMAIN...]
                          What its sandboxed sessions reach beside its repositories:
                          any public host, nothing, or the domains listed (*.example.com
                          for subdomains) with the package registries unless
                          --no-registries. Without one, show it
  relays WORKSPACE [RELAY...]
                          The relays every device of its members uses, relay.pikibun.com
                          by default: as an owner or admin, name them by their
                          addresses, --none for none (iroh's public relays), or
                          --clear for the default again. Without one, show them.
                          --local names a relay on a local network, which only
                          devices with PIKIBUN_MESH_LOCAL_RELAYS=on use
  hosts WORKSPACE         Its members' hosts, and what each is for: the description its
                          sessions read, and one its owner wrote that waits for an answer
  describe-in WORKSPACE HOST [TEXT]
                          As an owner or admin, accept the description a host's owner
                          wrote, for the workspace's sessions to read, or give TEXT
                          instead. With --remove, take either back
  offers WORKSPACE        What its members offer it (hosts and credentials), and what its
                          owners and admins answered
  accept WORKSPACE OFFER  As an owner or admin, accept an offer, named by its ID, the
                          start of it, or its name where one member has it
  disable WORKSPACE OFFER Keep an offer, unused
  disallow WORKSPACE OFFER
                          Refuse an offer

Networks (each workspace is a network, named by its ID; the app manages them on each
workspace's page):
  peers WORKSPACE         Its members' devices, and which an owner or admin turned off
                          or deleted in it
  peer WORKSPACE DEVICE   As an owner or admin, turn one of its devices off in it with
                          --off, delete it from it with --delete, or turn it on or allow
                          it again with --on. Its hosts stop answering it there. Only
                          someone above the device's person does: an admin for a
                          collaborator's, a member's or a viewer's, an owner for an
                          admin's
  requests WORKSPACE      Who asked to join it by its link and waits, from its owners'
                          and admins' hosts. --open takes requests, --close stops them
  link WORKSPACE          The link to ask to join it with: pikibun mesh join LINK. It
                          isn't secret, and lets nobody in by itself
  admit WORKSPACE PERSON  Let someone who asked in, as --role (member unless given)
  refuse WORKSPACE PERSON Refuse someone who asked

Sessions:
  share WORKSPACE         Offer this host to the workspace, for its members to start
                          sessions on. It takes them once an owner or admin accepted
                          the offer, which this does as well where you are one. Until
                          then the host takes sessions from you alone
  unshare WORKSPACE       Withdraw that offer. The sessions they started stay
  describe [TEXT]         Say what this host is for, in at most 500 characters. Members of
                          your workspaces see it, and a workspace's sessions read it once
                          an owner or admin there accepts it, or at once where you are
                          one. With --remove, take it away. Without TEXT, show it
  sessions WORKSPACE      The sessions this host keeps for it, while the host runs. With
                          --host, the ones a member's host keeps, asked over the network
  allowed                 What this host allowed that its logs, as merged since, refuse:
                          a removal takes effect here only once it arrives. With --forget,
                          empty the list. With --all, first everything it allowed in the
                          last seven days, most recent first: each request, and what
                          agents did outside the sandbox or in another workspace, with
                          the session that asked
  adopt                   The sessions on this host that a Pikibun server made, by
                          that server's workspace
  adopt WORKSPACE         This host's sessions that a Pikibun server made for the
                          workspace WORKSPACE was imported from, and whom each would
                          be given to: the person its owner there became. With --give,
                          while the host runs, give them: they are sessions of
                          WORKSPACE from then on, and that Pikibun server opens them
                          no more. The others stay as they are, to give later
  bring                   The sessions the previous version, with a Pikibun server,
                          left on this host, and which of them are yours to bring:
                          the ones you owned there, as this host's person
  bring WORKSPACE SESSION...
                          While the host runs, bring those sessions, by their ID or
                          the start of it, into WORKSPACE as yours, wherever their
                          workspace was. With --all, every one that can be brought.
                          Members' sessions stay, for adopt to give

Credentials:
  credentials             The credentials this host keeps for its person, without
                          their secrets
  credential HOST         Keep a token for a Git host, such as github.com, read from
                          standard input or from --token-file. This host uses it for
                          that host's repositories in the sessions it runs for you:
                          to clone, to push a session's branch, and for the forge's
                          API. --account names it; --username is the user name Git
                          signs in with where the token needs one; --repository
                          limits it to owner/name, or owner/* (give it several
                          times); --provider says what the host is where it isn't
                          one of the four known forges
  credential ID --remove  Forget one, and withdraw it from the workspaces it was lent to
  trust [HOST]            Trust one of your hosts, this one unless named, with your
                          credentials: the hosts you trust pass them to each other, so
                          a token kept by one is kept by all of them. With --untrust,
                          stop: a host you no longer trust forgets the ones another
                          gave it, the next time it hears of the change
  trusted                 The hosts you trust with your credentials, and apart those
                          only a browser trusted, which count for nothing until
                          confirmed with trust HOST or from the app
  serve HOST              Let the credentials your hosts keep serve your own sessions
                          on HOST, another member's host, named by its device key or
                          the start of it: when your session there clones, pushes or
                          asks a forge, that host asks one of yours, which does it.
                          The tokens stay on your hosts. With --stop, no longer
  served                  The hosts your credentials serve your sessions on, and apart
                          those only a browser named, which count for nothing until
                          confirmed with serve HOST or from the app
  lend WORKSPACE CREDENTIAL
                          Offer a credential this host keeps to a workspace: once an
                          owner or admin accepts, which this does as well where you
                          are one, this host uses it in the sessions it runs for the
                          workspace's other members too, to clone and to push their
                          sessions' branches. With --read-only, to clone only. The
                          token stays on this host. With --withdraw, take the offer
                          back. CREDENTIAL is its ID, the start of it, or its host

Model keys:
  model-keys              Your keys for model providers this host keeps, without the keys
  model-key PROVIDER      Keep a key for a model provider (anthropic, openai, google,
                          openrouter, ...), read from standard input or from --key-file:
                          an API key, or a Claude subscription's token from "claude
                          setup-token". This host and the hosts you trust run your own
                          sessions on its models, beside Pi's. --name names it; --model
                          limits it to a model's ID, or a beginning and * (give it
                          several times)
  model-key ID --remove   Forget one, on the hosts you trust too, and withdraw it from the
                          workspaces it was lent to
  model-key lend WORKSPACE KEY
                          Offer a key to a workspace: once an owner or admin accepts,
                          which this does as well where you are one, the hosts that keep
                          it run the workspace's other members' sessions on its models
                          too. The key stays on your hosts. A subscription isn't lent.
                          With --withdraw, take the offer back. KEY is its ID or the
                          start of it

MCP servers:
  mcp                     The remote MCP servers this host keeps for you, without what it
                          signs in to them with
  mcp add NAME URL        Keep one, by its https:// address. It signs in with a token
                          read from standard input or from --token-file (sent as
                          Authorization: Bearer), with --header NAME and its value read
                          the same way, with --oauth on the MCP server's own page ("mcp
                          sign-in"), or not at all with --no-sign-in
  mcp sign-in NAME        Sign in with OAuth, while this host runs: shows an address to
                          open, and waits ten minutes for that page to come back to this
                          computer. Where the browser is on another computer, the
                          page it ends on doesn't load: give its whole address with
                          --address
  mcp tools NAME          Ask it for its tools again, and list them. --reads TOOL
                          (several times) says which of them only read, so that
                          Read-only messages run them
  mcp use NAME            Use it in your own sessions, in every workspace and on each of
                          your hosts, without lending it to anyone: only messages you
                          send and your own sessions' schedules run its tools. With
                          --off, stop
  mcp lend WORKSPACE NAME Offer it to a workspace: once an owner or admin accepts, which
                          this does as well where you are one, its sessions have the
                          server's tools, each called through this host. The sign-in
                          stays here. With --withdraw, take the offer back
  mcp remove NAME         Forget one, and withdraw it from the workspaces it was lent to

Documents:
  sources                 The document accounts this host keeps for you
  source notion           Keep a Notion integration, by its secret read from standard
                          input or from --token-file
  source google-drive     Keep a Google Cloud service account, by its JSON key, read the
                          same way
  source feishu APP_ID    Keep a Feishu custom app, by its App ID and its App Secret,
                          read the same way. --lark for a Lark app
  source PROVIDER --remove
                          Forget that account, and withdraw what it reads from the
                          workspaces it was lent to
  source lend WORKSPACE PROVIDER LINK
                          Offer a workspace a page, folder or document that account
                          reads: once an owner or admin accepts, which this does as well
                          where you are one, its sessions read it with source_read,
                          through this host. The account stays here. With --withdraw,
                          take it back, by its link, its title or its ID

Extensions:
  extensions WORKSPACE    The extensions its members offer it, and what its owners and
                          admins answered
  extension WORKSPACE SOURCE
                          Offer an extension to a workspace, which this accepts as
                          well where you are an owner or admin: npm:<package>@<version>,
                          git:<https URL>@<commit>, or one of Pikibun's own
                          (piki:<name>). --set name=value gives it a setting (several
                          times), and --integrity is the digest npm publishes for
                          that version, which lets sandboxed hosts fetch it
                          themselves. With --withdraw, take
                          the offer back. "accept", "disable" and "disallow" answer
                          another member's
  skills WORKSPACE        The skills and plugins its members offer it, and what its
                          owners and admins answered
  skill WORKSPACE FOLDER  Offer a skill to a workspace, which this accepts as well
                          where you are an owner or admin: a folder with a SKILL.md
                          that starts with its name and its description. Its files
                          go from host to host beside the workspace's log, and each
                          host gives them to the workspace's sessions. With
                          --withdraw, take the offer back, by the skill's name
  plugin WORKSPACE FOLDER Offer a plugin likewise: a folder of several skills, each
                          at skills/<name>/SKILL.md. --name names it where the
                          folder's own name won't do
  library                 Your own library of skills and plugins, which your hosts
                          pass between them and give every session of yours, in
                          every workspace
  library add FOLDER      Add a skill to it, a folder with a SKILL.md, or with
                          --plugin a folder of several (--name names it). One of
                          the same name is replaced
  library remove NAME     Take a skill or a plugin out of it, by its name or ID
  templates               Your workspace templates: a workspace's settings and
                          extensions, which your hosts pass between them
  template save WORKSPACE NAME
                          Save a workspace's settings and extensions as a
                          template, in place of one of the same name
  template use TEMPLATE NAME
                          Found a new workspace as a copy of a template, by its
                          name or ID. Later changes to either leave the other
  template remove TEMPLATE
                          Remove a template, by its name or ID

Backups:
  backups                 The backups this host keeps of your sessions. A session is
                          backed up, moved to another host and restored from the app
  backups bring           List here the backups your other hosts saved in the folder
                          or the S3 bucket set on this one, whose keys came with the
                          backup of you this host was restored from
  storage                 Where this host saves the backups it keeps
  storage folder PATH     Save them in a folder, named by its absolute path
  storage s3 BUCKET       Save them in an S3 bucket, with --access-key and the secret
                          key read from standard input or from --token-file.
                          --region names its region (us-east-1 unless given),
                          --endpoint the address of a provider that isn't AWS, and
                          --prefix a folder inside the bucket
  storage host            Save them in this host's own state again

This host's own settings:
  host                    This host's own settings: how long its commands may run,
                          its browser and tunnels, its repository cache, the
                          extensions every session on it runs, and which of its
                          models it offers
  host NAME VALUE         Change one of them: the value is JSON (true, 600,
                          "owner", {"mode":"off"}). Sessions pick it up within a
                          minute; the repository cache changes at its next start.
                          null makes one your profile sets follow it again
  keychain                Whether this host's secrets are sealed with a key the
                          operating system keeps (the macOS keychain, Windows' data
                          protection, or the desktop's Secret Service), and whether
                          its disk is encrypted
  keychain on|off         While the host is stopped, seal its secrets (its device key,
                          tokens, sign-ins, recovery code and backup key) with such a
                          key, or open them again. Sealed, the host starts only where
                          that keychain gives the key to the user it runs as
  model PROVIDER/MODEL on|off
                          Offer one of this host's models, or stop offering it
  host-commands WORKSPACE [MEMBER]
                          Let the members of a workspace this host is shared with,
                          or one of them, run host commands in their own sessions
                          and messages: commands that run on this computer as its
                          user, outside the sandbox. With --sessions, they may also
                          start sessions directly on it. With --days N, for that
                          long. With --remove, take it back

A workspace, member or device is named by its ID, the start of it, or its name.

Options:
  --state-dir PATH        The host's private state (default ~/.local/share/pikibun/connector)
  --bind ADDRESS          The address and port it listens on where this command opens
                          the endpoint itself (default: any)
  --role ROLE             With invite: admin, collaborator, member or viewer. With
                          hand-over: what you are in the workspace after
  --member WHO            With invite: a member of the Pikibun server's workspace, by
                          their ID, login or name there
  --as WHO                With import: who you were there, likewise
  --give                  With adopt: give the sessions that can be given
  --all                   With bring: every session that can be brought. With allowed:
                          everything this host allowed in the last seven days too
  --session ID            With export: the session to export
  --recovery-code -       With remove, recover and backup: ask for your recovery code, or
                          read it from standard input where that isn't a terminal. A
                          code given here instead of - still works, with a warning: it
                          shows in the list of processes and the shell's history
  --recovery-code-file PATH
                          The same, from a file that holds the recovery code
  --passphrase-file PATH  With backup and restore, and theirs under account: a file
                          that holds the passphrase.
                          Without it, the passphrase is asked for, or read from
                          standard input where that isn't a terminal
  --forget                With recovery: delete the saved copy. With allowed: empty the list
  --browser               With enrol: the code enrols a browser, and nothing else
  --host DEVICE           With sessions, and export --session: the device key, or its
                          start, of a member's host
  --count N               With ping: how many times to ask, a second apart (default 4)
  --timeout SECONDS       With ping: how long to wait for each answer (default 10).
                          With discover: for each address asked (default 1)
  --new, --keep, --off    With token: make a new one, make one that doesn't expire, or
                          turn it off
  --off, --delete, --on   With peer: turn the device off, delete it, or turn it on
  --open, --close         With requests: take requests to join, or stop
  --at ADDRESS            With discover: also ask this address or name, such as a
                          Tailscale or ZeroTier one (repeatable)
  --no-tailscale          With discover: don't ask "tailscale status" for peers
  --help                  Show this help

A code works once, for 15 minutes, and only while the host that showed it is running:
where no host runs, "enrol" and "invite" wait for it to be used.

A host uses the relays its workspaces name ("relays" above), relay.pikibun.com unless
a workspace's owners and admins chose others, and iroh's public relays where they named
none or relay.pikibun.com doesn't answer.
`;

const WAIT_FOR_CODE_MS = 15 * 60_000;
type Write = (text: string) => void;
const warnStderr = (line: string): void => { process.stderr.write(`${line}\n`); };

const hostEnvironmentText: Record<HostEnvironment, string> = {
  asked: "directly on this host, outside the sandbox (host_environment)",
  inherited: "directly on this host, outside the sandbox (beside its parent there)",
  unsandboxed: "on this host, which runs every session without a sandbox",
};

function ledgerText(item: Allowed & { count: number; first: string; last: string }): string {
  const what = item.action.startsWith("act:") ? `acting in it (${item.action.slice(4)})`
    : item.action.startsWith("reached:") ? `an agent's ${item.action.slice(8)} in workspace ${item.workspace}` : item.action;
  const asker = item.fromSession ? `session ${item.fromSession}${item.fromTitle ? ` (${JSON.stringify(item.fromTitle)})` : ""}` : "a session";
  const marks = [
    ...(item.hostEnvironment ? [hostEnvironmentText[item.hostEnvironment]] : []),
    ...(item.fromWorkspace ? [`asked from ${asker} of workspace ${item.fromWorkspace}`] : item.fromSession ? [`asked from ${asker}`] : []),
  ];
  return `${item.person}${item.device ? `, from device ${item.device}` : ""}\n    ${what}${item.session ? ` in session ${item.session}` : ""}${marks.map(mark => `, ${mark}`).join("")}: `
    + `${item.count} time${item.count === 1 ? "" : "s"}, from ${item.first} until ${item.last}`;
}

export function allowedLine(item: Refused): string {
  const why = item.reason === "device" ? "that device was removed from its person's devices" : item.reason === "member" ? "they are no longer a member of the workspace"
    : item.reason === "owner-left" ? "the session's owner is no longer a member of the workspace" : "their role no longer allows it";
  const change = item.change ? `\n    refused by ${item.change.id}, which ${item.change.actor ?? `device ${item.change.device}`} signed, saying ${item.change.at}; this host learned of it ${item.noticed}`
    : `\n    this host learned of it ${item.noticed}`;
  return `${ledgerText(item)}\n    now ${why}${change}\n`;
}

export function keptLine(item: Allowance): string {
  return `${ledgerText(item)}${item.grant ? `, with their session role ${item.grant}` : ""}\n`;
}

export function reachedLine(index: number, milliseconds: number, path: MeshPath, interfaces: readonly MeshInterface[] = []): string {
  return `  ${index}: answered in ${milliseconds} ms, ${meshLinkSentence(meshLink(path, interfaces))}`;
}

export async function appHostFolders(home: string = homedir()): Promise<string[]> {
  const parent = join(home, ".local", "share", "pikibun", "hosts");
  let names: string[];
  try { names = await readdir(parent); } catch { return []; }
  const found: string[] = [];
  for (const name of names.sort()) {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) continue;
    try { if ((await stat(join(parent, name, "mesh", "person.json"))).isFile()) found.push(join(parent, name)); } catch { }
  }
  return found;
}

export function appHostsNote(directory: string, folders: readonly string[], home: string = homedir()): string {
  const others = folders.filter(folder => resolve(folder) !== resolve(directory));
  if (!others.length) return "";
  const shown = (folder: string) => {
    const inside = relative(home, folder);
    return inside && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside) ? `~/${inside.split(sep).join("/")}` : folder;
  };
  return `This is the host in ${shown(directory)}. The Pikibun app runs ${others.length === 1 ? "a host" : "hosts"} of this computer from ${others.length === 1 ? "a folder" : "folders"} of ${others.length === 1 ? "its" : "their"} own, which ${others.length === 1 ? "doesn't" : "don't"} read this one. `
    + `To give ${others.length === 1 ? "it" : "one of them"} the credential, run the command again with ${others.map(folder => `--state-dir ${shown(folder)}`).join(" or ")}.\n`;
}

export function stateDirectory(given: string | undefined): string {
  if (given === undefined) return defaultStateDir();
  return resolve(given.startsWith("~/") ? join(homedir(), given.slice(2)) : given);
}

export async function runningHost(directory: string) {
  const [running, key] = [await readMeshStatus(directory), await savedDeviceKey(directory).catch(() => undefined)];
  return running && key && running.address.device === key.publicKey && processAlive(running.pid) ? running : undefined;
}

async function reader(directory: string): Promise<{ logs: HostLogs; person: string } | undefined> {
  const key = await savedDeviceKey(directory);
  if (!key) return undefined;
  const logs = new HostLogs(meshDirectory(directory), meshLogStore(directory), keySigner(key.publicKey, await signingKey(key.secret)), undefined);
  const person = await logs.savedPerson();
  return person ? { logs, person } : undefined;
}

const NOT_STARTED = "This host is nobody's device yet. It makes you an identity when it first starts (\"pikibun connect\", or the app's host) or founds a workspace (\"pikibun mesh create\"), and joins one you have with \"pikibun mesh join\".";

async function status(directory: string, write: Write): Promise<void> {
  let key;
  try { key = await savedDeviceKey(directory); }
  catch (error) { throw new ConnectorSetupError(`This host's device key in ${directory} can't be used: ${error instanceof Error ? error.message : String(error)}.`); }
  if (!key) {
    write(`This host has no device key yet in ${directory}: it is made when the host first starts ("pikibun connect", or the app's host).\n`);
    return;
  }
  write(`Device ${key.publicKey}\nKept in ${directory} since ${key.createdAt}\n`);
  const mine = await reader(directory);
  if (mine) {
    const { state } = await mine.logs.me();
    const place = state.devices.findIndex(device => device.key === key.publicKey);
    const name = state.settings.name;
    write(`One of the devices of ${typeof name === "string" ? `${name}, ` : ""}person ${mine.person}\n`);
    write(place < 0 ? "  which no longer lists it: it was removed\n" : `  device ${place + 1} of ${state.devices.length}, oldest first\n`);
  } else write("It is nobody's device yet.\n");
  const address = await runningHost(directory);
  if (!address) {
    write("The host isn't running, so it has no address now.\n");
    return;
  }
  write(`Address ${encodeMeshAddress(address.address)}\n`);
  write(address.address.relay ? `  through the relay ${address.address.relay}\n` : "  through no relay: only peers that reach one of the addresses below find it\n");
  if (address.address.direct?.length) write(`  directly at ${address.address.direct.join(", ")}\n`);
  if (address.local?.length) write(`  and, for apps on this computer alone, at ${address.local.join(", ")}\n`);
  write(`Running as process ${address.pid}; its address was last recorded on ${address.updatedAt}\n`);
}

function whole(value: string | undefined, fallback: number, name: string, maximum: number): number {
  const number = value === undefined ? fallback : /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (number < 1 || number > maximum) throw new ConnectorSetupError(`--${name} is a number from 1 to ${maximum}.`);
  return number;
}

async function ping(target: MeshAddress, count: number, timeoutMs: number, write: Write): Promise<void> {
  if (!target.relay && !target.direct?.length) throw new ConnectorSetupError("That address names a device but neither a relay nor an address of its own, so there is nowhere to reach it.");
  const mesh = await MeshEndpoint.open({ transport: irohTransport(), secret: randomBytes(32), relays: target.relay ? [target.relay] : "none", report: meshReporter() });
  try {
    write(`Reaching device ${target.device}${target.relay ? ` through ${target.relay}` : ""}\n`);
    let reached = 0;
    let last = "";
    for (let index = 1; index <= count; index++) {
      if (index > 1) await delay(1000);
      try {
        const answer = await mesh.ping(target, { timeoutMs });
        reached++;
        write(`${reachedLine(index, answer.milliseconds, answer.path, meshInterfaces(networkInterfaces()))}\n`);
      } catch (error) {
        last = error instanceof MeshError ? error.message : "The peer couldn't be reached";
        write(`  ${index}: ${last}\n`);
      }
    }
    if (!reached) throw new ConnectorSetupError(`The host didn't answer: ${last}. Check that it is running ("pikibun mesh status" there) and that its address is the current one.`);
    write(`Answered ${reached} of ${count}.\n`);
  } finally {
    await mesh.close();
  }
}

interface Context {
  directory: string;
  relays: readonly string[] | undefined;
  bind: string | undefined;
  write: Write;
  waitMs: number;
}

async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error instanceof MeshError) throw new ConnectorSetupError(`${error.message}.`.replace(/\.\.$/, "."));
    throw error;
  }
}

async function act<T>(context: Context, command: MeshCommand, network: "none" | "dial" | "listen"): Promise<T> {
  try {
    if (await runningHost(context.directory)) return await askHost(meshDirectory(context.directory), command) as T;
    if (network === "none") {
      const key = await deviceKey(context.directory);
      const logs = new HostLogs(meshDirectory(context.directory), meshLogStore(context.directory), keySigner(key.publicKey, await signingKey(key.secret)), undefined);
      await logs.person();
      return await runMeshCommand(logs, command) as T;
    }
    const mesh = await HostMesh.start(context.directory, { relays: meshRelays(context.relays, undefined, warnStderr), ...(context.bind ? { bind: context.bind } : {}), background: false });
    try {
      const value = await runMeshCommand(mesh.logs, command, mesh.sessions) as T;
      const code = (value as { code?: unknown } | null)?.code;
      if (network === "listen" && typeof code === "string") {
        context.write(`${code}\n\nNo host is running here, so this command answers for it: leave it open until the code is used (15 minutes at most).\n`);
        const secret = decodeMeshCode(code)!.secret;
        const deadline = Date.now() + context.waitMs;
        while (Date.now() < deadline && await mesh.logs.offered(secret)) await delay(250);
        const used = !await mesh.logs.offered(secret);
        if (used) await delay(Math.min(3000, context.waitMs));
        context.write(used ? "The code was used.\n" : "Nobody used the code.\n");
        return { ...(value as object), shown: true } as T;
      }
      return value;
    } finally {
      await mesh.close();
    }
  } catch (error) {
    if (error instanceof MeshError) throw new ConnectorSetupError(`${error.message}.`.replace(/\.\.$/, "."));
    throw error;
  }
}

function match<T>(items: readonly T[], text: string, keys: (item: T) => readonly (string | undefined)[], what: string): T {
  const exact = items.filter(item => keys(item).includes(text));
  const found = exact.length ? exact : text.length >= 4 ? items.filter(item => keys(item)[0]?.startsWith(text)) : [];
  if (found.length === 1) return found[0]!;
  throw new ConnectorSetupError(found.length ? `More than one ${what} matches "${text}": give more of its ID.` : `No ${what} matches "${text}".`);
}

async function mine(context: Context): Promise<{ logs: HostLogs; person: string }> {
  const found = await reader(context.directory);
  if (!found) throw new ConnectorSetupError(NOT_STARTED);
  return found;
}

async function workspaceOf(context: Context, text: string): Promise<{ logs: HostLogs; person: string; workspace: string }> {
  const found = await mine(context);
  const all = await found.logs.workspaces();
  const workspace = match(all.some(item => item.id === text) ? all : all.filter(item => !item.continued), text, item => [item.id, item.name], "workspace").id;
  return { ...found, workspace };
}

interface Former { id: string; name?: string; login?: string }

const formerLabel = (member: Former): string => `${member.name ?? member.id}${member.login ? ` (${member.login})` : ""}`;

async function formerMember(context: Context, logs: HostLogs, workspace: string, who: string): Promise<Former> {
  const { source } = await refusing(() => importedFrom(logs, workspace));
  const file = await importFile(logs, workspace, source);
  if (file) return match(file.members, who, item => [item.id, item.login, item.name], "member of that Pikibun server's workspace");
  context.write(`This host doesn't keep the file that workspace was imported from, so "${who}" is taken as the member's exact ID on that Pikibun server.\n`);
  return { id: who };
}

const counted = (count: number, what: string): string => `${count} ${what}${count === 1 ? "" : "s"}`;

interface ExportSummary {
  kind: "session" | "workspace";
  file: string;
  bytes: number;
  title?: string;
  entries?: number;
  left?: number;
  name?: string;
  members?: number;
  operations?: number;
  hosts?: number;
  listed?: number;
  sessions?: number;
}

export function tokenText(token: string | null, code: string | undefined, change?: "new" | "off", expiresAt?: string): string {
  if (token === null) {
    return "This host's token is off: nobody connects to it with one. Devices on its networks still find it (\"pikibun connect --no-discovery\" stops that).\n"
      + "\"pikibun mesh token --new\" makes a new one.\n";
  }
  const lasts = expiresAt ? `It enrols one device, until ${expiresAt}; then "pikibun mesh token" makes another. `
    : "It doesn't expire and enrols as many devices as it is given to (--keep): \"pikibun mesh token --new\" makes one that works once, for 15 minutes. ";
  return `${token}\n\n${change === "new" ? "This is a new token: the one before it no longer works. " : ""}${lasts}`
    + "An app that finds this host on its network (on the same LAN, Tailscale or ZeroTier network) connects with it: under Hosts on this network, on its first screen\n"
    + "or in Machines. An app that is nobody's device yet becomes one of yours; one that is somebody's adds this host to their devices, if this host\n"
    + "has no other device and shares no workspace with anyone, and this host then drops its token. Until it is used or ends, or\n"
    + "\"pikibun mesh token --new\" or --off, keep it as you would a password. For an app that is yours already, a code from\n"
    + "it run here with \"pikibun mesh join\" does the same and leaves nothing behind.\n"
    + (code ? `\nFrom anywhere this host is reached, through its relay too, this code does the same as the token:\n${code}\n` : "\nWhile the host runs, this command also shows a code that does the same from anywhere, through its relay.\n");
}

export function discoveredText(found: readonly NearbyHost[], own: ReadonlySet<string>, interfaces: readonly MeshInterface[] = []): string {
  if (!found.length) {
    return "No host answered. A host answers where it runs (\"pikibun connect\", or the app's host) without --no-discovery, on TCP port 47474 to 47477:\n"
      + "a firewall between the two computers may hold that back. Name a host with --at to ask it directly.\n";
  }
  return found.map(host => {
    const where = host.address.relay ? `, and through ${host.address.relay}` : "";
    const whose = own.has(host.device) ? "one of your devices" : host.token ? "takes its token" : "its token is off";
    const network = meshNetworkOf(host.at, interfaces);
    return `${host.name}: ${whose}\n  device ${host.device}\n  found at ${host.at}${network ? ` (${meshNetworkNames[network]})` : ""}${where}\n`;
  }).join("");
}

export function adoptionText(adoption: Adoption): string {
  const { sessions } = adoption;
  const lines = [`${adoption.name} (${adoption.workspace}) was imported from ${adoption.source.server}, where it was workspace ${adoption.source.workspace},`,
    `by ${adoption.importer.name ? `${adoption.importer.name}, ` : ""}person ${adoption.importer.person}. Its owners say who became whom.`,
    `This host keeps ${counted(sessions.length, "session")} that Pikibun server made for it${sessions.length ? ":" : "."}`];
  for (const item of sessions) {
    const who = `${item.name ? `${item.name}, ` : ""}person ${item.person}`;
    lines.push(`  ${item.title}`, `    ${item.session}, started ${item.createdAt}, owned there by ${item.member}`,
      `    ${item.outcome === "given" ? `given to ${who}` : item.outcome === "gives" ? `would be given to ${who}` : `stays: ${item.reason}`}`);
  }
  const [given, gives, stays] = ["given", "gives", "stays"].map(outcome => sessions.filter(item => item.outcome === outcome).length) as [number, number, number];
  if (!sessions.length) return `${lines.join("\n")}\n`;
  if (adoption.given) {
    lines.push(`Gave ${counted(given, "session")} to the people their owners became. ${stays + gives ? `${stays + gives} stay${stays + gives === 1 ? "s" : ""} as that Pikibun server left ${stays + gives === 1 ? "it" : "them"}, to give once that changes.` : "None is left."}`);
  } else {
    lines.push(`${gives} would be given and ${stays} stay${stays === 1 ? "s" : ""} as ${stays === 1 ? "it is" : "they are"}.`);
    if (gives) {
      lines.push(`"pikibun mesh adopt ${adoption.workspace.slice(0, 8)} --give" gives them, while the host runs. A session that was given is one of this workspace's:`,
        "its members reach it over Pikibun's network as far as their roles allow, and that Pikibun server opens it no more.");
    }
  }
  if (sessions.some(item => item.outcome === "stays" && item.person === undefined)) lines.push(`"pikibun mesh imported ${adoption.workspace.slice(0, 8)}" lists who became whom.`);
  return `${lines.join("\n")}\n`;
}

export function formerText(former: FormerSessions): string {
  const { sessions } = former;
  const total = sessions.length + former.more;
  const lines = [`The previous version, with a Pikibun server, left ${counted(total, "session")} on this host, in ${former.directory}${total ? ":" : "."}`];
  for (const item of sessions) {
    lines.push(`  ${item.title}`, `    ${item.session}, started ${item.createdAt}, in that server's workspace ${item.workspace}, owned there by ${item.member}`,
      `    ${item.outcome === "stays" ? `stays: ${item.reason ?? "it can't be brought"}` : "yours to bring"}`);
  }
  if (former.more) lines.push(`  and ${counted(former.more, "older one")}, listed once these are brought`);
  const brings = sessions.filter(item => item.outcome === "brings").length;
  if (brings) {
    lines.push(`${counted(brings, "session")} can be brought. "pikibun mesh bring WORKSPACE SESSION..." brings them into one of your workspaces, as yours, while the host runs; --all brings every one.`,
      "A session brought is that workspace's: its members reach it over Pikibun's network as far as their roles allow.");
  } else if (total) lines.push("None of them can be brought now.");
  return `${lines.join("\n")}\n`;
}

export function broughtText(brought: FormerBrought): string {
  const lines = [];
  for (const item of brought.sessions) {
    lines.push(`  ${item.title}`, `    ${item.session}`, `    ${item.outcome === "brought" ? "brought" : `stays: ${item.reason ?? "it can't be brought"}`}`);
  }
  const count = brought.sessions.filter(item => item.outcome === "brought").length;
  lines.push(`Brought ${counted(count, "session")} into ${brought.name} (${brought.workspace}), as yours.${count < brought.sessions.length ? ` ${brought.sessions.length - count} stay${brought.sessions.length - count === 1 ? "s" : ""} as the previous version left ${brought.sessions.length - count === 1 ? "it" : "them"}.` : ""}`);
  return `${lines.join("\n")}\n`;
}

const ASK_AGAIN_MS = 5_000;

async function askToJoin(context: Context, link: string): Promise<void> {
  const deadline = Date.now() + context.waitMs;
  let told = false;
  for (;;) {
    const asked = await act<AskedToJoin>(context, { type: "join-ask", link }, "dial");
    if (asked.state === "admitted") {
      context.write(`You joined workspace ${asked.workspace} as ${asked.role}.\n`);
      return;
    }
    if (asked.state === "refused") throw new ConnectorSetupError("An owner or admin of that workspace refused your request to join it.");
    if (!told) {
      context.write(`Asked to join workspace ${asked.workspace}. Waiting for an owner or admin to answer: leave this running, or run the same command again later (a request waits seven days).\n`);
      told = true;
    }
    if (Date.now() + ASK_AGAIN_MS > deadline) {
      context.write("Nobody answered yet. Run the same command again later to learn the answer.\n");
      return;
    }
    await delay(ASK_AGAIN_MS);
  }
}

async function networkDevices(logs: HostLogs, workspace: string): Promise<{ key: string; name: string; kind: string; person: string; personName?: string; state?: PeerState }[]> {
  const state = await logs.store.workspace(workspace);
  const found: { key: string; name: string; kind: string; person: string; personName?: string; state?: PeerState }[] = [];
  for (const member of await logs.members(workspace)) {
    for (const device of (await logs.store.user(member.person))?.devices ?? []) {
      const turned = peerState(state, member.person, device.key);
      found.push({ key: device.key, name: device.name, kind: device.kind, person: member.person, ...(member.name ? { personName: member.name } : {}), ...(turned ? { state: turned } : {}) });
    }
  }
  return found;
}

async function peers(context: Context, named: string): Promise<void> {
  const { logs, workspace } = await workspaceOf(context, named);
  for (const device of await networkDevices(logs, workspace)) {
    context.write(`${device.name} (${device.kind}), ${device.personName ?? device.person}${device.state === "inactive" ? ": turned off here" : device.state === "deleted" ? ": deleted from here" : ""}\n  ${device.key}\n`);
  }
}

function reached(announced: Announced | null | undefined): string {
  if (!announced || !announced.peers) return "No other host is known to tell yet: they learn of it when they next sync.";
  return `Told ${announced.reached} of ${announced.peers} other hosts now; the rest learn of it when they next sync.`;
}

async function devices(context: Context): Promise<void> {
  const { logs, person } = await mine(context);
  const { state } = await logs.me();
  const name = state.settings.name;
  context.write(`${typeof name === "string" ? `${name}, ` : ""}person ${person}\n`);
  state.devices.forEach((device, index) => {
    const where = device.address?.relay ? `through ${device.address.relay}` : device.address?.direct?.length ? `at ${device.address.direct.join(", ")}` : "no address yet";
    context.write(`  ${index + 1}. ${device.name} (${device.kind})${device.key === logs.device ? ", this host" : ""}\n     ${device.key}\n     ${where}${device.until ? `, until ${device.until}` : ""}\n`);
  });
  if (!state.devices.some(device => device.key === logs.device)) context.write("This host is no longer one of them: it was removed.\n");
  for (const device of state.leaving) context.write(`  ${device} removed itself; an older device confirms that when it next syncs.\n`);
  context.write(state.recovery ? "A recovery code outranks them all. " : "There is no recovery code: nobody can remove the oldest device.\n");
  if (state.recovery) {
    const saved = await readFile(logs.recoveryPath(person), "utf8").then(() => true, () => false);
    context.write(saved ? "This host still keeps a copy: \"pikibun mesh recovery\" shows it, to write down and then forget.\n" : "This host keeps no copy of it.\n");
  }
}

async function recovery(context: Context, forget: boolean): Promise<void> {
  const { logs, person } = await mine(context);
  const path = logs.recoveryPath(person);
  const code = (await logs.keep.read(recoveryFile(person)))?.trim();
  if (!code) {
    context.write("This host keeps no recovery code: it was forgotten here, or another device made your identity.\n");
    return;
  }
  if (forget) {
    await unlink(path);
    context.write("Deleted. Whoever has the code can remove any of your devices and enrol new ones; nothing can show it again.\n");
    return;
  }
  context.write(`${code}\n\nWrite it down somewhere that isn't this computer, then run "pikibun mesh recovery --forget".\n`
    + "It outranks every device: with it you remove a lost or stolen one and enrol a new one. It can't be changed.\n");
}

function importedExtensionsNote(write: Write, short: string, extensions: readonly (OfferedExtension & { enabled: boolean })[]): void {
  const off = extensions.filter(extension => extension.enabled && !importKeepsOn(extension)).map(extension => extension.source);
  if (!off.length) return;
  write(`${counted(off.length, "extension")} it had on came turned off, as the file that names ${off.length === 1 ? "it" : "them"} is anyone's to change: turn on each one you trust ("pikibun mesh accept ${short} NAME").\n`);
  for (const source of off) write(`  ${source}\n               ${extensionOfferName(source)}\n`);
}

const DASHED = "\u0000";
const named = (value: string): string => (value.startsWith(DASHED) ? value.slice(DASHED.length) : value);
export const meshArgs = (given: string[]): string[] => given.map(arg => (/^-[^-]/.test(arg) || /^--[A-Za-z0-9_-]{41}$/.test(arg) ? `${DASHED}${arg}` : arg));

async function hidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  try {
    return await new Promise<string>((done, fail) => {
      let typed = "";
      const read = (chunk: string) => {
        for (const character of chunk) {
          if (character === "\r" || character === "\n" || character === "\u0004") {
            stdin.off("data", read);
            done(typed);
            return;
          }
          if (character === "\u0003") {
            stdin.off("data", read);
            fail(new ConnectorSetupError("Stopped."));
            return;
          }
          if (character === "\u007f" || character === "\b") typed = [...typed].slice(0, -1).join("");
          else if (character >= " ") typed += character;
        }
      };
      stdin.on("data", read);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stderr.write("\n");
  }
}

async function passphraseOf(file: string | undefined, input: () => Promise<string>, twice: boolean): Promise<string> {
  const line = (text: string) => text.replace(/\r?\n$/, "");
  if (file !== undefined) {
    const path = resolve(file);
    const found = await stat(path).catch(() => undefined);
    if (!found?.isFile() || found.size > 64 * 1024) throw new ConnectorSetupError(`${path} isn't a file that holds a passphrase.`);
    return line(await readFile(path, "utf8"));
  }
  if (input !== standardInput || !process.stdin.isTTY) return line(await input());
  const typed = await hidden("Passphrase: ");
  if (twice && await hidden("The same passphrase again: ") !== typed) throw new ConnectorSetupError("The two passphrases differ.");
  return typed;
}

const RECOVERY_ON_COMMAND_LINE = "pikibun: a recovery code given on the command line shows in the list of processes and in your shell's history: "
  + "next time give --recovery-code - to be asked for it, or --recovery-code-file FILE";

async function recoveryCodeOf(values: { "recovery-code"?: string; "recovery-code-file"?: string }, input: () => Promise<string>, warn: (text: string) => void): Promise<string | undefined> {
  const given = values["recovery-code"];
  const file = values["recovery-code-file"];
  if (given !== undefined && file !== undefined) throw new ConnectorSetupError("Give the recovery code with --recovery-code or --recovery-code-file, not both.");
  let code: string | undefined;
  if (file !== undefined) {
    const path = resolve(file);
    const found = await stat(path).catch(() => undefined);
    if (!found?.isFile() || found.size > 4096) throw new ConnectorSetupError(`${path} isn't a file that holds a recovery code.`);
    code = (await readFile(path, "utf8")).split(/\r?\n/)[0]!.trim();
  } else if (given === "-") code = (await asked(input, "Recovery code: ", true)).trim();
  else if (given !== undefined) {
    warn(RECOVERY_ON_COMMAND_LINE);
    code = given;
  }
  if (code === "") throw new ConnectorSetupError("That recovery code is empty.");
  return code;
}

async function backupRecoveryCode(values: { "recovery-code"?: string; "recovery-code-file"?: string; "passphrase-file"?: string }, input: () => Promise<string>): Promise<string | undefined> {
  if (values["recovery-code"] === "-" && values["passphrase-file"] === undefined && (input !== standardInput || !process.stdin.isTTY)) {
    throw new ConnectorSetupError("Standard input gives the passphrase here: give the recovery code with --recovery-code-file FILE, or the passphrase with --passphrase-file.");
  }
  return recoveryCodeOf(values, input, warnStderr);
}

async function readBackup(file: string): Promise<{ path: string; text: string }> {
  const path = resolve(file);
  const found = await stat(path).catch(() => undefined);
  if (!found?.isFile()) throw new ConnectorSetupError(`${path} can't be read.`);
  if (found.size > backupLimits.bytes) throw new ConnectorSetupError(`${path} is larger than a backup can be.`);
  const text = await readFile(path, "utf8");
  try { checkBackup(text); }
  catch (error) {
    if (error instanceof MeshError) throw new ConnectorSetupError(`${path}: ${error.message}.`);
    throw error;
  }
  return { path, text };
}

interface StorageShown { kind: string; directory?: string; bucket?: string; region?: string; endpoint?: string; prefix?: string }

const storageSaid = (storage: StorageShown): string => (storage.kind === "filesystem" ? `in the folder ${storage.directory}`
  : storage.kind === "s3" ? `in the S3 bucket ${storage.bucket}${storage.prefix ? `, under ${storage.prefix}` : ""}, ${storage.endpoint ? `at ${storage.endpoint}` : `in ${storage.region}`}` : "in its own state");

const storageLost = (storage: StorageShown): string => (storage.kind === "host"
  ? "They are lost with this host's state: a folder or an S3 bucket keeps them past it.\n"
  : "Each is sealed with this host's backup key, and the list of them is saved beside them, sealed with it too. The key is in this host's state: "
    + "a backup of you made on it (\"pikibun mesh backup\", \"pikibun mesh account backup\", or the app's while this host is up) holds it, "
    + "and another host restored from that backup brings them in (\"pikibun mesh backups bring\"). Without such a backup they are lost with this host's state, "
    + "and so are the ones it kept in its own state.\n");

async function withBackupKeys(context: Context, made: PersonBackup): Promise<PersonBackup> {
  const keys = await new HostBackups(meshDirectory(context.directory)).keys();
  return keys.length ? { ...made, backupKeys: keys } : made;
}

const heldKeys = (made: PersonBackup): string => (made.backupKeys?.length
  ? `It holds ${made.backupKeys.length === 1 ? "the backup key" : `the ${made.backupKeys.length} backup keys`} this host keeps, which open the session backups sealed with them in a folder or an S3 bucket: `
    + "another host restored from it lists them with \"pikibun mesh backups bring\".\n"
  : "");

async function keysLeftOut(context: Context, logs: HostLogs, made: PersonBackup): Promise<{ hosts: string[]; unclaimed: number }> {
  const { hosts } = await new HostBackups(meshDirectory(context.directory)).held(logs.device);
  const ids = (made.backupKeys ?? []).map(item => backupKeyId(new Uint8Array(Buffer.from(item.key, "base64url"))));
  const claimed = new Set(Object.values(hosts));
  const left = (await logs.me()).state.devices.filter(device => device.kind === "host" && device.key !== logs.device).filter(device => {
    const id = hosts[device.key];
    return id === undefined || (id !== null && !ids.includes(id));
  }).map(device => device.name || device.key.slice(0, 12));
  return { hosts: left, unclaimed: left.length ? ids.filter(id => !claimed.has(id)).length : 0 };
}

const unclaimedKeys = (count: number): string => (count
  ? ` It holds ${counted(count, "backup key")} whose host this host wasn't told, which may be theirs: a host that is gone for good is removed from your devices, and is then named no more.`
  : "");

async function keptKeys(context: Context, backup: PersonBackup): Promise<string> {
  if (!backup.backupKeys?.length) return "";
  await new HostBackups(meshDirectory(context.directory)).keep(backup.backupKeys);
  return `It holds ${counted(backup.backupKeys.length, "backup key")} of your hosts, which this host keeps now: set the folder or the S3 bucket they saved session backups in ("pikibun mesh storage"), then "pikibun mesh backups bring" lists those backups here.\n`;
}

async function restoreBackup(context: Context, backup: PersonBackup): Promise<Restored> {
  return refusing(async () => {
    if (await runningHost(context.directory)) {
      const kept = await keepBackup(meshLogStore(context.directory), backup);
      return await askHost(meshDirectory(context.directory), {
        type: "restore", code: backup.recoveryCode, person: backup.person, ...kept, ...(backup.preferences ? { preferences: backup.preferences } : {}),
      }) as Restored;
    }
    const mesh = await HostMesh.start(context.directory, { relays: meshRelays(context.relays, undefined, warnStderr), ...(context.bind ? { bind: context.bind } : {}), background: false });
    try { return await mesh.logs.restore(backup); }
    finally { await mesh.close(); }
  });
}

function accountKeep(context: Context): FileKeep {
  return new FileKeep(meshDirectory(context.directory));
}

async function signedIn(context: Context): Promise<AccountSession | undefined> {
  return parseAccountSession(await accountKeep(context).read(ACCOUNT_FILE));
}

async function account(context: Context, fetcher: AccountFetch): Promise<AccountBackups> {
  const found = await signedIn(context);
  if (!found) throw new ConnectorSetupError("This host isn't signed in to an account: \"pikibun mesh account sign-in URL\" signs it in.");
  if (!(Date.parse(found.expiresAt) > Date.now())) throw new ConnectorSetupError(`This host's sign-in to ${found.origin} has ended: "pikibun mesh account sign-in ${found.origin}" signs it in again.`);
  return new AccountBackups(found, fetcher);
}

const accountName = (user: AccountSession["user"]): string => user.username ?? user.displayName ?? user.id;

async function asked(input: () => Promise<string>, question: string, secret: boolean): Promise<string> {
  if (input !== standardInput || !process.stdin.isTTY) return (await input()).replace(/\r?\n$/, "");
  if (secret) return hidden(question);
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try { return (await prompt.question(question)).trim(); }
  finally { prompt.close(); }
}

interface AccountValues { username?: string; "recovery-code"?: string; "recovery-code-file"?: string; "passphrase-file"?: string; replace?: boolean; "leave-out-keys"?: boolean }

async function accountCommand(context: Context, rest: readonly string[], values: AccountValues, input: () => Promise<string>, fetcher: AccountFetch): Promise<void> {
  const [what, ...more] = rest;
  const write = context.write;
  if (what === undefined) {
    const found = await signedIn(context);
    if (!found) {
      write("This host isn't signed in to an account. An account keeps your backup, sealed with a passphrase it never sees: \"pikibun mesh account sign-in URL\" signs in.\n");
      return;
    }
    write(`Signed in to ${found.origin} as ${accountName(found.user)}, until ${found.expiresAt}.\n`);
    const kept = await refusing(async () => (await account(context, fetcher)).summary());
    write(kept ? `It keeps a backup of ${kept.size} bytes, saved on ${kept.savedAt}.\n` : "It keeps no backup yet: \"pikibun mesh account backup\" saves one.\n");
    return;
  }
  if (what === "sign-in" && more.length === 1) {
    const name = hostname();
    const link = accountCodeLink(more[0]!);
    let session: AccountSession;
    if (link) session = await refusing(() => codeSignIn(link.origin, link.code, name, fetcher));
    else if (values.username !== undefined) {
      const origin = await refusing(async () => accountOrigin(more[0]!));
      const password = await asked(input, `Password of ${values.username} at ${origin}: `, true);
      session = await refusing(() => passwordSignIn(origin, values.username!, password, name, fetcher));
    } else {
      const started = await refusing(() => githubSignInStart(more[0]!));
      write(`Open this page, sign in with GitHub, and give the code it then shows:\n${started.url}\n`);
      const code = await asked(input, "Code: ", false);
      session = await refusing(() => githubSignInFinish(more[0]!, code, started.verifier, name, fetcher));
    }
    const before = await signedIn(context);
    if (before) await new AccountBackups(before, fetcher).signOut().catch(() => {});
    await accountKeep(context).write(ACCOUNT_FILE, accountSessionText(session));
    write(`Signed in to ${session.origin} as ${accountName(session.user)}, until ${session.expiresAt}.\n`
      + "\"pikibun mesh account backup\" keeps your backup there; \"pikibun mesh account restore\" restores it on a new host.\n");
    return;
  }
  if (what === "sign-out" && !more.length) {
    const found = await signedIn(context);
    const failed = found ? await new AccountBackups(found, fetcher).signOut().then(() => undefined, (error: unknown) => error instanceof Error ? error.message : String(error)) : undefined;
    if (failed !== undefined) {
      throw new ConnectorSetupError(`The service at ${found!.origin} couldn't be told (${failed}), so the session still works there, until ${found!.expiresAt}. `
        + "This host keeps it, so that \"pikibun mesh account sign-out\" can try again.");
    }
    await accountKeep(context).remove(ACCOUNT_FILE);
    write(found ? `Signed out of ${found.origin}. The backup it keeps stays there.\n` : "This host wasn't signed in to an account.\n");
    return;
  }
  if (what === "backup" && !more.length) {
    const backups = await account(context, fetcher);
    const { logs } = await mine(context);
    const code = await backupRecoveryCode(values, input);
    const made = await withBackupKeys(context, await refusing(() => logs.backup(code)));
    const existing = await refusing(() => backups.summary());
    if (existing && !values.replace) {
      throw new ConnectorSetupError(`${backups.session.origin} already keeps a backup, saved on ${existing.savedAt}. --replace puts this one in its place; on a new host, "pikibun mesh account restore" first.`);
    }
    const missing = existing ? await keysLeftOut(context, logs, made) : { hosts: [], unclaimed: 0 };
    const leftOut = missing.hosts;
    if (leftOut.length && !values["leave-out-keys"]) {
      throw new ConnectorSetupError(`This backup may hold no backup key of ${leftOut.join(", ")}: this host was never told ${leftOut.length === 1 ? "that host's" : "those hosts'"}.${unclaimedKeys(missing.unclaimed)} `
        + `If the backup ${backups.session.origin} keeps holds one, the session backups ${leftOut.length === 1 ? "that host" : "those hosts"} saved in a folder or a bucket can't be brought back once ${leftOut.length === 1 ? "it is" : "they are"} lost. `
        + "Start them, and trust them with your tokens, so that your hosts give each other their keys, and try again; or --leave-out-keys replaces it all the same.");
    }
    const sealed = await refusing(async () => sealBackup(made, await passphraseOf(values["passphrase-file"], input, true)));
    const saved = await refusing(() => backups.save(sealed));
    write(`${backups.session.origin} keeps a backup of person ${made.person} now, saved on ${saved.savedAt}, in place of any before it.\n`
      + heldKeys(made)
      + (leftOut.length ? `It may hold no backup key of ${leftOut.join(", ")}.${unclaimedKeys(missing.unclaimed)}\n` : "")
      + "It is sealed with your passphrase, which the account service never sees: don't make it your account's password. Without the passphrase nobody restores it, the service included.\n"
      + "On a new host, \"pikibun mesh account sign-in\" and then \"pikibun mesh account restore\" make it one of your devices.\n");
    return;
  }
  if (what === "restore" && !more.length) {
    const backups = await account(context, fetcher);
    const kept = await refusing(() => backups.get());
    if (!kept) throw new ConnectorSetupError(`${backups.session.origin} keeps no backup for this account.`);
    const backup = await refusing(async () => openBackup(kept.sealed, await passphraseOf(values["passphrase-file"], input, false)));
    const restored = await restoreBackup(context, backup);
    write(`This host is now a device of person ${restored.person}, from the backup ${backups.session.origin} keeps, made on ${backup.madeAt}.\n`
      + `It keeps ${counted(restored.workspaces.length, "workspace")} you have a role in from it; "pikibun mesh workspaces" lists them.\n`
      + (restored.skipped.length ? `${counted(restored.skipped.length, "log")} of it couldn't be kept.\n` : "")
      + await keptKeys(context, backup)
      + `${reached(restored.told)}\n`);
    return;
  }
  if (what === "forget" && !more.length) {
    const backups = await account(context, fetcher);
    write(await refusing(() => backups.remove()) ? `${backups.session.origin} keeps no backup of yours now.\n` : `${backups.session.origin} kept no backup of yours.\n`);
    return;
  }
  throw new ConnectorSetupError("An account command is one of: account, account sign-in URL, account sign-out, account backup, account restore, account forget.");
}

async function standardInput(): Promise<string> {
  if (process.stdin.isTTY) throw new ConnectorSetupError("Give the token on standard input (for example: gh auth token | pikibun mesh credential github.com), or name a file that holds it with --token-file.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new ConnectorSetupError("That is too long for a token.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function meshMain(given: string[], write: Write = text => { process.stdout.write(text); }, waitMs = WAIT_FOR_CODE_MS, input: () => Promise<string> = standardInput,
  fetcher: AccountFetch = fetch): Promise<void> {
  const args = meshArgs(given);
  const parsed = parseArgs({ args, strict: true, allowPositionals: true, options: {
    help: { type: "boolean" }, "state-dir": { type: "string" }, count: { type: "string" }, timeout: { type: "string" },
    relay: { type: "string", multiple: true }, bind: { type: "string" }, role: { type: "string" }, "recovery-code": { type: "string" }, "recovery-code-file": { type: "string" }, forget: { type: "boolean" },
    host: { type: "string" }, member: { type: "string" }, as: { type: "string" }, give: { type: "boolean" }, browser: { type: "boolean" }, session: { type: "string" },
    ref: { type: "string" }, lfs: { type: "boolean" }, provider: { type: "string" }, remove: { type: "boolean" }, "no-registries": { type: "boolean" },
    account: { type: "string" }, username: { type: "string" }, repository: { type: "string", multiple: true }, "token-file": { type: "string" }, "key-file": { type: "string" },
    model: { type: "string", multiple: true },
    "read-only": { type: "boolean" }, withdraw: { type: "boolean" }, untrust: { type: "boolean" }, stop: { type: "boolean" }, sessions: { type: "boolean" }, days: { type: "string" },
    set: { type: "string", multiple: true }, integrity: { type: "string" }, name: { type: "string" }, plugin: { type: "boolean" },
    region: { type: "string" }, endpoint: { type: "string" }, prefix: { type: "string" }, "access-key": { type: "string" }, gist: { type: "string" },
    header: { type: "string" }, oauth: { type: "boolean" }, "no-sign-in": { type: "boolean" }, address: { type: "string" }, reads: { type: "string", multiple: true },
    "passphrase-file": { type: "string" }, replace: { type: "boolean" }, "leave-out-keys": { type: "boolean" }, lark: { type: "boolean" }, new: { type: "boolean" }, off: { type: "boolean" }, keep: { type: "boolean" }, at: { type: "string", multiple: true }, "no-tailscale": { type: "boolean" },
    delete: { type: "boolean" }, on: { type: "boolean" }, open: { type: "boolean" }, close: { type: "boolean" }, all: { type: "boolean" }, clear: { type: "boolean" }, none: { type: "boolean" },
    local: { type: "boolean" },
  } });
  const values = {
    ...parsed.values, ...(parsed.values.host === undefined ? {} : { host: named(parsed.values.host) }),
    ...(parsed.values.member === undefined ? {} : { member: named(parsed.values.member) }), ...(parsed.values.as === undefined ? {} : { as: named(parsed.values.as) }),
  };
  const [command, ...rest] = parsed.positionals.map(named);
  if (values.help || command === undefined) { write(HELP); return; }
  const context: Context = { directory: stateDirectory(values["state-dir"]), relays: values.relay, bind: values.bind, write, waitMs };
  const takes = (count: number) => rest.length === count;
  if (command === "status" && takes(0)) return status(context.directory, write);
  if (command === "ping" && takes(1)) {
    const target = decodeMeshAddress(rest[0]);
    if (!target) throw new ConnectorSetupError("That isn't a mesh address. Copy the Address line that \"pikibun mesh status\" shows on the host to reach; it starts with mesh1.");
    return ping(target, whole(values.count, 4, "count", 100), whole(values.timeout, 10, "timeout", 120) * 1000, write);
  }
  if (command === "devices" && takes(0)) return devices(context);
  if (command === "recovery" && takes(0)) return recovery(context, values.forget === true);
  if (command === "sync" && takes(0)) {
    const synced = await act<{ peers: number; reached: number; added: number }>(context, { type: "sync" }, "dial");
    write(synced.peers ? `Reached ${synced.reached} of ${synced.peers} hosts, and took ${synced.added} operations this host lacked.\n` : "This host knows no other host to sync with yet.\n");
    return;
  }
  if (command === "name" && takes(1)) {
    await act(context, { type: "name", name: rest[0]! }, "none");
    write(`Others now see you as ${rest[0]}.\n`);
    return;
  }
  if (command === "enrol" && takes(0)) {
    const made = await act<{ code: string; shown?: boolean }>(context, { type: "enrol-code", ...(values.browser ? { browser: true } : {}) }, "listen");
    if (!made.shown) {
      write(values.browser ? `${made.code}\n\nGive it to the page within 15 minutes. The browser becomes one of your devices for seven days, with a key its page can't export.\n`
        : `${made.code}\n\nOn the other host, within 15 minutes: pikibun mesh join <that code>\nIt becomes one of your devices, below this one.\n`);
    }
    return;
  }
  if (command === "join" && takes(1) && decodeNetworkLink(rest[0])) return askToJoin(context, rest[0]!);
  if (command === "peers" && takes(1)) return peers(context, rest[0]!);
  if (command === "peer" && takes(2)) {
    const chosen = [values.off && "inactive", values.delete && "deleted", values.on && "on"].filter(Boolean);
    if (chosen.length !== 1) throw new ConnectorSetupError("peer takes one of --off, --delete or --on.");
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const listed = await networkDevices(logs, workspace);
    const device = match(listed, rest[1]!, item => [item.key, item.name], "device of that workspace's members");
    const state = chosen[0] === "on" ? null : chosen[0] as PeerState;
    const done = await act<{ reached?: Announced }>(context, { type: "console", action: { action: "peer", workspace, device: device.key, state } }, "dial");
    write(`${state === "inactive" ? `Turned ${device.name} off in` : state === "deleted" ? `Deleted ${device.name} from` : `Turned ${device.name} on in`} the workspace: its hosts ${state ? "stop answering it there" : "answer it there again"} once they have the change.\n${done.reached ? `${reached(done.reached)}\n` : ""}`);
    return;
  }
  if (command === "requests" && takes(1)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    if (values.open && values.close) throw new ConnectorSetupError("requests takes --open or --close, not both.");
    if (values.open || values.close) {
      await act(context, { type: "console", action: { action: "join-requests", workspace, on: values.open === true } }, "dial");
      write(values.open ? `The workspace takes requests to join now: "pikibun mesh link ${rest[0]}" shows the link to ask with.\n` : "The workspace takes no requests to join now; those waiting stay until they expire.\n");
      return;
    }
    const found = await act<ConsoleJoinRequests>(context, { type: "console", action: { action: "requests", workspace } }, "dial");
    if (!found.requests.length) write(`Nobody is waiting to join. Asked ${found.answered} of ${found.asked} other hosts of its owners and admins.\n`);
    for (const request of found.requests) write(`${request.name ? `"${request.name}" (a name they chose, not verified)` : "(no name)"}, asked ${request.at} from device ${request.device}\n  ${request.person}\n`);
    return;
  }
  if (command === "link" && takes(1)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const made = await act<{ link: string }>(context, { type: "console", action: { action: "link", workspace } }, "dial");
    write(`${made.link}\n\nWhoever should join runs: pikibun mesh join <that link>\nAn owner or admin then answers with "pikibun mesh admit" or in the console. It isn't secret.\n`);
    return;
  }
  if ((command === "admit" || command === "refuse") && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    if (!OPERATION_ID.test(rest[1]!)) throw new ConnectorSetupError("Name the person by their ID, as \"pikibun mesh requests\" shows it.");
    if (command === "refuse") {
      await act(context, { type: "console", action: { action: "refuse", workspace, member: rest[1]! } }, "dial");
      write("Refused: they learn it the next time they ask.\n");
      return;
    }
    const role = values.role ?? "member";
    const done = await act<{ reached?: Announced }>(context, { type: "console", action: { action: "admit", workspace, member: rest[1]!, role } }, "dial");
    write(`Admitted them as ${role}.\n${done.reached ? `${reached(done.reached)}\n` : ""}`);
    return;
  }
  if (command === "join" && takes(1)) {
    const code = decodeMeshCode(rest[0]);
    if (!code) throw new ConnectorSetupError("That isn't a code from \"pikibun mesh enrol\" or \"pikibun mesh invite\".");
    const joined = await act<{ person?: string; introduced?: boolean; workspace?: string; role?: string }>(context, { type: "join", code: rest[0]! }, "dial");
    write(joined.person ? `This host is now a device of person ${joined.person}. "pikibun mesh devices" lists them.\n` : `You joined workspace ${joined.workspace} as ${joined.role}.\n`);
    if (joined.person && joined.introduced === false) {
      write("The device whose code this was didn't take the address this host is reached at, so it may show this host offline. With that device open, run pikibun mesh join again with a new code from it.\n");
    }
    return;
  }
  if (command === "remove" && takes(1)) {
    const { logs } = await mine(context);
    const { state } = await logs.me();
    const device = match(state.devices, rest[0]!, item => [item.key, item.name], "device").key;
    const recovery = await recoveryCodeOf(values, input, warnStderr);
    const announced = await act<Announced>(context, { type: "remove-device", device, ...(recovery === undefined ? {} : { recovery }) }, "dial");
    write(`Removed device ${device}. What it signed in your workspaces counts up to what this host had seen.\n${reached(announced)}\n`);
    return;
  }
  if (command === "recover" && takes(2)) {
    if (!OPERATION_ID.test(rest[0]!) || !decodeMeshAddress(rest[1])) throw new ConnectorSetupError("recover takes the person's ID and a mesh address (it starts with mesh1.) of a host that keeps their log.");
    const given = await recoveryCodeOf(values, input, warnStderr);
    if (given === undefined && (input !== standardInput || !process.stdin.isTTY)) {
      throw new ConnectorSetupError("recover needs the recovery code: --recovery-code - asks for it, and --recovery-code-file FILE reads it from a file.");
    }
    const code = given ?? (await hidden("Recovery code: ")).trim();
    if (!code) throw new ConnectorSetupError("That recovery code is empty.");
    const recovered = await act<{ person: string }>(context, { type: "recover", code, person: rest[0]!, from: rest[1]! }, "dial");
    write(`This host is now a device of person ${recovered.person}.\n`);
    return;
  }
  if (command === "backup" && takes(1)) {
    const { logs } = await mine(context);
    const code = await backupRecoveryCode(values, input);
    const made = await withBackupKeys(context, await refusing(() => logs.backup(code)));
    const sealed = await refusing(async () => sealBackup(made, await passphraseOf(values["passphrase-file"], input, true)));
    const path = resolve(rest[0]!);
    await writePrivate(path, sealed, "replace");
    const workspaces = made.logs.filter(item => item.kind === "workspace").length;
    const saved = await logs.savedRecovery(made.person);
    write(`Wrote a backup of person ${made.person} to ${path}, sealed with your passphrase.\n`
      + `It holds your recovery code, your log, and the logs of ${counted(workspaces, "workspace")} and of ${counted(made.logs.length - workspaces - 1, "other member")} of them, as this host has them now.\n`
      + (made.preferences ? "It holds your private preferences too: the theme, the language and the order of your workspaces, as your devices last gave them to this host.\n" : "")
      + heldKeys(made)
      + "Keep it, and the passphrase, somewhere that isn't this computer: whoever opens it can remove any of your devices and enrol new ones.\n"
      + "On a new host, \"pikibun mesh restore FILE\" makes it one of your devices.\n"
      + (saved ? "This host still keeps your recovery code: \"pikibun mesh recovery --forget\" deletes it here.\n" : ""));
    return;
  }
  if (command === "restore" && takes(1)) {
    const { path, text } = await readBackup(rest[0]!);
    const backup = await refusing(async () => openBackup(text, await passphraseOf(values["passphrase-file"], input, false)));
    const restored = await restoreBackup(context, backup);
    write(`This host is now a device of person ${restored.person}, from the backup ${path} made on ${backup.madeAt}.\n`
      + `It keeps ${counted(restored.workspaces.length, "workspace")} you have a role in from it; "pikibun mesh workspaces" lists them.\n`
      + (restored.skipped.length ? `${counted(restored.skipped.length, "log")} of it couldn't be kept.\n` : "")
      + await keptKeys(context, backup)
      + `${reached(restored.told)}\n`);
    return;
  }
  if (command === "account") return accountCommand(context, rest, values, input, fetcher);
  if (command === "workspaces" && takes(0)) {
    const { logs } = await mine(context);
    const found = await logs.workspaces();
    if (!found.length) write("This host keeps no workspace. \"pikibun mesh create NAME\" founds one; \"pikibun mesh join CODE\" joins one.\n");
    for (const item of found) {
      if (item.continued) continue;
      write(`${item.name}: ${item.role ? `you are ${item.role === "owner" || item.role === "admin" ? "an" : "a"} ${item.role}` : "you are no longer a member"}, ${item.members} member${item.members === 1 ? "" : "s"}\n  ${item.id}\n`);
      if (item.continues) write(`  It continues ${item.continues}, which its first owner handed over\n`);
      if (item.choose) write(`  Its first owner said it continues as ${item.choose.length} logs: ${item.choose.join(", ")}\n  "pikibun mesh follow" says which one this host follows\n`);
    }
    return;
  }
  if (command === "create" && takes(1)) {
    const made = await act<{ workspace: string }>(context, { type: "create", name: rest[0]! }, "none");
    write(`Founded workspace ${rest[0]}, with you as its first owner.\n  ${made.workspace}\n`);
    return;
  }
  if (command === "members" && takes(1)) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const members = await logs.members(workspace);
    const claiming: string[] = [];
    for (const member of members) if (githubClaim((await logs.store.user(member.person))?.settings)) claiming.push(member.person);
    const none: Record<string, { login: string; verified: boolean } | null> = {};
    const claims = claiming.length ? (await act<{ claims: typeof none }>(context, { type: "claims", people: claiming }, "none").catch(() => ({ claims: none }))).claims : none;
    for (const member of members) {
      const claim = claims[member.person];
      write(`${member.role.padEnd(12)} ${member.name ?? "(no name)"}${member.you ? " (you)" : ""}${member.unconfirmed ? `, was ${member.unconfirmed} and stepped down` : ""}\n             ${member.person}\n`);
      if (claim) write(`             ${claim.verified ? `${claim.login} on GitHub, as a gist of theirs says` : `says they are ${claim.login} on GitHub, which this host couldn't confirm`}\n`);
    }
    return;
  }
  if (command === "claim" && takes(1) && rest[0] === "github") {
    await mine(context);
    const made = await refusing(() => act<{ claim: GithubClaim | null; proof: string }>(context, { type: "claim", ...(values.gist === undefined ? {} : { gist: values.gist }), ...(values.remove ? { remove: true } : {}) }, "dial"));
    write(made.claim ? `Your log now says you are ${made.claim.login} on GitHub, with https://gist.github.com/${made.claim.login}/${made.claim.gist} to show for it. Deleting that gist takes the proof away.\n`
      : "Your log no longer names a GitHub account. The gist, if you made one, is still on GitHub: delete it there.\n");
    return;
  }
  if (command === "invite" && takes(1)) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const former = values.member === undefined ? undefined : await formerMember(context, logs, workspace, values.member);
    const made = await act<{ code: string; role?: string; shown?: boolean }>(context,
      { type: "invite", workspace, ...(former ? { member: former.id, ...(values.role === undefined ? {} : { role: values.role }) } : { role: values.role ?? "member" }) }, "listen");
    if (!made.shown) write(`${made.code}\n\nOn their host, within 15 minutes: pikibun mesh join <that code>\nIt works once.\n`);
    if (former) write(`It admits them as ${made.role}, and whoever uses it is recorded as who ${formerLabel(former)} was on that Pikibun server.\n`);
    return;
  }
  if (command === "imported" && (takes(1) || takes(3))) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    if (takes(1)) {
      const listing = await refusing(() => new ImportedMembers(logs).list(workspace));
      write(`${listing.name} (${workspace}) was imported from ${listing.source.server}, where it was workspace ${listing.source.workspace}.\n`);
      if (!listing.listed) write("This host doesn't keep the file it was imported from, so only the members someone became are listed, by their ID there.\n");
      for (const member of listing.members) {
        const became = member.person === undefined ? `nobody yet: "pikibun mesh invite ${workspace.slice(0, 8)} --member ${member.id}" shows a code for them`
          : `is ${member.personName ? `${member.personName}, ` : ""}person ${member.person}, ${member.personRole ? `${member.personRole === "owner" || member.personRole === "admin" ? "an" : "a"} ${member.personRole} here` : "who has no role here now"}`;
        write(`${(member.role ?? "").padEnd(12)} ${formerLabel(member)}\n             ${member.id}\n             ${became}\n`);
      }
      if (!listing.members.length) write("Nobody is recorded yet.\n");
      return;
    }
    const former = await formerMember(context, logs, workspace, rest[1]!);
    const member = rest[2] === "none" ? null : match(await logs.members(workspace), rest[2]!, item => [item.person, item.name], "member").person;
    const announced = await act<Announced>(context, { type: "imported", workspace, member: former.id, person: member }, "dial");
    write(`${member === null ? `Nobody is recorded as who ${formerLabel(former)} became any more` : `Recorded that ${member} is who ${formerLabel(former)} was on that Pikibun server`}.\n${reached(announced)}\n`);
    return;
  }
  if (command === "adopt" && (takes(0) || takes(1))) {
    await mine(context);
    if (takes(0)) {
      const made = await act<{ directory: string; workspaces: ServerMadeWorkspace[] }>(context, { type: "adopt" }, "none");
      const total = made.workspaces.reduce((sum, item) => sum + item.sessions, 0);
      write(`This host keeps ${counted(total, "session")} that a Pikibun server made, in ${made.directory}${total ? ":" : "."}\n`);
      for (const item of made.workspaces) {
        write(`  ${item.sessions} of that server's workspace ${item.workspace}\n`);
        if (!item.imported.length) write("    which no workspace this host keeps was imported from: nobody reaches them over Pikibun's network, and they stay as they are\n");
        for (const kept of item.imported) write(`    imported here as ${kept.name}: "pikibun mesh adopt ${kept.id.slice(0, 8)}" lists them\n`);
        if (item.imported.length > 1) write("    More than one workspace here says it was imported from that one: a session is given to one of them, and then it is that one's\n");
      }
      return;
    }
    const { workspace } = await workspaceOf(context, rest[0]!);
    const given = new Map<string, Adoption["sessions"][number]>();
    for (;;) {
      const round = await act<Adoption>(context, { type: "adopt", workspace, give: values.give === true }, "none");
      const gave = round.sessions.filter(item => item.outcome === "given");
      for (const item of gave) given.set(item.session, item);
      if (gave.length && round.sessions.some(item => item.outcome === "gives")) continue;
      write(adoptionText({ ...round, sessions: [...[...given.values()].filter(item => !round.sessions.some(other => other.session === item.session)), ...round.sessions] }));
      return;
    }
  }
  if (command === "keychain" && (takes(0) || (takes(1) && (rest[0] === "on" || rest[0] === "off")))) {
    const seal = StateSeal.for(context.directory);
    const record = await seal.record();
    if (takes(0)) {
      const disk = await diskEncryption(context.directory);
      write(record ? `This host's secrets are sealed with a key ${keychainNames[record.kind]} keeps (${join(context.directory, KEYCHAIN_FILE)} says which).\n`
        : "This host's secrets are plain files that only its user may read. \"pikibun mesh keychain on\" seals them with a key the operating system's keychain keeps.\n");
      write(disk.state === "encrypted" ? `Its disk is encrypted${disk.by ? ` (${disk.by}${disk.where ? `, ${disk.where}` : ""})` : ""}.\n`
        : disk.state === "unencrypted" ? `${diskWarning(disk, context.directory, record !== undefined)}\n` : "Whether its disk is encrypted couldn't be told here.\n");
      return;
    }
    if (await runningHost(context.directory)) throw new ConnectorSetupError("Stop this host first (\"pikibun connect\", or the app's host): its secrets are written again, and nothing may read them meanwhile.");
    if (rest[0] === "on") {
      const keychain = record ? keychainOf(record.kind) : await systemKeychain();
      if (!keychain) throw new ConnectorSetupError("This computer offers no keychain Pikibun can use here: the macOS keychain, Windows' data protection (also from WSL), or a running Secret Service (GNOME Keyring or KWallet) with secret-tool.");
      const done = await sealState(context.directory, keychain).catch((error: unknown) => { throw new ConnectorSetupError(error instanceof Error ? error.message : String(error)); });
      if (done.resumed && !done.sealed) { write(`This host's secrets are sealed already, with a key ${keychainNames[done.kept]} keeps.\n`); return; }
      write(`Sealed ${counted(done.sealed, "file")}${done.resumed ? ` that ${done.sealed === 1 ? "was" : "were"} still plain` : ""} with a key ${keychainNames[done.kept]} keeps. The host starts only where it gives that key to the user it runs as; "pikibun mesh keychain off" opens them again.\n`);
      return;
    }
    if (!record) { write("This host's secrets aren't sealed.\n"); return; }
    const done = await unsealState(context.directory).catch((error: unknown) => { throw new ConnectorSetupError(error instanceof Error ? error.message : String(error)); });
    write(`Opened ${counted(done.opened, "file")}: this host's secrets are plain files that only its user may read again, and the key is gone from ${keychainNames[record.kind]}.\n`);
    return;
  }
  if (command === "bring" && (takes(0) || (rest.length === 1 && values.all) || (rest.length >= 2 && !values.all))) {
    await mine(context);
    if (takes(0)) {
      write(formerText(await act<FormerSessions>(context, { type: "former" }, "none")));
      return;
    }
    const { workspace } = await workspaceOf(context, rest[0]!);
    const listed = (await act<FormerSessions>(context, { type: "former" }, "none")).sessions;
    const named = values.all ? undefined
      : [...new Set(rest.slice(1).map(given => match(listed, given, item => [item.session], "session the previous version left").session))];
    const brought: FormerBrought["sessions"] = [];
    const asked = new Set<string>();
    let into: Pick<FormerBrought, "workspace" | "name"> | undefined;
    for (let next = listed; ;) {
      const chosen = (named ?? next.filter(item => item.outcome === "brings").map(item => item.session)).filter(id => !asked.has(id)).slice(0, FORMER_AT_ONCE);
      if (!chosen.length) break;
      for (const id of chosen) asked.add(id);
      const round = await act<FormerBrought>(context, { type: "former-bring", workspace, sessions: chosen }, "none");
      into = round;
      brought.push(...round.sessions);
      if (!named) next = (await act<FormerSessions>(context, { type: "former" }, "none")).sessions;
    }
    if (!into) {
      write("No session the previous version left on this host can be brought now: \"pikibun mesh bring\" says why for each.\n");
      return;
    }
    write(broughtText({ workspace: into.workspace, name: into.name, sessions: brought }));
    return;
  }
  if ((command === "role" && takes(3)) || (command === "leave" && takes(1))) {
    const { logs, person, workspace } = await workspaceOf(context, rest[0]!);
    const member = command === "leave" ? person : match(await logs.members(workspace), rest[1]!, item => [item.person, item.name], "member").person;
    const role = command === "leave" ? "none" : rest[2]!;
    const announced = await act<Announced>(context, { type: "role", workspace, member, role }, "dial");
    write(`${command === "leave" ? "You left the workspace" : role === "none" ? `Removed ${member}` : `${member} is now ${role}`}.\n${reached(announced)}\n`);
    return;
  }
  if (command === "hand-over" && takes(2)) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const member = match(await logs.members(workspace), rest[1]!, item => [item.person, item.name], "member").person;
    const handed = await act<Announced & { successor: string }>(context, { type: "hand-over", workspace, member, former: values.role ?? "admin" }, "dial");
    write(`The workspace continues as ${handed.successor}, whose first owner is ${member}.\n${reached(handed)}\n`);
    return;
  }
  if (command === "follow" && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    await act(context, { type: "follow", workspace, successor: rest[1]! }, "none");
    write(`This host follows ${rest[1]}.\n`);
    return;
  }
  if (command === "export" && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const path = resolve(rest[1]!);
    if (values.host !== undefined && values.session === undefined) throw new ConnectorSetupError("--host names the host that keeps a session: it goes with --session.");
    if (!(await stat(dirname(path)).catch(() => undefined))?.isDirectory()) throw new ConnectorSetupError(`${dirname(path)} isn't a folder to write the export in.`);
    const made = await act<ExportSummary>(context, { type: "export", workspace, file: path, ...(values.session === undefined ? {} : { session: values.session }),
      ...(values.host === undefined ? {} : { host: values.host }) }, "dial");
    if (made.kind === "session") {
      write(`Wrote the export of the session "${made.title}" to ${path}: ${made.entries} ${made.entries === 1 ? "entry" : "entries"} of its conversation, with its record and its activity.\n`
        + (made.left ? `Its ${made.left} earliest ${made.left === 1 ? "entry was" : "entries were"} left out: an export holds at most 24 MiB.\n` : ""));
    } else {
      write(`Wrote the export of ${made.name} to ${path}: ${counted(made.members!, "member")}, ${counted(made.operations!, "operation")} of its log, and ${counted(made.sessions!, "session")}`
        + ` listed by ${made.listed} of its ${counted(made.hosts!, "host")}.\n`
        + (made.listed! < made.hosts! ? "The hosts that didn't answer are named in it, with no sessions.\n" : ""));
    }
    write("It is JSON, which any text editor opens. Keep it where only you read it: it holds what you may read of the workspace.\n");
    return;
  }
  if (command === "import" && takes(1)) {
    const path = resolve(rest[0]!);
    const size = await stat(path).then(found => found.size, () => -1);
    if (size < 0 || size > Math.max(workspaceExportLimits.bytes, exportLimits.workspaceBytes)) throw new ConnectorSetupError(size < 0 ? `${path} can't be read.` : "That file is too large to be a workspace's export.");
    const text = await readFile(path, "utf8");
    const read = await Promise.resolve(text).then(JSON.parse).catch(() => null) as unknown;
    if (isWorkspaceExport(read)) {
      if (values.as !== undefined) throw new ConnectorSetupError("--as says who you were on a Pikibun server: a workspace's export from the mesh names its members as they are.");
      const copy = await refusing(async () => copiedWorkspace(read));
      const made = await act<{ workspace: string; settings: number; extensions: number }>(context, { type: "copy", name: copy.name, settings: copy.settings, extensions: copy.extensions }, "none");
      const short = made.workspace.slice(0, 8);
      const keys = Object.keys(copy.settings).sort();
      write(`Founded workspace ${copy.name}, with you as its first owner, as a copy of workspace ${copy.from} as it was exported on ${copy.exportedAt}.\n  ${made.workspace}\n`
        + `Carried into its log: ${counted(made.settings, "setting")} and ${counted(made.extensions, "extension")}.\n`
        + (keys.length ? `Its settings, as the file had them ("pikibun mesh setting ${short} KEY" shows one): ${keys.join(", ")}.\n` : "")
        + (copy.left.length ? `Not carried, as no log takes them: ${copy.left.join(", ")}.\n` : "")
        + "What its members offered of their own (hosts, credentials, MCP servers, documents, skills and plugins) isn't carried: each offers it again. Its sessions stay with the workspace they were made in.\n");
      importedExtensionsNote(write, short, copy.extensions);
      const { person } = await mine(context);
      const others = copy.members.filter(member => member.person !== person);
      write(others.length ? `Its ${others.length} other member${others.length === 1 ? " joins" : "s join"} by a code each ("pikibun mesh invite ${short} --role ROLE"):\n` : "It had no other member.\n");
      for (const member of others) write(`  ${member.role.padEnd(12)} ${member.name ?? "(no name)"}\n               ${member.person}\n`);
      return;
    }
    if (size > workspaceExportLimits.bytes) throw new ConnectorSetupError("That file is too large to be a workspace's export.");
    let exported;
    try { exported = parseWorkspaceExport(JSON.parse(text)); }
    catch {
      const other = await Promise.resolve(text).then(JSON.parse).catch(() => null) as { format?: unknown; server?: unknown; settings?: unknown } | null;
      if (other?.format === WORKSPACE_EXPORT_FORMAT && (other.server === undefined || other.settings === undefined)) {
        throw new ConnectorSetupError("That is a workspace's data export, which carries its data and not its members' roles. The mesh reads the file that the Pikibun server's --mesh-export writes.");
      }
      throw new ConnectorSetupError("That isn't a workspace a Pikibun server exported.");
    }
    const was = values.as === "none" ? undefined : values.as === undefined ? exported.members[0]! : match(exported.members, values.as, item => [item.id, item.login, item.name], "member in that file");
    const taken = importedSettings(exported.settings);
    const made = await act<{ workspace: string }>(context, { type: "import", name: exported.workspace.name, source: { server: exported.server, workspace: exported.workspace.id, exportedAt: exported.exportedAt },
      sections: exported.settings as Record<string, Json> }, "none");
    const folder = join(meshDirectory(context.directory), "imports");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writePrivate(join(folder, `${made.workspace}.json`), text, "replace");
    if (was) await act(context, { type: "imported", workspace: made.workspace, member: was.id, person: (await mine(context)).person }, "none");
    write(`Founded workspace ${exported.workspace.name} from ${exported.server}, with you as its first owner.\n  ${made.workspace}\n`);
    const others = exported.members.filter(member => member.id !== was?.id);
    const short = made.workspace.slice(0, 8);
    write(others.length ? `Its ${others.length}${was ? " other" : ""} member${others.length === 1 ? " joins" : "s join"} by a code each, with the role they had, which says who they were there ("pikibun mesh invite ${short} --member WHO"):\n`
      : "It had no other member.\n");
    for (const member of others) write(`  ${member.role.padEnd(12)} ${member.name}${member.login ? ` (${member.login})` : ""}\n               ${member.id}\n`);
    if (others.some(member => member.role === "owner")) write("A code admits who was its owner there as an admin: \"pikibun mesh role\" makes them an owner after.\n");
    write(was ? `You are recorded as who ${formerLabel(was)} was there: the sessions that Pikibun server made for them become yours on the hosts that give them ("pikibun mesh adopt ${short}").\n`
      : `Nobody is recorded as who you were there. "pikibun mesh imported ${short} WHO MEMBER" records who became whom.\n`);
    write(taken.carried.length ? `Carried into its log: ${taken.carried.join(", ")}.\n` : "Nothing of its settings was carried into its log.\n");
    if (taken.left.length) write(`Not carried, and kept beside this host's logs as the file had them: ${taken.left.join(", ")}.\n`);
    importedExtensionsNote(write, short, taken.extensions);
    return;
  }
  if (command === "setting" && (takes(2) || takes(3))) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    if (rest[2] === undefined) {
      const value = (await logs.store.workspace(workspace))?.settings[rest[1]!];
      write(value === undefined ? `${rest[1]} isn't set.\n` : `${JSON.stringify(value)}\n`);
      return;
    }
    let value: Json;
    try { value = JSON.parse(rest[2]) as Json; }
    catch { throw new ConnectorSetupError("A setting's value is JSON: quote text (\"\\\"readers\\\"\"), and write null to take the setting away."); }
    const announced = await act<Announced>(context, { type: "setting", workspace, key: rest[1]!, value }, "dial");
    write(`${value === null ? `Took ${rest[1]} away` : `Set ${rest[1]}`}.\n${reached(announced)}\n`);
    return;
  }
  if ((command === "share" || command === "unshare") && takes(1)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const shared = await act<{ offered: boolean; accepted: boolean }>(context, { type: "share", workspace, shared: command === "share" }, "dial");
    write(!shared.offered ? "This host takes sessions in that workspace from you alone again. The sessions others started here stay.\n"
      : shared.accepted ? "Members of that workspace whose role starts sessions may now start them on this host. They run as their owner, on this computer.\n"
        : `This host is offered to that workspace. It takes its members' sessions once an owner or admin accepts the offer ("pikibun mesh accept ${workspace.slice(0, 8)} host").\n`);
    return;
  }
  if (command === "describe" && (takes(0) || takes(1))) {
    if (values.remove && rest[0] !== undefined) throw new ConnectorSetupError("describe takes a text or --remove, not both.");
    if (rest[0] === undefined && !values.remove) {
      const { logs } = await mine(context);
      write(`${ownersWords((await logs.me()).state, logs.device).text ?? "This host has no description. \"pikibun mesh describe TEXT\" gives it one."}\n`);
      return;
    }
    const { description } = await act<{ description: string | null }>(context, { type: "describe", text: rest[0] ?? null }, "dial");
    write(description === null ? "This host has no description now, but for one a workspace's owners and admins wrote themselves.\n"
      : `This host is described as: ${description}\nSessions read that in the workspaces you are an owner or admin of, and in others once an owner or admin accepts it ("pikibun mesh describe-in WORKSPACE HOST").\n`);
    return;
  }
  if (command === "hosts" && takes(1)) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const state = await logs.store.workspace(workspace);
    const hosts = state ? await logs.describedHosts(state) : [];
    if (!hosts.length) write("Its members have no host.\n");
    for (const { device, name, person, owner, description } of hosts) {
      write(`${name}, ${owner ?? person}'s${device === logs.device ? " (this host)" : ""}\n  ${device}\n  ${description.text ? `${description.text}${description.from === "workspace" ? " (the workspace's own words)" : ""}` : "No description"}\n`
        + (description.waiting ? `  Its owner wrote, waiting for an owner or admin to accept: ${description.owners}\n` : ""));
    }
    return;
  }
  if (command === "describe-in" && (takes(2) || takes(3))) {
    if (values.remove && rest[2] !== undefined) throw new ConnectorSetupError("describe-in takes a text or --remove, not both.");
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const state = await logs.store.workspace(workspace);
    const host = match(state ? await logs.describedHosts(state) : [], rest[1]!, item => [item.device, item.name], "host");
    const owners = host.description.owners;
    if (!values.remove && rest[2] === undefined && owners === undefined) throw new ConnectorSetupError(`${host.name}'s owner wrote no description to accept. Give one: "pikibun mesh describe-in WORKSPACE HOST TEXT".`);
    const announced = await act<Announced>(context, { type: "describe-in", workspace, device: host.device, answer: values.remove ? null : rest[2] === undefined ? { accept: owners! } : { text: rest[2] } }, "dial");
    write(`${values.remove ? `Took back what this workspace said of ${host.name}` : rest[2] === undefined ? `Accepted for ${host.name}: ${owners}` : `${host.name} is described here in the workspace's own words`}.\n${reached(announced)}\n`);
    return;
  }
  if (command === "credentials" && takes(0)) {
    await mine(context);
    const kept = await new HostCredentials(meshDirectory(context.directory)).list();
    if (!kept.length) write("This host keeps no credentials: its sessions read repositories anyone may read, and push nowhere.\n");
    for (const credential of kept) {
      write(`${credential.host}, as ${credential.account}\n  ${credential.provider}${credential.repositories ? `, for ${credential.repositories.join(", ")}` : ""}, kept since ${credential.createdAt}\n  ${credential.id}\n`);
    }
    return;
  }
  if (command === "credential" && takes(1)) {
    await mine(context);
    const store = new HostCredentials(meshDirectory(context.directory));
    if (values.remove) {
      if (!(await store.list()).some(item => item.id === rest[0])) throw new ConnectorSetupError("This host keeps no credential with that ID. \"pikibun mesh credentials\" lists them.");
      const { withdrawn } = await act<{ withdrawn: number }>(context, { type: "forget", credential: rest[0]! }, "dial");
      write(`Forgot that credential. The sessions this host runs use it no more, and the hosts you trust forget it as they hear of it.${withdrawn ? ` Withdrew it from ${withdrawn} workspace${withdrawn === 1 ? "" : "s"} it was lent to.` : ""}\n`);
      return;
    }
    let token: string;
    try { token = values["token-file"] === undefined ? await input() : await readFile(resolve(values["token-file"]), "utf8"); }
    catch (error) {
      if (error instanceof ConnectorSetupError) throw error;
      throw new ConnectorSetupError("That file with the token couldn't be read.");
    }
    let kept;
    try {
      kept = await store.add({ host: rest[0]!, token, ...(values.provider === undefined ? {} : { provider: values.provider }), ...(values.account === undefined ? {} : { account: values.account }),
        ...(values.username === undefined ? {} : { username: values.username }), ...(values.repository?.length ? { repositories: values.repository } : {}) }, Date.now, (await deviceKey(context.directory)).publicKey);
      await act(context, { type: "credentials-sync" }, "dial").catch(() => undefined);
    } catch (error) {
      if (error instanceof CredentialRefused) throw new ConnectorSetupError(`${error.message}.`);
      throw error;
    }
    write(`Kept a credential for ${kept.host} as ${kept.account}${kept.repositories ? `, for ${kept.repositories.join(", ")}` : ""}.\n  ${kept.id}\n`
      + "This host uses it in the sessions it runs for you. It is a file only this computer's user reads, and it is in no log.\n"
      + (values["state-dir"] === undefined ? appHostsNote(context.directory, await appHostFolders()) : ""));
    return;
  }
  if (command === "model-keys" && takes(0)) {
    await mine(context);
    const kept = await new HostModelKeys(meshDirectory(context.directory)).list();
    if (!kept.length) write("This host keeps no model keys of yours: your sessions here run on the models Pi on it is signed in to.\n");
    for (const key of kept.map(modelKeySummary)) {
      write(`${key.name}, ${modelKeyProviderName(key.provider)}${key.kind === "subscription" ? " subscription" : ""}, …${key.hint}\n  ${key.models ? `for ${key.models.join(", ")}` : "for all its models"}, kept since ${key.createdAt}\n  ${key.id}\n`);
    }
    return;
  }
  if (command === "model-key" && (takes(1) || (rest[0] === "lend" && takes(3)))) {
    await mine(context);
    const store = new HostModelKeys(meshDirectory(context.directory));
    if (rest[0] === "lend" && takes(3)) {
      const { workspace } = await workspaceOf(context, rest[1]!);
      const found = (await store.list()).filter(item => item.id === rest[2] || (rest[2]!.length >= 4 && item.id.startsWith(rest[2]!)));
      const id = found.length === 1 ? found[0]!.id : values.withdraw && /^[0-9a-f]{16}$/.test(rest[2]!) ? rest[2]! : undefined;
      if (!id) throw new ConnectorSetupError(found.length ? "More than one of this host's model keys matches: give its ID." : "This host keeps no such model key. \"pikibun mesh model-keys\" lists them.");
      const lent = await refusing(() => act<{ offered: boolean; accepted: boolean; name?: string }>(context, { type: "model-key-lend", workspace, key: id, lent: values.withdraw !== true }, "dial"));
      write(!lent.offered ? "Withdrew that key from the workspace. It serves your own sessions only again.\n"
        : lent.accepted ? `Your hosts that keep ${lent.name ?? "that key"} now run that workspace's members' sessions on its models too. The key stays on your hosts.\n`
          : `${lent.name ?? "That key"} is offered to that workspace. Your hosts run its members' sessions on it once an owner or admin accepts the offer ("pikibun mesh accept ${workspace.slice(0, 8)} ${id.slice(0, 8)}").\n`);
      return;
    }
    if (values.remove) {
      if (!(await store.get(rest[0]!))) throw new ConnectorSetupError("This host keeps no model key with that ID. \"pikibun mesh model-keys\" lists them.");
      const { withdrawn } = await refusing(() => act<{ withdrawn: number }>(context, { type: "model-key-forget", key: rest[0]! }, "dial"));
      write(`Forgot that key. No session runs on it from its next request, and the hosts you trust forget it as they hear of it.${withdrawn ? ` Withdrew it from ${withdrawn} workspace${withdrawn === 1 ? "" : "s"} it was lent to.` : ""}\n`);
      return;
    }
    let key: string;
    try { key = values["key-file"] === undefined ? await input() : await readFile(resolve(values["key-file"]), "utf8"); }
    catch (error) {
      if (error instanceof ConnectorSetupError) throw new ConnectorSetupError("Give the key on standard input, or name a file that holds it with --key-file.");
      throw new ConnectorSetupError("That file with the key couldn't be read.");
    }
    let kept;
    try {
      kept = await store.add({ provider: rest[0]!, key, ...(values.name === undefined ? {} : { name: values.name }), ...(values.model?.length ? { models: values.model } : {}) },
        Date.now, (await deviceKey(context.directory)).publicKey);
      await act(context, { type: "credentials-sync" }, "dial").catch(() => undefined);
    } catch (error) {
      if (error instanceof ModelKeyRefused) throw new ConnectorSetupError(`${error.message}.`);
      throw error;
    }
    const summary = modelKeySummary(kept);
    write(`Kept ${summary.name}, ${summary.kind === "subscription" ? "a subscription" : "a key"} for ${modelKeyProviderName(summary.provider)}, for ${keyedModels(kept).length} of its models.\n  ${summary.id}\n`
      + "This host runs your own sessions on them, beside Pi's, and passes the key to the hosts you trust. It is a file only this computer's user reads, and it is in no log.\n");
    return;
  }
  if (command === "host" && (takes(0) || takes(2))) {
    if (takes(2)) {
      let value: Json;
      try { value = JSON.parse(rest[1]!) as Json; }
      catch { throw new ConnectorSetupError(`A setting's value is JSON: true, 600, "owner" or {"mode":"off"}, not ${rest[1]!.slice(0, 60)}`); }
      await refusing(() => act(context, { type: "host-config", change: { [rest[0]!]: value } }, "none"));
      write(value === null ? `${rest[0]} follows your profile again. Sessions on this host pick it up within a minute.\n` : `Set ${rest[0]}. Sessions on this host pick it up within a minute.\n`);
      return;
    }
    const described = await act<{ config: Record<string, unknown>; models?: { provider: string; modelId: string }[]; disabledModels?: { provider: string; modelId: string }[]; disabled?: string[];
      profile?: { follows: string[]; overrides: string[] } }>(context, { type: "host" }, "none");
    write("This host's settings (\"pikibun mesh host NAME VALUE\" changes one):\n");
    for (const [name, value] of Object.entries(described.config)) {
      const from = described.profile?.follows.includes(name) ? "  (your profile's)" : described.profile?.overrides.includes(name) ? "  (this host's own, not your profile's)" : "";
      write(`  ${name.padEnd(24)} ${JSON.stringify(value)}${from}\n`);
    }
    if (described.models) write(`It offers ${described.models.length} model${described.models.length === 1 ? "" : "s"}${described.models.length ? `: ${described.models.map(model => `${model.provider}/${model.modelId}`).join(", ")}` : ""}.\n`);
    const off = described.disabledModels?.map(model => `${model.provider}/${model.modelId}`) ?? described.disabled ?? [];
    if (off.length) write(`Turned off: ${off.join(", ")}.\n`);
    const grants = (described as { grants?: { workspace: string; person?: string; hostSessions?: true; expiresAt?: string }[] }).grants ?? [];
    for (const grant of grants) {
      write(`Host commands: ${grant.person ? grant.person.slice(0, 8) : "every member"} of workspace ${grant.workspace.slice(0, 8)}${grant.hostSessions ? ", with sessions on the host" : ""}${grant.expiresAt ? `, until ${grant.expiresAt}` : ""}.\n`);
    }
    return;
  }
  if (command === "host-commands" && (takes(1) || takes(2))) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const member = takes(2) ? match(await logs.members(workspace), rest[1]!, item => [item.person, item.name], "member") : undefined;
    const whom = member ? (member.name ?? member.person.slice(0, 8)) : "every member of that workspace";
    const days = values.days === undefined ? undefined : whole(values.days, 7, "days", 3650);
    const { grants } = await refusing(() => act<{ grants: unknown[] }>(context, { type: "host-grant", workspace, ...(member ? { person: member.person } : {}),
      ...(values.remove ? { remove: true } : {}), ...(values.sessions ? { hostSessions: true } : {}), ...(days ? { expiresAt: new Date(Date.now() + days * 86_400_000).toISOString() } : {}) }, "none"));
    write(values.remove ? `${member ? `${whom} runs` : "The members of that workspace run"} no host commands here by that grant any more. This host keeps ${grants.length} grant${grants.length === 1 ? "" : "s"}.\n`
      : `${whom[0]!.toUpperCase()}${whom.slice(1)} may run host commands on this computer in their own sessions and messages, outside the sandbox, as its user${values.sessions ? ", and start sessions directly on it" : ""}${days ? `, for ${days} day${days === 1 ? "" : "s"}` : ""}.\n`
        + "It counts while this host is shared with that workspace and they aren't a viewer of it. \"pikibun mesh host-commands WORKSPACE [MEMBER] --remove\" takes it back.\n");
    return;
  }
  if (command === "model" && takes(2)) {
    const slash = rest[0]!.indexOf("/");
    if (slash < 1 || slash === rest[0]!.length - 1 || (rest[1] !== "on" && rest[1] !== "off")) throw new ConnectorSetupError("model takes PROVIDER/MODEL and on or off.");
    await refusing(() => act(context, { type: "host-model", provider: rest[0]!.slice(0, slash), modelId: rest[0]!.slice(slash + 1), enabled: rest[1] === "on" }, "none"));
    write(rest[1] === "on" ? `This host offers ${rest[0]} again.\n` : `This host no longer offers ${rest[0]}: no new session or message can use it here.\n`);
    return;
  }
  if (command === "trust" && (takes(0) || takes(1))) {
    const { logs } = await mine(context);
    const { state } = await logs.me();
    const hosts = state.devices.filter(item => item.kind === "host");
    const device = rest[0] === undefined ? undefined : match(hosts, rest[0], item => [item.key, item.name], "host of yours").key;
    const { trusted } = await act<{ trusted: string[] }>(context, { type: "trust", ...(device ? { device } : {}), trusted: values.untrust !== true }, "dial");
    const named = (key: string) => hosts.find(item => item.key === key)?.name ?? key.slice(0, 8);
    write(values.untrust
      ? `You no longer trust ${device ? named(device) : "this host"} with your credentials. It forgets the ones another host gave it when it hears of this.\n`
      : `You trust ${device ? named(device) : "this host"} with your credentials. ${trusted.length > 1 ? `${trusted.map(named).join(", ")} now pass them to each other.` : "It is the only host you trust, so there is none to pass them to yet."}\n`);
    return;
  }
  if (command === "serve" && takes(1)) {
    const { logs, person } = await mine(context);
    const hosts = new Map<string, string>();
    for (const workspace of await logs.workspaces()) {
      for (const member of await logs.people(workspace.id)) {
        if (member === person) continue;
        const user = await logs.store.user(member);
        const owner = typeof user?.settings.name === "string" ? user.settings.name : member.slice(0, 8);
        for (const device of user?.devices ?? []) if (device.kind === "host") hosts.set(device.key, `${device.name}, ${owner}'s`);
      }
    }
    const kept = servedHosts((await logs.me()).state);
    const device = values.stop && kept.includes(rest[0]!) ? rest[0]! : match([...hosts.keys(), ...(values.stop ? kept : [])], rest[0]!, item => [item], "host of someone you share a workspace with");
    await act(context, { type: "serve", device, served: values.stop !== true }, "dial");
    write(values.stop ? `Your credentials no longer serve your sessions on ${hosts.get(device) ?? device.slice(0, 8)}. Those sessions read what anyone may read there, and push nowhere.\n`
      : `Your credentials now serve your own sessions on ${hosts.get(device) ?? device.slice(0, 8)}: that host asks one of yours, which keeps the tokens.\n`);
    return;
  }
  if (command === "served" && takes(0)) {
    const { logs } = await mine(context);
    const { state } = await logs.me();
    const kept = servedHosts(state);
    const browserOnly = servedFromBrowserOnly(state);
    if (!kept.length) write("Your credentials serve your sessions on your own hosts only.\n");
    for (const device of kept) write(`${device}\n`);
    if (browserOnly.length) write("Named only from a browser, which your hosts no longer count: confirm each with pikibun mesh serve HOST, or from the app.\n");
    for (const device of browserOnly) write(`${device}\n`);
    return;
  }
  if (command === "trusted" && takes(0)) {
    const { logs } = await mine(context);
    const { state } = await logs.me();
    const trusted = trustedHosts(state);
    const browserOnly = trustedFromBrowserOnly(state);
    if (!trusted.length) write("You trust none of your hosts with your credentials: each keeps the ones it was given, and passes them on to none.\n");
    for (const device of state.devices) if (trusted.includes(device.key)) write(`${device.name}\n  ${device.key}\n`);
    if (browserOnly.length) write("Trusted only from a browser, which your hosts no longer count: confirm each with pikibun mesh trust HOST, or from the app.\n");
    for (const device of state.devices) if (browserOnly.includes(device.key)) write(`${device.name}\n  ${device.key}\n`);
    return;
  }
  if (command === "lend" && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const kept = await new HostCredentials(meshDirectory(context.directory)).list();
    const found = kept.filter(item => item.id === rest[1] || (rest[1]!.length >= 4 && item.id.startsWith(rest[1]!)) || item.host === rest[1]!.toLowerCase());
    if (values.withdraw && !found.length && /^[0-9a-f]{16}$/.test(rest[1]!)) found.push({ id: rest[1]!, provider: "git", host: "", account: "", token: "", createdAt: "" });
    if (found.length !== 1) throw new ConnectorSetupError(found.length ? "More than one of this host's credentials matches: give its ID." : "This host keeps no such credential. \"pikibun mesh credentials\" lists them.");
    const credential = found[0]!;
    if (values.withdraw) {
      await act(context, { type: "lend", workspace, credential: { id: credential.id }, lent: false }, "dial");
      write("Withdrew that credential from the workspace. This host uses it for your own sessions only again.\n");
      return;
    }
    const lent = await act<{ accepted: boolean }>(context, { type: "lend", workspace, lent: true, credential: {
      id: credential.id, provider: credential.provider, host: credential.host, account: credential.account, ...(credential.repositories ? { repositories: credential.repositories } : {}), writes: values["read-only"] !== true,
    } }, "dial");
    const does = values["read-only"] ? "to clone" : "to clone and to push their sessions' branches";
    write(lent.accepted ? `This host now uses your credential for ${credential.host} in the sessions it runs for that workspace's members, ${does}. The token stays here.\n`
      : `Your credential for ${credential.host} is offered to that workspace, ${does}. This host uses it for its other members once an owner or admin accepts the offer ("pikibun mesh accept ${workspace.slice(0, 8)} ${credential.id.slice(0, 8)}").\n`);
    return;
  }
  if (command === "repositories" && takes(1)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const { repositories } = await act<{ repositories: MeshRepository[] }>(context, { type: "repository", workspace }, "none");
    if (!repositories.length) write("It has no repositories: its sessions start with an empty worktree and clone nothing.\n");
    for (const repository of repositories) write(`${meshRepositoryRemote(repository)}\n  ${repository.provider}${repository.ref ? `, at ${repository.ref}` : ""}${repository.lfs ? ", with Git LFS" : ""}\n  ${repository.id}\n`);
    return;
  }
  if (command === "repository" && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    if (values.remove) {
      const removed = await act<Announced & { repository: MeshRepository }>(context, { type: "repository", workspace, remove: rest[1]! }, "dial");
      write(`Removed ${meshRepositoryRemote(removed.repository)}. Sessions that cloned it keep what they have, and read and push it no more.\n${reached(removed)}\n`);
      return;
    }
    const added = await act<Announced & { repository: MeshRepository }>(context, { type: "repository", workspace,
      add: { address: rest[1]!, ...(values.provider === undefined ? {} : { provider: values.provider }), ...(values.ref === undefined ? {} : { ref: values.ref }), ...(values.lfs ? { lfs: true } : {}) } }, "dial");
    write(`Added ${meshRepositoryRemote(added.repository)}. This workspace's sessions clone it through their host, which reads it without a credential until it holds one.\n${reached(added)}\n`);
    return;
  }
  if (command === "network" && rest.length >= 1) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const said = (policy: NetworkPolicy) => (policy.mode === "open" ? "any public host" : policy.mode === "off" ? "nothing"
      : `${policy.domains.join(", ") || "no domain"}${policy.packageRegistries ? ", and the package registries" : ""}`);
    if (rest.length === 1) {
      write(`Beside its repositories, its sandboxed sessions reach ${said(workspaceNetwork((await logs.store.workspace(workspace))?.settings ?? {}))}.\n`);
      return;
    }
    const mode = rest[1]!;
    if (!(networkModes as readonly string[]).includes(mode) || (mode !== "allowlist" && rest.length > 2)) throw new ConnectorSetupError("A workspace's network is open, off, or allowlist followed by its domains.");
    const set = await act<Announced & { policy: NetworkPolicy }>(context, { type: "network", workspace,
      policy: { mode, domains: mode === "allowlist" ? rest.slice(2).map(domain => domain.toLowerCase()) : [], packageRegistries: mode === "off" ? false : values["no-registries"] !== true } }, "dial");
    write(`Beside its repositories, its sandboxed sessions now reach ${said(set.policy)}. Running sessions pick that up within a minute.\n${reached(set)}\n`);
    return;
  }
  if (command === "relays" && rest.length >= 1) {
    const { logs, workspace } = await workspaceOf(context, rest[0]!);
    const shown = (relays: readonly string[]) => relays.map(url => relayDescription(url)).join(", ");
    if (rest.length === 1 && !values.clear && !values.none) {
      const { relays, chosen } = workspaceRelaysOf((await logs.store.workspace(workspace))?.settings[WORKSPACE_RELAYS_SETTING]);
      write(!relays.length ? "It names no relays: its members' devices use iroh's public relays, or those another of their workspaces names.\n"
        : `Every device of its members is reached through ${shown(relays)}${chosen ? "" : ", the default"}.\n`);
      const status = await runningHost(context.directory);
      if (status) write(`This host is reached ${status.address.relay ? `through ${relayDescription(status.address.relay)}` : "through no relay"}.\n`);
      return;
    }
    if ((values.clear || values.none) && rest.length > 1) throw new ConnectorSetupError(`relays WORKSPACE --${values.clear ? "clear" : "none"} takes no relay.`);
    if (values.clear && values.none) throw new ConnectorSetupError("Choose --clear, for the default relay, or --none, for no relay.");
    const given = values.none ? [] : rest.slice(1);
    const problem = values.clear ? undefined : workspaceRelaysProblem(given, { local: values.local === true });
    if (problem) throw new ConnectorSetupError(`${problem}.`.replace(/\.\.$/, "."));
    const value = values.clear ? null : workspaceRelaysValue(given);
    const announced = await act<Announced>(context, { type: "setting", workspace, key: WORKSPACE_RELAYS_SETTING, value }, "dial");
    const said = !value ? `Every device of its members is reached through ${shown(DEFAULT_WORKSPACE_RELAYS)}, the default, again from when it hears of this, within a minute while it runs.`
      : !value.relays.length ? "It names no relays: its members' devices use iroh's public relays, or those another of their workspaces names, from when they hear of this."
        : `Every device of its members is reached through ${shown(value.relays)} from when it hears of this, within a minute while it runs. Each relay must let the workspace's members through.`
          + (value.relays.some(localRelay) ? ` A device uses a relay on a local network only where it was started with ${LOCAL_RELAYS_ENV}=on; the others leave it out.` : "");
    write(`${said}\n${reached(announced)}\n`);
    return;
  }
  if (command === "offers" && takes(1)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const all = (await act<{ offers: (WorkspaceOffer & { memberName: string | null; byName?: string | null })[] }>(context, { type: "offers", workspace }, "none")).offers;
    const offers = all.filter(offer => !offeredExtension(offer) && !offeredBundle(offer));
    if (!offers.length) write(`Its members offer it no host and no credential.${all.length ? " \"pikibun mesh extensions\" lists its extensions, and \"pikibun mesh skills\" its skills and plugins." : ""}\n`);
    for (const offer of offers) {
      const host = offeredHost(offer);
      const credential = offeredCredential(offer);
      const lentMcp = offeredMcp(offer);
      const lentSource = offeredSource(offer);
      const what = lentSource ? `${documentKindNames[lentSource.provider]} ${lentSource.type} ${JSON.stringify(lentSource.title)}, read as source ${lentSource.id}` : lentMcp ? `MCP server ${lentMcp.name}, at ${lentMcp.origin}, whose tools start with ${lentMcp.prefix}_` : host ? `host ${host}` : credential ? `credential for ${credential.host} as ${credential.account}, ${credential.writes ? "to clone and push" : "to clone"}${credential.repositories ? `, for ${credential.repositories.join(", ")}` : ""}` : offer.name;
      write(`${what}\n  offered by ${offer.memberName ?? offer.member.slice(0, 8)}, ${offer.answer ? `${offer.answer} by ${offer.byName ?? offer.by?.slice(0, 8)}` : "not answered"}\n  ${offer.id}\n`);
    }
    return;
  }
  if (command === "extensions" && takes(1)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const { offers } = await act<{ offers: (WorkspaceOffer & { memberName: string | null; byName?: string | null })[] }>(context, { type: "offers", workspace }, "none");
    const found = offers.flatMap(offer => { const extension = offeredExtension(offer); return extension ? [{ offer, extension }] : []; });
    if (!found.length) write("Its members offer it no extension, so its sessions have Pikibun's own tools as they come.\n");
    for (const { offer, extension } of found.sort((left, right) => (left.extension.source < right.extension.source ? -1 : 1))) {
      const settings = Object.keys(extension.settings).length ? `, with ${Object.entries(extension.settings).map(([key, value]) => `${key}=${String(value)}`).join(", ")}` : "";
      write(`${extension.source}${settings}\n  offered by ${offer.memberName ?? offer.member.slice(0, 8)}, ${offer.answer ? `${offer.answer} by ${offer.byName ?? offer.by?.slice(0, 8)}` : "not answered"}\n  ${offer.id}\n`);
    }
    return;
  }
  if (command === "extension" && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const settings: Record<string, string | boolean> = {};
    for (const item of values.set ?? []) {
      const at = item.indexOf("=");
      if (at < 1) throw new ConnectorSetupError("A setting is given as --set name=value.");
      const value = item.slice(at + 1);
      settings[item.slice(0, at)] = value === "true" ? true : value === "false" ? false : value;
    }
    const offered = await act<{ offered: boolean; accepted: boolean; extension?: { source: string } }>(context, {
      type: "extension", workspace, offered: values.withdraw !== true,
      extension: { source: rest[1]!, tools: "automatic", settings, ...(values.integrity === undefined ? {} : { integrity: values.integrity }) },
    }, "dial");
    write(!offered.offered ? "Withdrew that extension from the workspace.\n"
      : offered.accepted ? `Sessions of that workspace now run ${offered.extension?.source ?? rest[1]} on the hosts that have it.\n`
        : `${offered.extension?.source ?? rest[1]} is offered to that workspace. Its sessions run it once an owner or admin accepts the offer ("pikibun mesh accept").\n`);
    return;
  }
  if (command === "mcp") {
    await mine(context);
    const mcp = <T>(action: "mcp" | "mcp-add" | "mcp-remove" | "mcp-discover" | "mcp-read-only" | "mcp-use" | "mcp-sign-in" | "mcp-sign-in-finish", body?: Json) => refusing(() => act<T>(context, { type: "mcp", action, ...(body === undefined ? {} : { body }) }, "none"));
    const listed = async () => (await mcp<{ servers: McpSummary[] }>("mcp")).servers;
    const named = async (text: string) => {
      const found = (await listed()).filter(item => item.id === text || item.name.toLowerCase() === text.toLowerCase());
      if (found.length !== 1) throw new ConnectorSetupError("This host keeps no MCP server by that name. \"pikibun mesh mcp\" lists them.");
      return found[0]!;
    };
    const shown = (server: McpSummary) => {
      const how = server.signIn === "oauth" ? "signed in with OAuth" : server.signIn === "none" ? "no sign-in" : `signs in with ${server.headerNames.join(", ")}`;
      write(`${server.name}\n  ${server.url}, ${how}\n  ${server.error ? `could not list its tools: ${server.error}` : `${server.tools.length} tool${server.tools.length === 1 ? "" : "s"}${server.tools.length ? `: ${server.tools.map(tool => `${tool.name}${tool.readOnly ? " (reads)" : ""}`).join(", ")}` : ""}`}\n  ${server.ownSessions ? "used in your own sessions, in every workspace\n  " : ""}${server.id}\n`);
    };
    const [sub, ...more] = rest;
    if (sub === undefined) {
      const servers = await listed();
      if (!servers.length) write("This host keeps no MCP server. \"pikibun mesh mcp add NAME URL\" keeps one.\n");
      for (const server of servers) shown(server);
      return;
    }
    if (sub === "add" && more.length === 2) {
      const secret = async (): Promise<string> => {
        try { return (values["token-file"] === undefined ? await input() : await readFile(resolve(values["token-file"]), "utf8")).trim(); }
        catch (error) {
          if (error instanceof ConnectorSetupError) throw new ConnectorSetupError("Give its token on standard input, name a file that holds it with --token-file, or say how else it signs in: --oauth, --header NAME or --no-sign-in.");
          throw new ConnectorSetupError("That file couldn't be read.");
        }
      };
      const signIn: Json = values.oauth ? { method: "oauth" } : values["no-sign-in"] ? { method: "none" }
        : values.header !== undefined ? { method: "header", name: values.header, value: await secret() } : { method: "token", token: await secret() };
      const added = (await mcp<{ server: McpSummary }>("mcp-add", { name: more[0]!, url: more[1]!, signIn })).server;
      write(values.oauth ? `Kept ${added.name}. Sign in to it next: pikibun mesh mcp sign-in ${added.name}\n` : "Kept it. What it signs in with is a file only this computer's user reads, and it is in no log.\n");
      if (!values.oauth) shown(added);
      return;
    }
    if (sub === "sign-in" && more.length === 1) {
      const server = await named(more[0]!);
      if (values.address !== undefined) {
        shown((await mcp<{ server: McpSummary }>("mcp-sign-in-finish", { id: server.id, address: values.address })).server);
        return;
      }
      if (!await runningHost(context.directory)) throw new ConnectorSetupError("Start this host first (\"pikibun connect\", or the app's host): the page you sign in on comes back to it.");
      const started = await mcp<{ url: string; redirect: string }>("mcp-sign-in", { id: server.id });
      write(`Open this address and sign in:\n\n${started.url}\n\nThe page then goes to ${started.redirect}, on this computer. Where your browser is on another one, that page doesn't load: copy its whole address and run\n  pikibun mesh mcp sign-in ${server.name} --address 'THE ADDRESS'\n`);
      const deadline = Date.now() + Math.min(context.waitMs, 10 * 60_000);
      while (Date.now() < deadline) {
        await delay(1_000);
        const now = await named(server.name);
        if (now.signIn === "oauth" && now.discoveredAt !== server.discoveredAt) { write("Signed in.\n"); shown(now); return; }
      }
      write("Nobody signed in yet. The address works for ten minutes from when it was shown.\n");
      return;
    }
    if (sub === "tools" && more.length === 1) {
      const server = await named(more[0]!);
      const found = (await mcp<{ server: McpSummary }>("mcp-discover", { id: server.id })).server;
      shown(values.reads ? (await mcp<{ server: McpSummary }>("mcp-read-only", { id: server.id, tools: values.reads })).server : found);
      return;
    }
    if (sub === "use" && more.length === 1) {
      const server = await named(more[0]!);
      const now = (await mcp<{ server: McpSummary }>("mcp-use", { id: server.id, on: values.off !== true })).server;
      write(now.ownSessions ? `Your own sessions now have ${now.name}'s tools, named ${mcpPrefix(now.name)}_..., in every workspace. Only messages you send and your own sessions' schedules run them, each through this host. The sign-in stays here.\n`
        : `Your own sessions no longer use ${now.name}. Workspaces it is lent to still do.\n`);
      return;
    }
    if (sub === "remove" && more.length === 1) {
      const server = await named(more[0]!);
      const removed = await refusing(() => act<{ withdrawn: number }>(context, { type: "mcp", action: "mcp-remove", body: { id: server.id } }, "dial"));
      write(`Forgot ${server.name} and what it signed in with.${removed.withdrawn ? ` Withdrew it from ${removed.withdrawn} workspace${removed.withdrawn === 1 ? "" : "s"} it was lent to.` : ""}\n`);
      return;
    }
    if (sub === "lend" && more.length === 2) {
      const { workspace } = await workspaceOf(context, more[0]!);
      const lent = await act<{ offered: boolean; accepted: boolean; name?: string; prefix?: string }>(context, { type: "mcp-lend", workspace, name: more[1]!, lent: values.withdraw !== true }, "dial");
      write(!lent.offered ? "Withdrew that MCP server from the workspace. Its sessions lose its tools as their hosts hear of it.\n"
        : lent.accepted ? `Sessions of that workspace now have ${lent.name}'s tools, named ${lent.prefix}_..., each called through this host. The sign-in stays here.\n`
          : `${lent.name} is offered to that workspace. Its sessions have its tools once an owner or admin accepts the offer ("pikibun mesh accept ${workspace.slice(0, 8)} ${lent.name}").\n`);
      return;
    }
    throw new ConnectorSetupError("An MCP server is kept (mcp add NAME URL), signed in to (mcp sign-in NAME), asked for its tools (mcp tools NAME), used in your own sessions (mcp use NAME), lent (mcp lend WORKSPACE NAME) or forgotten (mcp remove NAME).");
  }
  if (command === "sources" && takes(0)) {
    await mine(context);
    const { accounts } = await refusing(() => act<{ accounts: SourceAccount[] }>(context, { type: "source", action: "sources" }, "none"));
    if (!accounts.length) write("This host keeps no document account. \"pikibun mesh source notion\" keeps one, as do google-drive and feishu.\n");
    for (const account of accounts) write(`${documentKindNames[account.provider]}: ${account.name}\n  kept since ${account.createdAt}\n`);
    return;
  }
  if (command === "source" && rest.length >= 1) {
    await mine(context);
    if (rest[0] === "lend" && rest.length === 4) {
      const { workspace } = await workspaceOf(context, rest[1]!);
      const lent = await act<{ offered: boolean; accepted: boolean; source?: LentSource }>(context, { type: "source-lend", workspace, provider: rest[2]!, target: rest[3]!, lent: values.withdraw !== true }, "dial");
      write(!lent.offered ? "Withdrew that document from the workspace. Its sessions read it no more.\n"
        : lent.accepted ? `Sessions of that workspace now read ${JSON.stringify(lent.source?.title)} with source_read, as source ${lent.source?.id}, through this host. The account stays here.\n`
          : `${JSON.stringify(lent.source?.title)} is offered to that workspace. Its sessions read it once an owner or admin accepts the offer ("pikibun mesh accept ${workspace.slice(0, 8)} ${lent.source?.id}").\n`);
      return;
    }
    const provider = rest[0] as DocumentKind;
    if (values.remove && takes(1)) {
      const removed = await refusing(() => act<{ withdrawn: number }>(context, { type: "source", action: "source-remove", body: { provider } }, "dial"));
      write(`Forgot that account.${removed.withdrawn ? ` Withdrew ${removed.withdrawn} document${removed.withdrawn === 1 ? "" : "s"} it read from the workspaces they were lent to.` : ""}\n`);
      return;
    }
    if (!(provider === "feishu" ? takes(2) : takes(1))) throw new ConnectorSetupError("A document account is kept as: source notion, source google-drive, or source feishu APP_ID, each with its secret on standard input or in --token-file.");
    let secret: string;
    try { secret = (values["token-file"] === undefined ? await input() : await readFile(resolve(values["token-file"]), "utf8")).trim(); }
    catch (error) {
      if (error instanceof ConnectorSetupError) throw new ConnectorSetupError("Give the account's secret on standard input, or name a file that holds it with --token-file.");
      throw new ConnectorSetupError("That file couldn't be read.");
    }
    const body: Json = provider === "notion" ? { provider, token: secret } : provider === "google-drive" ? { provider, key: secret } : { provider, appId: rest[1] ?? "", appSecret: secret, domain: values.lark ? "lark" : "feishu" };
    const kept = (await refusing(() => act<{ account: SourceAccount }>(context, { type: "source", action: "source-connect", body }, "none"))).account;
    write(`Kept ${documentKindNames[kept.provider]}: ${kept.name}. Its secret is a file only this computer's user reads, and it is in no log.\n`);
    return;
  }
  if (command === "backups" && takes(0)) {
    await mine(context);
    const { backups } = await act<{ backups: { id: string; sessionId: string; title: string; size: number; createdAt: string; from: string; storage: string; conversationOnly?: true }[] }>(context, { type: "backups" }, "none");
    if (!backups.length) write("This host keeps no backup. A session's owner backs it up from the app, to a host of their own.\n");
    for (const backup of backups) {
      write(`${backup.title}\n  ${backup.conversationOnly ? "its conversation only, " : ""}${Math.ceil(backup.size / 1024)} KB, made ${backup.createdAt} on host ${backup.from.slice(0, 8)}, saved ${backup.storage === "host" ? "in this host's own state" : backup.storage === "s3" ? "in its S3 bucket" : "in its folder"}\n  ${backup.id}\n`);
    }
    return;
  }
  if (command === "backups" && rest[0] === "bring" && takes(1)) {
    await mine(context);
    const brought = await refusing(() => act<{ keys: number; found: number; added: number; refused: number; storage: StorageShown }>(context, { type: "backups-bring" }, "none"));
    write(`Looked ${storageSaid(brought.storage)} with ${counted(brought.keys, "backup key")}: ${counted(brought.found, "backup")} listed there, ${brought.added} of them new to this host.\n`
      + (brought.refused ? `${brought.refused === 1 ? "One key's list" : `${brought.refused} keys' lists`} there couldn't be read or didn't open: changed where it was saved, or the folder or bucket didn't answer.\n` : "")
      + (brought.added ? "\"pikibun mesh backups\" lists them, and the app restores them.\n"
        : brought.keys < 2 ? "A backup of you made on the host that saved them holds its key: restore this host from it (\"pikibun mesh restore\" or \"pikibun mesh account restore\") to bring them in.\n" : ""));
    return;
  }
  if (command === "storage" && rest.length <= 2) {
    await mine(context);
    if (!rest.length) {
      const { storage } = await act<{ storage: StorageShown }>(context, { type: "storage" }, "none");
      write(`This host saves the backups it keeps ${storageSaid(storage)}.\n${storageLost(storage)}`);
      return;
    }
    let storage: Json;
    if (rest[0] === "host" && takes(1)) storage = null;
    else if (rest[0] === "folder" && takes(2)) storage = { kind: "filesystem", directory: rest[1]! };
    else if (rest[0] === "s3" && takes(2)) {
      if (values["access-key"] === undefined) throw new ConnectorSetupError("An S3 bucket is used with an access key: give it with --access-key, and its secret key on standard input or with --token-file.");
      let secret: string;
      try { secret = (values["token-file"] === undefined ? await input() : await readFile(resolve(values["token-file"]), "utf8")).trim(); }
      catch (error) {
        if (error instanceof ConnectorSetupError) throw new ConnectorSetupError("Give the secret key on standard input, or name a file that holds it with --token-file.");
        throw new ConnectorSetupError("That file with the secret key couldn't be read.");
      }
      storage = { kind: "s3", bucket: rest[1]!, region: values.region ?? "us-east-1", accessKeyId: values["access-key"], secretAccessKey: secret,
        ...(values.endpoint === undefined ? {} : { endpoint: values.endpoint }), ...(values.prefix === undefined ? {} : { prefix: values.prefix }) };
    } else throw new ConnectorSetupError("A host saves backups in a folder (storage folder PATH), an S3 bucket (storage s3 BUCKET) or its own state (storage host).");
    const set = await refusing(() => act<{ storage: StorageShown }>(context, { type: "storage", storage }, "none"));
    write(`This host now saves the backups it keeps ${storageSaid(set.storage)}. The ones it made before stay where they were saved.\n${storageLost(set.storage)}`);
    return;
  }
  if (command === "skills" && takes(1)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const { offers } = await act<{ offers: (WorkspaceOffer & { memberName: string | null; byName?: string | null })[] }>(context, { type: "offers", workspace }, "none");
    const found = offers.flatMap(offer => { const bundle = offeredBundle(offer); return bundle ? [{ offer, bundle }] : []; });
    if (!found.length) write("Its members offer it no skill and no plugin: its sessions have the skills of their repositories and of the workspace's extensions.\n");
    for (const { offer, bundle } of found.sort((left, right) => (left.bundle.name < right.bundle.name ? -1 : 1))) {
      const holds = bundle.kind === "plugin" ? `, with ${bundle.skills.map(skill => skill.name).join(", ")}` : "";
      write(`${bundle.kind} ${bundle.name}${holds}\n  ${bundle.description}\n  offered by ${offer.memberName ?? offer.member.slice(0, 8)}, ${offer.answer ? `${offer.answer} by ${offer.byName ?? offer.by?.slice(0, 8)}` : "not answered"}\n  ${offer.id}\n`);
    }
    return;
  }
  if (command === "library" && (takes(0) || (rest[0] === "add" && takes(2)) || (rest[0] === "remove" && takes(2)))) {
    type Listed = { id: string; kind: BundleKind; name: string; description: string; skills: { name: string }[] };
    if (!rest.length) {
      const { items } = await act<{ items: Listed[] }>(context, { type: "library", action: "library" }, "none");
      if (!items.length) write("Your library holds no skill and no plugin: \"pikibun mesh library add FOLDER\" adds one, which every session of yours then has.\n");
      for (const item of items) {
        write(`${item.kind} ${item.name}${item.kind === "plugin" ? `, with ${item.skills.map(skill => skill.name).join(", ")}` : ""}\n  ${item.description}\n  ${item.id}\n`);
      }
      return;
    }
    if (rest[0] === "remove") {
      const { items } = await act<{ items: Listed[] }>(context, { type: "library", action: "library" }, "none");
      const named = rest[1]!;
      const found = items.filter(item => item.id === named || item.name.toLowerCase() === named.toLowerCase());
      if (found.length !== 1) throw new ConnectorSetupError(found.length ? "A skill and a plugin have that name: give its ID (pikibun mesh library)." : "Your library holds no skill or plugin of that name on this host.");
      await act(context, { type: "library", action: "library-remove", body: { id: found[0]!.id } }, "dial");
      write(`Took the ${found[0]!.kind} ${found[0]!.name} out of your library. Your sessions lose it as your hosts hear of it.\n`);
      return;
    }
    const folder = resolve(rest[1]!);
    const kind: BundleKind = values.plugin ? "plugin" : "skill";
    let files;
    try { files = await readBundleDirectory(folder); }
    catch (error) {
      if (error instanceof BundleRefused) throw new ConnectorSetupError(`${error.message}.`);
      throw new ConnectorSetupError("That folder couldn't be read.");
    }
    const { item } = await act<{ item: Listed }>(context, { type: "library", action: "library-add", body: { kind, name: values.name ?? basename(folder), files } as unknown as Json }, "dial");
    write(`Your library now has the ${kind} ${item.name}. Every session of yours has it, on each of your hosts once it has its files from this one.\n`);
    return;
  }
  if ((command === "templates" && takes(0)) || (command === "template" && ((rest[0] === "save" && takes(3)) || (rest[0] === "use" && takes(3)) || (rest[0] === "remove" && takes(2))))) {
    const listed = async () => (await act<{ templates: TemplateSummary[] }>(context, { type: "templates", action: "templates" }, "none")).templates;
    const named = async (given: string) => {
      const found = (await listed()).filter(item => item.id === given || item.name.toLowerCase() === given.toLowerCase());
      if (!found.length) throw new ConnectorSetupError("You keep no template of that name on this host (pikibun mesh templates).");
      return found[0]!;
    };
    if (command === "templates") {
      const templates = await listed();
      if (!templates.length) write("You keep no workspace template: \"pikibun mesh template save WORKSPACE NAME\" saves one.\n");
      for (const item of templates) {
        write(`${item.name}, from ${item.from.name} on ${item.addedAt.slice(0, 10)}: ${counted(item.settings.length, "setting")} and ${counted(item.extensions.length, "extension")}\n  ${item.id}\n`);
      }
      return;
    }
    if (rest[0] === "save") {
      const { workspace } = await workspaceOf(context, rest[1]!);
      const { template } = await act<{ template: TemplateSummary }>(context, { type: "templates", action: "template-save", body: { workspace, name: rest[2]! } }, "dial");
      write(`Saved ${template.name}, from ${template.from.name}: ${counted(template.settings.length, "setting")} and ${counted(template.extensions.length, "extension")}. Your other hosts get it as they hear of it.\n`
        + (template.settings.length ? `Its settings: ${template.settings.join(", ")}.\n` : ""));
      return;
    }
    const template = await named(rest[1]!);
    if (rest[0] === "remove") {
      await act(context, { type: "templates", action: "template-remove", body: { id: template.id } }, "dial");
      write(`Removed the template ${template.name}. Workspaces started from it stay as they are.\n`);
      return;
    }
    const made = await act<{ workspace: string; settings: number; extensions: number }>(context, { type: "templates", action: "template-use", body: { id: template.id, name: rest[2]! } }, "none");
    write(`Founded workspace ${rest[2]!}, with you as its first owner, as a copy of the template ${template.name}.\n  ${made.workspace}\n`
      + `Carried into its log: ${counted(made.settings, "setting")} and ${counted(made.extensions, "extension")}, with the extensions on or off as they were. Members join by a code each ("pikibun mesh invite ${made.workspace.slice(0, 8)} --role ROLE").\n`);
    return;
  }
  if ((command === "skill" || command === "plugin") && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const kind: BundleKind = command;
    if (values.withdraw) {
      await act(context, { type: "bundle", workspace, kind, name: rest[1]!, offered: false }, "dial");
      write(`Withdrew that ${kind} from the workspace. Its sessions lose it as their hosts hear of it.\n`);
      return;
    }
    const folder = resolve(rest[1]!);
    let files;
    try { files = await readBundleDirectory(folder); }
    catch (error) {
      if (error instanceof BundleRefused) throw new ConnectorSetupError(`${error.message}.`);
      throw new ConnectorSetupError("That folder couldn't be read.");
    }
    const offered = await act<{ accepted: boolean; bundle?: OfferedBundle }>(context, { type: "bundle", workspace, kind, name: values.name ?? basename(folder), files, offered: true }, "dial");
    const named = offered.bundle?.name ?? values.name ?? basename(folder);
    write(offered.accepted ? `Sessions of that workspace now have the ${kind} ${named}, on each host once it has fetched its files from this one.\n`
      : `The ${kind} ${named} is offered to that workspace. Its sessions have it once an owner or admin accepts the offer ("pikibun mesh accept ${workspace.slice(0, 8)} ${named}").\n`);
    return;
  }
  if ((command === "accept" || command === "disable" || command === "disallow") && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const answer = command === "accept" ? "accepted" : command === "disable" ? "disabled" : "disallowed";
    const named = rest[1] === "host" ? "host." : rest[1]!;
    const answered = await act<Announced & { offer: WorkspaceOffer }>(context, { type: "answer", workspace, offer: named, answer }, "dial");
    write(`${answer === "accepted" ? "Accepted" : answer === "disabled" ? "Disabled" : "Disallowed"} ${offeredHost(answered.offer) ? `host ${offeredHost(answered.offer)}`
      : offeredCredential(answered.offer) ? `the credential for ${offeredCredential(answered.offer)!.host} as ${offeredCredential(answered.offer)!.account}`
        : offeredExtension(answered.offer) ? `the extension ${offeredExtension(answered.offer)!.source}`
          : offeredBundle(answered.offer) ? `the ${offeredBundle(answered.offer)!.kind} ${offeredBundle(answered.offer)!.name}`
            : offeredMcp(answered.offer) ? `the MCP server ${offeredMcp(answered.offer)!.name}`
            : offeredModelKey(answered.offer) ? `the model key ${offeredModelKey(answered.offer)!.name}, for ${modelKeyProviderName(offeredModelKey(answered.offer)!.provider)}`
              : offeredSource(answered.offer) ? `the ${documentKindNames[offeredSource(answered.offer)!.provider]} ${offeredSource(answered.offer)!.type} ${JSON.stringify(offeredSource(answered.offer)!.title)}` : answered.offer.name}.\n${reached(answered)}\n`);
    return;
  }
  if (command === "sessions" && takes(1)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    const found = await act<{ sessions: MeshSessionSummary[]; creates?: boolean; models?: MeshModel[]; device: string }>(context,
      { type: "hosted", workspace, ...(values.host === undefined ? {} : { host: values.host }) }, values.host === undefined ? "none" : "dial");
    write(`Host ${found.device} keeps ${found.sessions.length} session${found.sessions.length === 1 ? "" : "s"} of that workspace${found.sessions.length ? ":" : "."}\n`);
    for (const session of found.sessions) write(`  ${session.title}\n    ${session.id}, started ${session.createdAt} by ${session.owner}, on ${session.model.provider}/${session.model.modelId}\n`);
    if (found.creates !== undefined) {
      write(found.creates ? `It takes sessions from you, on ${found.models?.map(model => `${model.provider}/${model.modelId}`).join(", ") || "no model"}.\n`
        : "It takes no session from you: its person hasn't offered it to this workspace, no owner or admin accepted that, or your role starts none.\n");
    }
    return;
  }
  if (command === "allowed" && takes(0)) {
    await mine(context);
    if (values.forget) {
      const { forgotten } = await act<{ forgotten: number }>(context, { type: "allowed", forget: true }, "none");
      write(`Forgot ${forgotten} of them.\n`);
      return;
    }
    const { allowed, kept } = await act<{ allowed: Refused[]; kept?: Allowance[] }>(context, { type: "allowed", ...(values.all ? { all: true } : {}) }, "none");
    if (values.all) {
      write(kept?.length ? `What this host allowed in the last seven days, most recent first, by the hour (${kept.length}):\n` : "This host keeps nothing it allowed in the last seven days.\n");
      for (const item of kept ?? []) write(keptLine(item));
      write(allowed.length ? `\nWhat its logs, as merged since, refuse (${allowed.length}):\n` : "\nIts logs refuse nothing it allowed in the last seven days.\n");
    } else if (!allowed.length) write("Nothing: this host's logs refuse nothing it allowed in the last seven days.\n");
    for (const item of allowed) write(allowedLine(item));
    return;
  }
  if (command === "rename" && takes(2)) {
    const { workspace } = await workspaceOf(context, rest[0]!);
    await act(context, { type: "rename", workspace, name: rest[1]! }, "none");
    write(`The workspace is now named ${rest[1]}.\n`);
    return;
  }
  if (command === "token" && takes(0)) {
    if (values.off && (values.new || values.keep)) throw new ConnectorSetupError("--off turns the token off: it goes with neither --new nor --keep.");
    await mine(context);
    const change = values.new || values.keep ? "new" as const : values.off ? "off" as const : undefined;
    const made = await act<{ token: string | null; expiresAt?: string; code?: string }>(context, { type: "host-token", ...(change ? { change } : {}), ...(values.keep ? { keep: true } : {}) }, "none");
    write(tokenText(made.token, made.code, change, made.expiresAt));
    return;
  }
  if (command === "discover" && takes(0)) {
    const seconds = whole(values.timeout, 1, "timeout", 30);
    const targets = (values.at ?? []).map(named);
    const unknown = targets.find(item => nearbyTarget(item) === null);
    if (unknown !== undefined) throw new ConnectorSetupError(`--at takes an address or a name, such as 192.168.1.20 or my-pc.tailnet.ts.net; this isn't one: ${unknown.slice(0, 100)}`);
    write("Looking on this computer's networks" + (values["no-tailscale"] ? "" : ", and at the Tailscale peers it lists") + (targets.length ? `, and at ${targets.join(", ")}` : "") + "...\n");
    const found = await discover({ named: targets, tailscale: values["no-tailscale"] !== true, timeoutMs: seconds * 1000 });
    const own = await reader(context.directory).then(async kept => (kept ? new Set((await kept.logs.me()).state.devices.map(device => device.key)) : new Set<string>()), () => new Set<string>());
    write(discoveredText(found, own, meshInterfaces(networkInterfaces())));
    return;
  }
  throw new ConnectorSetupError(`Unknown mesh command: ${[command, ...rest].join(" ")}. Run "pikibun mesh --help".`);
}
