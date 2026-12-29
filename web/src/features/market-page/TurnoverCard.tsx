import { useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import { useMarketTurnover } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { TipDrop } from "../overlay/TipDrop";
import { Badge } from "../ui/Badge";
import { CardShell, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { averageEok, crossesYear, receivedPeriodLabel, turnoverBars, turnoverPeriodOf, type FlowPeriod, type FlowUnit, type TurnoverBar } from "./flowPeriod";
import { formatEok } from "./marketFormat";

const TURNOVER_SKELETON = { shape: "chart", minHeight: "var(--mk-compact-total)" } as const;

const TURNOVER_LIST_LABEL: Record<FlowUnit, string> = { day: "일별 거래대금", week: "주별 하루 평균 거래대금", month: "월별 하루 평균 거래대금" };

const shortDate = (date: string, withYear: boolean): string => (withYear ? date.slice(2) : date.slice(5)).replaceAll("-", ".");

const barLabel = (bar: TurnoverBar): string => {
  const value = formatEok(Math.round(bar.averageEok));
  return bar.from === bar.to ? `${bar.to} ${value}` : `${bar.from} ~ ${bar.to} 하루 평균 ${value}`;
};

function TurnoverBars({ label, bars, largest, preMarketDate }: { label: string; bars: readonly TurnoverBar[]; largest: number; preMarketDate: string | undefined }) {
  const [pointed, setPointed] = useState<{ readonly bar: HTMLElement; readonly text: string } | null>(null);
  const leave = () => setPointed(null);
  return (
    <>
      <ol className="mk-turnover" aria-label={label} onPointerLeave={leave}>
        {bars.map((bar, index) => {
          const text = `${barLabel(bar)}${bar.to === preMarketDate ? " (NXT 장전)" : ""}`;
          return (
            <li
              key={bar.to}
              data-date={bar.to}
              data-eok={Math.round(bar.averageEok)}
              data-today={index === bars.length - 1}
              tabIndex={0}
              aria-label={text}
              onPointerEnter={(event) => setPointed({ bar: event.currentTarget, text })}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) setPointed({ bar: event.currentTarget, text });
              }}
              onBlur={leave}
            >
              <i style={{ height: `${(bar.averageEok / largest) * 100}%` }} />
            </li>
          );
        })}
      </ol>
      {pointed !== null && <TipDrop anchor={() => pointed.bar.getBoundingClientRect()} placement="top-center" role="tooltip" contentKey="turnover" testId="turnover-tip">{pointed.text}</TipDrop>}
    </>
  );
}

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
              const withYear = days.length > 0 && crossesYear(days[0]!.date, days.at(-1)!.date);
              return (
                <div className="mk-turnover-chart">
                  <div className="mk-turnover-strip">
                    <span className="mk-turnover-max">최대 {formatEok(Math.round(largest))}</span>
                    <span className="mk-turnover-legend">
                      <i aria-hidden="true" />
                      <span>{receivedPeriodLabel(card.period, days.length)} 평균 {formatEok(Math.round(average))}</span>
                    </span>
                  </div>
                  <div className="mk-turnover-plot">
                    <TurnoverBars
                      label={TURNOVER_LIST_LABEL[unit]}
                      bars={bars}
                      largest={largest}
                      preMarketDate={card.basis === "nxtPreMarket" ? days.at(-1)?.date : undefined}
                    />
                    <span className="mk-turnover-average" style={{ bottom: `${(average / largest) * 100}%` }} aria-hidden="true" />
                  </div>
                  {days.length > 0 && (
                    <div className="mk-turnover-dates" aria-hidden="true">
                      <span>{shortDate(days[0]!.date, withYear)}</span>
                      <span>{middle === undefined ? "" : shortDate(middle.date, withYear)}</span>
                      <span>{shortDate(days.at(-1)!.date, withYear)}</span>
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

export function TurnoverCard({ period, unit, enabled }: { period: FlowPeriod; unit: FlowUnit; enabled: boolean }) {
  const on = useOverviewOn("turnover");
  const turnoverPeriod = turnoverPeriodOf(period);
  const source = useMarketTurnover("kospi", turnoverPeriod, { enabled: enabled && on }).data?.context.source;
  return (
    <CardShell title="거래대금 추이" card="turnover" source={source}>
      {!on ? (
        <FeedUnavailable />
      ) : (
        <MarketColumns>
          {(market) => <MarketTurnover market={market} period={turnoverPeriod} unit={unit} enabled={enabled} />}
        </MarketColumns>
      )}
    </CardShell>
  );
}
