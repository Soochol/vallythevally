import { useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { fillsThrough } from "../../journal/replayFills";
import type { TickRule } from "../../lib/tick";
import {
  type LadderFills,
  type LadderFillSummary,
  ladderFillsOf,
  ladderFillSummaryOf,
  sameLadderFills,
  sameLadderFillSummary,
} from "./rowFills";
import { type FillAccount, type ReplayMoment, useReplayDayFills } from "./useReplayFills";

export interface LadderFillsWithSummary {
  readonly fills: LadderFills | null;
  readonly summary: LadderFillSummary | null;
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

export function useLadderFillsWithSummary(
  code: SymbolCode,
  ladderMoment: ReplayMoment | null,
  summaryMoment: ReplayMoment | null,
  account: FillAccount | null,
  rule: TickRule,
  speed = 1,
): LadderFillsWithSummary {
  const day = useReplayDayFills(code, summaryMoment?.date ?? ladderMoment?.date ?? null, account);
  const ladderSecond = ladderMoment?.secondOfDay ?? null;
  const summarySecond = summaryMoment?.secondOfDay ?? null;

  const nextFills = useMemo(
    () => (ladderSecond === null ? null : ladderFillsOf(day.fills, day.clock, rule, ladderSecond, speed)),
    [day.fills, day.clock, ladderSecond, rule, speed],
  );
  const heldFills = useRef(nextFills);
  if (!sameLadderFills(heldFills.current, nextFills)) heldFills.current = nextFills;

  const nextSummary = useMemo(
    () => (summarySecond === null ? null : ladderFillSummaryOf(fillsThrough(day.fills, summarySecond), day.clock)),
    [day.fills, day.clock, summarySecond],
  );
  const heldSummary = useRef(nextSummary);
  if (!sameLadderFillSummary(heldSummary.current, nextSummary)) heldSummary.current = nextSummary;

  const fills = heldFills.current;
  const summary = heldSummary.current;
  return useMemo(() => ({ fills, summary }), [fills, summary]);
}
