import { useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { useEtfFunds } from "../../api/etf";
import type { PhoneEtfFundTabId, PhoneEtfTabId } from "../phone-shell/routes";
import { BASKET_LIMIT, type DrillBackAction, parseBasket, TAB_IDS, type TabId, tabOf } from "./etfModel";
import { PhoneEtfView } from "./PhoneEtfView";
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

function readDrilldownFrom(state: unknown): DrilldownFrom | null {
  if (typeof state !== "object" || state === null || !("from" in state)) return null;
  const from = (state as { from: unknown }).from;
  if (typeof from !== "object" || from === null) return null;
  const candidate = from as { tab?: unknown; search?: unknown };
  if (typeof candidate.tab !== "string" || typeof candidate.search !== "string") return null;
  const tab = TAB_IDS.find((id) => id === candidate.tab);
  return tab === undefined ? null : { tab, search: candidate.search };
}

const PHONE_TAB_LABEL: Readonly<Record<TabId, string>> = {
  holdings: "구성",
  history: "바뀐 종목",
  shares: "좌수 · 자금",
  accumulation: "함께 산 종목",
  flows: "자금 흐름",
  overlap: "비교",
  similar: "유사 ETF",
  reverse: "목록",
};

export function PhoneEtfPage() {
  const funds = useEtfFunds();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const [basketNotice, setBasketNotice] = useState<string | null>(null);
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

  const effectiveTab: TabId = rawTab !== null ? tabOf(rawTab) : code !== null ? "holdings" : "accumulation";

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
  const drillBack: DrillBackAction | null = useMemo(() => {
    if (drillFrom === null) return null;
    return {
      label: PHONE_TAB_LABEL[drillFrom.tab],
      onBack: () => {
        setParams(new URLSearchParams(drillFrom.search), { state: null });
      },
    };
  }, [drillFrom, setParams]);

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
      onHistoryChange={(next) => replaceCondition(buildQuery({ overrides: { history: next } }))}
      onSharesChange={(next) => replaceCondition(buildQuery({ overrides: { shares: next } }))}
      onOverlapChange={(next) => replaceCondition(buildQuery({ overrides: { overlap: next } }))}
      onReverseChange={(next) => replaceCondition(buildQuery({ overrides: { reverse: next } }))}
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
    />
  );
}
