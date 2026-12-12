import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONTROLLED_REALM_FRAME } from '../scripts/nsh-web-fixes.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const shipped = ['apps/nsh/App.tsx', 'apps/nsh/src', 'apps/nsh/web', 'packages/client/src', 'packages/shared/src'];
const viewerBundle = 'apps/nsh/src/assets/model-viewer.js';

const sinks: [RegExp, string][] = [
  [/\.innerHTML\b/, 'innerHTML'],
  [/\.outerHTML\b/, 'outerHTML'],
  [/insertAdjacentHTML/, 'insertAdjacentHTML'],
  [/dangerouslySetInnerHTML/, 'dangerouslySetInnerHTML'],
  [/document\.write(ln)?\s*\(/, 'document.write'],
  [/createContextualFragment/, 'createContextualFragment'],
  [/\bDOMParser\b/, 'DOMParser'],
  [/\bsrcdoc\b/, 'srcdoc'],
  [/(set|parse)HTMLUnsafe/, 'setHTMLUnsafe'],
  [/\bnew\s+Function\s*\(/, 'new Function'],
  [/(^|[^.\w])eval\s*\(/, 'eval'],
  [/["'`]javascript:/i, 'a javascript: URL'],
];

function files(path: string): string[] {
  const full = join(root, path);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full, { withFileTypes: true }).flatMap(entry => entry.name === 'node_modules' ? []
    : entry.isDirectory() ? files(relative(root, join(full, entry.name)))
    : /\.(m?[jt]sx?)$/.test(entry.name) ? [join(full, entry.name)] : []);
}

test('nothing the client ships writes text into the page as HTML or runs it as code', () => {
  const found: string[] = [];
  const sources = shipped.flatMap(files).filter(file => relative(root, file) !== viewerBundle);
  assert.ok(sources.length > 50, 'the client\'s sources are scanned');
  for (const file of sources) {
    const text = readFileSync(file, 'utf8');
    for (const [pattern, name] of sinks) if (pattern.test(text)) found.push(`${relative(root, file)}: ${name}`);
  }
  assert.deepEqual(found, [], 'transcript text, tool output and Markdown reach the page only as text, whatever the page\'s policy allows (see docs/design/security-rationale.md)');
});

test('the 3D viewer, whose three.js parses XML models with DOMParser, runs only in its own sandboxed page, never in the app\'s', () => {
  const loaders = shipped.flatMap(files).filter(file => /model-viewer\.js(\?url)?["']/.test(readFileSync(file, 'utf8'))).map(file => relative(root, file));
  assert.deepEqual(loaders, ['apps/nsh/src/components/ModelMedia.tsx'], 'only the model viewer component loads the bundle');
  const component = readFileSync(join(root, 'apps/nsh/src/components/ModelMedia.tsx'), 'utf8');
  assert.match(component, /html=\{page\(\)\}/, 'it goes into the web view as its page');
  assert.match(component, /modelViewerPage\(\{/, 'a page modelViewerPage makes, under its policy');
  const own = readFileSync(join(root, 'apps/model-viewer/viewer.ts'), 'utf8');
  for (const [pattern, sink] of sinks) assert.equal(pattern.test(own), false, `the viewer's own code uses ${sink}`);
});

test('the code the build adds to Native Shell\'s web runtime writes no text into the page: the realm\'s frame gets a fixed, empty document', () => {
  const srcdoc = [...CONTROLLED_REALM_FRAME.matchAll(/\bsrcdoc=`([^`]*)`/g)].map(found => found[1]);
  assert.deepEqual(srcdoc, ['<!doctype html><title></title>'], 'one srcdoc, a constant with nothing put in it');
  const rest = CONTROLLED_REALM_FRAME.replace(/\bsrcdoc=`[^`]*`/, '');
  for (const [pattern, sink] of sinks) assert.equal(pattern.test(rest), false, `the realm patch uses ${sink}`);
});
