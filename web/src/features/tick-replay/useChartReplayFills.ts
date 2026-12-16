import { type RefObject, useEffect, useMemo, useRef } from "react";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ChartController } from "../../chart/ChartController";
import { FillMarkSource, fillMarksExtension } from "../../chart/fillMarks";
import { fillsThrough } from "../../journal/replayFills";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { kstMidnightUnix } from "../../replay/replayModel";
import { PHONE_SCOPE_KEY } from "../../stores/replay";
import { useOrderAccount } from "../order/useOrderAccount";
import { type FillAccount, useReplayDayFills } from "../replay-fills/useReplayFills";
import { useWindowReplay } from "./scope";
import { useReplayDay } from "./useChartReplayModel";

export function useFillAccount(active: boolean): FillAccount | null {
  const current = useOrderAccount().current;
  const ref = active ? (current?.ref ?? null) : null;
  const broker = current?.broker ?? null;
  return useMemo(() => (ref === null || broker === null ? null : { ref, broker }), [ref, broker]);
}

export function useChartReplayFills(
  ctl: RefObject<ChartController | null>,
  cellId: WindowId,
  symbol: SymbolCode,
  period: Period,
): void {
  const replay = useWindowReplay(cellId, symbol);
  const key = replay?.key ?? null;
  const shown = key !== null && key !== PHONE_SCOPE_KEY && isMinutePeriod(period) && !isIndexCode(symbol);
  const date = useReplayDay(shown ? key : null).date;
  const activeDate = shown ? date : null;
  const account = useFillAccount(activeDate !== null);
  const { fills } = useReplayDayFills(symbol, activeDate, account);
  const phase = replay?.phase ?? null;
  const tickSecond = phase !== null && phase.kind === "tick" ? phase.control.activeSecond : null;
  const passed = tickSecond === null ? fills.length : fillsThrough(fills, tickSecond).length;

  const set = useMemo(() => {
    if (activeDate === null || fills.length === 0) return null;
    return {
      dayStartUnix: kstMidnightUnix(activeDate),
      fills: tickSecond === null ? fills : fillsThrough(fills, tickSecond),
    };
  }, [activeDate, fills, tickSecond === null, passed]);

  const source = useRef<FillMarkSource | null>(null);
  source.current ??= new FillMarkSource();
  const attached = set !== null;

  useEffect(() => {
    source.current?.set(set);
  }, [set]);

  useEffect(() => {
    const marks = source.current;
    if (!attached || marks === null) return;
    return ctl.current?.attach(fillMarksExtension(marks));
  }, [ctl, attached]);
}
