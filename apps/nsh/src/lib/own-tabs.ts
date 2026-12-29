import { signal } from "nsh";
import { t } from "nsh/i18n";
import { computerTitle } from "./this-computer";

export interface TabInfo<T extends string = string> {
  value: T;
  label: string;
  hint: string;
}

export type YouTab = "profile" | "devices" | "accounts" | "sessions" | "preferences";

export const youTabs: readonly TabInfo<YouTab>[] = [
  { value: "profile", get label() { return t("you.profile"); }, hint: "Your name and what your commits are made with, which everyone you share a workspace with can read" },
  { value: "devices", get label() { return t("you.devices"); }, hint: "Your devices are who you are. Here is how to add one, and how to get back when they are lost" },
  { value: "accounts", get label() { return t("you.accounts"); }, hint: "The accounts your sessions use, and the workspaces you share them with" },
  { value: "sessions", get label() { return t("nav.sessions"); }, hint: "What every session of yours is given, in every workspace. Nobody else's gets it" },
  { value: "preferences", get label() { return t("you.preferences"); }, hint: "How the app looks and when it tells you something" },
];

export type MachinesTab = "machines" | "network" | "defaults" | "here";

export interface MachinesAt { tab: MachinesTab; id?: string }

export const machinesTabs: readonly TabInfo<MachinesTab>[] = [
  { value: "machines", get label() { return t("nav.machines"); }, hint: "Every session lives on one machine. While it is off, its sessions sleep" },
  { value: "network", get label() { return t("machines.network"); }, hint: "Which of your devices this one reaches, how, and through which relays" },
  { value: "defaults", get label() { return t("machines.defaults"); }, hint: "What your own machines follow, except where one keeps its own" },
  { value: "here", label: computerTitle, hint: "The hosts this app runs on this computer, and Pikibun's command that runs them" },
];

export type HostTab = "overview" | "models" | "access" | "setup";

export const hostTabs: readonly TabInfo<HostTab>[] = [
  { value: "overview", label: "Overview", hint: "What it does now, its connection and what it is" },
  { value: "models", label: "Models", hint: "The models it offers" },
  { value: "access", label: "Access", hint: "Who uses it: the workspaces it is shared with, host command access, its admins and your tokens" },
  { value: "setup", label: "Setup", hint: "How it runs sessions: its configuration, compaction and extensions" },
];

export const tabNamed = <T extends string>(tabs: readonly TabInfo<T>[], value: string | undefined): T | undefined => tabs.find(item => item.value === value)?.value;

const WANTED_FOR_MS = 10_000;

const revealed = signal<{ setting: string; at: number } | null>(null);

export function revealSetting(setting: string | undefined): void {
  revealed.set(setting ? { setting, at: Date.now() } : null);
}

export function takeRevealed(settings: readonly string[]): boolean {
  const request = revealed();
  if (!request) return false;
  const fresh = Date.now() - request.at <= WANTED_FOR_MS;
  if (fresh && !settings.includes(request.setting)) return false;
  revealed.set(null);
  return fresh;
}
