import type { Market } from "../../api/generated/Market";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { useMarketTurnover } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { CardShell, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { averageEok, turnoverBars, turnoverPeriodOf, type FlowPeriod, type FlowUnit, type TurnoverBar } from "./flowPeriod";
import { formatEok } from "./marketFormat";
import { marketsOf } from "./marketUrlState";

const TURNOVER_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-turnover)" } as const;

const shortDate = (date: string): string => date.slice(5).replace("-", ".");

const barLabel = (bar: TurnoverBar): string => {
  const value = formatEok(Math.round(bar.averageEok));
  return bar.from === bar.to ? `${bar.to} ${value}` : `${bar.from} ~ ${bar.to} 하루 평균 ${value}`;
};

function MarketTurnover({ market, period, unit, enabled }: { market: Market; period: MarketOverviewPeriod; unit: FlowUnit; enabled: boolean }) {
  const query = useMarketTurnover(market, period, { enabled });
  return (
    <>
      <MarketHead market={market}>{query.data?.basis === "nxtPreMarket" && <Badge>NXT 장전</Badge>}</MarketHead>
      <Loaded query={query} label="거래대금 추이" skeleton={TURNOVER_SKELETON}>
        {(card) => (
          <PartView part={card.days}>
            {(days) => {
              const bars = turnoverBars(days, unit, card.context.phase === "preMarket" || card.context.phase === "regular");
              const largest = Math.max(1, ...bars.map((bar) => bar.averageEok));
              const average = averageEok(days);
              const middle = days[Math.floor((days.length - 1) / 2)];
              return (
                <div className="mk-turnover-chart">
                  <span className="mk-turnover-max">최대 {formatEok(Math.round(largest))}</span>
                  <div className="mk-turnover-plot">
                    <ol className="mk-turnover" aria-label={unit === "day" ? "일별 거래대금" : "주별 하루 평균 거래대금"}>
                      {bars.map((bar, index) => {
                        const latest = index === bars.length - 1;
                        const label = `${barLabel(bar)}${bar.to === days.at(-1)?.date && card.basis === "nxtPreMarket" ? " (NXT 장전)" : ""}`;
                        return (
                          <li key={bar.to} data-date={bar.to} data-eok={Math.round(bar.averageEok)} data-today={latest} tabIndex={0} aria-label={label}>
                            <i style={{ height: `${(bar.averageEok / largest) * 100}%` }} />
                            <span className="mk-turnover-tip" role="tooltip">{label}</span>
                          </li>
                        );
                      })}
                    </ol>
                    <span className="mk-turnover-average" style={{ bottom: `${(average / largest) * 100}%` }}>
                      <span>{card.period}일 평균 {formatEok(Math.round(average))}</span>
                    </span>
                  </div>
                  {days.length > 0 && (
                    <div className="mk-turnover-dates" aria-hidden="true">
                      <span>{shortDate(days[0]!.date)}</span>
                      <span>{middle === undefined ? "" : shortDate(middle.date)}</span>
                      <span>{shortDate(days.at(-1)!.date)}</span>
                    </div>
                  )}
                </div>
              );
            }}
          </PartView>
        )}
      </Loaded>
    </>
  );
}

export function TurnoverCard({ scope, period, unit, enabled }: { scope: MarketOverviewScope; period: FlowPeriod; unit: FlowUnit; enabled: boolean }) {
  const on = useOverviewOn("turnover");
  const turnoverPeriod = turnoverPeriodOf(period);
  const source = useMarketTurnover(marketsOf(scope)[0], turnoverPeriod, { enabled: enabled && on }).data?.context.source;
  return (
    <CardShell title="거래대금 추이" card="turnover" source={source}>
      {!on ? (
        <FeedUnavailable />
      ) : (
        <MarketColumns scope={scope}>
          {(market) => <MarketTurnover market={market} period={turnoverPeriod} unit={unit} enabled={enabled} />}
        </MarketColumns>
      )}
    </CardShell>
  );
}
