import { posix, win32 } from "node:path";
import { inWsl, powershell, run as runCommand, StateSeal, type Run } from "./mesh/sealed.js";

export type DiskEncryptionState = "encrypted" | "unencrypted" | "unknown";

export interface DiskEncryption {
  state: DiskEncryptionState;
  by?: string;
  where?: string;
}

const UNKNOWN: DiskEncryption = { state: "unknown" };
const DRIVE = /^([A-Za-z]):/;

function bitLocker(value: string): DiskEncryptionState {
  const code = Number(value.trim());
  if ([1, 3, 6].includes(code)) return "encrypted";
  if ([2, 4, 5, 8].includes(code)) return "unencrypted";
  return "unknown";
}

async function windowsDrive(drive: string, exec: Run, program: string): Promise<DiskEncryption> {
  const letter = drive.toUpperCase();
  const done = await exec(program, ["-NoProfile", "-NonInteractive", "-Command",
    `(New-Object -ComObject Shell.Application).NameSpace('${letter}:').Self.ExtendedProperty('System.Volume.BitLockerProtection')`]);
  if (done.code !== 0) return UNKNOWN;
  return { state: bitLocker(done.stdout), by: "BitLocker", where: `drive ${letter}:` };
}

async function wslDrive(exec: Run, program: string): Promise<string | undefined> {
  const distribution = process.env.WSL_DISTRO_NAME;
  if (!distribution || !/^[A-Za-z0-9._ -]{1,64}$/.test(distribution)) return undefined;
  const done = await exec(program, ["-NoProfile", "-NonInteractive", "-Command",
    `(Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss' | Get-ItemProperty | Where-Object { $_.DistributionName -eq '${distribution}' } | Select-Object -First 1).BasePath`]);
  return done.code === 0 ? DRIVE.exec(done.stdout.trim().replace(/^\\\\\?\\/, ""))?.[1] : undefined;
}

async function linuxPath(path: string, exec: Run): Promise<DiskEncryption> {
  const mounted = await exec("findmnt", ["-n", "-o", "SOURCE,FSTYPE", "--target", path]);
  if (mounted.code !== 0) return UNKNOWN;
  const [rawSource, fstype] = mounted.stdout.trim().split(/\s+/);
  const source = (rawSource ?? "").replace(/\[.*\]$/, "");
  if (fstype === "ecryptfs") return { state: "encrypted", by: "eCryptfs", where: source };
  if (fstype === "zfs") {
    const zfs = await exec("zfs", ["get", "-H", "-o", "value", "encryption", source]);
    if (zfs.code !== 0) return UNKNOWN;
    return { state: zfs.stdout.trim() === "off" ? "unencrypted" : "encrypted", by: "ZFS encryption", where: source };
  }
  if (!source.startsWith("/dev/")) return UNKNOWN;
  const chain = await exec("lsblk", ["-n", "-s", "-o", "TYPE", source]);
  if (chain.code !== 0) return UNKNOWN;
  const types = chain.stdout.split(/\s+/).filter(Boolean);
  if (!types.length) return UNKNOWN;
  return { state: types.includes("crypt") ? "encrypted" : "unencrypted", by: "LUKS (dm-crypt)", where: source };
}

export async function diskEncryption(path: string, exec: Run = runCommand, platform: NodeJS.Platform = process.platform, wsl: boolean = inWsl(),
  shell: string | undefined = powershell()): Promise<DiskEncryption> {
  if (!(platform === "win32" ? win32 : posix).isAbsolute(path)) return UNKNOWN;
  try {
    if (platform === "darwin") {
      const done = await exec("/usr/bin/fdesetup", ["status"]);
      if (/FileVault is On/.test(done.stdout)) return { state: "encrypted", by: "FileVault" };
      if (/FileVault is Off/.test(done.stdout)) return { state: "unencrypted", by: "FileVault" };
      return UNKNOWN;
    }
    if (platform === "win32") {
      const drive = DRIVE.exec(path)?.[1];
      return drive && shell ? await windowsDrive(drive, exec, shell) : UNKNOWN;
    }
    if (platform === "linux" && wsl) {
      if (!shell) return UNKNOWN;
      const drive = await wslDrive(exec, shell);
      if (!drive) return UNKNOWN;
      const found = await windowsDrive(drive, exec, shell);
      return found.state === "unknown" ? found : { ...found, where: `Windows ${found.where}, which holds this WSL distribution` };
    }
    if (platform === "linux") return await linuxPath(path, exec);
  } catch { }
  return UNKNOWN;
}

export function diskWarning(found: DiskEncryption, directory: string, sealed = false): string | undefined {
  if (found.state !== "unencrypted") return undefined;
  const how = found.by === "BitLocker" ? "Turn on BitLocker (or Device Encryption)" : found.by === "FileVault" ? "Turn on FileVault" : "Put it on an encrypted disk (LUKS)";
  return `This host's disk isn't encrypted${found.where ? ` (${found.where})` : ""}: whoever takes or images it reads its sessions and their files${sealed ? "" : `, and the secrets in ${directory}`}. `
    + (sealed ? `${how}.` : `${how}, and "pikibun mesh keychain on" seals the host's secrets with a key the operating system's keychain keeps.`);
}

export async function diskNotice(directory: string): Promise<string | undefined> {
  const sealed = await StateSeal.for(directory).record().then(record => record !== undefined, () => false);
  return diskWarning(await diskEncryption(directory), directory, sealed);
}
