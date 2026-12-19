import { useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { fillsThrough } from "../../journal/replayFills";
import type { TickRule } from "../../lib/tick";
import type { GroupReplay } from "../../stores/replay";
import {
  type LadderFills,
  type LadderFillSummary,
  ladderFillsOf,
  ladderFillSummaryOf,
  sameLadderFills,
  sameLadderFillSummary,
} from "./rowFills";
import { type FillAccount, type ReplayMoment, useReplayDayFills } from "./useReplayFills";

export function replaySpeedOf(replay: GroupReplay | null): number {
  return replay?.phase.kind === "tick" && replay.phase.control.mode.kind === "time"
    ? replay.phase.control.mode.speed
    : 1;
}

export function useReplayMoment(cursor: WorkspaceReplayCursor): ReplayMoment | null {
  const pointed = cursor.kind === "pointed";
  const date = pointed ? cursor.date : "";
  const today = pointed ? cursor.today : "";
  const secondOfDay = pointed ? cursor.secondOfDay : 0;
  return useMemo(() => (pointed ? { date, today, secondOfDay } : null), [pointed, date, today, secondOfDay]);
}

export function useLadderFills(code: SymbolCode, moment: ReplayMoment | null, account: FillAccount | null, rule: TickRule, speed = 1): LadderFills | null {
  const day = useReplayDayFills(code, moment?.date ?? null, account);
  const secondOfDay = moment?.secondOfDay ?? null;
  const next = useMemo(
    () => (secondOfDay === null ? null : ladderFillsOf(day.fills, day.clock, rule, secondOfDay, speed)),
    [day.fills, day.clock, secondOfDay, rule, speed],
  );
  const held = useRef(next);
  if (!sameLadderFills(held.current, next)) held.current = next;
  return held.current;
}

export function useLadderFillSummary(code: SymbolCode, moment: ReplayMoment | null, account: FillAccount | null): LadderFillSummary | null {
  const day = useReplayDayFills(code, moment?.date ?? null, account);
  const secondOfDay = moment?.secondOfDay ?? null;
  const next = useMemo(
    () => (secondOfDay === null ? null : ladderFillSummaryOf(fillsThrough(day.fills, secondOfDay), day.clock)),
    [day.fills, day.clock, secondOfDay],
  );
  const held = useRef(next);
  if (!sameLadderFillSummary(held.current, next)) held.current = next;
  return held.current;
}
