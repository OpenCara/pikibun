import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const workflow = readFileSync(`${root}.github/workflows/ci.yml`, 'utf8');

const platformSensitive = /^tests\/(mesh|host-|sandbox|native-|windows-|private-file|program-path|pi-file-tools)[\w.-]*\.test\.ts$/;

const excluded: Record<string, string> = {
  'tests/mesh-relay.test.ts': "runs in the mesh-wasm job, beside the iroh-relay it builds; the platforms jobs have none, and its tests that need one would only skip",
  'tests/native-auth.test.ts': "the account service's sign-in for native apps: a Pikibun server's HTTP routes, which run on Linux only and use nothing that differs by platform",
  'tests/sandbox-temporary.test.ts': "its one test is of the Linux sandbox's /tmp and skips everywhere bubblewrap can't run",
};

function platformsJob(text: string): string {
  const start = text.search(/^ {2}platforms:\s*$/m);
  assert.ok(start >= 0, 'ci.yml has a platforms job');
  const rest = text.slice(start + 1);
  const end = rest.search(/^ {2}[\w-]+:\s*$/m);
  return end < 0 ? rest : rest.slice(0, end);
}

function listed(text: string): string[] {
  const job = platformsJob(text).split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
  assert.match(job, /matrix:[\s\S]*macos-latest[\s\S]*windows-latest/, 'the platforms job runs on macOS and Windows');
  return [...job.matchAll(/\btests\/[\w.-]+\.test\.ts\b/g)].map(match => match[0]);
}

function missing(files: string[], list: string[]): string[] {
  return files.filter(file => platformSensitive.test(file) && !list.includes(file) && !(file in excluded));
}

const tracked = execFileSync('git', ['ls-files', '-z', 'tests'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
const testFiles = tracked.filter(file => /^tests\/[^/]+\.test\.ts$/.test(file));

test("every platform-sensitive test file runs in CI's macOS and Windows job, or is excluded with a reason", () => {
  assert.deepEqual(missing(testFiles, listed(workflow)), []);
});

test('the macOS and Windows list and the exclusions name only test files that exist, each once, and none in both', () => {
  const list = listed(workflow);
  assert.ok(list.length > 20);
  assert.deepEqual(list.filter(file => !testFiles.includes(file)), []);
  assert.deepEqual(list.filter((file, index) => list.indexOf(file) !== index), []);
  assert.deepEqual(Object.keys(excluded).filter(file => !testFiles.includes(file)), []);
  assert.deepEqual(Object.keys(excluded).filter(file => list.includes(file)), []);
  for (const [file, reason] of Object.entries(excluded)) assert.ok(reason.length > 20, `${file} says why it is excluded`);
});

test('the check names a new mesh, host or sandbox test missing from the list, and nothing else', () => {
  const job = ['jobs:', '  platforms:', '    strategy:', '      matrix:', '        os: [macos-latest, windows-latest]', '    steps:', '      # tests/mesh-said.test.ts', '      - run: node --import tsx --test tests/mesh.test.ts', '  later:', '    steps:', '      - run: node --import tsx --test tests/mesh-late.test.ts', ''].join('\n');
  assert.deepEqual(listed(job), ['tests/mesh.test.ts']);
  assert.deepEqual(missing(['tests/mesh.test.ts', 'tests/mesh-new.test.ts', 'tests/host-new.test.ts', 'tests/sandbox-new.test.ts', 'tests/runner.test.ts', 'tests/mesh-relay.test.ts'], listed(job)), ['tests/mesh-new.test.ts', 'tests/host-new.test.ts', 'tests/sandbox-new.test.ts']);
});
