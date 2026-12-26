import { create } from "zustand";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";

export const GHOST_LINGER_MS = 1200;

export const useIndicatorGhost = create<{ current: { cellId: WindowId; config: IndicatorConfig } | null }>()(() => ({ current: null }));

let linger: ReturnType<typeof setTimeout> | undefined;

export function holdGhost(cellId: WindowId, config: IndicatorConfig): void {
  clearTimeout(linger);
  const held = useIndicatorGhost.getState().current;
  if (held?.cellId !== cellId || held.config.id !== config.id) useIndicatorGhost.setState({ current: { cellId, config } });
}

export function releaseGhost(): void {
  clearTimeout(linger);
  if (useIndicatorGhost.getState().current !== null) useIndicatorGhost.setState({ current: null });
}

export function pulseGhost(cellId: WindowId, config: IndicatorConfig): void {
  holdGhost(cellId, config);
  linger = setTimeout(releaseGhost, GHOST_LINGER_MS);
}
