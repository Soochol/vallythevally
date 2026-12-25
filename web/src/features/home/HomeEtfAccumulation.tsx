import { useQuery } from "@tanstack/react-query";
import { etfAccumulationQuery } from "../../api/etf";
import type { SymbolTarget } from "../../stores/layout";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { buildHomeEtfPickRows, formatFlowBasis, HOME_ETF_LIMIT } from "./homeModel";
import { HomeStockRow } from "./HomeStockRow";

const ACCUMULATION_WINDOW = 5;

export function HomeEtfAccumulation({ enabled, onPick }: { readonly enabled: boolean; readonly onPick: (target: SymbolTarget) => void }) {
  const query = useQuery({ ...etfAccumulationQuery(ACCUMULATION_WINDOW, "active"), enabled });
  const rows = buildHomeEtfPickRows(query.data?.rows ?? []);

  const body = (() => {
    if (query.isError && query.data === undefined) {
      return <ErrorState message="ETF가 담은 종목을 받지 못했습니다" retry={() => void query.refetch()} />;
    }
    if (query.data === undefined) return <Skeleton label="ETF가 담은 종목을 불러오는 중" shape="row" rows={HOME_ETF_LIMIT} />;
    if (rows.length === 0) return <EmptyState kind="none" title="여러 ETF가 함께 담은 종목이 없습니다" />;
    return (
      <ol className="home-rows">
        {rows.map((row) => (
          <li key={row.code}>
            <HomeStockRow code={row.code} name={row.name} detail={row.funds} value={`ETF ${row.etfCount}개`} onPick={() => onPick({ code: row.code, name: row.name })} />
          </li>
        ))}
      </ol>
    );
  })();

  return (
    <div className="home-list" data-testid="home-etf-accumulation">
      <h3 className="home-list-title">
        ETF들이 함께 담은 종목{rows.length > 0 && <small>{formatFlowBasis(query.data?.toDate ?? null, ACCUMULATION_WINDOW)}</small>}
      </h3>
      {body}
    </div>
  );
}
