import type { Market } from "../../api/generated/Market";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { INDEX_BAR_LIMIT, useMarketCredit, useMarketIndexBars } from "../../session/marketOverview";
import { CardShell, EmptyNote, Loaded } from "./CardPart";
import { FlowPlot } from "./FlowPlot";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { creditChart } from "./cumulativeLines";
import { MARKET_LABEL } from "./derivedFormat";
import { barsOf } from "./indexBars";
import { indexDaysOf, PERIOD_LABEL, turnoverPeriodOf, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { formatEok, signedEok } from "./marketFormat";

const CREDIT_SKELETON = { shape: "chart", minHeight: "var(--mk-flow-chart)" } as const;
const CREDIT_SHOWN = ["credit"] as const;

const shortDate = (date: string): string => date.slice(5).replaceAll("-", ".");

function MarketCredit({ market, period, unit, enabled }: { market: Market; period: MarketOverviewPeriod; unit: FlowUnit; enabled: boolean }) {
  const query = useMarketCredit(market, period, { enabled });
  const bars = useMarketIndexBars(market, "D", { enabled }, indexDaysOf(period, INDEX_BAR_LIMIT.D));
  const days = query.data?.days ?? [];
  const latest = days.at(-1);
  return (
    <>
      <MarketHead market={market}>
        {latest !== undefined && (
          <span className="mk-credit-latest" data-testid="credit-latest">
            <b className="mk-num">{formatEok(latest.balanceEok)}</b> {shortDate(latest.date)} 기준 · {PERIOD_LABEL[period]} <b className="mk-num">{signedEok(latest.balanceEok - days[0]!.balanceEok)}</b>
          </span>
        )}
      </MarketHead>
      <Loaded query={query} label="신용융자 잔고" skeleton={CREDIT_SKELETON}>
        {(card) => {
          const chart = creditChart(card.days, barsOf(bars.data), unit);
          if (chart === null) return <div className="mk-flow-empty"><EmptyNote>이 기간의 신용융자 잔고가 없습니다</EmptyNote></div>;
          return <FlowPlot chart={chart} shown={CREDIT_SHOWN} label={`${MARKET_LABEL[market]} 최근 ${PERIOD_LABEL[card.period]}`} seriesLabel="신용융자 잔고 증감" />;
        }}
      </Loaded>
    </>
  );
}

export function CreditCard({ scope, period, unit, enabled }: { scope: MarketOverviewScope; period: FlowPeriod; unit: FlowUnit; enabled: boolean }) {
  const creditPeriod = turnoverPeriodOf(period);
  return (
    <CardShell title="신용융자 잔고" card="credit">
      <MarketColumns scope={scope}>{(market) => <MarketCredit market={market} period={creditPeriod} unit={unit} enabled={enabled} />}</MarketColumns>
    </CardShell>
  );
}
