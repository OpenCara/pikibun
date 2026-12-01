import assert from "node:assert/strict";
import test, { after } from "node:test";
import { randomBytes } from "node:crypto";
import { irohTransport } from "../apps/runner/src/mesh/iroh.js";
import { meshLimits } from "../packages/shared/src/mesh.js";
import { MeshEndpoint, MeshError } from "../packages/shared/src/mesh-endpoint.js";
import { publicKeyOfSecret } from "../packages/shared/src/mesh-keys.js";
import type { MeshTransport, MeshTransportEndpoint, MeshTransportOptions } from "../packages/shared/src/mesh-transport.js";
import { transportContract } from "./helpers/mesh-transport-contract.js";

const bounded = { timeout: 60_000 };

setTimeout(() => { process.stderr.write("tests/mesh-transport.test.ts: still running after 240s\n"); process.exit(1); }, 240_000).unref();
after(() => { setTimeout(() => { process.stderr.write("tests/mesh-transport.test.ts: still running 15s after its last test\n"); process.exit(1); }, 15_000).unref(); });

transportContract({ name: "iroh's Node.js binding", transport: irohTransport(), relays: "none", bind: "127.0.0.1:0", path: "direct", stopsAtOnce: false, limitsStreams: false });

class Counting implements MeshTransport {
  readonly opened: MeshTransportOptions[] = [];
  constructor(private readonly inner: MeshTransport) {}
  open(options: MeshTransportOptions): Promise<MeshTransportEndpoint> {
    this.opened.push(options);
    return this.inner.open(options);
  }
}

test("the mesh's endpoint asks a transport for nothing but what the interface names", bounded, async t => {
  const transport = new Counting(irohTransport());
  const secret = randomBytes(32);
  const first = await MeshEndpoint.open({ transport, secret, relays: [], bind: "127.0.0.1:0" });
  t.after(() => first.close());
  const second = await MeshEndpoint.open({ transport, secret: randomBytes(32), relays: "none", bind: "127.0.0.1:0" });
  t.after(() => second.close());
  assert.deepEqual(transport.opened.map(options => [options.alpn, options.relays, options.bind, options.secret.length, options.streams]),
    [["pikibun/mesh/1", "none", "127.0.0.1:0", 32, meshLimits.streams], ["pikibun/mesh/1", "none", "127.0.0.1:0", 32, meshLimits.streams]], "an empty list of relays is no relay");
  assert.deepEqual(transport.opened.flatMap(options => Object.keys(options)).filter(key => !["secret", "alpn", "relays", "bind", "streams"].includes(key)), []);
  assert.equal(first.device, await publicKeyOfSecret(secret));
  assert.equal((await first.ping(second.address())).path.kind, "direct");
  await assert.rejects(MeshEndpoint.open({ transport, secret: randomBytes(31) }), /32 bytes/);
  await assert.rejects(MeshEndpoint.open({ transport, secret, relays: ["relay.example"] }), /Invalid relay address/);
  assert.equal(transport.opened.length, 2, "and is asked for nothing when what it was given is wrong");
  await assert.rejects(first.ping(first.address()), (error: unknown) => error instanceof MeshError && error.status === 400);
});
