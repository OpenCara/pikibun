# The app as one of your devices

The app signs in to nothing: there are no accounts and no Pikibun server ([how it works](../how-it-works.md)). The first time it opens, the app makes a device key on this computer, and then becomes one of your devices, as a host, a phone or a browser is. From then on it keeps a copy of your log and of your workspaces' logs, signs what you change into them, and asks the hosts of your workspaces for their sessions.

Sessions run on hosts: machines of yours, or ones other members offered a workspace. Nothing but a session's host keeps its files and its conversation, so while that host is off the session can't be read from it and no work runs on it.

To run sessions on this computer as well, make the app one of your devices first, then add a [host on this computer](host.md).

## 1. Make the app one of your devices

A new install opens on **Whose device is this?**, which offers four ways:

- **A code from a device that is already yours.** Show one in another app under **Settings → Profile → Devices → Enrol a device**, or on a host with `pikibun mesh enrol`. Paste it under **Code or link** and choose **Enrol this device**, or open its link on this computer: the app then names the device that showed the code by the start of its key, and asks before it enrols. A code works once, for fifteen minutes. See [More devices](../accounts.md#more-devices).
- **A host on this computer's networks, by its token.** Under **or connect to a host nearby**, **Look for hosts** lists the hosts that answer on this computer's Wi-Fi or LAN and its Tailscale and ZeroTier networks, and one you name by its address or its Tailscale name. Choose **Connect** on one and give the token that `pikibun mesh token` shows on it: the app becomes one of that host's person's devices. See [Finding a host on your network, and its token](../hosts.md#finding-a-host-on-your-network-and-its-token).
- **Start as a new person.** Do this only if you have no other device with Pikibun: it founds a new identity with this app as its first device, in no workspace, and doesn't find someone you already are elsewhere. The app then shows your **recovery code**, once. Write it down, then choose **I wrote it down: forget it on this device**; with **Not yet: keep it here and remind me**, the app's main page reminds you until you have. See [Becoming someone](../accounts.md#becoming-someone).
- **Restore from a backup.** Choose the backup file and type its passphrase: the app becomes one of your devices, with your workspaces, and none of your other devices needs to be running. See [A backup of your identity](../accounts.md#a-backup-of-your-identity).

The app has no GitHub or password sign-in, and nothing of Pikibun needs one ([Signing in with GitHub or a password](../accounts.md#signing-in-with-github-or-a-password)).

**Settings → Profile → Devices** lists your devices, this one marked **This device**, and shows the codes that enrol another: **Enrol a device** for an app or a host, **Enrol a browser** for Pikibun in a browser.

### Joining a workspace

A workspace is joined by a code that one of its owners or admins shows (**Settings → Workspaces →** the workspace **→ Members → Invite**, or `pikibun mesh invite` on a host). Paste it under **Settings → Workspaces → Join by a code**, or open its link. It admits one person, once, within fifteen minutes, and it isn't a code that enrols a device: the first screen refuses it, so make the app one of your devices first. **New workspace** on the same page founds one with you as its first owner. See [Quick start](../quick-start.md).

## 2. Find a host for your sessions

Sessions need a host that is running. **Settings → Hosts** lists:

- **Hosts**: your own, which are the hosts among your devices, each with how this device reaches it (on this computer, a LAN, Tailscale, ZeroTier or the internet; directly or through a relay). Your hosts run your sessions in every workspace you belong to.
- **On this network**: **Look for hosts** finds the hosts that answer on this computer's networks. One of another identity, such as a computer just started with `pikibun connect`, becomes one of your hosts with its token ([how, and when it may](../hosts.md#finding-a-host-on-your-network-and-its-token)).
- **Shared with you**: the hosts other members offered your workspaces. Pick one of them, under **Host**, when you start a session in that workspace.

To make another machine one of your hosts (a Linux server, or WSL2), run `npx pikibun@latest connect` there, show a code here under **Settings → Profile → Devices → Enrol a device**, and run `pikibun mesh join CODE` on it (see [Hosts](../hosts.md#starting-one-and-whose-it-is)). Or make this computer a host: see [Hosts on this computer](host.md).

## 3. Work in sessions

- **Start a session:** choose the workspace in the sidebar, or **Personal**, for sessions that belong to no workspace and run on your own hosts. Pick the model in the chat box and the **Host** in the row under it, then describe the task and press Enter. See [Sessions](../sessions.md).
- **Follow and collaborate:** a session's panel holds its details, files, changes, artifacts, browser, schedules and activity. What each member of its workspace may do in it follows from their role there and from the session roles its owner gives (see [Collaborating on a session](../collaboration.md)).
- **Attach files:** drop a file on the chat box, or paste one copied in your file manager.

What you ask of a session goes to the host that runs it, which decides from its own copy of the logs whether your device may. A change you make to a workspace or to your profile is signed by this device and reaches the hosts that are running at once, and the others when they next sync.

The app shows [notifications](../notifications.md) while it's open, once you turn them on under **Settings → Notifications**: it reads them from the hosts that run your sessions.

## While a host is off

Nothing stands in for a host that isn't running. Its sessions can't be read from it, messages can't be sent to them, and no work runs on them; sessions that were working carry on when it starts again.

- The session list holds what the hosts that answer keep, so a host's sessions leave it while the host doesn't answer, and come back with it. **Settings → Hosts** shows that host as **Offline**.
- A session that is open on this device stays on screen, under **Showing the copy kept on this device**, as it was when its host last confirmed it. The device keeps such a copy of a session it opened for an hour. **Reconnect** asks the host again.
- A **Personal** session whose host is off says so at the top. Where that host is one of this computer's, **Start host** starts it; otherwise start it on its own computer (see [Hosts on this computer](host.md#good-to-know)).
- Your workspaces, their members and their settings still show, since this device keeps their logs. What you change is told to each host when it is next up.

## Removing this device

There is no signing out. To stop this app acting as you, remove it from your devices: **Settings → Profile → Devices → Remove**, on this device's own row, or from a device of yours that was enrolled before it. The app then asks **Whose device is this?** again. Your other devices, your workspaces and your sessions are untouched: sessions stay on their hosts.

A removal reaches each host when it next hears of it; until then that host still answers the removed device ([what that means](../design/mesh.md#what-it-doesnt-protect-against)). If a device is lost, remove it from an older device, or with your recovery code ([You and your devices](../accounts.md#more-devices)).
