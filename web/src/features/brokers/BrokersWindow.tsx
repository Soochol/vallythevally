import { WindowHeadOr } from "../workspace/windowHeadSlot";
import { useEffect, useMemo, useState } from "react";
import { useBrokerDays } from "../../api/brokers";
import type { BookReplayCoverage } from "../../api/generated/BookReplayCoverage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { WindowId } from "../../layout/kinds";
import { formatPrice, MINUS } from "../../lib/format";
import { tradingHoursForDate, tradingHoursForTime } from "../../lib/marketSession";
import { type BrokerBoardScope, type BrokerCards, type BrokerView, useLayoutStore } from "../../stores/layout";
import { serverNow, useServerClock } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import type { TickReplayLoadState } from "../../stores/replay";
import { REPLAY_ARCHIVE_TITLE, ReplayStrip, type ReplayStripView } from "../book-replay/ReplayStrip";
import { REPLAY_REASON } from "../book-replay/replay";
import { useBookReplayEnabled, useWorkspaceReplayCursor, type WorkspaceReplayCursor } from "../book-replay/useWorkspaceReplayCursor";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { formatHistoryEdgeLine, resolveHistoryEdgeNotice, type HistoryEdge } from "../../lib/historyEdge";
import { useTickReplayMatch } from "../tick-replay/scope";
import { MarketSymbolName } from "../market-window/MarketHead";
import { MarketWindowGate } from "../market-window/MarketWindowGate";
import { useSymbolRowCollapsed } from "../market-window/useSymbolRowCollapsed";
import { formatClock, formatQuantity, withSign } from "../market-window/format";
import { Segmented, type SegmentOption } from "../market-window/parts";
import { Figure, TextButton, WindowSummary, WindowToolbar } from "../ui/WindowRows";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useLiveGate } from "../workspace/windowVisibility";
import { BoardView } from "./BoardView";
import { ListView } from "./ListView";
import { TableView } from "./TableView";
import { TransferView } from "./TransferView";
import { boardAxis, brokerTracks, foreignSum, formatBrokerShare, TOP_BROKER_LIMIT, topBrokers, trackRuns, type BrokerTrack, type TrackRun } from "./board";
import { formatMonthDay, gapContaining, kstDateOf, priceAt } from "./history";
import { type BrokerDayResult, useBrokerDay, useBrokerMinuteBars } from "./useBrokerDay";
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
const WAITING_SNAPSHOT_REASON = "거래원 스냅샷을 기다리는 중입니다";
const signedQuantity = (value: number) => withSign(value, formatQuantity(Math.abs(value)).replace("-", MINUS));
const figureTone = (value: number) => (value > 0 ? "up" : value < 0 ? "down" : undefined);

type BrokerBodyState =
  | { readonly kind: "history_edge"; readonly edge: HistoryEdge }
  | { readonly kind: "tick_error"; readonly message: string }
  | { readonly kind: "in_progress" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "gap" }
  | { readonly kind: "waiting" }
  | { readonly kind: "content" };

interface BrokerViewState {
  readonly body: BrokerBodyState;
  readonly strip: ReplayStripView | null;
  readonly showHeaderReading: boolean;
  readonly showArchiveBadge: boolean;
}

interface ResolveBrokerViewInput {
  readonly replayEnabled: boolean;
  readonly replayCursor: WorkspaceReplayCursor;
  readonly tickLoad: TickReplayLoadState | null;
  readonly tickIsArchive: boolean;
  readonly replayLoading: boolean;
  readonly day: Pick<BrokerDayResult, "mode" | "source" | "coverage" | "venueScope" | "failed">;
  readonly hasSnapshots: boolean;
  readonly inGap: boolean;
  readonly activeDate: string;
  readonly brokerDays: readonly string[] | undefined;
}

function brokerAbsenceOf(
  coverage: BookReplayCoverage | undefined,
  isToday: boolean,
): Exclude<BookReplayCoverage, "collected"> {
  if (coverage === "symbol_not_collected" || coverage === "day_not_collected") return coverage;
  return isToday ? "symbol_not_collected" : "day_not_collected";
}

function resolveBrokerViewState(input: ResolveBrokerViewInput): BrokerViewState {
  const {
    replayEnabled,
    replayCursor,
    tickLoad,
    tickIsArchive,
    replayLoading,
    day,
    hasSnapshots,
    inGap,
    activeDate,
    brokerDays,
  } = input;

  const stripOf = (view: ReplayStripView): ReplayStripView | null => (replayEnabled ? view : null);
  const nonContent = (
    body: Exclude<BrokerBodyState, { readonly kind: "content" }>,
    strip: ReplayStripView | null,
  ): BrokerViewState => ({
    body,
    strip,
    showHeaderReading: false,
    showArchiveBadge: false,
  });

  if (tickLoad?.kind === "empty") {
    return nonContent(
      { kind: "history_edge", edge: tickLoad.edge },
      stripOf({ kind: "none", reason: formatHistoryEdgeLine(tickLoad.edge) }),
    );
  }
  if (tickLoad?.kind === "error") {
    return nonContent(
      { kind: "tick_error", message: tickLoad.message },
      stripOf({ kind: "none", reason: tickLoad.message }),
    );
  }
  if (replayCursor.kind === "in_progress") {
    return nonContent(
      { kind: "in_progress" },
      stripOf({ kind: "none", reason: REPLAY_REASON.inProgress }),
    );
  }
  if (replayCursor.kind === "live") {
    const liveStrip = stripOf({ kind: "live" });
    if (day.failed) return nonContent({ kind: "failed" }, liveStrip);
    if (day.mode === "loading") return nonContent({ kind: "loading" }, liveStrip);
    if (!hasSnapshots) return nonContent({ kind: "waiting" }, liveStrip);
    return {
      body: { kind: "content" },
      strip: liveStrip,
      showHeaderReading: true,
      showArchiveBadge: day.venueScope === "krx_archive",
    };
  }

  if (replayLoading) {
    return nonContent({ kind: "loading" }, stripOf({ kind: "none", reason: REPLAY_REASON.loading }));
  }
  if (day.failed) {
    return nonContent({ kind: "failed" }, stripOf({ kind: "none", reason: REPLAY_REASON.failed }));
  }
  if (day.source === "none") {
    const { edge, reason } = resolveHistoryEdgeNotice({
      requestedDate: activeDate,
      availableDays: brokerDays,
      absence: brokerAbsenceOf(day.coverage, replayCursor.isToday),
      today: replayCursor.today,
    });
    return nonContent({ kind: "history_edge", edge }, stripOf({ kind: "none", reason }));
  }
  if (inGap) {
    return nonContent({ kind: "gap" }, stripOf({ kind: "none", reason: REPLAY_REASON.gap }));
  }
  if (!hasSnapshots) {
    if (!replayCursor.isToday) {
      const { edge, reason } = resolveHistoryEdgeNotice({
        requestedDate: activeDate,
        availableDays: brokerDays,
        absence: brokerAbsenceOf(day.coverage, false),
        today: replayCursor.today,
      });
      return nonContent({ kind: "history_edge", edge }, stripOf({ kind: "none", reason }));
    }
    return nonContent({ kind: "waiting" }, stripOf({ kind: "none", reason: WAITING_SNAPSHOT_REASON }));
  }

  const venueScope = day.venueScope ?? (tickIsArchive ? "krx_archive" : undefined);
  return {
    body: { kind: "content" },
    strip: stripOf({ kind: "past", at: replayCursor.at, venueScope }),
    showHeaderReading: true,
    showArchiveBadge: venueScope === "krx_archive",
  };
}

export function BrokersWindow({ id }: { id: WindowId }) {
  return <MarketWindowGate id={id}>{(code) => <BrokersBody key={code} id={id} code={code} />}</MarketWindowGate>;
}

function BrokersBody({ id, code }: { id: WindowId; code: SymbolCode }) {
  const collapsed = useSymbolRowCollapsed(id);
  const tickMatch = useTickReplayMatch(id, code);
  const replayEnabled = useBookReplayEnabled(code, id);
  const replayCursor = useWorkspaceReplayCursor(code, id);
  const replayPointed = replayCursor.kind === "pointed";
  const replayInProgress = replayCursor.kind === "in_progress";
  const replayAt = replayPointed ? replayCursor.at : null;

  const [localCursor, setLocalCursor] = useState<UnixSeconds | null>(null);
  const [clockTick, setClockTick] = useState(0);

  useEffect(() => {
    setLocalCursor(null);
  }, [replayEnabled, replayCursor.kind, replayAt]);

  const feedActive = useLiveGate();

  useEffect(() => {
    if (!feedActive) return;
    const timer = setInterval(() => setClockTick((tick) => tick + 1), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [feedActive]);

  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const tradingHours = useServerCalendarStore((s) => s.tradingHours);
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
  const tickLoadOverride =
    tickMatch !== null && (tickMatch.load.kind === "empty" || tickMatch.load.kind === "error")
      ? tickMatch.load
      : null;
  const brokerDayEnabled = !replayInProgress && tickLoadOverride === null;
  const brokerDayActive = feedActive && brokerDayEnabled;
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
  const brokerDaysQuery = useBrokerDays(code, replayPointed && tickLoadOverride === null);
  const brokerDays = brokerDaysQuery.data?.days;
  const isFallback = !replayPointed && !replayInProgress && day.mode === "fallback" && day.date !== null;
  const displayDate = isFallback ? day.date : activeDate;
  const displayIsToday = isToday && !isFallback;
  const grid = day.state.grid;
  const staleDay = day.mode === "collected" && day.date !== null && day.date !== activeDate;
  const replayLoading = replayPointed && (day.mode === "loading" || staleDay || day.fetching);
  const minuteBarsEnabled =
    brokerDayEnabled
    && (
      !replayPointed
      || localCursor !== null
      || view === "transfer"
      || (view === "board" && cards === "both" && !replayLoading && day.source !== "none")
    );
  const bars = useBrokerMinuteBars(code, displayDate, displayIsToday, brokerDayActive && day.source !== "store", minuteBarsEnabled);
  const displayCursor = staleDay ? null : effectiveCursor;
  const gaps = day.gaps;
  const activeGap = useMemo(() => gapContaining(gaps, displayCursor), [gaps, displayCursor]);
  const viewState = useMemo(
    () =>
      resolveBrokerViewState({
        replayEnabled,
        replayCursor,
        tickLoad: tickMatch?.load ?? null,
        tickIsArchive: tickMatch?.isArchive === true,
        replayLoading,
        day,
        hasSnapshots: grid.times.length > 0,
        inGap: activeGap !== null,
        activeDate,
        brokerDays,
      }),
    [
      replayEnabled,
      replayCursor,
      tickMatch?.load,
      tickMatch?.isArchive,
      replayLoading,
      day.mode,
      day.source,
      day.coverage,
      day.venueScope,
      day.failed,
      grid.times.length,
      activeGap,
      activeDate,
      brokerDays,
    ],
  );
  const tracks = useMemo(() => brokerTracks(grid), [grid]);
  const top = useMemo(() => topBrokers(tracks, TOP_BROKER_LIMIT), [tracks]);
  const { totalAbs, topConcentration } = useMemo(() => {
    const shownAbs = top.shown.reduce((sum, track) => sum + Math.abs(track.cumulative ?? 0), 0);
    const total = shownAbs + top.rest.absTotal;
    return { totalAbs: total, topConcentration: total > 0 ? shownAbs / total : 0 };
  }, [top]);
  const topNet = useMemo(() => top.shown.reduce((sum, track) => sum + (track.cumulative ?? 0), 0), [top]);
  const foreignNet = useMemo(() => foreignSum(top.shown, null), [top]);
  const runsByCode = useMemo(() => (view === "list" ? trackRuns(grid) : EMPTY_RUNS), [grid, view]);
  const axis = useMemo(
    () =>
      boardAxis(
        grid.times,
        Math.floor(nowMs / 1000),
        grid.times[0] !== undefined ? tradingHoursForTime(grid.times[0], tradingHours) : tradingHoursForDate(displayDate, tradingHours),
      ),
    [grid.times, nowMs, tradingHours, displayDate],
  );
  const shownTime = viewState.showHeaderReading ? (effectiveCursor ?? grid.times[grid.times.length - 1] ?? null) : null;
  const shownPrice = !viewState.showHeaderReading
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

  const brokerReplayStrip = viewState.strip;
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

  const retry = day.retry;
  const { body } = viewState;
  const showContent = body.kind === "content";

  return (
    <div
      className="br"
      data-testid="brokers-window"
      data-symbol={code}
      data-replay={dataReplay}
    >
      <WindowToolbar
        className="br-bar"
        trailing={
          <WindowHeadOr windowId={id} slot="inline"><span className="win-toolbar-reading br-now">
            {viewState.showArchiveBadge && (
              <span className="mw-replay-archive" data-testid="brokers-archive-badge" title={REPLAY_ARCHIVE_TITLE}>
                KRX 단독
              </span>
            )}
            {replayPointed ? (
              <span className="win-tag br-sync-date" data-testid="brokers-sync-date">{formatMonthDay(activeDate)}</span>
            ) : isFallback ? (
              <span className="win-tag br-sync-date" data-testid="brokers-fallback-date">{formatMonthDay(day.date)} 마감</span>
            ) : null}
            <span className="br-time" data-testid="brokers-time">{shownTime === null ? "" : formatClock(shownTime).slice(0, 5)}</span>
            {shownTime !== null && <span className="br-time-label">기준</span>}
            <b className="br-price" data-testid="brokers-price">{shownPrice === null ? "-" : formatPrice(shownPrice, false)}</b>
          </span></WindowHeadOr>
        }
      >
        {!collapsed && <MarketSymbolName windowId={id} code={code} />}
        <Segmented label="보기" options={VIEW_OPTIONS} value={view} onChange={changeView} />
        {view === "board" && <Segmented label="카드 모양" options={CARD_OPTIONS} value={cards} onChange={changeCards} />}
      </WindowToolbar>
      {brokerReplayStrip !== null && <ReplayStrip view={brokerReplayStrip} subject="거래원" showVenueBadge={false} />}
      {body.kind === "tick_error" && <EmptyState kind="failed" title={body.message} />}
      {body.kind === "in_progress" && <EmptyState title={REPLAY_REASON.inProgress} />}
      {body.kind === "failed" && <ErrorState message="거래원을 받지 못했습니다" retry={retry} />}
      {body.kind === "loading" && <Skeleton label="거래원 불러오는 중" retry={retry} />}
      {body.kind === "history_edge" && <HistoryEdgeEmpty edge={body.edge} />}
      {body.kind === "gap" && <EmptyState title={REPLAY_REASON.gap} />}
      {body.kind === "waiting" && <EmptyState kind="waiting" title={WAITING_SNAPSHOT_REASON} />}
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
            onCursor={setLocalCursor}
          />
          <WindowSummary className="br-foot">
            <Figure label={`상위 ${TOP_BROKER_LIMIT} 순매수`} tone={figureTone(topNet)} data-testid="broker-top-net">{signedQuantity(topNet)}</Figure>
            {top.rest.count > 0 && (
              <>
                <span
                  className="br-foot-group"
                  data-testid="broker-rest-summary"
                  title={`기타 ${top.rest.count}곳 · 순 ${signedQuantity(top.rest.net)} · 매수 ${top.rest.buyers} · 매도 ${top.rest.sellers}`}
                >
                  <Figure label={`기타 ${top.rest.count}곳`} tone={figureTone(top.rest.net)}>순 {signedQuantity(top.rest.net)}</Figure>
                  <span className="br-foot-rest-muted">매수 {top.rest.buyers} · 매도 {top.rest.sellers}</span>
                </span>
                <Figure className="br-foot-top" label={`상위 ${TOP_BROKER_LIMIT} 집중`} data-testid="broker-top-share">{formatBrokerShare(topConcentration)}</Figure>
                <TextButton
                  className="br-scope-toggle"
                  data-testid="broker-scope-toggle"
                  pressed={boardScope === "all"}
                  onClick={toggleBoardScope}
                >
                  {boardScope === "all" ? `상위 ${TOP_BROKER_LIMIT}만` : `전체 ${tracks.length}곳`}
                </TextButton>
              </>
            )}
            {foreignNet !== null && (
              <Figure className="br-foot-foreign" label="외국계 합계" tone={figureTone(foreignNet)} data-testid="broker-foreign-net">{signedQuantity(foreignNet)}</Figure>
            )}
          </WindowSummary>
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
    </div>
  );
}
