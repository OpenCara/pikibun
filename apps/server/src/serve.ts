import { createServer as createNetServer, type AddressInfo, type Server as NetServer } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import type { MeshConsoleConfig, ServerConfig } from './config.js';
import { MeshConsole } from './mesh/console.js';
import { createRequire } from 'node:module';
import { irohTransportOf, type Iroh } from '../../runner/src/mesh/iroh-transport.js';
import { FailureLog } from '../../runner/src/failure-log.js';
import type { MeshTransport } from '../../../packages/shared/src/mesh-transport.js';
import type { MeshReport } from '../../../packages/shared/src/mesh-endpoint.js';
import type { Database } from './db/types.js';
import { lockInstance, type InstanceLock } from './db/index.js';
import type { IncomingMessage } from 'node:http';
import { clientAddress, trustForwardedHeaders } from './forwarded.js';
import { app } from './index.js';
import { createStaticHandler } from './static.js';
import { CONSOLE_PATH } from './mesh/page.js';
import { PushGateway } from './push/gateway.js';
import { ApnsProvider, FcmProvider } from './push/providers.js';

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  if ('code' in error && typeof error.code === 'string') return error.code;
  if ('cause' in error) return errorCode(error.cause);
  return undefined;
}

const transientDatabaseCodes = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', '57P03'];

async function whenReachable<T>(provider: Database['provider'], work: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + Number(process.env.DATABASE_WAIT_SECONDS || 60) * 1000;
  for (let attempt = 1; ; attempt++) {
    try { return await work(); } catch (error) {
      const code = errorCode(error);
      if (!code || !transientDatabaseCodes.includes(code) || Date.now() >= deadline) throw error;
      if (attempt === 1) console.error(`pikibun: waiting for the ${provider} database (${code})`);
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, Math.min(5000, 500 * attempt));
      await promise;
    }
  }
}

export function migrateWhenReachable(db: Pick<Database, 'migrate' | 'provider'>): Promise<void> {
  return whenReachable(db.provider, () => db.migrate());
}

async function lockThenMigrate(db: Database): Promise<InstanceLock> {
  const lock = await whenReachable(db.provider, () => lockInstance(db));
  try {
    await migrateWhenReachable(db);
    return lock;
  } catch (error) {
    await lock.release();
    throw error;
  }
}

function listenOn(listener: NetServer, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(port, host, () => { listener.off('error', reject); resolve(); });
  });
}

export interface RunningServer {
  address: AddressInfo;
  addresses: AddressInfo[];
  close(): Promise<void>;
  lost: Promise<Error>;
}

export interface StartOptions {
  meshTransport?: () => MeshTransport;
  meshBind?: string;
}

function serverIroh(): MeshTransport {
  let iroh: Iroh;
  try { iroh = createRequire(import.meta.url)('@number0/iroh') as Iroh; } catch (error) {
    throw new Error(`iroh's Node.js binding (@number0/iroh) can't be loaded beside the server on ${process.platform} ${process.arch}: the image ships it, and a server run from the repository has it once pnpm install ran`, { cause: error });
  }
  return irohTransportOf(iroh);
}

function consoleReporter(): MeshReport {
  const failures = new FailureLog(line => console.error(`pikibun: mesh console: ${line}`));
  return (context, error) => failures.report(context, error);
}

async function openMeshConsole(config: MeshConsoleConfig, options: StartOptions): Promise<{ opened?: MeshConsole; error?: string }> {
  try {
    const transport = (options.meshTransport ?? serverIroh)();
    const opened = await MeshConsole.open({
      ...config, transport, report: consoleReporter(),
      ...(options.meshBind ? { bind: options.meshBind } : {}),
    });
    console.log(`pikibun: mesh console is device ${opened.device} (${config.name}), keeping ${config.directory}`);
    return { opened };
  } catch (error) {
    const reason = `The console couldn't start: ${(error instanceof Error ? error.message : String(error)).replace(/\.+$/, '')}`;
    console.error(`pikibun: ${reason}. Signing in and the web app run without it.`);
    return { error: reason };
  }
}

export async function startServer(config: ServerConfig, options: StartOptions = {}): Promise<RunningServer> {
  const { env, hosts, port, trustProxy, staticDir, preview, webApp } = config;
  let instanceLock: InstanceLock;
  try { instanceLock = await lockThenMigrate(env.DB); } catch (error) {
    await env.DB.close();
    throw error;
  }
  let meshConsole: MeshConsole | undefined;
  if (config.mesh) {
    const { opened, error } = await openMeshConsole(config.mesh, options);
    meshConsole = opened;
    if (opened) env.MESH = opened;
    else env.MESH_UNAVAILABLE = error!;
  }
  const push = config.push ? new PushGateway({ providers: {
    ...(config.push.apns ? { apns: new ApnsProvider(config.push.apns) } : {}),
    ...(config.push.fcm ? { fcm: new FcmProvider(config.push.fcm) } : {}),
  } }) : undefined;
  if (push) {
    env.PUSH = push;
    console.log(`pikibun: push gateway for ${push.platforms.join(' and ')} at ${env.APP_ORIGIN}/push`);
  }
  const previewEnv = preview ? { ...env, APP_ORIGIN: preview.origin } : undefined;
  const environment = (url: string) => preview && new URL(url).origin === preview.origin ? previewEnv! : env;

  const serveStatic = createStaticHandler(staticDir);
  const servePreview = preview ? createStaticHandler(preview.staticDir) : undefined;
  app.notFound(async c => {
    if ((c.req.method !== 'GET' && c.req.method !== 'HEAD') || c.req.path.startsWith('/api/')) {
      return c.json({ error: 'Not found.', code: 'not_found' }, 404);
    }
    if (!webApp) return c.redirect(`${CONSOLE_PATH}${new URL(c.req.url).search}`);
    const handler = servePreview && new URL(c.req.url).origin === preview!.origin ? servePreview : serveStatic;
    const served = await handler(c.req.raw);
    const response = c.newResponse(served.body, served);
    const policy = served.headers.get('Content-Security-Policy');
    if (policy) response.headers.set('Content-Security-Policy', policy);
    return response;
  });

  const respond = (request: Request, bindings: { incoming: unknown }) => {
    const address = clientAddress(bindings.incoming as IncomingMessage, trustProxy);
    return app.fetch(request, address ? { ...environment(request.url), CLIENT_ADDRESS: address } : environment(request.url));
  };
  const server = createAdaptorServer({
    overrideGlobalObjects: false,
    fetch: trustProxy ? trustForwardedHeaders(respond) : respond,
  });

  server.on('upgrade', (_request, socket) => {
    socket.on('error', () => {});
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });

  const [first, ...others] = hosts;
  const extra: NetServer[] = [];
  try {
    await listenOn(server, port, first!);
    const bound = (server.address() as AddressInfo).port;
    for (const host of others) {
      const listener = createNetServer(socket => server.emit('connection', socket));
      extra.push(listener);
      await listenOn(listener, bound, host);
    }
  } catch (error) {
    for (const listener of [server, ...extra]) if (listener.listening) listener.close();
    await push?.close();
    await meshConsole?.close();
    await instanceLock.release();
    await env.DB.close();
    throw error;
  }

  let closing: Promise<void> | undefined;
  const lost = Promise.withResolvers<Error>();
  const running: RunningServer = {
    address: server.address() as AddressInfo,
    addresses: [server, ...extra].map(listener => listener.address() as AddressInfo),
    lost: lost.promise,
    close() {
      closing ??= (async () => {
        for (const listener of extra) listener.close();
        const closed = new Promise<void>(resolve => server.close(() => resolve()));
        if ('closeAllConnections' in server) server.closeAllConnections();
        await closed;
        await push?.close();
        await meshConsole?.close();
        await instanceLock.release();
        await env.DB.close();
      })();
      return closing;
    },
  };
  instanceLock.onLost?.(error => {
    console.error(`pikibun: ${error.message}`);
    void running.close().catch(() => {}).finally(() => lost.resolve(error));
  });
  return running;
}
