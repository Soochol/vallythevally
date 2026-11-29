import { useId, useState, useSyncExternalStore } from "react";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { etfAccumulationQuery, useEtfFunds } from "../../api/etf";
import type { EtfAccumulation } from "../../api/generated/EtfAccumulation";
import type { EtfDataStatus } from "../../api/generated/EtfDataStatus";
import type { EtfFlowRanking } from "../../api/generated/EtfFlowRanking";
import type { EtfFundDetail } from "../../api/generated/EtfFundDetail";
import type { EtfSharesSeries } from "../../api/generated/EtfSharesSeries";
import type { EtfSharesStatus } from "../../api/generated/EtfSharesStatus";
import type { EtfStockHolders } from "../../api/generated/EtfStockHolders";
import { useMediaQuery } from "../../lib/media";
import { ErrorState } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import { BasketDock } from "./BasketDock";
import { EtfDetail } from "./EtfDetail";
import { EtfList } from "./EtfList";
import { Notice } from "./EtfStates";
import type { OverlapPair } from "./OverlapTab";
import { tabOf } from "./ScopeBar";
import {
  BASKET_LIMIT,
  NO_FILTER,
  type FundFilter,
  type FundSort,
  type TabId,
  isGlobalTab,
  isMarketTab,
  parseBasket,
} from "./etfModel";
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
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<FundFilter>(NO_FILTER);
  const [sort, setSort] = useState<FundSort>("name");
  const [basketNotice, setBasketNotice] = useState<string | null>(null);
  const [overlapPair, setOverlapPair] = useState<OverlapPair | null>(null);
  const [railPref, setRailPref] = useState<RailPref>(() => readRailPref());
  const narrow = useMediaQuery(NARROW_QUERY);
  const railId = useId();
  const code = params.get("code");
  const rawTab = params.get("tab");
  const basket = parseBasket(params.get("basket"));
  const stock = params.get("stock");
  const pair = params.get("pair");
  const list = funds.data?.funds ?? null;
  const selected = list?.find((fund) => fund.code === code) ?? null;

  const defaultLanding = code === null && rawTab === null;
  const defaultAcc = useQuery({ ...etfAccumulationQuery(5, "active"), enabled: defaultLanding });
  const fallbackToFirstFund =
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

  const go = (next: {
    code?: string | null;
    tab?: TabId | null;
    basket?: readonly string[];
    stock?: string | null;
    pair?: string | null;
  }) => {
    const targetCode = next.code === undefined ? code : next.code;
    const targetTab = next.tab === undefined ? rawTab : next.tab;
    const targetBasket = next.basket ?? basket;
    const targetStock = next.stock === undefined ? stock : next.stock;
    const targetPair = next.pair === undefined ? (next.code === undefined ? pair : null) : next.pair;
    const query = new URLSearchParams();
    if (targetCode !== null) query.set("code", targetCode);
    if (targetTab !== null) query.set("tab", targetTab);
    if (targetBasket.length > 0) query.set("basket", targetBasket.join(","));
    if (targetStock !== null) query.set("stock", targetStock);
    if (targetPair !== null) query.set("pair", targetPair);
    setParams(query);
  };

  const toggleBasket = (next: string) => {
    if (basket.includes(next)) {
      setBasketNotice(null);
      if (overlapPair !== null && (overlapPair.rowCode === next || overlapPair.columnCode === next)) {
        setOverlapPair(null);
      }
      go({ basket: basket.filter((entry) => entry !== next) });
    } else if (basket.length >= BASKET_LIMIT) {
      setBasketNotice(`비교 바구니는 ${BASKET_LIMIT}개까지 담을 수 있습니다. 하나를 빼고 담으세요`);
    } else {
      setBasketNotice(null);
      go({ basket: [...basket, next] });
    }
  };

  const clearBasket = () => {
    setBasketNotice(null);
    setOverlapPair(null);
    go({ basket: [] });
  };

  const handleSelectFund = (next: string) => {
    setOverlapPair(null);
    const nextTab: TabId =
      effectiveTab === "flows"
        ? "shares"
        : effectiveTab === "history" || effectiveTab === "similar" || effectiveTab === "shares"
          ? effectiveTab
          : "holdings";
    go({ code: next, tab: nextTab });
  };

  const handleComparePair = (codeA: string, codeB: string) => {
    setBasketNotice(null);
    setOverlapPair({ rowCode: codeA, columnCode: codeB });
    go({ code: null, tab: "overlap", basket: [codeA, codeB] });
  };

  const handleTab = (next: TabId) => {
    if (next !== "overlap") setOverlapPair(null);
    if (!isGlobalTab(next) && selected === null && !(next === "shares" && code !== null)) {
      if (railPref === "closed") {
        setRailPref("open");
        writeRailPref("open");
      }
      go({ tab: next });
      return;
    }
    go({ tab: next });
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

  return (
    <PageFrame
      title="ETF"
      fresh={{ failed: freshnessFund?.status.refreshFailed === true }}
      freshness={
        <Freshness
          status={freshnessFund?.status ?? null}
          fundCode={effectiveFund?.code ?? code}
          stockCode={stock}
        />
      }
    >
      {funds.isError ? (
        <ErrorState message="ETF 목록을 불러오지 못했습니다" retry={() => void funds.refetch()} />
      ) : (
        <div
          className="etf-layout"
          data-view={detailOpen ? "detail" : "list"}
          data-rail={desktopRailOpen ? "open" : "closed"}
        >
          {showRail && (
            <EtfList
              id={railId}
              funds={list}
              selected={effectiveFund?.code ?? code}
              filter={filter}
              sort={sort}
              onFilter={setFilter}
              onSort={setSort}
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
                    onClick={() => {
                      setOverlapPair(null);
                      go({ code: null, tab: null });
                    }}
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
                    stock={stock}
                    pair={pair}
                    overlapPair={overlapPair}
                    railOpen={desktopRailOpen}
                    railId={railId}
                    onToggleRail={toggleRail}
                    onPair={(next) => go({ pair: next })}
                    onTab={handleTab}
                    onToggleBasket={toggleBasket}
                    onStock={(next) => go({ stock: next })}
                    onOpenFund={(next) => {
                      setOverlapPair(null);
                      go({ code: next, tab: "holdings" });
                    }}
                    onOpenShares={(next) => {
                      setOverlapPair(null);
                      go({ code: next, tab: "shares" });
                    }}
                    onOpenReverse={(stockCode) => {
                      setOverlapPair(null);
                      go({ tab: "reverse", stock: stockCode });
                    }}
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
              onShowOverlap={() => {
                setOverlapPair(null);
                go({ tab: "overlap", code: null });
              }}
            />
          )}
        </div>
      )}
    </PageFrame>
  );
}
