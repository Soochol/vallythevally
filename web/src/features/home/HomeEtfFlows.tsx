import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { Link, useNavigate } from "react-router";
import { etfFlowsQuery } from "../../api/etf";
import { useAccountStore } from "../../stores/account";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { signedEok } from "../ranking/rankingFormat";
import { buildHomeEtfRows, HOME_ETF_LIMIT } from "./homeModel";
import { useSeen } from "./useSeen";

const FLOW_WINDOW = 5;
const FLOW_FETCH_LIMIT = 20;

export function HomeEtfFlows() {
  const ref = useRef<HTMLElement>(null);
  const { seen } = useSeen(ref);
  const navigate = useNavigate();
  const signedOut = useAccountStore((s) => s.status?.state === "signed_out");
  const query = useQuery({ ...etfFlowsQuery(FLOW_WINDOW, "inflow", "all", "amount", FLOW_FETCH_LIMIT), enabled: seen && !signedOut });
  const rows = useMemo(() => buildHomeEtfRows(query.data?.rows ?? []), [query.data?.rows]);

  const body = (() => {
    if (signedOut) return <EmptyState kind="none" title="로그인하면 ETF 자금 흐름을 볼 수 있습니다" />;
    if (query.isError && query.data === undefined) {
      return <ErrorState message="ETF 자금 흐름을 받지 못했습니다" retry={() => void query.refetch()} />;
    }
    if (query.data === undefined) return <Skeleton label="ETF 자금 흐름을 불러오는 중" shape="row" rows={HOME_ETF_LIMIT} />;
    if (rows.length === 0) return <EmptyState kind="none" title="자금이 들어온 ETF가 없습니다" />;
    return (
      <ol className="home-etf-list">
        {rows.map((row, index) => (
          <li key={row.code}>
            <button
              type="button"
              className="home-etf-row"
              data-home-etf={row.code}
              onClick={() => navigate(`/etf?code=${encodeURIComponent(row.code)}`)}
            >
              <span className="home-rank-no num">{index + 1}</span>
              <span className="home-rank-identity">
                <span className="home-rank-name">{row.name}</span>
                <span className="home-rank-code">{row.issuer ?? row.code}</span>
              </span>
              <span className="home-rank-metric">
                <span className="home-rank-primary num" data-tone="up">
                  {signedEok(row.flowWon)}
                </span>
                {row.streakDays > 1 && <span className="home-rank-sub num">{row.streakDays}일 연속 유입</span>}
              </span>
            </button>
          </li>
        ))}
      </ol>
    );
  })();

  return (
    <section ref={ref} className="home-section" data-home-section="etf" aria-label="ETF 자금 유입">
      <div className="home-section-head">
        <h2 className="home-section-title">ETF 자금 유입</h2>
        <p className="home-section-sub">최근 {FLOW_WINDOW}거래일 동안 돈이 가장 많이 들어온 ETF입니다.</p>
        <Link to="/etf" className="home-more-link">
          ETF 전체 →
        </Link>
      </div>
      <div className="home-card">{body}</div>
    </section>
  );
}
