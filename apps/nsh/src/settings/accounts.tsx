import { cleanup, effect, openUrl, signal, Text, untracked, View, type JSX } from "nsh";
import {
  type GitHubDeviceSignIn, type GitHubDeviceSignInState,
  gitProviderHosts, gitProviderNames, gitProviders, type GitAccount, type TokenGitProvider,
} from "../../../../packages/shared/src/repositories";
import { documentKindNames, documentKinds, secretKinds, type DocumentKind, type FeishuDomain, type SourceAccountList } from "../../../../packages/shared/src/sources";
import { ApiError, errorMessage, segment, type MeshDevices } from "../shared";
import type { TrustedHostsResponse } from "../../../../packages/shared/src/trusted-hosts";
import { session } from "../lib/auth";
import { createAction, createResource, type Resource } from "../lib/resource";
import { Icon } from "../icons";
import { palette, text, weight } from "../theme";
import { Field, Select, TextField } from "../form";
import { Badge, Banner, Button, CardBody, confirm, CopyButton, CopyField, Feedback, FormSheet, Note, ResourceState, Row, Section, Small } from "../ui";
import { OwnMcpServersGroup } from "./own-mcp-servers";
import { ModelKeysGroup } from "./model-keys";
import { TokenHostsGroup, type TokenHost } from "./token-trust";
import { NotInBrowser, refusal } from "../components/NotInBrowser";

const tokenProviders = gitProviders.filter((provider): provider is TokenGitProvider => provider !== "github");

const tokenScopes: Record<TokenGitProvider, string> = {
  "github-enterprise": "Fine-grained: Contents and Metadata read (or classic repo); opening pull requests needs Pull requests write, and pushing with your account Contents write (or classic repo)",
  gitlab: "read_api and read_repository; opening merge requests needs api, and pushing with your account write_repository (or api)",
  bitbucket: "API token with read:repository:bitbucket and read:user:bitbucket, connected with your Atlassian account email above; agent pushes need this API token (workspace or repository access tokens can browse but cannot pass the push owner check); opening pull requests needs write:pullrequest:bitbucket, and pushing with your account write:repository:bitbucket",
  "azure-devops": "Code (Read); opening pull requests or pushing with your account needs Code (Read & write)",
  gitea: "read:repository and read:user; opening pull requests or pushing with your account needs write:repository",
  git: "read access to the repositories; pushing with your account needs write access",
};

export const gitAccountsInfo = "Repositories you bind or pin are read with your Git accounts, and the pull requests your agents ask for are opened with them. Their tokens are kept encrypted on your host and never sent to other people's hosts. Where a workspace's push access uses the session owner's account, your own host receives yours in memory for each push in your sessions; Pikibun resets your GitHub token when the push ends, so that copy stops working.";

function providerHost(provider: TokenGitProvider): string {
  if (provider === "git") return "Any server over HTTPS, without pull requests";
  const hosts = gitProviderHosts[provider];
  return hosts.fixed ?? (hosts.default ? `${hosts.default} or self-managed` : "Self-hosted");
}

type KeptGitAccount = GitAccount & { hosts?: string[] };

interface GitAccountList { accounts: KeptGitAccount[]; hosts?: TokenHost[] }

function keptBy(kept: readonly string[], hosts: readonly TokenHost[] | undefined): string {
  const names = [...new Set(kept)].map(id => hosts?.find(host => host.id === id)?.name ?? id.slice(0, 8));
  return names.length ? `kept by ${names.join(", ")}` : "";
}

export function gitAccountLabel(account: GitAccount): string {
  return `${gitProviderNames[account.provider]} · ${account.host}${account.organization ? `/${account.organization}` : ""}`;
}

export function GroupTitle(props: { children: string; action?: JSX.Element }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28, paddingHorizontal: 2 }}>
      <Text role="header" style={{ flex: 1, fontSize: text.body, fontWeight: weight.medium, color: palette().muted }}>{props.children}</Text>
      {props.action}
    </View>
  );
}

export function Card(props: { children?: JSX.Element; testID?: string }) {
  return (
    <View testID={props.testID} style={{ overflow: "hidden", borderRadius: 12, borderWidth: 1, borderColor: palette().border, backgroundColor: palette().surface }}>
      <View style={{ marginTop: -1 }}>{props.children}</View>
    </View>
  );
}

function GitAccountsGroup(props: { accounts: Resource<GitAccountList> }) {
  const accounts = props.accounts;
  const action = createAction();
  const connecting = signal<TokenGitProvider | null>(null);
  const pastingGitHub = signal(false);
  const signingInToGitHub = signal(false);
  const github = () => accounts.data()?.accounts.filter(account => account.provider === "github") ?? [];
  const githubLogins = () => github().map(account => account.login).filter(login => login && login !== gitProviderHosts.github.default).map(login => `@${login}`);
  const githubKept = () => keptBy(github().flatMap(account => account.hosts ?? []), accounts.data()?.hosts);
  async function gitHubConnected() {
    accounts.refresh();
  }
  async function remove(account: GitAccount) {
    if (action.busy()) return;
    if (!await confirm({ title: "Remove Git account", destructive: true, confirmLabel: "Remove",
      message: `Remove ${gitAccountLabel(account)} (${account.login})? Its token is deleted from your host. New sessions you own can no longer read repositories through it; existing session snapshots are kept.` })) return;
    void action.run(async () => {
      await session().api(`/api/git/accounts/${segment(account.id)}`, { method: "DELETE" });
      accounts.refresh();
    }, "Git account removed.");
  }
  async function disconnectGitHub() {
    if (action.busy()) return;
    const who = githubLogins().length ? githubLogins().join(", ") : "your GitHub account";
    if (!await confirm({ title: "Disconnect GitHub", destructive: true, confirmLabel: "Disconnect",
      message: `Disconnect ${who}? Your hosts forget its token, which Pikibun can't revoke with GitHub: do that under github.com/settings/applications, or github.com/settings/tokens for a token you pasted. Sessions you own can't read private github.com repositories, open pull requests or push with your account until you sign in with GitHub again.` })) return;
    void action.run(async () => {
      await session().api("/api/git/accounts/github", { method: "DELETE" });
      accounts.refresh();
    }, "GitHub disconnected.");
  }
  return (
    <View testID="git-accounts" style={{ gap: 8 }}>
      <GroupTitle>Git</GroupTitle>
      <Card>
        <Row testID="github-account" leading={<Icon name="github" size={16} color={palette().muted} />} title={gitProviderNames.github}
          hint={github().length ? `${gitProviderHosts.github.default} · ${githubLogins().length ? `${githubLogins().join(", ")} · ` : ""}connected${githubKept() ? ` · ${githubKept()}` : ""}` : `${gitProviderHosts.github.default} · Not connected`}
          trailing={<>
            <If when={github().length > 0}><Badge tone="success">Connected</Badge></If>
            <Button small variant={github().length ? "ghost" : "outline"} label={github().length ? "Sign in again" : "Sign in with GitHub"} testID="connect-github"
              disabled={action.busy()} onPress={() => signingInToGitHub.set(true)} />
            <If when={github().length > 0}>
              <Button small variant="ghost" label="Disconnect" testID="disconnect-github" disabled={action.busy()} onPress={() => void disconnectGitHub()} />
            </If>
          </>} />
        <ResourceState inline loading={accounts.loading() && !accounts.data()} error={accounts.error()} retry={accounts.refresh}>
          <Each of={tokenProviders} key={provider => provider}>
            {provider => {
              const connected = () => accounts.data()?.accounts.filter(account => account.provider === provider()) ?? [];
              return (
                <>
                  <Row leading={<Icon name="branch" size={16} color={palette().muted} />} title={gitProviderNames[provider()]}
                    hint={`${providerHost(provider())} · ${connected().length ? `${connected().length} connected` : "Not connected"}`}
                    trailing={<>
                      <If when={connected().length > 0}><Badge tone="success">Connected</Badge></If>
                      <Button small variant={connected().length ? "ghost" : "outline"} disabled={action.busy()} label={connected().length ? "Add another" : "Connect"}
                        testID={`connect-${provider()}`} onPress={() => connecting.set(provider())} />
                    </>} />
                  <Each of={connected()} key={account => account.id}>
                    {account => (
                      <Row testID={`git-account-${account().id}`} leading={<View style={{ width: 16 }} />} title={`${account().host}${account().organization ? `/${account().organization}` : ""}`}
                        hint={[account().login, keptBy(account().hosts ?? [], accounts.data()?.hosts)].filter(Boolean).join(" · ")}
                        trailing={<Button small variant="ghost" label="Remove" disabled={action.busy()} onPress={() => void remove(account())} />} />
                    )}
                  </Each>
                </>
              );
            }}
          </Each>
        </ResourceState>
        <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      </Card>
      <ConnectGitAccountSheet provider={connecting()} close={() => connecting.set(null)} added={accounts.refresh} />
      <ConnectGitHubTokenSheet open={pastingGitHub()} close={() => pastingGitHub.set(false)} connected={gitHubConnected} />
      <GitHubSignInSheet open={signingInToGitHub()} close={() => signingInToGitHub.set(false)} connected={gitHubConnected}
        useToken={() => { signingInToGitHub.set(false); pastingGitHub.set(true); }} />
    </View>
  );
}

function GitHubSignInSheet(props: { open: boolean; close: () => void; connected: () => Promise<void>; useToken: () => void }) {
  const signIn = signal<GitHubDeviceSignIn | null>(null);
  const starting = signal(false);
  const error = signal("");
  let run = 0;
  let interval = 5;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    run++;
    if (timer) clearTimeout(timer);
    timer = undefined;
  }
  function wait(current: GitHubDeviceSignIn, mine: number, seconds: number) {
    timer = setTimeout(() => void check(current, mine), Math.max(1, seconds) * 1000 + 250);
  }
  async function check(current: GitHubDeviceSignIn, mine: number) {
    try {
      const answer = await session().api<GitHubDeviceSignInState>(`/api/git/accounts/github/device/${segment(current.id)}`, { method: "POST" });
      if (mine !== run) return;
      if (answer.status === "pending") return wait(current, mine, interval = answer.interval);
      stop();
      try {
        await props.connected();
      } finally {
        props.close();
      }
    } catch (reason) {
      if (mine !== run) return;
      if (reason instanceof ApiError && reason.status === 502) return wait(current, mine, interval);
      signIn.set(null);
      error.set(errorMessage(reason));
    }
  }
  function start() {
    stop();
    const mine = run;
    error.set("");
    signIn.set(null);
    starting.set(true);
    session().api<{ signIn: GitHubDeviceSignIn }>("/api/git/accounts/github/device", { method: "POST" }).then(answer => {
      if (mine !== run) return;
      starting.set(false);
      signIn.set(answer.signIn);
      wait(answer.signIn, mine, interval = answer.signIn.interval);
    }, reason => {
      if (mine !== run) return;
      starting.set(false);
      error.set(errorMessage(reason));
    });
  }
  effect(() => {
    const open = props.open;
    untracked(() => (open ? start() : stop()));
  });
  cleanup(stop);
  return (
    <FormSheet open={props.open} title="Sign in with GitHub" onClose={props.close} testID="github-sign-in-sheet"
      footer={<>
        <Button testID="github-sign-in-use-token" variant="ghost" label="Use a token instead" onPress={props.useToken} />
        <Button label="Cancel" onPress={props.close} />
        <If when={signIn()} else={<Button testID="github-sign-in-retry" variant="primary" label={starting() ? "Starting…" : "Try again"} disabled={starting()} onPress={start} />}>
          {current => <Button testID="github-sign-in-open" variant="primary" icon="external-link" label="Open GitHub"
            onPress={() => void openUrl(current().verificationUri).catch(() => undefined)} />}
        </If>
      </>}>
      <Note>Connect your GitHub account so your sessions can read github.com repositories, open pull requests and push as you. Open GitHub, enter this code there and authorize Pikibun; this page finishes by itself.</Note>
      <If when={signIn()}>
        {current => (
          <>
            <Field label="Your code" hint={`Enter it at ${current().verificationUri.replace(/^https:\/\//, "")}. It signs in only your hosts, and stops working after ${Math.max(1, Math.round((Date.parse(current().expiresAt) - Date.now()) / 60_000))} minutes`}>
              <CopyField value={current().userCode} label="Copy code" />
            </Field>
            <Note testID="github-sign-in-waiting">Waiting for GitHub…</Note>
          </>
        )}
      </If>
      <Note>The token GitHub gives is kept by one of your hosts, in a file only its user reads, and passed to the hosts you trust with your tokens; this device keeps none. It stays valid until you revoke Pikibun under github.com/settings/applications.</Note>
      <Feedback error={error()} />
    </FormSheet>
  );
}

function ConnectGitHubTokenSheet(props: { open: boolean; close: () => void; connected: () => Promise<void> }) {
  const token = signal("");
  const action = createAction();
  effect(() => {
    if (props.open) untracked(() => { token.set(""); action.clear(); });
  });
  function dismiss() {
    if (action.busy()) return;
    token.set("");
    props.close();
  }
  function submit() {
    if (!token().trim() || action.busy()) return;
    void action.run(async () => {
      try {
        await session().api("/api/git/accounts/github", { method: "PUT", body: { token: token().trim() } });
      } finally {
        token.set("");
      }
      await props.connected();
      props.close();
    });
  }
  return (
    <FormSheet open={props.open} title="Connect GitHub" onClose={dismiss} testID="github-token-sheet"
      footer={<>
        <Button label="Cancel" disabled={action.busy()} onPress={dismiss} />
        <Button testID="github-token-connect" variant="primary" label={action.busy() ? "Verifying…" : "Connect"} disabled={!token().trim() || action.busy()} onPress={submit} />
      </>}>
      <Note>Instead of signing in with GitHub, your hosts can reach github.com with a personal access token of your account. Make one at github.com/settings/tokens, or print the GitHub CLI's with gh auth token.</Note>
      <Field label="Personal access token"
        hint="Classic: the repo, workflow and read:user scopes. Fine-grained: Metadata read, and Contents, Pull requests, Issues and Workflows read and write, on the repositories your sessions work on. Kept by one of your hosts, in a file only its user reads; it stays valid until it expires or you revoke it">
        <TextField testID="github-token" value={token()} onChange={value => token.set(value)} disabled={action.busy()} masked onSubmit={submit} />
      </Field>
      <Feedback error={action.error()} />
    </FormSheet>
  );
}

export function ConnectGitAccountSheet(props: {
  provider: TokenGitProvider | null; close: () => void; added: () => void; save?: (body: Record<string, unknown>) => Promise<void>;
  initial?: { host: string; organization: string; username?: string } | null;
}) {
  const host = signal("");
  const organization = signal("");
  const username = signal("");
  const token = signal("");
  const action = createAction();
  effect(() => {
    const provider = props.provider;
    const initial = props.initial;
    untracked(() => {
      host.set(initial?.host ?? (provider ? gitProviderHosts[provider].default ?? "" : ""));
      organization.set(initial?.organization ?? "");
      username.set(initial?.username ?? "");
      token.set("");
      action.clear();
    });
  });
  const fixedHost = () => (props.provider ? gitProviderHosts[props.provider].fixed : null);
  const forWorkspace = () => Boolean(props.save);
  function dismiss() {
    if (action.busy()) return;
    token.set("");
    props.close();
  }
  const ready = () => Boolean(props.provider && token() && (fixedHost() || host().trim()) && (props.provider !== "azure-devops" || organization().trim())
    && (props.provider !== "git" || username().trim()));
  function submit() {
    const provider = props.provider;
    if (!provider || !ready() || action.busy()) return;
    const body = {
      provider, token: token(),
      ...(fixedHost() ? {} : { host: host().trim() }),
      ...(provider === "azure-devops" ? { organization: organization().trim() } : {}),
      ...((provider === "bitbucket" || provider === "git") && username().trim() ? { username: username().trim() } : {}),
    };
    void action.run(async () => {
      try {
        if (props.save) await props.save(body);
        else await session().api("/api/git/accounts", { method: "POST", body });
      } finally {
        token.set("");
      }
      props.added();
      props.close();
    });
  }
  return (
    <FormSheet open={props.provider !== null} title={`Connect ${props.provider ? gitProviderNames[props.provider] : "Git"}${forWorkspace() ? " for the workspace" : ""}`}
      onClose={dismiss} testID="git-account-sheet"
      footer={<>
        <Button label="Cancel" disabled={action.busy()} onPress={dismiss} />
        <Button testID="git-account-connect" variant="primary" label={action.busy() ? "Verifying…" : "Connect"} disabled={!ready() || action.busy()} onPress={submit} />
      </>}>
      <If when={props.provider}>
        {provider => (
          <>
            <If when={forWorkspace()}><Note>Use a service account made for this, such as a bot or a deploy user, never your own: every member's sessions read with it. It only reads; pushes keep using each session owner's account or the workspace's push access.</Note></If>
            <If when={provider() === "git"}><Note>Any Git server that serves smart HTTP over HTTPS (git http-backend, cgit, Gerrit, a forge without its API). There is no repository list and agents can't open pull requests; you add each repository by its clone URL. SSH isn't supported.</Note></If>
            <If when={!fixedHost()}>
              <Field label="Host" hint={provider() === "git" ? "The host name in the server's https:// clone URLs, with its port if it has one, for example git.example.com" : "HTTPS host name of the instance, without https://, for example git.example.com"}>
                <TextField value={host()} onChange={value => host.set(value)} disabled={action.busy()} placeholder="git.example.com" monospace maxLength={253} />
              </Field>
            </If>
            <If when={provider() === "azure-devops"}>
              <Field label="Organization" hint="From dev.azure.com/<organization>">
                <TextField value={organization()} onChange={value => organization.set(value)} disabled={action.busy()} monospace maxLength={100} />
              </Field>
            </If>
            <If when={provider() === "bitbucket"}>
              <Field label="Username or email" hint="Your Atlassian account email when using an API token (required for agent pushes); leave blank for a workspace or repository access token, which can browse but not push">
                <TextField value={username()} onChange={value => username.set(value)} disabled={action.busy()} monospace maxLength={254} keyboardType="email-address" />
              </Field>
            </If>
            <If when={provider() === "git"}>
              <Field label="User name" hint={forWorkspace() ? "The service account's user name over HTTPS" : "The user name you clone with over HTTPS"}>
                <TextField value={username()} onChange={value => username.set(value)} disabled={action.busy()} monospace maxLength={254} />
              </Field>
            </If>
            <Field label={provider() === "git" ? "Password or token" : "Token"} hint={forWorkspace()
              ? `Read access to the repositories it will read is enough. ${provider() === "git" ? "Kept encrypted on your host and checked when a repository reads with it" : `Verified with ${gitProviderNames[provider()]}, then kept encrypted on your host`}`
              : provider() === "git"
              ? `Needs ${tokenScopes.git}. Kept encrypted on your host and checked when you add a repository: a Git server has no account to verify it against`
              : `Scopes: ${tokenScopes[provider()]}. Verified with ${gitProviderNames[provider()]}, then kept encrypted on your host`}>
              <TextField testID="git-account-token" value={token()} onChange={value => token.set(value)} disabled={action.busy()} masked onSubmit={submit} />
            </Field>
          </>
        )}
      </If>
      <Feedback error={action.error()} />
    </FormSheet>
  );
}

const setup: Record<DocumentKind, string> = {
  notion: "Create an internal integration at notion.so/profile/integrations with Read content, and share the pages it may read with it (a page's ••• menu → Connections).",
  "google-drive": "Create a service account in Google Cloud with the Drive API enabled, download its JSON key, and share the folders and files it may read with the service account's email, as Viewer.",
  feishu: "Create a custom app in the Feishu or Lark developer console with read access to Drive, Docs and Wiki, publish it, and add it to the folders, documents or wiki spaces it may read.",
  dropbox: "Sign in to Dropbox on its page, which hands the sign-in back to your host. Sessions read the folders and files under the workspace's Dropbox sources that your account can see.",
  onedrive: "Sign in with your Microsoft account on its page, which hands the sign-in back to your host. Sessions read the OneDrive and SharePoint folders and files under the workspace's sources that you can open.",
  "tencent-docs": "Tencent Docs signs in only to a registered website, which a host isn't, so a host can't connect it.",
};

type DocumentSignIn = { provider: DocumentKind; url: string; redirect: string; expiresAt: string; connectorId: string; connectorName: string };

function DocumentAccountsGroup() {
  const resource = createResource<SourceAccountList>(() => "/api/source-accounts");
  const accounts = () => resource.data()?.accounts ?? null;
  const signIn = () => resource.data()?.oauth ?? [];
  const action = createAction();
  const connecting = signal<DocumentKind | null>(null);
  const signing = signal<DocumentSignIn | undefined>(undefined);
  const address = signal("");
  async function startSignIn(provider: DocumentKind) {
    if (action.busy()) return;
    await action.run(async () => {
      const { signIn: started } = await session().api<{ signIn: Omit<DocumentSignIn, "provider"> }>(`/api/source-accounts/${provider}/sign-in`, { method: "POST", body: {} });
      address.set("");
      signing.set({ ...started, provider });
      await openUrl(started.url).catch(() => undefined);
    });
  }
  async function finishSignIn() {
    const current = untracked(signing);
    if (!current || action.busy() || !address().trim()) return;
    const ok = await action.run(async () => {
      await session().api("/api/source-accounts/sign-in/finish", { method: "POST", body: { connectorId: current.connectorId, address: address().trim() } });
    }, `Signed in to ${documentKindNames[current.provider]}.`);
    if (ok) {
      signing.set(undefined);
      address.set("");
    }
    resource.refresh();
  }
  function signedIn() {
    signing.set(undefined);
    address.set("");
    resource.refresh();
  }
  const shown = () => documentKinds.filter(kind => secretKinds.includes(kind) || signIn().includes(kind) || accounts()?.some(account => account.provider === kind));
  async function remove(provider: DocumentKind, name: string) {
    if (action.busy()) return;
    if (!await confirm({ title: `Disconnect ${documentKindNames[provider]}`, destructive: true, confirmLabel: "Disconnect",
      message: `Disconnect ${documentKindNames[provider]} (${name})? Its secret is deleted from your host, and sessions you own can no longer read the workspaces' ${documentKindNames[provider]} sources.` })) return;
    void action.run(async () => {
      await session().api(`/api/source-accounts/${provider}`, { method: "DELETE" });
      resource.refresh();
    }, `${documentKindNames[provider]} disconnected.`);
  }
  return (
    <View testID="document-accounts" style={{ gap: 8 }}>
      <GroupTitle>Documents</GroupTitle>
      <Card>
        <ResourceState inline loading={resource.loading() && !accounts()} error={resource.error()} retry={resource.refresh}>
          <Each of={shown()} key={kind => kind}>
            {provider => {
              const account = () => accounts()?.find(item => item.provider === provider());
              const oauth = () => signIn().includes(provider());
              const paste = () => secretKinds.includes(provider());
              return (
                <Row leading={<Icon name="file" size={16} color={palette().muted} />} title={documentKindNames[provider()]}
                  hint={account() ? `${account()!.name}${account()!.method === "oauth" ? " · signed in" : ""}` : "Not connected"}
                  trailing={<>
                    <If when={account()}><Badge tone="success">Connected</Badge></If>
                    <If when={oauth()}>
                      <Button small variant={account() ? "ghost" : "outline"} label={account() ? "Sign in again" : "Sign in"} disabled={action.busy()}
                        testID={`document-sign-in-${provider()}`} onPress={() => void startSignIn(provider())} />
                    </If>
                    <If when={paste()}>
                      <Button small variant={account() || oauth() ? "ghost" : "outline"} disabled={action.busy()} label={oauth() ? "Paste secret" : account() ? "Replace" : "Connect"}
                        onPress={() => connecting.set(provider())} />
                    </If>
                    <If when={account()}>
                      <Button small variant="ghost" label="Disconnect" disabled={action.busy()} onPress={() => void remove(provider(), account()!.name)} />
                    </If>
                  </>} />
              );
            }}
          </Each>
        </ResourceState>
        <If when={signing()}>
          {current => (
            <CardBody>
              <View testID="document-sign-in" style={{ gap: 8 }}>
                <Banner tone="info" title={`Signing in to ${documentKindNames[current().provider]} on ${current().connectorName}`}
                  actions={<>
                    <Button small variant="ghost" label="Cancel" disabled={action.busy()} onPress={() => { signing.set(undefined); address.set(""); }} />
                    <Button small variant="outline" label="Done" disabled={action.busy()} onPress={signedIn} />
                  </>}>
                  {`Finish signing in in your browser. Its last page goes to ${current().redirect} on ${current().connectorName}: where that page says you're signed in, press Done. Where it couldn't load, because your browser runs on another device, paste its whole address below.`}
                </Banner>
                <Field label="Address">
                  <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                    <TextField testID="document-sign-in-address" flex monospace value={address()} onChange={value => address.set(value)} disabled={action.busy()}
                      placeholder="http://127.0.0.1:…" autoCapitalize="none" autoCorrect={false} maxLength={4096} onSubmit={() => void finishSignIn()} />
                    <Button small variant="primary" label="Finish" testID="document-sign-in-finish" disabled={action.busy() || !address().trim()} onPress={() => void finishSignIn()} />
                  </View>
                </Field>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View style={{ flex: 1 }}><Small>No browser opened? Copy this link into one. It works for 10 minutes.</Small></View>
                  <CopyButton value={current().url} label="Copy link" />
                </View>
              </View>
            </CardBody>
          )}
        </If>
        <If when={action.error() || action.notice()}><CardBody><Feedback error={action.error()} notice={action.notice()} /></CardBody></If>
      </Card>
      <ConnectDocumentSheet provider={connecting()} close={() => connecting.set(null)} connected={resource.refresh} />
    </View>
  );
}

export function ConnectDocumentSheet(props: {
  provider: DocumentKind | null; close: () => void; connected: () => void; save?: (provider: DocumentKind, body: Record<string, unknown>) => Promise<void>;
}) {
  const secret = signal("");
  const appId = signal("");
  const domain = signal<FeishuDomain>("feishu");
  const action = createAction();
  const reset = () => { secret.set(""); appId.set(""); domain.set("feishu"); };
  function dismiss() {
    if (action.busy()) return;
    reset();
    props.close();
  }
  const ready = () => Boolean(secret().trim() && (props.provider !== "feishu" || appId().trim()));
  function submit() {
    const provider = props.provider;
    if (!provider || !ready() || action.busy()) return;
    const body = provider === "notion" ? { token: secret().trim() } : provider === "google-drive" ? { key: secret() } : { appId: appId().trim(), appSecret: secret().trim(), domain: domain() };
    void action.run(async () => {
      try {
        if (props.save) await props.save(provider, body);
        else await session().api(`/api/source-accounts/${provider}`, { method: "PUT", body });
      } finally {
        secret.set("");
      }
      reset();
      props.connected();
      props.close();
    });
  }
  const name = () => (props.provider ? documentKindNames[props.provider] : "");
  return (
    <FormSheet open={props.provider !== null} title={`Connect ${name()}${props.save ? " for the workspace" : ""}`} onClose={dismiss}
      footer={<>
        <Button label="Cancel" disabled={action.busy()} onPress={dismiss} />
        <Button variant="primary" label={action.busy() ? "Verifying…" : "Connect"} disabled={!ready() || action.busy()} onPress={submit} />
      </>}>
      <If when={props.provider}>
        {provider => (
          <>
            <Note>{`${setup[provider()]} Pikibun verifies it with ${name()}, then it's kept encrypted on ${props.save ? "the host that keeps it" : "your host"}.`}</Note>
            <If when={props.save}><Note>This is the workspace's connection: every member's sessions read the sources set to it with it. Share with it only what the workspace should read.</Note></If>
            <If when={provider() === "notion"}>
              <Field label="Internal integration secret"><TextField value={secret()} onChange={value => secret.set(value)} disabled={action.busy()} masked placeholder="ntn_…" /></Field>
            </If>
            <If when={provider() === "google-drive"}>
              <Field label="Service account JSON key" hint="The whole key file. Only its email and private key are kept">
                <TextField value={secret()} onChange={value => secret.set(value)} disabled={action.busy()} multiline monospace minHeight={140} placeholder='{"type": "service_account", …}' />
              </Field>
            </If>
            <If when={provider() === "feishu"}>
              <Field label="Platform">
                <Select<FeishuDomain> label="Platform" value={domain()} disabled={action.busy()} onChange={value => domain.set(value)}
                  options={[{ value: "feishu", label: "Feishu", hint: "open.feishu.cn" }, { value: "lark", label: "Lark", hint: "open.larksuite.com" }]} />
              </Field>
              <Field label="App ID"><TextField value={appId()} onChange={value => appId.set(value)} disabled={action.busy()} monospace placeholder="cli_…" /></Field>
              <Field label="App Secret"><TextField value={secret()} onChange={value => secret.set(value)} disabled={action.busy()} masked /></Field>
            </If>
          </>
        )}
      </If>
      <Feedback error={action.error()} />
    </FormSheet>
  );
}

function BrowserTokenHosts() {
  const devices = createResource<MeshDevices>(() => "/api/me/devices");
  const trusted = createResource<TrustedHostsResponse>(() => "/api/trusted-hosts");
  const listed = (list: { connectorId: string }[] | undefined, id: string) => (list ?? []).some(item => item.connectorId === id);
  const hosts = (): TokenHost[] => (devices.data()?.devices ?? []).filter(device => device.kind === "host").map(device => ({
    id: device.id, name: device.name, trusted: listed(trusted.data()?.hosts, device.id), reached: device.reached,
    ...(listed(trusted.data()?.browserOnly, device.id) ? { browserOnly: true } : {}),
  }));
  return (
    <ResourceState inline loading={(devices.loading() && !devices.data()) || (trusted.loading() && !trusted.data())} error={devices.error() || trusted.error()}
      retry={() => { void devices.refresh(); void trusted.refresh(); }}>
      <TokenHostsGroup hosts={hosts()} changed={trusted.refresh} />
    </ResourceState>
  );
}

export function ConnectedAccountsSection() {
  const refused = refusal("accounts");
  const gitAccounts = createResource<GitAccountList>(() => (refused ? null : "/api/git/accounts"));
  return (
    <Section bare title="Connected accounts" testID="connected-accounts"
      info={<View style={{ gap: 8 }}>
        <Note>Sessions you own work on the workspaces' sources with your own accounts here, through Pikibun.</Note>
        <Note>Models: add your own API key for a model provider, or a Claude subscription's token, and your sessions run on its models beside the ones your hosts are signed in to. Your hosts keep it and pass it to the hosts you trust with your tokens; it never goes to other people's hosts. Lent to a workspace, it runs the other members' sessions on your hosts too, paid with your key.</Note>
        <Note>{gitAccountsInfo}</Note>
        <Note>A token or key is kept by one of your hosts, and a session uses only the ones its own host keeps. Under Hosts that keep your tokens, trust each host whose sessions should use them: hosts you trust pass them to each other.</Note>
        <Note>Documents are read with your own connections: sign in to a provider, or for Notion, Google Drive and Feishu/Lark paste a secret. Their tokens and secrets are kept encrypted on the host of yours that signed in, refreshed there, and never sent to other people's hosts. Each provider lets its connection read only what you share with it, and sessions read only what lies under the workspace's sources.</Note>
        <Note>Remote MCP servers: add one here, with OAuth, a token, a username and password or a header, and use it in all your own sessions, whatever workspace they are in. Only messages you send and your sessions' schedules run its tools, not messages from other sessions; where a workspace has a server of the same name, its sessions use that one. Everyone who can read a session sees what the tools answer. The sign-in is kept on one of your hosts, which makes every call, and is never sent anywhere else.</Note>
        <Note>Connecting an account doesn't change how you sign in; viewing a session, sharing a host or publishing an agent never grants access to your accounts.</Note>
      </View>}>
      <If when={!refused} else={
        <View style={{ gap: 24 }}>
          <Card><NotInBrowser testID="accounts-not-in-browser" title="Accounts, tokens and keys" reason={refused!} /></Card>
          <BrowserTokenHosts />
        </View>
      }>
        <View style={{ gap: 24 }}>
          <ModelKeysGroup />
          <GitAccountsGroup accounts={gitAccounts} />
          <If when={gitAccounts.data()?.hosts}>{hosts => <TokenHostsGroup hosts={hosts()} changed={gitAccounts.refresh} />}</If>
          <DocumentAccountsGroup />
          <OwnMcpServersGroup />
        </View>
      </If>
    </Section>
  );
}
