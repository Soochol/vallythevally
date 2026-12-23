import { useSyncExternalStore } from "react";
import type { SnapshotRow } from "./arrange";

export interface TileReadout {
  readonly row: SnapshotRow;
  readonly themeName: string;
  readonly themeTraded: number;
}

let current: TileReadout | null = null;
const listeners = new Set<() => void>();

function publish(next: TileReadout | null) {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function pointAtTile(readout: TileReadout): () => void {
  publish(readout);
  return () => {
    if (current === readout) publish(null);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePointedTile(): TileReadout | null {
  return useSyncExternalStore(subscribe, () => current);
}
