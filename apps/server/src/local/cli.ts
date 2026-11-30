import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assertConnectorPlatform, assertPrerequisites, checkPrerequisites, loadConnectorModels } from '../../../runner/src/connect-setup.js';
import { confirmUnsandboxed, KEPT_IN_SANDBOX, LEAVING_SANDBOX, promptHidden, resourceConfig } from '../../../runner/src/connect-cli.js';
import { acquireRunnerLease, RunnerLeaseBusyError } from '../../../runner/src/lease.js';
import { ConnectorSetupError } from '../../../runner/src/protocol.js';
import { identityDirectory } from '../../../runner/src/identity.js';
import { ConfigurationError } from '../config.js';
import { openDatabase, type Database } from '../db/index.js';
import { migrationsDirectory, readMigrations } from '../db/migrations.js';
import { exportWorkspacesForMesh, MeshExportError, meshExportReport, meshExportRequest } from '../mesh-export.js';
import { startLocalHost, type LocalHost, type LocalHostOptions } from './host.js';
import { githubOAuthAppInstructions, LOCAL_ORIGIN_HOST, LocalServerError, startLocalServer } from './launch.js';
import { readNewPassword } from '../password-accounts-cli.js';
import { defaultLocalStateDir, LocalStateError, peekLocalState, sharedOrigin, validGitHubApp, type GitHubOAuthApp, type SharedConfig } from './state.js';
import { openLocalStateTakingOver } from './discovery.js';
import { DEFAULT_LISTEN, describeListen, LISTEN_ALL, parseListen, resolveListen } from './listen.js';

const HELP = `Usage: pikibun serve [options]

Run Pikibun on this computer, for yourself: the server and its web app on
http://127.0.0.1:7878, listening on every network interface unless --listen
says otherwise, and this computer as the host that runs your sessions. No
account at a Pikibun service, and no GitHub sign-in, is needed.

Each run prints a private sign-in link: open it to sign in as this Pikibun's
owner, the only account that can sign in. The Pikibun app signs you in itself.
Everything is kept in the state directory; later runs need no options.

Options:
  --port PORT              Listen on PORT (default 7878; remembered)
  --listen WHERE           Where it listens (remembered): all (the default:
                           every network interface), loopback (this computer
                           only), or network interfaces and addresses such as
                           tailscale0 or 192.168.1.20 (comma-separated or
                           repeated; this computer's loopback is always
                           included)
  --no-host                Serve only: run no sessions on this computer (pair
                           other machines with \`pikibun connect\` instead)
  --unsafe-no-sandbox      Run agent work directly on this computer without
                           isolation (macOS or Linux without bubblewrap); asks
                           for confirmation
  --sessions-leave-sandbox With --unsafe-no-sandbox, also open the sessions here
                           that last ran in a sandbox: they then run directly on
                           this computer too. Without it they are refused
  --state-dir PATH         Private state (default ~/.local/share/pikibun/server)
  --stdio                  Run for the Pikibun app, which starts this command
                           itself and talks to it over stdin and stdout (JSON
                           lines); takes only --state-dir besides
  --help                   Show this help

Share it with others (a full multi-user server, from the same data):
  --share                  Serve others at a public HTTPS address, through a TLS
                           proxy or tunnel you run (Caddy, Tailscale Serve,
                           Cloudflare Tunnel); the settings below are remembered,
                           so later runs need only --share
  --public-origin URL      The address people open, https://... (required once)
  --admin USER_ID          An administrator, github:12345 or password:alice
                           (repeatable; required once). The first with an
                           account owns this computer's host
  --trust-proxy            Honor the proxy's X-Forwarded-Proto/-Host
  --signup MODE            Who may create an account: invite (default), open
                           or off
  --password-auth          Also sign in with usernames and passwords
  --create-admin USERNAME  Create the listed administrator password:USERNAME
                           (or give the owner you were alone its first
                           password); asks for it at a hidden prompt
  --github-client-id ID    Also sign in with GitHub, through your OAuth app
                           whose callback is
                           <public origin>/api/auth/github/callback
                           (remembered); its secret is asked at a hidden
                           prompt, or read from PIKIBUN_GITHUB_CLIENT_SECRET

Move to the mesh (docs/design/mesh.md):
  --mesh-export DIRECTORY  Write one file for each workspace this Pikibun keeps,
                           with its members, their roles and its settings but
                           no credential, into DIRECTORY, and stop: it starts
                           nothing, and reads while Pikibun runs too. Takes
                           only --workspace and --state-dir besides
  --workspace ID           With --mesh-export: that workspace alone, also one
                           that was deleted

This computer as the host, as with \`pikibun connect\`:
  --pi-agent-dir PATH      Pi config/auth directory (default: Pi's own)
  --model PROVIDER/MODEL   Offer this configured Pi model (repeatable)
  --resources PATH         Resource configuration JSON for sandboxed bash

Development:
  --test-mode              Also accept test sign-ins for 24 hours, with the secret
                           it prints
  --allow-faux             Offer Pi's deterministic fixture model; needs
                           --test-mode
  --allow-test-shell       Fixture shell opt-in; requires --allow-faux
`;

async function githubApp(clientId: string, origin: string): Promise<GitHubOAuthApp> {
  const interactive = process.stdin.isTTY && process.stderr.isTTY;
  const fromEnvironment = process.env.PIKIBUN_GITHUB_CLIENT_SECRET?.trim();
  if (!fromEnvironment && interactive) process.stderr.write(`\n${githubOAuthAppInstructions(origin)}\n`);
  const clientSecret = fromEnvironment || (interactive ? (await promptHidden('Client secret (hidden): ', 'Entering the client secret', 'client secret')).trim() : '');
  if (!clientSecret) throw new ConnectorSetupError('The GitHub OAuth app needs its client secret: type it at the prompt or set PIKIBUN_GITHUB_CLIENT_SECRET.');
  const app = { clientId, clientSecret };
  if (!validGitHubApp(app)) throw new ConnectorSetupError("That doesn't look like a GitHub OAuth app's client ID and secret.");
  return app;
}

async function hostOptions(values: Record<string, string | boolean | string[] | undefined>): Promise<LocalHostOptions> {
  const unsandboxed = values['unsafe-no-sandbox'] === true;
  assertConnectorPlatform();
  if (process.platform === 'darwin' && !unsandboxed) {
    throw new ConnectorSetupError('macOS has no isolated sandbox for agent work. Re-run with --unsafe-no-sandbox and read its warning, or with --no-host to serve only.');
  }
  const sessionsLeaveSandbox = values['sessions-leave-sandbox'] === true;
  if (sessionsLeaveSandbox && !unsandboxed) throw new ConnectorSetupError('--sessions-leave-sandbox goes with --unsafe-no-sandbox: it lets sessions that last ran in a sandbox run without one.');
  if (unsandboxed && values.resources) throw new ConnectorSetupError('--resources configures Linux sandbox limits and cannot be combined with --unsafe-no-sandbox.');
  if (values['allow-test-shell'] && !values['allow-faux']) throw new ConnectorSetupError('--allow-test-shell requires --allow-faux.');
  assertPrerequisites(await checkPrerequisites(unsandboxed), unsandboxed, ' Without bubblewrap you can run --unsafe-no-sandbox instead (read its warning first), or --no-host to serve only.');
  const models = (values.model as string[] | undefined)?.map(reference => {
    const slash = reference.indexOf('/');
    if (slash < 1 || slash === reference.length - 1) throw new ConnectorSetupError('--model expects PROVIDER/MODEL.');
    return { provider: reference.slice(0, slash), modelId: reference.slice(slash + 1) };
  });
  const localModels = await loadConnectorModels({ allowFaux: values['allow-faux'] === true, piAgentDir: values['pi-agent-dir'] as string | undefined, models });
  const resources = typeof values.resources === 'string' ? await resourceConfig(values.resources) : undefined;
  if (unsandboxed) await confirmUnsandboxed();
  if (unsandboxed) process.stderr.write(`${sessionsLeaveSandbox ? LEAVING_SANDBOX : KEPT_IN_SANDBOX}\n`);
  return {
    localModels, unsandboxed, sessionsLeaveSandbox, resources, allowFaux: values['allow-faux'] === true, allowTestShell: values['allow-test-shell'] === true, identityDir: identityDirectory(),
    onStatus: (status, reason) => { process.stderr.write(`This computer: ${status}${reason ? ` (${reason})` : ''}\n`); },
    onWarning: (warning, detail) => { process.stderr.write(warning === 'identity-unavailable' ? `Your identity couldn't be read or made (${detail}), so this host's private sessions aren't portable until it can.\n` : 'Some resource domains are unavailable; commands stay limited to the sessions that may run them without limits.\n'); },
  };
}

export function listenChoice(values: readonly string[]): string[] {
  const listen = parseListen(values);
  const resolved = resolveListen(listen);
  if (!resolved.ok) throw new ConnectorSetupError(`--listen: ${resolved.error}`);
  return listen;
}

async function migrationsPending(db: Database): Promise<boolean> {
  const files = await readMigrations(migrationsDirectory(db.provider));
  let applied: { name: string }[];
  try { applied = await db.query<{ name: string }>('SELECT name FROM schema_migrations').all(); } catch { return true; }
  const names = new Set(applied.map(row => row.name));
  return files.some(file => !names.has(file.name));
}

export async function localMeshExport(stateDir: string, argv: readonly string[]): Promise<{ text: string; ok: boolean }> {
  let stopped: (() => Promise<void>) | undefined;
  try {
    const request = meshExportRequest(argv);
    if (!request) throw new MeshExportError('--mesh-export DIRECTORY names the directory to write into.');
    const database = join(resolve(stateDir), 'pikibun.sqlite');
    const state = existsSync(database) ? await peekLocalState(stateDir) : undefined;
    if (!state) throw new MeshExportError(`No Pikibun keeps its data in ${resolve(stateDir)}: name the state directory of the one to export with --state-dir.`);
    stopped = await acquireRunnerLease(resolve(stateDir), () => {}).catch((error: unknown) => {
      if (error instanceof RunnerLeaseBusyError) return undefined;
      throw new MeshExportError('The local server state could not be locked: this needs flock (Linux, util-linux) or lockf (macOS).');
    });
    const db = await openDatabase(`sqlite://${database}`);
    try {
      if (stopped) await db.migrate();
      else if (await migrationsPending(db)) {
        throw new MeshExportError(`The Pikibun running from ${resolve(stateDir)} is an older release, whose data this one would update to read it: stop it or update it, then export.`);
      }
      return meshExportReport(await exportWorkspacesForMesh(db, state.shared?.origin ?? `http://${LOCAL_ORIGIN_HOST}:${state.port}`, request), '');
    } finally {
      await db.close();
    }
  } catch (error) {
    if (error instanceof MeshExportError || error instanceof LocalStateError) throw new ConnectorSetupError(error.message.replace(/^./, first => first.toUpperCase()));
    throw error;
  } finally {
    await stopped?.();
  }
}

export function sharedSettings(saved: SharedConfig | undefined, values: {
  'public-origin'?: string; admin?: string[]; 'trust-proxy'?: boolean; signup?: string; 'password-auth'?: boolean;
}): Omit<SharedConfig, 'github'> {
  const origin = values['public-origin'] ?? saved?.origin;
  if (!origin) throw new ConnectorSetupError('--share needs --public-origin https://... the first time: the address people open, served by your TLS proxy or tunnel.');
  const parsed = sharedOrigin(origin);
  if (!parsed.ok) throw new ConnectorSetupError(`--public-origin: ${parsed.error}`);
  const admins = values.admin ?? saved?.admins;
  if (!admins?.length) throw new ConnectorSetupError('--share needs --admin USER_ID the first time (github:12345, which https://api.github.com/users/<login> shows as id, or password:alice).');
  const signup = values.signup ?? saved?.signup ?? 'invite';
  if (signup !== 'open' && signup !== 'invite' && signup !== 'off') throw new ConnectorSetupError('--signup must be open, invite or off.');
  return { origin: parsed.origin, admins, signup, trustProxy: values['trust-proxy'] ?? saved?.trustProxy ?? false,
    passwordAuth: values['password-auth'] ?? saved?.passwordAuth ?? false };
}

export async function serveMain(args = process.argv.slice(2)): Promise<void> {
  if (args.includes('--stdio') && !args.includes('--help')) {
    const { runAppServer } = await import('./app-server.js');
    try { runAppServer(args); }
    catch (error) { throw error instanceof ConnectorSetupError ? error : new ConnectorSetupError('pikibun serve --stdio takes only --state-dir. Run "pikibun serve --help".'); }
    return;
  }
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: {
    help: { type: 'boolean' }, port: { type: 'string' }, 'github-client-id': { type: 'string' }, 'no-host': { type: 'boolean' },
    'unsafe-no-sandbox': { type: 'boolean' }, 'sessions-leave-sandbox': { type: 'boolean' }, 'state-dir': { type: 'string' }, 'pi-agent-dir': { type: 'string' },
    model: { type: 'string', multiple: true }, resources: { type: 'string' },
    'allow-faux': { type: 'boolean' }, 'allow-test-shell': { type: 'boolean' }, 'test-mode': { type: 'boolean' },
    share: { type: 'boolean' }, 'public-origin': { type: 'string' }, admin: { type: 'string', multiple: true }, listen: { type: 'string', multiple: true },
    'trust-proxy': { type: 'boolean' }, signup: { type: 'string' }, 'password-auth': { type: 'boolean' }, 'create-admin': { type: 'string' },
    'mesh-export': { type: 'string' }, workspace: { type: 'string' },
  } });
  if (values.help) { process.stdout.write(HELP); return; }
  if (values['mesh-export'] !== undefined || values.workspace !== undefined) {
    const other = Object.keys(values).find(name => !['mesh-export', 'workspace', 'state-dir'].includes(name));
    if (other) throw new ConnectorSetupError(`--mesh-export writes the workspaces' files and stops: it takes only --workspace and --state-dir, not --${other}.`);
    const report = await localMeshExport(values['state-dir'] ?? defaultLocalStateDir(), [
      ...(values['mesh-export'] !== undefined ? ['--mesh-export', values['mesh-export']] : []), ...(values.workspace !== undefined ? ['--workspace', values.workspace] : []),
    ]);
    if (!report.ok) throw new ConnectorSetupError(report.text.trimEnd());
    process.stdout.write(report.text);
    return;
  }
  const share = values.share === true;
  const shareOnly = ['public-origin', 'admin', 'trust-proxy', 'signup', 'password-auth', 'create-admin', 'github-client-id'] as const;
  const misplaced = shareOnly.find(name => values[name] !== undefined);
  if (!share && misplaced) {
    throw new ConnectorSetupError(misplaced === 'github-client-id' ? '--github-client-id needs --share: for yourself alone, Pikibun signs you in without GitHub.' : `--${misplaced} needs --share.`);
  }
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) throw new ConnectorSetupError('--port must be a number from 1024 to 65535.');
  const listen = values.listen === undefined ? undefined : listenChoice(values.listen);
  if (values['allow-faux'] && !values['test-mode']) throw new ConnectorSetupError('--allow-faux needs --test-mode: a server outside test mode offers no fixture models.');
  const stateDir = values['state-dir'] ?? defaultLocalStateDir();
  let server;
  let host: LocalHost | undefined;
  try {
    const existing = await peekLocalState(stateDir);
    const shared = share ? sharedSettings(existing?.shared, values) : undefined;
    const github = shared && values['github-client-id'] ? await githubApp(values['github-client-id'], shared.origin) : undefined;
    if (values['create-admin'] && !values['create-admin'].trim()) throw new ConnectorSetupError('--create-admin needs a username.');
    const hostSetup = values['no-host'] ? undefined : await hostOptions(values);
    const { state, release } = await openLocalStateTakingOver(stateDir, {
      ...(shared ? { shared: { ...shared, ...(github ? { github } : {}) } } : {}), ...(port ? { port } : {}), ...(listen ? { listen } : {}),
    });
    const testSecret = values['test-mode'] ? Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url') : undefined;
    server = await startLocalServer({ stateDir, state, release, mode: shared ? 'shared' : 'local', ...(testSecret ? { extraEnv: {
      TEST_AUTH_ENABLED: 'true', TEST_AUTH_SECRET: testSecret, TEST_AUTH_EXPIRES_AT: new Date(Date.now() + 24 * 3600_000).toISOString() } } : {}) });
    if (shared) {
      process.stderr.write(`\nPikibun is shared at ${server.origin}, listening on ${server.listening.join(', ')}.\n`
        + `Point your TLS proxy or tunnel for ${server.origin} at ${server.listening.map(url => url.replace('0.0.0.0', '<this computer>')).join(' or ')}.\n`
        + `Administrators: ${state.shared!.admins.join(', ')}. New accounts: ${state.shared!.signup}.\n`
        + ((state.listen ?? DEFAULT_LISTEN)[0] === LISTEN_ALL ? 'Its plain HTTP port is open on every network interface: with your proxy on this computer, --listen loopback keeps others from reaching it but through the proxy.\n' : ''));
      if (values['create-admin']) process.stderr.write(`${await server.createAdmin(values['create-admin'].trim(), await readNewPassword())}\n`);
    } else {
      process.stderr.write(`\nPikibun is running at ${server.origin}, listening on ${server.listening.join(', ')} (${describeListen(state.listen ?? DEFAULT_LISTEN)}; choose with --listen).\n`
        + `Sign in as its owner with this link. It signs in whoever opens it, so keep it private:\n  ${server.signInUrl()}\n`);
    }
    if (testSecret) process.stderr.write(`Test mode for 24 hours. Test sign-in secret: ${testSecret}\n`);
    if (hostSetup) {
      host = startLocalHost(server, stateDir, { ...hostSetup, onWaiting: () => process.stderr.write('This computer becomes your host once you have signed in.\n') });
      host.started.catch((error: unknown) => {
        process.stderr.write(error instanceof ConnectorSetupError ? `This computer could not become the host: ${error.message}\n`
          : error instanceof Error && error.name === 'AbortError' ? '' : 'This computer could not become the host. Check its Pi configuration and prerequisites.\n');
      });
    } else {
      process.stderr.write('No host on this computer (--no-host): pair one in Settings › Hosts.\n');
    }
  } catch (error) {
    await server?.close().catch(() => {});
    if (error instanceof LocalStateError || error instanceof LocalServerError || error instanceof ConfigurationError) throw new ConnectorSetupError(error.message);
    throw error;
  }
  const stopped = Promise.withResolvers<void>();
  const stop = () => stopped.resolve();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try { await stopped.promise; }
  finally {
    process.off('SIGINT', stop); process.off('SIGTERM', stop);
    process.stderr.write('Stopping Pikibun…\n');
    await host?.stop().catch(() => {});
    await server.close();
  }
}
