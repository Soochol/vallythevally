import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useNavigate } from "react-router";
import { etfFlowsQuery } from "../../api/etf";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { signedEok } from "../ranking/rankingFormat";
import { buildHomeEtfRows, formatFlowBasis, HOME_ETF_LIMIT } from "./homeModel";

const FLOW_WINDOW = 5;
const FLOW_FETCH_LIMIT = 20;

export function HomeEtfFlows({ enabled }: { readonly enabled: boolean }) {
  const navigate = useNavigate();
  const query = useQuery({ ...etfFlowsQuery(FLOW_WINDOW, "inflow", "all", "amount", FLOW_FETCH_LIMIT), enabled });
  const rows = useMemo(() => buildHomeEtfRows(query.data?.rows ?? []), [query.data?.rows]);
  const largest = rows[0]?.flowWon ?? 1;

  const body = (() => {
    if (query.isError && query.data === undefined) {
      return <ErrorState message="ETF 자금 흐름을 받지 못했습니다" retry={() => void query.refetch()} />;
    }
    if (query.data === undefined) return <Skeleton label="ETF 자금 흐름을 불러오는 중" shape="row" rows={HOME_ETF_LIMIT} />;
    if (rows.length === 0) return <EmptyState kind="none" title="자금이 들어온 ETF가 없습니다" />;
    return (
      <ol className="home-etfs">
        {rows.map((row) => (
          <li key={row.code}>
            <button type="button" className="home-etf" data-home-etf={row.code} onClick={() => navigate(`/etf?code=${encodeURIComponent(row.code)}`)}>
              <span className="home-row-name">{row.name}</span>
              <span className="home-etf-flow num">{signedEok(row.flowWon)}</span>
              <span className="home-etf-bar" style={{ width: `${(row.flowWon / largest) * 100}%` }} />
            </button>
          </li>
        ))}
      </ol>
    );
  })();

  return (
    <div className="home-list" data-testid="home-etf-flows">
      <h3 className="home-list-title">
        ETF 자금 유입{rows.length > 0 && <small>{formatFlowBasis(query.data?.toDate ?? null, FLOW_WINDOW)}</small>}
      </h3>
      {body}
    </div>
  );
}
