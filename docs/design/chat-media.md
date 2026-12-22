# A session's media on the device

The chat shows an image, a video, a sound or a 3D model from a session's worktree where a message names it, and the
Files tab, **Copy** and **Download** do the same with any of those files ([the user docs](../sessions.md#images-videos-audio-and-3d-models-in-the-chat)).
Each asks the door for the file (`POST /api/sessions/:session/media`), which reads it from the session's host in parts
(`mediaFile` in `packages/client/src/mesh-api.ts`) and keeps its bytes on the device as a `blob:` URL. That URL is a
snapshot: the file as it was when it was read. This note says who keeps those snapshots, for how long, and when the
file is read again (issue 802).

## What went wrong

The app kept each link per person, session and path for up to 55 minutes (`apps/nsh/src/lib/media-links.ts`), and asked
again only when its `expiresAt` was 5 minutes away. That cache came from the Pikibun server's links (#540), short-lived
URLs whose every load read the file again, so keeping the URL kept no content. Since the cut-over to the mesh (#593)
the link holds the content, and the cache kept it:

- The agent iterates on a picture by writing the same path again and showing it again. The new reply got the cached
  link and showed the first picture, and since #801 **Download** saved that old picture under the file's name and
  **Copy** copied it. The Files tab's **Refresh file** refreshed the listing, not the picture.
- The door revoked its URLs past 512 MiB, oldest first, whether something still used them or not, while the app's
  cache went on handing them out: a broken image or "couldn't be played", which **Retry** couldn't mend, and a
  download of a revoked URL that the web page reported as done.

Three caches held the same file, each with its own key and its own eviction: the door's blobs, the app's links, and
the played files (`apps/nsh/src/lib/media-files.ts`). None told the others.

## Decisions

1. **One owner: the door's store.** `mediaStore` (`packages/client/src/media-store.ts`) keeps the snapshots, the keys
   they were asked by and who holds them. The app's link cache is gone; `mediaLink` asks the door each time, and the
   link has no `expiresAt` (nor `mediaLimits.linkSeconds`).
2. **A message keeps the file as it first showed it.** The transcript asks with the ID of the entry that shows the file
   (`entry`), and the store keys the snapshot by session, entry and path. The same entry shown again gets the same URL
   without reading the file: the transcript's list recycles its rows as they scroll out of view, a reply renders again
   as it streams, and a session is opened again, and none of that should read a 10 MB image or a 200 MB video over the
   mesh again, or write it again into the played files. A later entry that shows the same path has its own key, so the
   store reads the file as it is now: a file written again shows as written in the reply that shows it again. That
   holds while the first read is still under way too (#858): the store keeps each key's read under way, and an ask
   under that key waits for it and takes a hold on its snapshot instead of reading the file again, as the app's link
   cache did before this store by keeping the promise rather than the answer. A large video is the file most likely
   to be asked for again before it arrives, as its row scrolls out and back or its reply streams. A **Retry**
   (`fresh`) starts a read of its own, which becomes the key's read under way; an ask from before it keeps the older
   read's snapshot, which no message keeps once that ask lets go. A read that fails fails each ask that shared it and
   leaves nothing under way, so the next ask reads again.
3. **Everything else reads the file as it is now.** A view that isn't a message asks with no key, which always reads
   the file: the Files tab, each time it opens a file and at **Refresh file** (its media takes a `revision` that the
   button raises), and **Copy** and **Download**, which take the file as it is at the press, not as an older reply
   showed it. The Files tab's **Download** asks with `download`, which takes a file of any type (as
   `application/octet-stream` where it isn't media) and no `entry`. **Retry** asks with the entry and `fresh`, which reads the file again and gives the entry the new
   snapshot. A 3D model's companion files (textures, buffers) are asked under the model's entry, as the model is.
4. **Each answer is held until its caller lets go.** An answer is one hold on its URL, which its caller releases with
   `POST /api/sessions/:session/media/release`: a message or the Files tab when the view showing it goes or asks again,
   Copy and Download when they are done, a model's companion once the viewer has its bytes. On the web, **Download**
   hands the URL to the page (`page.saveFile`), which clicks a link that the browser follows after the call returns, so
   the app lets go of it a minute later, as `host.js` does with a URL it made itself. A release goes to the device's
   own door, never over the network: in the app's own process, or on the web to the page around the app
   (`mesh.api`). It fails only when that door, and its store with it, are gone, so the app neither retries it nor
   waits for it, and the store puts no age limit on a hold.
5. **The store revokes only what nothing holds, and forgets the key with it.** A snapshot asked with no key goes as
   soon as it is let go, since nothing can ask for it again. A message's snapshot stays for when the message is shown
   again, until the store keeps more than `mediaLimits.keptBytes` (512 MiB): then those that nothing holds go, least
   recently used first, until it is back under the limit, each with its key, so the next ask for one reads the file
   again instead of getting a revoked URL. A
   snapshot replaced by a later one under the same key (a **Retry**) goes once nothing holds it. Held snapshots stay
   past the limit: they are what is on screen, a few files, as the list mounts only the rows near the viewport.
6. **Played files stay keyed by the URL.** Off the web a video or a sound is played from a copy on disk, found by the
   blob's URL (`playableUrl`). Since a message gets the same URL while the store keeps it, a video shown again plays
   from the copy already written. A revoked URL's copy is never asked for again and goes with that folder's own limit.

## What was not chosen

- **The file's version in the key** (its size and modification time, or a hash), which would let a message shown again
  pick up a file written again without reading it whole. The host's answer to a range carries only `size` and `data`,
  and the app checks it strictly (`checkMediaRange` refuses any other field), so a host that added a modification time
  would break the apps already installed, and hosts not updated would never send it. Asking for the version would
  still cost a round trip to the host each time a message is shown. A message that shows the file as it first showed
  it is what a transcript should do in any case: it records what the agent showed then.
- **No store at all**, every view reading the file again. With rows recycled as they scroll and replies rendered again
  as they stream, that reads large files over and over, and off the web writes each again to disk to play it.
- **The cache in the app, asking the store whether a URL is still kept.** That keeps two maps of the same thing, and
  the store could revoke the URL between its answer and its use.

## Tests

- `tests/media-store.test.ts`: the keys, a later key and an unkeyed ask reading the file again, `fresh`, holds and
  releases, eviction of the least recently used snapshot that nothing holds, and that an evicted key reads again.
  Asks at once (#858): asks under one key while its read is under way share one read and one snapshot, a **Retry**
  during a read takes the key and the asks after it share its read, and a failed shared read fails each ask and
  leaves the next to read again.
- `tests/mesh-media.test.ts`, against a real host: a path written again is read anew for a later entry and for an ask
  with no key, the same entry gets the same URL, a release revokes what no message keeps, and a store with a small
  limit lets go of a message's snapshot, which is then read again.
- `apps/nsh/tests/panel.test.tsx`: a later reply asks under its own entry, **Download** and **Copy** read the file again
  and let go of it, **Retry** asks with `fresh`, and **Refresh file** reads the Files tab's image again. There the
  stand-in for the door answers with `data:` URLs, since a `blob:` URL the test makes doesn't resolve in the app's realm.

Not checked on a device or in a browser: the tests stand in for the players, the clipboard and the page's download.
