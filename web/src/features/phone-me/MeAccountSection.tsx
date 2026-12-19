import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useOrdersStatus } from "../../session/system";
import { formatPercent, formatPrice } from "../../lib/format";
import { usePublicMode } from "../../api/serverMode";
import type { WatchQuote } from "../../stores/quoteBook";
import { quoteBook, useRealtimeStore } from "../../stores/realtime";
import { formatFillTime, profitText, profitTone, signedWonText } from "../order/holdingSummary";
import { fetchBalance, fetchOpenOrders } from "../order/orderApi";
import { openOrderPriceText } from "../order/orderRules";
import { useOrderAccount } from "../order/useOrderAccount";
import { ORDER_READ_RETRY } from "../order/orderRefresh";
import { ORDER_QUERY_KEY } from "../order/useOrderWrites";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import { usePhoneSubscription } from "../phone-shell/usePhoneVisibility";
import {
  Badge,
  EmptyState,
  ErrorState,
  PHONE_MAX_QUOTE_SUBSCRIPTIONS,
  PhoneTable,
  type PhoneTableColumn,
  type PhoneTableSort,
  Skeleton,
} from "../phone-ui";
import {
  ACCOUNT_UNAVAILABLE_TEXT,
  type AccountHoldingRow,
  buildAccountSummaryView,
  type HoldingSortKey,
  isPersonalEngineReachable,
  neutralAccountLabel,
  selectVisibleHoldingCodes,
  sortAccountHoldings,
} from "./meAccountModel";

export interface MeAccountSectionProps {
  readonly active: boolean;
  readonly liveActive: boolean;
  readonly onOpenStock: (symbol: string) => void;
}

const EMPTY_QUOTES = new Map<string, WatchQuote>();
const EMPTY_VISIBLE_CODES: ReadonlySet<string> = new Set();
const WEIGHT_MAX_PCT = 100;

function useLeasedWatchQuotes(codes: readonly string[]): ReadonlyMap<string, WatchQuote> {
  const codesKey = codes.join("\0");
  const snapshotRef = useRef<{ readonly key: string; readonly map: ReadonlyMap<string, WatchQuote> }>({
    key: "",
    map: EMPTY_QUOTES,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (codesKey === "") return () => {};
      const list = codesKey.split("\0");
      const unsubs = list.map((code) => quoteBook.subscribe(code, onStoreChange));
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [codesKey],
  );

  const getSnapshot = useCallback((): ReadonlyMap<string, WatchQuote> => {
    if (codesKey === "") return EMPTY_QUOTES;
    const list = codesKey.split("\0");
    const prev = snapshotRef.current;
    if (prev.key === codesKey) {
      let unchanged = prev.map.size === list.length;
      if (unchanged) {
        for (const code of list) {
          if (prev.map.get(code) !== quoteBook.get(code)) {
            unchanged = false;
            break;
          }
        }
      }
      if (unchanged) return prev.map;
    }
    const next = new Map<string, WatchQuote>();
    for (const code of list) {
      next.set(code, quoteBook.get(code));
    }
    snapshotRef.current = { key: codesKey, map: next };
    return next;
  }, [codesKey]);

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_QUOTES);
}

export function MeAccountSection({ active, liveActive, onOpenStock }: MeAccountSectionProps) {
  const publicMode = usePublicMode();
  const connection = useRealtimeStore((state) => state.connection);

  if (!isPersonalEngineReachable({ publicMode, connection })) {
    return (
      <div
        className="phone-me-section-body"
        data-testid="phone-me-account-section"
        data-leased-quotes="0"
        data-rendered-holdings="0"
      >
        <EmptyState kind="none" title={publicMode ? ACCOUNT_UNAVAILABLE_TEXT : "연결 안 됨"}>
          개인 엔진에 연결된 기기에서 보유 종목과 미체결 내역을 확인합니다.
        </EmptyState>
      </div>
    );
  }

  return (
    <MeAccountLocalSection
      active={active}
      liveActive={liveActive}
      onOpenStock={onOpenStock}
    />
  );
}

function MeAccountLocalSection({ active, liveActive, onOpenStock }: MeAccountSectionProps) {
  const density = usePhoneShellStore((state) => state.density);
  const ordersStatus = useOrdersStatus();
  const orderAccount = useOrderAccount();
  const accountOpen = orderAccount.current?.state === "on";
  const accountRef = orderAccount.current?.ref ?? null;
  const accountScope = accountRef ?? "none";

  const queriesEnabled = active && accountOpen;

  const balanceQuery = useQuery({
    queryKey: [...ORDER_QUERY_KEY, accountScope, "phone-balance"],
    queryFn: ({ signal }) => fetchBalance(accountRef, signal),
    enabled: queriesEnabled,
    staleTime: 0,
    ...ORDER_READ_RETRY,
  });

  const openOrdersQuery = useQuery({
    queryKey: [...ORDER_QUERY_KEY, accountScope, "phone-open"],
    queryFn: ({ signal }) => fetchOpenOrders(accountRef, signal),
    enabled: queriesEnabled,
    staleTime: 0,
    ...ORDER_READ_RETRY,
  });

  const [sort, setSort] = useState<PhoneTableSort<HoldingSortKey> | null>({
    key: "weight",
    direction: "desc",
  });
  const [visibleCodes, setVisibleCodes] = useState<ReadonlySet<string> | null>(() =>
    typeof IntersectionObserver === "undefined" ? null : EMPTY_VISIBLE_CODES,
  );
  const [tableContainer, setTableContainer] = useState<HTMLElement | null>(null);

  const initialOrderedCodes = useMemo(() => {
    if (balanceQuery.data === undefined) return [];
    const base = buildAccountSummaryView(balanceQuery.data, [], EMPTY_QUOTES);
    return sortAccountHoldings(base.holdings, sort).map((row) => ({ code: row.code }));
  }, [balanceQuery.data, sort]);

  const leasedCodes = useMemo(
    () => selectVisibleHoldingCodes(initialOrderedCodes, visibleCodes, PHONE_MAX_QUOTE_SUBSCRIPTIONS),
    [initialOrderedCodes, visibleCodes],
  );

  const leasedKey = leasedCodes.join("\0");
  const subscribeHoldings = useCallback(() => {
    if (leasedKey === "") return () => {};
    return quoteBook.lease(leasedKey.split("\0"), { front: true });
  }, [leasedKey]);

  usePhoneSubscription(active && liveActive && accountOpen && leasedCodes.length > 0, subscribeHoldings);

  const watchQuotes = useLeasedWatchQuotes(active && liveActive && accountOpen ? leasedCodes : []);

  const summary = useMemo(() => {
    if (balanceQuery.data === undefined) return null;
    return buildAccountSummaryView(
      balanceQuery.data,
      openOrdersQuery.data?.orders ?? [],
      watchQuotes,
    );
  }, [balanceQuery.data, openOrdersQuery.data?.orders, watchQuotes]);

  const sortedHoldings = useMemo(
    () => (summary === null ? [] : sortAccountHoldings(summary.holdings, sort)),
    [summary, sort],
  );

  const holdingsSignature = sortedHoldings.map((row) => row.code).join(",");

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setVisibleCodes(null);
      return;
    }
    if (!tableContainer || holdingsSignature === "") {
      setVisibleCodes(EMPTY_VISIBLE_CODES);
      return;
    }
    const rows = [...tableContainer.querySelectorAll<HTMLElement>("tbody tr[data-row]")];
    if (rows.length === 0) {
      setVisibleCodes(EMPTY_VISIBLE_CODES);
      return;
    }

    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const code = entry.target.getAttribute("data-row");
          if (!code) continue;
          if (entry.isIntersecting) visible.add(code);
          else visible.delete(code);
        }
        setVisibleCodes(new Set(visible));
      },
      { threshold: 0.01 },
    );
    for (const row of rows) observer.observe(row);
    return () => observer.disconnect();
  }, [tableContainer, holdingsSignature]);

  const columns = useMemo<readonly [PhoneTableColumn<AccountHoldingRow, HoldingSortKey>, ...PhoneTableColumn<AccountHoldingRow, HoldingSortKey>[]]>(
    () => [
      {
        key: "name",
        label: "보유 종목",
        align: "left",
        sortable: true,
        defaultSort: "asc",
        render: (row) => <span data-symbol-name="true">{row.name}</span>,
      },
      {
        key: "profit",
        label: "평가손익",
        numeric: true,
        sortable: true,
        render: (row) => (
          <span className="phone-me-cell-tone" data-tone={profitTone(row.evaluationProfit)}>
            {profitText(row.holding, "won")}
          </span>
        ),
      },
      {
        key: "rate",
        label: "수익률",
        numeric: true,
        sortable: true,
        render: (row) => {
          const pct = row.profitRatePct;
          if (pct === null) return "—";
          const tone = profitTone(pct);
          const arrow = pct > 0 ? "▲ " : pct < 0 ? "▼ " : "";
          return (
            <span className="phone-me-rate-pill" data-tone={tone}>
              {arrow}
              {formatPercent(pct)}
            </span>
          );
        },
      },
      {
        key: "qty",
        label: "수량",
        numeric: true,
        sortable: true,
        render: (row) => row.quantity.toLocaleString("ko-KR"),
      },
      {
        key: "avg",
        label: "평단",
        numeric: true,
        sortable: true,
        render: (row) => formatPrice(row.averagePrice, false),
      },
      {
        key: "weight",
        label: "비중",
        numeric: true,
        sortable: true,
        render: (row) => (
          <span className="phone-me-weight-wrap">
            <span className="phone-me-weight-bar" aria-hidden="true">
              <i style={{ width: `${Math.min(WEIGHT_MAX_PCT, Math.max(0, row.weightPct)).toFixed(1)}%` }} />
            </span>
            <span className="phone-me-weight-num">{row.weightPct.toFixed(0)}%</span>
          </span>
        ),
      },
    ],
    [],
  );

  const activeLeasedCount = active && liveActive && accountOpen ? leasedCodes.length : 0;

  if ((ordersStatus.isPending && orderAccount.current === null) || (accountOpen && balanceQuery.isPending && summary === null)) {
    return (
      <div
        className="phone-me-section-body"
        data-testid="phone-me-account-section"
        data-leased-quotes="0"
        data-rendered-holdings="0"
      >
        <Skeleton shape="card" rows={4} />
      </div>
    );
  }

  if (!accountOpen) {
    return (
      <div
        className="phone-me-section-body"
        data-testid="phone-me-account-section"
        data-leased-quotes="0"
        data-rendered-holdings="0"
      >
        <EmptyState kind="none" title={ACCOUNT_UNAVAILABLE_TEXT}>
          설정에서 계좌 조회를 켜면 보유 종목과 미체결 내역을 확인합니다.
        </EmptyState>
      </div>
    );
  }

  if (balanceQuery.isError && summary === null) {
    return (
      <div
        className="phone-me-section-body"
        data-testid="phone-me-account-section"
        data-leased-quotes="0"
        data-rendered-holdings="0"
      >
        <ErrorState
          message="계좌 자료를 불러오지 못했습니다"
          retry={() => {
            void balanceQuery.refetch();
            void openOrdersQuery.refetch();
          }}
        />
      </div>
    );
  }

  if (summary === null) {
    return (
      <div
        className="phone-me-section-body"
        data-testid="phone-me-account-section"
        data-leased-quotes="0"
        data-rendered-holdings="0"
      >
        <EmptyState kind="none" title={ACCOUNT_UNAVAILABLE_TEXT} />
      </div>
    );
  }

  const totalTone = profitTone(summary.totalProfit);
  const totalArrow = summary.totalProfit > 0 ? "▲ " : summary.totalProfit < 0 ? "▼ " : "";
  const accountLabel = neutralAccountLabel(orderAccount.current?.tail ?? null);

  return (
    <div
      className="phone-me-section-body"
      data-testid="phone-me-account-section"
      data-leased-quotes={String(activeLeasedCount)}
      data-rendered-holdings={String(sortedHoldings.length)}
    >
      <section className="phone-me-bal-card" aria-label="계좌 요약" data-testid="phone-me-balance-hero">
        <div className="phone-me-bal-meta">
          <span className="phone-me-bal-label">총 평가 · {accountLabel}</span>
          <Badge tone="neutral">보기만</Badge>
        </div>
        <strong className="phone-me-bal-total num">{formatPrice(summary.totalEvaluation, false)}원</strong>
        <span className="phone-me-bal-profit num" data-tone={totalTone}>
          오늘 {signedWonText(summary.totalProfit)}
          {summary.totalReturnPct !== null && (
            <>
              {" · "}
              {totalArrow}
              {formatPercent(summary.totalReturnPct)}
            </>
          )}
        </span>
      </section>

      <section className="phone-me-block" aria-label="보유 종목" ref={setTableContainer} data-testid="phone-me-holdings">
        <div className="phone-me-block-head">
          <h2 className="phone-me-block-title">보유 종목</h2>
          <span className="phone-me-block-sub">{sortedHoldings.length}종목 · 보기만</span>
        </div>
        <PhoneTable<AccountHoldingRow, HoldingSortKey>
          columns={columns}
          rows={sortedHoldings}
          getRowKey={(row) => row.code}
          density={density}
          sort={sort}
          onSortChange={setSort}
          onRowClick={(row) => onOpenStock(row.code)}
          emptyTitle="보유 종목이 없습니다"
          emptyKind="none"
          ariaLabel="보유 종목 표"
        />
      </section>

      <section className="phone-me-block" aria-label="미체결 목록" data-testid="phone-me-open-orders">
        <div className="phone-me-block-head">
          <h2 className="phone-me-block-title">미체결</h2>
          <span className="phone-me-block-sub">{summary.openOrders.length}건 · 보기만</span>
        </div>
        {summary.openOrders.length === 0 ? (
          <EmptyState kind="none" title="미체결 내역이 없습니다" />
        ) : (
          <ul className="phone-me-list">
            {summary.openOrders.map((order) => (
              <li
                key={order.orderNo}
                className="phone-me-list-row phone-me-list-row-static"
                data-testid="phone-me-open-order-row"
              >
                <span className="phone-me-row-main">
                  <span className="phone-me-open-title">
                    <b className="phone-me-row-name">{order.name}</b>
                    <span className="phone-me-side-tag" data-side={order.side}>
                      {order.side === "buy" ? "▲ 매수" : "▼ 매도"}
                    </span>
                  </span>
                  <span className="phone-me-row-sub num">{formatFillTime(order.orderedAt)}</span>
                </span>
                <span className="phone-me-row-right num">
                  <span className="phone-me-row-val">
                    {openOrderPriceText(order, (price) => formatPrice(price, false))} × {order.openQuantity.toLocaleString("ko-KR")}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
