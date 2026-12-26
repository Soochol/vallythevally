import type { ChartController } from "../../chart/ChartController";
import type { WindowId } from "../../layout/kinds";

const byCell = new Map<WindowId, ChartController>();
const listeners = new Set<() => void>();

const announce = () => {
  for (const listener of listeners) listener();
};

export function attachController(cellId: WindowId, controller: ChartController): () => void {
  byCell.set(cellId, controller);
  announce();
  return () => {
    if (byCell.get(cellId) !== controller) return;
    byCell.delete(cellId);
    announce();
  };
}

export function controllerFor(cellId: WindowId): ChartController | undefined {
  return byCell.get(cellId);
}

export function subscribeControllers(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
