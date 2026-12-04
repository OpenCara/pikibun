import type { Context, Hono } from 'hono';
import { CONSOLE_PATH, consolePage as pageFor } from '../../../../packages/shared/src/mesh-console-page.js';
import type { AppEnv } from '../types.js';

export { CONSOLE_PATH };

export const consolePage = pageFor('server');

export function registerConsolePage(app: Hono<AppEnv>): void {
  const send = (c: Context<AppEnv>, body: string, type: string) => c.body(body, 200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  app.get(CONSOLE_PATH, c => send(c, consolePage.html, 'text/html; charset=utf-8'));
  app.get(`${CONSOLE_PATH}/`, c => c.redirect(CONSOLE_PATH));
  app.get(`${CONSOLE_PATH}/console.css`, c => send(c, consolePage.css, 'text/css; charset=utf-8'));
  app.get(`${CONSOLE_PATH}/console.js`, c => send(c, consolePage.js, 'text/javascript; charset=utf-8'));
}
