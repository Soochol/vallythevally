import type { UseQueryResult } from "@tanstack/react-query";
import { Fragment, type ReactNode, type RefObject, useCallback, useMemo, useState } from "react";
import type { MinuteBarMode } from "../../api/generated/MinuteBarMode";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import type { Screens } from "../../api/generated/Screens";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { hasCustomConditions, type Hold, screenHold } from "../../lib/customCondition";
import {
  hasMinuteConditions,
  isBarKind,
  isMinutePeriod,
  type RunBlock,
  SCREENER_QUICK_PRESETS,
  type ScreenerExtraColumn,
  type ScreenerQuickPreset,
} from "../../lib/screener";
import {
  runOf,
  type ScreenRun,
  shownResult,
  useScreenerStore,
} from "../../stores/screener";
import { ChevronRightIcon, PlusIcon, SlidersIcon } from "../../ui/icons";
import {
  PhoneHeaderPortal,
  type PhoneScreenerTabId,
  usePhoneShellStore,
} from "../phone-shell";
import {
  checkCondition,
  draftMinuteBars,
  draftOf,
  MAX_CONDITIONS,
  setMinuteBars,
} from "../screen-dialog/screenForm";
import { clausesOf, JOIN_LABEL } from "../screen-dialog/clauses";
import { type ConditionChoice, pickCondition } from "../screen-dialog/conditionPick";
import { useFullRefusal } from "./useFullRefusal";
import { PhoneViewChoice } from "../phone-shell/PhoneViewChoice";
import { Segmented } from "../ui/Segmented";
import { ChangedBadge } from "./ChangedBadge";
import { useCustomContext } from "./customContext";
import {
  formatConditionLabel,
  formatConditionValue,
  formatExcludeSummary,
  formatMarketsSummary,
  formatResultTimestamp,
  previewButtonLabel,
  summarizeConditionsLine,
} from "./phoneScreenerModel";
import { type PhoneScreenerSheet, PhoneScreenerSheets } from "./PhoneScreenerSheets";
import { dropPendingOpen } from "./resultActions";
import type { ResultTableDiff } from "./resultDiff";
import type { ChosenScreen, ScreenEditing, ScreenEntry } from "./screenEditing";
import { Results, type ScreenerTableSlotProps } from "./ScreenerResults";
import {
  NoScreen,
  StatusErrorBand,
  UpdateBand,
  writerNotice,
  WriterStatus,
} from "./ScreenerStatusBands";
import { usePhoneScreenerPreviewCount } from "./usePhoneScreenerPreviewCount";
import type { LivePhase } from "./useScreenerLive";
import "./phoneScreener.css";

const SCREENER_VIEWS: readonly { readonly value: PhoneScreenerTabId; readonly label: string }[] = [
  { value: "results", label: "결과" },
  { value: "conditions", label: "조건" },
  { value: "saved", label: "내 조건식" },
];

const BLOCK_HINT: Record<RunBlock, string> = {
  updating: "최근 관측일을 채우는 동안에는 실행할 수 없습니다",
  refetching: "수정 이력을 다시 받는 동안에는 실행할 수 없습니다",
  refetch_pending: "수정 이력을 먼저 확인해야 실행할 수 있습니다",
  missing_day: "자료가 모자라 실행할 수 없습니다",
  empty: "받은 자료가 없어 실행할 수 없습니다",
};

export interface PhoneScreenerViewProps {
  readonly panelRef: RefObject<HTMLElement | null>;
  readonly screenEditing: ScreenEditing;
  readonly screens: UseQueryResult<Screens>;
  readonly entries: readonly ScreenEntry[];
  readonly chosen: ChosenScreen | null;
  readonly screen: Screen | null;
  readonly run: ScreenRun | null;
  readonly result: ScreenerResult | null;
  readonly searching: boolean;
  readonly hold: Hold | null;
  readonly livePhase: LivePhase;
  readonly rows: readonly ScreenerRow[];
  readonly filteredRows: readonly ScreenerRow[];
  readonly diff: ResultTableDiff;
  readonly onPurgeExited: () => void;
  readonly onlyBothBuy: boolean;
  readonly bothBuyKnown: boolean;
  readonly onToggleBothBuy: () => void;
  readonly status: ScreenerStatus | undefined;
  readonly statusError: string | null;
  readonly onRetryStatus: () => void;
  readonly showUpdateBand: boolean;
  readonly offline: boolean;
  readonly block: RunBlock | null;
  readonly runBlocked: boolean;
  readonly draftMinuteMode: MinuteBarMode;
  readonly onMinuteModeChange: (mode: MinuteBarMode) => void;
  readonly onRun: () => void;
  readonly selected: SymbolCode | null;
  readonly onSelect: (code: SymbolCode) => void;
  readonly renderTable: (props: ScreenerTableSlotProps) => ReactNode;
  readonly fittedExtra: readonly ScreenerExtraColumn[];
  readonly allExtraColumns: readonly ScreenerExtraColumn[];
  readonly onPointerDownCapture: () => void;
  readonly onFocusCapture: () => void;
}

export function PhoneScreenerView({
  panelRef,
  screenEditing,
  screens,
  entries,
  chosen,
  screen,
  run,
  result,
  searching,
  hold,
  livePhase,
  rows,
  filteredRows,
  diff,
  onPurgeExited,
  onlyBothBuy,
  bothBuyKnown,
  onToggleBothBuy,
  status,
  statusError,
  onRetryStatus,
  showUpdateBand,
  offline,
  block,
  runBlocked,
  draftMinuteMode,
  onMinuteModeChange,
  onRun,
  selected,
  onSelect,
  renderTable,
  fittedExtra,
  allExtraColumns,
  onPointerDownCapture,
  onFocusCapture,
}: PhoneScreenerViewProps) {
  const activeTab = usePhoneShellStore((s) => s.screenerTab);
  const setScreenerTab = usePhoneShellStore((s) => s.setScreenerTab);
  const runs = useScreenerStore((s) => s.runs);
  const [sheet, setSheet] = useState<PhoneScreenerSheet | null>(null);

  const custom = useCustomContext(
    entries.some((entry) => hasCustomConditions(entry.source)) || chosen?.draft.conditions.some((line) => line.kind === "custom_indicator")
      ? "used"
      : "none",
  );

  const closeSheet = useCallback(() => setSheet(null), []);

  const handleTabSelect = useCallback(
    (tab: PhoneScreenerTabId) => {
      closeSheet();
      setScreenerTab(tab);
    },
    [closeSheet, setScreenerTab],
  );

  const previewEnabled =
    activeTab === "conditions" ||
    sheet?.kind === "condition" ||
    sheet?.kind === "markets" ||
    sheet?.kind === "exclude";

  const preview = usePhoneScreenerPreviewCount({
    enabled: previewEnabled,
    screen: chosen?.runnable.ok ? chosen.runnable.screen : null,
    valid: chosen?.runnable.ok ?? false,
    dirty: chosen?.dirty ?? false,
    runBlocked: runBlocked || hold !== null,
    currentCount: result?.rows.length ?? null,
  });

  const handleCreateNew = useCallback(() => {
    dropPendingOpen();
    screenEditing.create();
    closeSheet();
    setScreenerTab("conditions");
  }, [screenEditing, closeSheet, setScreenerTab]);

  const handleCreatePreset = useCallback(
    (preset: ScreenerQuickPreset) => {
      dropPendingOpen();
      screenEditing.create();
      screenEditing.edit(() => draftOf({ id: "", ...preset.screen }));
      closeSheet();
      setScreenerTab("conditions");
    },
    [screenEditing, closeSheet, setScreenerTab],
  );

  const handleChooseSaved = useCallback(
    (id: string) => {
      dropPendingOpen();
      screenEditing.choose(id);
      closeSheet();
      setScreenerTab("results");
    },
    [screenEditing, closeSheet, setScreenerTab],
  );

  const handleApplyAndShowResults = useCallback(async () => {
    if (!chosen) {
      setScreenerTab("results");
      return;
    }
    if (chosen.dirty) {
      if (!chosen.runnable.ok) {
        await screenEditing.run();
        return;
      }
      const saved = await screenEditing.save();
      if (!saved) return;
    }
    closeSheet();
    setScreenerTab("results");
  }, [chosen, screenEditing, closeSheet, setScreenerTab]);

  const refusal = useFullRefusal(chosen?.draft ?? null);
  const handleAddCondition = (pick: ConditionChoice) => {
    if (!chosen) return;
    const target = { add: chosen.draft.conditions.at(-1)?.period ?? "D" };
    const picked = pickCondition(chosen.draft, target, pick);
    if (!picked.ok) return refusal.refuse();
    screenEditing.edit((draft) => {
      const next = pickCondition(draft, target, pick);
      return next.ok ? next.draft : draft;
    });
    setSheet({ kind: "condition", key: picked.key });
  };

  const hasMinuteInDraft = useMemo(
    () =>
      chosen !== null &&
      chosen.draft.conditions.some((line) => isBarKind(line.kind) && isMinutePeriod(line.period)),
    [chosen],
  );

  const minuteInScreen = screen !== null && hasMinuteConditions(screen);
  const minuteResult = result?.minuteBasis !== undefined || minuteInScreen;
  const notice = status?.writer ? writerNotice(status, status.writer) : null;

  const headerTitle = activeTab === "saved" ? "내 조건식" : (chosen?.title ?? "조건검색");
  const applyLabel = previewButtonLabel({
    loading: preview.loading,
    saving: chosen?.saving ?? false,
    count: preview.count,
  });
  const sheetDoneLabel = previewButtonLabel({
    loading: preview.loading,
    saving: false,
    count: preview.count,
    fallback: "확인",
  });

  return (
    <aside
      ref={panelRef}
      aria-label="조건검색"
      data-chart-control
      data-mode="today"
      data-phone-screener-tab={activeTab}
      className="phone-scr-root"
      onPointerDownCapture={onPointerDownCapture}
      onFocusCapture={onFocusCapture}
    >
      <PhoneHeaderPortal
        owner="screener"
        titleSlot={
          <h1 className="phone-shell-title" data-testid="phone-header-title">
            {headerTitle}
          </h1>
        }
        actions={
          activeTab === "results" && chosen !== null ? (
            <button
              type="button"
              className="phone-shell-icon-btn"
              aria-label="정렬과 표시 설정"
              data-testid="phone-screener-options-btn"
              onClick={() => setSheet({ kind: "options" })}
            >
              <SlidersIcon size={20} />
            </button>
          ) : null
        }
      />

      <PhoneViewChoice label="조건검색 보기" options={SCREENER_VIEWS} value={activeTab} onChange={handleTabSelect} />

      {offline && status?.lastDay && (
        <p className="phone-scr-offline">
          저장된 일봉 {status.lastDay.slice(5).replace("-", "/")}까지 · 오늘 시세는 연결 뒤에 합칩니다
        </p>
      )}
      {statusError !== null && (
        <StatusErrorBand message={statusError} onRetry={onRetryStatus} />
      )}
      {showUpdateBand && status && <UpdateBand status={status} />}

      <div className="phone-scr-main">
        {activeTab === "results" && (
          <>
            {status?.writer && notice && !result && (
              <p className="flex flex-none border-b border-line-subtle px-3 py-1">
                <WriterStatus state={status.writer.state} notice={notice} detailed />
              </p>
            )}
            {chosen && screen ? (
              <>
                <button
                  type="button"
                  className="phone-scr-cond-bar"
                  data-testid="phone-screener-condition-summary"
                  onClick={() => handleTabSelect("conditions")}
                >
                  <span className="phone-scr-cond-line">
                    {summarizeConditionsLine(chosen.draft)}
                  </span>
                  <span className="phone-scr-cond-meta num">
                    <span data-result-summary="" className="phone-scr-cond-count">
                      {hold?.kind === "broken"
                        ? "찾지 않음"
                        : result
                        ? onlyBothBuy
                          ? `${filteredRows.length.toLocaleString("ko-KR")} / ${rows.length.toLocaleString("ko-KR")}종목`
                          : `${rows.length.toLocaleString("ko-KR")}종목`
                        : searching
                          ? "찾는 중"
                          : "결과 대기"}
                    </span>
                    {(diff.enteredCount > 0 || diff.exitedCount > 0) && (
                      <span data-diff-counts className="phone-scr-cond-diff">
                        {diff.enteredCount > 0 && (
                          <span className="phone-scr-diff-in">
                            +{diff.enteredCount.toLocaleString("ko-KR")}
                          </span>
                        )}
                        {diff.exitedCount > 0 && (
                          <span className="phone-scr-diff-out">
                            −{diff.exitedCount.toLocaleString("ko-KR")}
                          </span>
                        )}
                      </span>
                    )}
                    {result && (
                      <span className="phone-scr-cond-time">{formatResultTimestamp(result)}</span>
                    )}
                    {chosen.dirty && <ChangedBadge />}
                  </span>
                </button>
                {block && <p className="phone-scr-block-note">{BLOCK_HINT[block]}</p>}
                <Results
                  windowId={null}
                  fittedExtra={fittedExtra}
                  renderTable={renderTable}
                  screen={screen}
                  draftMinuteMode={draftMinuteMode}
                  onMinuteModeChange={onMinuteModeChange}
                  run={run}
                  searching={searching}
                  hold={hold}
                  livePhase={livePhase}
                  rows={rows}
                  filteredRows={filteredRows}
                  diff={diff}
                  onPurgeExited={onPurgeExited}
                  onToggleBothBuy={onToggleBothBuy}
                  status={status}
                  block={block}
                  onRun={onRun}
                  onEdit={() => handleTabSelect("conditions")}
                  selected={selected}
                  keyboardFocus={null}
                  onSelect={onSelect}
                />
              </>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <NoScreen
                  query={screens}
                  onCreate={handleCreateNew}
                  onPreset={handleCreatePreset}
                />
              </div>
            )}
          </>
        )}

        {activeTab === "conditions" && (
          chosen ? (
            <div className="phone-scr-scroll" data-testid="phone-screener-conditions-pane">
              <div className="phone-scr-group-label">조건</div>
              {clausesOf(chosen.draft).map((clause) => (
                <div key={clause[0]!.key} className="phone-scr-clause" data-block={clause.length > 1 || undefined}>
                  {clause.map((line, position) => {
                    const checked = checkCondition(line, custom);
                    return (
                      <Fragment key={line.key}>
                        {position > 0 && <div className="phone-scr-or">{JOIN_LABEL.or}</div>}
                        <button
                          type="button"
                          className="phone-scr-li"
                          data-testid="phone-screener-cond-item"
                          data-invalid={!checked.ok ? "true" : undefined}
                          onClick={() => setSheet({ kind: "condition", key: line.key })}
                        >
                          <span className="phone-scr-li-label">{formatConditionLabel(line)}</span>
                          <span className="phone-scr-li-val">
                            <span className="phone-scr-li-val-text phone-scr-li-val-strong phone-scr-li-val-full">
                              {formatConditionValue(line)}
                            </span>
                            <ChevronRightIcon size={16} />
                          </span>
                        </button>
                      </Fragment>
                    );
                  })}
                </div>
              ))}
              <button
                type="button"
                className="phone-scr-li phone-scr-li-add"
                data-testid="phone-screener-add-cond"
                disabled={chosen.draft.conditions.length >= MAX_CONDITIONS || chosen.saving}
                onClick={() => { refusal.dismiss(); setSheet({ kind: "addCondition" }); }}
              >
                <span className="phone-scr-li-label">
                  <PlusIcon size={16} />
                  조건 더하기
                </span>
              </button>

              {hold && (
                <div className="phone-scr-alerts">
                  <p role={hold.kind === "broken" ? "alert" : "status"}>{hold.message}</p>
                </div>
              )}

              <div className="phone-scr-group-label">대상</div>
              <button
                type="button"
                className="phone-scr-li"
                data-testid="phone-screener-markets-btn"
                onClick={() => setSheet({ kind: "markets" })}
              >
                <span className="phone-scr-li-label">시장</span>
                <span className="phone-scr-li-val">
                  <span className="phone-scr-li-val-text phone-scr-li-val-strong">
                    {formatMarketsSummary(chosen.draft.markets)}
                  </span>
                  <ChevronRightIcon size={16} />
                </span>
              </button>
              <button
                type="button"
                className="phone-scr-li"
                data-testid="phone-screener-exclude-btn"
                onClick={() => setSheet({ kind: "exclude" })}
              >
                <span className="phone-scr-li-label">빼는 종목</span>
                <span className="phone-scr-li-val">
                  <span className="phone-scr-li-val-text phone-scr-li-val-strong">
                    {formatExcludeSummary(chosen.draft.exclude)}
                  </span>
                  <ChevronRightIcon size={16} />
                </span>
              </button>
              {hasMinuteInDraft && (
                <div className="phone-scr-minute-row">
                  <span className="phone-scr-li-label">분봉 기준</span>
                  <Segmented
                    mode="radio"
                    variant="plain"
                    label="분봉 기준"
                    value={draftMinuteBars(chosen.draft)}
                    onChange={(mode) => screenEditing.edit((d) => setMinuteBars(d, mode))}
                    options={[
                      { value: "confirmed", label: "확정 봉" },
                      { value: "current", label: "현재 봉 포함" },
                    ]}
                  />
                </div>
              )}

              <div className="phone-scr-group-label">조건식</div>
              <button
                type="button"
                className="phone-scr-li"
                data-testid="phone-screener-name-btn"
                onClick={() => setSheet({ kind: "screenMeta" })}
              >
                <span className="phone-scr-li-label">이름</span>
                <span className="phone-scr-li-val">
                  <span className="phone-scr-li-val-text phone-scr-li-val-strong">
                    {chosen.title}
                  </span>
                  <ChevronRightIcon size={16} />
                </span>
              </button>

              {(chosen.nameError !== null || chosen.alerts.length > 0) && (
                <div className="phone-scr-alerts">
                  {chosen.nameError && <p role="alert">{chosen.nameError}</p>}
                  {chosen.alerts.map((message) => (
                    <p key={message} role="alert">
                      {message}
                    </p>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="btn-primary phone-scr-cta"
                data-testid="phone-screener-apply-btn"
                disabled={chosen.saving}
                onClick={() => void handleApplyAndShowResults()}
              >
                {applyLabel}
              </button>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <NoScreen
                query={screens}
                onCreate={handleCreateNew}
                onPreset={handleCreatePreset}
              />
            </div>
          )
        )}

        {activeTab === "saved" && (
          <div className="phone-scr-scroll" data-testid="phone-screener-saved-pane">
            {entries.map((entry) => {
              const isSelected = chosen?.source.id === entry.source.id;
              const cached = shownResult(runOf(runs, entry.source));
              const metaText =
                screenHold(entry.source, custom.shelf)?.kind === "broken"
                  ? "찾지 않음"
                  : cached !== null
                  ? `${cached.rows.length.toLocaleString("ko-KR")}종목`
                  : `조건 ${entry.conditions}개`;
              return (
                <button
                  key={entry.source.id}
                  type="button"
                  className="phone-scr-li phone-scr-saved-item"
                  data-testid="phone-screener-saved-item"
                  data-selected={isSelected ? "true" : undefined}
                  onClick={() => handleChooseSaved(entry.source.id)}
                >
                  <span className="phone-scr-li-label">
                    {entry.title}
                    {entry.dirty && <ChangedBadge />}
                  </span>
                  <span className="phone-scr-li-val num">
                    <span className="phone-scr-li-val-text">{metaText}</span>
                    <ChevronRightIcon size={16} />
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              className="phone-scr-li phone-scr-li-add"
              data-testid="phone-screener-new-btn"
              onClick={handleCreateNew}
            >
              <span className="phone-scr-li-label">
                <PlusIcon size={16} />
                새 조건식
              </span>
            </button>

            <div className="phone-scr-group-label">빠른 시작</div>
            {SCREENER_QUICK_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="phone-scr-li"
                data-testid="phone-screener-preset-item"
                onClick={() => handleCreatePreset(preset)}
              >
                <span className="phone-scr-li-label">{preset.label}</span>
                <span className="phone-scr-li-val">
                  <PlusIcon size={16} />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <PhoneScreenerSheets
        sheet={sheet}
        chosen={chosen}
        screen={screen}
        screenEditing={screenEditing}
        allExtraColumns={allExtraColumns}
        minuteInScreen={minuteInScreen}
        minuteResult={minuteResult}
        onlyBothBuy={onlyBothBuy}
        bothBuyKnown={bothBuyKnown}
        onToggleBothBuy={onToggleBothBuy}
        sheetDoneLabel={sheetDoneLabel}
        addRefused={refusal.refused}
        onAddCondition={handleAddCondition}
        onClose={closeSheet}
      />
    </aside>
  );
}
