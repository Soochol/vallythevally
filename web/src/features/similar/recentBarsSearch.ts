import { fetchBarsPage } from "../../api/bars";
import { withReadRetry } from "../../api/retry";
import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { isIndexCode } from "../../lib/symbol";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import { findTargetChartForSimilar } from "./linkedSimilar";
import { MAX_SELECT_BARS } from "./rangeSelect";

export const DEFAULT_RECENT_BARS = 5;
export const RECENT_BAR_COUNTS = [3, DEFAULT_RECENT_BARS, 10, MAX_SELECT_BARS] as const;

export async function fetchRecentDailyBars(symbol: SymbolCode, signal?: AbortSignal): Promise<readonly Bar[]> {
  const page = await withReadRetry((s) => fetchBarsPage({ symbol, venue: "combined", period: "D", limit: MAX_SELECT_BARS }, s), signal);
  return page.bars;
}

export async function runRecentBarsSearch(winId: WindowId, count: number = DEFAULT_RECENT_BARS, preferredCellId?: WindowId): Promise<void> {
  const chart = findTargetChartForSimilar(winId, preferredCellId);
  if (!chart) {
    useSelectionStore.getState().showToast("연동된 차트 창이 없습니다");
    return;
  }
  if (isIndexCode(chart.symbol)) {
    useSelectionStore.getState().showToast("지수는 유사 패턴 기준 종목으로 쓸 수 없어요");
    return;
  }
  try {
    const bars = await fetchRecentDailyBars(chart.symbol);
    if (bars.length < count) {
      useSelectionStore.getState().showToast(`최근 ${count}봉 일봉 데이터가 부족해요`);
      return;
    }
    const start = kstIsoDate(bars[bars.length - count]!.t) as KstDate;
    const end = kstIsoDate(bars[bars.length - 1]!.t) as KstDate;
    await useSimilarStore.getState().searchByBars(winId, { code: chart.symbol, start, end, barCount: count });
  } catch (err) {
    const msg = err instanceof Error ? err.message : `최근 ${count}봉을 불러오지 못했습니다`;
    useSelectionStore.getState().showToast(msg);
  }
}
