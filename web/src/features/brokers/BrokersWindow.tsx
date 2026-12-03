import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { WindowId } from "../../layout/kinds";
import { formatPrice, MINUS } from "../../lib/format";
import { type BrokerBoardScope, type BrokerCards, type BrokerView, useLayoutStore } from "../../stores/layout";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { REPLAY_ARCHIVE_TITLE, ReplayStrip, type ReplayStripView } from "../book-replay/ReplayStrip";
import { REPLAY_REASON } from "../book-replay/replay";
import { useBookReplayEnabled, useWorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { useTickReplayMatch } from "../tick-replay/scope";
import { MarketSymbolName } from "../market-window/MarketHead";
import { MarketStatusLine, MarketStatusSlot } from "../market-window/MarketStatusBar";
import { MarketWindowGate } from "../market-window/MarketWindowGate";
import { feedDownText } from "../market-window/feedStatus";
import { formatClock, formatQuantity, withSign } from "../market-window/format";
import { Segmented, type SegmentOption } from "../market-window/parts";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { pageOfPath } from "../page-rail/pages";
import { useWindowVisible } from "../workspace/windowVisibility";
import { BoardView } from "./BoardView";
import { DetailTable } from "./DetailTable";
import { ListView } from "./ListView";
import { TableView } from "./TableView";
import { TransferView } from "./TransferView";
import { boardAxis, brokerTracks, formatBrokerShare, TOP_BROKER_LIMIT, topBrokers, trackRuns, type BrokerTrack, type TrackRun } from "./board";
import { formatMonthDay, gapContaining, kstDateOf, priceAt } from "./history";
import { useBrokerDay, useBrokerMinuteBars } from "./useBrokerDay";
import "./brokers.css";

const VIEW_OPTIONS: readonly SegmentOption<BrokerView>[] = [
  { value: "board", label: "입체" },
  { value: "list", label: "거래원" },
  { value: "table", label: "기본" },
  { value: "transfer", label: "이동" },
];

const CARD_OPTIONS: readonly SegmentOption<BrokerCards>[] = [
  { value: "bars", label: "막대" },
  { value: "both", label: "복합" },
  { value: "numbers", label: "숫자" },
];

const EMPTY_RUNS: ReadonlyMap<string, readonly TrackRun[]> = new Map();
const EMPTY_TRACKS: readonly BrokerTrack[] = [];
const CLOCK_TICK_MS = 60_000;
const signedQuantity = (value: number) => withSign(value, formatQuantity(Math.abs(value)).replace("-", MINUS));
const signedTone = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : "none");

export function BrokersWindow({ id }: { id: WindowId }) {
  return <MarketWindowGate id={id}>{(code) => <BrokersBody key={code} id={id} code={code} />}</MarketWindowGate>;
}

function BrokersBody({ id, code }: { id: WindowId; code: SymbolCode }) {
  const tickMatch = useTickReplayMatch(id, code);
  const replayEnabled = useBookReplayEnabled(code, id);
  const replayCursor = useWorkspaceReplayCursor(code, id);
  const replayPointed = replayCursor.kind === "pointed";
  const replayInProgress = replayCursor.kind === "in_progress";
  const replayAt = replayPointed ? replayCursor.at : null;

  const [localCursor, setLocalCursor] = useState<UnixSeconds | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [clockTick, setClockTick] = useState(0);

  useEffect(() => {
    setLocalCursor(null);
  }, [replayEnabled, replayCursor.kind, replayAt]);

  const onWorkspace = (pageOfPath(useLocation().pathname) ?? "workspace") === "workspace";
  const windowVisible = useWindowVisible();
  const feedActive = onWorkspace && windowVisible;

  useEffect(() => {
    if (!feedActive) return;
    const timer = setInterval(() => setClockTick((tick) => tick + 1), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [feedActive]);

  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const nowMs = useMemo(() => serverNow(serverTimeOrigin), [serverTimeOrigin, clockTick, feedActive]);
  const today = kstDateOf(nowMs);

  const activeDate = replayPointed || replayInProgress ? replayCursor.date : today;
  const isToday = replayPointed
    ? replayCursor.isToday
    : replayInProgress
      ? replayCursor.date === today
      : true;
  const allowFallback = !replayPointed && !replayInProgress;
  const allowLiveFallback = !replayPointed && !replayInProgress;
  const brokerDayActive = feedActive && !replayInProgress;
  const brokerDayEnabled = !replayInProgress;
  const syncedCursor = replayPointed ? replayCursor.at : null;
  const effectiveCursor = localCursor ?? syncedCursor;

  const view = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "brokers" ? (win.view ?? "board") : "board";
  });
  const cards = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "brokers" ? (win.cards ?? "both") : "both";
  });
  const boardScope = useLayoutStore((s): BrokerBoardScope => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "brokers" ? (win.boardScope ?? "top") : "top";
  });
  const setBrokersView = useLayoutStore((s) => s.setBrokersView);
  const setBrokersCards = useLayoutStore((s) => s.setBrokersCards);
  const setBrokersBoardScope = useLayoutStore((s) => s.setBrokersBoardScope);

  const day = useBrokerDay(code, activeDate, isToday, brokerDayActive, allowFallback, allowLiveFallback, brokerDayEnabled);
  const isFallback = !replayPointed && !replayInProgress && day.mode === "fallback" && day.date !== null;
  const displayDate = isFallback ? day.date : activeDate;
  const displayIsToday = isToday && !isFallback;
  const grid = day.state.grid;
  const staleDay = day.mode === "collected" && day.date !== null && day.date !== activeDate;
  const replayLoading = replayPointed && (day.mode === "loading" || staleDay || day.fetching);
  const minuteBarsEnabled =
    !replayInProgress
    && (
      !replayPointed
      || selected !== null
      || localCursor !== null
      || view === "transfer"
      || (view === "board" && cards === "both" && !replayLoading && day.source !== "none")
    );
  const bars = useBrokerMinuteBars(code, displayDate, displayIsToday, brokerDayActive && day.source !== "store", minuteBarsEnabled);
  const uncollectedReason =
    day.coverage === "symbol_not_collected"
      ? REPLAY_REASON.symbolNotCollected
      : day.coverage === "day_not_collected"
        ? REPLAY_REASON.dayNotCollected
        : isToday
          ? REPLAY_REASON.symbolNotCollected
          : REPLAY_REASON.dayNotCollected;
  const displayCursor = staleDay ? null : effectiveCursor;
  const gaps = day.gaps;
  const activeGap = useMemo(() => gapContaining(gaps, displayCursor), [gaps, displayCursor]);
  const tracks = useMemo(() => brokerTracks(grid), [grid]);
  const top = useMemo(() => topBrokers(tracks, TOP_BROKER_LIMIT), [tracks]);
  const { totalAbs, topConcentration } = useMemo(() => {
    const shownAbs = top.shown.reduce((sum, track) => sum + Math.abs(track.cumulative ?? 0), 0);
    const total = shownAbs + top.rest.absTotal;
    return { totalAbs: total, topConcentration: total > 0 ? shownAbs / total : 0 };
  }, [top]);
  const runsByCode = useMemo(() => (view === "list" ? trackRuns(grid) : EMPTY_RUNS), [grid, view]);
  const axis = useMemo(
    () => boardAxis(grid.times, Math.floor(nowMs / 1000)),
    [grid.times, nowMs],
  );
  const selectedTrack = selected === null ? null : (tracks.find((track) => track.code === selected) ?? null);
  const shownTime = replayInProgress || replayLoading ? null : (effectiveCursor ?? grid.times[grid.times.length - 1] ?? null);
  const shownPrice = replayInProgress || replayLoading
    ? null
    : replayPointed && localCursor === null && replayCursor.close !== null
      ? replayCursor.close
      : shownTime === null
        ? null
        : priceAt(bars, shownTime);

  const transferData = useMemo(() => {
    if (displayCursor === null) {
      return { snapshots: grid.snapshots, gapBefore: grid.gapBefore };
    }
    let count = 0;
    for (let i = 0; i < grid.snapshots.length; i++) {
      if (grid.snapshots[i]!.t <= displayCursor) count = i + 1;
      else break;
    }
    return {
      snapshots: grid.snapshots.slice(0, count),
      gapBefore: grid.gapBefore.slice(0, count),
    };
  }, [grid.snapshots, grid.gapBefore, displayCursor]);

  const brokerReplayStrip: ReplayStripView | null = (() => {
    if (!replayEnabled) return null;
    if (tickMatch !== null) {
      if (tickMatch.load.kind === "empty") return { kind: "none", reason: tickMatch.load.reason };
      if (tickMatch.load.kind === "error") return { kind: "none", reason: tickMatch.load.message };
    }
    if (replayCursor.kind === "live") return { kind: "live" };
    if (replayCursor.kind === "in_progress") return { kind: "none", reason: REPLAY_REASON.inProgress };
    if (replayLoading) return { kind: "none", reason: REPLAY_REASON.loading };
    if (day.failed) return { kind: "none", reason: REPLAY_REASON.failed };
    if (day.source === "none") return { kind: "none", reason: uncollectedReason };
    if (activeGap !== null) return { kind: "none", reason: REPLAY_REASON.gap };
    return { kind: "past", at: replayCursor.at, venueScope: day.venueScope ?? (tickMatch?.isArchive ? "krx_archive" : undefined) };
  })();

  const dataReplay =
    brokerReplayStrip === null || brokerReplayStrip.kind === "live"
      ? undefined
      : brokerReplayStrip.kind;

  const changeView = (next: BrokerView) => {
    setLocalCursor(null);
    setBrokersView(id, next);
  };

  const changeCards = (next: BrokerCards) => {
    setLocalCursor(null);
    setBrokersCards(id, next);
  };

  const toggleBoardScope = () => {
    setLocalCursor(null);
    setBrokersBoardScope(id, boardScope === "all" ? "top" : "all");
  };

  const toggleSelected = useCallback((brokerCode: string) => {
    setSelected((current) => (current === brokerCode ? null : brokerCode));
  }, []);

  const failed = !replayInProgress && !replayLoading && day.failed;
  const retry = day.retry;
  const showReplayUncollected = replayPointed && !replayLoading && !failed && day.source === "none";
  const showReplayGap = replayPointed && !replayLoading && !failed && day.source !== "none" && activeGap !== null;
  const showEmpty = !replayInProgress && !replayLoading && !showReplayUncollected && !showReplayGap && !failed && day.mode !== "loading" && grid.times.length === 0;
  const showContent = !replayInProgress && !replayLoading && !showReplayUncollected && !showReplayGap && !failed && day.mode !== "loading" && grid.times.length > 0;

  const cycleCards = () => {
    const index = CARD_OPTIONS.findIndex((option) => option.value === cards);
    changeCards(CARD_OPTIONS[(index + 1) % CARD_OPTIONS.length]!.value);
  };
  const activeCardLabel = CARD_OPTIONS.find((option) => option.value === cards)?.label ?? "복합";

  return (
    <div
      className="br"
      data-testid="brokers-window"
      data-symbol={code}
      data-replay={dataReplay}
    >
      <div className="mw-head br-bar">
        <MarketSymbolName windowId={id} code={code} />
        <Segmented label="보기" options={VIEW_OPTIONS} value={view} onChange={changeView} />
        {view === "board" && (
          <>
            <span className="br-cards-seg">
              <Segmented label="카드 모양" options={CARD_OPTIONS} value={cards} onChange={changeCards} />
            </span>
            <button
              type="button"
              className="br-card-cycle"
              title="카드 모양 전환"
              onClick={cycleCards}
            >
              {activeCardLabel}
            </button>
          </>
        )}
        <span className="br-now">
          {(day.venueScope === "krx_archive" || tickMatch?.isArchive === true) && (
            <span className="mw-replay-archive" data-testid="brokers-archive-badge" title={REPLAY_ARCHIVE_TITLE}>
              KRX 단독
            </span>
          )}
          {replayPointed ? (
            <span className="br-sync-date" data-testid="brokers-sync-date">{formatMonthDay(activeDate)}</span>
          ) : isFallback ? (
            <span className="br-sync-date" data-testid="brokers-fallback-date">{formatMonthDay(day.date)} 마감</span>
          ) : null}
          <span className="br-time" data-testid="brokers-time">{shownTime === null ? "" : formatClock(shownTime).slice(0, 5)}</span>
          <span className="br-price" data-testid="brokers-price">{shownPrice === null ? "-" : formatPrice(shownPrice, false)}</span>
        </span>
      </div>
      {brokerReplayStrip !== null && <ReplayStrip view={brokerReplayStrip} subject="거래원" showVenueBadge={false} />}
      {replayInProgress && <EmptyState title={REPLAY_REASON.inProgress} />}
      {failed && <ErrorState message="거래원을 받지 못했습니다" retry={retry} />}
      {!replayInProgress && !failed && (day.mode === "loading" || replayLoading) && <Skeleton label="거래원 불러오는 중" />}
      {showReplayUncollected && <EmptyState title={uncollectedReason} />}
      {showReplayGap && <EmptyState title={REPLAY_REASON.gap} />}
      {showEmpty && (
        <EmptyState
          title={
            !isToday
              ? "이 날의 거래원 자료가 없습니다"
              : day.mode === "live" && day.downReason === "connection_limit"
                ? feedDownText(null, day.downReason)
                : "거래원 스냅샷을 기다리는 중입니다"
          }
        />
      )}
      {showContent && view === "board" && (
        <>
          <BoardView
            tracks={top.shown}
            overflow={boardScope === "all" ? top.overflow : EMPTY_TRACKS}
            totalAbs={totalAbs}
            bars={bars}
            axis={axis}
            gaps={gaps}
            mode={cards}
            cursor={displayCursor}
            dimFuture={replayPointed}
            selected={selected}
            onSelect={toggleSelected}
            onCursor={setLocalCursor}
          />
          {selectedTrack !== null && <DetailTable key={selectedTrack.code} track={selectedTrack} bars={bars} cursor={staleDay ? null : syncedCursor} />}
          <div className="br-foot">
            <span><i className="br-swatch" data-kind="buy" />순매수</span>
            <span><i className="br-swatch" data-kind="sell" />순매도</span>
            {top.rest.count > 0 && (
              <>
                <span className="br-foot-rest" data-testid="broker-rest-summary">
                  기타 {top.rest.count}곳
                  <b data-tone={signedTone(top.rest.net)}>순 {signedQuantity(top.rest.net)}</b>
                  <span className="br-foot-rest-muted">매수 {top.rest.buyers} · 매도 {top.rest.sellers}</span>
                </span>
                <span className="br-foot-rest" data-testid="broker-top-share">
                  상위 {TOP_BROKER_LIMIT} 집중 <b>{formatBrokerShare(topConcentration)}</b>
                </span>
                <button
                  type="button"
                  className="br-scope-toggle"
                  data-testid="broker-scope-toggle"
                  aria-pressed={boardScope === "all"}
                  onClick={toggleBoardScope}
                >
                  {boardScope === "all" ? `상위 ${TOP_BROKER_LIMIT}만` : `전체 ${tracks.length}곳`}
                </button>
              </>
            )}
          </div>
        </>
      )}
      {showContent && view === "list" && (
        <ListView tracks={tracks} runsByCode={runsByCode} axis={axis} cursor={displayCursor} onCursor={setLocalCursor} />
      )}
      {showContent && view === "table" && (
        <TableView snapshots={grid.snapshots} cursor={displayCursor} />
      )}
      {showContent && view === "transfer" && (
        <TransferView key={displayDate} snapshots={transferData.snapshots} gapBefore={transferData.gapBefore} gaps={gaps} bars={bars} axis={axis} />
      )}
      {!replayPointed && !replayInProgress && day.mode === "live" && day.downReason === "connection_limit" && (
        <MarketStatusSlot testId="brokers-status-slot">
          <MarketStatusLine testId="feed-down" tone="warn" text={feedDownText(null, day.downReason)} />
        </MarketStatusSlot>
      )}
    </div>
  );
}
