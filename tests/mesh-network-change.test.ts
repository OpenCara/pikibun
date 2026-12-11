import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, type TestContext } from "node:test";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import type { MeshConnection, MeshStream, MeshTransport, MeshTransportEndpoint } from "../packages/shared/src/mesh-transport.js";

const bounded = { timeout: 60_000 };

setTimeout(() => { process.stderr.write("tests/mesh-network-change.test.ts: still running after 120s\n"); process.exit(1); }, 120_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-network-change.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

function silent(): MeshStream {
  const never = new Promise<never>(() => {});
  return {
    send: { write: async () => {}, finish: async () => {}, reset: async () => {}, stopped: () => never },
    recv: { read: () => never, stop: async () => {} },
  };
}

class Unplugging implements MeshTransport {
  readonly #inner = irohTransport();
  readonly #dead = new Set<MeshConnection>();
  readonly #live = new Set<MeshConnection>();
  dials = 0;
  changes = 0;
  opens = 0;
  slowMs = 0;

  unplug(): void {
    for (const connection of this.#live) this.#dead.add(connection);
    this.#live.clear();
  }

  #connection(inner: MeshConnection): MeshConnection {
    const wrapped: MeshConnection = {
      peer: inner.peer, limitStreams: most => inner.limitStreams(most), accept: () => inner.accept(), path: () => inner.path(), closed: () => inner.closed(), close: () => inner.close(),
      open: async () => {
        this.opens++;
        if (this.slowMs) await new Promise(resolve => { setTimeout(resolve, this.slowMs); });
        return this.#dead.has(wrapped) ? silent() : inner.open();
      },
    };
    this.#live.add(wrapped);
    return wrapped;
  }

  async open(options: Parameters<MeshTransport["open"]>[0]): Promise<MeshTransportEndpoint> {
    const inner = await this.#inner.open(options);
    return {
      key: inner.key, address: () => inner.address(), watchAddress: changed => inner.watchAddress(changed), accept: () => inner.accept(), close: () => inner.close(),
      ...(inner.online ? { online: (timeoutMs: number) => inner.online!(timeoutMs) } : {}),
      networkChanged: async () => { this.changes++; },
      connect: async to => {
        this.dials++;
        return this.#connection(await inner.connect(to));
      },
    };
  }
}

async function opened(t: TestContext, transport: MeshTransport = irohTransport()): Promise<MeshEndpoint> {
  const mesh = await MeshEndpoint.open({ transport, secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0" });
  t.after(() => mesh.close());
  return mesh;
}

test("after a network change, a connection that went silent is checked and dialled again, rather than waited on for a request's whole time", bounded, async t => {
  const host = await opened(t);
  const transport = new Unplugging();
  const app = await opened(t, transport);
  assert.equal((await app.ping(host.address())).path.kind, "direct");
  assert.equal(transport.dials, 1);

  transport.unplug();
  await assert.rejects(app.ping(host.address(), { timeoutMs: 1_000 }), (error: unknown) => error instanceof MeshError && error.status === 504,
    "a connection that went silent is reused as it is, and its request waits for its whole time");
  assert.equal(transport.dials, 1);

  await app.networkChanged();
  assert.equal(transport.changes, 1, "iroh is told");
  const started = performance.now();
  assert.equal((await app.ping(host.address(), { timeoutMs: 15_000 })).path.kind, "direct", "once told, the endpoint checks the connection, drops it and dials again");
  assert.ok(performance.now() - started < 10_000, "within the check's few seconds, not the request's whole time");
  assert.equal(transport.dials, 2);
});

test("after a network change, a connection that still answers its check is kept, by every request that was waiting on it", bounded, async t => {
  const host = await opened(t);
  const transport = new Unplugging();
  const app = await opened(t, transport);
  await app.ping(host.address());
  await app.networkChanged();
  const answered = await Promise.all([app.ping(host.address()), app.ping(host.address()), app.ping(host.address())]);
  assert.ok(answered.every(item => item.path.kind === "direct"));
  assert.equal(transport.dials, 1, "the connection that answered its check carries on");
  await app.ping(host.address());
  assert.equal(transport.dials, 1);
});

test("a check that answers after a newer network change leaves the connection to be checked again for that one", bounded, async t => {
  const host = await opened(t);
  const transport = new Unplugging();
  const app = await opened(t, transport);
  await app.ping(host.address());
  assert.equal(transport.opens, 1);

  transport.slowMs = 300;
  await app.networkChanged();
  const first = app.ping(host.address());
  await new Promise(resolve => { setTimeout(resolve, 100); });
  await app.networkChanged();
  await first;
  assert.equal(transport.opens, 3, "the first change's check, then the ping");

  transport.slowMs = 0;
  await app.ping(host.address());
  assert.equal(transport.opens, 5, "the second change still has the connection checked before its next use");
  await app.ping(host.address());
  assert.equal(transport.opens, 6, "and then no more");
  assert.equal(transport.dials, 1);
});

test("an endpoint whose transport can't be told of a network change still checks its connections", bounded, async t => {
  const host = await opened(t);
  const app = await opened(t);
  await app.ping(host.address());
  await app.networkChanged();
  assert.equal((await app.ping(host.address())).path.kind, "direct");
});
