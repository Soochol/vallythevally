import type { Market } from "../../api/generated/Market";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { useMarketTurnover } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { Badge } from "../ui/Badge";
import { CardShell, FeedUnavailable, Loaded, MarketBasisBadge, PartView } from "./CardPart";
import { formatEok } from "./marketFormat";

const TURNOVER_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-turnover)" } as const;

const shortDate = (date: string): string => date.slice(5).replace("-", ".");

export function TurnoverCard({ scope, market, period, enabled }: { scope: MarketOverviewScope; market: Market; period: MarketOverviewPeriod; enabled: boolean }) {
  const on = useOverviewOn("turnover");
  const query = useMarketTurnover(market, period, { enabled: enabled && on });
  return (
    <CardShell
      title="거래대금 추이"
      card="turnover"
      basis={
        <>
          <MarketBasisBadge scope={scope} />
          <Badge>{period}일</Badge>
          {query.data?.basis === "nxtPreMarket" && <Badge>NXT 장전</Badge>}
        </>
      }
      source={query.data?.context.source}
    >
      {!on ? <FeedUnavailable /> : <Loaded query={query} label="거래대금 추이" skeleton={TURNOVER_SKELETON}>
        {(card) => (
          <PartView part={card.days}>
            {(days) => {
              const largest = Math.max(1, ...days.map((day) => day.tradeValueEok));
              const average = days.length === 0 ? 0 : days.reduce((sum, day) => sum + day.tradeValueEok, 0) / days.length;
              const today = days.at(-1)?.date;
              const middle = days[Math.floor((days.length - 1) / 2)];
              return (
                <div className="mk-turnover-chart">
                  <span className="mk-turnover-max">최대 {formatEok(largest)}</span>
                  <div className="mk-turnover-plot">
                    <ol className="mk-turnover" aria-label="일별 거래대금">
                      {days.map((day) => {
                        const isToday = day.date === today;
                        const label = `${day.date} ${formatEok(day.tradeValueEok)}${isToday && card.basis === "nxtPreMarket" ? " (NXT 장전)" : ""}`;
                        return (
                          <li key={day.date} data-date={day.date} data-eok={day.tradeValueEok} data-today={isToday} tabIndex={0} aria-label={label}>
                            <i style={{ height: `${(day.tradeValueEok / largest) * 100}%` }} />
                            <span className="mk-turnover-tip" role="tooltip">{label}</span>
                          </li>
                        );
                      })}
                    </ol>
                    <span className="mk-turnover-average" style={{ bottom: `${(average / largest) * 100}%` }}>
                      <span>{period}일 평균 {formatEok(Math.round(average))}</span>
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
      </Loaded>}
    </CardShell>
  );
}
