import type { Context, Hono } from 'hono';
import type { AppEnv } from '../types.js';

export const CONSOLE_PATH = '/console';

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Pikibun console</title>
<link rel="stylesheet" href="${CONSOLE_PATH}/console.css">
<script type="module" src="${CONSOLE_PATH}/console.js"></script>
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
button, input, textarea { font: inherit; color: inherit; }
button { white-space: nowrap; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: .6; cursor: default; }
input, textarea { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; width: 100%; }
textarea { min-height: 70px; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
form { display: grid; gap: 10px; max-width: 420px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 9px 8px; border-top: 1px solid var(--line); vertical-align: top; }
th { color: var(--muted); font-weight: 500; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; border-top: 0; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; background: var(--idle); }
.dot.online { background: var(--ok); } .dot.offline { background: var(--bad); } .dot.unchecked { background: var(--warn); }
.tag { display: inline-block; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); font-size: 12px; color: var(--muted); margin: 0 4px 2px 0; }
.tag.you { border-color: var(--accent); color: var(--accent); }
.error { color: var(--bad); } .notice { color: var(--ok); }
.networks { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); }
.network { border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.network h3 { margin: 0 0 6px; font-size: 15px; }
.network ul { margin: 6px 0 0; padding: 0; list-style: none; } .network li { padding: 3px 0; display: flex; justify-content: space-between; gap: 8px; }
.scroll { overflow-x: auto; }
`;

const js = `
const main = document.getElementById("main");
const who = document.getElementById("who");
const state = { csrf: "", code: "", data: null, filter: "all", search: "", busy: false, message: "", error: "", timer: 0 };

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
  const response = await fetch(path, { method, headers, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await response.json(); } catch {}
  if (!response.ok) { const error = new Error((json && json.error) || ("The server answered " + response.status)); error.status = response.status; throw error; }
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

function relayHost(url) { try { return new URL(url).host; } catch { return url; } }

function linkText(machine) {
  const link = machine.link;
  if (!link) return machine.kind === "host" ? "" : "Signs no address: it dials out";
  const where = (machine.status === "offline" ? "Last: " : "") + (link.network ? networkNames[link.network] + " · " : "");
  const how = link.method === "relay" ? "Relay" + (link.address ? " through " + relayHost(link.address) : "") : link.method === "direct" ? "Direct" + (link.address ? " (" + link.address + ")" : "") : "Unknown path";
  return where + how;
}

function short(key) { return key.slice(0, 10) + "…"; }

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
  if (!self.enrolled) { main.append(enrolCard(self)); return; }
  const machines = data.machines;
  const hosts = machines.filter(item => item.kind === "host");
  const count = status => hosts.filter(item => item.status === status).length;
  main.append(el("div", { class: "stats" },
    stat(machines.length, "Machines"), stat(count("online"), "Hosts online"), stat(count("offline"), "Hosts offline"),
    stat(data.networks.length, "Networks"), stat(new Set(machines.map(item => item.person)).size, "People")));
  if (data.relay) main.append(relayCard(data.relay, data));
  main.append(machinesCard(machines, data), networksCard(data.networks, machines, data.relay));
}

const relayStatusNames = { up: "Answering", down: "Not answering", unchecked: "Not checked yet", unaddressed: "No address set" };
const relayDots = { up: "online", down: "offline", unchecked: "unchecked", unaddressed: "unaddressed" };

function relayCard(relay, data) {
  const known = Object.fromEntries(data.machines.map(item => [item.device, item]));
  const shared = new Set(relay.shared);
  const share = (network, on) => act(async () => {
    state.data = await api("POST", "/api/admin/mesh/relay/share", { workspace: network.id, shared: on });
    state.message = on ? "The relay now admits every device of " + network.name + "'s members." : network.name + " no longer uses the relay."; state.where = "relay";
  });
  const open = minutes => act(async () => {
    state.data = await api("POST", "/api/admin/mesh/relay/open", { minutes });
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

function stat(value, label) { return el("div", { class: "stat" }, el("b", {}, value), el("span", {}, label)); }

function enrolCard(self) {
  const code = el("textarea", { placeholder: "mesh-enrol1.…", required: true, "aria-label": "Enrolment code", oninput: event => { state.code = event.target.value; } });
  code.value = state.code;
  const form = el("form", { onsubmit: async event => {
    event.preventDefault();
    await act(async () => { state.data = await api("POST", "/api/admin/mesh/enrol", { code: code.value.trim() }); state.code = ""; state.where = "main"; state.message = "The console is now a device of " + (state.data.console.personName || "your identity") + "."; });
  } }, code, el("div", {}, el("button", { class: "primary", type: "submit", disabled: state.busy }, state.busy ? "Enrolling…" : "Enrol the console")));
  return el("div", { class: "card" },
    el("h2", {}, "Add this server to your mesh"),
    el("p", { class: "muted" }, "The console joins your identity as a device, like a phone that never sleeps: it keeps your logs, checks which hosts answer and shows them here. It decides nothing for your hosts. On a host of yours, run ", el("span", { class: "mono" }, "pikibun mesh enrol"), " (or Settings › Profile › Enrol a device in the app), and paste the code it shows."),
    form, feedback(),
    el("p", { class: "small muted" }, "This console's device key: ", el("span", { class: "mono" }, self.device)));
}

function feedback(where) {
  return state.message && (state.where || "main") === (where || "main") ? el("p", { class: "notice" }, state.message) : null;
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
        el("button", { class: "primary", disabled: state.busy, onclick: () => act(async () => { state.data = await api("POST", "/api/admin/mesh/sync"); state.message = ""; }) }, state.busy ? "Checking…" : "Check now"))),
    feedback(),
    el("div", { class: "scroll" }, el("table", {},
      el("thead", {}, el("tr", {}, ...["Machine", "Owner", "Status", "Connection", "Addresses", "Networks"].map(text => el("th", {}, text)))), body)));
}

function machineRow(item, data) {
  const names = Object.fromEntries(data.networks.map(network => [network.id, network.name]));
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
    el("td", {}, item.workspaces.length ? item.workspaces.map(id => el("span", { class: "tag" }, names[id] || short(id))) : el("span", { class: "muted" }, "—")));
}

const roleNames = { owner: "Owner", admin: "Admin", collaborator: "Collaborator", member: "Member", viewer: "Viewer" };
const offerNames = { offered: "waiting", accepted: "accepted", disabled: "disabled", disallowed: "disallowed" };

function networksCard(networks, machines, relay) {
  const status = Object.fromEntries(machines.map(item => [item.device, item.status]));
  const yours = new Set(machines.filter(item => item.yours).map(item => item.device));
  const shared = new Set(relay ? relay.shared : []);
  return el("div", { class: "card" },
    el("h2", {}, "Networks"),
    el("p", { class: "muted" }, "Your workspaces: who is in each, and the hosts offered to it. Every member's devices keep the same signed log and decide from it."),
    networks.length ? el("div", { class: "networks" }, ...networks.map(network => el("div", { class: "network" },
      el("h3", {}, network.name, " ", network.role ? el("span", { class: "tag you" }, roleNames[network.role] || network.role) : null, shared.has(network.id) ? el("span", { class: "tag" }, "relay shared") : null),
      el("div", { class: "small muted mono" }, short(network.id)),
      el("div", { class: "small muted", style: "margin-top:8px" }, "Members · " + network.members.length),
      el("ul", {}, ...network.members.map(member => el("li", {}, el("span", {}, member.name || short(member.person), member.you ? el("span", { class: "tag you", style: "margin-left:6px" }, "you") : null),
        el("span", { class: "muted small" }, (roleNames[member.role] || member.role) + " · " + member.devices + (member.devices === 1 ? " device" : " devices"))))),
      el("div", { class: "small muted", style: "margin-top:8px" }, "Hosts · " + network.hosts.length + (network.pendingOffers ? " · " + network.pendingOffers + " offers waiting for an answer" : "")),
      el("ul", {}, ...network.hosts.map(host => el("li", {}, el("span", {}, el("span", { class: "dot " + (status[host.device] || "unaddressed") }), host.name),
        el("span", { class: "muted small" }, host.offer ? offerNames[host.offer] : yours.has(host.device) ? "yours: takes your sessions" : "not offered"))))))) : el("p", { class: "muted" }, "No workspaces yet."));
}

async function act(work) {
  if (state.busy) return;
  state.busy = true; state.error = ""; render();
  try { await work(); } catch (error) { state.error = error.message; }
  state.busy = false; render();
}

function signInCard(health) {
  const username = el("input", { autocomplete: "username", placeholder: "Username", required: true });
  const password = el("input", { type: "password", autocomplete: "current-password", placeholder: "Password", required: true });
  const refused = new URLSearchParams(location.search).get("error");
  const parts = [el("h2", {}, "Sign in"), el("p", { class: "muted" }, "The console is for this server's administrators.")];
  if (refused) parts.push(el("p", { class: "error" }, refused.slice(0, 300)));
  if (health.passwordAuth) parts.push(el("form", { onsubmit: async event => {
    event.preventDefault();
    try { await api("POST", "/api/auth/password/login", { username: username.value, password: password.value }); await start(); }
    catch (error) { state.error = error.message; main.replaceChildren(el("div", { class: "card error" }, error.message), signInCard(health)); }
  } }, username, password, el("div", {}, el("button", { class: "primary", type: "submit" }, "Sign in"))));
  if (health.githubConfigured) parts.push(el("p", {}, el("a", { href: "/api/auth/github" }, "Sign in with GitHub"), el("span", { class: "muted small" }, " — then open /console again")));
  if (!health.passwordAuth && !health.githubConfigured) parts.push(el("p", { class: "muted" }, "This server offers no way to sign in: set PASSWORD_AUTH=true or a GitHub OAuth app."));
  return el("div", { class: "card" }, ...parts);
}

async function load(periodic) {
  try { state.data = await api("GET", "/api/admin/mesh"); state.error = ""; }
  catch (error) { state.error = error.message; }
  const typing = periodic && document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (!state.busy && !typing) render();
}

async function start() {
  clearInterval(state.timer);
  let me;
  try { me = await api("GET", "/api/me"); }
  catch (error) {
    if (error.status !== 401) { main.replaceChildren(el("div", { class: "card error" }, error.message)); return; }
    const health = await api("GET", "/api/health");
    who.replaceChildren();
    main.replaceChildren(signInCard(health));
    return;
  }
  const user = me.user;
  who.replaceChildren(el("span", {}, user.displayName || user.id), el("button", { onclick: async () => { await api("POST", "/api/auth/logout").catch(() => {}); state.csrf = ""; start(); } }, "Sign out"));
  if (!user.instanceAdmin) { main.replaceChildren(el("div", { class: "card" }, el("h2", {}, "Not an administrator"), el("p", { class: "muted" }, "Your account isn't listed in this server's ADMIN_USER_IDS."))); return; }
  state.csrf = (await api("GET", "/api/auth/csrf")).csrfToken;
  await load(false);
  state.timer = setInterval(() => load(true), 15000);
}

start();
`;

export const consolePage = { html, css, js } as const;

export function registerConsolePage(app: Hono<AppEnv>): void {
  const send = (c: Context<AppEnv>, body: string, type: string) => c.body(body, 200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  app.get(CONSOLE_PATH, c => send(c, html, 'text/html; charset=utf-8'));
  app.get(`${CONSOLE_PATH}/`, c => c.redirect(CONSOLE_PATH));
  app.get(`${CONSOLE_PATH}/console.css`, c => send(c, css, 'text/css; charset=utf-8'));
  app.get(`${CONSOLE_PATH}/console.js`, c => send(c, js, 'text/javascript; charset=utf-8'));
}
