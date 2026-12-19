import { useState, type PointerEvent } from "react";
import type { MarketOverviewMaHistoryPoint } from "../../api/generated/MarketOverviewMaHistoryPoint";
import { useMarketDerived } from "../../session/marketOverview";
import { CardShell, EmptyNote, Loaded, PartView } from "./CardPart";
import { formatPercent, maSparklinePath, maSparklinePoints, thrustToneOf } from "./derivedFormat";
import { formatCount } from "./marketFormat";

const MA_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-derived)" } as const;
const SPARK_W = 280;
const SPARK_H = 96;

const shortDate = (date: string): string => date.slice(5).replace("-", ".");

function MaSparkline({ history }: { history: readonly MarketOverviewMaHistoryPoint[] }) {
  const [hovered, setHovered] = useState<number | null>(null);
  if (history.length === 0) return <EmptyNote>20거래일 추이 자료가 없습니다</EmptyNote>;
  const points = maSparklinePoints(history, SPARK_W, SPARK_H);
  const path = maSparklinePath(history, SPARK_W, SPARK_H);
  const single = points.length === 1 ? points[0]! : null;
  const first = history[0]!;
  const last = history.at(-1)!;
  const shown = hovered === null ? last : history[hovered]!;
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / Math.max(box.width, 1)));
    setHovered(Math.round(fraction * (history.length - 1)));
  };
  return (
    <div className="mk-ma-spark">
      <div className="mk-ma-spark-head">
        <span>20일선 위 비율 추이 (최근 {history.length}거래일)</span>
        <strong className="mk-num" data-testid="ma-hover">{hovered === null ? "" : `${shortDate(shown.date)} `}{formatPercent(shown.above20Pct)}</strong>
      </div>
      <div className="mk-ma-plot" onPointerMove={onMove} onPointerLeave={() => setHovered(null)} data-testid="ma-pointer">
        <svg className="mk-ma-svg" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} role="img" aria-label={`20일선 위 비율 ${history.length}거래일 추이 최신 ${formatPercent(last.above20Pct)}`} preserveAspectRatio="none">
          <line className="mk-ma-midline" x1={0} x2={SPARK_W} y1={SPARK_H / 2} y2={SPARK_H / 2} vectorEffect="non-scaling-stroke" />
          <path className="mk-ma-path" d={path} vectorEffect="non-scaling-stroke" />
          {single !== null && <circle className="mk-ma-dot" cx={single.x} cy={single.y} r={3} />}
        </svg>
        {hovered !== null && <span className="mk-lines-cursor" style={{ left: `${history.length === 1 ? 50 : (hovered / (history.length - 1)) * 100}%` }} />}
      </div>
      <div className="mk-ma-dates" aria-hidden="true">
        <span>{shortDate(first.date)}</span>
        <span>50% 기준</span>
        <span>{shortDate(last.date)}</span>
      </div>
    </div>
  );
}

export function MaThrustCard({ enabled }: { enabled: boolean }) {
  const query = useMarketDerived("all", { enabled });
  return (
    <CardShell title="이동평균선 위 종목" card="ma-thrust">
      <Loaded query={query} label="이동평균선 위 종목" skeleton={MA_SKELETON}>
        {(card) => (
          <PartView part={card.maThrust} onRetry={() => void query.refetch()}>
            {(thrust) => {
              const gauges = [
                { id: "ma5", label: "5일선 위", pct: thrust.above5Pct },
                { id: "ma20", label: "20일선 위", pct: thrust.above20Pct },
                { id: "ma60", label: "60일선 위", pct: thrust.above60Pct },
                { id: "ma200", label: "200일선 위", pct: thrust.above200Pct },
              ] as const;
              return (
                <div className="mk-ma-wrap">
                  <div className="mk-ma-meta">
                    <span>표본 {formatCount(thrust.totalStocks)}종목</span>
                    {thrust.asOf !== null && <span>기준일 {thrust.asOf}</span>}
                  </div>
                  <ul className="mk-ma-gauges" aria-label="이동평균선 상회 비율">
                    {gauges.map((gauge) => {
                      const tone = thrustToneOf(gauge.pct);
                      return (
                        <li key={gauge.id} className="mk-ma-gauge" data-ma={gauge.id} data-tone={tone}>
                          <div className="mk-ma-gauge-top">
                            <span>{gauge.label}</span>
                            <strong className="mk-num" data-tone={tone}>{formatPercent(gauge.pct)}</strong>
                          </div>
                          <div className="mk-ma-track">
                            <i data-tone={tone} style={{ width: `${Math.min(100, Math.max(0, gauge.pct))}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  <MaSparkline history={thrust.history20d} />
                </div>
              );
            }}
          </PartView>
        )}
      </Loaded>
    </CardShell>
  );
}
