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

const key = "cargo-v3-Linux-X64-release-app-linux-abc-202612-def";
const prefix = "cargo-v3-Linux-X64-release-app-linux-abc-202612-";
const marker = `cargo/${prefix}fresh`;

async function save(event: string, ref: string, env: Record<string, string> = {}): Promise<{ output: string; calls: string[]; summary: string }> {
  const dir = await mkdtemp(join(tmpdir(), "pikibun-r2-"));
  try {
    const bin = join(dir, "bin");
    const cargo = join(dir, "cargo");
    const temp = join(dir, "temp");
    const calls = join(dir, "calls");
    const summary = join(dir, "summary");
    await mkdir(bin);
    await mkdir(join(cargo, "targets/shared-deps"), { recursive: true });
    await mkdir(temp);
    await writeFile(join(cargo, "targets/shared-deps/libserde-0123456789abcdef.rlib"), "built");
    await writeFile(calls, "");
    await writeFile(summary, "");
    const fakes: Record<string, string> = {
      aws: `#!/bin/sh\necho "aws $*" >> "${calls}"\n`,
      zstd: `#!/bin/sh\necho "zstd $*" >> "${calls}"\nout=""\nwhile [ $# -gt 0 ]; do if [ "$1" = -o ]; then out="$2"; shift; fi; shift; done\ncat > /dev/null\n[ -n "$out" ] && printf packed > "$out"\nexit 0\n`,
    };
    for (const [name, body] of Object.entries(fakes)) {
      await writeFile(join(bin, name), body);
      await chmod(join(bin, name), 0o755);
    }
    const run = spawnSync("bash", [script, "save"], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: dir, CARGO_HOME: cargo, RUNNER_TEMP: temp, GITHUB_ENV: join(dir, "env"),
        GITHUB_STEP_SUMMARY: summary,
        AWS_ACCESS_KEY_ID: "key", AWS_SECRET_ACCESS_KEY: "secret", ENDPOINT: "https://r2.example", BUCKET: "cache",
        CARGO_CACHE_KEY: key, CARGO_CACHE_PREFIX: prefix,
        GITHUB_EVENT_NAME: event, GITHUB_REF: ref, ...env,
      },
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    return { output: run.stdout, calls: (await readFile(calls, "utf8")).split("\n").filter(Boolean), summary: await readFile(summary, "utf8") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const listed = (objects: [string, string][]) => objects.map(([name, time]) => `${name}\t${time}`).join("\n");

async function restore(event: string, ref: string, objects: [string, string][] = [[`cargo/${key}.tar.zst`, "2026-12-20T02:00:00+00:00"]]): Promise<{ calls: string[]; output: string; env: string }> {
  const dir = await mkdtemp(join(tmpdir(), "pikibun-r2-"));
  try {
    const bin = join(dir, "bin");
    const calls = join(dir, "calls");
    const temp = join(dir, "temp");
    const listing = join(dir, "listing");
    await mkdir(bin);
    await mkdir(temp);
    await writeFile(calls, "");
    await writeFile(listing, objects.length ? `${listed(objects)}\n` : "None\n");
    const fakes: Record<string, string> = {
      aws: `#!/bin/sh\necho "aws $*" >> "${calls}"\ncase "$*" in *" list-objects-v2 "*) cat "${listing}" ;; *" s3 cp "*) printf packed > "$6" ;; esac\nexit 0\n`,
      zstd: "#!/bin/sh\ncat > /dev/null\nexit 0\n",
    };
    for (const [name, body] of Object.entries(fakes)) {
      await writeFile(join(bin, name), body);
      await chmod(join(bin, name), 0o755);
    }
    const run = spawnSync("bash", [script, "restore"], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: dir, CARGO_HOME: join(dir, "cargo"), RUNNER_TEMP: temp, GITHUB_ENV: join(dir, "env"),
        AWS_ACCESS_KEY_ID: "key", AWS_SECRET_ACCESS_KEY: "secret", ENDPOINT: "https://r2.example", BUCKET: "cache",
        CARGO_CACHE_KEY: key, CARGO_CACHE_PREFIX: prefix,
        GITHUB_EVENT_NAME: event, GITHUB_REF: ref,
      },
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    return { calls: (await readFile(calls, "utf8")).split("\n").filter(Boolean), output: run.stdout, env: await readFile(join(dir, "env"), "utf8") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const uploads = (calls: string[]) => calls.filter(call => call.includes(" s3 cp ") && /s3:\/\/cache\/cargo\/\S+\.tar\.zst/.test(call));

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

test("a restore writes nothing to the bucket unless the run may save", { skip: !unix }, async () => {
  const writes = (calls: string[]) => calls.filter(call => call.includes(" copy-object "));
  for (const [event, ref] of [["pull_request", "refs/pull/701/merge"], ["workflow_dispatch", "refs/heads/feature"], ["push", "refs/heads/feature"]]) {
    const { calls } = await restore(event!, ref!);
    assert.ok(calls.some(call => call.includes(" s3 cp s3://cache/cargo/")), `${event} on ${ref} restores: ${calls.join("; ")}`);
    assert.deepEqual(writes(calls), [], `${event} on ${ref}`);
  }
  for (const [event, ref] of [["push", "refs/heads/main"], ["push", "refs/tags/app-v1.2.3"]]) {
    const { calls } = await restore(event!, ref!);
    assert.equal(writes(calls).length, 1, `${event} on ${ref}: ${calls.join("; ")}`);
  }
});

const downloads = (calls: string[]) => calls.flatMap(call => /\ss3 cp s3:\/\/cache\/(\S+)/.exec(call)?.[1] ?? []);

test("a restore takes the job's own key, or else its newest archive, and tells the save what it restored", { skip: !unix }, async () => {
  const own = await restore("push", "refs/heads/main", [[`cargo/${prefix}older.tar.zst`, "2026-12-21T02:00:00+00:00"], [`cargo/${key}.tar.zst`, "2026-12-20T02:00:00+00:00"]]);
  assert.deepEqual(downloads(own.calls), [`cargo/${key}.tar.zst`]);
  assert.match(own.env, /CARGO_CACHE_HIT=true\n/);
  assert.match(own.env, new RegExp(`CARGO_CACHE_RESTORED=cargo/${key}\\.tar\\.zst\n`));
  assert.match(own.env, /CARGO_CACHE_RESTORED_BYTES=6\n/);
  assert.match(own.env, /CARGO_CACHE_RESTORED_KB=\d+\n/);
  const newest = await restore("push", "refs/heads/main", [[`cargo/${prefix}a.tar.zst`, "2026-12-21T02:00:00+00:00"], [`cargo/${prefix}b.tar.zst`, "2026-12-22T02:00:00+00:00"]]);
  assert.deepEqual(downloads(newest.calls), [`cargo/${prefix}b.tar.zst`]);
  assert.match(newest.env, /CARGO_CACHE_HIT=false\n/);
  const none = await restore("push", "refs/heads/main", []);
  assert.deepEqual(downloads(none.calls), []);
  assert.match(none.output, /No cache of .* building from nothing/);
  assert.match(none.env, /CARGO_CACHE_RESTORED=\n/);
});

test("a new generation hides every archive of the job written before it", { skip: !unix }, async () => {
  const stale = await restore("push", "refs/heads/main", [[`cargo/${key}.tar.zst`, "2026-12-27T02:00:00+00:00"], [`cargo/${prefix}older.tar.zst`, "2026-12-26T02:00:00+00:00"], [marker, "2026-12-27T03:00:00+00:00"]]);
  assert.deepEqual(downloads(stale.calls), []);
  assert.match(stale.output, /A new generation .* building from nothing/);
  assert.match(stale.env, /CARGO_CACHE_HIT=false\n/);
  const fresh = await restore("push", "refs/heads/main", [[`cargo/${key}.tar.zst`, "2026-12-28T02:00:00+00:00"], [marker, "2026-12-27T03:00:00+00:00"]]);
  assert.deepEqual(downloads(fresh.calls), [`cargo/${key}.tar.zst`]);
  const other = await restore("push", "refs/heads/main", [[`cargo/${prefix}older.tar.zst`, "2026-12-26T02:00:00+00:00"], [`cargo/${prefix}newer.tar.zst`, "2026-12-28T02:00:00+00:00"], [marker, "2026-12-27T03:00:00+00:00"]]);
  assert.deepEqual(downloads(other.calls), [`cargo/${prefix}newer.tar.zst`]);
});

test("an archive over the limit isn't uploaded: it starts a new generation, and the job's summary says so", { skip: !unix }, async () => {
  const { calls, output, summary } = await save("push", "refs/heads/main", { CARGO_CACHE_MAX_BYTES: "3", CARGO_CACHE_RESTORED: `cargo/${prefix}older.tar.zst` });
  assert.deepEqual(uploads(calls), [], calls.join("; "));
  assert.equal(calls.filter(call => call.includes(` s3://cache/${marker}`)).length, 1, calls.join("; "));
  assert.match(output, /::warning::.* would be 0 MB, more than 3 bytes: not saving it\. So it starts a new generation/);
  assert.match(summary, /### Rust: the build cache wasn't saved, it outgrew its limit/);
  assert.match(summary, /builds from nothing once/);
});

test("an archive built from nothing and still over the limit starts no new generation", { skip: !unix }, async () => {
  const { calls, summary } = await save("push", "refs/heads/main", { CARGO_CACHE_MAX_BYTES: "3" });
  assert.deepEqual(calls.filter(call => call.startsWith("aws ")), [], calls.join("; "));
  assert.match(summary, /built it from nothing, so starting again wouldn't make it smaller: raise CARGO_CACHE_MAX_BYTES/);
});

test("an archive that would clearly pass the limit isn't packed first", { skip: !unix }, async () => {
  const { calls, output, summary } = await save("push", "refs/heads/main", {
    CARGO_CACHE_MAX_BYTES: "1000000", CARGO_CACHE_RESTORED: `cargo/${key}.tar.zst`, CARGO_CACHE_RESTORED_BYTES: "1000000", CARGO_CACHE_RESTORED_KB: "1",
  });
  assert.deepEqual(calls.filter(call => call.startsWith("zstd ")), [], calls.join("; "));
  assert.deepEqual(uploads(calls), [], calls.join("; "));
  assert.equal(calls.filter(call => call.includes(` s3://cache/${marker}`)).length, 1, calls.join("; "));
  assert.match(output, /as measured before packing/);
  assert.match(summary, /outgrew its limit/);
  const within = await save("push", "refs/heads/main", {
    CARGO_CACHE_RESTORED: `cargo/${key}.tar.zst`, CARGO_CACHE_RESTORED_BYTES: "1000000", CARGO_CACHE_RESTORED_KB: "1",
  });
  assert.equal(uploads(within.calls).length, 1, within.calls.join("; "));
  assert.equal(within.summary, "");
});

function jobs(workflow: string): Map<string, string> {
  const found = new Map<string, string>();
  const body = workflow.slice(workflow.indexOf("\njobs:\n") + 1);
  for (const chunk of body.split(/\n(?=  [a-z][a-z0-9-]*:\n)/).slice(1)) found.set(chunk.slice(2, chunk.indexOf(":")), chunk);
  return found;
}

test("only jobs on main or a tag get the write keys, and nothing but the save step uses them to write", async () => {
  let building = 0;
  for (const file of ["mesh-native.yml", "release-app.yml"]) {
    const workflow = await readFile(join(root, ".github/workflows", file), "utf8");
    assert.doesNotMatch(workflow, /secrets\.R2_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY)/, `${file} names a repository-wide write key`);
    for (const [name, job] of jobs(workflow)) {
      if (!job.includes("uses: ./.github/actions/cargo")) continue;
      building++;
      const environment = /\n    environment: (.*)\n/.exec(job)?.[1] ?? "";
      assert.match(environment, /'rust-cache-write'/, `${file} ${name} has no rust-cache-write environment`);
      assert.match(environment, /github\.event_name != 'pull_request'/, `${file} ${name} may get the environment on a pull request`);
      assert.match(environment, /github\.ref == 'refs\/heads\/main'/, `${file} ${name} may get the environment off main`);
      assert.match(environment, /\|\| ''\s*\}\}$/, `${file} ${name} has an environment on every run`);
      assert.doesNotMatch(environment, /startsWith|refs\/pull/, `${file} ${name}`);
    }
    let step = "";
    for (const line of workflow.split("\n")) {
      const uses = /uses: \.\/\.github\/actions\/cargo(\/save)?\s*$/.exec(line);
      if (uses) step = uses[1] ? "save" : "restore";
      else if (/^\s*#?\s*- /.test(line)) step = "";
      if (!/r2-(?:access-key-id|secret-access-key):/.test(line)) continue;
      assert.notEqual(step, "", `${file}: a key outside the cargo steps: ${line.trim()}`);
      assert.match(line, /secrets\.R2_WRITE_/, line);
      if (step === "save") assert.doesNotMatch(line, /R2_READ_/, `${file}: the save step gets the read-only key: ${line.trim()}`);
      else assert.match(line, /R2_WRITE_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY) \|\| secrets\.R2_READ_/, `${file}: a restore without the read-only key: ${line.trim()}`);
    }
  }
  assert.ok(building >= 7, `${building} jobs build Rust`);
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
