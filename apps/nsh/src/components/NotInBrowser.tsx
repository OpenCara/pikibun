import { untracked } from "nsh";
import { APP_DOWNLOADS, ownAvailable, type Availability, type OwnFeature } from "../shared";
import { session } from "../lib/auth";
import { openExternal } from "../lib/links";
import { Icon } from "../icons";
import { palette } from "../theme";
import { Button, Row } from "../ui";

export const inBrowser = (): boolean => untracked(session).mesh.kind === "browser";

export const available = (feature: OwnFeature): Availability => ownAvailable(untracked(session).mesh.kind, feature);

export function refusal(feature: OwnFeature): string | undefined {
  const found = available(feature);
  return found === true ? undefined : found.reason;
}

export function GetTheApp(props: { testID?: string }) {
  return <Button small variant="outline" icon="external-link" label="Get the app" testID={props.testID} onPress={() => openExternal(APP_DOWNLOADS)} />;
}

export function NotInBrowser(props: { reason: string; title?: string; testID?: string }) {
  return (
    <Row testID={props.testID} leading={<Icon name="monitor" size={16} color={palette().muted} />} title={props.title ?? "Not in a browser"} hint={props.reason}
      trailing={<GetTheApp testID={props.testID ? `${props.testID}-app` : undefined} />} />
  );
}
