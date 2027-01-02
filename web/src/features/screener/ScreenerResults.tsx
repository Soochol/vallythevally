import { type ReactNode, type RefObject, useRef } from "react";
import type { MinuteBarMode } from "../../api/generated/MinuteBarMode";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useUpdateCommands } from "../../api/screener";
import type { WindowId } from "../../layout/kinds";
import type { Hold } from "../../lib/customCondition";
import {
  formatMismatchSample,
  hasCalendarConditions,
  hasMinuteConditions,
  isUpdating,
  MINUTE_SESSION_LABEL,
  minutePeriodBadge,
  PUBLIC_UPDATE_TOOLTIP,
  quoteWatermarkBadge,
  type ResultSort,
  type RunBlock,
  type ScreenerExtraColumn,
} from "../../lib/screener";
import { usePublicMode } from "../../api/serverMode";
import { type ScreenRun, shownResult, useScreenerStore } from "../../stores/screener";
import { PenIcon, SpinnerIcon } from "../../ui/icons";
import { useFeedBeforeConnect } from "../status/beforeConnect";
import { SCREENER_REFRESH_TOOLTIP, useScreenerRefreshNeedsKiwoom } from "../status/marketFeed";
import type { MenuItem } from "../menu/Menu";
import { OverlayScrollbar } from "../ui/OverlayScrollbar";
import type { ResultTableDiff } from "./resultDiff";
import { matchedConditionTotal } from "./MatchedConditions";
import { type KeyboardFocusRequest, ResultTable } from "./ResultTable";
import { HoldPanel, holdReplacesResult, RetryButton, StatePanel } from "./ScreenerStatusBands";
import type { LivePhase } from "./useScreenerLive";
import { showUpdateCommandError } from "./useScreenerStatusHooks";

const KEPT_RESULT = "이전 결과를 그대로 보입니다";
const count = (n: number) => n.toLocaleString("ko-KR");

const NOT_RUN: Record<RunBlock | "ready", { title: string; body: string }> = {
  ready: { title: "조건에 맞는 종목이 여기에 나옵니다", body: "" },
  updating: { title: "최근 관측일을 채우고 있습니다", body: "끝나면 저절로 찾습니다." },
  refetching: { title: "수정 이력을 다시 받고 있습니다", body: "끝나면 저절로 찾습니다." },
  refetch_pending: { title: "확정 이력 확인이 필요합니다", body: "위에서 업데이트를 실행해 수정 이력을 먼저 확인하세요." },
  missing_day: { title: "새 자료가 필요합니다", body: "위에서 업데이트하면 빠진 관측일을 채웁니다." },
  empty: { title: "저장소가 비어 있습니다", body: "위에서 처음 받기를 누르면 KRX 일봉을 받습니다." },
};

export interface ScreenerTableSlotProps {
  readonly windowId: WindowId | null;
  readonly screen: Screen;
  readonly asOf: ScreenerResult["asOf"];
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
  readonly menuOf?: (code: SymbolCode, name: string) => readonly MenuItem[];
}

export interface ResultsProps {
  after?: ReactNode;
  menuOf?: (code: SymbolCode, name: string) => readonly MenuItem[];
  windowId: WindowId | null;
  fittedExtra: readonly ScreenerExtraColumn[];
  renderTable?: (props: ScreenerTableSlotProps) => ReactNode;
  screen: Screen;
  draftMinuteMode: MinuteBarMode;
  onMinuteModeChange(mode: MinuteBarMode): void;
  run: ScreenRun | null;
  searching: boolean;
  hold: Hold | null;
  livePhase: LivePhase;
  rows: readonly ScreenerRow[];
  filteredRows: readonly ScreenerRow[];
  diff: ResultTableDiff;
  onPurgeExited(): void;
  onToggleBothBuy(): void;
  status: ScreenerStatus | undefined;
  block: RunBlock | null;
  onRun(): void;
  onEdit(): void;
  selected: SymbolCode | null;
  keyboardFocus: KeyboardFocusRequest | null;
  onSelect(code: SymbolCode): void;
}

export function Results({
  after,
  menuOf,
  windowId,
  fittedExtra,
  renderTable,
  screen,
  draftMinuteMode,
  onMinuteModeChange,
  run,
  searching,
  hold,
  livePhase,
  rows,
  filteredRows,
  diff,
  onPurgeExited,
  onToggleBothBuy,
  status,
  block,
  onRun,
  onEdit,
  selected,
  keyboardFocus,
  onSelect,
}: ResultsProps) {
  const { start } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const copyMode = status?.writer !== undefined;
  const result = shownResult(run);
  const queued = livePhase.kind === "backoff" && livePhase.fromServerRetryAt;
  const failure = run?.kind === "failed" && !queued ? run : null;
  const reason = failure?.error.reason ?? null;
  const message = reason === "data_changed"
    ? `조회 중 자료가 바뀌었습니다. ${failure?.error.message ?? ""}`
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
            <span className="block font-[500] text-warning">분봉 조건을 실행할 수 없습니다</span>
            <span className="block text-xs text-text-3">{message} {KEPT_RESULT}</span>
          </span>
        </div>
      );
    }
    if (reason === "stale_data" && hasMinuteConditions(screen)) {
      return (
        <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-[var(--warning-soft)] px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[500] text-warning">분봉 자료가 지연되고 있습니다</span>
            <span className="block text-xs text-text-3">{message} {KEPT_RESULT}</span>
          </span>
          <RetryButton disabled={block !== null} onClick={onRun} />
        </div>
      );
    }
    if (reason === "refetch_started") {
      return (
        <div role="status" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-accent-soft px-3 py-2">
          <span className="mt-0.5 flex-none text-text"><SpinnerIcon size={12} /></span>
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[500] text-text">수정 이력 업데이트를 자동으로 시작했습니다</span>
            <span className="block text-xs text-text-3">{message} {KEPT_RESULT}</span>
          </span>
        </div>
      );
    }
    if (reason === "refetch_in_progress") {
      return (
        <div role="status" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-accent-soft px-3 py-2">
          <span className="mt-0.5 flex-none text-text"><SpinnerIcon size={12} /></span>
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[500] text-text">수정 이력 업데이트가 진행 중입니다</span>
            <span className="block text-xs text-text-3">{message} {KEPT_RESULT}</span>
          </span>
          <RetryButton disabled onClick={onRun} />
        </div>
      );
    }
    if (reason === "refetch_required") {
      return (
        <div role="alert" className="flex max-h-[40%] flex-none items-start gap-2 overflow-y-auto border-b border-line-subtle bg-[var(--warning-soft)] px-3 py-2">
          <span className="min-w-0 flex-1 text-s">
            <span className="block font-[500] text-warning">확정 이력 확인이 필요합니다</span>
            <span className="block text-xs text-text-3">{message} {KEPT_RESULT}</span>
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
          <span className="block text-xs text-text-3">{KEPT_RESULT}</span>
        </span>
        <RetryButton disabled={block !== null} onClick={onRun} />
      </div>
    );
  };
  if (hold && holdReplacesResult(hold, result !== null)) return <HoldPanel hold={hold} windowId={windowId} />;
  if (result) return (
    <>
      {renderFailureBanner()}
      <ResultList
        after={after}
        menuOf={menuOf}
        windowId={windowId}
        fittedExtra={fittedExtra}
        renderTable={renderTable}
        screen={screen}
        draftMinuteMode={draftMinuteMode}
        onMinuteModeChange={onMinuteModeChange}
        result={result}
        rows={rows}
        filteredRows={filteredRows}
        diff={diff}
        onPurgeExited={onPurgeExited}
        onToggleBothBuy={onToggleBothBuy}
        status={status}
        running={searching}
        onEdit={onEdit}
        selected={selected}
        keyboardFocus={keyboardFocus}
        onSelect={onSelect}
      />
    </>
  );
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
          <StatePanel title="분봉 자료가 지연되고 있습니다" tone="warning" action={<RetryButton disabled={block !== null} onClick={onRun} />}>
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_started") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel title="수정 이력 업데이트를 자동으로 시작했습니다" tone="info">
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_in_progress") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel title="수정 이력 업데이트가 진행 중입니다" tone="info" action={<RetryButton disabled onClick={onRun} />}>
            {message}
          </StatePanel>
        </div>
      );
    }
    if (reason === "refetch_required") {
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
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
        <StatePanel title="실행하지 못했습니다" tone="danger" action={<RetryButton disabled={block !== null} onClick={onRun} />}>
          결과 없음. {message}
        </StatePanel>
      </div>
    );
  }
  if (run?.kind === "running" || queued) return <div className="min-h-0 flex-1 overflow-y-auto"><FirstRun universe={status?.fullHistory.total ?? null} queued={queued} /></div>;
  const { title, body } = NOT_RUN[block ?? "ready"];
  const copyModeBody = copyMode && (block === "empty" || block === "missing_day" || block === "refetch_pending")
    ? "자료가 업데이트되면 저절로 찾습니다."
    : body;
  return <div className="min-h-0 flex-1 overflow-y-auto"><StatePanel title={title}>{copyModeBody}</StatePanel></div>;
}

function FirstRun({ universe, queued }: { universe: number | null; queued: boolean }) {
  const label = queued ? "요청이 많아 잠시 뒤 찾습니다" : universe ? `찾는 중 · 대상 ${count(universe)}종목` : "찾는 중";
  return (
    <section aria-label="결과" aria-busy="true" className="flex flex-col">
      <p role="status" className="flex h-[var(--ctl-m)] flex-none items-center gap-2 px-3 text-s text-text-2"><SpinnerIcon size={12} />{label}</p>
      <div aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex h-[var(--row-pair-h)] items-center gap-2 px-3">
            <span className="size-[var(--list-mark)] flex-none rounded-full bg-raised" />
            <span className="h-3 flex-1 rounded-s bg-raised" style={{ maxWidth: `${60 - (index % 3) * 12}%` }} />
            <span className="h-3 w-16 rounded-s bg-raised" />
            <span className="h-4 w-16 rounded-s bg-raised" />
          </div>
        ))}
      </div>
    </section>
  );
}

interface ResultListProps extends Omit<ResultsProps, "run" | "block" | "onRun" | "searching" | "livePhase" | "hold"> {
  result: ScreenerResult;
  running: boolean;
}

function ResultList({
  after,
  menuOf,
  windowId,
  fittedExtra,
  renderTable,
  screen,
  draftMinuteMode,
  onMinuteModeChange,
  result,
  rows,
  filteredRows,
  diff,
  onPurgeExited,
  onToggleBothBuy,
  status,
  running,
  onEdit,
  selected,
  keyboardFocus,
  onSelect,
}: ResultListProps) {
  const { start } = useUpdateCommands();
  const offline = useFeedBeforeConnect() !== null;
  const needsKiwoom = useScreenerRefreshNeedsKiwoom();
  const publicMode = usePublicMode();
  const sort = useScreenerStore((s) => s.sort);
  const setSort = useScreenerStore((s) => s.setSort);
  const scrollRef = useRef<HTMLDivElement>(null);
  const left = result.excluded.listedTooShort + result.excluded.historyShort;
  const minuteUncovered = result.excluded.minuteUncovered ?? 0;
  const minuteBasis = result.minuteBasis;
  const hasCalendar = hasCalendarConditions(screen);
  const meeting = matchedConditionTotal(screen) > 0 ? "조건에 맞는" : "조건을 모두 만족하는";
  const refetch = status?.refetch;
  const hasPersistentMismatch = refetch !== undefined && refetch.persistentMismatchCount > 0;
  const cannotRecheck = offline || needsKiwoom || publicMode || isUpdating(status);
  const recheckTitle = publicMode ? PUBLIC_UPDATE_TOOLTIP : needsKiwoom ? SCREENER_REFRESH_TOOLTIP : undefined;
  const tableProps: ScreenerTableSlotProps = {
    windowId,
    screen,
    asOf: result.asOf,
    rows: filteredRows,
    selected,
    keyboardFocus,
    fittedExtra,
    scrollerRef: scrollRef,
    sort,
    diff,
    onPurgeExited,
    onSort: setSort,
    onSelect,
    menuOf,
  };

  return (
    <section aria-label="결과" aria-busy={running} className="relative flex min-h-0 flex-1 flex-col">
      {minuteBasis && (
        <div data-minute-basis className="flex flex-none flex-wrap items-center gap-1 border-b border-line-subtle px-3 py-1 text-xs">
          <span className="rounded-s bg-raised px-2 py-0.5 font-[500] text-text-2">{MINUTE_SESSION_LABEL[minuteBasis.session]}</span>
          {hasCalendar && (
            <span className="text-text-3">일봉 {result.asOf.slice(5).replace("-", "/")} 현재 봉</span>
          )}
          {minuteBasis.periods.map((item) => (
            <span key={item.period} className="rounded-s bg-accent-soft px-2 py-0.5 font-[500] text-text">
              {minutePeriodBadge(item, minuteBasis.session, result.asOf)}
            </span>
          ))}
          {minuteBasis.quoteWatermark !== undefined && (
            <span data-quote-watermark className="text-text-3">
              {quoteWatermarkBadge(minuteBasis.quoteWatermark, result.asOf)}
            </span>
          )}
          {minuteUncovered > 0 && (
            <span className="text-text-3">분봉 없음 {count(minuteUncovered)}종목</span>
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
          className="flex flex-none items-start gap-2 border-b border-line-subtle bg-[var(--warning-soft)] px-3 py-2 text-xs"
        >
          <span className="conn-dot mt-1 flex-none" data-tone="amber" />
          <div className="min-w-0 flex-1">
            <p className="font-[500] text-warning">
              수정 이력 불일치 지속 {count(refetch.persistentMismatchCount)}종목 제외 ({formatMismatchSample(refetch.persistentMismatches, refetch.persistentMismatchCount)})
            </p>
            <p className="mt-0.5 leading-[1.45] text-text-3">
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
      {rows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel
            title="결과 없음"
            action={<button type="button" className="btn btn-sm phone:h-11" onClick={onEdit}><PenIcon size={14} />조건식 고치기</button>}
          >
            {result.missingSummary > 0
              ? `확인한 자료에서는 ${meeting} 종목이 없습니다. 자료 누락 ${count(result.missingSummary)}종목은 판정할 수 없습니다.`
              : `대상 ${count(result.universe)}종목 가운데 ${meeting} 종목이 없습니다.`}
            {left > 0 && ` 상장 기간이나 이력이 짧아 ${count(left)}종목이 빠졌습니다.`}
            {minuteUncovered > 0 && ` 분봉이 없는 ${count(minuteUncovered)}종목은 판정에서 빠졌습니다.`}
          </StatePanel>
          {after}
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StatePanel
            title="양매수 종목이 없습니다"
            action={<button type="button" className="btn btn-sm phone:h-11" onClick={onToggleBothBuy}>모두 보기</button>}
          >
            프로그램과 고래가 함께 산 종목이 없습니다.
          </StatePanel>
        </div>
      ) : (
        <>
          <div
            ref={scrollRef}
            data-screener-scroll
            className={
              renderTable
                ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                : "min-h-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-width:none]"
            }
          >
            {renderTable ? renderTable(tableProps) : <><ResultTable {...tableProps} />{after}</>}
          </div>
          {!renderTable && <OverlayScrollbar scroller={scrollRef} />}
        </>
      )}
    </section>
  );
}
