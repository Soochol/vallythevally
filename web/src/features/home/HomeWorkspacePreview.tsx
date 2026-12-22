import { useEffect, useMemo, useRef } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { formatPrice } from "../../lib/format";
import { useThemeMode } from "../../persist/useThemeMode";
import { useMarketIndexBars } from "../../session/marketOverview";
import { useElementSize } from "../heatmap-page/useElementSize";
import { formatLevel, signedRate } from "../market-page/marketFormat";
import { Skeleton } from "../overlay/State";
import { rateCell } from "../ranking/rankingFormat";
import { groupBars, latestDayBars } from "./candles";
import { paintCandles } from "./candlePainter";
import type { HomeIndexFigure } from "./homeModel";
import { HomeSectionHead } from "./HomeSectionHead";
import { estimatedAmountWon, formatAmountWon } from "./homeStocks";
import { HomeStockRow } from "./HomeStockRow";
import { useSeen } from "./useSeen";

const CANDLE_MINUTES = 3;
const WATCH_LIMIT = 8;

export function HomeWorkspacePreview({
  connected,
  kospi,
  rows,
  onPickRow,
}: {
  readonly connected: boolean;
  readonly kospi: HomeIndexFigure;
  readonly rows: readonly RankingRow[];
  readonly onPickRow: (row: RankingRow) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { seen } = useSeen(ref);
  const theme = useThemeMode();
  const query = useMarketIndexBars("kospi", "1m", { enabled: connected && seen });
  const size = useElementSize(canvas, query.data !== undefined);
  const candles = useMemo(() => groupBars(latestDayBars(query.data?.bars ?? []), CANDLE_MINUTES), [query.data?.bars]);

  useEffect(() => {
    if (canvas.current !== null && size.w > 0 && size.h > 0) paintCandles(canvas.current, candles, size.w, size.h);
  }, [candles, size.w, size.h, theme]);

  if (!connected || query.isError || (query.data !== undefined && candles.length === 0)) return null;

  return (
    <section ref={ref} className="home-section" data-home-section="workspace" aria-label="차트 작업 화면">
      <HomeSectionHead title="보던 시세에서 바로 차트로" sub="차트, 호가, 관심종목, 스크리너를 한 화면에 놓고 씁니다." />
      <div className="home-preview">
        <div className="home-preview-chart">
          <p className="home-preview-quote">
            <b>코스피</b>
            <span className="num">{kospi.level === null ? "—" : formatLevel(kospi.level)}</span>
            {kospi.changeRate !== null && (
              <span className="num" data-tone={kospi.direction}>
                {signedRate(kospi.changeRate)}
              </span>
            )}
            <small>{CANDLE_MINUTES}분</small>
          </p>
          {query.data === undefined ? (
            <Skeleton label="차트를 불러오는 중" shape="chart" />
          ) : (
            <canvas ref={canvas} role="img" aria-label="코스피 3분 캔들 차트" />
          )}
        </div>
        <div className="home-preview-watch">
          <h3 className="home-list-title">관심종목</h3>
          <ol className="home-rows">
            {rows.slice(0, WATCH_LIMIT).map((row) => {
              const rate = rateCell(row.changeRate);
              return (
                <li key={row.code}>
                  <HomeStockRow
                    code={row.code}
                    name={row.name}
                    detail={formatAmountWon(estimatedAmountWon(row))}
                    value={
                      <>
                        {row.price === null ? "—" : formatPrice(row.price, false)}
                        <small data-tone={rate.tone}>{rate.text}</small>
                      </>
                    }
                    onPick={() => onPickRow(row)}
                  />
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}
