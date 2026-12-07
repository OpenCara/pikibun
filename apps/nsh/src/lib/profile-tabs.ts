import { signal } from "nsh";

export type ProfileTab = "profile" | "network";

export const profileTabs: readonly { value: ProfileTab; label: string; hint: string }[] = [
  { value: "profile", label: "Profile", hint: "Your name, recovery, backup and connected accounts" },
  { value: "network", label: "Network", hint: "Your devices as a network: which of them this device reaches, how, and through which relays" },
];

export function isProfileTab(value: unknown): value is ProfileTab {
  return profileTabs.some(item => item.value === value);
}

const WANTED_FOR_MS = 10_000;

const wanted = signal<{ tab: ProfileTab; at: number } | null>(null);

export function showProfileTab(tab: ProfileTab): void {
  wanted.set({ tab, at: Date.now() });
}

export function takeProfileTab(): ProfileTab | null {
  const request = wanted();
  if (!request) return null;
  wanted.set(null);
  return Date.now() - request.at <= WANTED_FOR_MS ? request.tab : null;
}
