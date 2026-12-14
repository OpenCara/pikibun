import { onClearDrafts } from "./drafts";

export type ScrollPosition = { atEnd: true } | { atEnd: false; key: string; offset: number };

const kept = 200;
const positions = new Map<string, ScrollPosition>();

onClearDrafts(() => positions.clear());

export function saveScrollPosition(place: string, position: ScrollPosition) {
  positions.delete(place);
  positions.set(place, position);
  if (positions.size > kept) positions.delete(positions.keys().next().value!);
}

export function readScrollPosition(place: string): ScrollPosition | undefined {
  return positions.get(place);
}

export function restoredScroll(position: ScrollPosition | undefined, keys: readonly string[]): { index: number; viewOffset: number } | "end" {
  if (!position || position.atEnd) return "end";
  const index = keys.indexOf(position.key);
  return index < 0 ? "end" : { index, viewOffset: -position.offset };
}
