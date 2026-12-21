import { connectMain } from "../../../apps/runner/src/connect-cli.js";
import { cacheMain } from "../../../apps/runner/src/cache-cli.js";
import { extensionsMain } from "../../../apps/runner/src/extensions-cli.js";
import { hostMain } from "../../../apps/runner/src/host-cli.js";
import { meshMain } from "../../../apps/runner/src/mesh-cli.js";
import { ConnectorSetupError } from "../../../apps/runner/src/protocol.js";
import { withholdProgramResumeToken } from "../../../apps/runner/src/program-resume.js";
import packageJson from "../package.json" with { type: "json" };
import { tuiMain } from "./tui.js";

const USAGE = `Usage: pikibun <command> [options]

Commands:
  connect     Run this computer as a Pikibun host, in Pikibun's peer-to-peer
              network: it keeps your logs and runs your sessions
  mesh        This host's identity, devices, workspaces, credentials and
              offers, and whether another host can be reached
  cache       List or prune this host's repository cache
  extensions  Add, list or remove this host's extensions
  host        This computer's host for the Pikibun app, which runs it itself
              (host --stdio)
  tui         Pikibun in this terminal: your workspaces, sessions and their chats
              (@pikibun/tui, which it runs from npm when it isn't installed)

Options:
  --help      Show this help
  --version   Show the installed version

Run "pikibun connect --help" or "pikibun mesh --help" for their options.
`;

const GONE: Record<string, string> = {
  console: "pikibun console served the mesh's console on this computer, which the app does now: each workspace's page, under Overview → Network. On a host without the app: \"pikibun mesh peers\", \"peer\", \"requests\", \"link\", \"admit\" and \"refuse\".",
  serve: "pikibun serve ran a Pikibun server on this computer, which Pikibun no longer has. \"pikibun connect\" runs this computer as a host, and the Pikibun app or \"pikibun tui\" is where you use it.",
  identity: "pikibun identity kept the key that signed a private workspace on a Pikibun server. Your identity is a log your devices keep now: \"pikibun mesh status\", \"pikibun mesh devices\" and \"pikibun mesh recovery\".",
};

const ENDPOINT_EXIT_GRACE_MS = 5_000;

withholdProgramResumeToken();
const [command, ...args] = process.argv.slice(2);
const run = command === "connect" ? connectMain : command === "cache" ? cacheMain : command === "extensions" ? extensionsMain : command === "mesh" ? meshMain
  : command === "host" ? hostMain : command === "tui" ? tuiMain : undefined;
if (run) {
  run(args).catch((error: unknown) => {
    process.stderr.write(error instanceof ConnectorSetupError
      ? `${error.message}\n`
      : command === "tui" ? "Pikibun's terminal app didn't start. Check pikibun tui --help, and that npm can install @pikibun/tui.\n"
      : "The command failed. Check --help, this host's private state, local Pi configuration and sandbox prerequisites.\n");
    process.exitCode = 1;
  }).finally(() => {
    if (command === "connect" || command === "mesh" || (command === "host" && args.includes("--check"))) setTimeout(() => process.exit(), ENDPOINT_EXIT_GRACE_MS).unref();
  });
} else if (command === "--version" || command === "-v") {
  process.stdout.write(`${packageJson.version}\n`);
} else if (command === undefined || command === "--help" || command === "-h" || command === "help") {
  process.stdout.write(USAGE);
} else if (Object.hasOwn(GONE, command)) {
  process.stderr.write(`${GONE[command]}\n`);
  process.exitCode = 2;
} else {
  process.stderr.write(`Unknown command: ${command}\n\n${USAGE}`);
  process.exitCode = 2;
}
