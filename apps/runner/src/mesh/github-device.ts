import { randomBytes } from "node:crypto";
import type { GitHubDeviceSignIn } from "../../../../packages/shared/src/repositories.js";
import { RunnerError } from "../protocol.js";

export const GITHUB_DEVICE_CLIENT_ID = "Ov23liyoi7u2Ff6853PM";
const SCOPE = "read:user user:email repo workflow";
const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const TIMEOUT_MS = 15_000;
const UNREACHABLE = "GitHub could not be reached to sign in. Try again";
const EXPIRED = "This GitHub sign-in has expired or was replaced. Start it again";
const WAITING_MOST = 5;

export type DeviceFetch = (url: string, init: RequestInit) => Promise<Response>;

interface Waiting { id: string; deviceCode: string; expiresAt: number; intervalMs: number; nextPollAt: number; polling: boolean; token?: string }

export type DeviceAnswer = { status: "pending"; interval: number } | { status: "granted"; token: string; login: string };

async function github(fetcher: DeviceFetch, url: string, init: RequestInit): Promise<Record<string, unknown>> {
  try {
    const response = await fetcher(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await response.text();
    if (text.length > 16_384) throw new Error("too large");
    const answer: unknown = JSON.parse(text);
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) throw new Error("not an object");
    return Object.assign(answer as Record<string, unknown>, { httpStatus: response.status });
  } catch {
    throw new RunnerError(502, UNREACHABLE);
  }
}

const form = (body: Record<string, string>): RequestInit => ({
  method: "POST", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "pikibun" }, body: new URLSearchParams(body).toString(),
});

export class GitHubDeviceSignIns {
  readonly #waiting = new Map<string, Waiting>();
  readonly #finishing = new Map<string, Promise<unknown>>();

  constructor(private readonly now: () => number = Date.now, private readonly fetcher: DeviceFetch = (url, init) => fetch(url, init),
    private readonly clientId: string = GITHUB_DEVICE_CLIENT_ID) {}

  async start(): Promise<GitHubDeviceSignIn> {
    const answer = await github(this.fetcher, "https://github.com/login/device/code", form({ client_id: this.clientId, scope: SCOPE }));
    const { device_code: deviceCode, user_code: userCode, verification_uri: verificationUri, expires_in: expiresIn, interval } = answer;
    if (typeof deviceCode !== "string" || !/^[\x21-\x7e]{1,512}$/.test(deviceCode) || typeof userCode !== "string" || !/^[A-Z0-9-]{4,32}$/.test(userCode)
      || typeof verificationUri !== "string" || !verificationUri.startsWith("https://github.com/") || /\s/.test(verificationUri) || verificationUri.length > 300
      || typeof expiresIn !== "number" || !(expiresIn > 0 && expiresIn <= 3600) || typeof interval !== "number" || !(interval >= 1 && interval <= 120)) {
      if (answer.error === "device_flow_disabled" || answer.error === "unauthorized_client") throw new RunnerError(409, "GitHub doesn't sign in to Pikibun by a code now. Connect with a personal access token instead");
      throw new RunnerError(502, UNREACHABLE);
    }
    const at = this.now();
    for (const [key, entry] of this.#waiting) if (entry.expiresAt <= at) this.#waiting.delete(key);
    while (this.#waiting.size >= WAITING_MOST) this.#waiting.delete(this.#waiting.keys().next().value!);
    const entry: Waiting = { id: randomBytes(16).toString("hex"), deviceCode, expiresAt: at + expiresIn * 1000, intervalMs: interval * 1000, nextPollAt: at + interval * 1000, polling: false };
    this.#waiting.set(entry.id, entry);
    return { id: entry.id, userCode, verificationUri, expiresAt: new Date(entry.expiresAt).toISOString(), interval };
  }

  async check(id: string): Promise<DeviceAnswer> {
    const entry = this.#waiting.get(id);
    if (!entry) throw new RunnerError(404, EXPIRED);
    if (entry.expiresAt <= this.now()) {
      this.#waiting.delete(id);
      throw new RunnerError(410, EXPIRED);
    }
    const pending = (): DeviceAnswer => ({ status: "pending", interval: Math.ceil(entry.intervalMs / 1000) });
    if (entry.polling || this.now() < entry.nextPollAt) return pending();
    entry.polling = true;
    try {
      if (entry.token === undefined) {
        const answer = await github(this.fetcher, "https://github.com/login/oauth/access_token", form({ client_id: this.clientId, device_code: entry.deviceCode, grant_type: GRANT }));
        if (answer.error === "slow_down") entry.intervalMs = Math.min(entry.intervalMs + 5000, 120_000);
        entry.nextPollAt = this.now() + entry.intervalMs;
        if (answer.error === "authorization_pending" || answer.error === "slow_down") return pending();
        const token = answer.access_token;
        if (answer.error !== undefined || typeof token !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(token)
          || typeof answer.token_type !== "string" || answer.token_type.toLowerCase() !== "bearer") {
          this.#waiting.delete(id);
          if (answer.error === "expired_token") throw new RunnerError(410, EXPIRED);
          if (answer.error === "access_denied") throw new RunnerError(403, "The sign-in was cancelled on GitHub. Start it again to connect");
          throw new RunnerError(409, answer.error === "device_flow_disabled"
            ? "GitHub doesn't sign in to Pikibun by a code now. Connect with a personal access token instead"
            : "GitHub didn't complete the sign-in. Start it again, or connect with a personal access token instead");
        }
        entry.token = token;
      }
      entry.nextPollAt = this.now() + entry.intervalMs;
      const user = await github(this.fetcher, "https://api.github.com/user", {
        headers: { Authorization: `Bearer ${entry.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "pikibun" },
      });
      if (user.httpStatus === 401) {
        this.#waiting.delete(id);
        throw new RunnerError(409, "GitHub didn't accept the token it just granted. Start the sign-in again");
      }
      if (user.httpStatus !== 200 || typeof user.login !== "string" || !/^[A-Za-z0-9-]{1,39}$/.test(user.login)) throw new RunnerError(502, UNREACHABLE);
      entry.nextPollAt = this.now();
      return { status: "granted", token: entry.token, login: user.login };
    } finally {
      entry.polling = false;
    }
  }

  kept(id: string): void {
    this.#waiting.delete(id);
  }

  async finish<T>(id: string, keep: (granted: { token: string; login: string }) => Promise<T>): Promise<{ status: "pending"; interval: number } | T> {
    const running = this.#finishing.get(id);
    if (running) return running as Promise<T>;
    const answer = await this.check(id);
    if (answer.status === "pending") return answer;
    const meanwhile = this.#finishing.get(id);
    if (meanwhile) return meanwhile as Promise<T>;
    const finishing = keep({ token: answer.token, login: answer.login }).then(value => { this.kept(id); return value; })
      .finally(() => this.#finishing.delete(id));
    this.#finishing.set(id, finishing);
    return finishing;
  }
}
