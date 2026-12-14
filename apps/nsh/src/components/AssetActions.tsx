import { effect, signal, View } from "nsh";
import { downloadedText } from "../lib/downloads";
import type { SavedFile } from "../lib/files";
import { createAction } from "../lib/resource";
import { control } from "../theme";
import { Feedback, IconButton } from "../ui";

const NOTICE_MS = 4000;
const CHECK_MS = 1500;

export function AssetActions(props: {
  name: string;
  copyLabel: string;
  copiedNotice: string;
  copy: () => Promise<void>;
  download: () => Promise<SavedFile>;
  testID?: string;
}) {
  const action = createAction();
  const copied = signal(false);
  effect(() => {
    if (!action.notice()) return;
    const timer = setTimeout(() => action.clear(), NOTICE_MS);
    return () => clearTimeout(timer);
  });
  effect(() => {
    if (!copied()) return;
    const timer = setTimeout(() => copied.set(false), CHECK_MS);
    return () => clearTimeout(timer);
  });
  const prefix = () => props.testID ?? "asset";
  const copy = () => void action.run(async () => { await props.copy(); copied.set(true); }, () => props.copiedNotice);
  const download = () => {
    let saved: SavedFile | undefined;
    void action.run(async () => { saved = await props.download(); }, () => (saved ? downloadedText(saved) : ""));
  };
  return (
    <View testID={prefix()} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 2, maxWidth: "100%" }}>
      <IconButton testID={`${prefix()}-copy`} icon={copied() ? "check" : "copy"} label={copied() ? "Copied" : props.copyLabel} size={control.xsmall}
        disabled={action.busy()} onPress={copy} />
      <IconButton testID={`${prefix()}-download`} icon="download" label={`Download ${props.name}`} size={control.xsmall} disabled={action.busy()} onPress={download} />
      <View style={{ flexShrink: 1, paddingLeft: 4 }}>
        <Feedback error={action.error()} notice={action.notice()} />
      </View>
    </View>
  );
}
