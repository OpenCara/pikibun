import { ConfigurationError, defaultDatabaseUrl, loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { passwordCommand, PasswordCommandError, readNewPassword, runPasswordCommand, type PasswordCommand } from './password-accounts-cli.js';
import { migrateWhenReachable, startServer } from './serve.js';

if (process.argv.includes('--migrate-only')) {
  const db = await openDatabase(process.env.DATABASE_URL || defaultDatabaseUrl);
  try { await migrateWhenReachable(db); } finally { await db.close(); }
  console.log(`pikibun: migrations applied (${db.provider})`);
  process.exit(0);
}

function writeOut(text: string): Promise<void> {
  return new Promise((resolve, reject) => { process.stdout.write(text, error => (error ? reject(error) : resolve())); });
}

const GONE = ['--mesh-export', '--dump', '--dump-session', '--dump-workspace', '--import-dump'];
const commandLine = process.argv.slice(2);
const gone = commandLine.find(argument => GONE.some(flag => argument === flag || argument.startsWith(`${flag}=`)));
if (gone) {
  console.error(`pikibun: ${gone.split('=')[0]} went with the Pikibun server's workspaces and sessions, which are on their hosts now. The last release that has them writes a workspace's export for "pikibun mesh import".`);
  process.exit(2);
}
let accountCommand: PasswordCommand | null = null;
try {
  accountCommand = passwordCommand(commandLine);
} catch (error) {
  if (!(error instanceof PasswordCommandError)) throw error;
  console.error(`pikibun: ${error.message}`);
  process.exit(2);
}

if (accountCommand) {
  const db = await openDatabase(process.env.DATABASE_URL || defaultDatabaseUrl);
  let failure: string | null = null;
  let outcome = '';
  try {
    await migrateWhenReachable(db);
    outcome = `${await runPasswordCommand(db, process.env, accountCommand, readNewPassword)}\n`;
  } catch (error) {
    if (!(error instanceof PasswordCommandError)) throw error;
    failure = error.message;
  } finally {
    await db.close();
  }
  if (failure !== null) {
    console.error(`pikibun: ${failure}`);
    process.exit(1);
  }
  await writeOut(outcome);
  process.exit(0);
}

let config;
try {
  config = await loadConfig();
} catch (error) {
  if (!(error instanceof ConfigurationError)) throw error;
  console.error(`pikibun: ${error.message}`);
  process.exit(1);
}
const { env, staticDir, trustProxy, webApp } = config;
const server = await startServer(config);
const listening = server.addresses.map(address => `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`).join(', ');
console.log(`pikibun: listening on ${listening} (database=${env.DB.provider}, static=${webApp ? staticDir : 'off, the console alone'}, trustProxy=${trustProxy})`);

let stopping = false;
void server.lost.then(() => {
  if (stopping) return;
  stopping = true;
  process.exit(1);
});
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`pikibun: ${signal} received, shutting down`);
  const forced = setTimeout(() => process.exit(1), 10_000);
  forced.unref();
  await server.close();
  process.exit(0);
}
process.on('SIGTERM', signal => { void shutdown(signal); });
process.on('SIGINT', signal => { void shutdown(signal); });
