import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv } from './types.js';
import { authenticate, csrfGuard, registerAdmin, registerAppCodes, registerAuth, registerBackups, registerPasswordAuth } from './authority/index.js';
import { fail, passwordAuthEnabled, signupMode, testMode } from './http.js';
import { compression } from './compression.js';
import { failedRequests } from './log.js';
import { buildVersion, validVersion } from '../../../packages/shared/src/version.js';
import { registerMeshConsole, registerRelayAccess } from './mesh/routes.js';
import { registerConsolePage } from './mesh/page.js';
import { registerPushGateway } from './push/gateway.js';
import { MCP_HOST_CLIENT_PATH, mcpHostClientDocument } from '../../../packages/shared/src/remote-mcp.js';

export const app = new Hono<AppEnv>();

app.use('*', compression);
app.use('*', failedRequests);
app.use('*', async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Frame-Options', 'DENY');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  c.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  if (new URL(c.req.url).protocol === 'https:') c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'private, no-store');
  await next();
});
app.onError((error, c) => {
  if (error instanceof HTTPException) {
    const response = error.getResponse();
    return c.newResponse(response.body, response);
  }
  return c.json({ error: 'The request could not be completed.', code: 'internal_error' }, 500);
});
app.get('/api/health', c => c.json({ ok: true,
  version: validVersion(c.env.PIKIBUN_VERSION) ?? buildVersion ?? null,
  githubConfigured: !!c.env.GITHUB_CLIENT_ID && !!c.env.GITHUB_CLIENT_SECRET,
  databaseConfigured: true, databaseProvider: c.env.DB.provider,
  testMode: testMode(c.env),
  passwordAuth: passwordAuthEnabled(c.env),
  codeSignIn: true,
  backups: true,
  meshConsole: !!c.env.MESH,
  pushGateway: c.env.PUSH ? c.env.PUSH.platforms : false,
  webApp: c.env.WEB_APP !== 'off',
  githubSignup: signupMode(c.env, 'github'),
  ...(passwordAuthEnabled(c.env) ? { passwordSignup: signupMode(c.env, 'password') } : {}),
}));
app.get(MCP_HOST_CLIENT_PATH, c => {
  c.header('Cache-Control', 'public, max-age=3600');
  c.header('Access-Control-Allow-Origin', '*');
  return c.json(mcpHostClientDocument(c.env.APP_ORIGIN));
});
registerAuth(app);
registerPasswordAuth(app);
registerAppCodes(app);
registerConsolePage(app);
registerRelayAccess(app);
registerPushGateway(app);
app.use('/api/*', authenticate, csrfGuard);
registerBackups(app);
registerAdmin(app);
registerMeshConsole(app);
app.all('/api/*', () => fail(404, 'not_found', 'API route not found.'));

export default app;
