import { useEffect, useMemo, useRef } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { formatPrice } from "../../lib/format";
import { useThemeMode } from "../../persist/useThemeMode";
import { useMarketIndex, useMarketIndexBars } from "../../session/marketOverview";
import { useElementSize } from "../heatmap-page/useElementSize";
import { formatLevel, signedRate, toneOf } from "../market-page/marketFormat";
import { MarketSection } from "../market-page/MarketSection";
import { sectionOf } from "../market-page/marketSections";
import { useOverviewOn } from "../status/marketFeed";
import { Skeleton } from "../overlay/State";
import { rateCell } from "../ranking/rankingFormat";
import { groupBars, latestDayBars } from "./candles";
import { paintCandles } from "./candlePainter";
import { estimatedAmountWon, formatAmountWon } from "./homeStocks";
import { HomeStockRow } from "./HomeStockRow";
import { useSeen } from "./useSeen";

const SECTION = sectionOf("workspace");
const CANDLE_MINUTES = 3;
const WATCH_LIMIT = 8;

export function HomeWorkspacePreview({
  rows,
  onPickRow,
}: {
  readonly rows: readonly RankingRow[];
  readonly onPickRow: (row: RankingRow, trigger: HTMLElement) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { seen } = useSeen(ref);
  const theme = useThemeMode();
  const indexOn = useOverviewOn("index");
  const index = useMarketIndex("kospi", { enabled: indexOn }).data?.index;
  const kospi = index?.status === "ok" ? index.value : null;
  const query = useMarketIndexBars("kospi", "1m", { enabled: seen });
  const size = useElementSize(canvas, query.data !== undefined);
  const candles = useMemo(() => groupBars(latestDayBars(query.data?.bars ?? []), CANDLE_MINUTES), [query.data?.bars]);

  useEffect(() => {
    if (canvas.current !== null && size.w > 0 && size.h > 0) paintCandles(canvas.current, candles, size.w, size.h);
  }, [candles, size.w, size.h, theme]);

  if (query.isError || (query.data !== undefined && candles.length === 0)) return null;

  return (
    <MarketSection section={SECTION} sectionRef={ref} notice="차트, 호가, 관심종목, 조건검색을 한 화면에 놓고 씁니다.">
      <div className="home-preview">
        <div className="home-preview-chart">
          <p className="home-preview-quote">
            <b>코스피</b>
            <span className="num">{kospi === null ? "—" : formatLevel(kospi.level)}</span>
            {kospi !== null && (
              <span className="num" data-tone={toneOf(kospi.changeRate)}>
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
          <h3 className="home-list-title">거래대금 상위</h3>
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
                    onPick={(trigger) => onPickRow(row, trigger)}
                  />
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </MarketSection>
  );
}
