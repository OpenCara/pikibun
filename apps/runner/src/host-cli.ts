import { runAppHost } from "./app-host.js";
import { checkHost, UNKNOWN_HOST_OPTION } from "./host-check.js";
import { ConnectorSetupError } from "./protocol.js";

const HELP = `Usage: pikibun host --stdio [--state-dir PATH]
       pikibun host --check [--state-dir PATH]

Runs this computer's host for the Pikibun app, which starts this command itself and
talks to it over stdin and stdout (JSON lines): it starts and stops this computer's
host, makes it a device of the app's identity by a code the app gives it, and signs Pi
in to providers as the app asks. To run this computer's host from a terminal instead,
run "pikibun connect".

Options:
  --stdio            Requests on stdin, events on stdout (required to serve)
  --check            Check that this version of pikibun starts here, without serving:
                     read the host's configuration and load the extensions built into
                     pikibun, then exit (1 with what failed). The app runs it on a new
                     version before it stops its hosts for it
  --state-dir PATH   The host's private state (default ~/.local/share/pikibun/connector,
                     shared with "pikibun connect": only one of them runs at a time)
  --help             Show this help
`;

export async function hostMain(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) { process.stdout.write(HELP); return; }
  if (args.includes("--check")) { process.stdout.write(`${await checkHost(args)}\n`); return; }
  if (!args.includes("--stdio")) throw new ConnectorSetupError("pikibun host is run by the Pikibun app, over --stdio. To run this computer's host from a terminal, run \"pikibun connect\".");
  try { runAppHost(args); }
  catch { throw new ConnectorSetupError(UNKNOWN_HOST_OPTION); }
}
