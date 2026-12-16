import { bookReplayAvailable, useBookReplayAccess } from "../../api/bookReplay";
import {
  type ActiveTickReplayState,
  canStepPlaybackSpeed,
  DEFAULT_PLAYBACK_PREFS,
  PHONE_SCOPE_KEY,
  playbackModeFromPrefs,
  type ReplayPlaybackPrefs,
  type ReplayScopeKey,
  useReplayStore,
} from "../../stores/replay";
import { formatHistoryEdgeLine } from "../../lib/historyEdge";
import type { PlaybackMode, TickEventFilter } from "../../replay/replayEngine";
import { REGULAR_END_MIN, REGULAR_START_MIN } from "../../replay/replayModel";
import type { ExploreReplayTarget } from "../tick-replay/useExploreReplayTarget";

export interface SessionPillSpec {
  readonly kind: "ended" | "gap" | "vi" | "extended" | "open" | "explore" | "picked" | "unavailable";
  readonly tone: "danger" | "warning" | "neutral" | "accent";
  readonly label: string;
}

export type ReplayBarState =
  | { readonly mode: "explore"; readonly target: ExploreReplayTarget }
  | { readonly mode: "tick"; readonly active: ActiveTickReplayState; readonly symbolName: string };

export interface ScrubOverlaySpec {
  readonly testId: string;
  readonly text: string;
  readonly tone?: "error";
}

export const TICK_FILTER_OPTIONS: readonly { readonly value: TickEventFilter; readonly label: string }[] = [
  { value: "all", label: "전체" },
  { value: "trade", label: "체결" },
  { value: "book", label: "호가" },
];

export function sessionPillFor(
  inGap: boolean,
  singlePrice: boolean,
  cursorSec: number,
  ended = false,
): SessionPillSpec {
  if (ended) return { kind: "ended", tone: "neutral", label: "끝" };
  if (inGap) return { kind: "gap", tone: "danger", label: "수집 끊김" };
  if (singlePrice) return { kind: "vi", tone: "warning", label: "단일가" };
  if (cursorSec < REGULAR_START_MIN * 60) return { kind: "extended", tone: "neutral", label: "장전" };
  if (cursorSec >= REGULAR_END_MIN * 60) return { kind: "extended", tone: "neutral", label: "장후" };
  return { kind: "open", tone: "accent", label: "정규장" };
}

export function exploreSessionPillFor(target: ExploreReplayTarget): SessionPillSpec {
  if (target.symbolName === null) {
    return { kind: "explore", tone: "neutral", label: "탐색" };
  }
  if (target.canStartTick) {
    return { kind: "picked", tone: "accent", label: "선택됨" };
  }
  if (target.statusNote) {
    return { kind: "unavailable", tone: "neutral", label: target.statusNote };
  }
  return { kind: "explore", tone: "neutral", label: "탐색" };
}

export function speedChipLabel(mode: PlaybackMode): string {
  return mode.kind === "time" ? `${mode.speed}x` : `${mode.rateHz}틱/s`;
}

export function hasActiveReplayOption(prefs: ReplayPlaybackPrefs): boolean {
  return prefs.kind === "time" ? prefs.skipIdleMs !== null : prefs.tickFilter !== "all";
}

export function parseJumpClockSec(raw: string): number | null {
  const match = raw.trim().match(/^(\d{1,2}):?(\d{2})(?::?(\d{2}))?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] !== undefined ? Number(match[3]) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

export function tickScrubOverlayFor(active: ActiveTickReplayState, ended: boolean): ScrubOverlaySpec | null {
  const { load, control } = active;
  switch (load.kind) {
    case "empty":
      return { testId: "tick-replay-error", text: formatHistoryEdgeLine(load.edge) };
    case "error":
      return { testId: "tick-replay-error", text: load.message, tone: "error" };
    case "loading":
      return { testId: "tick-replay-buffering", text: "불러오는 중" };
    case "ready":
      if (control.buffering) {
        return { testId: "tick-replay-buffering", text: "불러오는 중" };
      }
      if (ended) {
        return { testId: "tick-replay-ended", text: "끝 · Space 처음부터" };
      }
      return null;
    default: {
      const _exhaustive: never = load;
      return _exhaustive;
    }
  }
}

export function scrubOverlayFor(state: ReplayBarState, ended: boolean): ScrubOverlaySpec | null {
  if (state.mode === "explore") {
    if (state.target.symbolName === null) {
      return { testId: "explore-replay-guide", text: "차트 시점 가리키기" };
    }
    if (!state.target.canStartTick) {
      return {
        testId: "explore-replay-status",
        text: state.target.statusNote ?? state.target.startDisabledReason,
      };
    }
    return { testId: "explore-replay-ready", text: "Space · 틱 재생" };
  }
  return tickScrubOverlayFor(state.active, ended);
}

export type ReplayToolbarMode = "idle" | "explore" | "tick";

export function usePhoneReplayToolbarMode(): ReplayToolbarMode | null {
  const access = useBookReplayAccess();
  const phase = useReplayStore((s) => s.replays.get(PHONE_SCOPE_KEY)?.phase.kind ?? null);
  if (!bookReplayAvailable(access)) return null;
  return phase ?? "idle";
}

export function usePlaybackControls(key: ReplayScopeKey) {
  const prefs = useReplayStore((s) => s.replays.get(key)?.prefs ?? s.lastPrefs ?? DEFAULT_PLAYBACK_PREFS);
  const mode = useReplayStore((s) => {
    const phase = s.replays.get(key)?.phase;
    return phase !== undefined && phase.kind === "tick" ? phase.control.mode : null;
  }) ?? playbackModeFromPrefs(prefs);
  return {
    prefs,
    mode,
    canStepDown: canStepPlaybackSpeed(prefs, -1),
    canStepUp: canStepPlaybackSpeed(prefs, 1),
  };
}
