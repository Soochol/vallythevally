import { useMemo } from "react";
import { useBookReplayDays, useBookReplayProgramDay } from "../../api/bookReplay";
import type { ReplayVenueScope } from "../../api/generated/ReplayVenueScope";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { WindowId } from "../../layout/kinds";
import { gapContaining } from "../brokers/history";
import { resolveHistoryEdgeNotice, type HistoryEdge } from "../../lib/historyEdge";
import type { ProgramLine, ProgramRow } from "../program/program";
import { projectTickReplayProgram, sameProgramFrame } from "../tick-replay/projections";
import { useTickReplayFrame, useTickReplayMatch } from "../tick-replay/scope";
import { sliceProgramReplayAt } from "./programReplay";
import { filterProgramDays, programAbsenceOf, remainingRefreshDelayMs, REPLAY_REASON } from "./replay";
import { useTodayReplayRefetch } from "./useTodayReplayRefetch";
import type { WorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

export type ProgramReplayView =
  | { readonly kind: "live" }
  | { readonly kind: "none"; readonly reason: string; readonly edge?: HistoryEdge }
  | {
      readonly kind: "past";
      readonly at: UnixSeconds;
      readonly previousClose: number | null;
      readonly venueScope?: ReplayVenueScope;
      readonly latest: ProgramRow | undefined;
      readonly lines: readonly ProgramLine[];
      readonly trend: readonly number[];
      readonly rowCount: number;
    };

const LIVE_PROGRAM_VIEW: ProgramReplayView = { kind: "live" };

export function useProgramReplay(code: SymbolCode, cursor: WorkspaceReplayCursor, windowId?: WindowId): ProgramReplayView {
  const tickMatch = useTickReplayMatch(windowId, code);
  const tickFrame = useTickReplayFrame(tickMatch?.engine ?? null, sameProgramFrame);
  const pointed = tickMatch === null && cursor.kind === "pointed" ? cursor : null;
  const query = useBookReplayProgramDay(code, pointed?.date ?? null, {
    enabled: pointed !== null,
    isToday: pointed?.isToday,
  });
  const daysData = useBookReplayDays(code, pointed !== null).data;
  const programDays = useMemo(
    () => (daysData === undefined ? undefined : filterProgramDays(daysData.days, daysData.archiveDays)),
    [daysData],
  );

  useTodayReplayRefetch(pointed, query, (data, currentPointed, _nowSec, updatedAtMs, nowMs, intervalMs) => {
    const lastRowSec = data.rows.length > 0 ? data.rows[data.rows.length - 1]!.secondOfDay : -1;
    const needsRefresh =
      data.coverage !== "collected" ||
      lastRowSec < currentPointed.secondOfDay ||
      gapContaining(data.gaps, currentPointed.at) !== null;
    return needsRefresh ? remainingRefreshDelayMs(updatedAtMs, nowMs, intervalMs) : null;
  });

  return useMemo<ProgramReplayView>(() => {
    if (tickMatch !== null) return projectTickReplayProgram(tickMatch, tickFrame);
    if (cursor.kind === "live") return LIVE_PROGRAM_VIEW;
    if (cursor.kind === "in_progress") return { kind: "none", reason: REPLAY_REASON.inProgress };

    const { data } = query;
    if (data === undefined) {
      if (query.isPending) return { kind: "none", reason: REPLAY_REASON.programLoading };
      return { kind: "none", reason: REPLAY_REASON.failed };
    }
    if (data.coverage === "day_not_collected" || data.coverage === "symbol_not_collected") {
      return {
        kind: "none",
        ...resolveHistoryEdgeNotice({
          requestedDate: cursor.date,
          availableDays: programDays,
          absence: programAbsenceOf(data.coverage, daysData?.days, programDays),
          today: cursor.today,
        }),
      };
    }
    if (gapContaining(data.gaps, cursor.at) !== null) return { kind: "none", reason: REPLAY_REASON.gap };

    const slice = sliceProgramReplayAt(data.rows, data.gaps, cursor.date, cursor.at);
    return {
      kind: "past",
      at: cursor.at,
      previousClose: data.previousClose ?? null,
      venueScope: data.venueScope,
      ...slice,
    };
  }, [tickMatch, tickFrame, cursor, query.data, query.isPending, query.isError, daysData, programDays]);
}
