# Desktop app user guide

The Pikibun app for Mac, Windows and Linux is one of your devices: a peer of [Pikibun's network](../how-it-works.md) with a key of its own, beside your hosts, your phone and your browsers. It signs in to nothing, since there is no Pikibun server to sign in to. It keeps a copy of your log and of your workspaces' logs, and asks the hosts of your workspaces for their sessions. It can also start hosts on this computer, which run sessions with the models Pi is signed in to here.

| What you do | What runs on this computer | Guide |
| --- | --- | --- |
| Make the app one of your devices, and work in sessions that run on hosts, here or elsewhere | Only the app | [The app as one of your devices](client.md) |
| Run sessions on this computer, for yourself or for a workspace you share a host with | The app, and each `pikibun` host it starts | [Hosts on this computer](host.md) |

The second builds on the first: the app starts a host only once it is somebody's device, and each host it starts becomes one of that person's devices too.

## Which one do I want?

- **"I already use Pikibun on another device"**: make this app [one of your devices](client.md#1-make-the-app-one-of-your-devices) with a code from that device. Your workspaces and their sessions then show here.
- **"This is my first device with Pikibun"**: choose **Start as a new person** on the app's [first screen](client.md#1-make-the-app-one-of-your-devices), then add a [host on this computer](host.md), so your sessions have somewhere to run.
- **"Someone gave me a code for their workspace"**: that code admits a person, so become one first, in either way above, then [join the workspace](client.md#joining-a-workspace) with it.
- **"I pay for a model subscription and want to use it from Pikibun"**: add a [host on this computer](host.md). Your provider's credentials stay in Pi on this computer. To let teammates use the same subscription, share the host with a workspace.
- **"I don't want my work on anyone else's machine"**: run your sessions on a [host on this computer](host.md). A session's files and its conversation stay on the host that runs it. The app reads them from that host, directly where the two can reach each other and through a relay otherwise, which carries them and can't read them ([what is end to end, and what isn't](../design/mesh-e2ee.md)).

## Install the app

Download the latest `app-v` release from [GitHub Releases](https://github.com/OpenCara/pikibun/releases):

- **macOS** (Apple silicon): `Pikibun-<version>-macos-arm64.dmg`. Open it and drag **Pikibun** to **Applications**. Run it from **Applications**, not from the disk image, so that it can update itself.
- **Windows** (x64): `Pikibun-<version>-windows-x64-setup.exe`. It installs Pikibun for your user only, with no administrator rights needed.
- **Linux** (x86_64): `Pikibun-<version>-linux-x86_64.tar.gz`. Unpack it into a folder you can write to, and start `Pikibun/Pikibun` there. It needs glibc 2.39 or newer, with GTK 4 and WebKitGTK 6.0: Ubuntu 24.04, Debian 13, Fedora 40 or a newer one. Releases 0.55.0 to 0.57.0 needed glibc 2.43 by mistake, so they start only on Ubuntu 26.04 and as new: on an older system, take a later release.

The app checks for new releases when it starts and every six hours, and offers a newer one on its main page: **Update and restart** downloads and installs it, through the proxy your computer's settings or your shell's `https_proxy` name, if any. You can also check under **You → Preferences → This app**, where **Update Pikibun automatically** (off by default) has the app download and install a new release as soon as it finds one, and restart, without asking. See **Updates** on [the apps page](../apps.md) for how an update installs. The first time an updated app starts, it also updates the `pikibun` command it installed for its [hosts](host.md), and restarts the hosts that were running when it quit.

## Settings

There is no page of settings: each is beside what it is about, and **Find anything** (**⌘K**, or **Ctrl+K**) finds one by its name.

- **You**, behind your picture at the top right: your **Profile**, **Devices** (with your recovery code and backups), **Accounts**, what your **Sessions** are given, and your **Preferences** (theme, language, translation, notifications and this app's updates).
- **Machines**: every host of yours, wherever it runs, the ones shared with you, how each is reached, and the defaults yours follow. **This Mac** there (**This Computer** on Windows and Linux) has the hosts this app runs.
- **A workspace's page**: its people, agents, tools, network and settings.

They are read from your logs and asked of your hosts, so they are the same on each of your devices. Only the hosts under **This Mac** and this app's updates are this computer's own.

Keep in mind:

- **The app is one person's device.** It shows that person's workspaces, all at once: there is nothing to switch between. To use it as someone else, remove it from your devices first (see [Removing this device](client.md#removing-this-device)).
- **This Mac can run several hosts at once**, each with its own sandbox and models (on Windows, one in Windows' own sandbox and one in WSL2, say). **Machines → This Mac** lists them and lets you start, stop, add or remove each.
- **Hosting lasts while the app is open.** Quitting the app stops its hosts. Whatever was running when you quit starts again at the next launch.

## What is kept on this computer

- **The app's own data folder** holds its device key and its copy of your logs (`mesh`), the `pikibun` command it installed for its hosts (`cli`), the updates it downloaded (`updates`), the backups of your identity and the exports it saved (`backups`, `exports`), and a copy of each session it opened in the last hour (`kept-sessions`). The device key is a file that any program you run can read. **You → Devices → Backup** shows the folder's path when it saves a backup there.
- **Each host** has a state directory of its own, with its device key, its sessions and their files: `~/.local/share/pikibun/connector` for the first, which `pikibun connect` uses too, and `~/.local/share/pikibun/hosts/<id>` for every other (inside WSL for a WSL2 host). See [The host's secrets and its disk](../hosts.md#the-hosts-secrets-and-its-disk).

## Self host

Self host is gone, with what it ran: a Pikibun server on this computer, and `pikibun serve`, which started it. Nothing takes its place, because nothing needs one: a [host on this computer](host.md) runs your sessions, and the app reaches it directly. If you ran your own Pikibun on this computer, or used a Pikibun server someone else ran, see [Moving from a Pikibun server](../local.md).
