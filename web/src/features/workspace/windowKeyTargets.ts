import type { WindowId } from "../../layout/kinds";

const replayToggles = new Map<WindowId, () => void>();
const enlargers = new Set<(id: WindowId) => void>();

export function registerReplayToggle(cellId: WindowId, press: () => void): () => void {
  replayToggles.set(cellId, press);
  return () => {
    if (replayToggles.get(cellId) === press) replayToggles.delete(cellId);
  };
}

export const pressReplayToggle = (cellId: WindowId): void => replayToggles.get(cellId)?.();

export function registerEnlarger(enlarge: (id: WindowId) => void): () => void {
  enlargers.add(enlarge);
  return () => {
    enlargers.delete(enlarge);
  };
}

export const enlargeWindow = (id: WindowId): void => enlargers.forEach((enlarge) => enlarge(id));
