# Hosts on this computer

The app can start hosts on this computer, which run Pikibun sessions with the models Pi is signed in to here. It does what `pikibun connect` does in a terminal: each host it starts is a peer of [Pikibun's network](../how-it-works.md) with a device key of its own, and one of your devices, as the app itself is. A host pairs with nothing. It keeps its own copy of your logs, runs your sessions in every workspace you belong to, and decides by itself what it allows.

One computer can run several hosts, each with its own state directory, sandbox and models. On Windows, for example, one host can run its sessions in Windows' own sandbox and another in WSL2.

Add one when:

- you want your sessions to run on this computer, with your own model subscription or API keys, or
- you want teammates to use your subscription without seeing your credentials: share this host with their workspace.

Your provider's credentials stay in Pi on this computer. No other device receives them.

## Before you start

- **Make the app one of your devices** (see [The app as one of your devices](client.md#1-make-the-app-one-of-your-devices)). The app starts no host while it is nobody's device.
- **Node.js 24 or newer**, from [nodejs.org](https://nodejs.org) (on a Mac, `brew install node` also works). The app runs the `pikibun` command with it. For a host in WSL2, Node.js 24 inside the WSL distribution.
- You don't need to install Pi separately. The app signs Pi in to your provider for you.

## 1. Open Local hosts

Settings come in two sets: yours, under your name (Profile, Notifications, Hosts, Workspaces), and this computer's, under **This Mac** (**This Computer** on Windows and Linux). Open **Settings → This Mac → Local hosts**. The page checks this computer, then lists its hosts, or offers to add the first.

If **Install Pikibun's command** appears, choose **Install pikibun**. npm installs the version of `pikibun` released with this version of the app into the app's own folder, in about a minute: no `sudo` and no PATH change. Its progress appears under **Recent activity** at the bottom of the page. If that fails, the page shows a command to run in a terminal instead (`npm install -g pikibun@latest`); run it, then choose **Refresh**.

The app keeps that copy current: the first time it starts after an app update, it installs the `pikibun` released with the new version from npm before any host starts again, which takes about a minute. It installs that exact version, the latest `cli-v` release when the app was released, never whatever npm calls latest at the time. If that fails (no network, say), the hosts start with the command they have, **Recent activity** says why, and the app tries again the next time it opens. To take a newer `pikibun` as soon as npm has it, turn on **Update Pikibun's command automatically** under **Updates** on the same page (see **Updates** on [the apps page](../apps.md)). The app tries a new version in a folder of its own first, while your hosts keep running: one that doesn't start there is refused. If the hosts it restarts on the new version don't come online within two minutes, or stop within a minute, the app goes back to the version they ran before and doesn't install that version by itself again (**Check now** tries it again). A `pikibun` you installed in a terminal is yours to update (`npm install -g pikibun@latest`); when it is too old for the app, the same page offers **Update pikibun**. Stop the hosts that run there first: the app never replaces the command under a running host.

Each time a host starts, the app checks the version of the `pikibun` it actually runs, wherever it came from: its own copy, one installed in a terminal, or the one in a WSL distribution. When that version is older than the version released with the app, the host still runs, and the app says so: a warning under **Recent activity**, and **Update pikibun** on **Local hosts**, which installs the released version into the app's own folder, ahead of any other on PATH. Once it is installed, each stopped host runs it the next time it starts.

## 2. Add a host

Under **Add a host** (or **Add a host** beside **Hosts on this Mac**, once there is one):

- **Host name**: how your devices list it, such as *My Mac*. Change it later with **Rename** on the host's page, which renames it here and on your other devices.
- **Sandbox**: how its sessions are isolated:
  - **macOS:** **No sandbox** (sessions run directly as you) or **macOS sandbox** (experimental; needs macOS 15 or later and the developer tools, `xcode-select --install`).
  - **Windows:** **Windows sandbox** (Windows' own, experimental, where this computer meets its requirements, which **Prerequisites** lists) or **WSL2** (WSL2's bubblewrap sandbox, with the **WSL distribution** you choose, or WSL's default). See [WSL2](#wsl2) below.
  - **Linux:** there is nothing to choose: the bubblewrap sandbox once it is installed, along with Python 3, Git and `flock`.

The form says how sessions would run, and lists the **Prerequisites** with the command that installs each missing item. Without a sandbox, the app asks first: **Run unsandboxed** lets the agent's commands run as you, with access to your files, credentials and network. Read [Running without the sandbox](../hosts.md#running-without-the-sandbox) before you agree.

Choose **Start host**. There's no code to copy: the app makes a code that enrols a device, as **Settings → Profile → Devices** does, and hands it to the host as it starts, so the host becomes one of your devices in the same step. The host appears under **Hosts on this Mac**, its badge goes from **Starting** to **Online**, and it appears under **Settings → Hosts**. **Whose device** on its page says whose device it is.

If Pi has no model yet, the form says so and shows **Sign Pi in to a provider** below it: see step 3.

## 3. Sign Pi in to a provider

On a host's page (the arrow at the end of its row), under **Sign Pi in to a provider**, choose the **Provider**, and **How** where it offers a choice (a subscription or an API key), then **Sign in**. Pi's own sign-in runs where the host runs:

- for a subscription, its page opens in your browser, or the app shows a code to enter on that page (some providers fill it in: check that it is the same);
- for an API key, the app asks for it.

When it's done, the page says *Pi is signed in to …* and the provider's models are listed under **Models offered**. If you already use Pi in a terminal, it's signed in already, and its models are listed without this step.

Pi's sign-in belongs to where it runs, not to one host: every host that runs on this computer shares it, and every host in the same WSL distribution shares that distribution's.

## 4. Choose the models to offer

Each host offers its own models. By default Pi chooses: its `enabledModels` setting, or every model it is signed in to. To offer fewer, uncheck the ones to leave out on the host's page and choose **Offer checked models**. **Let Pi choose** goes back to Pi's choice. Changes apply from the host's next start.

## 5. Start and stop

**Start** and **Stop** on a host's row, or **Start host** and **Stop host** on its page, turn it on and off. It stays one of your devices while it is stopped, so starting it again needs no code. Each host runs on its own: stopping one leaves the others as they are.

On a Mac, a host's page also changes its sandbox between **No sandbox** and **macOS sandbox** while it is stopped. On Windows, a host stays in the sandbox it was added with: to run sessions in the other one, add another host.

## 6. Run sessions on it

- **Your own sessions:** a new **Personal** session, one that belongs to no workspace, picks one of this computer's hosts while it's online. It runs [directly on the host](../hosts.md#sessions-on-the-host), as you, with your files, and only your devices reach it. In a workspace, pick the host under **Host**. A session you start on your own host runs directly on it by default too; where the host has a sandbox, **Where it runs → Sandbox** isolates it.
- **Teammates' sessions:** offer the host to a workspace under **Settings → Hosts →** this host **→ Sharing** (**In Hosts**, on the host's page here, opens it). It takes the members' sessions once an owner or admin of the workspace accepts the offer, which sharing does itself where you are one. Their sessions run as them, not as you. As the host's operator, you can see the prompts and files of every session that runs on it. See [Sharing a host](../hosts.md#sharing-a-host).

Every request for a session on this host comes to the host itself, which checks from its own copy of the logs which device asks, whose it is and what that person's role allows. While it is stopped, nobody reads its sessions and nothing runs on them.

## WSL2

On Windows, a host with the **WSL2** sandbox runs `pikibun host` inside a WSL distribution, as `pikibun connect` does in a WSL terminal, so its sessions run in WSL2's bubblewrap sandbox, with that distribution's Node.js, Pi sign-in and Git.

- **Set up WSL** first if you haven't: in PowerShell, `wsl --install`, restart if Windows asks, and open Ubuntu once to create your Linux user. Then install Node.js 24 there (for example with [nvm](https://github.com/nvm-sh/nvm): `nvm install 24`), and bubblewrap, Python 3, Git and util-linux (on Ubuntu: `sudo apt install bubblewrap python3 git util-linux`). The host's **Prerequisites** list what is still missing.
- **Install Pikibun's command in WSL**: where the distribution has no `pikibun`, the form and the host's page offer **Install pikibun**, which installs it with npm into `~/.local/share/pikibun/app-cli` inside WSL. The app updates that copy with the app, as it does its own.
- **Its state** (its device key, its logs and its sessions) is inside WSL, under `~/.local/share/pikibun/hosts/`.

## Good to know

- **Hosting lasts while the app is open.** Quitting the app stops its hosts. Sessions that were working on them wait, and carry on when the hosts start again. Each host that was running when you quit starts again at the next launch, with the consent you gave before. For a host that runs while the app is closed or you are logged out of your computer, use `pikibun connect` under a service manager instead (see [Hosts](../hosts.md#starting-one-and-whose-it-is)).
- **The app reaches this computer's hosts directly.** A host that answers the devices on its networks, as it does unless that is turned off, also listens on this computer's loopback addresses, and the app connects to it there first, whatever networks the computer moves between: **Settings → Hosts** shows it as **This computer · Direct**. Your other devices reach it over their networks or through a relay ([Finding a host on your network](../hosts.md#finding-a-host-on-your-network-and-its-token)).
- **One state directory shared with the command line.** The first host on this computer uses the same state directory as `pikibun connect` (`~/.local/share/pikibun/connector`), so a host you ran from a terminal shows up in the list here. Only one of the two runs at a time. Every other host has a folder of its own, `~/.local/share/pikibun/hosts/<id>` (a host that an earlier version of the app added for a second Pikibun server keeps `~/.local/share/pikibun/servers/<server>`).
- **A host that is another identity's device isn't started.** A host you started from a terminal before the app was anyone's device made an identity of its own. The app says so when you choose **Start**, and leaves it as it is. To make it yours, show a code under **Settings → Profile → Devices → Enrol a device** and run `pikibun mesh join CODE` in a terminal here; or add another host, which gets a folder of its own.
- **`pikibun mesh` acts on the command line's folder** unless you name another: for a host with a folder of its own, add `--state-dir ~/.local/share/pikibun/hosts/<id>`, for example to give it a [token for a Git host](../hosts.md#tokens-for-git-hosts). A host's page shows its **State directory**.
- **A Personal session whose host is offline** says so at the top. If it ran on one of this computer's hosts, **Start host** starts it. Otherwise it says that its host isn't one of this computer's, and **Local hosts** opens the list.
- **Removing a host:** **Remove this host** on its page stops it and forgets it here; it stays one of your devices, offline, until you remove it under **Settings → Profile → Devices**, and its sessions' files stay in its folder. The host in `pikibun connect`'s state directory can't be removed here, only stopped.
- **A host that stops by itself starts again.** If a host's process exits while it runs, without you stopping it, the app starts it again a few seconds later. After three such exits within ten minutes it starts it in **safe mode**: with only the extensions built into `pikibun`, none of those installed on the host. The host's page says so; meanwhile, you can remove the extension that brought it down under **Extensions** on the host's page in **Settings → Hosts** (installing one waits until it starts normally). It stays in safe mode until you change its sandbox or models, until it runs another version of `pikibun`, or until you choose **Start normally**. A host that stops by itself in safe mode isn't started again.
- **Updates and recoveries** on a host's page lists what the app did to keep it running: each update of `pikibun`, each version it refused or went back from, and each start in safe mode, with the versions and why.
- **When something goes wrong,** **Recent activity** on a host's page shows what it did, and **Refresh** checks again.
