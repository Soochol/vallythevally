import { useMemo, useState } from "react";
import type { Market } from "../../api/generated/Market";
import { useMarketFlow } from "../../session/marketOverview";
import { signedEok, toneOf } from "../market-page/marketFormat";
import {
  DirectionBar,
  EmptyState,
  ErrorState,
  Segmented,
  type SegmentedOption,
  Skeleton,
} from "../phone-ui";
import { useOverviewOn } from "../status/marketFeed";
import { TableHead } from "../ui/ColHead";
import { buildMarketRecentDays, buildMarketTodayActorBars } from "./investorBrokerModel";

const MARKET_OPTIONS: readonly SegmentedOption<Market>[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

export interface InvestorsSectionProps {
  readonly live: boolean;
}

export function InvestorsSection({ live }: InvestorsSectionProps) {
  const [market, setMarket] = useState<Market>("kospi");
  const flowOn = useOverviewOn("flow");
  const marketFlow = useMarketFlow(market, "5", { enabled: live && flowOn });

  const todayModel = useMemo(
    () => buildMarketTodayActorBars(marketFlow.data),
    [marketFlow.data],
  );
  const recentRows = useMemo(
    () => buildMarketRecentDays(marketFlow.data, 5),
    [marketFlow.data],
  );

  const todayMaxAbs = useMemo(
    () => Math.max(1, ...todayModel.bars.map((item) => Math.abs(item.eok))),
    [todayModel.bars],
  );

  const isPending = flowOn && marketFlow.isPending && todayModel.bars.length === 0;
  const isError = flowOn && marketFlow.isError && todayModel.bars.length === 0;

  return (
    <div className="phone-flow-scroll" data-testid="flow-investors-section">
      <div className="phone-flow-market-switch">
        <Segmented<Market>
          label="투자자 시장 선택"
          size="sm"
          options={MARKET_OPTIONS}
          value={market}
          onChange={setMarket}
        />
      </div>

      <section
        className="phone-flow-card"
        aria-label="투자자별 순매수"
        data-testid="flow-investors-market"
      >
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>투자자별 순매수</span>
            <span className="phone-flow-sub">오늘, 억 원</span>
          </h2>
        </div>

        {!flowOn ? (
          <EmptyState kind="none" title="현재 연결에서는 시장 투자자 집계를 볼 수 없습니다" />
        ) : isPending ? (
          <Skeleton shape="row" rows={5} label="투자자별 순매수를 불러오는 중입니다" />
        ) : isError ? (
          <ErrorState
            message="투자자별 순매수를 불러오지 못했습니다"
            retry={() => void marketFlow.refetch()}
          />
        ) : todayModel.bars.length === 0 ? (
          <EmptyState kind="none" title="투자자별 순매수 자료가 없습니다" />
        ) : (
          <ul className="phone-flow-bar-list">
            {todayModel.bars.map((item) => (
              <li key={item.subject} className="phone-flow-actor-row" data-subject={item.subject}>
                <span className="phone-flow-actor-label">{item.label}</span>
                <DirectionBar
                  value={item.eok}
                  maxAbs={todayMaxAbs}
                  width="100%"
                  label={`${item.label} 순매수 ${signedEok(Math.round(item.eok))}`}
                />
                <span className="phone-flow-bar-val num" data-tone={item.direction}>
                  {signedEok(Math.round(item.eok))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        className="phone-flow-card"
        aria-label="최근 5일 투자자별 순매수"
        data-testid="flow-investors-recent"
      >
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>최근 5일</span>
            <span className="phone-flow-sub">억 원</span>
          </h2>
        </div>

        {!flowOn ? (
          <EmptyState kind="none" title="현재 연결에서는 최근 5일 집계를 볼 수 없습니다" />
        ) : isPending ? (
          <Skeleton shape="row" rows={4} label="최근 5일 순매수를 불러오는 중입니다" />
        ) : isError ? (
          <ErrorState
            message="최근 5일 순매수를 불러오지 못했습니다"
            retry={() => void marketFlow.refetch()}
          />
        ) : recentRows.length === 0 ? (
          <EmptyState kind="none" title="최근 5일 투자자 자료가 없습니다" />
        ) : (
          <table className="phone-flow-recent-table num" aria-label="최근 5일 시장 투자자 순매수">
            <TableHead data-surface="phone">
              <tr>
                <th scope="col" className="text-left">날짜</th>
                <th scope="col" className="text-right">외국인</th>
                <th scope="col" className="text-right">기관</th>
                <th scope="col" className="text-right">개인</th>
              </tr>
            </TableHead>
            <tbody>
              {recentRows.map((row) => (
                <tr key={row.date} data-day={row.date}>
                  <td className="text-left phone-flow-recent-date">{row.dateLabel}</td>
                  <td
                    className="text-right phone-flow-cell-val"
                    data-tone={toneOf(row.foreignEok)}
                  >
                    {signedEok(Math.round(row.foreignEok))}
                  </td>
                  <td
                    className="text-right phone-flow-cell-val"
                    data-tone={toneOf(row.institutionEok)}
                  >
                    {signedEok(Math.round(row.institutionEok))}
                  </td>
                  <td
                    className="text-right phone-flow-cell-val"
                    data-tone={toneOf(row.individualEok)}
                  >
                    {signedEok(Math.round(row.individualEok))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
