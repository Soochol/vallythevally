import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { fetchBarsPage } from "../../../api/bars";
import { useElementSize } from "../../heatmap-page/useElementSize";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { dayText } from "./etfText";
import { grownText, START_MANWON, VERSUS_CODE, VERSUS_DAYS, VERSUS_NAME, type VersusPoint, versusPoints } from "./fundVersus";
import { PageBlock } from "./PageBlock";

const PLOT_HEIGHT = 280;
const TOP_ROOM = 24;
const AXIS_ROOM = 46;
const NAME_ROOM = 190;
const NAME_GAP = 12;
const MIN_NAME_DISTANCE = 24;
const TEXT_DROP = 5;
const STALE_MS = 60_000;

function useDailyBars(code: string) {
  return useQuery({
    queryKey: ["etf", "daily-bars", code],
    queryFn: async ({ signal }) => {
      const { bars, current } = await fetchBarsPage({ symbol: code, venue: "krx", period: "D", limit: VERSUS_DAYS }, signal);
      return current === null ? bars : [...bars, current];
    },
    staleTime: STALE_MS,
  });
}

function VersusLines({ points, width }: { points: readonly VersusPoint[]; width: number }) {
  const last = points.at(-1)!;
  const values = points.flatMap(({ fund, versus }) => [fund, versus]);
  const [lowest, highest] = [Math.min(...values), Math.max(...values)];
  const plotWidth = Math.max(0, width - NAME_ROOM);
  const xOf = (index: number) => (index / (points.length - 1)) * plotWidth;
  const yOf = (value: number) => TOP_ROOM + ((highest - value) / (highest - lowest || 1)) * (PLOT_HEIGHT - TOP_ROOM - AXIS_ROOM);
  const line = (key: "fund" | "versus") => points.map((point, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)} ${yOf(point[key]).toFixed(1)}`).join("");
  const [fundY, versusY] = [yOf(last.fund), yOf(last.versus)];
  const spread = Math.max(0, MIN_NAME_DISTANCE - Math.abs(fundY - versusY)) / 2;
  const fundAbove = fundY <= versusY;
  const nameX = plotWidth + NAME_GAP;
  const dated = [0, Math.round((points.length - 1) / 3), Math.round(((points.length - 1) * 2) / 3), points.length - 1];
  return (
    <svg className="eb-versus" role="img" aria-label={`이 ETF ${grownText(last.fund)}, ${VERSUS_NAME} ${grownText(last.versus)}`} width={width} height={PLOT_HEIGHT}>
      <path data-line="start" d={`M0 ${yOf(START_MANWON)}H${plotWidth}`} />
      <path data-line="versus" d={line("versus")} />
      <path data-line="fund" d={line("fund")} />
      <text data-name="fund" x={nameX} y={fundY + (fundAbove ? -spread : spread) + TEXT_DROP}>이 ETF {grownText(last.fund)}</text>
      <text data-name="versus" x={nameX} y={versusY + (fundAbove ? spread : -spread) + TEXT_DROP}>{VERSUS_NAME} {grownText(last.versus)}</text>
      {dated.map((index, order) => <text key={index} x={xOf(index)} y={PLOT_HEIGHT - TEXT_DROP} textAnchor={order === 0 ? "start" : order === dated.length - 1 ? "end" : "middle"}>{dayText(points[index]!.date)}</text>)}
    </svg>
  );
}

export function FundVersus({ code }: { code: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const { w: width } = useElementSize(stage);
  const fund = useDailyBars(code);
  const versus = useDailyBars(VERSUS_CODE);
  const points = useMemo(() => (fund.data === undefined || versus.data === undefined ? null : versusPoints(fund.data, versus.data)), [fund.data, versus.data]);
  const [first] = points ?? [];
  const last = points?.at(-1);
  return (
    <PageBlock
      name="코스피200보다 나았나"
      headline={first === undefined || last === undefined ? null : `${dayText(first.date)}에 ${START_MANWON}만원씩 넣었다면 이 ETF는 ${grownText(last.fund)}, ${VERSUS_NAME}은 ${grownText(last.versus)}이 됐습니다`}
      lead={first === undefined ? undefined : "가격만 견준 값이라 분배금은 빠져 있습니다."}
    >
      <div ref={stage}>
        {points !== null ? (
          points.length === 0 ? <EmptyState title="견줄 만큼 거래한 날이 없습니다" /> : width > 0 && <VersusLines points={points} width={width} />
        ) : fund.isError || versus.isError ? (
          <ErrorState
            message="ETF 가격을 받지 못했습니다"
            retry={() => {
              if (fund.isError) void fund.refetch();
              if (versus.isError) void versus.refetch();
            }}
          />
        ) : (
          <Skeleton label="ETF 가격을 불러오는 중" shape="chart" minHeight={PLOT_HEIGHT} />
        )}
      </div>
    </PageBlock>
  );
}
