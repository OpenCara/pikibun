import type { LocalModelSummary } from "./connector.js";

export type SetupAction =
  | { kind: "xcode-tools" }
  | { kind: "git-for-windows" }
  | { kind: "mxc-sdk" }
  | { kind: "windows-update" }
  | { kind: "wsl-install" }
  | { kind: "wsl-node" }
  | { kind: "apt"; packages: string[] };

export const MXC_SDK_VERSION = "1.0.1";

export const APT_PACKAGES = ["bubblewrap", "python3", "git", "util-linux", "python3-venv"] as const;

export interface PrerequisiteFix {
  text: string;
  command?: string;
  url?: string;
  action?: SetupAction;
}

export interface Prerequisite {
  name: string;
  ok: boolean;
  fix?: PrerequisiteFix;
  optional?: boolean;
}

export const STDIO_FRAME = "\u001epikibun ";

export const SAFE_MODE_FEATURE = "safe-mode";

export const HOST_FEATURES: readonly string[] = [SAFE_MODE_FEATURE];

interface DevelopmentOptions {
  allowFaux?: boolean;
}

interface IsolationOptions {
  experimentalSandbox?: boolean;
}

export interface InspectRequest extends DevelopmentOptions, IsolationOptions { type: "inspect"; id: number }

export interface StartRequest extends DevelopmentOptions, IsolationOptions {
  type: "start";
  id: number;
  enrol?: string;
  name?: string;
  unsandboxedConsent?: boolean;
  models?: { provider: string; modelId: string }[];
  relays?: "public" | "none" | string[];
  safeMode?: boolean;
}

export interface StopRequest { type: "stop"; id: number }

export interface ProvidersRequest { type: "providers"; id: number }

export interface LoginRequest { type: "login"; id: number; provider: string; method: LoginMethodType }

export interface LoginAnswerRequest { type: "login-answer"; id: number; login: number; prompt: number; value: string }

export interface LoginCancelRequest { type: "login-cancel"; id: number; login: number }

export type HostRequest = InspectRequest | StartRequest | StopRequest | ProvidersRequest | LoginRequest | LoginAnswerRequest | LoginCancelRequest;

export type LoginMethodType = "oauth" | "api_key";

export interface LoginMethod {
  type: LoginMethodType;
  name: string;
  subscription?: boolean;
}

export interface LoginProvider {
  id: string;
  name: string;
  signedIn: boolean;
  methods: LoginMethod[];
}

export type LoginPrompt =
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
  | { type: "select"; message: string; options: { id: string; label: string; description?: string }[] };

export type LoginEvent =
  | { kind: "prompt"; prompt: number; detail: LoginPrompt }
  | { kind: "prompt-closed"; prompt: number }
  | { kind: "auth-url"; url: string; instructions?: string }
  | { kind: "device-code"; userCode: string; verificationUri: string; verificationUriComplete?: string }
  | { kind: "info"; message: string; links?: { url: string; label?: string }[] }
  | { kind: "progress"; message: string };

export type HostState = "stopped" | "starting" | "connected" | "stopping";

export interface HostIdentity {
  device: string;
  person?: string;
  name?: string;
}

export interface HostInspection {
  platform: string;
  stateDir: string;
  unsupported?: string;
  unsupportedFix?: PrerequisiteFix;
  mode: "sandboxed" | "unsandboxed";
  sandbox?: "bubblewrap" | "seatbelt" | "windows";
  sandboxPrerequisites?: Prerequisite[];
  prerequisites: Prerequisite[];
  prerequisitesError?: string;
  identity?: HostIdentity;
  identityError?: string;
  models: LocalModelSummary[];
  modelsError?: string;
  unsandboxedWarning?: string;
}

export type HostErrorCode = "invalid-request" | "unsupported" | "consent-required" | "another-person"
  | "already-running" | "lease-busy" | "setup" | "failed" | "not-running" | "cancelled" | "busy";

export interface HostError {
  code: HostErrorCode;
  message: string;
  fix?: PrerequisiteFix;
}

export type HostEvent =
  | { type: "ready"; version?: string; features?: string[] }
  | { type: "result"; id: number; ok: true; inspection?: HostInspection; providers?: LoginProvider[] }
  | { type: "login"; login: number; event: LoginEvent }
  | { type: "result"; id: number; ok: false; error: HostError }
  | { type: "status"; state: HostState; unsandboxed?: boolean; sandbox?: HostInspection["sandbox"]; identity?: HostIdentity }
  | { type: "log"; level: "info" | "warning" | "error"; message: string }
  | { type: "failed"; error: HostError };
