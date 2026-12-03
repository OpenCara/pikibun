import { cleanup, untracked } from "nsh";
import type { Preferences } from "../../../../packages/shared/src/mesh-preferences";
import { auth, session } from "./auth";

export type SharedPreferences = Pick<Preferences, "theme" | "language">;
type Name = keyof SharedPreferences;

export interface PreferenceAppliers {
  current: { [K in Name]: () => SharedPreferences[K] };
  apply: { [K in Name]: (value: SharedPreferences[K]) => void };
}

export function sharePreference(change: SharedPreferences): void {
  const state = untracked(auth);
  if (state.status !== "signedIn") return;
  void state.api("/api/me/preferences", { method: "PUT", body: change }).catch(() => undefined);
}

export function followPreferences(appliers: PreferenceAppliers): void {
  const signedIn = untracked(session);
  let pulling = false;
  let again = false;
  const names: Name[] = ["theme", "language"];
  const pull = async () => {
    if (pulling) { again = true; return; }
    pulling = true;
    try {
      do {
        again = false;
        const { preferences } = await signedIn.api<{ preferences: Preferences }>("/api/me/preferences");
        const missing: SharedPreferences = {};
        for (const name of names) {
          const mine = appliers.current[name]();
          if (!(name in preferences)) {
            if (mine) (missing as Record<string, unknown>)[name] = mine;
          } else if ((preferences[name] ?? null) !== (mine ?? null)) {
            (appliers.apply[name] as (value: unknown) => void)(preferences[name] ?? null);
          }
        }
        if (Object.keys(missing).length) await signedIn.api("/api/me/preferences", { method: "PUT", body: missing });
      } while (again);
    } catch {
    } finally {
      pulling = false;
    }
  };
  void pull();
  cleanup(signedIn.mesh.onChange(() => { void pull(); }));
}
