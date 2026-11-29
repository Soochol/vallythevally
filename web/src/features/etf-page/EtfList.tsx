import { useState } from "react";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import { Select } from "../menu/Select";
import { EmptyState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { Field } from "../ui/Field";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import {
  SORT_CHOICES,
  type FundFilter,
  type FundSort,
  type RailMetric,
  filterFunds,
  issuersOf,
  railMetricOf,
  sortFunds,
} from "./etfModel";
import { DEFAULT_LIST_STATE, type ListUrlState } from "./etfUrlState";

const STYLE_CHOICES: readonly SegmentedOption<FundFilter["style"]>[] = [
  { value: "all", label: "전체" },
  { value: "active", label: "액티브" },
  { value: "passive", label: "패시브" },
];

const ALL_ISSUERS = "";

interface EtfListProps {
  id: string;
  funds: readonly EtfFundSummary[] | null;
  selected: string | null;
  state: ListUrlState;
  onChange: (next: ListUrlState) => void;
  onSelect: (code: string) => void;
  basket: readonly string[];
  onToggleBasket: (code: string) => void;
}

function RailMetricCell({ metric }: { metric: RailMetric }) {
  if (metric.kind === "flow") {
    return (
      <span className="etf-fund-metric" data-direction={metric.direction} aria-label={metric.ariaLabel}>
        {metric.text}
      </span>
    );
  }
  if (metric.kind === "activity") {
    return (
      <span className="etf-fund-metric etf-fund-activity" aria-label={metric.ariaLabel}>
        {metric.buys > 0 && <span className="etf-act-up">▲{metric.buys}</span>}
        {metric.sells > 0 && <span className="etf-act-down">▼{metric.sells}</span>}
        {metric.buys === 0 && metric.sells === 0 && <span className="etf-muted">-</span>}
      </span>
    );
  }
  return (
    <span className="etf-fund-metric" aria-label={metric.kind === "top5" ? metric.ariaLabel : undefined}>
      {metric.text}
    </span>
  );
}

export function EtfList({
  id,
  funds,
  selected,
  state,
  onChange,
  onSelect,
  basket,
  onToggleBasket,
}: EtfListProps) {
  const { filter, sort } = state;
  const [queryInput, setQueryInput] = useState(filter.query);
  const [prevQuery, setPrevQuery] = useState(filter.query);
  if (filter.query !== prevQuery) {
    setPrevQuery(filter.query);
    setQueryInput(filter.query);
  }
  const activeFilter: FundFilter = { ...filter, query: queryInput };
  const shown = funds === null ? [] : sortFunds(filterFunds(funds, activeFilter), sort);
  const issuerChoices = [
    { value: ALL_ISSUERS, label: "운용사 전체" },
    ...(funds === null ? [] : issuersOf(funds)).map((issuer) => ({ value: issuer, label: issuer })),
  ];
  const hasFilter =
    queryInput.trim() !== "" || filter.style !== "all" || filter.issuer !== null || sort !== "name";

  return (
    <aside id={id} className="etf-rail" aria-label="ETF 목록">
      <div className="etf-rail-top">
        <Field
          type="search"
          label="검색"
          aria-label="ETF 이름·코드 검색"
          className="etf-search"
          placeholder="이름·코드 검색"
          value={queryInput}
          onChange={(event) => {
            const nextQuery = event.target.value;
            setQueryInput(nextQuery);
            onChange({ ...state, filter: { ...filter, query: nextQuery } });
          }}
        />
        <Segmented
          label="운용 방식"
          mode="pressed"
          size="sm"
          className="etf-seg"
          options={STYLE_CHOICES}
          value={filter.style}
          onChange={(style) => onChange({ ...state, filter: { ...activeFilter, style } })}
        />
        <div className="etf-selects">
          <Select
            label="운용사"
            className="etf-select"
            value={filter.issuer ?? ALL_ISSUERS}
            options={issuerChoices}
            onChange={(value) =>
              onChange({ ...state, filter: { ...activeFilter, issuer: value === ALL_ISSUERS ? null : value } })
            }
          />
          <Select
            label="정렬"
            className="etf-select"
            value={sort}
            options={SORT_CHOICES}
            onChange={(nextSort: FundSort) => onChange({ ...state, sort: nextSort })}
          />
        </div>
      </div>
      {funds === null ? (
        <div className="etf-list-loading">
          <Skeleton label="ETF 목록을 불러오는 중입니다" rows={8} />
        </div>
      ) : (
        <ul className="etf-list" aria-label="ETF">
          {shown.map((fund) => {
            const picked = basket.includes(fund.code);
            const metric = railMetricOf(fund, sort);
            const activity = fund.recentActivity;
            const buys = activity === null ? 0 : activity.added + activity.increased;
            const sells = activity === null ? 0 : activity.removed + activity.decreased;
            const hasActivity = buys > 0 || sells > 0;
            return (
              <li key={fund.code} className="etf-item">
                <button
                  type="button"
                  className="etf-fund"
                  data-code={fund.code}
                  aria-pressed={fund.code === selected}
                  onClick={() => onSelect(fund.code)}
                >
                  <span className="etf-fund-name">{fund.name}</span>
                  <RailMetricCell metric={metric} />
                  <span className="etf-fund-meta">
                    <span className="etf-fund-code">{fund.code}</span>
                    <Badge tone={fund.style === "active" ? "accent" : "neutral"}>
                      {fund.style === "active" ? "액티브" : "패시브"}
                    </Badge>
                    <span className="etf-fund-issuer">{fund.issuer}</span>
                    {metric.kind === "top5" ? (
                      <span
                        className="etf-conc"
                        role="img"
                        aria-label={metric.ariaLabel}
                        title={metric.ariaLabel}
                      >
                        <i style={{ width: `${metric.widthPct}%` }} />
                      </span>
                    ) : (
                      metric.kind !== "activity" &&
                      hasActivity && (
                        <span
                          className="etf-fund-activity"
                          aria-label={`최근 리밸런싱${buys > 0 ? ` 매수 ${buys}건` : ""}${sells > 0 ? ` 매도 ${sells}건` : ""}`}
                        >
                          {buys > 0 && <span className="etf-act-up">▲{buys}</span>}
                          {sells > 0 && <span className="etf-act-down">▼{sells}</span>}
                        </span>
                      )
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  className="etf-compare"
                  aria-pressed={picked}
                  aria-label={`${fund.name} 비교`}
                  data-basket-code={fund.code}
                  onClick={() => onToggleBasket(fund.code)}
                >
                  {picked ? "✓" : "+"}
                </button>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li>
              <EmptyState title="조건에 맞는 ETF가 없습니다" />
            </li>
          )}
        </ul>
      )}
      <div className="etf-rail-foot" role="status">
        <span>{funds === null ? "" : `${shown.length}개 / 전체 ${funds.length}개`}</span>
        {funds !== null && hasFilter && (
          <button
            type="button"
            className="etf-rail-reset"
            onClick={() => {
              setQueryInput("");
              onChange(DEFAULT_LIST_STATE);
            }}
          >
            필터 초기화
          </button>
        )}
      </div>
    </aside>
  );
}
