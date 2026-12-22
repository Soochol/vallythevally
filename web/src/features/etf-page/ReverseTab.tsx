import { type KeyboardEvent, useId, useMemo, useState } from "react";
import { useEtfAccumulation, useEtfStock } from "../../api/etf";
import type { EtfStockHolder } from "../../api/generated/EtfStockHolder";
import { useSymbolSearch } from "../../api/queries";
import { toward } from "../../lib/josa";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useSendSymbol } from "../pages/sendSymbol";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Field } from "../ui/Field";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { Failure, Loading, Notice } from "./EtfStates";
import type { DrillBackAction } from "./FundBar";
import { MaMarks } from "./HoldingsTable";
import { SortHeader } from "./SortHeader";
import { type StyleFilter, formatPercent } from "./etfModel";
import type { ReverseUrlState } from "./etfUrlState";
import { type SortAccessors, type SortState, nextSort, sortRows } from "./tableSort";
import { TableHead } from "../ui/ColHead";

const SEARCH_RESULT_LIMIT = 8;
const QUICK_PICK_LIMIT = 6;
const VISIBLE_ROWS = 40;

const STYLE_CHOICES: readonly SegmentedOption<StyleFilter>[] = [
  { value: "all", label: "전체" },
  { value: "active", label: "액티브" },
  { value: "passive", label: "패시브" },
];

const HOLDER_ACCESSORS: SortAccessors<EtfStockHolder> = {
  name: (row) => row.fund.name,
  style: (row) => row.fund.style,
  weight: (row) => row.weightBps,
};

interface ReverseTabProps {
  state: ReverseUrlState;
  basket: readonly string[];
  drillBack?: DrillBackAction | null;
  onStock: (code: string | null) => void;
  onChange: (next: ReverseUrlState) => void;
  onOpenFund: (code: string) => void;
  onToggleBasket: (code: string) => void;
}

function Holders({
  code,
  styleFilter,
  sort,
  basket,
  drillBack,
  onStyleFilter,
  onSort,
  onOpenFund,
  onToggleBasket,
}: {
  code: string;
  styleFilter: StyleFilter;
  sort: SortState | null;
  basket: readonly string[];
  drillBack: DrillBackAction | null;
  onStyleFilter: (next: StyleFilter) => void;
  onSort: (key: string) => void;
  onOpenFund: (code: string) => void;
  onToggleBasket: (code: string) => void;
}) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [showAll, setShowAll] = useState(false);
  const holders = useEtfStock(code);
  const send = useSendSymbol();

  const allRows = useMemo(
    () => (holders.data?.holders ?? []).toSorted((a, b) => b.weightBps - a.weightBps),
    [holders.data],
  );
  const filteredRows = useMemo(
    () => (styleFilter === "all" ? allRows : allRows.filter((row) => row.fund.style === styleFilter)),
    [allRows, styleFilter],
  );
  const sortedRows = useMemo(() => sortRows(filteredRows, sort, HOLDER_ACCESSORS), [filteredRows, sort]);
  const shownRows = showAll ? sortedRows : sortedRows.slice(0, VISIBLE_ROWS);

  if (holders.isPending) return <Loading label="담은 ETF를 불러오는 중입니다" />;
  if (holders.isError) return <Failure what="담은 ETF" retry={() => void holders.refetch()} />;

  const label = holders.data.name ?? holders.data.code;
  const heaviest = Math.max(1, ...allRows.map((row) => row.weightBps));
  const activeCount = allRows.filter((row) => row.fund.style === "active").length;
  const passiveCount = allRows.length - activeCount;
  const topHolder = allRows[0] ?? null;

  if (!desktop) {
    return (
      <>
        <div className="phone-etf-subview-bar">
          {drillBack !== null && (
            <button type="button" className="phone-etf-btn" onClick={drillBack.onBack}>
              ← {toward(drillBack.label)} 돌아가기
            </button>
          )}
          <button
            type="button"
            className="phone-etf-btn"
            aria-label={`${label} 연동 차트로 보내기`}
            onClick={() => send({ code: holders.data.code, name: holders.data.name ?? undefined })}
          >
            차트로 보내기
          </button>
        </div>

        <section className="phone-etf-card" aria-label="종목 요약">
          <div className="phone-etf-sec-row">
            <h2 className="phone-etf-sec-title">{label}</h2>
            <span className="phone-etf-sec-meta">{holders.data.code}</span>
          </div>
          <div className="phone-etf-row-sub">
            <span>담은 ETF {allRows.length}개</span>
            <span>액티브 {activeCount} · 패시브 {passiveCount}</span>
            <span className="etf-ma-cell">
              <MaMarks ma={holders.data.ma} />
            </span>
          </div>
        </section>

        <section className="phone-etf-card" aria-label="담은 ETF">
          <div className="phone-etf-sec-row">
            <h3 className="phone-etf-sec-title">
              {label} 담은 ETF {sortedRows.length}개
            </h3>
          </div>
          {allRows.length > 0 && (
            <div className="phone-etf-chip-wrap" role="group" aria-label="담은 ETF 유형">
              {STYLE_CHOICES.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="phone-etf-chip-btn"
                  aria-pressed={styleFilter === option.value}
                  onClick={() => onStyleFilter(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          {allRows.length === 0 ? (
            <Notice title="이 종목을 담은 ETF가 없습니다" wide={false} />
          ) : sortedRows.length === 0 ? (
            <Notice title="선택한 유형의 ETF가 없습니다" wide={false} />
          ) : (
            <>
              <ul className="phone-etf-list" aria-label="담은 ETF 목록">
                {shownRows.map((row) => (
                  <li key={row.fund.code}>
                    <button
                      type="button"
                      className="phone-etf-row-btn"
                      data-code={row.fund.code}
                      aria-label={`${row.fund.name} 구성 보기`}
                      onClick={() => onOpenFund(row.fund.code)}
                    >
                      <span className="phone-etf-row-main">
                        <span className="phone-etf-row-title">{row.fund.name}</span>
                        <span className="phone-etf-row-sub">
                          <span>{row.fund.code}</span>
                          <Badge tone={row.fund.style === "active" ? "accent" : "neutral"}>
                            {row.fund.style === "active" ? "액티브" : "패시브"}
                          </Badge>
                        </span>
                      </span>
                      <span className="phone-etf-row-side">
                        <span className="phone-etf-row-val">{formatPercent(row.weightBps)}</span>
                        <span className="phone-etf-holder-bar" aria-hidden="true">
                          <i style={{ width: `${Math.round((row.weightBps / heaviest) * 100)}%` }} />
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {sortedRows.length > VISIBLE_ROWS && (
                <button
                  type="button"
                  className="phone-etf-btn"
                  aria-expanded={showAll}
                  onClick={() => setShowAll(!showAll)}
                >
                  {showAll ? `상위 ${VISIBLE_ROWS}개만 보기` : `모두 보기 (${sortedRows.length}개)`}
                </button>
              )}
            </>
          )}
        </section>
      </>
    );
  }

  return (
    <>
      <header className="etf-card etf-card-wide etf-entity-bar" data-kind="bar" aria-label="종목 요약">
        <div className="etf-entity-id">
          <h2 className="page-section-title">{label}</h2>
          <div className="etf-entity-sub">
            <span className="etf-entity-code">{holders.data.code}</span>
            <span>이평선 20·60·120</span>
            <span className="etf-ma-cell">
              <MaMarks ma={holders.data.ma} />
            </span>
          </div>
        </div>
        <dl className="etf-entity-stats" aria-label="종목 요약 지표">
          <div className="etf-entity-stat">
            <dt>편입 ETF</dt>
            <dd>{allRows.length}개</dd>
          </div>
          <div className="etf-entity-stat">
            <dt>액티브 / 패시브</dt>
            <dd>
              {activeCount} / {passiveCount}
            </dd>
          </div>
          <div className="etf-entity-stat">
            <dt>최고 비중 ETF</dt>
            <dd>{topHolder ? `${topHolder.fund.name} ${formatPercent(topHolder.weightBps)}` : "-"}</dd>
          </div>
        </dl>
        <div className="etf-entity-actions">
          {drillBack !== null && (
            <button type="button" className="btn btn-sm" onClick={drillBack.onBack}>
              ← {toward(drillBack.label)} 돌아가기
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`${label} 연동 차트로 보내기`}
            onClick={() => send({ code: holders.data.code, name: holders.data.name ?? undefined })}
          >
            차트로 보내기
          </button>
        </div>
      </header>
      <section className="etf-card etf-card-wide" aria-label="담은 ETF">
        <div className="etf-card-head">
          <h3 className="page-section-title">
            {label}을 담은 ETF {sortedRows.length}개
          </h3>
          <div className="etf-entity-actions">
            {allRows.length > 0 && (
              <Segmented
                label="담은 ETF 유형"
                mode="pressed"
                size="sm"
                className="etf-seg-inline"
                options={STYLE_CHOICES}
                value={styleFilter}
                onChange={onStyleFilter}
              />
            )}
            <span className="etf-table-hint">행 클릭: 그 ETF의 구성</span>
          </div>
        </div>
        {allRows.length === 0 ? (
          <Notice title="이 종목을 담은 ETF가 없습니다" wide={false} />
        ) : sortedRows.length === 0 ? (
          <Notice title="선택한 유형의 ETF가 없습니다" wide={false} />
        ) : (
          <div className="etf-table-wrap">
            <table className="etf-table" aria-label="담은 ETF 표">
              <TableHead data-surface="page">
                <tr>
                  <SortHeader columnKey="name" label="ETF" sort={sort} onSort={onSort} />
                  <SortHeader columnKey="style" label="유형" sort={sort} onSort={onSort} hide="s" />
                  <SortHeader columnKey="weight" label="비중" sort={sort} onSort={onSort} numeric />
                  <th scope="col" className="etf-num">동작</th>
                </tr>
              </TableHead>
              <tbody>
                {shownRows.map((row) => {
                  const picked = basket.includes(row.fund.code);
                  return (
                    <tr key={row.fund.code} data-code={row.fund.code} onClick={() => onOpenFund(row.fund.code)}>
                      <td>
                        <button type="button" className="etf-row-name" aria-label={`${row.fund.name} 구성 보기`}>
                          {row.fund.name}
                        </button>
                        <span className="etf-row-code">{row.fund.code}</span>
                      </td>
                      <td className="etf-hide-s">
                        <Badge tone={row.fund.style === "active" ? "accent" : "neutral"}>
                          {row.fund.style === "active" ? "액티브" : "패시브"}
                        </Badge>
                      </td>
                      <td className="etf-num etf-weight-cell">
                        <span
                          className="etf-weight-bar"
                          style={{ "--weight": row.weightBps / heaviest } as React.CSSProperties}
                        />
                        <span className="etf-weight-value">{formatPercent(row.weightBps)}</span>
                      </td>
                      <td className="etf-num">
                        <span className="etf-row-actions">
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-pressed={picked}
                            aria-label={`${row.fund.name} 비교 담기`}
                            onClick={(event) => {
                              event.stopPropagation();
                              onToggleBasket(row.fund.code);
                            }}
                          >
                            {picked ? "담김" : "+비교"}
                          </button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {sortedRows.length > VISIBLE_ROWS && (
              <button
                type="button"
                className="btn etf-show-all"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                {showAll ? `상위 ${VISIBLE_ROWS}개만 보기` : `모두 보기 (${sortedRows.length}개)`}
              </button>
            )}
          </div>
        )}
      </section>
    </>
  );
}

export function ReverseTab({
  state,
  basket,
  drillBack = null,
  onStock,
  onChange,
  onOpenFund,
  onToggleBasket,
}: ReverseTabProps) {
  const { stock, hstyle, order } = state;
  const listboxId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const search = useSymbolSearch(query.trim());
  const acc = useEtfAccumulation(5, "all");
  const quickPicks = (acc.data?.rows ?? []).slice(0, QUICK_PICK_LIMIT);
  const results = (query.trim() === "" ? [] : search.data?.rows ?? [])
    .filter((row) => row.kind !== "etf" && row.kind !== "index")
    .slice(0, SEARCH_RESULT_LIMIT);
  const listOpen = open && results.length > 0;
  const clampedActive = activeIndex >= 0 && activeIndex < results.length ? activeIndex : -1;
  const activeOptionId = clampedActive >= 0 ? `${listboxId}-opt-${results[clampedActive]!.code}` : undefined;

  const choose = (code: string) => {
    setOpen(false);
    setActiveIndex(-1);
    onStock(code);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      if (results.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => (current + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      if (results.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => (current <= 0 ? results.length - 1 : current - 1));
    } else if (event.key === "Enter") {
      if (!listOpen) return;
      event.preventDefault();
      const target = results[clampedActive >= 0 ? clampedActive : 0];
      if (target !== undefined) choose(target.code);
    } else if (event.key === "Escape") {
      if (!open) return;
      event.preventDefault();
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <>
      <section className="etf-card etf-card-wide" aria-label="종목 찾기">
        <div className="etf-combobox etf-sr-label">
          <Field
            type="search"
            label="종목 검색"
            role="combobox"
            aria-label="종목 이름·코드 검색"
            aria-expanded={listOpen}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId}
            className="etf-search"
            placeholder="종목 이름·코드로 찾기"
            value={query}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={handleKeyDown}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
              setActiveIndex(-1);
            }}
          />
          {listOpen && (
            <ul id={listboxId} role="listbox" className="etf-stock-results" aria-label="종목 검색 결과">
              {results.map((row, index) => {
                const isActive = index === clampedActive;
                return (
                  <li
                    key={row.code}
                    id={`${listboxId}-opt-${row.code}`}
                    role="option"
                    data-code={row.code}
                    data-active={isActive ? "true" : undefined}
                    aria-selected={row.code === stock || isActive}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      choose(row.code);
                    }}
                    onClick={() => choose(row.code)}
                  >
                    <span>{row.name}</span>
                    <span className="etf-row-code">{row.code}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {quickPicks.length > 0 && (
          <div className="etf-quick-picks" role="group" aria-label="최근 매집 인기 종목">
            <span className="etf-quick-label">최근 매집</span>
            {quickPicks.map((row) => (
              <Chip
                key={row.code}
                data-code={row.code}
                pressed={row.code === stock}
                onPressedChange={() => onStock(row.code)}
              >
                {row.name}
              </Chip>
            ))}
          </div>
        )}
      </section>
      {stock === null ? (
        <Notice title="종목을 찾아 고르세요">고르면 그 종목을 담은 ETF가 보입니다</Notice>
      ) : (
        <Holders
          key={stock}
          code={stock}
          styleFilter={hstyle}
          sort={order}
          basket={basket}
          drillBack={drillBack}
          onStyleFilter={(next) => onChange({ ...state, hstyle: next })}
          onSort={(key) => onChange({ ...state, order: nextSort(order, key) })}
          onOpenFund={onOpenFund}
          onToggleBasket={onToggleBasket}
        />
      )}
    </>
  );
}
