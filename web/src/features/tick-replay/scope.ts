import { useEffect, useState } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { isIntraday } from "../../lib/time";
import type { ShownVenue } from "../../lib/venue";
import type { ReplayEngine, ReplayEngineFrame } from "../../replay/replayEngine";
import { type EditableLayout, groupSymbolForLink, type GroupSymbols, isWindowLocked, useLayoutStore } from "../../stores/layout";
import {
  type ActiveTickReplayState,
  type GroupReplay,
  PHONE_SCOPE_KEY,
  type ReplayMap,
  type ReplayScopeKey,
  useReplayStore,
} from "../../stores/replay";
import type { ReplayChartCandidate } from "../surface/workspaceSurface";
import { useIsPhoneSurface } from "../surface/surfacePort";

export function replaySpeedOf(replay: GroupReplay | null): number {
  return replay?.phase.kind === "tick" && replay.phase.control.mode.kind === "time"
    ? replay.phase.control.mode.speed
    : 1;
}

export function preservesTickReplay(
  prev: { readonly symbol: SymbolCode; readonly venue: ShownVenue | null } | null,
  next: { readonly symbol: SymbolCode; readonly venue: ShownVenue | null; readonly period: Period },
): boolean {
  return prev !== null && prev.symbol === next.symbol && prev.venue === next.venue && isIntraday(next.period);
}

function linkOfWindow(layout: EditableLayout, windowId: WindowId) {
  const win = layout.windows.find((w) => w.id === windowId);
  return win === undefined ? undefined : win.link;
}

export function scopeKeyOfChart(layout: EditableLayout, cellId: WindowId, phone = false): ReplayScopeKey {
  if (phone) return PHONE_SCOPE_KEY;
  const link = linkOfWindow(layout, cellId) ?? null;
  return link !== null ? `link:${link}` : `cell:${cellId}`;
}

export function resolveChartScopeKey(
  layout: EditableLayout,
  cellId: WindowId,
  groupSymbols: GroupSymbols,
  lockedWindows: readonly WindowId[],
  phone = false,
): ReplayScopeKey | null {
  if (phone) return PHONE_SCOPE_KEY;
  if (replayBlockedGroupSymbol(layout, cellId, groupSymbols, lockedWindows) !== null) return null;
  return scopeKeyOfChart(layout, cellId, false);
}

function followsSymbol(replays: ReplayMap, key: ReplayScopeKey, code: SymbolCode): boolean {
  return replays.get(key)?.symbol === code;
}

function resolveUnlinkedKey(replays: ReplayMap, windowId: WindowId, code: SymbolCode): ReplayScopeKey | null {
  const ownKey: ReplayScopeKey = `cell:${windowId}`;
  if (followsSymbol(replays, ownKey, code)) return ownKey;
  let latest: GroupReplay | null = null;
  for (const replay of replays.values()) {
    if (!replay.key.startsWith("cell:") || replay.symbol !== code) continue;
    if (latest === null || replay.touched > latest.touched) latest = replay;
  }
  return latest?.key ?? null;
}

export function resolveReplayKey(
  layout: EditableLayout,
  replays: ReplayMap,
  windowId: WindowId | undefined,
  code: SymbolCode,
  phone = false,
): ReplayScopeKey | null {
  if (phone) return followsSymbol(replays, PHONE_SCOPE_KEY, code) ? PHONE_SCOPE_KEY : null;
  if (windowId === undefined) return null;
  const win = layout.windows.find((w) => w.id === windowId);
  if (win === undefined) return null;
  if (win.link !== null) {
    const key: ReplayScopeKey = `link:${win.link}`;
    return followsSymbol(replays, key, code) ? key : null;
  }
  return resolveUnlinkedKey(replays, windowId, code);
}

export function resolveOrderLockKey(
  layout: EditableLayout,
  replays: ReplayMap,
  windowId: WindowId | undefined,
  code: SymbolCode | undefined,
  phone = false,
): ReplayScopeKey | null {
  if (phone) return replays.has(PHONE_SCOPE_KEY) ? PHONE_SCOPE_KEY : null;
  if (windowId === undefined) return null;
  const win = layout.windows.find((w) => w.id === windowId);
  if (win === undefined) return null;
  if (win.link !== null) {
    const key: ReplayScopeKey = `link:${win.link}`;
    if (code === undefined) return replays.has(key) ? key : null;
    return followsSymbol(replays, key, code) ? key : null;
  }
  return code === undefined ? null : resolveUnlinkedKey(replays, windowId, code);
}

export type ReplayLifetimeAction =
  | { readonly kind: "keep" }
  | { readonly kind: "close" }
  | { readonly kind: "moveBar"; readonly cellId: WindowId }
  | { readonly kind: "changeSymbol"; readonly symbol: SymbolCode };

const KEEP: ReplayLifetimeAction = { kind: "keep" };
const CLOSE: ReplayLifetimeAction = { kind: "close" };

function symbolChangeAction(replay: GroupReplay, symbol: SymbolCode): ReplayLifetimeAction {
  return replay.phase.kind === "tick" ? CLOSE : { kind: "changeSymbol", symbol };
}

export function planPhoneReplayLifetime(replay: GroupReplay, chart: ReplayChartCandidate | null): ReplayLifetimeAction {
  if (chart === null || chart.id !== replay.barCellId) return CLOSE;
  return chart.symbol === replay.symbol ? KEEP : symbolChangeAction(replay, chart.symbol);
}

function isLockedReplayMismatch(
  chart: Pick<ReplayChartCandidate, "link" | "symbol" | "locked">,
  groupSymbol: SymbolCode | undefined,
): boolean {
  return chart.link !== null && chart.locked && groupSymbol !== undefined && chart.symbol !== groupSymbol;
}

export function replayBlockedGroupSymbol(
  layout: EditableLayout,
  cellId: WindowId,
  groupSymbols: GroupSymbols,
  lockedWindows: readonly WindowId[],
): SymbolCode | null {
  const win = layout.windows.find((w) => w.id === cellId);
  if (win === undefined || win.kind !== "chart" || win.link === null) return null;
  const groupSymbol = groupSymbolForLink(layout, win.link, groupSymbols);
  if (groupSymbol === null) return null;
  return isLockedReplayMismatch({ link: win.link, symbol: win.symbol, locked: isWindowLocked(win, lockedWindows) }, groupSymbol)
    ? groupSymbol
    : null;
}

export function replayBlockedReason(groupSymbolName: string): string {
  return `연동 종목(${groupSymbolName})과 달라 복기할 수 없습니다. 종목 고정을 풀거나 연동을 끄세요.`;
}

export function planReplayLifetime(
  replay: GroupReplay,
  charts: readonly ReplayChartCandidate[],
  groupSymbols: GroupSymbols,
): ReplayLifetimeAction {
  const link = replay.key.startsWith("link:") ? replay.key.slice("link:".length) : null;
  const groupSymbol = link === null ? undefined : groupSymbols[link as keyof GroupSymbols];
  const belongs = (chart: ReplayChartCandidate): boolean =>
    chart.link !== null ? replay.key === `link:${chart.link}` : replay.key === `cell:${chart.id}`;
  const eligible = (chart: ReplayChartCandidate): boolean =>
    belongs(chart)
    && isMinutePeriod(chart.period)
    && !isIndexCode(chart.symbol)
    && !isLockedReplayMismatch(chart, groupSymbol);

  const bar = charts.find((chart) => chart.id === replay.barCellId);
  if (bar === undefined || !eligible(bar)) {
    const next = charts.find((chart) => eligible(chart) && chart.symbol === replay.symbol);
    return next === undefined ? CLOSE : { kind: "moveBar", cellId: next.id };
  }
  const symbol = groupSymbol ?? bar.symbol;
  if (bar.symbol !== replay.symbol || symbol !== replay.symbol) return symbolChangeAction(replay, symbol);
  return KEEP;
}

function lookup(replays: ReplayMap, key: ReplayScopeKey | null): GroupReplay | null {
  return key === null ? null : (replays.get(key) ?? null);
}

export function useWindowReplayKey(windowId: WindowId | undefined, code: SymbolCode | undefined): ReplayScopeKey | null {
  const layout = useLayoutStore((s) => s.layout);
  const phone = useIsPhoneSurface();
  return useReplayStore((s) => (code === undefined ? null : resolveReplayKey(layout, s.replays, windowId, code, phone)));
}

export function useWindowReplay(windowId: WindowId | undefined, code: SymbolCode | undefined): GroupReplay | null {
  const key = useWindowReplayKey(windowId, code);
  return useReplayStore((s) => lookup(s.replays, key));
}

export function useExploreReplayKey(windowId: WindowId | undefined, code: SymbolCode | undefined): ReplayScopeKey | null {
  const key = useWindowReplayKey(windowId, code);
  const exploring = useReplayStore((s) => key !== null && s.replays.get(key)?.phase.kind === "explore");
  return exploring ? key : null;
}

export function useTickReplayMatch(
  windowId: WindowId | undefined,
  code: SymbolCode | undefined,
): ActiveTickReplayState | null {
  const replay = useWindowReplay(windowId, code);
  return replay !== null && replay.phase.kind === "tick" ? replay.phase : null;
}

export function useOtherLinkTickReplay(
  windowId: WindowId | undefined,
  code: SymbolCode | undefined,
): boolean {
  const layout = useLayoutStore((s) => s.layout);
  const phone = useIsPhoneSurface();
  return useReplayStore((s) => {
    if (code === undefined || resolveReplayKey(layout, s.replays, windowId, code, phone) !== null) return false;
    for (const replay of s.replays.values()) {
      if (replay.phase.kind === "tick" && replay.symbol === code) return true;
    }
    return false;
  });
}

export function useTickReplayFrame(
  engine: ReplayEngine | null,
  sameFrame: (a: ReplayEngineFrame, b: ReplayEngineFrame) => boolean,
): ReplayEngineFrame | null {
  const [frame, setFrame] = useState<ReplayEngineFrame | null>(() => (engine ? engine.getFrame() : null));

  useEffect(() => {
    if (!engine) {
      setFrame(null);
      return;
    }
    let shown: ReplayEngineFrame | null = null;
    return engine.subscribeFrame((next) => {
      if (shown !== null && sameFrame(shown, next)) return;
      shown = next;
      setFrame(next);
    });
  }, [engine, sameFrame]);

  return engine ? frame ?? engine.getFrame() : null;
}

export function useTickReplayPrice(engine: ReplayEngine | null): number | null {
  const [price, setPrice] = useState<number | null>(() => (engine ? engine.getFrame().price : null));

  useEffect(() => {
    if (!engine) {
      setPrice(null);
      return;
    }
    return engine.subscribeFrame((next) => {
      setPrice((prev) => (prev === next.price ? prev : next.price));
    });
  }, [engine]);

  return engine ? price : null;
}
