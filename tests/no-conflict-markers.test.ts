import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

const marker = new RegExp(`^(${'<'.repeat(7)} |${'>'.repeat(7)} |${'\\|'.repeat(7)} |${'='.repeat(7)}\\r?$)`);

function conflictMarkers(file: string, text: string): string[] {
  return text.split('\n').flatMap((line, index) => marker.test(line) ? [`${file}:${index + 1}: ${line.trim().slice(0, 80)}`] : []);
}

function markersIn(file: string): string[] {
  let bytes: Buffer;
  try {
    bytes = readFileSync(`${root}${file}`);
  } catch {
    return [];
  }
  if (bytes.subarray(0, 8000).includes(0)) return [];
  return conflictMarkers(file, bytes.toString('utf8'));
}

test('no tracked text file keeps a merge conflict marker', () => {
  assert.ok(tracked.length > 500);
  assert.deepEqual(tracked.flatMap(markersIn), []);
});

test('the check finds each kind of marker and names its file and line, and leaves longer rules and indented text alone', () => {
  const left = '<'.repeat(7), right = '>'.repeat(7), middle = '='.repeat(7), base = '|'.repeat(7);
  const text = ['# Title', `${left} HEAD`, 'ours', `${base} merged common ancestors`, 'base', middle, 'theirs', `${right} main`, ''].join('\n');
  assert.deepEqual(conflictMarkers('docs/a.md', text).map(found => found.split(': ')[0]), ['docs/a.md:2', 'docs/a.md:4', 'docs/a.md:6', 'docs/a.md:8']);
  assert.deepEqual(conflictMarkers('docs/b.md', `${middle}\r\n`), [`docs/b.md:1: ${middle}`]);
  assert.deepEqual(conflictMarkers('docs/c.md', ['Heading', '='.repeat(8), `  ${middle}`, `${middle} text`, `${left}no space`, ''].join('\n')), []);
});
