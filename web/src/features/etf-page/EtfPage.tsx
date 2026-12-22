import { useId, useMemo, useState, useSyncExternalStore } from "react";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearchParams } from "react-router";
import { etfAccumulationQuery, useEtfFunds } from "../../api/etf";
import type { EtfAccumulation } from "../../api/generated/EtfAccumulation";
import type { EtfDataStatus } from "../../api/generated/EtfDataStatus";
import type { EtfFlowRanking } from "../../api/generated/EtfFlowRanking";
import type { EtfFundDetail } from "../../api/generated/EtfFundDetail";
import type { EtfSharesSeries } from "../../api/generated/EtfSharesSeries";
import type { EtfSharesStatus } from "../../api/generated/EtfSharesStatus";
import type { EtfStockHolders } from "../../api/generated/EtfStockHolders";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { ErrorState } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import type { PhoneEtfFundTabId, PhoneEtfTabId } from "../phone-shell/routes";
import { BasketDock } from "./BasketDock";
import { EtfDetail } from "./EtfDetail";
import { EtfList } from "./EtfList";
import { Notice } from "./EtfStates";
import type { DrillBackAction } from "./FundBar";
import { PhoneEtfView } from "./PhoneEtfView";
import { TABS, tabOf } from "./ScopeBar";
import {
  BASKET_LIMIT,
  type TabId,
  isGlobalTab,
  isMarketTab,
  parseBasket,
} from "./etfModel";
import {
  type AccumulationUrlState,
  type DrilldownFrom,
  type FlowUrlState,
  type HistoryUrlState,
  type HoldingsUrlState,
  type ListUrlState,
  type OverlapUrlState,
  type ReverseUrlState,
  type SharesUrlState,
  type SimilarUrlState,
  parseAccumulationState,
  parseFlowState,
  parseHistoryState,
  parseHoldingsState,
  parseListState,
  parseOverlapState,
  parseReverseState,
  parseSharesState,
  parseSimilarState,
  writeAccumulationState,
  writeFlowState,
  writeHistoryState,
  writeHoldingsState,
  writeListState,
  writeOverlapState,
  writeReverseState,
  writeSharesState,
  writeSimilarState,
} from "./etfUrlState";
import "./etfPage.css";

const SOURCE_LABEL: Record<EtfDataStatus["source"], string> = { snapshot: "스냅샷", collected: "수집" };
const NARROW_QUERY = "(width < 56.25rem)";
const RAIL_PREF_KEY = "vally.etf.rail";

type RailPref = "open" | "closed" | null;

function readRailPref(): RailPref {
  try {
    const value = localStorage.getItem(RAIL_PREF_KEY);
    return value === "open" || value === "closed" ? value : null;
  } catch {
    return null;
  }
}

function writeRailPref(pref: "open" | "closed") {
  try {
    localStorage.setItem(RAIL_PREF_KEY, pref);
  } catch {
  }
}

function readDrilldownFrom(state: unknown): DrilldownFrom | null {
  if (typeof state !== "object" || state === null || !("from" in state)) return null;
  const from = (state as { from: unknown }).from;
  if (typeof from !== "object" || from === null) return null;
  const candidate = from as { tab?: unknown; search?: unknown };
  if (typeof candidate.tab !== "string" || typeof candidate.search !== "string") return null;
  const matched = TABS.find((item) => item.id === candidate.tab);
  if (matched === undefined) return null;
  return { tab: matched.id, search: candidate.search };
}

function readCachedFreshnessSuffix(
  queryClient: QueryClient,
  fundCode: string | null,
  stockCode: string | null,
): string {
  let maAsOf: string | null = null;
  if (fundCode !== null) {
    maAsOf = queryClient.getQueryData<EtfFundDetail>(["etf", "fund", fundCode])?.maAsOf ?? null;
  }
  if (maAsOf === null && stockCode !== null) {
    maAsOf = queryClient.getQueryData<EtfStockHolders>(["etf", "stock", stockCode])?.maAsOf ?? null;
  }
  if (maAsOf === null) {
    for (const [, data] of queryClient.getQueriesData<EtfAccumulation>({ queryKey: ["etf", "accumulation"] })) {
      if (data?.maAsOf !== null && data?.maAsOf !== undefined) {
        maAsOf = data.maAsOf;
        break;
      }
    }
  }

  let krxStatus: EtfSharesStatus | null = null;
  if (fundCode !== null) {
    for (const [, data] of queryClient.getQueriesData<EtfSharesSeries>({ queryKey: ["etf", "shares", fundCode] })) {
      if (data?.status.latestDate !== null && data?.status.latestDate !== undefined) {
        krxStatus = data.status;
        break;
      }
    }
  }
  if (krxStatus === null) {
    for (const [, data] of queryClient.getQueriesData<EtfFlowRanking>({ queryKey: ["etf", "flows"] })) {
      if (data?.status.latestDate !== null && data?.status.latestDate !== undefined) {
        krxStatus = data.status;
        break;
      }
    }
  }
  if (krxStatus === null) {
    for (const [, data] of queryClient.getQueriesData<EtfSharesSeries>({ queryKey: ["etf", "shares"] })) {
      if (data?.status.latestDate !== null && data?.status.latestDate !== undefined) {
        krxStatus = data.status;
        break;
      }
    }
  }

  const parts: string[] = [];
  if (maAsOf !== null) parts.push(`이평 ${maAsOf}`);
  if (krxStatus !== null && krxStatus.latestDate !== null) {
    parts.push(`KRX 좌수 ${krxStatus.latestDate} (${krxStatus.collectedDays}영업일)`);
  }
  return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
}

function Freshness({
  status,
  fundCode,
  stockCode,
}: {
  status: EtfDataStatus | null;
  fundCode: string | null;
  stockCode: string | null;
}) {
  const queryClient = useQueryClient();
  const suffix = useSyncExternalStore(
    (onChange) => queryClient.getQueryCache().subscribe(onChange),
    () => readCachedFreshnessSuffix(queryClient, fundCode, stockCode),
    () => "",
  );
  if (status === null) return null;
  if (status.refreshFailed) {
    return (
      <span data-tone="failed">
        갱신 실패 · 마지막 성공 기준일 {status.holdingsAsOf}
        {suffix}
      </span>
    );
  }
  return (
    <span>
      자료 출처 {SOURCE_LABEL[status.source]} · 기준일 {status.holdingsAsOf}
      {suffix}
    </span>
  );
}

export function EtfPage() {
  const funds = useEtfFunds();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const [basketNotice, setBasketNotice] = useState<string | null>(null);
  const [railPref, setRailPref] = useState<RailPref>(() => readRailPref());
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const narrow = useMediaQuery(NARROW_QUERY);
  const railId = useId();

  const code = params.get("code");
  const rawTab = params.get("tab");
  const rawBasket = params.get("basket");
  const rawQ = params.get("q");
  const rawStyle = params.get("style");
  const rawIssuer = params.get("issuer");
  const rawSort = params.get("sort");
  const rawDir = params.get("dir");
  const rawWin = params.get("win");
  const rawScope = params.get("scope");
  const rawF = params.get("f");
  const rawSel = params.get("sel");
  const rawN = params.get("n");
  const rawSc = params.get("sc");
  const rawZ = params.get("z");
  const rawOrder = params.get("order");
  const rawLens = params.get("lens");
  const rawPair = params.get("pair");
  const rawXray = params.get("xray");
  const rawKind = params.get("kind");
  const rawRange = params.get("range");
  const rawDays = params.get("days");
  const rawOv = params.get("ov");
  const rawCmp = params.get("cmp");
  const rawView = params.get("view");
  const rawStock = params.get("stock");
  const rawHstyle = params.get("hstyle");

  const basket = useMemo(() => parseBasket(rawBasket), [rawBasket]);
  const listState = useMemo(
    () => parseListState(params),
    [rawQ, rawStyle, rawIssuer, rawSort],
  );
  const accumulationState = useMemo(
    () => parseAccumulationState(params),
    [rawDir, rawWin, rawScope, rawF, rawSel, rawN, rawSc, rawZ, rawOrder],
  );
  const flowState = useMemo(
    () => parseFlowState(params),
    [rawWin, rawDir, rawScope, rawF, rawOrder],
  );
  const holdingsState = useMemo(() => parseHoldingsState(params), [rawLens, rawOrder]);
  const historyState = useMemo(
    () => parseHistoryState(params),
    [rawPair, rawXray, rawKind, rawRange, rawOrder],
  );
  const sharesState = useMemo(() => parseSharesState(params), [rawDays, rawOv, rawOrder]);
  const overlapState = useMemo(
    () => parseOverlapState(params, basket),
    [rawCmp, rawView, basket],
  );
  const reverseState = useMemo(() => parseReverseState(params), [rawStock, rawHstyle, rawOrder]);
  const similarState = useMemo(() => parseSimilarState(params), [rawOrder]);

  const list = funds.data?.funds ?? null;
  const selected = list?.find((fund) => fund.code === code) ?? null;

  const defaultLanding = code === null && rawTab === null;
  const defaultAcc = useQuery({ ...etfAccumulationQuery(5, "active"), enabled: desktop && defaultLanding });
  const fallbackToFirstFund =
    desktop &&
    defaultLanding &&
    defaultAcc.data !== undefined &&
    defaultAcc.data.collectedDays < 2 &&
    list !== null &&
    list.length > 0;

  const effectiveTab: TabId =
    rawTab !== null
      ? tabOf(rawTab)
      : code !== null
        ? "holdings"
        : fallbackToFirstFund
          ? "holdings"
          : "accumulation";
  const effectiveFund = selected ?? (fallbackToFirstFund ? list[0]! : null);

  const writeActiveTabParams = (
    query: URLSearchParams,
    tab: TabId,
    activeBasket: readonly string[],
    overrides?: {
      accumulation?: AccumulationUrlState;
      flows?: FlowUrlState;
      holdings?: HoldingsUrlState;
      history?: HistoryUrlState;
      shares?: SharesUrlState;
      overlap?: OverlapUrlState;
      reverse?: ReverseUrlState;
      similar?: SimilarUrlState;
    },
  ) => {
    if (tab === "accumulation") {
      writeAccumulationState(query, overrides?.accumulation ?? accumulationState);
    } else if (tab === "flows") {
      writeFlowState(query, overrides?.flows ?? flowState);
    } else if (tab === "holdings") {
      writeHoldingsState(query, overrides?.holdings ?? holdingsState);
    } else if (tab === "history") {
      writeHistoryState(query, overrides?.history ?? historyState);
    } else if (tab === "shares") {
      writeSharesState(query, overrides?.shares ?? sharesState);
    } else if (tab === "overlap") {
      writeOverlapState(query, overrides?.overlap ?? overlapState, activeBasket);
    } else if (tab === "reverse") {
      writeReverseState(query, overrides?.reverse ?? reverseState);
    } else if (tab === "similar") {
      writeSimilarState(query, overrides?.similar ?? similarState);
    }
  };

  const buildQuery = (next: {
    code?: string | null;
    tab?: TabId | null;
    basket?: readonly string[];
    list?: ListUrlState;
    keepTabParams?: boolean;
    overrides?: Parameters<typeof writeActiveTabParams>[3];
  }): URLSearchParams => {
    const targetCode = next.code === undefined ? code : next.code;
    const targetTab = next.tab === undefined ? rawTab : next.tab;
    const targetBasket = next.basket ?? basket;
    const targetList = next.list ?? listState;
    const resolvedTab: TabId = targetTab !== null ? tabOf(targetTab) : targetCode !== null ? "holdings" : "accumulation";
    const query = new URLSearchParams();
    if (targetCode !== null) query.set("code", targetCode);
    if (targetTab !== null) query.set("tab", targetTab);
    if (targetBasket.length > 0) query.set("basket", targetBasket.join(","));
    writeListState(query, targetList);
    if (next.keepTabParams !== false) {
      writeActiveTabParams(query, resolvedTab, targetBasket, next.overrides);
    } else if (next.overrides !== undefined) {
      writeActiveTabParams(query, resolvedTab, targetBasket, next.overrides);
    }
    return query;
  };

  const replaceCondition = (query: URLSearchParams) => {
    setParams(query, { replace: true, state: location.state });
  };

  const pushNavigation = (query: URLSearchParams, drillFrom: DrilldownFrom | null = null) => {
    setParams(query, drillFrom === null ? { state: null } : { state: { from: drillFrom } });
  };

  const drillFrom = readDrilldownFrom(location.state);
  const phoneTabLabel = (tab: TabId): string => {
    if (tab === "holdings") return "구성";
    if (tab === "history") return "바뀐 종목";
    if (tab === "shares") return "좌수 · 자금";
    if (tab === "accumulation") return "함께 산 종목";
    if (tab === "flows") return "자금 흐름";
    if (tab === "overlap") return "비교";
    if (tab === "similar") return "유사 ETF";
    return "목록";
  };
  const drillBack: DrillBackAction | null = useMemo(() => {
    if (drillFrom === null) return null;
    const sourceTab = TABS.find((item) => item.id === drillFrom.tab);
    if (sourceTab === undefined) return null;
    return {
      label: desktop ? sourceTab.label : phoneTabLabel(sourceTab.id),
      onBack: () => {
        setParams(new URLSearchParams(drillFrom.search), { state: null });
      },
    };
  }, [desktop, drillFrom, setParams]);

  const currentOrigin = (): DrilldownFrom => ({ tab: effectiveTab, search: location.search });
  const phoneOrigin = (tab: TabId): DrilldownFrom => ({ tab, search: location.search });

  const toggleBasket = (next: string) => {
    if (basket.includes(next)) {
      setBasketNotice(null);
      const nextBasket = basket.filter((entry) => entry !== next);
      replaceCondition(buildQuery({ basket: nextBasket }));
    } else if (basket.length >= BASKET_LIMIT) {
      setBasketNotice(`비교 바구니는 ${BASKET_LIMIT}개까지 담을 수 있습니다. 하나를 빼고 담으세요`);
    } else {
      setBasketNotice(null);
      replaceCondition(buildQuery({ basket: [...basket, next] }));
    }
  };

  const clearBasket = () => {
    setBasketNotice(null);
    replaceCondition(buildQuery({ basket: [] }));
  };

  const handleSelectFund = (next: string) => {
    const nextTab: TabId =
      effectiveTab === "flows"
        ? "shares"
        : effectiveTab === "history" || effectiveTab === "similar" || effectiveTab === "shares"
          ? effectiveTab
          : "holdings";
    if (nextTab === effectiveTab) {
      if (nextTab === "history") {
        pushNavigation(
          buildQuery({
            code: next,
            tab: nextTab,
            overrides: { history: { ...historyState, pair: null, fullRange: false } },
          }),
        );
        return;
      }
      pushNavigation(buildQuery({ code: next, tab: nextTab, keepTabParams: true }));
      return;
    }
    pushNavigation(buildQuery({ code: next, tab: nextTab, keepTabParams: false }));
  };

  const handleComparePair = (codeA: string, codeB: string) => {
    setBasketNotice(null);
    pushNavigation(
      buildQuery({ code: null, tab: "overlap", basket: [codeA, codeB], keepTabParams: false }),
      currentOrigin(),
    );
  };

  const handleTab = (next: TabId) => {
    if (!isGlobalTab(next) && selected === null && !(next === "shares" && code !== null)) {
      if (railPref === "closed") {
        setRailPref("open");
        writeRailPref("open");
      }
    }
    pushNavigation(buildQuery({ tab: next, keepTabParams: false }));
  };

  const detailOpen = code !== null || rawTab !== null;
  const desktopRailOpen = railPref !== null ? railPref === "open" : !isMarketTab(effectiveTab);
  const showRail = narrow ? !detailOpen : desktopRailOpen;
  const toggleRail = () => {
    const next = desktopRailOpen ? "closed" : "open";
    setRailPref(next);
    writeRailPref(next);
  };

  const missingCode = code !== null && selected === null && !isGlobalTab(effectiveTab) && effectiveTab !== "shares";
  const freshnessFund = effectiveFund ?? list?.[0] ?? null;

  if (!desktop) {
    return (
      <PhoneEtfView
        funds={list}
        fundsError={funds.isError}
        onRetryFunds={() => void funds.refetch()}
        code={code}
        rawTab={rawTab}
        selectedFund={selected}
        basket={basket}
        basketNotice={basketNotice}
        listState={listState}
        accumulationState={accumulationState}
        flowState={flowState}
        holdingsState={holdingsState}
        historyState={historyState}
        sharesState={sharesState}
        overlapState={overlapState}
        reverseState={reverseState}
        similarState={similarState}
        drillBack={drillBack}
        onListChange={(next) => replaceCondition(buildQuery({ list: next }))}
        onAccumulationChange={(next) => replaceCondition(buildQuery({ overrides: { accumulation: next } }))}
        onFlowChange={(next) => replaceCondition(buildQuery({ overrides: { flows: next } }))}
        onHoldingsChange={(next) => replaceCondition(buildQuery({ overrides: { holdings: next } }))}
        onHistoryChange={(next) => replaceCondition(buildQuery({ overrides: { history: next } }))}
        onSharesChange={(next) => replaceCondition(buildQuery({ overrides: { shares: next } }))}
        onOverlapChange={(next) => replaceCondition(buildQuery({ overrides: { overlap: next } }))}
        onReverseChange={(next) => replaceCondition(buildQuery({ overrides: { reverse: next } }))}
        onSimilarChange={(next) => replaceCondition(buildQuery({ overrides: { similar: next } }))}
        onNavigateMarketTab={(tab: PhoneEtfTabId) =>
          pushNavigation(buildQuery({ code: null, tab: tab === "list" ? null : tab, keepTabParams: false }))
        }
        onNavigateFundTab={(fundCode: string, tab: PhoneEtfFundTabId) =>
          pushNavigation(buildQuery({ code: fundCode, tab, keepTabParams: false }))
        }
        onOpenFund={(fundCode: string, tab: PhoneEtfFundTabId = "holdings") =>
          pushNavigation(buildQuery({ code: fundCode, tab, keepTabParams: false }), currentOrigin())
        }
        onOpenShares={(fundCode: string) =>
          pushNavigation(buildQuery({ code: fundCode, tab: "shares", keepTabParams: false }), currentOrigin())
        }
        onOpenSimilar={(fundCode: string) =>
          pushNavigation(buildQuery({ code: fundCode, tab: "similar", keepTabParams: false }), currentOrigin())
        }
        onOpenOverlap={() =>
          pushNavigation(buildQuery({ code: null, tab: "overlap", keepTabParams: false }), currentOrigin())
        }
        onOpenReverse={(stockCode, fundCode, originTab) =>
          pushNavigation(
            buildQuery({
              code: fundCode,
              tab: "reverse",
              keepTabParams: false,
              overrides: { reverse: { stock: stockCode, hstyle: "all", order: null } },
            }),
            originTab !== undefined ? phoneOrigin(originTab) : currentOrigin(),
          )
        }
        onStock={(next) =>
          pushNavigation(buildQuery({ overrides: { reverse: { ...reverseState, stock: next } } }))
        }
        onToggleBasket={toggleBasket}
        onClearBasket={clearBasket}
        onComparePair={handleComparePair}
      />
    );
  }

  return (
    <PageFrame
      title="ETF"
      freshness={{
        clock: { failed: freshnessFund?.status.refreshFailed === true },
        content: (
          <Freshness
            status={freshnessFund?.status ?? null}
            fundCode={effectiveFund?.code ?? code}
            stockCode={reverseState.stock}
          />
        ),
      }}
    >
      {funds.isError ? (
        <ErrorState message="ETF 목록을 불러오지 못했습니다" retry={() => void funds.refetch()} />
      ) : (
        <div
          className="etf-layout page-split"
          data-view={detailOpen ? "detail" : "list"}
          data-rail={desktopRailOpen ? "open" : "closed"}
        >
          {showRail && (
            <EtfList
              id={railId}
              funds={list}
              selected={effectiveFund?.code ?? code}
              state={listState}
              onChange={(next) => replaceCondition(buildQuery({ list: next }))}
              onSelect={handleSelectFund}
              basket={basket}
              onToggleBasket={toggleBasket}
            />
          )}
          <div className="etf-main">
            {list !== null && (
              <>
                {narrow && (
                  <button
                    type="button"
                    className="btn etf-back"
                    onClick={() => pushNavigation(buildQuery({ code: null, tab: null, keepTabParams: false }))}
                  >
                    목록
                  </button>
                )}
                {missingCode ? (
                  <Notice title="찾을 수 없음" role="alert" wide={false}>
                    {code} 코드의 ETF가 목록에 없습니다. 왼쪽 목록에서 고르세요.
                  </Notice>
                ) : (
                  <EtfDetail
                    fund={effectiveFund}
                    requestedCode={code}
                    funds={list}
                    tab={effectiveTab}
                    basket={basket}
                    accumulationState={accumulationState}
                    flowState={flowState}
                    holdingsState={holdingsState}
                    historyState={historyState}
                    sharesState={sharesState}
                    overlapState={overlapState}
                    reverseState={reverseState}
                    similarState={similarState}
                    drillBack={drillBack}
                    railOpen={desktopRailOpen}
                    railId={railId}
                    onToggleRail={toggleRail}
                    onAccumulationChange={(next) => replaceCondition(buildQuery({ overrides: { accumulation: next } }))}
                    onFlowChange={(next) => replaceCondition(buildQuery({ overrides: { flows: next } }))}
                    onHoldingsChange={(next) => replaceCondition(buildQuery({ overrides: { holdings: next } }))}
                    onHistoryChange={(next) => replaceCondition(buildQuery({ overrides: { history: next } }))}
                    onSharesChange={(next) => replaceCondition(buildQuery({ overrides: { shares: next } }))}
                    onOverlapChange={(next) => replaceCondition(buildQuery({ overrides: { overlap: next } }))}
                    onReverseChange={(next) => replaceCondition(buildQuery({ overrides: { reverse: next } }))}
                    onSimilarChange={(next) => replaceCondition(buildQuery({ overrides: { similar: next } }))}
                    onTab={handleTab}
                    onToggleBasket={toggleBasket}
                    onStock={(next) =>
                      pushNavigation(buildQuery({ overrides: { reverse: { ...reverseState, stock: next } } }))
                    }
                    onOpenFund={(next) =>
                      pushNavigation(
                        buildQuery({ code: next, tab: "holdings", keepTabParams: false }),
                        currentOrigin(),
                      )
                    }
                    onOpenShares={(next) =>
                      pushNavigation(
                        buildQuery({ code: next, tab: "shares", keepTabParams: false }),
                        currentOrigin(),
                      )
                    }
                    onOpenReverse={(stockCode) =>
                      pushNavigation(
                        buildQuery({
                          tab: "reverse",
                          keepTabParams: false,
                          overrides: { reverse: { stock: stockCode, hstyle: "all", order: null } },
                        }),
                        currentOrigin(),
                      )
                    }
                    onComparePair={handleComparePair}
                  />
                )}
              </>
            )}
          </div>
          {list !== null && (
            <BasketDock
              funds={list}
              basket={basket}
              basketNotice={basketNotice}
              onToggleBasket={toggleBasket}
              onClearBasket={clearBasket}
              onShowOverlap={() => pushNavigation(buildQuery({ tab: "overlap", code: null, keepTabParams: false }))}
            />
          )}
        </div>
      )}
    </PageFrame>
  );
}
