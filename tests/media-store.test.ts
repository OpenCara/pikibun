import assert from "node:assert/strict";
import test from "node:test";
import { mediaStore, type ObjectUrls } from "../packages/client/src/media-store.js";

function urls(): ObjectUrls & { live: Map<string, Blob>; revoked: string[] } {
  const live = new Map<string, Blob>();
  const revoked: string[] = [];
  let made = 0;
  return {
    live, revoked,
    create(blob) {
      const url = `blob:test/${++made}`;
      live.set(url, blob);
      return url;
    },
    revoke(url) {
      assert.ok(live.delete(url), `${url} is revoked once, while it is live`);
      revoked.push(url);
    },
  };
}

function disk(files: Record<string, string>) {
  const reads: string[] = [];
  return {
    reads,
    files,
    read: (path: string) => async () => {
      reads.push(path);
      return new Blob([files[path]!]);
    },
  };
}

const text = (made: ReturnType<typeof urls>, url: string) => made.live.get(url)!.text();

test("each message keeps the file as it first showed it, and a later message, a copy or a retry reads it again", async () => {
  const made = urls();
  const store = mediaStore({ urls: made });
  const files = disk({ "out/plot.png": "first" });
  const first = await store.take("s1\n0:1\nout/plot.png", false, files.read("out/plot.png"));
  assert.equal(await text(made, first), "first");
  files.files["out/plot.png"] = "second";
  assert.equal(await store.take("s1\n0:1\nout/plot.png", false, files.read("out/plot.png")), first, "the same message shown again keeps its own copy");
  const later = await store.take("s1\n0:5\nout/plot.png", false, files.read("out/plot.png"));
  assert.notEqual(later, first);
  assert.equal(await text(made, later), "second", "a later message that shows the path shows the file as it is now");
  const copied = await store.take(undefined, false, files.read("out/plot.png"));
  assert.equal(await text(made, copied), "second", "a copy or a download reads the file again");
  store.release(copied);
  assert.deepEqual(made.revoked, [copied], "what no message keeps goes as soon as it is let go");
  store.release(copied);
  assert.deepEqual(made.revoked, [copied], "a second release of the same hold changes nothing");
  const retried = await store.take("s1\n0:1\nout/plot.png", true, files.read("out/plot.png"));
  assert.equal(await text(made, retried), "second", "a retry reads the file again");
  assert.ok(made.live.has(first), "the first copy is still held by what shows it");
  store.release(first);
  assert.ok(made.live.has(first), "held twice, released once");
  store.release(first);
  assert.ok(!made.live.has(first), "the retry took the message's place, so the copy it replaced goes when nothing holds it");
  assert.equal(await store.take("s1\n0:1\nout/plot.png", false, files.read("out/plot.png")), retried, "the message keeps the copy the retry read");
  assert.equal(files.reads.length, 4);
});

test("past its limit the store lets go of the oldest copies nothing holds, and never hands out one it let go of", async () => {
  const made = urls();
  const store = mediaStore({ keptBytes: 10, urls: made });
  const files = disk({ "a.mp4": "aaaa", "b.mp4": "bbbb", "c.mp4": "cccc", "d.mp4": "dddd" });
  const a = await store.take("s1\n0:1\na.mp4", false, files.read("a.mp4"));
  const b = await store.take("s1\n0:2\nb.mp4", false, files.read("b.mp4"));
  store.release(a);
  store.release(b);
  assert.deepEqual(made.revoked, [], "under the limit, a message's copy is kept for when it is shown again");
  assert.equal(await store.take("s1\n0:1\na.mp4", false, files.read("a.mp4")), a, "and shown again, it is the most recently used");
  store.release(a);
  const c = await store.take("s1\n0:3\nc.mp4", false, files.read("c.mp4"));
  assert.deepEqual(made.revoked, [b], "the least recently used copy goes first");
  assert.deepEqual(store.kept(), { urls: 2, bytes: 8 });
  const again = await store.take("s1\n0:2\nb.mp4", false, files.read("b.mp4"));
  assert.notEqual(again, b, "a message whose copy went reads the file again rather than get a revoked URL");
  assert.equal(await text(made, again), "bbbb");
  assert.deepEqual(made.revoked, [b, a]);
  const d = await store.take("s1\n0:4\nd.mp4", false, files.read("d.mp4"));
  assert.ok(made.live.has(c) && made.live.has(again) && made.live.has(d), "what is held stays, even past the limit");
  assert.deepEqual(store.kept(), { urls: 3, bytes: 12 });
  store.release(c);
  assert.deepEqual(made.revoked, [b, a, c], "once let go, it goes to bring the store back under its limit");
  assert.deepEqual(store.kept(), { urls: 2, bytes: 8 });
});

test("a failed read keeps nothing and leaves a message's earlier copy as it was", async () => {
  const made = urls();
  const store = mediaStore({ urls: made });
  const first = await store.take("s1\n0:1\nclip.mp4", false, async () => new Blob(["clip"]));
  await assert.rejects(store.take("s1\n0:1\nclip.mp4", true, async () => { throw new Error("This file is 300 MB"); }), /300 MB/);
  await assert.rejects(store.take(undefined, false, async () => { throw new Error("gone"); }), /gone/);
  assert.deepEqual(store.kept(), { urls: 1, bytes: 4 });
  store.release(first);
  assert.equal(await store.take("s1\n0:1\nclip.mp4", false, async () => { throw new Error("not read again"); }), first);
  store.release("blob:test/unknown");
  assert.deepEqual(made.revoked, []);
});

test("the URL the page makes is the one it revokes", async () => {
  const store = mediaStore();
  const url = await store.take(undefined, false, async () => new Blob(["RIFF"], { type: "audio/wav" }));
  assert.match(url, /^blob:/);
  assert.equal(await (await fetch(url)).text(), "RIFF");
  store.release(url);
  await assert.rejects(fetch(url));
});
