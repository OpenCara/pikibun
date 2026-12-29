import { describe, expect, test } from "nsh/test";
import { createMeshDoor } from "../../../packages/client/src/mesh-api";
import type { MeshClient, MeshIdentity } from "../../../packages/client/src/mesh-client";
import { MemoryKeep } from "../../../packages/shared/src/mesh-storage";
import { auth, refreshIdentity, restore } from "../src/lib/auth";
import { provideMesh, type AppMesh } from "../src/lib/mesh";
import { user } from "./fixtures";

const ANA = "a".repeat(43);
const BEA = "b".repeat(43);
const DEVICE = "d".repeat(43);
const SEEN = "seen-hosts.json";

describe("a change of the device's person", () => {
  test("removes the file the door kept of its hosts' answers, as the app's other kept data, and keeps it while the device stays its person's", async () => {
    let person = ANA;
    let enrolled = true;
    const identity = (): MeshIdentity => ({ person, git: {}, device: DEVICE, devices: [], enrolled, leaving: [], recovery: true, recoverySaved: true });
    const keep = new MemoryKeep();
    const client = { identity: async () => identity(), logs: { keep }, onChange: () => () => undefined, onSessionsChanged: () => () => undefined, onRoomChanged: () => () => undefined } as unknown as MeshClient;
    const door = createMeshDoor({ client });
    const mesh: AppMesh = {
      kind: "app",
      device: DEVICE,
      api: async <T,>(path: string) => {
        if (path !== "/api/me") throw new Error(`The stand-in answers /api/me alone, not ${path}.`);
        return { user: { ...user, id: person } } as T;
      },
      identity: async () => identity(),
      enrol: async () => person,
      found: async () => ({ person, recoveryCode: "" }),
      recover: async () => person,
      follow: async () => ({ status: 499, reason: "The stand-in follows nothing" }),
      onChange: () => () => undefined,
      forget: () => door.forget(),
    };
    const keptFor = (of: string) => keep.write(SEEN, JSON.stringify({ version: 2, person: of, answers: {}, links: {} }));
    const kept = async (expected: boolean) => {
      for (let attempt = 0; attempt < 100 && (await keep.read(SEEN) !== undefined) !== expected; attempt++) await new Promise(done => setTimeout(done, 10));
      return await keep.read(SEEN) !== undefined;
    };

    await keptFor(ANA);
    provideMesh(async () => mesh);
    await restore();
    expect(auth().status).toBe("signedIn");
    await refreshIdentity();
    expect(await kept(false)).toBe(true);

    person = BEA;
    await refreshIdentity();
    const now = auth();
    expect(now.status === "signedIn" ? now.user.id : null).toBe(BEA);
    expect(await kept(false)).toBe(false);

    await keptFor(BEA);
    enrolled = false;
    await refreshIdentity();
    expect(auth().status).toBe("nobody");
    expect(await kept(false)).toBe(false);
  });
});
