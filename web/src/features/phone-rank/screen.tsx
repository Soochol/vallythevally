import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Market } from "../../api/generated/Market";
import type { NetDirection } from "../../api/generated/NetDirection";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingMarket } from "../../api/generated/RankingMarket";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import { useSymbolInfos } from "../../api/queries";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { liveQuoteOf, liveTradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook, whaleBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import {
  ChevronIcon,
  ProgramIcon,
  RankingIcon,
  TrendDownIcon,
  TrendUpIcon,
  WhaleIcon,
} from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import {
  PhoneBottomBar,
  type PhoneBottomBarItems,
  PhoneHeaderPortal,
  type PhoneScreenProps,
  usePhoneLive,
  usePhoneShellStore,
} from "../phone-shell";
import {
  EmptyState,
  ErrorState,
  panelDomId,
  PhoneStockRow,
  Skeleton,
  tabDomId,
} from "../phone-ui";
import { useRankingFeed } from "../ranking/useRankingFeed";
import { rankingKindOn } from "../status/marketFeed";
import { useServerTime } from "../status/useServerTime";
import {
  buildRankQuery,
  buildWhaleRankingRows,
  formatRankingFreshness,
  formatRankRowSubtext,
  formatWhaleRowSubtext,
  isRankSlice,
  marketForRankSlice,
  RANK_LIST_LIMIT,
  RANK_NOT_PREPARED_TEXT,
  RANK_UNLISTED_TEXT,
  type RankSliceId,
  type RankWhaleRow,
  selectRankQuoteCodes,
} from "./rankModel";
import "./phoneRank.css";

const NOOP = () => {};
const NOOP_SUBSCRIBE = () => () => {};
const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);

const MARKET_CHOICES_ALL: readonly { readonly value: RankingMarket; readonly label: string }[] = [
  { value: "all", label: "전체 시장" },
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const MARKET_CHOICES_TWO: readonly { readonly value: Market; readonly label: string }[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const PROGRAM_DIRECTION_CHOICES: readonly {
  readonly value: NetDirection;
  readonly label: string;
}[] = [
  { value: "netBuy", label: "순매수" },
  { value: "netSell", label: "순매도" },
];

const RANK_BOTTOM_TABS: PhoneBottomBarItems<RankSliceId> = [
  { id: "tradeAmount", label: "거래대금", icon: <RankingIcon size={20} /> },
  { id: "gainers", label: "상승", icon: <TrendUpIcon size={20} /> },
  { id: "losers", label: "하락", icon: <TrendDownIcon size={20} /> },
  { id: "whale", label: "고래", icon: <WhaleIcon size={20} /> },
  { id: "program", label: "프로그램", icon: <ProgramIcon size={20} /> },
];

function useRankQuoteLease(active: boolean, codes: readonly SymbolCode[]): void {
  useEffect(() => {
    if (!active || codes.length === 0) return;
    return quoteBook.lease(codes);
  }, [active, codes]);
}

function useLiveQuote(code: SymbolCode) {
  const entry = useSyncExternalStore(
    useCallback((listener) => quoteBook.subscribe(code, listener), [code]),
    () => quoteBook.get(code),
    () => quoteBook.get(code),
  );
  return liveQuoteOf(entry);
}

function RankStandardRow({
  slice,
  row,
  kind,
  onSelect,
}: {
  readonly slice: Exclude<RankSliceId, "whale">;
  readonly row: RankingRow;
  readonly kind?: SymbolKind;
  readonly onSelect: (row: RankingRow) => void;
}) {
  const liveQuote = useLiveQuote(row.code);
  const subText = formatRankRowSubtext(slice, row, liveQuote);

  return (
    <PhoneStockRow
      rank={row.rank}
      code={row.code}
      name={row.name}
      kind={kind}
      subText={subText}
      quote={liveQuote}
      price={liveQuote?.price ?? row.price}
      changeRate={liveQuote?.changeRate ?? row.changeRate}
      expected={liveQuote?.source === "expected"}
      data-rank-symbol={row.code}
      onClick={() => onSelect(row)}
    />
  );
}

function RankWhaleStockRow({
  row,
  kind,
  onSelect,
}: {
  readonly row: RankWhaleRow;
  readonly kind?: SymbolKind;
  readonly onSelect: (row: RankWhaleRow) => void;
}) {
  const liveQuote = useLiveQuote(row.code);

  return (
    <PhoneStockRow
      rank={row.rank}
      code={row.code}
      name={row.name}
      kind={kind}
      subText={formatWhaleRowSubtext(row)}
      quote={liveQuote}
      price={liveQuote?.price ?? row.price}
      changeRate={liveQuote?.changeRate ?? null}
      expected={liveQuote?.source === "expected"}
      data-rank-symbol={row.code}
      onClick={() => onSelect(row)}
    />
  );
}

function RankFilterControl({
  slice,
  market,
  programDirection,
  onMarketChange,
  onProgramDirectionChange,
}: {
  readonly slice: Exclude<RankSliceId, "whale">;
  readonly market: Market | RankingMarket;
  readonly programDirection: NetDirection;
  readonly onMarketChange: (next: RankingMarket) => void;
  readonly onProgramDirectionChange: (next: NetDirection) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  const isProgram = slice === "program";
  const marketLabel =
    market === "kospi" ? "코스피" : market === "kosdaq" ? "코스닥" : "전체 시장";
  const directionLabel = programDirection === "netSell" ? "순매도" : "순매수";
  const triggerLabel = isProgram ? `${marketLabel} · ${directionLabel}` : marketLabel;

  const items: MenuItem[] = isProgram
    ? [
        { kind: "heading", label: "시장" },
        ...MARKET_CHOICES_TWO.map(
          (choice): MenuItem => ({
            kind: "radio",
            label: choice.label,
            value: choice.value,
            checked: market === choice.value,
            onSelect: () => onMarketChange(choice.value),
          }),
        ),
        { kind: "separator" },
        { kind: "heading", label: "방향" },
        ...PROGRAM_DIRECTION_CHOICES.map(
          (choice): MenuItem => ({
            kind: "radio",
            label: choice.label,
            value: choice.value,
            checked: programDirection === choice.value,
            onSelect: () => onProgramDirectionChange(choice.value),
          }),
        ),
      ]
    : MARKET_CHOICES_ALL.map(
        (choice): MenuItem => ({
          kind: "radio",
          label: choice.label,
          value: choice.value,
          checked: market === choice.value,
          onSelect: () => onMarketChange(choice.value),
        }),
      );

  return (
    <div ref={rootRef} className="phone-rank-filter-wrap">
      <button
        ref={buttonRef}
        type="button"
        className="phone-rank-filter-trigger"
        data-testid="rank-filter-trigger"
        aria-label={`순위 조건: ${triggerLabel}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{triggerLabel}</span>
        <ChevronIcon size={14} />
      </button>
      {open && (
        <Menu
          label="순위 조건"
          items={items}
          onClose={close}
          root={rootRef}
          className="fixed max-h-[70vh] overflow-auto"
        />
      )}
    </div>
  );
}

export default function PhoneRankScreen({
  active,
  scrollRef,
  section,
  onOpenStock,
  onSetSection,
}: PhoneScreenProps) {
  const tabPrefix = useId();
  const { live: liveActive, resumeCount } = usePhoneLive();
  const storedRankTab = usePhoneShellStore((state) => state.rankTab);
  const setRankTab = usePhoneShellStore((state) => state.setRankTab);
  const venue = useUiStore((state) => state.prefs.venue);
  const link = useFeedLink();
  const source = useMarketSource();
  const connected = link === null || link.state === "connected";
  const nowSeconds = useServerTime();

  const [market, setMarket] = useState<RankingMarket>("all");
  const [programDirection, setProgramDirection] = useState<NetDirection>("netBuy");
  const prevResumeRef = useRef(resumeCount);

  const appliedSectionRef = useRef<string | null>(null);
  const activeSlice: RankSliceId =
    isRankSlice(section) && section !== appliedSectionRef.current ? section : storedRankTab;
  const isWhale = activeSlice === "whale";

  useEffect(() => {
    if (!active) {
      if (section !== appliedSectionRef.current) {
        appliedSectionRef.current = section;
      }
      return;
    }
    if (section === appliedSectionRef.current) return;
    appliedSectionRef.current = section;
    if (isRankSlice(section)) {
      setRankTab(section);
    }
  }, [active, section, setRankTab]);

  const handleSliceChange = useCallback(
    (next: RankSliceId) => {
      setRankTab(next);
      onSetSection(next);
    },
    [setRankTab, onSetSection],
  );

  const ranking = useMemo<Ranking>(() => {
    const targetSlice = isWhale ? "tradeAmount" : activeSlice;
    return buildRankQuery(targetSlice, venue, market, programDirection);
  }, [isWhale, activeSlice, venue, market, programDirection]);

  const kindOn = isWhale ? true : rankingKindOn(source, ranking.kind);
  const feedEnabled = !isWhale && connected && kindOn;
  const feed = useRankingFeed(ranking, feedEnabled, liveActive, NOOP, !liveActive);
  const retryFeed = feed.retry;
  const feedStateRef = useRef({
    page: feed.page,
    error: feed.error,
    notPrepared: feed.notPrepared,
  });
  feedStateRef.current = {
    page: feed.page,
    error: feed.error,
    notPrepared: feed.notPrepared,
  };

  useEffect(() => {
    if (!liveActive) return;
    if (resumeCount === prevResumeRef.current) return;
    prevResumeRef.current = resumeCount;
    if (!feedEnabled) return;
    const { page, error, notPrepared } = feedStateRef.current;
    if (page !== null || (error !== null && !notPrepared)) {
      retryFeed();
    }
  }, [resumeCount, feedEnabled, liveActive, retryFeed]);

  const whaleSubscribe = isWhale && liveActive ? subscribeWhaleBook : NOOP_SUBSCRIBE;
  const whaleSnapshot = useSyncExternalStore(
    whaleSubscribe,
    () => whaleBook.getSnapshot(),
    () => whaleBook.getSnapshot(),
  );

  const whaleSymbolCodes = useMemo<readonly SymbolCode[]>(() => {
    if (!isWhale) return [];
    const seen = new Set<SymbolCode>();
    for (const symbol of whaleSnapshot.summaries.keys()) seen.add(symbol);
    for (const ev of whaleSnapshot.events) seen.add(ev.symbol);
    return [...seen];
  }, [isWhale, whaleSnapshot.summaries, whaleSnapshot.events]);

  const shownRankingRows = useMemo(
    () => (feed.page?.rows ?? []).slice(0, RANK_LIST_LIMIT),
    [feed.page?.rows],
  );

  const infoCodes = useMemo<readonly SymbolCode[]>(() => {
    if (isWhale) return whaleSymbolCodes;
    return shownRankingRows.map((row) => row.code);
  }, [isWhale, whaleSymbolCodes, shownRankingRows]);

  const symbolInfos = useSymbolInfos(infoCodes);
  const symbolInfoMap = useMemo(() => {
    const map = new Map<SymbolCode, { readonly name: string; readonly kind: SymbolKind }>();
    for (const info of symbolInfos) {
      map.set(info.code, { name: info.name, kind: info.kind });
    }
    return map;
  }, [symbolInfos]);

  const shownWhaleRows = useMemo(
    () =>
      isWhale
        ? buildWhaleRankingRows(
            whaleSnapshot.events,
            whaleSnapshot.summaries,
            (code) => symbolInfoMap.get(code)?.name ?? code,
          ).slice(0, RANK_LIST_LIMIT)
        : [],
    [isWhale, whaleSnapshot.events, whaleSnapshot.summaries, symbolInfoMap],
  );

  const quoteCodes = useMemo(
    () =>
      isWhale
        ? selectRankQuoteCodes(shownWhaleRows, RANK_LIST_LIMIT)
        : selectRankQuoteCodes(shownRankingRows, RANK_LIST_LIMIT),
    [isWhale, shownWhaleRows, shownRankingRows],
  );

  const leaseActive = liveActive && connected;
  useRankQuoteLease(leaseActive, quoteCodes);

  const handleRankingRowClick = useCallback(
    (row: RankingRow) => {
      if (!row.listed) {
        useSelectionStore.getState().showToast(RANK_UNLISTED_TEXT);
        return;
      }
      const listSymbols = shownRankingRows
        .filter((item) => item.listed)
        .map((item) => item.code);
      const live = liveTradedQuoteOf(quoteBook.get(row.code));
      onOpenStock(row.code, {
        context: {
          listSymbols,
          previewName: row.name,
          previewPrice: live?.price ?? row.price ?? undefined,
          previewChangeRate: live?.changeRate ?? row.changeRate ?? undefined,
        },
      });
    },
    [shownRankingRows, onOpenStock],
  );

  const handleWhaleRowClick = useCallback(
    (row: RankWhaleRow) => {
      const listSymbols = shownWhaleRows.map((item) => item.code);
      const live = liveTradedQuoteOf(quoteBook.get(row.code));
      onOpenStock(row.code, {
        context: {
          listSymbols,
          previewName: row.name,
          previewPrice: live?.price ?? row.price ?? undefined,
          previewChangeRate: live?.changeRate,
        },
      });
    },
    [shownWhaleRows, onOpenStock],
  );

  const renderedRowCount = isWhale ? shownWhaleRows.length : shownRankingRows.length;
  const hasRows = renderedRowCount > 0;
  const freshnessText = !hasRows
    ? null
    : formatRankingFreshness(
        isWhale ? (shownWhaleRows[0]?.lastAt ?? null) : (feed.page?.fetchedAt ?? null),
        nowSeconds,
      );

  const activeMarket = marketForRankSlice(activeSlice, market);

  const renderBody = () => {
    if (!connected) {
      return (
        <EmptyState kind="none" title="연결 안 됨">
          시세에 연결되면 순위를 불러옵니다.
        </EmptyState>
      );
    }

    if (isWhale) {
      if (!whaleSnapshot.initialized && whaleSnapshot.events.length === 0) {
        return <EmptyState kind="waiting" title="고래 체결을 기다리는 중입니다" />;
      }
      if (whaleSnapshot.availability !== "ready" && shownWhaleRows.length === 0) {
        return <EmptyState kind="none" title="실시간 아님" />;
      }
      if (shownWhaleRows.length === 0) {
        return <EmptyState kind="none" title="고래 체결이 없습니다" />;
      }
      return shownWhaleRows.map((row) => (
        <RankWhaleStockRow
          key={row.code}
          row={row}
          kind={symbolInfoMap.get(row.code)?.kind}
          onSelect={handleWhaleRowClick}
        />
      ));
    }

    if (!kindOn) {
      return <EmptyState kind="none" title="이 순위는 볼 수 없습니다" />;
    }

    if (feed.page === null && feed.notPrepared) {
      return <EmptyState kind="none" title={RANK_NOT_PREPARED_TEXT} />;
    }

    if (feed.page === null && feed.error !== null) {
      return <ErrorState message="순위를 받지 못했습니다" retry={feed.retry} />;
    }

    if (feed.page === null) {
      return <Skeleton label="순위를 불러오는 중" shape="row" rows={8} />;
    }

    if (shownRankingRows.length === 0) {
      return <EmptyState kind="none" title="순위가 비어 있습니다" />;
    }

    return shownRankingRows.map((row) => (
      <RankStandardRow
        key={`${row.rank}-${row.code}`}
        slice={activeSlice}
        row={row}
        kind={symbolInfoMap.get(row.code)?.kind}
        onSelect={handleRankingRowClick}
      />
    ));
  };

  return (
    <div
      className="phone-shell-screen phone-rank"
      data-phone-screen="rank"
      data-rank-slice={activeSlice}
      data-rank-rendered-rows={renderedRowCount}
      data-rank-quote-leases={leaseActive ? quoteCodes.length : 0}
    >
      <PhoneHeaderPortal
        owner="rank"
        active={active}
        statusSlot={
          freshnessText !== null ? (
            <span className="phone-rank-status" data-testid="rank-freshness">
              <span className="phone-rank-dot" aria-hidden="true" />
              <span>{freshnessText}</span>
            </span>
          ) : null
        }
        actions={
          !isWhale ? (
            <RankFilterControl
              slice={activeSlice}
              market={activeMarket}
              programDirection={programDirection}
              onMarketChange={setMarket}
              onProgramDirectionChange={setProgramDirection}
            />
          ) : null
        }
      />

      <div ref={scrollRef} className="phone-shell-scroll phone-rank-scroll">
        {!isWhale && feed.page !== null && feed.failure !== null && (
          <div role="status" className="phone-rank-notice">
            실시간 아님 · 갱신하지 못했습니다
          </div>
        )}
        <div
          id={panelDomId(tabPrefix, activeSlice)}
          role="tabpanel"
          aria-labelledby={tabDomId(tabPrefix, activeSlice)}
          className="phone-rank-list"
        >
          {renderBody()}
        </div>
      </div>

      <PhoneBottomBar
        label="순위 하단 메뉴"
        idPrefix={tabPrefix}
        items={RANK_BOTTOM_TABS}
        activeId={activeSlice}
        onSelect={handleSliceChange}
      />
    </div>
  );
}
