import { fetchBarsPage } from "../../api/bars";
import { withReadRetry } from "../../api/retry";
import type { KstDate } from "../../api/generated/KstDate";
import type { WindowId } from "../../layout/kinds";
import { kstIsoDate } from "../../lib/kst";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import { findTargetChartForSimilar } from "./linkedSimilar";

const RECENT_BAR_COUNT = 5;

export async function runRecentFiveSearch(winId: WindowId, preferredCellId?: WindowId): Promise<void> {
  const chart = findTargetChartForSimilar(winId, preferredCellId);
  if (!chart) {
    useSelectionStore.getState().showToast("연동된 차트 창이 없습니다");
    return;
  }
  if (chart.symbol.startsWith("IDX:")) {
    useSelectionStore.getState().showToast("지수는 유사 패턴 기준 종목으로 쓸 수 없어요");
    return;
  }
  try {
    const page = await withReadRetry((s) => fetchBarsPage({ symbol: chart.symbol, venue: "combined", period: "D", limit: 15 }, s));
    const bars = page.bars;
    if (bars.length < RECENT_BAR_COUNT) {
      useSelectionStore.getState().showToast("최근 5봉 일봉 데이터가 부족해요");
      return;
    }
    const startBar = bars[bars.length - RECENT_BAR_COUNT]!;
    const endBar = bars[bars.length - 1]!;
    const start = kstIsoDate(startBar.t) as KstDate;
    const end = kstIsoDate(endBar.t) as KstDate;
    await useSimilarStore.getState().searchByBars(winId, { code: chart.symbol, start, end });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "최근 5봉을 불러오지 못했습니다";
    useSelectionStore.getState().showToast(msg);
  }
}
