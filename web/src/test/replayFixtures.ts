import { afterEach, beforeEach, vi } from "vitest";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { LinkColor } from "../api/generated/LinkColor";
import type { WindowId } from "../layout/kinds";
import type { BarInterval } from "../chart/crosshairSync";
import { isPhoneSurface, registerPhoneSurface } from "../features/surface/surfacePort";
import { scopeKeyOfChart } from "../features/tick-replay/scope";
import { useLayoutStore } from "../stores/layout";
import { useSelectionStore } from "../stores/selection";
import {
  type ActiveTickReplayState,
  type AttachTickReplayEngineInput,
  DEFAULT_PLAYBACK_PREFS,
  type ReplayScopeKey,
  type TickReplayLoadState,
  type TickReplayStart,
  useReplayStore,
} from "../stores/replay";
import { useUiStore } from "../stores/ui";

export interface TickStartInput {
  readonly cellId: WindowId;
  readonly symbol: SymbolCode;
  readonly link: LinkColor | null;
  readonly date: string;
  readonly start: TickReplayStart;
  readonly autoPlay: boolean;
}

export type TickReplayStateView = ActiveTickReplayState | { readonly kind: "idle" };

function keyOfCellForTest(cellId: WindowId): ReplayScopeKey {
  return scopeKeyOfChart(useLayoutStore.getState().layout, cellId, isPhoneSurface());
}

export function startTickForTest(input: TickStartInput): number {
  const key = keyOfCellForTest(input.cellId);
  const store = useReplayStore.getState();
  store.open(key, input.cellId, input.symbol);
  return store.startTick(key, { date: input.date, start: input.start, autoPlay: input.autoPlay });
}

export function tickReplayStateOf(key?: ReplayScopeKey): TickReplayStateView {
  const replays = useReplayStore.getState().replays;
  const candidates = key === undefined ? [...replays.values()] : [replays.get(key)].filter((r) => r !== undefined);
  for (const replay of candidates) {
    if (replay.phase.kind === "tick") return replay.phase;
  }
  return { kind: "idle" };
}

export function resetReplayStores(): void {
  useReplayStore.getState().closeAll();
  useReplayStore.setState({ lastPrefs: DEFAULT_PLAYBACK_PREFS });
  useUiStore.getState().setBookReplay(false);
}

export function pointForTest(symbol: SymbolCode, bar: BarInterval, close: number | null = null, cellId?: WindowId): ReplayScopeKey {
  const cell = cellId ?? useSelectionStore.getState().activeCell;
  const key = keyOfCellForTest(cell);
  const store = useReplayStore.getState();
  if (!store.replays.has(key)) store.open(key, cell, symbol);
  store.point(key, { symbol, bar, close });
  return key;
}

export function unpointAllForTest(): void {
  const store = useReplayStore.getState();
  for (const replay of store.replays.values()) {
    if (replay.phase.kind === "explore") store.point(replay.key, null);
  }
}

function keyOfRun(runId: number): ReplayScopeKey {
  for (const replay of useReplayStore.getState().replays.values()) {
    if (replay.phase.kind === "tick" && replay.phase.runId === runId) return replay.key;
  }
  throw new Error("해당 runId의 틱 복기가 없습니다");
}

export function attachEngineForTest(runId: number, attached: AttachTickReplayEngineInput): void {
  useReplayStore.getState().attachEngine(keyOfRun(runId), runId, attached);
}

export function setLoadForTest(runId: number, load: TickReplayLoadState): void {
  useReplayStore.getState().setLoad(keyOfRun(runId), runId, load);
}

export function installPhoneSurfaceHooks(): void {
  let unregister: (() => void) | null = null;
  beforeEach(() => {
    unregister = registerPhoneSurface({ openStock: vi.fn(), openScreener: vi.fn() });
  });
  afterEach(() => {
    unregister?.();
    unregister = null;
  });
}
