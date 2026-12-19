import { useState, type ReactNode } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { INDEX_BAR_LIMIT, useMarketFlow, useMarketIndexBars, useMarketIntraday } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { Chip } from "../ui/Chip";
import { Segmented } from "../ui/Segmented";
import { CardError, CardShell, EmptyNote, FeedUnavailable, Loaded, PartView, SnapshotBadge } from "./CardPart";
import { FlowPlot, LineSwatch, type LevelBase } from "./FlowPlot";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { intradayChart, lastValue, LINE_LABEL, periodChart, presentKeys, type FlowChart, type LineKey } from "./cumulativeLines";
import { formatSnapshotDayLabel, MARKET_LABEL } from "./derivedFormat";
import { barsOf } from "./indexBars";
import { canUseUnit, FLOW_PERIODS, FLOW_UNIT_LABEL, FLOW_UNITS, indexDaysOf, PERIOD_LABEL, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { signedEok } from "./marketFormat";
import { marketsOf } from "./marketUrlState";

const HIDDEN_AT_FIRST: readonly LineKey[] = ["program"];
const FLOW_SKELETON = { shape: "chart", minHeight: "var(--mk-flow-chart)" } as const;
const PERIOD_OPTIONS = FLOW_PERIODS.map((period) => ({ value: period, label: PERIOD_LABEL[period] }));

export interface LineToggle {
  hidden: ReadonlySet<LineKey>;
  onToggle: (key: LineKey) => void;
}

export function useLineToggle(): LineToggle {
  const [hidden, setHidden] = useState<ReadonlySet<LineKey>>(() => new Set(HIDDEN_AT_FIRST));
  const onToggle = (key: LineKey) =>
    setHidden((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return { hidden, onToggle };
}

function LineLegend({ chart, hidden, onToggle }: { chart: FlowChart } & LineToggle) {
  return (
    <ul className="mk-legend" aria-label="누적선 범례">
      {presentKeys(chart).map((key) => (
        <li key={key} data-line={key}>
          <Chip size="xs" aria-label={LINE_LABEL[key]} pressed={!hidden.has(key)} onPressedChange={() => onToggle(key)}>
            <LineSwatch line={key} />
            {LINE_LABEL[key]} <b className="mk-num">{signedEok(Math.round(lastValue(chart, key) ?? 0))}</b>
          </Chip>
        </li>
      ))}
    </ul>
  );
}

function FlowChartView({ chart, label, emptyNote, levelsFailed, levelBase, hidden, onToggle, children }: { chart: FlowChart | null; label: string; emptyNote: string; levelsFailed: boolean; levelBase?: LevelBase; children?: ReactNode } & LineToggle) {
  if (chart === null) return <div className="mk-flow-empty"><EmptyNote>{emptyNote}</EmptyNote></div>;
  return (
    <>
      <FlowPlot chart={chart} shown={presentKeys(chart).filter((key) => !hidden.has(key))} label={label} levelBase={levelBase} />
      <LineLegend chart={chart} hidden={hidden} onToggle={onToggle} />
      {levelsFailed && <p className="mk-hint">지수 선을 받지 못했습니다</p>}
      {children}
    </>
  );
}

function intradayChartLabel(market: Market, snapshotDay: KstDate | undefined): string {
  return snapshotDay === undefined ? `${MARKET_LABEL[market]} 오늘` : `${MARKET_LABEL[market]} ${formatSnapshotDayLabel(snapshotDay)}`;
}

export function TodayFlowLines({ market, enabled, levelBase, ...toggle }: { market: Market; enabled: boolean; levelBase?: LevelBase } & LineToggle) {
  const query = useMarketIntraday(market, { enabled });
  const bars = useMarketIndexBars(market, "1m", { enabled });
  return (
    <Loaded query={query} label="장중 누적선" skeleton={FLOW_SKELETON}>
      {(flow) => (
        <FlowChartView
          chart={intradayChart(flow.day, flow.points, barsOf(bars.data))}
          label={intradayChartLabel(market, flow.snapshotDay)}
          emptyNote={flow.context.phase === "preMarket" ? "투자자·프로그램 장중 누적선은 09:00 개시 후 집계합니다" : "오늘 쌓인 장중 표본이 없습니다"}
          levelsFailed={bars.isError && bars.data === undefined}
          levelBase={levelBase}
          {...toggle}
        />
      )}
    </Loaded>
  );
}

function TodayFlow({ market, enabled, ...toggle }: { market: Market; enabled: boolean } & LineToggle) {
  const snapshotDay = useMarketIntraday(market, { enabled }).data?.snapshotDay;
  return (
    <>
      <MarketHead market={market}>
        <SnapshotBadge day={snapshotDay} />
      </MarketHead>
      <TodayFlowLines market={market} enabled={enabled} {...toggle} />
    </>
  );
}

function PeriodFlow({ market, period, unit, enabled, ...toggle }: { market: Market; period: MarketOverviewPeriod; unit: FlowUnit; enabled: boolean } & LineToggle) {
  const query = useMarketFlow(market, period, { enabled });
  const bars = useMarketIndexBars(market, "D", { enabled }, indexDaysOf(period, INDEX_BAR_LIMIT.D));
  return (
    <>
      <MarketHead market={market} />
      <Loaded query={query} label="기간 누적선" skeleton={FLOW_SKELETON}>
        {(card) => (
          <PartView part={card.investors} onRetry={() => void query.refetch()}>
            {(investors) => (
              <FlowChartView
                chart={periodChart(investors, card.program.status === "ok" ? card.program.value : null, barsOf(bars.data), unit)}
                label={`${MARKET_LABEL[market]} 최근 ${PERIOD_LABEL[card.period]}`}
                emptyNote="이 기간의 수급 자료가 없습니다"
                levelsFailed={bars.isError && bars.data === undefined}
                {...toggle}
              >
                {card.program.status === "failed" && <CardError message={card.program.error.message} code={card.program.error.code} />}
              </FlowChartView>
            )}
          </PartView>
        )}
      </Loaded>
    </>
  );
}

export interface FlowPicker {
  onPeriodChange: (next: FlowPeriod) => void;
  onUnitChange: (next: FlowUnit) => void;
}

export function FlowCard({
  scope,
  period,
  unit,
  picker,
  enabled,
}: {
  scope: MarketOverviewScope;
  period: FlowPeriod;
  unit: FlowUnit;
  picker?: FlowPicker;
  enabled: boolean;
}) {
  const periodOn = useOverviewOn("flow");
  const intradayOn = useOverviewOn("intradayFlow");
  const on = period === "today" ? intradayOn : periodOn;
  const [firstMarket] = marketsOf(scope);
  const intradaySource = useMarketIntraday(firstMarket, { enabled: enabled && on && period === "today" }).data?.context.source;
  const periodSource = useMarketFlow(firstMarket, period === "today" ? "20" : period, { enabled: enabled && on && period !== "today" }).data?.context.source;
  const { hidden, onToggle } = useLineToggle();

  return (
    <CardShell
      title="누적 순매수"
      card="flow"
      source={period === "today" ? intradaySource : periodSource}
      controls={
        picker && (
          <>
            <Segmented label="기간" mode="pressed" size="sm" value={period} options={PERIOD_OPTIONS} onChange={picker.onPeriodChange} />
            {period !== "today" && (
              <Segmented
                label="단위"
                mode="pressed"
                size="sm"
                value={unit}
                options={FLOW_UNITS.map((value) => ({ value, label: FLOW_UNIT_LABEL[value], disabled: !canUseUnit(period, value) }))}
                onChange={picker.onUnitChange}
              />
            )}
          </>
        )
      }
    >
      {!on ? (
        <FeedUnavailable />
      ) : (
        <MarketColumns scope={scope}>
          {(market) =>
            period === "today" ? (
              <TodayFlow market={market} enabled={enabled} hidden={hidden} onToggle={onToggle} />
            ) : (
              <PeriodFlow market={market} period={period} unit={unit} enabled={enabled} hidden={hidden} onToggle={onToggle} />
            )
          }
        </MarketColumns>
      )}
    </CardShell>
  );
}
