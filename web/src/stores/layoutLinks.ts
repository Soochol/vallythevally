import type { LinkColor } from "../api/generated/LinkColor";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { LINK_COLORS } from "../api/linkColors";
import { carriesPinnedSymbol, WINDOW_KINDS, type WindowId, type WindowKind } from "../layout/kinds";
import { isIndexCode } from "../lib/symbol";
import { chartlessFollowsLinks, readGroupSymbols, type GroupSymbols } from "../persist/groupSymbols";
import { activeWindowId } from "./activeWindow";
import type { ChartWindowState, EditableLayout, PinnableWindowState, WindowState } from "./layoutModel";

export const DEFAULT_LINK_COLOR: LinkColor = "a";
export const LOCKED_WINDOW_NOTICE = "종목이 고정된 창입니다. 고정을 해제한 뒤 변경하세요.";

export const isChartWindow = (w: WindowState): w is ChartWindowState => w.kind === "chart";

export const chartWindows = (layout: EditableLayout): ChartWindowState[] => layout.windows.filter(isChartWindow);

export type CloseAvailability =
  | { readonly canClose: true; readonly reason: null }
  | { readonly canClose: false; readonly reason: string };

const CLOSABLE: CloseAvailability = { canClose: true, reason: null };
export const LAST_CHART_REASON = "차트 창은 하나 이상 있어야 합니다";
const LAST_CHART: CloseAvailability = { canClose: false, reason: LAST_CHART_REASON };

export const closeAvailability = (layout: EditableLayout, closing: { readonly kind: WindowKind }): CloseAvailability =>
  closing.kind === "chart" && chartWindows(layout).length <= 1 ? LAST_CHART : CLOSABLE;

export const hasChartInLink = (windows: readonly WindowState[], link: LinkColor): boolean =>
  windows.some((w) => isChartWindow(w) && w.link === link);

export const hasUnlockedChartInLink = (
  windows: readonly WindowState[],
  lockedWindows: readonly WindowId[],
  link: LinkColor,
): boolean => windows.some((w) => isChartWindow(w) && w.link === link && !isWindowLocked(w, lockedWindows));

export function resolveLastUsedLink(
  windows: readonly WindowState[],
  preferred: LinkColor | null,
  fallback: LinkColor | null = null,
): LinkColor | null {
  if (preferred !== null && hasChartInLink(windows, preferred)) return preferred;
  if (fallback !== null && hasChartInLink(windows, fallback)) return fallback;
  return null;
}

export type ChartSendTarget =
  | { kind: "link"; link: LinkColor }
  | { kind: "chart"; chartId: WindowId }
  | { kind: "locked" }
  | { kind: "none" };

export function resolveChartTarget(
  layout: EditableLayout,
  lockedWindows: readonly WindowId[],
  preferredLink: LinkColor | null,
  activeCell: WindowId,
): ChartSendTarget {
  if (preferredLink !== null && hasUnlockedChartInLink(layout.windows, lockedWindows, preferredLink)) {
    return { kind: "link", link: preferredLink };
  }
  const charts = chartWindows(layout);
  if (charts.length === 0) return { kind: "none" };
  const unlocked = charts.filter((w) => !isWindowLocked(w, lockedWindows));
  if (unlocked.length === 0) return { kind: "locked" };
  const fallback =
    unlocked.find((w) => w.id === activeCell)
    ?? unlocked.find((w) => w.link !== null)
    ?? unlocked[0]!;
  return fallback.link !== null
    ? { kind: "link", link: fallback.link }
    : { kind: "chart", chartId: fallback.id };
}

export const chartWindow = (layout: EditableLayout, id: WindowId): ChartWindowState =>
  chartWindows(layout).find((w) => w.id === id) ?? chartWindows(layout)[0]!;

export const chartNumber = (layout: EditableLayout, id: WindowId): number => chartWindows(layout).findIndex((w) => w.id === id) + 1;

export function chartWithSymbol(chart: ChartWindowState, symbol: SymbolCode): ChartWindowState {
  return chart.symbol === symbol ? chart : { ...chart, symbol };
}

export const linkLabel = (link: LinkColor): string => String(LINK_COLORS.indexOf(link) + 1);

export const linkedWindowCount = (windows: readonly WindowState[], link: LinkColor, except: WindowId): number =>
  windows.filter((w) => w.link === link && w.id !== except).length;

const senderLink = (layout: EditableLayout, sender: WindowId | null): LinkColor | null =>
  sender === null ? null : (layout.windows.find((w) => w.id === sender)?.link ?? null);

export const isPinnableWindow = (w: WindowState): w is PinnableWindowState => carriesPinnedSymbol(w.kind);

export const isFollowsWindow = (w: WindowState): boolean => WINDOW_KINDS[w.kind].link === "follows";

export function isWindowLocked(w: WindowState, lockedWindows: readonly WindowId[]): boolean {
  return isFollowsWindow(w) && w.link !== null && (lockedWindows.includes(w.id) || (isPinnableWindow(w) && w.symbol !== undefined));
}

export function watchedSymbol(
  layout: EditableLayout,
  sender: WindowId | null,
  activeCell: WindowId,
  groupSymbols: GroupSymbols,
): SymbolCode | null {
  const link = senderLink(layout, sender);
  if (link === null) return chartWindow(layout, activeCell).symbol;
  return groupSymbols[link] ?? chartWindows(layout).find((w) => w.link === link)?.symbol ?? null;
}

export function linkedWindowSymbol(
  layout: EditableLayout,
  id: WindowId,
  activeCell: WindowId,
  groupSymbols: GroupSymbols,
): SymbolCode | null {
  const window = layout.windows.find((w) => w.id === id);
  if (window && isChartWindow(window)) return window.symbol;
  return (window && isPinnableWindow(window) ? window.symbol : undefined) ?? watchedSymbol(layout, id, activeCell, groupSymbols);
}

export function groupSymbolForLink(
  layout: EditableLayout,
  link: LinkColor,
  groupSymbols: GroupSymbols,
): SymbolCode | null {
  if (!layout.windows.some((w) => w.link === link && isFollowsWindow(w))) return null;
  const stored = groupSymbols[link];
  if (stored !== undefined) return stored;
  return chartWindows(layout).find((c) => c.link === link)?.symbol ?? null;
}

export function seedSymbolForWindow(
  layout: EditableLayout,
  id: WindowId,
  activeCell: WindowId,
  groupSymbols: GroupSymbols,
): SymbolCode | null {
  const window = layout.windows.find((w) => w.id === id);
  if (!window || !isFollowsWindow(window)) return null;
  const current = linkedWindowSymbol(layout, id, activeCell, groupSymbols);
  if (current === null) return null;
  if (isPinnableWindow(window) && isIndexCode(current)) return null;
  return current;
}

export function seedGroupSymbols(layout: EditableLayout): GroupSymbols {
  const symbols: GroupSymbols = readGroupSymbols(layout);
  const charts = chartWindows(layout);
  for (const chart of charts) {
    if (chart.link !== null) symbols[chart.link] ??= chart.symbol;
  }
  const firstStock = charts.find((chart) => !isIndexCode(chart.symbol))?.symbol;
  if (firstStock !== undefined) {
    for (const link of chartlessFollowsLinks(layout)) symbols[link] ??= firstStock;
  }
  return symbols;
}

export function alignLinks(windows: WindowState[]): WindowState[] {
  const leaders = new Map<LinkColor, ChartWindowState>();
  const aligned = windows.map((w) => {
    if (!isChartWindow(w) || w.link === null) return w;
    const leader = leaders.get(w.link);
    if (!leader) leaders.set(w.link, w);
    return leader ? chartWithSymbol(w, leader.symbol) : w;
  });
  return aligned.every((w, i) => w === windows[i]) ? windows : aligned;
}

export function pruneGroupSymbols(
  windows: readonly WindowState[],
  groupSymbols: GroupSymbols,
): GroupSymbols {
  const liveLinks = new Set<LinkColor>();
  for (const w of windows) {
    if (w.link !== null && isFollowsWindow(w)) liveLinks.add(w.link);
  }
  let pruned = false;
  const next: GroupSymbols = {};
  for (const link of LINK_COLORS) {
    const code = groupSymbols[link];
    if (code === undefined) continue;
    if (liveLinks.has(link)) next[link] = code;
    else pruned = true;
  }
  return pruned ? next : groupSymbols;
}

export function resolveNewWindowLink(
  layout: EditableLayout,
  kind: WindowKind,
  lastUsedLink: LinkColor | null,
  groupSymbols: GroupSymbols,
  fallbackActiveId: WindowId | null,
  explicitLink?: LinkColor | null,
): LinkColor | null {
  if (explicitLink !== undefined) return explicitLink;
  const currentId = activeWindowId();
  const active = (currentId !== null ? layout.windows.find((w) => w.id === currentId) : undefined)
    ?? (fallbackActiveId !== null ? layout.windows.find((w) => w.id === fallbackActiveId) : undefined);
  const candidate = active?.link ?? lastUsedLink ?? DEFAULT_LINK_COLOR;
  if (kind !== "chart" && WINDOW_KINDS[kind].link === "follows" && groupSymbolForLink(layout, candidate, groupSymbols) === null) {
    return null;
  }
  return candidate;
}

export type SearchSymbolTarget =
  | { readonly kind: "link"; readonly link: LinkColor }
  | { readonly kind: "window"; readonly windowId: WindowId }
  | { readonly kind: "chart"; readonly link: LinkColor | null };

export function resolveSearchSymbolTarget(
  layout: EditableLayout,
  activeWin: WindowState | undefined,
  lastUsedLink: LinkColor | null,
): SearchSymbolTarget {
  if (activeWin && isFollowsWindow(activeWin)) {
    return activeWin.link !== null
      ? { kind: "link", link: activeWin.link }
      : { kind: "window", windowId: activeWin.id };
  }
  if (
    activeWin
    && activeWin.link !== null
    && layout.windows.some((w) => w.link === activeWin.link && isFollowsWindow(w))
  ) {
    return { kind: "link", link: activeWin.link };
  }
  return { kind: "chart", link: lastUsedLink };
}
