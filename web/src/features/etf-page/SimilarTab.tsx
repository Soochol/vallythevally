import { useMemo } from "react";
import { useEtfSimilar } from "../../api/etf";
import type { EtfSimilarFund } from "../../api/generated/EtfSimilarFund";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { Badge } from "../ui/Badge";
import { Failure, Loading, Notice } from "./EtfStates";
import { HelpTip } from "./HelpTip";
import { SortHeader } from "./SortHeader";
import { formatPercent } from "./etfModel";
import type { SimilarUrlState } from "./etfUrlState";
import { type SortAccessors, nextSort, sortRows } from "./tableSort";
import { TableHead } from "../ui/ColHead";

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
  basket: readonly string[];
  state: SimilarUrlState;
  onChange: (next: SimilarUrlState) => void;
  onOpenFund: (code: string) => void;
  onComparePair: (codeA: string, codeB: string) => void;
  onToggleBasket: (code: string) => void;
}

export function SimilarTab({
  code,
  fundName,
  basket,
  state,
  onChange,
  onOpenFund,
  onComparePair,
  onToggleBasket,
}: SimilarTabProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const query = useEtfSimilar(code);
  const baseItems = useMemo(() => (query.data?.items ?? []).slice(0, TOP_SIMILAR_LIMIT), [query.data]);
  const items = useMemo(() => sortRows(baseItems, state.order, SIMILAR_ACCESSORS), [baseItems, state.order]);

  if (query.isPending) return <Loading label="유사 ETF를 불러오는 중입니다" />;
  if (query.isError) return <Failure what="유사 ETF" retry={() => void query.refetch()} />;

  if (items.length === 0) {
    return (
      <Notice title="유사한 ETF가 없습니다">
        공통 보유 종목이 있는 다른 ETF가 없습니다
      </Notice>
    );
  }

  const handleSort = (key: string) => {
    onChange({ order: nextSort(state.order, key) });
  };

  if (!desktop) {
    return (
      <section className="phone-etf-card" aria-label="유사 ETF 목록">
        <div className="phone-etf-sec-row">
          <h3 className="phone-etf-sec-title">
            {fundName}와 구성이 비슷한 ETF · 상위 {items.length}개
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

  return (
    <section className="etf-card etf-card-wide" aria-label="유사 ETF 목록">
      <div className="etf-card-head">
        <h3 className="page-section-title">
          {fundName}와 구성이 비슷한 ETF · 상위 {items.length}개
          <HelpTip
            label="유사 ETF 설명"
            text="두 ETF가 함께 담은 종목마다 더 작은 비중을 합산한 겹침 비율이 높은 순으로 보여 줍니다. 차별화(Active Share)는 100%에서 겹침 비율을 뺀 값입니다."
          />
        </h3>
        <span className="etf-table-hint">행 클릭: 그 ETF의 구성</span>
      </div>
      <div className="etf-table-wrap">
        <table className="etf-table" aria-label="유사 ETF 표">
          <TableHead data-surface="page">
            <tr>
              <SortHeader columnKey="name" label="유사 ETF" sort={state.order} onSort={handleSort} />
              <SortHeader columnKey="style" label="유형" sort={state.order} onSort={handleSort} hide="s" />
              <SortHeader columnKey="overlap" label="겹침 비율" sort={state.order} onSort={handleSort} numeric />
              <SortHeader
                columnKey="activeShare"
                label="차별화(Active Share)"
                sort={state.order}
                onSort={handleSort}
                numeric
              />
              <SortHeader columnKey="common" label="공통 종목" sort={state.order} onSort={handleSort} numeric />
              <th scope="col" className="etf-num">동작</th>
            </tr>
          </TableHead>
          <tbody>
            {items.map((item) => {
              const activeShareBps = Math.max(0, FULL_BPS - item.overlapBps);
              const picked = basket.includes(item.fund.code);
              return (
                <tr key={item.fund.code} data-code={item.fund.code} onClick={() => onOpenFund(item.fund.code)}>
                  <td>
                    <span className="etf-stock-cell">
                      <button type="button" className="etf-row-name" aria-label={`${item.fund.name} 구성 보기`}>
                        {item.fund.name}
                      </button>
                      <span className="etf-row-code">{item.fund.code}</span>
                      <span className="etf-similar-issuer etf-hide-m">{item.fund.issuer}</span>
                    </span>
                  </td>
                  <td className="etf-hide-s">
                    <Badge tone={item.fund.style === "active" ? "accent" : "neutral"}>
                      {item.fund.style === "active" ? "액티브" : "패시브"}
                    </Badge>
                  </td>
                  <td className="etf-num etf-weight-cell">
                    <span
                      className="etf-weight-bar"
                      style={{ "--weight": Math.min(1, item.overlapBps / FULL_BPS) } as React.CSSProperties}
                    />
                    <span className="etf-weight-value">{formatPercent(item.overlapBps)}</span>
                  </td>
                  <td className="etf-num">{formatPercent(activeShareBps)}</td>
                  <td className="etf-num">{item.commonCount}개</td>
                  <td className="etf-num">
                    <span className="etf-row-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-label={`${item.fund.name} 나비 비교`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onComparePair(code, item.fund.code);
                        }}
                      >
                        나비 비교
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-pressed={picked}
                        aria-label={`${item.fund.name} 비교 담기`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleBasket(item.fund.code);
                        }}
                      >
                        {picked ? "✓" : "+"}
                      </button>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
