import { useMemo, useRef, useState } from "react";
import { useEtfChanges, useEtfFund, useEtfHistory, useEtfShares } from "../../api/etf";
import type { EtfChangeRow } from "../../api/generated/EtfChangeRow";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import { ApiRequestError } from "../../api/http";
import { toward } from "../../lib/josa";
import {
  ChartIcon,
  ChevronIcon,
  CloseIcon,
  EtfIcon,
  ListIcon,
  MoreIcon,
  ProgramIcon,
  SymbolNoteIcon,
} from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { PhoneBottomBar, type PhoneBottomBarItems } from "../phone-shell/PhoneBottomBar";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import { usePhoneShellChrome } from "../phone-shell/phoneChromeContext";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import type { PhoneEtfFundTabId, PhoneEtfTabId } from "../phone-shell/routes";
import { AccumulationTab } from "./AccumulationTab";
import { Failure, Loading, Notice } from "./EtfStates";
import { FlowTab } from "./FlowTab";
import type { DrillBackAction } from "./FundBar";
import { HistoryTab } from "./HistoryTab";
import { HoldingsTable } from "./HoldingsTable";
import { OverlapTab } from "./OverlapTab";
import { ReverseTab } from "./ReverseTab";
import { SharesTab, toSharesDays } from "./SharesTab";
import { SimilarTab } from "./SimilarTab";
import {
  BASKET_LIMIT,
  SORT_CHOICES,
  type FundFilter,
  type FundSort,
  type RailMetric,
  type TabId,
  filterFunds,
  issuersOf,
  railMetricOf,
  rankHoldings,
  sortFunds,
} from "./etfModel";
import {
  DEFAULT_LIST_STATE,
  type AccumulationUrlState,
  type FlowUrlState,
  type HistoryUrlState,
  type HoldingsUrlState,
  type ListUrlState,
  type OverlapUrlState,
  type ReverseUrlState,
  type SharesUrlState,
  type SimilarUrlState,
} from "./etfUrlState";
import { nextSort } from "./tableSort";
import "./phoneEtf.css";

export const PHONE_ETF_MARKET_ITEMS: PhoneBottomBarItems<PhoneEtfTabId> = [
  { id: "list", label: "목록", icon: <ListIcon size={18} /> },
  { id: "flows", label: "자금 흐름", icon: <ProgramIcon size={18} /> },
  { id: "accumulation", label: "함께 산 종목", icon: <SymbolNoteIcon size={18} /> },
];

export const PHONE_ETF_FUND_ITEMS: PhoneBottomBarItems<PhoneEtfFundTabId> = [
  { id: "holdings", label: "구성", icon: <EtfIcon size={18} /> },
  { id: "history", label: "바뀐 종목", icon: <ProgramIcon size={18} /> },
  { id: "shares", label: "좌수 · 자금", icon: <ChartIcon size={18} /> },
];

const STYLE_CHOICES: readonly { value: FundFilter["style"]; label: string }[] = [
  { value: "all", label: "전체" },
  { value: "active", label: "액티브" },
  { value: "passive", label: "패시브" },
];

type PhoneEtfSheet = "sort" | "market-more" | "fund-more" | null;
type PhoneMarketView = PhoneEtfTabId | "overlap" | "reverse";
type PhoneFundView = PhoneEtfFundTabId | "similar" | "reverse";

export interface PhoneEtfViewProps {
  readonly funds: readonly EtfFundSummary[] | null;
  readonly fundsError: boolean;
  readonly onRetryFunds: () => void;
  readonly code: string | null;
  readonly rawTab: string | null;
  readonly selectedFund: EtfFundSummary | null;
  readonly basket: readonly string[];
  readonly basketNotice: string | null;
  readonly listState: ListUrlState;
  readonly accumulationState: AccumulationUrlState;
  readonly flowState: FlowUrlState;
  readonly holdingsState: HoldingsUrlState;
  readonly historyState: HistoryUrlState;
  readonly sharesState: SharesUrlState;
  readonly overlapState: OverlapUrlState;
  readonly reverseState: ReverseUrlState;
  readonly similarState: SimilarUrlState;
  readonly drillBack: DrillBackAction | null;
  readonly onListChange: (next: ListUrlState) => void;
  readonly onAccumulationChange: (next: AccumulationUrlState) => void;
  readonly onFlowChange: (next: FlowUrlState) => void;
  readonly onHoldingsChange: (next: HoldingsUrlState) => void;
  readonly onHistoryChange: (next: HistoryUrlState) => void;
  readonly onSharesChange: (next: SharesUrlState) => void;
  readonly onOverlapChange: (next: OverlapUrlState) => void;
  readonly onReverseChange: (next: ReverseUrlState) => void;
  readonly onSimilarChange: (next: SimilarUrlState) => void;
  readonly onNavigateMarketTab: (tab: PhoneEtfTabId) => void;
  readonly onNavigateFundTab: (code: string, tab: PhoneEtfFundTabId) => void;
  readonly onOpenFund: (code: string, tab?: PhoneEtfFundTabId) => void;
  readonly onOpenShares: (code: string) => void;
  readonly onOpenSimilar: (code: string) => void;
  readonly onOpenOverlap: () => void;
  readonly onOpenReverse: (stockCode: string | null, fundCode: string | null, originTab?: TabId) => void;
  readonly onStock: (stockCode: string | null) => void;
  readonly onToggleBasket: (code: string) => void;
  readonly onClearBasket: () => void;
  readonly onComparePair: (codeA: string, codeB: string) => void;
}

function formatAsOfShort(dateStr: string): string {
  const parts = dateStr.split("-");
  if (parts.length === 3) {
    return `${parts[1]}/${parts[2]} 기준`;
  }
  return `${dateStr} 기준`;
}

function sortLabelOf(sort: FundSort): string {
  if (sort === "flow_in") return "5일 자금 순";
  return SORT_CHOICES.find((item) => item.value === sort)?.label ?? "이름순";
}

function PhoneMetricDisplay({ metric }: { readonly metric: RailMetric }) {
  if (metric.kind === "flow") {
    return (
      <span className="phone-etf-row-val" data-direction={metric.direction}>
        {metric.text}
      </span>
    );
  }
  if (metric.kind === "activity") {
    return (
      <span className="phone-etf-row-val">
        {metric.buys > 0 && <span className="etf-act-up">▲{metric.buys}</span>}
        {metric.sells > 0 && <span className="etf-act-down">▼{metric.sells}</span>}
        {metric.buys === 0 && metric.sells === 0 && <span className="etf-muted">-</span>}
      </span>
    );
  }
  return <span className="phone-etf-row-val">{metric.text}</span>;
}

function PhoneHoldingsPane({
  code,
  state,
  onChange,
  onOpenReverse,
}: {
  readonly code: string;
  readonly state: HoldingsUrlState;
  readonly onChange: (next: HoldingsUrlState) => void;
  readonly onOpenReverse: (stockCode: string) => void;
}) {
  const detail = useEtfFund(code);
  const history = useEtfHistory(code);
  const latestPair = history.data?.pairs[0] ?? null;
  const changes = useEtfChanges(code, latestPair);

  const changesByCode = useMemo(() => {
    const map = new Map<string, EtfChangeRow>();
    for (const row of changes.data?.rows ?? []) map.set(row.code, row);
    return map;
  }, [changes.data]);

  const holdings = detail.data?.holdings ?? [];
  const ranked = useMemo(() => rankHoldings(holdings), [holdings]);

  if (detail.isPending) return <Loading label="구성을 불러오는 중입니다" />;
  if (detail.isError) {
    const missing = detail.error instanceof ApiRequestError && detail.error.code === "not_found";
    return missing ? (
      <Notice title="찾을 수 없는 ETF입니다" role="alert" />
    ) : (
      <Failure what="구성" retry={() => void detail.refetch()} />
    );
  }

  const top5 = ranked.slice(0, 5);
  const top5SumBps = top5.reduce((sum, item) => sum + item.holding.weightBps, 0);
  const totalBps = Math.max(1, ranked.reduce((sum, item) => sum + item.holding.weightBps, 0));
  const restBps = Math.max(0, totalBps - top5SumBps);
  const top5Pct = Math.round(top5SumBps / 100);

  return (
    <>
      {holdings.length > 0 && (
        <section className="phone-etf-card" aria-label="구성 비중 요약">
          <div className="phone-etf-stack-bar" aria-hidden="true">
            {top5.map((item, idx) => (
              <i
                key={item.holding.code}
                className="phone-etf-stack-seg"
                data-rank={String(idx)}
                style={{ width: `${(item.holding.weightBps / totalBps) * 100}%` }}
              />
            ))}
            {restBps > 0 && (
              <i
                className="phone-etf-stack-seg"
                data-rank="rest"
                style={{ width: `${(restBps / totalBps) * 100}%` }}
              />
            )}
          </div>
          <p className="phone-etf-summary-line">
            상위 {Math.min(5, holdings.length)}종목이 <strong>{top5Pct}%</strong>, 모두 {holdings.length}종목
          </p>
        </section>
      )}
      <section className="phone-etf-card" aria-label="구성 종목">
        <HoldingsTable
          ranked={ranked}
          changesByCode={changesByCode}
          sort={state.order}
          onSort={(key) => onChange({ ...state, order: nextSort(state.order, key) })}
          onPick={(holding) => onOpenReverse(holding.code)}
          onReverseStock={onOpenReverse}
        />
      </section>
    </>
  );
}

export function PhoneEtfView({
  funds,
  fundsError,
  onRetryFunds,
  code,
  rawTab,
  selectedFund,
  basket,
  basketNotice,
  listState,
  accumulationState,
  flowState,
  holdingsState,
  historyState,
  sharesState,
  overlapState,
  reverseState,
  similarState,
  drillBack,
  onListChange,
  onAccumulationChange,
  onFlowChange,
  onHoldingsChange,
  onHistoryChange,
  onSharesChange,
  onOverlapChange,
  onReverseChange,
  onSimilarChange,
  onNavigateMarketTab,
  onNavigateFundTab,
  onOpenFund,
  onOpenShares,
  onOpenSimilar,
  onOpenOverlap,
  onOpenReverse,
  onStock,
  onToggleBasket,
  onClearBasket,
  onComparePair,
}: PhoneEtfViewProps) {
  const chrome = usePhoneShellChrome();
  const send = useSendSymbol();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const storedMarketTab = usePhoneShellStore((s) => s.etfTab);
  const storedFundTab = usePhoneShellStore((s) => s.etfFundTab);
  const setEtfTab = usePhoneShellStore((s) => s.setEtfTab);
  const setEtfFundTab = usePhoneShellStore((s) => s.setEtfFundTab);

  const [sheet, setSheet] = useState<PhoneEtfSheet>(null);
  const [searchOpen, setSearchOpen] = useState(listState.filter.query !== "");
  const [queryInput, setQueryInput] = useState(listState.filter.query);
  const [prevQuery, setPrevQuery] = useState(listState.filter.query);
  if (listState.filter.query !== prevQuery) {
    setPrevQuery(listState.filter.query);
    setQueryInput(listState.filter.query);
    if (listState.filter.query !== "") setSearchOpen(true);
  }

  const resolved = useMemo<
    | { readonly mode: "market"; readonly view: PhoneMarketView }
    | { readonly mode: "fund"; readonly view: PhoneFundView; readonly fundCode: string }
  >(() => {
    if (rawTab === "list" || rawTab === "flows" || rawTab === "accumulation" || rawTab === "overlap") {
      return { mode: "market", view: rawTab };
    }
    if (rawTab === "reverse") {
      if (code !== null) return { mode: "fund", view: "reverse", fundCode: code };
      return { mode: "market", view: "reverse" };
    }
    if (code !== null) {
      if (rawTab === "holdings" || rawTab === "history" || rawTab === "shares" || rawTab === "similar") {
        return { mode: "fund", view: rawTab, fundCode: code };
      }
      return { mode: "fund", view: storedFundTab, fundCode: code };
    }
    return { mode: "market", view: storedMarketTab };
  }, [code, rawTab, storedMarketTab, storedFundTab]);

  const outOfCatalogCode =
    resolved.mode === "fund" && selectedFund === null && resolved.view === "shares" ? resolved.fundCode : null;
  const outOfCatalogShares = useEtfShares(outOfCatalogCode, toSharesDays(sharesState.days));

  const activeFilter: FundFilter = { ...listState.filter, query: queryInput };
  const shownFunds = useMemo(
    () => (funds === null ? [] : sortFunds(filterFunds(funds, activeFilter), listState.sort)),
    [funds, activeFilter.query, activeFilter.style, activeFilter.issuer, listState.sort],
  );
  const issuers = useMemo(() => (funds === null ? [] : issuersOf(funds)), [funds]);
  const hasListFilter =
    queryInput.trim() !== "" ||
    listState.filter.style !== "all" ||
    listState.filter.issuer !== null ||
    listState.sort !== "name";

  const noop = () => {};
  const freshnessFund = selectedFund ?? funds?.[0] ?? null;
  const statusSlot =
    freshnessFund === null ? undefined : freshnessFund.status.refreshFailed ? (
      <span className="phone-header-status" data-tone="failed">
        갱신 실패
      </span>
    ) : (
      <span className="phone-header-status">{formatAsOfShort(freshnessFund.status.holdingsAsOf)}</span>
    );

  const handleSelectMarketTab = (next: PhoneEtfTabId) => {
    setEtfTab(next);
    onNavigateMarketTab(next);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const handleSelectFundTab = (next: PhoneEtfFundTabId) => {
    if (resolved.mode !== "fund") return;
    setEtfFundTab(next);
    onNavigateFundTab(resolved.fundCode, next);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const handleOpenFundFromMarket = (fundCode: string) => {
    onOpenFund(fundCode, storedFundTab);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const handleOpenSharesFromFlow = (fundCode: string) => {
    setEtfFundTab("shares");
    onOpenShares(fundCode);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const activeMarketTab: PhoneEtfTabId =
    resolved.mode === "market" && (resolved.view === "flows" || resolved.view === "accumulation")
      ? resolved.view
      : "list";
  const activeFundTab: PhoneEtfFundTabId =
    resolved.mode === "fund" && (resolved.view === "holdings" || resolved.view === "history" || resolved.view === "shares")
      ? resolved.view
      : storedFundTab;

  const fundDisplayName =
    selectedFund?.name ??
    (outOfCatalogCode !== null ? (outOfCatalogShares.data?.name ?? outOfCatalogCode) : code ?? "ETF");
  const fundSubline =
    selectedFund !== null
      ? `${selectedFund.code} · ${selectedFund.issuer} · ${selectedFund.style === "active" ? "액티브" : "패시브"}`
      : code !== null
        ? `${code} · KRX`
        : "";
  const inBasket = selectedFund !== null && basket.includes(selectedFund.code);

  const fallbackDrillBack: DrillBackAction | null =
    drillBack !== null
      ? drillBack
      : resolved.mode === "fund" && (resolved.view === "reverse" || resolved.view === "similar")
        ? { label: "구성", onBack: () => handleSelectFundTab("holdings") }
        : resolved.mode === "market" && (resolved.view === "reverse" || resolved.view === "overlap")
          ? { label: "목록", onBack: () => handleSelectMarketTab("list") }
          : null;

  const missingFund =
    resolved.mode === "fund" &&
    funds !== null &&
    selectedFund === null &&
    resolved.view !== "shares" &&
    resolved.view !== "reverse";

  return (
    <div
      className="phone-shell-screen phone-etf-root"
      data-testid="phone-etf-screen"
      data-etf-mode={resolved.mode}
      data-etf-tab={resolved.view}
    >
      {resolved.mode === "market" ? (
        <PhoneShellHeader
          menuOpen={chrome?.menuOpen ?? false}
          menuButtonRef={chrome?.menuButtonRef}
          title="ETF"
          statusSlot={statusSlot}
          actions={
            <button
              type="button"
              className="phone-shell-icon-btn"
              aria-label="ETF 더 보기"
              aria-haspopup="dialog"
              data-testid="phone-etf-market-more"
              onClick={() => setSheet("market-more")}
            >
              <MoreIcon size={18} />
            </button>
          }
          onOpenMenu={chrome?.onOpenMenu ?? noop}
          onOpenHome={chrome?.onOpenHome ?? noop}
          onOpenSearch={chrome?.onOpenSearch ?? noop}
        />
      ) : (
        <PhoneShellHeader
          menuOpen={chrome?.menuOpen ?? false}
          menuButtonRef={chrome?.menuButtonRef}
          titleSlot={
            <div className="phone-etf-fund-title">
              <h1 className="phone-etf-fund-name" data-testid="phone-etf-fund-name">
                {fundDisplayName}
              </h1>
              {fundSubline !== "" && <span className="phone-etf-fund-sub">{fundSubline}</span>}
            </div>
          }
          actions={
            <button
              type="button"
              className="phone-shell-icon-btn"
              aria-label="상품 더 보기"
              aria-haspopup="dialog"
              data-testid="phone-etf-fund-more"
              onClick={() => setSheet("fund-more")}
            >
              <MoreIcon size={18} />
            </button>
          }
          onOpenMenu={chrome?.onOpenMenu ?? noop}
          onOpenHome={chrome?.onOpenHome ?? noop}
          onOpenSearch={chrome?.onOpenSearch ?? noop}
        />
      )}

      <div ref={scrollRef} className="phone-shell-scroll">
        <div className="phone-etf-pane">
          {fundsError ? (
            <ErrorState message="ETF 목록을 불러오지 못했습니다" retry={onRetryFunds} />
          ) : resolved.mode === "market" ? (
            resolved.view === "list" ? (
              <>
                <div className="phone-etf-filter-bar">
                  <div className="phone-etf-style-seg" role="group" aria-label="운용 방식">
                    {STYLE_CHOICES.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className="phone-etf-style-btn"
                        aria-pressed={listState.filter.style === opt.value}
                        onClick={() =>
                          onListChange({ ...listState, filter: { ...activeFilter, style: opt.value } })
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="phone-etf-filter-actions">
                    <button
                      type="button"
                      className="phone-etf-text-btn"
                      aria-pressed={searchOpen}
                      onClick={() => {
                        if (searchOpen && queryInput !== "") {
                          setQueryInput("");
                          onListChange({ ...listState, filter: { ...listState.filter, query: "" } });
                        }
                        setSearchOpen((prev) => !prev);
                      }}
                    >
                      ETF 찾기
                    </button>
                    <button
                      type="button"
                      className="phone-etf-text-btn"
                      aria-haspopup="dialog"
                      data-testid="phone-etf-sort-trigger"
                      onClick={() => setSheet("sort")}
                    >
                      <span>{sortLabelOf(listState.sort)}</span>
                      <ChevronIcon size={14} />
                    </button>
                  </div>
                </div>

                {searchOpen && (
                  <div className="phone-etf-search-row">
                    <input
                      type="search"
                      className="phone-etf-search-input"
                      aria-label="ETF 이름·코드 검색"
                      placeholder="이름·코드 검색"
                      value={queryInput}
                      onChange={(event) => {
                        const nextQuery = event.target.value;
                        setQueryInput(nextQuery);
                        onListChange({ ...listState, filter: { ...listState.filter, query: nextQuery } });
                      }}
                    />
                    <button
                      type="button"
                      className="phone-shell-icon-btn"
                      aria-label="검색 닫기"
                      onClick={() => {
                        setQueryInput("");
                        setSearchOpen(false);
                        onListChange({ ...listState, filter: { ...listState.filter, query: "" } });
                      }}
                    >
                      <CloseIcon size={16} />
                    </button>
                  </div>
                )}

                {funds === null ? (
                  <Skeleton label="ETF 목록을 불러오는 중입니다" rows={8} />
                ) : shownFunds.length === 0 ? (
                  <div className="phone-etf-card">
                    <EmptyState kind="none" title="조건에 맞는 ETF가 없습니다" />
                    {hasListFilter && (
                      <button
                        type="button"
                        className="phone-etf-btn"
                        onClick={() => {
                          setQueryInput("");
                          setSearchOpen(false);
                          onListChange(DEFAULT_LIST_STATE);
                        }}
                      >
                        필터 초기화
                      </button>
                    )}
                  </div>
                ) : (
                  <ul className="phone-etf-list" aria-label="ETF 목록">
                    {shownFunds.map((fund) => {
                      const metric = railMetricOf(fund, listState.sort);
                      return (
                        <li key={fund.code}>
                          <button
                            type="button"
                            className="phone-etf-row-btn"
                            data-code={fund.code}
                            onClick={() => handleOpenFundFromMarket(fund.code)}
                          >
                            <span className="phone-etf-badge-circle" aria-hidden="true">
                              {fund.name.slice(0, 1)}
                            </span>
                            <span className="phone-etf-row-main">
                              <span className="phone-etf-row-title">{fund.name}</span>
                              <span className="phone-etf-row-sub">
                                <span>
                                  {fund.issuer} · {fund.style === "active" ? "액티브" : "패시브"}
                                </span>
                              </span>
                            </span>
                            <span className="phone-etf-row-side">
                              <PhoneMetricDisplay metric={metric} />
                              <span className="phone-etf-row-note">{fund.holdingsCount}종목</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            ) : resolved.view === "flows" ? (
              <FlowTab
                state={flowState}
                onChange={onFlowChange}
                onOpenShares={handleOpenSharesFromFlow}
                onOpenAccumulation={() => handleSelectMarketTab("accumulation")}
              />
            ) : resolved.view === "accumulation" ? (
              <AccumulationTab
                state={accumulationState}
                onChange={onAccumulationChange}
                onOpenFund={(fundCode) => onOpenFund(fundCode, "holdings")}
                onOpenReverse={(stockCode) => onOpenReverse(stockCode, null, "accumulation")}
              />
            ) : resolved.view === "overlap" ? (
              <OverlapTab
                basket={basket}
                funds={funds ?? []}
                state={overlapState}
                drillBack={fallbackDrillBack}
                onChange={onOverlapChange}
                onOpenReverse={(stockCode) => onOpenReverse(stockCode, null, "overlap")}
              />
            ) : (
              <ReverseTab
                state={reverseState}
                basket={basket}
                drillBack={fallbackDrillBack}
                onStock={onStock}
                onChange={onReverseChange}
                onOpenFund={(fundCode) => onOpenFund(fundCode, "holdings")}
                onToggleBasket={onToggleBasket}
              />
            )
          ) : missingFund ? (
            <div className="phone-etf-card">
              <Notice title="찾을 수 없음" role="alert" wide={false}>
                {resolved.fundCode} 코드의 ETF가 목록에 없습니다.
              </Notice>
              <button
                type="button"
                className="phone-etf-btn"
                onClick={() => handleSelectMarketTab("list")}
              >
                ETF 목록으로
              </button>
            </div>
          ) : resolved.view === "holdings" ? (
            <PhoneHoldingsPane
              key={resolved.fundCode}
              code={resolved.fundCode}
              state={holdingsState}
              onChange={onHoldingsChange}
              onOpenReverse={(stockCode) => onOpenReverse(stockCode, resolved.fundCode, "holdings")}
            />
          ) : resolved.view === "history" ? (
            <HistoryTab
              key={resolved.fundCode}
              code={resolved.fundCode}
              state={historyState}
              onChange={onHistoryChange}
              onOpenReverse={(stockCode) => onOpenReverse(stockCode, resolved.fundCode, "history")}
            />
          ) : resolved.view === "shares" ? (
            <SharesTab
              key={resolved.fundCode}
              code={resolved.fundCode}
              state={sharesState}
              onChange={onSharesChange}
              onOpenFlows={() => handleSelectMarketTab("flows")}
              onOpenHistory={() => handleSelectFundTab("history")}
            />
          ) : resolved.view === "similar" ? (
            <>
              {fallbackDrillBack !== null && (
                <div className="phone-etf-subview-bar">
                  <button type="button" className="phone-etf-btn" onClick={fallbackDrillBack.onBack}>
                    ← {toward(fallbackDrillBack.label)} 돌아가기
                  </button>
                </div>
              )}
              <SimilarTab
                key={resolved.fundCode}
                code={resolved.fundCode}
                fundName={fundDisplayName}
                basket={basket}
                state={similarState}
                onChange={onSimilarChange}
                onOpenFund={(fundCode) => onOpenFund(fundCode, "holdings")}
                onComparePair={onComparePair}
                onToggleBasket={onToggleBasket}
              />
            </>
          ) : (
            <ReverseTab
              state={reverseState}
              basket={basket}
              drillBack={fallbackDrillBack}
              onStock={onStock}
              onChange={onReverseChange}
              onOpenFund={(fundCode) => onOpenFund(fundCode, "holdings")}
              onToggleBasket={onToggleBasket}
            />
          )}
        </div>
      </div>

      {basket.length > 0 && resolved.view !== "overlap" && (
        <div className="phone-etf-basket-strip" role="region" aria-label="비교 바구니">
          <span className="phone-etf-basket-info">
            {basketNotice ?? `비교 담김 ${basket.length}/${BASKET_LIMIT}`}
          </span>
          <div className="phone-etf-basket-actions">
            <button type="button" className="phone-etf-btn" onClick={onClearBasket}>
              비우기
            </button>
            <button
              type="button"
              className="phone-etf-btn phone-etf-btn-primary"
              disabled={basket.length < 2}
              onClick={onOpenOverlap}
            >
              비교 보기 ({basket.length}/{BASKET_LIMIT})
            </button>
          </div>
        </div>
      )}

      {resolved.mode === "market" ? (
        <PhoneBottomBar
          label="ETF 하단 메뉴"
          items={PHONE_ETF_MARKET_ITEMS}
          activeId={activeMarketTab}
          onSelect={handleSelectMarketTab}
        />
      ) : (
        <PhoneBottomBar
          label="ETF 상품 하단 메뉴"
          items={PHONE_ETF_FUND_ITEMS}
          activeId={activeFundTab}
          onSelect={handleSelectFundTab}
        />
      )}

      <PhoneBottomSheet
        open={sheet === "sort"}
        ariaLabel="정렬 및 운용사 선택"
        title="정렬 및 운용사"
        testId="phone-etf-sort-sheet"
        onClose={() => setSheet(null)}
      >
        <div className="phone-etf-sheet-group">
          <span className="phone-etf-sheet-label">정렬</span>
          {SORT_CHOICES.map((choice) => (
            <button
              key={choice.value}
              type="button"
              className="phone-etf-sheet-item"
              aria-pressed={listState.sort === choice.value}
              onClick={() => {
                onListChange({ ...listState, sort: choice.value });
                setSheet(null);
              }}
            >
              <span>{choice.label}</span>
            </button>
          ))}
        </div>
        {issuers.length > 0 && (
          <div className="phone-etf-sheet-group">
            <span className="phone-etf-sheet-label">운용사</span>
            <button
              type="button"
              className="phone-etf-sheet-item"
              aria-pressed={listState.filter.issuer === null}
              onClick={() => {
                onListChange({ ...listState, filter: { ...activeFilter, issuer: null } });
                setSheet(null);
              }}
            >
              <span>운용사 전체</span>
            </button>
            {issuers.map((issuer) => (
              <button
                key={issuer}
                type="button"
                className="phone-etf-sheet-item"
                aria-pressed={listState.filter.issuer === issuer}
                onClick={() => {
                  onListChange({ ...listState, filter: { ...activeFilter, issuer } });
                  setSheet(null);
                }}
              >
                <span>{issuer}</span>
              </button>
            ))}
          </div>
        )}
        {hasListFilter && (
          <button
            type="button"
            className="phone-etf-btn"
            onClick={() => {
              setQueryInput("");
              setSearchOpen(false);
              onListChange(DEFAULT_LIST_STATE);
              setSheet(null);
            }}
          >
            필터 초기화
          </button>
        )}
      </PhoneBottomSheet>

      <PhoneBottomSheet
        open={sheet === "market-more"}
        ariaLabel="ETF 더 보기"
        title="ETF 더 보기"
        testId="phone-etf-market-sheet"
        onClose={() => setSheet(null)}
      >
        <div className="phone-etf-sheet-group">
          <button
            type="button"
            className="phone-etf-sheet-item"
            onClick={() => {
              setSheet(null);
              onOpenReverse(reverseState.stock, null);
            }}
          >
            <span>종목으로 담은 ETF 찾기</span>
          </button>
          {basket.length >= 2 && (
            <button
              type="button"
              className="phone-etf-sheet-item"
              onClick={() => {
                setSheet(null);
                onOpenOverlap();
              }}
            >
              <span>비교 보기</span>
              <span className="phone-etf-sheet-meta">
                {basket.length}/{BASKET_LIMIT}
              </span>
            </button>
          )}
          {basket.length > 0 && (
            <button
              type="button"
              className="phone-etf-sheet-item"
              onClick={() => {
                setSheet(null);
                onClearBasket();
              }}
            >
              <span>비교 바구니 비우기</span>
            </button>
          )}
        </div>
      </PhoneBottomSheet>

      <PhoneBottomSheet
        open={sheet === "fund-more"}
        ariaLabel="상품 더 보기"
        title={fundDisplayName}
        testId="phone-etf-fund-sheet"
        onClose={() => setSheet(null)}
      >
        <div className="phone-etf-sheet-group">
          {selectedFund !== null && (
            <button
              type="button"
              className="phone-etf-sheet-item"
              onClick={() => {
                onToggleBasket(selectedFund.code);
                setSheet(null);
              }}
            >
              <span>{inBasket ? "비교에서 빼기" : "비교 담기"}</span>
              <span className="phone-etf-sheet-meta">
                {basket.length}/{BASKET_LIMIT}
              </span>
            </button>
          )}
          {basket.length >= 2 && (
            <button
              type="button"
              className="phone-etf-sheet-item"
              onClick={() => {
                setSheet(null);
                onOpenOverlap();
              }}
            >
              <span>비교 보기 ({basket.length}/{BASKET_LIMIT})</span>
            </button>
          )}
          {selectedFund !== null && (
            <button
              type="button"
              className="phone-etf-sheet-item"
              onClick={() => {
                setSheet(null);
                onOpenSimilar(selectedFund.code);
              }}
            >
              <span>유사 ETF</span>
            </button>
          )}
          {resolved.mode === "fund" && (
            <button
              type="button"
              className="phone-etf-sheet-item"
              onClick={() => {
                setSheet(null);
                send({ code: resolved.fundCode, name: fundDisplayName });
              }}
            >
              <span>ETF 차트 보기</span>
            </button>
          )}
          <button
            type="button"
            className="phone-etf-sheet-item"
            onClick={() => {
              setSheet(null);
              handleSelectMarketTab("list");
            }}
          >
            <span>ETF 목록으로</span>
          </button>
        </div>
      </PhoneBottomSheet>
    </div>
  );
}
