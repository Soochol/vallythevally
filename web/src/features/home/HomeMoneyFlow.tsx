import { signedEok } from "../market-page/marketFormat";
import { DirectionBar } from "../phone-ui/DirectionBar";
import { HomeSectorMapCard } from "./HomeSectorMapCard";
import type { HomeInvestorSummary } from "./homeModel";

export function HomeMoneyFlow({
  marketLabel,
  summary,
  connected,
  flowOn,
}: {
  readonly marketLabel: string;
  readonly summary: HomeInvestorSummary;
  readonly connected: boolean;
  readonly flowOn: boolean;
}) {
  return (
    <section className="home-section" data-home-section="flow" aria-label="오늘의 돈 흐름">
      <div className="home-section-head">
        <h2 className="home-section-title">오늘의 돈 흐름</h2>
        <p className="home-section-sub">누가 사고 팔았는지, 돈이 어느 업종으로 갔는지 봅니다.</p>
      </div>
      <div className="home-flow-grid">
        <div className="home-card home-investor-block" aria-label="투자자 순매수">
          <div className="home-investor-top">
            <h3 className="home-investor-title">{marketLabel} 투자자 순매수</h3>
            <span className="home-investor-unit">억원 · 당일</span>
          </div>
          {!connected || !flowOn ? (
            <div className="home-investor-empty">
              {!connected ? "시세 연결 후 표시됩니다" : "지금 연결에서는 수급을 볼 수 없습니다"}
            </div>
          ) : (
            <ul className="home-investor-list">
              {summary.rows.map((row) => (
                <li key={row.subject} className="home-investor-row" data-investor={row.subject}>
                  <span className="home-investor-name">
                    <span className="home-inv-dot" data-subject={row.subject} aria-hidden="true" />
                    {row.label}
                  </span>
                  <DirectionBar
                    value={row.valueEok ?? 0}
                    maxAbs={summary.maxAbs > 0 ? summary.maxAbs : 1}
                    width="100%"
                  />
                  <span className="home-investor-val num" data-tone={row.direction}>
                    {row.valueEok === null ? "—" : signedEok(row.valueEok)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <HomeSectorMapCard />
      </div>
    </section>
  );
}
