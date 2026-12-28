import { useId, useMemo, useState } from "react";
import type { Screen } from "../../api/generated/Screen";
import {
  DEFAULT_SORT,
  EXCLUDE_LABEL,
  isBarKind,
  isMinuteOnlyKind,
  isMinutePeriod,
  isRankColumn,
  MARKET_LABEL,
  nextSort,
  type ResultSortKey,
  SCREENER_COLUMN_LABEL,
  SCREENER_EXTRA_COLUMNS,
  type ScreenerExtraColumn,
} from "../../lib/screener";
import { conditionHold, CUSTOM_MINUTE_NOTE } from "../../lib/customCondition";
import { useScreenerStore } from "../../stores/screener";
import { CopyIcon, TrashIcon } from "../../ui/icons";
import { Select } from "../menu/Select";
import { PhoneBottomSheet } from "../phone-shell";
import { type Join, JOIN_LABEL, joinAbove } from "../screen-dialog/clauses";
import { type ConditionChoice, FULL_CONDITIONS, groupChoices, searchConditionChoices } from "../screen-dialog/conditionPick";
import {
  CustomParams,
  errorText,
  KindFields,
  type LineUi,
  NumberBox,
  Word,
} from "../screen-dialog/ConditionFields";
import {
  checkCondition,
  type ConditionDraft,
  editCondition,
  editNumber,
  type ExcludeGroup,
  excludesIn,
  type FieldKey,
  hasPivotBreakoutOption,
  kindChoiceOf,
  MARKETS,
  removeCondition,
  setJoin,
  toggleExclude,
  toggleMarket,
  togglePivotBreakoutOption,
} from "../screen-dialog/screenForm";
import { Switch } from "../ui/Switch";
import { useCustomContext } from "./customContext";
import { PREVIOUS_DAY_NOTE } from "./SentenceFields";
import { MINUTE_PERIOD_SELECT_OPTIONS, PERIOD_SELECT_OPTIONS } from "./NumberToken";
import { formatConditionLabel } from "./phoneScreenerModel";
import { dropPendingOpen } from "./resultActions";
import { resultSortLabel } from "./ResultSortMenu";
import type { ChosenScreen, ScreenEditing } from "./screenEditing";
import { activeScreenerColumns, autoScreenerColumns } from "./ScreenerColumnPicker";
import { removeChosen } from "./useScreenEditing";

const JOINS: readonly Join[] = ["and", "or"];

function JoinChoice({ label, value, onChoose }: { readonly label: string; readonly value: Join; readonly onChoose: (join: Join) => void }) {
  return (
    <div className="phone-scr-join-row" role="group" aria-label={label}>
      <span>{label}</span>
      {JOINS.map((join) => (
        <button key={join} type="button" className="phone-scr-chip" aria-pressed={value === join} onClick={() => onChoose(join)}>
          {JOIN_LABEL[join]}
        </button>
      ))}
    </div>
  );
}

const BASE_SORT_KEYS: readonly ResultSortKey[] = [
  DEFAULT_SORT.key,
  "changeRate",
  "close",
  "tradedMillionWon",
  "name",
];

const EXCLUDE_SECTIONS: readonly { readonly group: ExcludeGroup; readonly label: string }[] = [
  { group: "kind", label: "종류 제외" },
  { group: "status", label: "상태 제외" },
];

export type PhoneScreenerSheet =
  | { readonly kind: "options" }
  | { readonly kind: "condition"; readonly key: number }
  | { readonly kind: "addCondition" }
  | { readonly kind: "markets" }
  | { readonly kind: "exclude" }
  | { readonly kind: "screenMeta" };

export interface PhoneScreenerSheetsProps {
  readonly sheet: PhoneScreenerSheet | null;
  readonly chosen: ChosenScreen | null;
  readonly screen: Screen | null;
  readonly screenEditing: ScreenEditing;
  readonly allExtraColumns: readonly ScreenerExtraColumn[];
  readonly minuteInScreen: boolean;
  readonly minuteResult: boolean;
  readonly onlyBothBuy: boolean;
  readonly bothBuyKnown: boolean;
  readonly onToggleBothBuy: () => void;
  readonly sheetDoneLabel: string;
  readonly addRefused: boolean;
  readonly onAddCondition: (pick: ConditionChoice) => void;
  readonly onClose: () => void;
}

export function PhoneScreenerSheets({
  sheet,
  chosen,
  screen,
  screenEditing,
  allExtraColumns,
  minuteInScreen,
  minuteResult,
  onlyBothBuy,
  bothBuyKnown,
  onToggleBothBuy,
  sheetDoneLabel,
  addRefused,
  onAddCondition,
  onClose,
}: PhoneScreenerSheetsProps) {
  const ids = useId();
  const sort = useScreenerStore((s) => s.sort);
  const setSort = useScreenerStore((s) => s.setSort);
  const extraColumns = useScreenerStore((s) => s.extraColumns);
  const hiddenAutoColumns = useScreenerStore((s) => s.hiddenAutoColumns);
  const followMinutePeriod = useScreenerStore((s) => s.followMinutePeriod);
  const setFollowMinutePeriod = useScreenerStore((s) => s.setFollowMinutePeriod);
  const toggleColumn = useScreenerStore((s) => s.toggleColumn);
  const [kindQuery, setKindQuery] = useState("");

  const closeAll = () => {
    setKindQuery("");
    onClose();
  };

  if (sheet?.kind !== "addCondition" && kindQuery !== "") setKindQuery("");

  const activeConditionLine = useMemo(() => {
    if (sheet?.kind !== "condition" || !chosen) return null;
    const index = chosen.draft.conditions.findIndex((item) => item.key === sheet.key);
    if (index < 0) return null;
    return { line: chosen.draft.conditions[index]!, index };
  }, [sheet, chosen]);

  const autoCols = useMemo(
    () => (screen ? autoScreenerColumns(screen.conditions) : new Set<ScreenerExtraColumn>()),
    [screen],
  );
  const activeCols = useMemo(
    () => (screen ? activeScreenerColumns(screen.conditions, extraColumns, hiddenAutoColumns) : []),
    [screen, extraColumns, hiddenAutoColumns],
  );
  const columnChoices = useMemo(
    () => SCREENER_EXTRA_COLUMNS.filter((col) => !isRankColumn(col) || autoCols.has(col)),
    [autoCols],
  );
  const sortKeys = useMemo(
    () => [...new Set<ResultSortKey>([...BASE_SORT_KEYS, ...allExtraColumns])],
    [allExtraColumns],
  );

  const custom = useCustomContext(chosen?.draft.conditions.some((line) => line.kind === "custom_indicator") ? "used" : "none");

  const filteredKindGroups = useMemo(() => groupChoices(searchConditionChoices(kindQuery, { hints: true })), [kindQuery]);

  const renderConditionSheetContent = () => {
    if (!chosen || !activeConditionLine) return null;
    const { line, index } = activeConditionLine;
    const checked = checkCondition(line, custom);
    const hold = checked.ok && checked.condition.kind === "custom_indicator" ? conditionHold(checked.condition, custom.shelf) : null;
    const ui: LineUi = {
      custom,
      label: `조건 ${index + 1}`,
      base: `${ids}-cond-${line.key}`,
      kind: kindChoiceOf(line),
      errors: checked.ok ? {} : checked.errors,
      numberPeriod: {
        value: line.period,
        apply: (field, value, period) =>
          screenEditing.edit((d) => editCondition(d, editNumber(line, field, value, period))),
      },
    };
    const isBar = isBarKind(line.kind);
    const above = chosen.draft.conditions[index - 1];
    const below = chosen.draft.conditions[index + 1];
    const chooseJoin = (key: number) => (join: Join) => screenEditing.edit((d) => setJoin(d, key, join));
    const updateLine = (next: ConditionDraft) =>
      screenEditing.edit((d) => editCondition(d, next));

    return (
      <div className="phone-scr-sheet-section">
        <div className="sentence-condition phone-scr-cond-editor">
          {isBar && (
            <>
              <Select
                label={`${ui.label} 봉 주기`}
                value={line.period}
                options={
                  isMinuteOnlyKind(line.kind)
                    ? MINUTE_PERIOD_SELECT_OPTIONS
                    : PERIOD_SELECT_OPTIONS
                }
                onChange={(period) => updateLine({ ...line, period })}
                className="ui-field px-2"
              />
              <span>최근</span>
              <Word>
                <NumberBox
                  ui={ui}
                  field="recentBars"
                  value={line.recentBars}
                  onChange={(recentBars) => updateLine({ ...line, recentBars })}
                />
                봉
              </Word>
              <span>이내에</span>
            </>
          )}
          <KindFields ui={ui} line={line} onChange={updateLine} />
          {isBar && <span>봉이 있다</span>}
        </div>

        {line.kind === "price_compare" && line.bar !== "same" && isMinutePeriod(line.period) && <p className="text-xs text-text-3">{PREVIOUS_DAY_NOTE}</p>}
        {line.kind === "custom_indicator" && <CustomParams ui={ui} line={line} onChange={updateLine} />}
        {line.kind === "custom_indicator" && isMinutePeriod(line.period) && <p className="text-xs text-text-3">{CUSTOM_MINUTE_NOTE}</p>}
        {hold && <p role={hold.kind === "broken" ? "alert" : "status"} className="text-xs text-warning">{hold.message}</p>}

        {line.kind === "volume_pivot_breakout" && (
          <div className="phone-scr-sheet-chips" role="group" aria-label="돌파 추가 조건">
            {(
              [
                ["streak", "연속 돌파"],
                ["within", "첫 돌파 거리"],
                ["closeRange", "종가 위치"],
              ] as const
            ).map(([option, label]) => (
              <button
                key={option}
                type="button"
                className="phone-scr-chip"
                aria-pressed={hasPivotBreakoutOption(line, option)}
                onClick={() => updateLine(togglePivotBreakoutOption(line, option))}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {(Object.entries(ui.errors) as [FieldKey, string][]).map(([field, message]) => (
          <p key={field} id={`${ui.base}-${field}-error`} role="alert" className="text-xs text-danger">
            {errorText(ui.kind, field, message, custom.shelf.entries.find((entry) => line.kind === "custom_indicator" && entry.id === line.indicatorId)?.definition?.params)}
          </p>
        ))}

        {above && <JoinChoice label="위 조건과" value={joinAbove(chosen.draft, line.key)} onChoose={chooseJoin(line.key)} />}
        {below && <JoinChoice label="아래 조건과" value={joinAbove(chosen.draft, below.key)} onChoose={chooseJoin(below.key)} />}

        <div className="phone-scr-sheet-foot">
          <button
            type="button"
            className="btn phone-scr-sheet-btn"
            data-testid="phone-screener-remove-cond"
            onClick={() => {
              screenEditing.edit((d) => removeCondition(d, line.key));
              closeAll();
            }}
          >
            조건 빼기
          </button>
          <button
            type="button"
            className="btn-primary phone-scr-sheet-btn phone-scr-sheet-cta"
            data-testid="phone-screener-sheet-done"
            onClick={closeAll}
          >
            {sheetDoneLabel}
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      <PhoneBottomSheet
        open={sheet?.kind === "options"}
        ariaLabel="정렬과 표시 설정"
        title="정렬과 표시 설정"
        testId="phone-screener-options-sheet"
        onClose={closeAll}
      >
        <div className="phone-scr-sheet-section">
          <div className="phone-scr-group-label">정렬</div>
          <div role="radiogroup" aria-label="결과 정렬">
            {sortKeys.map((key) => {
              const checked = sort.key === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  className="phone-scr-option-row"
                  onClick={() => setSort(nextSort(sort, key))}
                >
                  <span>{resultSortLabel(key, minuteResult)}</span>
                  {checked && (
                    <span className="phone-scr-option-hint">
                      {sort.descending ? "내림차순" : "오름차순"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="phone-scr-group-label">표시 항목</div>
          {columnChoices.map((col) => {
            const isAuto = autoCols.has(col);
            const checked = activeCols.includes(col);
            const label =
              col === "matchedDate" && minuteResult ? "기준 봉" : SCREENER_COLUMN_LABEL[col];
            return (
              <Switch
                key={col}
                checked={checked}
                label={label}
                className="phone-scr-switch-row"
                onChange={() => toggleColumn(col, isAuto)}
              />
            );
          })}

          {(bothBuyKnown || onlyBothBuy || minuteInScreen) && (
            <>
              <div className="phone-scr-group-label">보기</div>
              {(bothBuyKnown || onlyBothBuy) && (
                <Switch
                  checked={onlyBothBuy}
                  label="양매수만 보기"
                  className="phone-scr-switch-row"
                  onChange={onToggleBothBuy}
                />
              )}
              {minuteInScreen && (
                <Switch
                  checked={followMinutePeriod}
                  label="주기 따라가기"
                  className="phone-scr-switch-row"
                  onChange={setFollowMinutePeriod}
                />
              )}
            </>
          )}
        </div>
      </PhoneBottomSheet>

      <PhoneBottomSheet
        open={sheet?.kind === "condition" && activeConditionLine !== null}
        ariaLabel={
          activeConditionLine ? formatConditionLabel(activeConditionLine.line) : "조건 편집"
        }
        title={
          activeConditionLine ? formatConditionLabel(activeConditionLine.line) : "조건 편집"
        }
        testId="phone-screener-cond-sheet"
        onClose={closeAll}
      >
        {renderConditionSheetContent()}
      </PhoneBottomSheet>

      <PhoneBottomSheet
        open={sheet?.kind === "addCondition"}
        ariaLabel="조건 더하기"
        title="조건 더하기"
        testId="phone-screener-add-sheet"
        onClose={closeAll}
      >
        <div className="phone-scr-sheet-section">
          <input
            type="search"
            aria-label="조건 종류 검색"
            placeholder="조건 찾기"
            value={kindQuery}
            onChange={(event) => setKindQuery(event.target.value)}
            className="phone-scr-search-input"
          />
          {addRefused && <p role="alert" className="text-xs text-danger">{FULL_CONDITIONS}</p>}
          {filteredKindGroups.map((group) => (
            <div key={group.label}>
              <div className="phone-scr-group-label">{group.label}</div>
              {group.rows.map((row) => (
                <button
                  key={row.kind}
                  type="button"
                  className="phone-scr-kind-btn"
                  data-kind={row.kind}
                  onClick={() => onAddCondition(row.pick)}
                >
                  <span className="phone-scr-kind-title">{row.label}</span>
                  <span className="phone-scr-kind-hint">{row.hint}</span>
                </button>
              ))}
            </div>
          ))}
          {filteredKindGroups.length === 0 && (
            <p className="phone-scr-helper">맞는 조건이 없습니다.</p>
          )}
        </div>
      </PhoneBottomSheet>

      <PhoneBottomSheet
        open={sheet?.kind === "markets" && chosen !== null}
        ariaLabel="대상 시장"
        title="대상 시장"
        testId="phone-screener-markets-sheet"
        onClose={closeAll}
      >
        {chosen && (
          <div className="phone-scr-sheet-section">
            <div role="group" aria-label="시장" className="phone-scr-sheet-chips">
              {MARKETS.map((market) => (
                <button
                  key={market}
                  type="button"
                  className="phone-scr-chip"
                  aria-pressed={chosen.draft.markets.includes(market)}
                  onClick={() => screenEditing.edit((d) => toggleMarket(d, market))}
                >
                  {MARKET_LABEL[market]}
                </button>
              ))}
            </div>
            <p className="phone-scr-helper">
              아무것도 고르지 않으면 코스피, 코스닥 모두 대상입니다.
            </p>
            <div className="phone-scr-sheet-foot">
              <button
                type="button"
                className="btn-primary phone-scr-sheet-btn phone-scr-sheet-cta"
                onClick={closeAll}
              >
                {sheetDoneLabel}
              </button>
            </div>
          </div>
        )}
      </PhoneBottomSheet>

      <PhoneBottomSheet
        open={sheet?.kind === "exclude" && chosen !== null}
        ariaLabel="빼는 종목"
        title="빼는 종목"
        testId="phone-screener-exclude-sheet"
        onClose={closeAll}
      >
        {chosen && (
          <div className="phone-scr-sheet-section">
            {EXCLUDE_SECTIONS.map(({ group, label }) => (
              <div key={group}>
                <div className="phone-scr-group-label">{label}</div>
                <div role="group" aria-label={label} className="phone-scr-sheet-chips">
                  {excludesIn(group).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className="phone-scr-chip"
                      aria-pressed={chosen.draft.exclude.includes(kind)}
                      onClick={() => screenEditing.edit((d) => toggleExclude(d, kind))}
                    >
                      {EXCLUDE_LABEL[kind]}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            <div className="phone-scr-sheet-foot">
              <button
                type="button"
                className="btn-primary phone-scr-sheet-btn phone-scr-sheet-cta"
                onClick={closeAll}
              >
                {sheetDoneLabel}
              </button>
            </div>
          </div>
        )}
      </PhoneBottomSheet>

      <PhoneBottomSheet
        open={sheet?.kind === "screenMeta" && chosen !== null}
        ariaLabel="조건식 설정"
        title="조건식 설정"
        testId="phone-screener-meta-sheet"
        onClose={closeAll}
      >
        {chosen && (
          <div className="phone-scr-sheet-section">
            <label htmlFor={`${ids}-meta-name`} className="phone-scr-group-label">
              이름
            </label>
            <input
              id={`${ids}-meta-name`}
              aria-label="조건식 이름"
              value={chosen.draft.name}
              onChange={(event) =>
                screenEditing.edit((d) => ({ ...d, name: event.target.value }))
              }
              aria-invalid={chosen.nameError !== null}
              placeholder="예: 고가 200일 신고가"
              autoComplete="off"
              spellCheck={false}
              className="phone-scr-search-input"
            />
            {chosen.nameError && (
              <p role="alert" className="text-xs text-danger">
                {chosen.nameError}
              </p>
            )}
            {chosen.alerts.map((message) => (
              <p key={message} role="alert" className="text-xs text-danger">
                {message}
              </p>
            ))}
            <div className="phone-scr-meta-actions">
              <button
                type="button"
                className="btn"
                disabled={chosen.saving}
                onClick={() => {
                  dropPendingOpen();
                  screenEditing.create(true);
                  closeAll();
                }}
              >
                <CopyIcon size={14} />
                복제
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={chosen.saving}
                onClick={() => {
                  void removeChosen(screenEditing, chosen).then((removed) => {
                    if (removed) closeAll();
                  });
                }}
              >
                <TrashIcon size={14} />
                조건식 삭제
              </button>
            </div>
            <div className="phone-scr-sheet-foot">
              <button
                type="button"
                className="btn-primary phone-scr-sheet-btn phone-scr-sheet-cta"
                onClick={closeAll}
              >
                확인
              </button>
            </div>
          </div>
        )}
      </PhoneBottomSheet>
    </>
  );
}
