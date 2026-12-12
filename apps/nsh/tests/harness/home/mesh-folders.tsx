import { host, mount, signal, Text, View } from "nsh";
import { rmdir, stat } from "fs/promises";
import nshProcess from "process";
import { engineStorage, meshFolder } from "../../../src/lib/mesh-engine";

const folder = String((host.params as { folder?: unknown }).folder ?? "");

async function modes(): Promise<string> {
  const storage = await engineStorage(folder);
  const root = meshFolder(folder)!;
  try {
    const found: string[] = [];
    for (const path of [root, `${root}/logs`, `${root}/keep`]) found.push(((await stat(path)).mode & 0o777).toString(8));
    return `${storage.files ? "files" : "no files"} on ${nshProcess.platform}: ${found.join(" ")}`;
  } finally {
    for (const path of [`${root}/logs`, `${root}/keep`, root, folder]) await rmdir(path).catch(() => undefined);
  }
}

mount(() => {
  const said = signal("");
  void modes().then(text => said.set(text), (reason: unknown) => said.set(`failed: ${String(reason)}`));
  return (
    <View style={{ padding: 16 }}>
      <Text testID="mesh-folders">{said()}</Text>
    </View>
  );
});
