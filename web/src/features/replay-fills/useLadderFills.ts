import { useMemo, useRef } from "react";
import type { Broker } from "../../api/generated/Broker";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { fillsThrough } from "../../journal/replayFills";
import type { TickRule } from "../../lib/tick";
import { type LadderFills, ladderFillsOf, sameLadderFills } from "./rowFills";
import { type FillAccount, type ReplayMoment, useReplayDayFills } from "./useReplayFills";

export function useFillAccount(current: { readonly ref: string | null; readonly broker: Broker } | null): FillAccount | null {
  const ref = current?.ref ?? null;
  const broker = current?.broker ?? null;
  return useMemo(() => (ref === null || broker === null ? null : { ref, broker }), [ref, broker]);
}

export function useReplayMoment(cursor: WorkspaceReplayCursor): ReplayMoment | null {
  const pointed = cursor.kind === "pointed";
  const date = pointed ? cursor.date : "";
  const today = pointed ? cursor.today : "";
  const secondOfDay = pointed ? cursor.secondOfDay : 0;
  return useMemo(() => (pointed ? { date, today, secondOfDay } : null), [pointed, date, today, secondOfDay]);
}

export function useLadderFills(code: SymbolCode, moment: ReplayMoment | null, account: FillAccount | null, rule: TickRule): LadderFills | null {
  const day = useReplayDayFills(code, moment?.date ?? null, account);
  const secondOfDay = moment?.secondOfDay ?? null;
  const next = useMemo(
    () => (secondOfDay === null ? null : ladderFillsOf(fillsThrough(day.fills, secondOfDay), day.clock, rule)),
    [day.fills, day.clock, secondOfDay, rule],
  );
  const held = useRef(next);
  if (!sameLadderFills(held.current, next)) held.current = next;
  return held.current;
}
