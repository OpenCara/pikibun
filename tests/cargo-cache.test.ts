import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, ".github/actions/cargo/r2.sh");
const unix = process.platform !== "win32";

async function save(event: string, ref: string): Promise<{ output: string; calls: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), "pikibun-r2-"));
  try {
    const bin = join(dir, "bin");
    const cargo = join(dir, "cargo");
    const temp = join(dir, "temp");
    const calls = join(dir, "calls");
    await mkdir(bin);
    await mkdir(join(cargo, "targets/shared-deps"), { recursive: true });
    await mkdir(temp);
    await writeFile(join(cargo, "targets/shared-deps/libserde-0123456789abcdef.rlib"), "built");
    await writeFile(calls, "");
    const fakes: Record<string, string> = {
      aws: `#!/bin/sh\necho "aws $*" >> "${calls}"\n`,
      zstd: `#!/bin/sh\nout=""\nwhile [ $# -gt 0 ]; do if [ "$1" = -o ]; then out="$2"; shift; fi; shift; done\ncat > /dev/null\n[ -n "$out" ] && printf packed > "$out"\nexit 0\n`,
    };
    for (const [name, body] of Object.entries(fakes)) {
      await writeFile(join(bin, name), body);
      await chmod(join(bin, name), 0o755);
    }
    const run = spawnSync("bash", [script, "save"], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: dir, CARGO_HOME: cargo, RUNNER_TEMP: temp, GITHUB_ENV: join(dir, "env"),
        AWS_ACCESS_KEY_ID: "key", AWS_SECRET_ACCESS_KEY: "secret", ENDPOINT: "https://r2.example", BUCKET: "cache",
        CARGO_CACHE_KEY: "cargo-v3-Linux-X64-release-app-linux-abc-202612-def", CARGO_CACHE_PREFIX: "cargo-v3-Linux-X64-release-app-linux-abc-202612-",
        GITHUB_EVENT_NAME: event, GITHUB_REF: ref,
      },
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    return { output: run.stdout, calls: (await readFile(calls, "utf8")).split("\n").filter(Boolean) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const uploads = (calls: string[]) => calls.filter(call => call.includes(" s3 cp ") && call.includes("s3://cache/cargo/"));

test("a pull request's run saves nothing to the Rust cache that releases restore", { skip: !unix }, async () => {
  for (const [event, ref] of [["pull_request", "refs/pull/701/merge"], ["pull_request_target", "refs/heads/main"], ["workflow_dispatch", "refs/heads/feature"], ["push", "refs/heads/feature"]]) {
    const { output, calls } = await save(event!, ref!);
    assert.deepEqual(calls, [], `${event} on ${ref}`);
    assert.match(output, /Not saving: only runs on main or a tag write the cache/);
  }
});

test("runs on main and on a tag save the cache", { skip: !unix }, async () => {
  for (const [event, ref] of [["push", "refs/heads/main"], ["schedule", "refs/heads/main"], ["push", "refs/tags/app-v1.2.3"], ["workflow_dispatch", "refs/tags/app-v1.2.3"]]) {
    const { calls } = await save(event!, ref!);
    assert.equal(uploads(calls).length, 1, `${event} on ${ref}: ${calls.join("; ")}`);
  }
});

test("the save step gets the bucket's keys only on runs that may save", async () => {
  const action = await readFile(join(root, ".github/actions/cargo/save/action.yml"), "utf8");
  const trusted = "github.event_name != 'pull_request' && github.event_name != 'pull_request_target' && (github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/'))";
  for (const line of action.split("\n")) {
    const plain = /^\s+(?:run|if|name): (?![|>'"])(.*)$/.exec(line)?.[1];
    assert.ok(plain === undefined || !/: |#/.test(plain), `a plain YAML value with ": " or "#" doesn't load: ${line.trim()}`);
  }
  const steps = action.split(/\n    - name: /).slice(1);
  assert.ok(steps.length >= 1);
  for (const step of steps) {
    if (!step.includes("inputs.r2-access-key-id") && !step.includes("inputs.r2-secret-access-key")) continue;
    assert.ok(step.includes(`      if: ${trusted}\n`), `the step "${step.split("\n")[0]}" gets the keys without the condition`);
  }
  assert.match(await readFile(join(root, ".github/actions/cargo/action.yml"), "utf8"), /prefix="cargo-v3-/);
});
