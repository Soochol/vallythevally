import { useMemo } from "react";
import { useEtfSimilar } from "../../api/etf";
import type { EtfSimilarFund } from "../../api/generated/EtfSimilarFund";
import { Failure, Loading, Notice } from "./EtfStates";
import { formatPercent } from "./etfModel";
import type { SimilarUrlState } from "./etfUrlState";
import { type SortAccessors, sortRows } from "./tableSort";
import { partner } from "../../lib/josa";

const TOP_SIMILAR_LIMIT = 6;
const FULL_BPS = 10_000;

const SIMILAR_ACCESSORS: SortAccessors<EtfSimilarFund> = {
  name: (item) => item.fund.name,
  style: (item) => item.fund.style,
  overlap: (item) => item.overlapBps,
  activeShare: (item) => Math.max(0, FULL_BPS - item.overlapBps),
  common: (item) => item.commonCount,
};

interface SimilarTabProps {
  code: string;
  fundName: string;
  state: SimilarUrlState;
  onOpenFund: (code: string) => void;
}

export function SimilarTab({
  code,
  fundName,
  state,
  onOpenFund,
}: SimilarTabProps) {
  const query = useEtfSimilar(code);
  const baseItems = useMemo(() => (query.data?.items ?? []).slice(0, TOP_SIMILAR_LIMIT), [query.data]);
  const items = useMemo(() => sortRows(baseItems, state.order, SIMILAR_ACCESSORS), [baseItems, state.order]);

  if (query.isPending) return <Loading label="유사 ETF를 불러오는 중입니다" />;
  if (query.isLoadingError) return <Failure what="유사 ETF" retry={() => void query.refetch()} />;

  if (items.length === 0) {
    return (
      <Notice title="유사한 ETF가 없습니다">
        공통 보유 종목이 있는 다른 ETF가 없습니다
      </Notice>
    );
  }

  return (
    <section className="phone-etf-card" aria-label="유사 ETF 목록">
      <div className="phone-etf-sec-row">
        <h3 className="phone-etf-sec-title">
          {partner(fundName)} 구성이 비슷한 ETF · 상위 {items.length}개
        </h3>
      </div>
      <ul className="phone-etf-list" aria-label="유사 ETF 목록">
        {items.map((item) => {
          const activeShareBps = Math.max(0, FULL_BPS - item.overlapBps);
          return (
            <li key={item.fund.code}>
              <button
                type="button"
                className="phone-etf-row-btn"
                data-code={item.fund.code}
                aria-label={`${item.fund.name} 구성 보기`}
                onClick={() => onOpenFund(item.fund.code)}
              >
                <span className="phone-etf-row-main">
                  <span className="phone-etf-row-title">{item.fund.name}</span>
                  <span className="phone-etf-row-sub">
                    <span>{item.fund.code}</span>
                    <span>{item.fund.issuer}</span>
                    <span>공통 {item.commonCount}개</span>
                  </span>
                </span>
                <span className="phone-etf-row-side">
                  <span className="phone-etf-row-val">겹침 {formatPercent(item.overlapBps)}</span>
                  <span className="phone-etf-row-note">차별화 {formatPercent(activeShareBps)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
