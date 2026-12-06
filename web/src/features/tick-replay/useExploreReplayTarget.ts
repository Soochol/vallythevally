import { useCallback } from "react";
import { useBookReplayDays } from "../../api/bookReplay";
import { useSymbolInfo } from "../../api/queries";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { useBookReplayStore } from "../../stores/bookReplay";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useTickReplayStore } from "../../stores/tickReplay";
import { kstDateOf } from "../book-replay/replay";
import { formatShortDay } from "../replay-core/replayModel";
import { useIsPhoneSurface, usePhoneChartSnapshot } from "../surface/surfacePort";
import { secondOfDay } from "../trades/tape";

export interface ExploreReplayTarget {
  readonly symbolName: string | null;
  readonly barSec: number | null;
  readonly dateText: string | null;
  readonly canStartTick: boolean;
  readonly startDisabledReason: string;
  readonly statusNote: string | undefined;
  readonly startTick: () => void;
}

export function useExploreReplayTarget(enabled: boolean): ExploreReplayTarget {
  const hovered = useBookReplayStore((s) => s.hovered);
  const pointed = useBookReplayStore((s) => s.pointed);
  const pointedCellId = useBookReplayStore((s) => s.pointedCellId);
  const activeCell = useSelectionStore((s) => s.activeCell);
  const layout = useLayoutStore((s) => s.layout);
  const phoneChart = usePhoneChartSnapshot();
  const onPhone = useIsPhoneSurface();

  const charts = chartWindows(layout);
  const sourcePoint = enabled
    ? hovered !== null
      ? { cellId: hovered.cellId, symbol: hovered.symbol, bar: hovered.bar }
      : pointed !== null
        ? { cellId: pointedCellId, symbol: pointed.symbol, bar: pointed.bar }
        : null
    : null;

  const targetChart = sourcePoint === null
    ? null
    : phoneChart !== null
      ? phoneChart.symbol === sourcePoint.symbol && isMinutePeriod(phoneChart.period)
        ? { id: phoneChart.cellId, link: null }
        : null
      : onPhone
        ? null
        : charts.find((c) => c.id === sourcePoint.cellId && c.symbol === sourcePoint.symbol && isMinutePeriod(c.period))
          ?? charts.find((c) => c.id === activeCell && c.symbol === sourcePoint.symbol && isMinutePeriod(c.period))
          ?? charts.find((c) => c.symbol === sourcePoint.symbol && isMinutePeriod(c.period))
          ?? null;

  const symbol = sourcePoint?.symbol ?? null;
  const stockSymbol = symbol !== null && !isIndexCode(symbol) ? symbol : null;
  const symbolInfo = useSymbolInfo(enabled ? (symbol ?? "") : "").data;
  const daysQuery = useBookReplayDays(stockSymbol ?? "", enabled && stockSymbol !== null);

  const targetDate = sourcePoint !== null ? kstDateOf(sourcePoint.bar.start) : null;
  const hasCollectedDay = targetDate !== null && (daysQuery.data?.days.includes(targetDate) ?? false);
  const canStartTick = targetChart !== null && stockSymbol !== null && targetDate !== null && hasCollectedDay;
  const startDisabledReason = sourcePoint === null
    ? "분봉 차트의 봉을 먼저 가리키세요"
    : targetChart === null || stockSymbol === null
      ? "분봉 종목 차트에서만 틱 재생할 수 있습니다"
      : daysQuery.isPending
        ? "수집 여부 확인 중"
        : "수집 데이터 없음";

  const startTick = useCallback(() => {
    if (!canStartTick || sourcePoint === null || targetChart === null || targetDate === null) return;
    useTickReplayStore.getState().start({
      cellId: targetChart.id,
      symbol: sourcePoint.symbol,
      link: targetChart.link,
      date: targetDate,
      start: { kind: "atSec", sec: secondOfDay(sourcePoint.bar.start) },
      autoPlay: true,
    });
  }, [canStartTick, sourcePoint, targetChart, targetDate]);

  const symbolName = symbol !== null ? (symbolInfo?.name ?? symbol) : null;
  const barSec = sourcePoint !== null ? secondOfDay(sourcePoint.bar.start) : null;
  const dateText = targetDate !== null ? formatShortDay(targetDate) : null;
  const statusNote = sourcePoint !== null && targetChart !== null && stockSymbol !== null && !daysQuery.isPending && !hasCollectedDay
    ? "수집 없음"
    : undefined;

  return {
    symbolName,
    barSec,
    dateText,
    canStartTick,
    startDisabledReason,
    statusNote,
    startTick,
  };
}
