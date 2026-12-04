import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function checkDeployment(origin, expectedVersion) {
  const base = new URL(origin);
  assert.ok(['http:', 'https:'].includes(base.protocol) && base.origin === origin.replace(/\/$/, ''), 'Deployment URLs must be origins');
  const get = async path => {
    const response = await fetch(new URL(path, `${base.origin}/`), {
      redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'Mozilla/5.0 (Pikibun deployment check)' },
    });
    assert.equal(response.status, 200, `${path} returned HTTP ${response.status}`);
    return response;
  };
  const health = await (await get('/api/health')).json();
  assert.equal(health.ok, true, 'backend is not healthy');
  if (expectedVersion) assert.equal(health.version, expectedVersion, 'deployed version does not match the release');
  if (health.webApp === false) return checkConsole(base, get, health);
  const page = await get('/');
  const html = await page.text();
  const csp = page.headers.get('Content-Security-Policy') || '';
  assert.match(html, /<base href=["']\/["']>/, 'The NSH client must use its web base');
  assert.match(html, /id=["']app["']/);
  assert.match(csp, /wasm-unsafe-eval/, 'The NSH client must have its runtime policy');
  const assets = [...new Set(html.match(/(?:nsh|app|host)\.[0-9a-f]{10}\.(?:wasm|js)/g) || [])];
  assert.ok(assets.some(asset => asset.endsWith('.wasm')), 'The NSH WASM runtime is missing');
  assert.ok(assets.some(asset => asset.endsWith('.js')), 'The NSH JavaScript is missing');
  for (const asset of assets) {
    const response = await get(asset);
    assert.match(response.headers.get('Content-Type') || '', asset.endsWith('.wasm') ? /application\/wasm/ : /javascript/,
      `${asset} is not a startup asset (a missing file must not be mistaken for the SPA fallback)`);
    await response.body?.cancel();
  }
  console.log(`Verified ${base.origin}: the NSH client, startup assets, policy and API${health.version ? ` (${health.version})` : ''}`);
  return health;
}

async function checkConsole(base, get, health) {
  assert.equal(health.meshConsole, true, 'A server without the web app serves the console, which did not start');
  const page = await (await get('/console')).text();
  assert.ok(page.includes('src="/console/console.js"'), 'The console page is missing');
  assert.ok((await (await get('/console/console.js')).text()).includes('/api/admin/mesh'), 'The console script is missing');
  const root = await fetch(new URL('/', `${base.origin}/`), { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  await root.body?.cancel();
  assert.equal(root.headers.get('location'), '/console', 'Every page of a console-only server leads to the console');
  console.log(`Verified ${base.origin}: the console alone, and the API${health.version ? ` (${health.version})` : ''}`);
  return health;
}

export async function main() {
  const origin = process.env.DEPLOY_URL;
  assert.ok(origin, 'Set DEPLOY_URL');
  const expected = process.env.DEPLOY_IMAGE?.match(/:([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)(?:@sha256:[0-9a-f]{64})?$/)?.[1];
  for (let attempt = 1; attempt <= 30; attempt++) {
    try {
      await checkDeployment(origin, expected);
      return;
    } catch (error) {
      if (attempt === 30) throw error;
      console.warn(`Deployment check ${attempt}/30: ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 2_000));
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
