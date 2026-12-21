# A session's app in its panel, and desktops for apps that have no web page

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

A session that serves a web app with the [tunnel](tunnel.md) could show it only as an address: the panel's **Online**
section opened it in another browser, and the **Browser** tab showed what the agent's own browser saw, as screenshots.
Nobody could use the app beside the conversation, and an app with no web page at all (Blender's window, a game, an
OpenGL viewer) couldn't be shown anywhere. A session on a GPU host is where both matter most: the work runs on the
host's GPU and the person drives it from wherever they are, a phone included. This note covers four parts: the
panel's **App** tab, what lets the web client frame the app, desktops in the sandbox, and NVIDIA's devices.

## Decisions

1. **The App tab shows the tunnel's app itself.** While the session has a tunnel online, the panel's **App** tab is a
   web view of the tunnel's link (`SessionTunnelView.url`, the address with its secret, which the panel already shows
   its writers in **Online**): the person's clicks, typing and scrolling go to the app in the sandbox and its answers come back, so
   it works as a remote control of the app rather than a picture of it. Its toolbar names the address, says whether
   cloudflared is connected, and has **Reload** (the link again, with its secret, so a page that lost its cookie gets
   in), **Open** (in the system's browser) and the panel's full width. Without a tunnel it says how to get one. Nothing
   new is asked of hosts or the Pikibun server: the tab reads the view the panel already has.
2. **Who uses it: whoever may write to the session.** The tab first showed the app to whoever read the session's view,
   which carried the link for every reader. That made reading a session operating its app, a desktop included, and so
   running code in its sandbox through an app's console, while browsing its files, starting a tunnel and sending it a
   message all take `write` (finding 76 of the architecture review, issue 479). The Pikibun server now sends the link
   only in views for people who hold `write` (decision 13 of [the tunnel](tunnel.md)), and the tab is theirs: a reader
   is told that using the app takes the session collaborator role (`appUnavailable`), as the Files, Changes and Browser
   tabs say of theirs, and a view without the link frames nothing whatever the session record says. The tab stays in
   the panel's list for everyone, as those tabs do. A reader still sees in **Details** that the app is online, where
   and until when. A tunnel started with `access: "public"` is open to anyone at its address, which readers see, so
   **Details** lets them open it; the tab stays the writers' all the same, so that one rule decides it.
3. **A web view of its own.** The web view is `incognito`, so the app's cookies and storage live as long as the tab
   and never mix with another app's or the client's, and it has no `onMessage`, so the page can't talk to the client.
   In the apps it is the platform's web view, where the app's page is the top-level page; on the web it is Native
   Shell's sandboxed `<iframe>`, which keeps the page's own origin (`allow-same-origin` only for other sites' pages),
   so the page never reaches the client's origin, its cookies or its storage. Where the platform shows no web view,
   or refuses the address, the tab says so and offers **Open**.
4. **The web client may frame quick tunnels, and nothing else.** The client's page had no `frame-src`, so frames fell
   back to `default-src 'self'` and a `trycloudflare.com` frame was refused. The page's policy now has
   `frame-src 'self' https://*.trycloudflare.com`: the same `'self'` as before for the runtime's own frames, and Cloudflare's
   quick tunnels, the only addresses a tunnel has. `frame-ancestors 'none'` is unchanged: nothing may frame the client.
5. **The link's cookie inside a frame.** The tunnel's gate admits a browser by a cookie it sets when the link is
   opened, `SameSite=Lax`. In a frame of the Pikibun page the tunnel is a third party: browsers don't send a `Lax`
   cookie there, and block or partition third-party cookies, so every request after the first was refused. When the
   link is opened in a frame (`Sec-Fetch-Dest: iframe` or `frame`), the gate also sets `pikibun_tunnel_frame`,
   `SameSite=None; Secure; HttpOnly; Partitioned` ([CHIPS](https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Privacy_sandbox/Partitioned_cookies)),
   and admits either cookie. A partitioned cookie is kept for the top-level site it was set under, the page that framed
   the link, and sent only under it: other sites never send it, so cross-site requests to the tunnel (a form another
   page posts) carry no secret, as with the `Lax` cookie. A top-level visit still gets the `Lax` cookie alone, because a
   `SameSite=None` cookie set there would go with cross-site navigations to the tunnel. A browser that keeps no
   third-party cookie at all (Safari, without partitioned cookies) gets the gate's refusal in the frame, which then says
   to open the app in its own tab; the tab's **Open** does that. The gate takes both cookies out of what the server
   receives.
6. **Desktops: `serve.desktop`.** An app with no web page gets one: `serve` (the browser's and the tunnel's) takes
   `desktop: {width?, height?}` (from 320×240 to 3840×2160, 1280×800 by default). The program then starts on a virtual
   display of its own, and the port shows that display: a viewer page (noVNC) whose WebSocket reaches the display's VNC
   server. Through the tunnel it is a remote desktop, in the App tab or any browser; with the browser tool the agent
   sees, and clicks into, the same desktop. Everything else about `serve` is as it was: the program is still one of the
   `node` and `python` tools' programs, checked as those tools check them (a desktop app starts from a Python or Node.js
   launcher), and the tunnel's gate, link and lifetime are unchanged.
7. **The desktop's parts, in the sandbox.** `sandbox-python/desktop.py`, standard-library Python embedded like the
   other drivers and written afresh at each sandbox open, runs between the driver and the program: it starts TigerVNC's
   `Xvnc` on a free display (`-nolisten tcp`, no VNC password, its RFB server on a Unix socket only: decision 10, and
   its X display behind a cookie: decision 11),
   runs the program with `DISPLAY` and `XAUTHORITY` set, a fontconfig file of its own (the sandbox has no `/etc/fonts`, as the browser found) and its output passed on, and
   serves the viewer's files and the WebSocket bridge on the declared port, on loopback. The bridge relays binary
   WebSocket frames to the display's RFB socket and back (RFC 6455: masked client frames, ping, close; at most 16 viewers,
   frames up to 16 MiB). It pings each viewer every 30 seconds and lets go of one it hasn't heard from in 90 (a laptop
   that slept, a dropped network), so dead viewers don't hold the 16 places. Two desktops of one session (the tunnel's
   and a browser call's) share its `/tmp`, so both can pick the same free display: an `Xvnc` that exits before its
   display is ready is tried again on the next one, five times at most. The viewer's files are served by the request's
   normalized path inside noVNC's directory, which can't climb out of it; where a distribution links a file elsewhere
   (a shared JavaScript library), the link is followed, since that directory is the host's read-only `/usr`, which the
   session can't change. It ends when the program does, or when it is stopped, and takes the display with it. There is
   no window manager: one more program to find on hosts, for an app that is usually one window; windows open at the
   top left without decorations. The viewer's page is noVNC's own `vnc.html`, asked to connect at once, scale the
   display to the frame and reconnect after a drop.
   **Its own address only** (finding 93 of #654). In a session on the host itself, with no network namespace, the
   port is on the host's own loopback, and a WebSocket isn't bound by CORS: any page the host's person opened could
   have opened `ws://127.0.0.1:<port>/websockify` and driven the desktop, and a name rebound to 127.0.0.1 (DNS
   rebinding) could have read its pages. The helper now answers only a `Host` that is a loopback name (`localhost`,
   `*.localhost`, `127.x.x.x`, `[::1]`) or a quick tunnel's (`<name>.trycloudflare.com`, which cloudflared passes on
   and no page can point at loopback), and opens the WebSocket only where its `Origin` is that same address, or where
   there is no `Origin` (a program, not a page). The browser tool's Chromium and the App tab load the viewer at one of
   those addresses, so both work as before. That leaves a program of another local user on that host, which sends
   whatever `Host` and `Origin` it likes: decision 10 closes that.
8. **The host's programs.** Nothing is downloaded: `Xvnc` (TigerVNC: `tigervnc-standalone-server` on Debian and Ubuntu,
   `tigervnc-server-minimal` on Fedora, `tigervnc` on Arch) and noVNC's files (`novnc`, found under `/usr/share/novnc`
   or `/usr/share/webapps/novnc`) come from the host's packages, which the sandbox sees in its read-only `/usr`. Where
   one is missing, the call fails before anything starts and says which package installs it. Debian and Ubuntu install
   TigerVNC's server as `/usr/bin/Xtigervnc`, and `/usr/bin/Xvnc` is a link to it through `/etc/alternatives`. The Linux
   sandbox's `/etc` holds only the files it writes for the session, so there that link leads nowhere. The helper
   therefore looks for `Xvnc` and then for `Xtigervnc` on its `PATH`. Before this, a desktop in the Linux sandbox of a
   Debian or Ubuntu host stopped at once, saying that the host lacked TigerVNC; the real `Xvnc`'s test (decision 11)
   found it. The desktop draws with the CPU: `Xvnc` has no GPU acceleration, so OpenGL in it is Mesa's software
   renderer, while compute (CUDA, ROCm) still reaches the GPU the host lends.
9. **NVIDIA's devices with the render nodes.** A host's owner who lends the GPU lent its DRM render nodes (or WSL's
   `/dev/dxg`), which is what OpenGL, Vulkan and VA-API need, but CUDA opens NVIDIA's own character devices. Where the
   host has them, `gpuMounts` now also binds `/dev/nvidiactl`, `/dev/nvidia-uvm`, `/dev/nvidia-uvm-tools`,
   `/dev/nvidia-modeset` and each `/dev/nvidia<N>`, as devices, never through a symbolic link. The driver's libraries
   and `nvidia-smi` are in the host's `/usr`, which the sandbox already sees. The kind the connector reports stays
   `render` (or `dxg`): a new kind would make older Pikibun servers refuse the connector's manifest. A host with
   NVIDIA's devices and no render node lends them as `render` too.
10. **No RFB port, and a secret for the bridge** (finding 93 of #654, issue 747). On a host that runs sessions on itself,
    the bridge's port and `Xvnc`'s RFB port were on the host's loopback, which every local user reaches, and `Xvnc`
    takes no password: another user's program could drive the desktop. Now:
    - **`Xvnc` listens on a Unix socket only**: `-rfbport -1 -rfbunixpath <dir>/rfb-<display> -rfbunixmode 0600`, in a
      directory the helper makes for each start with `mkdtemp` (mode 0700) in the session's `TMPDIR`, or in `/tmp` where
      that path is too long for a socket's (a Unix socket's path is at most 104 bytes on macOS, 108 on Linux). The
      bridge connects to that socket; the directory goes when the desktop ends. TigerVNC has `-rfbunixpath` since 1.9
      (2018), which opened no TCP port beside it until 1.12; from 1.12 `-rfbport -1` turns TCP off. Every distribution
      the hosts' guide names ships a later one. Before starting anything the helper asks `Xvnc -help` for its options,
      and an `Xvnc` without `-rfbunixpath` (an older TigerVNC, or another VNC's `Xvnc`) is refused, saying that the host
      needs TigerVNC 1.9 or later, rather than started on a TCP port.
    - **The bridge takes a secret made at each start.** Whoever starts the helper makes it, `secrets.token_urlsafe(32)`
      (256 bits): the service's driver for the tunnel, the browser's driver for its own `serve`. The helper takes it in
      `PIKIBUN_DESKTOP_SECRET`, which another user can't read (a process's environment is its own user's), refuses to
      start without one of at least 22 URL-safe characters, and takes it out of the environment before the program
      starts. It upgrades a WebSocket only when the request's cookie `pikibun_desktop` is that secret, compared with
      `hmac.compare_digest`, after the `Host` and `Origin` checks and before anything is bridged; anything else gets 403.
      The viewer's files stay open to any loopback request: they are the host's noVNC package and drive nothing.
    - **The tunnel's gate passes it.** The service's driver tells the connector the secret in its `ready` notice, which
      the connector reads and never shows (a program's own output can't make one: the driver replaces the notices'
      mark in it). `SessionTunnel` gives it to `HostTunnels.open`, and the gate adds `pikibun_desktop=<secret>` to the
      cookies of every request and WebSocket it passes on, after taking out any `pikibun_desktop` a browser sent. The
      browser never holds the secret, so the link, the App tab and the views are as they were, and nothing new needs
      redacting. A public desktop's tunnel, which had no gate, now gets one that admits everyone and only adds the
      cookie, so it stays open to anyone at its address.
    - **The browser tool sets it in Chromium.** The browser's driver, which made the secret, sets it with CDP
      (`Network.setCookie`, `HttpOnly`, `SameSite=Strict`) for `http://localhost:<port>/` and
      `http://127.0.0.1:<port>/` before it opens the page, so the agent opens the desktop at the address it was given.
      The secret is never in a URL, a report or the transcript.
    - **What a cookie means here.** Cookies aren't kept apart by port, so another page on `localhost` in that
      Chromium, during that call, would be sent it; the browser's pages are the session's own, and the desktop ends with
      the call. A person's own browser on the host gets no cookie and so can't drive the desktop at its loopback port
      any more: the App tab and the tunnel's link are the way in.
    - **The X display**, which the same `Xvnc` serves, has an access control of its own: decision 11.
11. **A cookie for the X display** (issue 771). `Xvnc` is an X server as well as an RFB server, and it was started
    without `-auth`. An X server with no authorization file admits every local client, so on a session that runs on
    its host, without the sandbox's own `/tmp` and network namespace, another local user's X client could connect to
    the display (`/tmp/.X11-unix/X<n>`, or Linux's abstract socket of the same name) and read the screen, send keys and
    pointer events, and read the clipboard. Now:
    - **An Xauthority file made at each start.** Before each `Xvnc` it starts, the helper writes `Xauthority` in the
      desktop's 0700 directory, mode 0600: one MIT-MAGIC-COOKIE-1 record of 128 random bits (`secrets.token_bytes`)
      for that attempt's display number and any host name (`FamilyWild`, which libXau's `XauGetBestAuthByAddr`
      matches whatever the client's host name, so a sandbox's own host name, or a host renamed while the desktop runs,
      doesn't lose it). It writes libXau's format
      itself (a 16-bit family, then the address, the display number, the protocol's name and the cookie, each after
      its 16-bit big-endian length), so the host needs no `xauth`. A client looks for its display's number, so when
      `Xvnc` exits before its display is ready and the next number is tried, the file is written again for that one.
    - **`Xvnc -auth <file>`, and the program gets it.** An X server given a file reads every record in it when a client
      connects for the first time (and again when the file changes), and once it holds one, it admits only the
      clients that present it; while the file is missing or holds none it admits every local client (`os/auth.c`,
      `CheckAuthorization`). So the file is written before `Xvnc` starts and goes, with the directory, only after
      `Xvnc` has stopped. The program gets the file in `XAUTHORITY`, in place of any the host's environment named,
      and the programs it starts inherit it; an X client started by any other command doesn't have it.
    - **No abstract socket on Linux, where the path socket can be made.** On Linux, X's `local` transport is the
      abstract socket `@/tmp/.X11-unix/X<n>`, which has no file permissions and reaches across mount namespaces, and
      `unix` is the path socket (libxtrans' `Xtranssock.c`; `-nolisten <transport>` is in `Xserver(1)`, which
      TigerVNC's `Xvnc(1)` refers to for the X server's options). There the helper passes `-nolisten local`, so the
      display has the path socket only; current libxtrans clients no longer connect to abstract sockets anyway. An
      `Xvnc` with no listener at all can't start, so the helper does it only where `/tmp/.X11-unix` is a directory,
      not a link, that the session can write to, or is missing from a writable `/tmp`. WSLg mounts it read-only (or
      links it to `/mnt/wslg`), so a session on a WSL host keeps the abstract socket, which the cookie guards like the
      path one. Off Linux, `local` is the path socket itself, and nothing is dropped. `-nolisten tcp` was passed
      already.
    - **What the cookie is for.** The path socket is in the shared `/tmp/.X11-unix`, not in the desktop's directory,
      so in a session on its host other users still reach the socket: the cookie is what keeps them off the display.
      A program of the session's own user can read the file, as it can read the session's other files.
    - **Checked against a real `Xvnc`.** `tests/desktop-xvnc.test.ts` runs the helper on Linux with TigerVNC's own
      `Xvnc` and with `xdpyinfo` as the desktop's program. CI's `tests (sandbox)` part installs both
      (`tigervnc-standalone-server` and `x11-utils`, without recommended packages). Its image, Ubuntu 26.04, has
      TigerVNC 1.15.0 (`1.15.0+dfsg-2build1`, built on X.Org 21.1.21). The test checks that:
      - the desktop's program opens the display with the `XAUTHORITY` the helper gave it, and finds the size the
        desktop was given;
      - a client with no cookie (`XAUTHORITY=/dev/null`) is refused with the X server's own reason;
      - a client with a cookie of its own gets `Invalid MIT-MAGIC-COOKIE-1 key`, and a client given the file is
        admitted;
      - `/proc/net/unix` lists the path socket `/tmp/.X11-unix/X<n>` and no abstract `@/tmp/.X11-unix/X<n>`;
      - once the desktop stops, the file and its directory are gone, and nothing listens on the display.

      A second case runs the helper in bubblewrap, with the Linux sandbox's namespaces, its four `/etc` files and a
      `/tmp` that links to a writable directory with no `.X11-unix`. There `-nolisten local` leaves `Xvnc` to make that
      directory itself, which it does, and the same probes, run by the desktop's program, pass. That case also found
      the `/etc/alternatives` link of decision 8.

      Each check was seen to fail once on CI: against a helper without `-auth`, both cases admit the client with no
      cookie; against one without `-nolisten local`, both list the abstract socket. Where `Xvnc` (with `-rfbunixpath`)
      or `xdpyinfo` is missing, the tests skip. CI sets `PIKIBUN_TEST_XVNC=required`, which makes them fail instead, so
      the job can't pass by skipping them.

## Where things are

| Part | Where |
|---|---|
| The App tab | `apps/nsh/src/session-panel/App.tsx` (`appUnavailable`); `index.tsx` (the tab, its width) |
| The page's policy | `packages/shared/src/page-policy.ts` (`pageContentSecurityPolicy`), sent by `apps/server/src/static.ts` and signed into the web build; `tests/static.test.ts` |
| The gate's cookies | `apps/runner/src/tunnel-gate.ts` (`TUNNEL_DESKTOP_COOKIE` for a desktop's secret); `tests/tunnel.test.ts` |
| `serve.desktop` | `packages/shared/src/browser.ts` (`BrowserServe`, `desktopLimits`); `apps/runner/src/browser-command.ts` (`serveRequest`); `session/tools/browser.ts` |
| The desktop helper | `apps/runner/src/sandbox-python/desktop.py` (`DESKTOP_DRIVER`), started by `service.py` and `browser.py`; `sandbox.ts` mounts it at `/opt/pikibun/desktop/pikibun-desktop` |
| NVIDIA's devices | `apps/runner/src/host-config.ts` (`gpuMounts`); `tests/host-config.test.ts` |
| Tests | `apps/nsh/tests/panel.test.tsx` (the App tab), `tests/desktop-driver.test.ts` (the helper, with a stand-in `Xvnc` on a Unix socket, the `Host`, `Origin` and secrets it refuses, an `Xvnc` without `-rfbunixpath`, the display's Xauthority file: `-auth`, `XAUTHORITY`, its record, mode and removal, and its number through a retry, Debian's `Xtigervnc` where `Xvnc` is a broken link, and the service's secret), `tests/desktop-xvnc.test.ts` (the helper with a real TigerVNC `Xvnc`: the cookie the display takes, no abstract socket, the file's removal, and the Linux sandbox's `/tmp`), `tests/tunnel.test.ts` (the secret from the `ready` notice to the gate's cookie), `tests/browser-command.test.ts` (Chromium's cookie), `tests/static.test.ts`, `tests/sandbox-python.test.ts` |

## Later

- **GPU-drawn desktops**: VirtualGL in front of `Xvnc`, or a streamer that encodes on the GPU (WebRTC), for 3D apps.
- **Named tunnels** ([the tunnel's Later](tunnel.md#later)) would let the client frame one address per session.
