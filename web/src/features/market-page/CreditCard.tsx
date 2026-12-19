import { useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import { useMarketCredit } from "../../session/marketOverview";
import { CardShell, EmptyNote, Loaded } from "./CardPart";
import { FlowPlot, type FlowHover } from "./FlowPlot";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { creditChart, valueAt } from "./cumulativeLines";
import { MARKET_LABEL } from "./derivedFormat";
import { PERIOD_LABEL, turnoverPeriodOf, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { formatEok, signedEok } from "./marketFormat";

const CREDIT_SKELETON = { shape: "chart", minHeight: "var(--mk-compact-total)" } as const;
const CREDIT_SHOWN = ["credit"] as const;

const shortDate = (date: string): string => date.slice(5).replaceAll("-", ".");

function MarketCredit({ market, period, unit, enabled }: { market: Market; period: MarketOverviewPeriod; unit: FlowUnit; enabled: boolean }) {
  const query = useMarketCredit(market, period, { enabled });
  const [hover, setHover] = useState<FlowHover | null>(null);
  const days = query.data?.days ?? [];
  const latest = days.at(-1);
  const chart = query.data === undefined ? null : creditChart(query.data.days, unit);
  const hovered = hover === null || chart === null ? null : valueAt(chart, "credit", hover.at);
  return (
    <>
      <MarketHead market={market}>
        {hover !== null && hovered !== null ? (
          <span className="mk-credit-latest mk-hover-text" data-testid="credit-hover">
            {hover.label} · 증감 <b className="mk-num">{signedEok(hovered)}</b>
          </span>
        ) : (
          latest !== undefined && (
            <span className="mk-credit-latest" data-testid="credit-latest">
              <b className="mk-num">{formatEok(latest.balanceEok)}</b> {shortDate(latest.date)} 기준 · {PERIOD_LABEL[period]} <b className="mk-num">{signedEok(latest.balanceEok - days[0]!.balanceEok)}</b>
            </span>
          )
        )}
      </MarketHead>
      <Loaded query={query} label="신용융자 잔고" skeleton={CREDIT_SKELETON}>
        {(card) => {
          const plot = creditChart(card.days, unit);
          if (plot === null) return <div className="mk-flow-empty"><EmptyNote>이 기간의 신용융자 잔고가 없습니다</EmptyNote></div>;
          return <FlowPlot chart={plot} shown={CREDIT_SHOWN} label={`${MARKET_LABEL[market]} 최근 ${PERIOD_LABEL[card.period]}`} seriesLabel="신용융자 잔고 증감" size="compact" hover={hover} onHover={setHover} />;
        }}
      </Loaded>
    </>
  );
}

export function CreditCard({ period, unit, enabled }: { period: FlowPeriod; unit: FlowUnit; enabled: boolean }) {
  const creditPeriod = turnoverPeriodOf(period);
  return (
    <CardShell title="신용융자 잔고" card="credit">
      <MarketColumns>{(market) => <MarketCredit market={market} period={creditPeriod} unit={unit} enabled={enabled} />}</MarketColumns>
    </CardShell>
  );
}
