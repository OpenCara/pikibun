export const CONSOLE_PATH = "/console";

export type ConsolePageMode = "server" | "host";

const routes = {
  server: {
    overview: "/api/admin/mesh", enrol: "/api/admin/mesh/enrol", sync: "/api/admin/mesh/sync", act: "/api/admin/mesh/act",
    share: "/api/admin/mesh/relay/share", open: "/api/admin/mesh/relay/open", login: "/api/auth/password/login", csrf: "/api/auth/csrf",
    me: "/api/me", health: "/api/health", logout: "/api/auth/logout", github: "/api/auth/github",
  },
  host: { overview: "/api/console", sync: "/api/console/sync", act: "/api/console/act" },
} as const;

function html(base: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>Pikibun console</title>
<link rel="stylesheet" href="${base}/console.css">
<script type="module" src="${base}/console.js"></script>
</head>
<body>
<header class="bar">
  <div class="brand">Pikibun <span>console</span></div>
  <div class="who" id="who"></div>
</header>
<main id="main"><p class="muted">Loading…</p></main>
</body>
</html>
`;
}

const css = `
:root { color-scheme: light dark; --bg: #f6f7f9; --card: #fff; --text: #16181d; --muted: #667085; --line: #e4e7ec; --accent: #3b5bdb;
  --ok: #12b76a; --bad: #f04438; --warn: #f79009; --idle: #98a2b3; }
@media (prefers-color-scheme: dark) { :root { --bg: #0f1115; --card: #171a21; --text: #e6e8ee; --muted: #8a93a6; --line: #262b36; --accent: #7c93ff; } }
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
.bar { display: flex; justify-content: space-between; align-items: center; padding: 12px 24px; border-bottom: 1px solid var(--line); background: var(--card); }
.brand { font-weight: 700; font-size: 16px; } .brand span { color: var(--muted); font-weight: 500; }
.who { display: flex; gap: 12px; align-items: center; color: var(--muted); }
main { max-width: 1180px; margin: 0 auto; padding: 24px; display: grid; gap: 20px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 18px 20px; }
.card h2 { margin: 0 0 4px; font-size: 16px; } .card > p { margin: 4px 0 12px; }
.muted { color: var(--muted); } .small { font-size: 12px; } .mono { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
.stat { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.stat b { display: block; font-size: 22px; } .stat span { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
.toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.tabs { display: flex; gap: 4px; } .tabs button { border-radius: 999px; }
.tabs button[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: #fff; }
button, input, textarea, select { font: inherit; color: inherit; }
button { white-space: nowrap; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button.danger { color: var(--bad); }
button.small { padding: 2px 8px; font-size: 12px; }
button:disabled { opacity: .6; cursor: default; }
select { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 2px 6px; font-size: 12px; }
input, textarea { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; width: 100%; }
textarea { min-height: 70px; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
form { display: grid; gap: 10px; max-width: 420px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 9px 8px; border-top: 1px solid var(--line); vertical-align: top; }
th { color: var(--muted); font-weight: 500; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; border-top: 0; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; background: var(--idle); }
.dot.online { background: var(--ok); } .dot.offline { background: var(--bad); } .dot.unchecked { background: var(--warn); }
.tag { display: inline-block; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); font-size: 12px; color: var(--muted); margin: 0 4px 2px 0; }
.tag.you { border-color: var(--accent); color: var(--accent); } .tag.off { border-color: var(--bad); color: var(--bad); }
.error { color: var(--bad); } .notice { color: var(--ok); }
.networks { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(380px, 1fr)); }
.network { border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.network h3 { margin: 0 0 6px; font-size: 15px; }
.network ul { margin: 6px 0 0; padding: 0; list-style: none; } .network li { padding: 3px 0; display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.secret { word-break: break-all; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; margin: 6px 0; }
.scroll { overflow-x: auto; }
`;

const shared = `
const main = document.getElementById("main");
const who = document.getElementById("who");
const state = { csrf: "", token: "", code: "", data: null, filter: "all", search: "", busy: false, message: "", error: "", where: "main", timer: 0, shown: {}, requests: {} };

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.className = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) if (child !== undefined && child !== null && child !== false) node.append(child instanceof Node ? child : String(child));
  return node;
}

async function api(method, path, body) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && state.csrf) headers["X-CSRF-Token"] = state.csrf;
  if (state.token) headers["Authorization"] = "Bearer " + state.token;
  const response = await fetch(path, { method, headers, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await response.json(); } catch {}
  if (!response.ok) { const error = new Error((json && json.error) || ("The console answered " + response.status)); error.status = response.status; throw error; }
  return json;
}

function ago(iso) {
  if (!iso) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return seconds + "s ago";
  if (seconds < 3600) return Math.round(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.round(seconds / 3600) + "h ago";
  return Math.round(seconds / 86400) + "d ago";
}

const networkNames = { local: "This computer", lan: "LAN", tailscale: "Tailscale", zerotier: "ZeroTier", internet: "Internet" };
const statusNames = { online: "Online", offline: "Offline", unchecked: "Not checked yet", unaddressed: "Not dialable" };
const kindNames = { host: "Host", app: "App", browser: "Browser" };
const roleNames = { owner: "Owner", admin: "Admin", collaborator: "Collaborator", member: "Member", viewer: "Viewer" };
const offerNames = { offered: "waiting", accepted: "accepted", disabled: "disabled", disallowed: "disallowed" };
const peerNames = { inactive: "turned off", deleted: "deleted" };

function relayHost(url) { try { return new URL(url).host; } catch { return url; } }

function linkText(machine) {
  const link = machine.link;
  if (!link) return machine.kind === "host" ? "" : "Signs no address: it dials out";
  const where = (machine.status === "offline" ? "Last: " : "") + (link.network ? networkNames[link.network] + " · " : "");
  const how = link.method === "relay" ? "Relay" + (link.address ? " through " + relayHost(link.address) : "") : link.method === "direct" ? "Direct" + (link.address ? " (" + link.address + ")" : "") : "Unknown path";
  return where + how;
}

function short(key) { return key.slice(0, 10) + "…"; }

function stat(value, label) { return el("div", { class: "stat" }, el("b", {}, value), el("span", {}, label)); }

function feedback(where) {
  return state.message && (state.where || "main") === (where || "main") ? el("p", { class: "notice" }, state.message) : null;
}

async function act(work) {
  if (state.busy) return;
  state.busy = true; state.error = ""; render();
  try { await work(); } catch (error) { state.error = error.message; }
  state.busy = false; render();
}

function render() {
  const data = state.data;
  main.replaceChildren();
  if (state.error) main.append(el("div", { class: "card error" }, state.error));
  if (!data) return;
  if (!data.enabled) {
    main.append(el("div", { class: "card" }, el("h2", {}, "The mesh console is off"), el("p", { class: "muted" }, data.reason)));
    return;
  }
  const self = data.console;
  if (!self.enrolled) { main.append(notEnrolled(self)); return; }
  const machines = data.machines;
  const hosts = machines.filter(item => item.kind === "host");
  const count = status => hosts.filter(item => item.status === status).length;
  main.append(el("div", { class: "stats" },
    stat(machines.length, "Machines"), stat(count("online"), "Hosts online"), stat(count("offline"), "Hosts offline"),
    stat(data.networks.length, "Networks"), stat(new Set(machines.map(item => item.person)).size, "People")));
  if (data.relay) main.append(relayCard(data.relay, data));
  main.append(networksCard(data.networks, machines, data.relay), machinesCard(machines, data));
}

function machinesCard(machines, data) {
  const filters = [["all", "All"], ["host", "Hosts"], ["app", "Apps"], ["browser", "Browsers"], ["offline", "Offline"]];
  const search = el("input", { type: "search", placeholder: "Search machines, people, keys", value: state.search, style: "max-width: 280px",
    oninput: event => { state.search = event.target.value; renderRows(); } });
  const body = el("tbody");
  function renderRows() {
    const needle = state.search.trim().toLowerCase();
    const shown = machines.filter(item => (state.filter === "all" || item.kind === state.filter || (state.filter === "offline" && item.status === "offline"))
      && (!needle || [item.name, item.personName || "", item.device, linkText(item)].some(text => text.toLowerCase().includes(needle))));
    body.replaceChildren(...shown.map(item => machineRow(item, data)));
    if (!shown.length) body.append(el("tr", {}, el("td", { colspan: 6, class: "muted" }, "No machines match.")));
  }
  renderRows();
  return el("div", { class: "card" },
    el("div", { class: "toolbar" },
      el("div", {}, el("h2", {}, "Machines"), el("div", { class: "small muted" }, "Synced " + ago(data.syncedAt) + " · checked " + ago(data.probedAt))),
      el("div", { class: "tabs" }, ...filters.map(([key, label]) => el("button", { "aria-pressed": String(state.filter === key), onclick: () => { state.filter = key; render(); } }, label))),
      el("div", { style: "display:flex; gap:8px; align-items:center" }, search,
        el("button", { class: "primary", disabled: state.busy, onclick: () => act(async () => { state.data = await api("POST", routes.sync); state.message = ""; }) }, state.busy ? "Checking…" : "Check now"))),
    feedback(),
    el("div", { class: "scroll" }, el("table", {},
      el("thead", {}, el("tr", {}, ...["Machine", "Owner", "Status", "Connection", "Addresses", "Networks"].map(text => el("th", {}, text)))), body)));
}

function machineRow(item, data) {
  const names = Object.fromEntries(data.networks.map(network => [network.id, network.name]));
  const off = {};
  for (const network of data.networks) for (const device of network.devices) if (device.state) off[device.device + "/" + network.id] = device.state;
  const addresses = [];
  if (item.address && item.address.relay) addresses.push(el("div", {}, "relay " + relayHost(item.address.relay)));
  for (const direct of (item.address && item.address.direct) || []) addresses.push(el("div", {}, direct));
  return el("tr", {},
    el("td", {}, el("div", {}, el("b", {}, item.name), " ", item.console ? el("span", { class: "tag you" }, "this console") : null),
      el("div", { class: "small muted" }, kindNames[item.kind] + " · ", el("span", { class: "mono", title: item.device }, short(item.device))),
      item.until ? el("div", { class: "small muted" }, "Expires " + new Date(item.until).toLocaleDateString()) : null),
    el("td", {}, item.personName || el("span", { class: "muted" }, "Unnamed"), item.yours ? el("div", {}, el("span", { class: "tag you" }, "you")) : null),
    el("td", {}, el("span", { class: "dot " + item.status }), statusNames[item.status],
      item.kind === "host" && item.status !== "unaddressed" ? el("div", { class: "small muted" }, "Last seen " + ago(item.lastSeen)) : null,
      item.status === "offline" && item.error ? el("div", { class: "small muted", title: item.error }, item.error.slice(0, 80)) : null),
    el("td", {}, linkText(item), item.milliseconds !== undefined ? el("div", { class: "small muted" }, item.milliseconds + " ms") : null),
    el("td", { class: "mono" }, addresses.length ? addresses : el("span", { class: "muted" }, "—")),
    el("td", {}, item.workspaces.length ? item.workspaces.map(id => {
      const turned = off[item.device + "/" + id];
      return el("span", { class: "tag" + (turned ? " off" : ""), title: turned ? peerNames[turned] + " in this network" : null }, (names[id] || short(id)) + (turned ? " · " + peerNames[turned] : ""));
    }) : el("span", { class: "muted" }, "—")));
}

function consoleAct(body, message) {
  return act(async () => {
    const answer = await api("POST", routes.act, body);
    if (answer.overview) state.data = answer.overview;
    state.where = "network:" + body.workspace;
    state.message = typeof message === "function" ? message(answer) : message;
    if (answer.code) state.shown[body.workspace] = { kind: "code", text: answer.code };
    if (answer.link) state.shown[body.workspace] = { kind: "link", text: answer.link };
    if (answer.requests) state.requests[body.workspace] = answer;
  });
}

function reachedText(answer) {
  const reached = answer.reached;
  return reached && reached.peers ? " It reached " + reached.reached + " of " + reached.peers + " hosts." : "";
}

function copyButton(text) {
  return el("button", { class: "small", onclick: () => { navigator.clipboard && navigator.clipboard.writeText(text); } }, "Copy");
}

function roleSelect(current, roles, onchange) {
  const select = el("select", { disabled: state.busy, onchange: event => onchange(event.target.value) },
    ...roles.map(role => el("option", { value: role, selected: role === current }, role === "none" ? "Remove" : roleNames[role])));
  return select;
}

function networkCard(network, status, yours, shared, names) {
  const id = network.id;
  const parts = [
    el("h3", {}, network.name, " ", network.role ? el("span", { class: "tag you" }, roleNames[network.role] || network.role) : null, shared.has(id) ? el("span", { class: "tag" }, "relay shared") : null),
    el("div", { class: "row small muted" }, "Network ID ", el("span", { class: "mono", title: id }, id), copyButton(id)),
  ];
  if (network.manages) {
    let inviteRole = "member";
    parts.push(el("div", { class: "row", style: "margin-top:8px" },
      roleSelect("member", network.role === "owner" ? ["admin", "collaborator", "member", "viewer"] : ["collaborator", "member", "viewer"], value => { inviteRole = value; }),
      el("button", { class: "small primary", disabled: state.busy, onclick: () => consoleAct({ action: "invite", workspace: id, role: inviteRole },
        "An invitation that works once, within 15 minutes, while this console's device is up: pikibun mesh join <code> on their host, or paste it in the app.") }, "Invite"),
      el("button", { class: "small", disabled: state.busy, onclick: () => consoleAct({ action: "join-requests", workspace: id, on: !network.joinRequests },
        answer => (network.joinRequests ? "Nobody can ask to join " + network.name + " by its ID now." : "Anyone with the network's link can now ask to join; an owner or admin answers here.") + reachedText(answer)) },
        network.joinRequests ? "Stop requests to join" : "Take requests to join"),
      network.joinRequests ? el("button", { class: "small", disabled: state.busy, onclick: () => consoleAct({ action: "link", workspace: id },
        "Give this link to whoever should ask to join: pikibun mesh join <link> on their host. It isn't secret, and lets nobody in by itself.") }, "Link") : null,
      network.joinRequests ? el("button", { class: "small", disabled: state.busy, onclick: () => consoleAct({ action: "requests", workspace: id },
        answer => answer.requests.length ? "" : "Nobody is waiting to join (asked " + answer.answered + " of " + answer.asked + " hosts that take requests).") }, "Requests") : null));
    const shown = state.shown[id];
    if (shown) parts.push(el("div", { class: "secret mono" }, shown.text), el("div", { class: "row" }, copyButton(shown.text),
      el("button", { class: "small", onclick: () => { delete state.shown[id]; render(); } }, "Hide")));
    const waiting = state.requests[id];
    if (waiting && waiting.requests.length) {
      parts.push(el("div", { class: "small muted", style: "margin-top:8px" }, "Waiting to join · " + waiting.requests.length),
        el("ul", {}, ...waiting.requests.map(request => {
          let admitAs = "member";
          return el("li", {}, el("span", {}, request.name || short(request.person), el("div", { class: "small muted" }, "asked " + ago(request.at) + " · ", el("span", { class: "mono", title: request.person }, short(request.person)))),
            el("span", { class: "row" }, roleSelect("member", network.role === "owner" ? ["admin", "collaborator", "member", "viewer"] : ["collaborator", "member", "viewer"], value => { admitAs = value; }),
              el("button", { class: "small primary", disabled: state.busy, onclick: () => consoleAct({ action: "admit", workspace: id, member: request.person, role: admitAs },
                answer => (request.name || "They") + " joined as " + roleNames[admitAs] + "." + reachedText(answer)).then(() => { delete state.requests[id]; render(); }) }, "Admit"),
              el("button", { class: "small danger", disabled: state.busy, onclick: () => consoleAct({ action: "refuse", workspace: id, member: request.person }, "Refused.") }, "Refuse")));
        })));
    }
  }
  parts.push(feedback("network:" + id));
  parts.push(el("div", { class: "small muted", style: "margin-top:8px" }, "Members · " + network.members.length),
    el("ul", {}, ...network.members.map(member => {
      const changeable = network.manages && !member.you && member.role !== "owner" && (network.role === "owner" || member.role !== "admin");
      return el("li", {}, el("span", {}, member.name || short(member.person), member.you ? el("span", { class: "tag you", style: "margin-left:6px" }, "you") : null),
        el("span", { class: "row muted small" }, member.devices + (member.devices === 1 ? " device" : " devices"),
          changeable ? roleSelect(member.role, network.role === "owner" ? ["admin", "collaborator", "member", "viewer", "none"] : ["collaborator", "member", "viewer", "none"],
            value => consoleAct({ action: "role", workspace: id, member: member.person, role: value },
              answer => (member.name || "They") + (value === "none" ? " no longer belong to " + network.name + "." : " are now " + roleNames[value] + ".") + reachedText(answer)))
            : el("span", {}, roleNames[member.role] || member.role)));
    })));
  parts.push(el("div", { class: "small muted", style: "margin-top:8px" }, "Devices · " + network.devices.length),
    el("ul", {}, ...network.devices.map(device => {
      const label = device.state ? el("span", { class: "tag off" }, peerNames[device.state]) : device.set ? el("span", { class: "tag", title: "Set by someone who doesn't outrank its person, so hosts ignore it" }, peerNames[device.set] + ", ignored") : null;
      const buttons = [];
      if (device.changeable) {
        if (!device.state) buttons.push(el("button", { class: "small", disabled: state.busy, onclick: () => consoleAct({ action: "peer", workspace: id, device: device.device, state: "inactive" },
          answer => device.name + " is turned off in " + network.name + ": its hosts stop answering it there." + reachedText(answer)) }, "Turn off"),
          el("button", { class: "small danger", disabled: state.busy, onclick: () => { if (confirm("Delete " + device.name + " from " + network.name + "? Hosts stop answering it there until someone allows it again.")) consoleAct({ action: "peer", workspace: id, device: device.device, state: "deleted" }, answer => device.name + " is deleted from " + network.name + "." + reachedText(answer)); } }, "Delete"));
        else buttons.push(el("button", { class: "small", disabled: state.busy, onclick: () => consoleAct({ action: "peer", workspace: id, device: device.device, state: null },
          answer => device.name + (device.state === "deleted" ? " is allowed again in " : " is on again in ") + network.name + "." + reachedText(answer)) }, device.state === "deleted" ? "Allow again" : "Turn on"));
      }
      return el("li", {}, el("span", {}, el("span", { class: "dot " + (status[device.device] || "unaddressed") }), device.name, " ", label,
        el("div", { class: "small muted" }, kindNames[device.kind] + " · " + (names[device.person] || short(device.person)) + (yours.has(device.device) ? " · yours" : ""))),
        el("span", { class: "row" }, ...buttons));
    })));
  parts.push(el("div", { class: "small muted", style: "margin-top:8px" }, "Hosts · " + network.hosts.length + (network.pendingOffers ? " · " + network.pendingOffers + " offers waiting for an answer" : "")),
    el("ul", {}, ...network.hosts.map(host => el("li", {}, el("span", {}, el("span", { class: "dot " + (status[host.device] || "unaddressed") }), host.name),
      el("span", { class: "muted small" }, host.offer ? offerNames[host.offer] : yours.has(host.device) ? "yours: takes your sessions" : "not offered")))));
  return el("div", { class: "network" }, ...parts);
}

function networksCard(networks, machines, relay) {
  const status = Object.fromEntries(machines.map(item => [item.device, item.status]));
  const yours = new Set(machines.filter(item => item.yours).map(item => item.device));
  const names = Object.fromEntries(machines.map(item => [item.person, item.personName]));
  const shared = new Set(relay ? relay.shared : []);
  return el("div", { class: "card" },
    el("h2", {}, "Networks"),
    el("p", { class: "muted" }, "Each workspace is a network, named by its ID. Where you are an owner or an admin, invite people, answer requests to join, change roles, and turn devices off or delete them from the network. Each change is signed by this console's device and every host judges it."),
    networks.length ? el("div", { class: "networks" }, ...networks.map(network => networkCard(network, status, yours, shared, names))) : el("p", { class: "muted" }, "No workspaces yet."));
}

async function load(periodic) {
  try { state.data = await api("GET", routes.overview); state.error = ""; }
  catch (error) { state.error = error.message; if (error.status === 401) return unauthorised(); }
  const typing = periodic && document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (!state.busy && !typing) render();
}
`;

const server = `
const relayStatusNames = { up: "Answering", down: "Not answering", unchecked: "Not checked yet", unaddressed: "No address set" };
const relayDots = { up: "online", down: "offline", unchecked: "unchecked", unaddressed: "unaddressed" };

function relayCard(relay, data) {
  const known = Object.fromEntries(data.machines.map(item => [item.device, item]));
  const shared = new Set(relay.shared);
  const share = (network, on) => act(async () => {
    state.data = await api("POST", routes.share, { workspace: network.id, shared: on });
    state.message = on ? "The relay now admits every device of " + network.name + "'s members." : network.name + " no longer uses the relay."; state.where = "relay";
  });
  const open = minutes => act(async () => {
    state.data = await api("POST", routes.open, { minutes });
    state.message = minutes ? "Any device may use the relay for " + minutes + " minutes, to enrol or join." : "The relay admits only the shared workspaces' devices again."; state.where = "relay";
  });
  const parts = [
    el("div", { class: "toolbar" },
      el("div", {}, el("h2", {}, "Relay"),
        el("div", { class: "small muted" }, relay.url ? el("span", { class: "mono" }, relay.url) : "Set RELAY_URL to the relay's address to check it from here.")),
      el("div", {}, el("span", { class: "dot " + relayDots[relay.status] }), relayStatusNames[relay.status],
        relay.milliseconds !== undefined ? el("span", { class: "muted small" }, " · " + relay.milliseconds + " ms") : null,
        relay.checkedAt ? el("div", { class: "small muted" }, "Checked " + ago(relay.checkedAt)) : null,
        relay.status === "down" && relay.error ? el("div", { class: "small muted", title: relay.error }, relay.error.slice(0, 80)) : null)),
    el("p", { class: "muted" }, "A private relay: it carries only the devices of the members of the workspaces shared with it, which it asks this console about as each one connects. Hosts and apps use it once they name it: ",
      el("span", { class: "mono" }, "pikibun connect --relay " + (relay.url || "https://relay.example.com")), " (or PIKIBUN_MESH_RELAYS)."),
  ];
  if (!relay.answering) parts.push(el("p", { class: "error" }, "RELAY_ACCESS_TOKEN isn't set: the relay can't ask this console, so it admits nobody. Give the server and the relay the same token."));
  parts.push(el("div", { class: "stats" }, stat(relay.shared.filter(id => data.networks.some(network => network.id === id)).length, "Workspaces shared"),
    stat(relay.admitted, "Devices admitted"), stat(relay.refused.length, "Refused lately"),
    el("div", { class: "stat" }, el("b", {}, relay.askedAt ? ago(relay.askedAt) : "never"), el("span", {}, "Last asked"))));
  parts.push(el("h3", { style: "margin:16px 0 6px; font-size:14px" }, "Shared with"));
  parts.push(data.networks.length ? el("table", {}, el("tbody", {}, ...data.networks.map(network => {
    const on = shared.has(network.id);
    const devices = network.members.reduce((sum, member) => sum + member.devices, 0);
    return el("tr", {},
      el("td", {}, el("b", {}, network.name), el("div", { class: "small muted" }, network.members.length + " members · " + devices + " devices · " + network.hosts.length + " hosts")),
      el("td", {}, on ? el("span", { class: "tag you" }, "shared") : el("span", { class: "muted" }, "not shared")),
      el("td", { style: "text-align:right" }, el("button", { class: on ? "" : "primary", disabled: state.busy, onclick: () => share(network, !on) }, on ? "Stop sharing" : "Share the relay")));
  }))) : el("p", { class: "muted" }, "No workspaces yet."));
  parts.push(el("h3", { style: "margin:16px 0 6px; font-size:14px" }, "New devices"));
  parts.push(el("div", { class: "toolbar" },
    el("div", { class: "muted" }, relay.openUntil ? "Open to any device until " + new Date(relay.openUntil).toLocaleTimeString() + ": for a phone or a member's host that is enrolling or joining through the relay."
      : "A device the logs don't name yet, such as one being enrolled or a member joining, is refused until the console syncs. Open the relay while it joins."),
    relay.openUntil ? el("button", { disabled: state.busy, onclick: () => open(0) }, "Close now")
      : el("button", { class: "primary", disabled: state.busy, onclick: () => open(15) }, "Open for 15 minutes")));
  if (relay.refused.length) {
    parts.push(el("h3", { style: "margin:16px 0 6px; font-size:14px" }, "Refused lately"));
    parts.push(el("div", { class: "scroll" }, el("table", {},
      el("thead", {}, el("tr", {}, ...["Device", "Whose", "Times", "Last"].map(text => el("th", {}, text)))),
      el("tbody", {}, ...relay.refused.map(item => {
        const machine = known[item.device];
        return el("tr", {},
          el("td", {}, machine ? el("b", {}, machine.name) : null, el("div", { class: "mono small", title: item.device }, short(item.device))),
          el("td", {}, machine ? (machine.personName || "Unnamed") : el("span", { class: "muted" }, "Unknown to this console")),
          el("td", {}, item.times), el("td", {}, ago(item.at)));
      })))));
  }
  parts.push(feedback("relay"));
  return el("div", { class: "card" }, ...parts);
}

function notEnrolled(self) {
  const code = el("textarea", { placeholder: "mesh-enrol1.…", required: true, "aria-label": "Enrolment code", oninput: event => { state.code = event.target.value; } });
  code.value = state.code;
  const form = el("form", { onsubmit: async event => {
    event.preventDefault();
    await act(async () => { state.data = await api("POST", routes.enrol, { code: code.value.trim() }); state.code = ""; state.where = "main"; state.message = "The console is now a device of " + (state.data.console.personName || "your identity") + "."; });
  } }, code, el("div", {}, el("button", { class: "primary", type: "submit", disabled: state.busy }, state.busy ? "Enrolling…" : "Enrol the console")));
  return el("div", { class: "card" },
    el("h2", {}, "Add this server to your mesh"),
    el("p", { class: "muted" }, "The console joins your identity as a device, like a phone that never sleeps: it keeps your logs, checks which hosts answer and shows them here. It decides nothing for your hosts. On a host of yours, run ", el("span", { class: "mono" }, "pikibun mesh enrol"), " (or Settings › Profile › Enrol a device in the app), and paste the code it shows. Any host of yours runs a console of its own too: pikibun console."),
    form, feedback(),
    el("p", { class: "small muted" }, "This console's device key: ", el("span", { class: "mono" }, self.device)));
}

function signInCard(health) {
  const username = el("input", { autocomplete: "username", placeholder: "Username", required: true });
  const password = el("input", { type: "password", autocomplete: "current-password", placeholder: "Password", required: true });
  const refused = new URLSearchParams(location.search).get("error");
  const parts = [el("h2", {}, "Sign in"), el("p", { class: "muted" }, "The console is for this server's administrators.")];
  if (refused) parts.push(el("p", { class: "error" }, refused.slice(0, 300)));
  if (health.passwordAuth) parts.push(el("form", { onsubmit: async event => {
    event.preventDefault();
    try { await api("POST", routes.login, { username: username.value, password: password.value }); await start(); }
    catch (error) { state.error = error.message; main.replaceChildren(el("div", { class: "card error" }, error.message), signInCard(health)); }
  } }, username, password, el("div", {}, el("button", { class: "primary", type: "submit" }, "Sign in"))));
  if (health.githubConfigured) parts.push(el("p", {}, el("a", { href: routes.github }, "Sign in with GitHub"), el("span", { class: "muted small" }, " — then open /console again")));
  if (!health.passwordAuth && !health.githubConfigured) parts.push(el("p", { class: "muted" }, "This server offers no way to sign in: set PASSWORD_AUTH=true or a GitHub OAuth app."));
  return el("div", { class: "card" }, ...parts);
}

function unauthorised() { start(); }

async function start() {
  clearInterval(state.timer);
  let me;
  try { me = await api("GET", routes.me); }
  catch (error) {
    if (error.status !== 401) { main.replaceChildren(el("div", { class: "card error" }, error.message)); return; }
    const health = await api("GET", routes.health);
    who.replaceChildren();
    main.replaceChildren(signInCard(health));
    return;
  }
  const user = me.user;
  who.replaceChildren(el("span", {}, user.displayName || user.id), el("button", { onclick: async () => { await api("POST", routes.logout).catch(() => {}); state.csrf = ""; start(); } }, "Sign out"));
  if (!user.instanceAdmin) { main.replaceChildren(el("div", { class: "card" }, el("h2", {}, "Not an administrator"), el("p", { class: "muted" }, "Your account isn't listed in this server's ADMIN_USER_IDS."))); return; }
  state.csrf = (await api("GET", routes.csrf)).csrfToken;
  await load(false);
  state.timer = setInterval(() => load(true), 15000);
}

start();
`;

const host = `
function relayCard() { return null; }

function notEnrolled() {
  return el("div", { class: "card" }, el("h2", {}, "This host is nobody's device"),
    el("p", { class: "muted" }, "Its device was removed from its person. Run pikibun mesh join with a code from one of your devices, then open the console again."));
}

function unauthorised() {
  clearInterval(state.timer);
  state.token = "";
  try { sessionStorage.removeItem("pikibun-console"); } catch {}
  main.replaceChildren(el("div", { class: "card" }, el("h2", {}, "Open the console's own address"),
    el("p", { class: "muted" }, "This page needs the address pikibun console printed, which carries a token made for this run. Run it again on the host for a new one.")));
}

async function start() {
  const hash = new URLSearchParams(location.hash.slice(1)).get("token");
  try {
    if (hash) sessionStorage.setItem("pikibun-console", hash);
    state.token = hash || sessionStorage.getItem("pikibun-console") || "";
  } catch { state.token = hash || ""; }
  if (hash) history.replaceState(null, "", location.pathname);
  if (!state.token) return unauthorised();
  await load(false);
  if (!state.token) return;
  const data = state.data;
  if (data && data.enabled) who.replaceChildren(el("span", {}, (data.console.personName || "You") + " · " + data.console.name));
  state.timer = setInterval(() => load(true), 15000);
}

start();
`;

export function consolePage(mode: ConsolePageMode, base = CONSOLE_PATH): { html: string; css: string; js: string } {
  return { html: html(base), css, js: `const routes = ${JSON.stringify(routes[mode])};\n${shared}${mode === "server" ? server : host}` };
}
