import { type ReactNode, type RefObject, useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import type { MinuteBarMode } from "../../api/generated/MinuteBarMode";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useUpdateCommands } from "../../api/screener";
import type { WindowId } from "../../layout/kinds";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import {
  dayLabel,
  excludedText,
  formatKstHm,
  formatMismatchSample,
  hasCalendarConditions,
  hasMinuteConditions,
  isUpdating,
  MINUTE_SESSION_LABEL,
  minutePeriodBadge,
  nextMinuteConfirm,
  PERIOD_NAME,
  PUBLIC_UPDATE_TOOLTIP,
  quoteWatermarkBadge,
  type ResultSort,
  type RunBlock,
  type ScreenerExtraColumn,
} from "../../lib/screener";
import { densitySpec } from "../../persist/density";
import { usePublicMode } from "../../api/serverMode";
import { type Rerun, rerunReason, type ScreenRun, shownResult, useScreenerStore } from "../../stores/screener";
import { serverNow, useServerClock } from "../../api/serverClock";
import { useDensity } from "../../stores/ui";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { CloseIcon, InfoIcon, PenIcon, SearchIcon, SpinnerIcon } from "../../ui/icons";
import { useFitted } from "../list/useFitted";
import { OVERLAY_GAP, placeOverlay } from "../../ui/position";
import { useFeedBeforeConnect } from "../status/beforeConnect";
import { SCREENER_REFRESH_TOOLTIP, useScreenerRefreshNeedsKiwoom } from "../status/marketFeed";
import { LiveStatusLine } from "./LiveControl";
import type { ResultTableDiff } from "./resultDiff";
import { type KeyboardFocusRequest, RESULT_KEYS_HINT, ResultTable } from "./ResultTable";
import { activeScreenerColumns, fitScreenerColumns, ScreenerColumnPicker } from "./ScreenerColumnPicker";
import { RetryButton, StatePanel, writerNotice, WriterStatus } from "./ScreenerStatusBands";
import type { LivePhase } from "./useScreenerLive";
import { showUpdateCommandError } from "./useScreenerStatusHooks";

const KEPT_RESULT = "이전 결과를 그대로 보입니다";
const RESULT_INFO = "수집 시각과 제외 내역";
const NO_HIDDEN_EXTRA: readonly ScreenerExtraColumn[] = [];
const count = (n: number) => n.toLocaleString("ko-KR");

const collectionTime = (seconds: number) => new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
}).format(new Date(seconds * 1000));

const NOT_RUN: Record<RunBlock | "ready", { title: string; body: string }> = {
  ready: { title: "실행하면 결과가 여기에 나옵니다", body: `행을 누르거나 ↑↓로 결과를 차례로 칸에 엽니다. ${RESULT_KEYS_HINT}` },
  updating: { title: "최근 관측일을 채우고 있습니다", body: "끝나면 실행할 수 있습니다." },
  refetching: { title: "수정 이력을 다시 받고 있습니다", body: "끝나면 실행할 수 있습니다." },
  refetch_pending: { title: "확정 이력 확인이 필요합니다", body: "위에서 업데이트를 실행해 수정 이력을 먼저 확인하세요." },
  missing_day: { title: "새 자료가 필요합니다", body: "위에서 업데이트하면 빠진 관측일을 채웁니다." },
  empty: { title: "저장소가 비어 있습니다", body: "위에서 처음 받기를 누르면 KRX 일봉을 받습니다." },
};

export interface ResultFilterState {
  query: string;
  onlyRising: boolean;
  onlyBothBuy: boolean;
  onQuery(value: string): void;
  onToggleRising(): void;
  onToggleBothBuy(): void;
  onReset(): void;
}

export interface ScreenerTableSlotProps {
  readonly windowId: WindowId | null;
  readonly screen: Screen;
  readonly asOf: ScreenerResult["asOf"];
  readonly collectionCompletedAt: ScreenerResult["collectionCompletedAt"];
  readonly rows: readonly ScreenerRow[];
  readonly selected: SymbolCode | null;
  readonly keyboardFocus: KeyboardFocusRequest | null;
  readonly fittedExtra: readonly ScreenerExtraColumn[];
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly sort: ResultSort;
  readonly diff: ResultTableDiff;
  readonly onPurgeExited: () => void;
  readonly onSort: (sort: ResultSort) => void;
  readonly onSelect: (code: SymbolCode) => void;
  readonly onOpenInCell: (code: SymbolCode) => void;
}

export interface ResultsProps {
  windowId: WindowId | null;
  fitColumns: boolean;
  renderTable?: (props: ScreenerTableSlotProps) => ReactNode;
  screen: Screen;
  draftMinuteMode: MinuteBarMode;
  onMinuteModeChange(mode: MinuteBarMode): void;
  run: ScreenRun | null;
  livePhase: LivePhase;
  rows: readonly ScreenerRow[];
  filteredRows: readonly ScreenerRow[];
  diff: ResultTableDiff;
  onPurgeExited(): void;
  filter: ResultFilterState;
  status: ScreenerStatus | undefined;
  block: RunBlock | null;
  onRun(): void;
  onEdit(): void;
  selected: SymbolCode | null;
  keyboardFocus: KeyboardFocusRequest | null;
  onSelect(code: SymbolCode): void;
  onOpenInCell(code: SymbolCode): void;
}

function useMinuteConfirmRerun(result: ScreenerResult | null, mode: MinuteBarMode): Rerun | null {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const [wakes, wake] = useReducer((n: number) => n + 1, 0);
  const next = result?.minuteBasis ? nextMinuteConfirm(result.minuteBasis, result.asOf, mode, result.collectionCompletedAt) : null;
  const now = serverNow(origin);
  const due = next !== null && now >= next.confirmAtMs;
  useEffect(() => {
    if (next === null || due) return;
    const delay = Math.max(0, next.confirmAtMs - serverNow(origin));
    const id = setTimeout(wake, delay);
    return () => clearTimeout(id);
  }, [next, due, origin, wakes]);
  return next !== null && due ? { kind: "minute_confirmed", period: next.period, barStart: next.barStart } : null;
}

export function Results({
  windowId,
  fitColumns,
  renderTable,
  screen,
  draftMinuteMode,
  onMinuteModeChange,
  run,
  livePhase,
  rows,
  filteredRows,
  diff,
  onPurgeExited,
  filter,
  status,
  block,
  onRun,
  onEdit,
  selected,
  keyboardFocus,
  onSelect,
  onOpenInCell,
}: ResultsProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const { start } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const copyMode = status?.writer !== undefined;
  const result = shownResult(run);
  const storeVersion = useScreenerStore((s) => s.storeVersion);
  const minuteRerun = useMinuteConfirmRerun(result, screen.minuteBars ?? "confirmed");
  const rerun = block === null ? (rerunReason(run, storeVersion, status) ?? minuteRerun) : null;
  const failure = run?.kind === "failed" ? run : null;
  const reason = failure?.error.reason ?? null;
  const message = reason === "data_changed"
    ? `수집 중 자료가 바뀌었습니다. ${failure?.error.message ?? ""}`
    : failure?.error.message;
  const cannotManualUpdate = offline || needsKiwoom || publicMode;
  const manualUpdateTitle = publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined;
  const startManualUpdate = () => void start(false).catch(showUpdateCommandError);
  const renderFailureBanner = () => {
    if (!failure) return null;
    if (reason === "minute_unavailable") {
      return (
        <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-[var(--warning-soft)] px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-warning">분봉 조건을 실행할 수 없습니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
        </div>
      );
    }
    if (reason === "stale_data" && hasMinuteConditions(screen)) {
      return (
        <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-[var(--warning-soft)] px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-warning">분봉 수집이 지연되고 있습니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
          <RetryButton disabled={block !== null} onClick={onRun} />
        </div>
      );
    }
    if (reason === "refetch_started") {
      return (
        <div role="status" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-accent-soft px-3 py-2">
          <span className="mt-0.5 flex-none text-accent"><SpinnerIcon size={12} /></span>
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-accent">수정 이력 업데이트를 자동으로 시작했습니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
        </div>
      );
    }
    if (reason === "refetch_in_progress") {
      return (
        <div role="status" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-accent-soft px-3 py-2">
          <span className="mt-0.5 flex-none text-accent"><SpinnerIcon size={12} /></span>
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-accent">수정 이력 업데이트가 진행 중입니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
          <RetryButton disabled onClick={onRun} />
        </div>
      );
    }
    if (reason === "refetch_required") {
      return (
        <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-[var(--warning-soft)] px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[600] text-warning">확정 이력 확인이 필요합니다</span>
            <span className="block text-xs text-text-2">{message} {KEPT_RESULT}</span>
          </span>
          {!copyMode && (
            <button
              type="button"
              className="btn btn-sm flex-none phone:h-11 phone:min-w-11"
              disabled={cannotManualUpdate || failure.error.manualActionRequired}
              title={manualUpdateTitle}
              onClick={startManualUpdate}
            >
              지금 업데이트
            </button>
          )}
        </div>
      );
    }
    return (
      <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle px-3 py-2">
        <span className="min-w-0 flex-1 text-s">
          <span className="block text-danger">실행하지 못했습니다: {message}</span>
          <span className="block text-xs text-text-2">{KEPT_RESULT}</span>
        </span>
        <RetryButton disabled={block !== null} onClick={onRun} />
      </div>
    );
  };
  if (result) return (
    <>
      {renderFailureBanner()}
      <ResultList
        windowId={windowId}
        fitColumns={fitColumns}
        renderTable={renderTable}
        screen={screen}
        draftMinuteMode={draftMinuteMode}
        onMinuteModeChange={onMinuteModeChange}
        result={result}
        livePhase={livePhase}
        rows={rows}
        filteredRows={filteredRows}
        diff={diff}
        onPurgeExited={onPurgeExited}
        filter={filter}
        status={status}
        running={run?.kind === "running"}
        rerun={rerun}
        onRun={onRun}
        onEdit={onEdit}
        selected={selected}
        keyboardFocus={keyboardFocus}
        onSelect={onSelect}
        onOpenInCell={onOpenInCell}
      />
    </>
  );
  const topLiveStatus = livePhase.kind !== "idle" && livePhase.kind !== "polling" ? (
    <div className="flex flex-none items-center border-b border-line-subtle px-3 py-1">
      <LiveStatusLine phase={livePhase} />
    </div>
  ) : null;
  if (failure) {
    if (reason === "minute_unavailable") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel title="분봉 조건을 실행할 수 없습니다" tone="warning">
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "stale_data" && hasMinuteConditions(screen)) {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel title="분봉 수집이 지연되고 있습니다" tone="warning" action={<RetryButton disabled={block !== null} onClick={onRun} />}>
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_started") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {topLiveStatus}
          <StatePanel title="수정 이력 업데이트를 자동으로 시작했습니다" tone="info">
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_in_progress") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {topLiveStatus}
          <StatePanel title="수정 이력 업데이트가 진행 중입니다" tone="info" action={<RetryButton disabled onClick={onRun} />}>
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_required") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {topLiveStatus}
          <StatePanel
            title="확정 이력 확인이 필요합니다"
            tone="warning"
            action={
              copyMode ? undefined : (
                <button
                  type="button"
                  className="btn btn-sm flex-none phone:h-11 phone:min-w-11"
                  disabled={cannotManualUpdate || failure.error.manualActionRequired}
                  title={manualUpdateTitle}
                  onClick={startManualUpdate}
                >
                  지금 업데이트
                </button>
              )
            }
          >
            {message}
          </StatePanel>
        </div>
      );
    }
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        {topLiveStatus}
        <StatePanel title="실행하지 못했습니다" tone="danger" action={<RetryButton disabled={block !== null} onClick={onRun} />}>
          결과 없음. {message}
        </StatePanel>
      </div>
    );
  }
  if (run?.kind === "running") return <div className="min-h-0 flex-1 overflow-y-auto"><FirstRun universe={status?.fullHistory.total ?? null} /></div>;
  const { title, body } = NOT_RUN[block ?? "ready"];
  const copyModeBody = copyMode && (block === "empty" || block === "missing_day" || block === "refetch_pending")
    ? "수집기 데몬이 자료를 갱신하면 실행할 수 있습니다."
    : block === null && !desktop
      ? "행을 누르면 차트에서 엽니다"
      : body;
  return <div className="min-h-0 flex-1 overflow-y-auto">{topLiveStatus}<StatePanel title={title}>{copyModeBody}</StatePanel></div>;
}

function FirstRun({ universe }: { universe: number | null }) {
  const label = universe ? `찾는 중 · 대상 ${count(universe)}종목` : "찾는 중";
  return (
    <section aria-label="결과" aria-busy="true" className="flex flex-col">
      <p role="status" className="flex h-[var(--ctl-m)] flex-none items-center gap-2 px-3 text-s text-text-2"><SpinnerIcon size={12} />{label}</p>
      <div aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex h-[var(--row-h)] items-center gap-2 px-3">
            <span className="h-3 flex-1 rounded-s bg-raised" style={{ maxWidth: `${60 - (index % 3) * 12}%` }} />
            <span className="h-3 w-16 rounded-s bg-raised" />
            <span className="h-4 w-16 rounded-s bg-raised" />
          </div>
        ))}
      </div>
    </section>
  );
}

interface ResultListProps extends Omit<ResultsProps, "run" | "block"> {
  result: ScreenerResult;
  running: boolean;
  rerun: Rerun | null;
}

function ResultInfo({ screen, result, status }: { screen: Screen; result: ScreenerResult; status: ScreenerStatus | undefined }) {
  const refetch = status?.refetch;
  const checkedAt = status?.writer?.at ?? null;
  const notice = status?.writer ? writerNotice(status, status.writer) : null;
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  const toggle = () => {
    const node = pop.current;
    const anchor = button.current?.getBoundingClientRect();
    if (!node || !anchor) return;
    if (node.matches(":popover-open")) { node.hidePopover(); return; }
    node.showPopover();
    const place = placeOverlay(anchor, node.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, "bottom");
    node.style.left = `${Math.max(OVERLAY_GAP, Math.min(anchor.right - node.offsetWidth, place.left))}px`;
    node.style.top = `${place.top}px`;
  };
  const mixedShortCircuit = result.minuteBasis !== undefined && hasCalendarConditions(screen) && result.excluded.historyShort > 0;
  return (
    <>
      <button ref={button} type="button" data-chart-control className="icon-btn h-[var(--ctl-s)] w-[var(--ctl-s)] flex-none phone:h-11 phone:w-11" aria-label={RESULT_INFO} title={RESULT_INFO} aria-expanded={open} aria-describedby={id} onClick={toggle}>
        <InfoIcon size={14} />
      </button>
      <div ref={pop} id={id} popover="auto" role="tooltip" aria-label="결과 자료" className="ui-popover ui-tooltip" onToggle={(event) => setOpen((event.nativeEvent as ToggleEvent).newState === "open")}>
        <div className="space-y-1 text-xs leading-relaxed text-text-2">
          <p>기준 관측일 {result.asOf} · KRX</p>
          <p>수집 범위 (KST) <time>{collectionTime(result.collectionStartedAt)}</time> ~ <time>{collectionTime(result.collectionCompletedAt)}</time></p>
          {notice ? <p className="text-warning">{notice.label} · {notice.detail}</p> : checkedAt !== null && <p>수집기 확인 {formatKstHm(checkedAt)}</p>}
          <p>현재가는 일봉 0봉 가격 · 등락률은 직전 거래 일봉 대비</p>
          <p>잠정은 이번 수집의 당일 요약입니다</p>
          <p>자료 누락 {count(result.missingSummary)}종목{result.missingSummary > 0 && " · 자료를 확인하지 못해 판정에서 빠졌습니다"}</p>
          <p>대상 {count(result.universe)}종목 · 빠짐: {excludedText(result.excluded)}</p>
          {mixedShortCircuit && <p>분봉 이력 부족은 일봉 조건을 통과한 종목 가운데 집계합니다</p>}
          {refetch && refetch.persistentMismatchCount > 0 && (
            <p className="text-warning">
              수정 이력 불일치 지속 {count(refetch.persistentMismatchCount)}종목 ({formatMismatchSample(refetch.persistentMismatches, refetch.persistentMismatchCount)})
            </p>
          )}
        </div>
      </div>
    </>
  );
}

function ResultList({
  windowId,
  fitColumns,
  renderTable,
  screen,
  draftMinuteMode,
  onMinuteModeChange,
  result,
  livePhase,
  rows,
  filteredRows,
  diff,
  onPurgeExited,
  filter,
  status,
  running,
  rerun,
  onRun,
  onEdit,
  selected,
  keyboardFocus,
  onSelect,
  onOpenInCell,
}: ResultListProps) {
  const { start } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const sort = useScreenerStore((s) => s.sort);
  const setSort = useScreenerStore((s) => s.setSort);
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const sectionRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const chosenExtra = useMemo(
    () => activeScreenerColumns(screen.conditions, extraColumns, hiddenAutoColumns),
    [screen.conditions, extraColumns, hiddenAutoColumns],
  );
  const density = useDensity();
  const edgePx = densitySpec(density).winPadXPx;
  const fitExtra = useCallback(
    (chosen: readonly ScreenerExtraColumn[], width: number) => fitScreenerColumns(chosen, width, edgePx),
    [edgePx],
  );
  const { shown: fittedExtra, hidden: hiddenExtra } = useFitted(
    sectionRef,
    fitColumns ? chosenExtra : NO_HIDDEN_EXTRA,
    fitExtra,
  );
  const effectiveExtra = fitColumns ? fittedExtra : chosenExtra;
  const effectiveHidden = fitColumns ? hiddenExtra : NO_HIDDEN_EXTRA;
  const left = result.excluded.listedTooShort + result.excluded.historyShort;
  const minuteUncovered = result.excluded.minuteUncovered ?? 0;
  const minuteBasis = result.minuteBasis;
  const hasCalendar = hasCalendarConditions(screen);
  const notice = status?.writer ? writerNotice(status, status.writer) : null;
  const hasFilter = filter.query.trim() !== "" || filter.onlyRising || filter.onlyBothBuy;
  const hasBothMicro = rows.some((row) => row.programNetMillionWon !== undefined) && rows.some((row) => row.whaleNetMillionWon !== undefined);
  const refetch = status?.refetch;
  const hasPersistentMismatch = refetch !== undefined && refetch.persistentMismatchCount > 0;
  const cannotRecheck = offline || needsKiwoom || publicMode || isUpdating(status);
  const recheckTitle = publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined;
  const dimOnManualRun = running && livePhase.kind === "idle";
  const activeCount = result.rows.length;
  const tableProps: ScreenerTableSlotProps = {
    windowId,
    screen,
    asOf: result.asOf,
    collectionCompletedAt: result.collectionCompletedAt,
    rows: filteredRows,
    selected,
    keyboardFocus,
    fittedExtra: effectiveExtra,
    scrollerRef: scrollRef,
    sort,
    diff,
    onPurgeExited,
    onSort: setSort,
    onSelect,
    onOpenInCell,
  };

  return (
    <section ref={sectionRef} aria-label="결과" aria-busy={running || livePhase.kind === "polling"} className={`flex min-h-0 flex-1 flex-col ${dimOnManualRun ? "opacity-50" : ""}`}>
      <div className="flex h-[var(--win-colhead-h)] flex-none items-center gap-[var(--win-gap)] pl-[var(--win-pad-x)] pr-[var(--win-pad-xs)] text-[length:var(--ctrl-fs-s)] phone:h-auto phone:min-h-11">
        <span className="flex-none whitespace-nowrap text-text-2">
          <span className="font-[600] text-text">{hasFilter ? `${count(filteredRows.length)} / ${count(rows.length)}` : count(activeCount)}종목</span>
          {(diff.enteredCount > 0 || diff.exitedCount > 0) && (
            <span data-diff-counts className="ml-1 inline-flex items-center gap-1 text-row-sub font-[600] tabular-nums">
              {diff.enteredCount > 0 && <span className="text-accent">+{count(diff.enteredCount)}</span>}
              {diff.exitedCount > 0 && <span className="text-text-3">−{count(diff.exitedCount)}</span>}
            </span>
          )}
          {" "}{dayLabel(result.asOf, result.asOf)}
        </span>
        <span className="min-w-0 flex-1 truncate text-right">
          {status?.writer && notice ? <WriterStatus state={status.writer.state} notice={notice} /> : livePhase.kind === "idle" ? <DataAgeNote recordedAt={result.collectionCompletedAt} cadence="screener" /> : <LiveStatusLine phase={livePhase} />}
        </span>
        {rows.length > 0 && <ScreenerColumnPicker conditions={screen.conditions} hidden={effectiveHidden} minute={minuteBasis !== undefined || hasMinuteConditions(screen)} />}
        <ResultInfo screen={screen} result={result} status={status} />
      </div>
      {minuteBasis && (
        <div data-minute-basis className="flex flex-none flex-wrap items-center gap-1 border-t border-line-subtle px-3 py-1 text-xs">
          <span className="rounded-s bg-raised px-2 py-0.5 font-[500] text-text-2">{MINUTE_SESSION_LABEL[minuteBasis.session]}</span>
          {hasCalendar && (
            <span className="text-text-3">일봉 {result.asOf.slice(5).replace("-", "/")} 현재 봉</span>
          )}
          {minuteBasis.periods.map((item) => (
            <span key={item.period} className="rounded-s bg-accent-soft px-2 py-0.5 font-[500] text-accent">
              {minutePeriodBadge(item, minuteBasis.session, result.asOf)}
            </span>
          ))}
          {minuteBasis.quoteWatermark !== undefined && (
            <span data-quote-watermark className="text-text-3">
              {quoteWatermarkBadge(minuteBasis.quoteWatermark, result.asOf)}
            </span>
          )}
          {minuteUncovered > 0 && (
            <span className="text-text-3">분봉 미수집 {count(minuteUncovered)}종목</span>
          )}
          <div role="group" aria-label="결과 분봉 기준" className="ml-auto flex items-center gap-1">
            <button type="button" aria-pressed={draftMinuteMode === "confirmed"} onClick={() => onMinuteModeChange("confirmed")} className="ui-chip phone:h-auto phone:min-h-11 phone:min-w-11">확정 봉</button>
            <button type="button" aria-pressed={draftMinuteMode === "current"} onClick={() => onMinuteModeChange("current")} className="ui-chip phone:h-auto phone:min-h-11 phone:min-w-11">현재 봉 포함</button>
          </div>
        </div>
      )}
      {hasPersistentMismatch && (
        <div
          role="status"
          data-refetch-mismatch
          className="flex flex-none items-start gap-2 border-t border-line-subtle bg-[var(--warning-soft)] px-3 py-2 text-xs"
        >
          <span className="conn-dot mt-1 flex-none" data-tone="amber" />
          <div className="min-w-0 flex-1">
            <p className="font-[600] text-warning">
              수정 이력 불일치 지속 {count(refetch.persistentMismatchCount)}종목 제외 ({formatMismatchSample(refetch.persistentMismatches, refetch.persistentMismatchCount)})
            </p>
            <p className="mt-0.5 leading-[1.45] text-text-2">
              재조회 뒤에도 확정 일봉이 오늘 기준가와 맞지 않아 판정에서 뺐습니다. 나머지 종목은 정상 판정했습니다.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm flex-none phone:h-11 phone:min-w-11"
            disabled={cannotRecheck}
            title={recheckTitle}
            onClick={() => void start(false).catch(showUpdateCommandError)}
          >
            다시 확인
          </button>
        </div>
      )}
      {rows.length > 0 && (
        <div className="flex min-h-[calc(var(--ctl-s)+4px)] flex-none items-center gap-[var(--ctrl-gap-s)] border-t border-line-subtle bg-bg px-[var(--win-pad-xs)] phone:h-auto phone:py-1">
          <label className="relative flex min-w-0 flex-1 items-center">
            <span className="pointer-events-none absolute left-2 text-text-3"><SearchIcon size={12} /></span>
            <input
              type="search"
              aria-label="결과 내 검색"
              placeholder="종목명·코드"
              value={filter.query}
              onChange={(e) => filter.onQuery(e.target.value)}
              className="h-[var(--ctl-s)] w-full min-w-0 rounded-s border border-line bg-bg pl-6 pr-6 text-[length:var(--ctrl-fs-sub)] text-text outline-none placeholder:text-text-3 focus:border-accent phone:h-11 phone:pr-[var(--touch-min)] phone:text-l"
            />
            {filter.query && (
              <button
                type="button"
                aria-label="검색 지우기"
                className="absolute right-1 grid size-4 place-items-center rounded-s text-text-3 hover:text-text phone:right-0 phone:size-11"
                onClick={() => filter.onQuery("")}
              >
                <CloseIcon size={11} />
              </button>
            )}
          </label>
          <button
            type="button"
            aria-pressed={filter.onlyRising}
            onClick={filter.onToggleRising}
            className={`h-[var(--ctl-s)] flex-none rounded-s px-[var(--ctrl-pad-x)] text-[length:var(--ctrl-fs-sub)] font-[500] phone:h-11 phone:min-w-11 phone:px-3 phone:text-s ${
              filter.onlyRising
                ? "bg-up-soft text-up"
                : "bg-raised text-text-2 hover:bg-overlay hover:text-text"
            }`}
          >
            상승
          </button>
          {hasBothMicro && (
            <button
              type="button"
              aria-pressed={filter.onlyBothBuy}
              onClick={filter.onToggleBothBuy}
              className={`h-[var(--ctl-s)] flex-none rounded-s px-[var(--ctrl-pad-x)] text-[length:var(--ctrl-fs-sub)] font-[500] phone:h-11 phone:min-w-11 phone:px-3 phone:text-s ${
                filter.onlyBothBuy
                  ? "bg-accent-soft text-accent shadow-[var(--ring-strong)]"
                  : "bg-raised text-text-2 hover:bg-overlay hover:text-text"
              }`}
            >
              양매수
            </button>
          )}
        </div>
      )}
      {rerun && (
        <p className="mx-3 mb-2 flex flex-none items-center gap-2 rounded-s bg-accent-soft px-2 py-1 text-xs text-accent">
          {rerun.kind === "new_day"
            ? `${dayLabel(rerun.day, result.asOf)} 자료가 들어왔습니다`
            : rerun.kind === "minute_confirmed"
              ? `${PERIOD_NAME[rerun.period]} ${formatKstHm(rerun.barStart)} 봉이 확정됐습니다`
              : "저장소 자료가 바뀌었습니다"}
          <span className="flex-1" />
          <button type="button" className="font-[600] underline underline-offset-2 phone:min-h-11" disabled={running} onClick={onRun}>
            {rerun.kind === "minute_confirmed" ? "다시 실행" : "새 자료로 다시 실행"}
          </button>
        </p>
      )}
      {rows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel
            title="결과 없음"
            action={<button type="button" className="btn btn-sm phone:h-11" onClick={onEdit}><PenIcon size={14} />조건식 고치기</button>}
          >
            {result.missingSummary > 0
              ? `확인한 자료에서는 조건을 모두 만족하는 종목이 없습니다. 자료 누락 ${count(result.missingSummary)}종목은 판정할 수 없습니다.`
              : `대상 ${count(result.universe)}종목 가운데 조건을 모두 만족하는 종목이 없습니다.`}
            {left > 0 && ` 상장 기간이나 이력이 짧아 ${count(left)}종목이 빠졌습니다.`}
            {minuteUncovered > 0 && ` 분봉 미수집 ${count(minuteUncovered)}종목은 판정에서 빠졌습니다.`}
          </StatePanel>
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel
            title="필터 조건에 맞는 종목이 없습니다"
            action={<button type="button" className="btn btn-sm phone:h-11" onClick={filter.onReset}>필터 초기화</button>}
          >
            검색어나 필터를 풀면 결과를 다시 볼 수 있습니다.
          </StatePanel>
        </div>
      ) : (
        <div
          ref={scrollRef}
          data-screener-scroll
          className={
            renderTable
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]"
          }
        >
          {renderTable ? renderTable(tableProps) : <ResultTable {...tableProps} />}
        </div>
      )}
    </section>
  );
}
