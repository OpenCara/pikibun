import { signal, untracked, type Accessor } from "nsh";
import { errorMessage, type Api, type UserProfile } from "../shared";
import { clearDrafts } from "./drafts";
import type { MeshAddress } from "../../../../packages/shared/src/mesh";
import { openMesh, type AppMesh } from "./mesh";

export type AuthState =
  | { status: "loading" }
  | { status: "unavailable"; error: string }
  | { status: "nobody"; mesh: AppMesh; notice?: string }
  | { status: "signedIn"; mesh: AppMesh; device: string; user: UserProfile; api: Api; recoveryKept: boolean };

export type SignedIn = Extract<AuthState, { status: "signedIn" }>;

const authState = signal<AuthState>({ status: "loading" });
export const auth: Accessor<AuthState> = authState;

const person = (value: AuthState) => (value.status === "signedIn" ? value.user.id : null);

function setAuth(next: AuthState) {
  const previous = person(untracked(authState));
  if (previous !== null && previous !== person(next)) clearDrafts();
  authState.set(next);
}

export function session(): SignedIn {
  const state = auth();
  if (state.status !== "signedIn") throw new Error("This screen needs a device that is one of a person's.");
  return state;
}

export function updateUser(user: UserProfile): void {
  const current = untracked(authState);
  if (current.status === "signedIn" && current.user.id === user.id) authState.set({ ...current, user });
}

const REMOVED = "This device was removed from its person's devices. Enrol it again with a code from one of them.";

let watched: AppMesh | undefined;
let settling: Promise<void> | undefined;
let unsettled = false;

async function settle(mesh: AppMesh): Promise<void> {
  if (settling) { unsettled = true; return settling; }
  settling = (async () => {
    try {
      do {
        unsettled = false;
        const identity = await mesh.identity();
        if (!identity) setAuth({ status: "nobody", mesh });
        else if (!identity.enrolled) setAuth({ status: "nobody", mesh, notice: REMOVED });
        else {
          const { user } = await mesh.api<{ user: UserProfile }>("/api/me");
          const current = untracked(authState);
          const same = current.status === "signedIn" && current.mesh === mesh && current.user.id === user.id && current.user.displayName === user.displayName
            && current.recoveryKept === identity.recoverySaved;
          if (!same) setAuth({ status: "signedIn", mesh, device: mesh.device, user, api: mesh.api, recoveryKept: identity.recoverySaved });
        }
      } while (unsettled);
    } finally {
      settling = undefined;
    }
  })();
  return settling;
}

export async function restore(): Promise<void> {
  setAuth({ status: "loading" });
  try {
    const mesh = await openMesh();
    if (watched !== mesh) {
      watched = mesh;
      mesh.onChange(() => { void settle(mesh).catch(() => undefined); });
    }
    await settle(mesh);
  } catch (reason) {
    setAuth({ status: "unavailable", error: errorMessage(reason) });
  }
}

function nobody(): AppMesh {
  const state = untracked(authState);
  if (state.status !== "nobody") throw new Error("This device is one of a person's devices already.");
  return state.mesh;
}

export async function enrolDevice(code: string): Promise<void> {
  const mesh = nobody();
  await mesh.enrol(code);
  await settle(mesh);
}

export async function enrolByToken(address: MeshAddress, token: string): Promise<void> {
  const mesh = nobody();
  if (!mesh.enrolByToken) throw new Error("This build of Pikibun can't connect to a host by its token.");
  await mesh.enrolByToken(address, token);
  await settle(mesh);
}

export async function foundPerson(): Promise<string> {
  const mesh = nobody();
  const made = await mesh.found();
  await settle(mesh);
  return made.recoveryCode;
}

export async function restoreBackup(sealed: string, passphrase: string): Promise<void> {
  const mesh = nobody();
  if (!mesh.restore) throw new Error("A browser isn't restored from a backup: enrol it with a code from one of your devices.");
  await mesh.restore(sealed, passphrase);
  await settle(mesh);
}

export async function refreshIdentity(): Promise<void> {
  const state = untracked(authState);
  if (state.status === "signedIn" || state.status === "nobody") await settle(state.mesh);
}
