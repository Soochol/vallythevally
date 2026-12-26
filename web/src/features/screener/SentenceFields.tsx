import { type RefObject, useId, useRef, useState } from "react";
import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import { CUSTOM_MINUTE_NOTE, conditionHold, type CustomContext, pickerChoices, type ShelfEntry } from "../../lib/customCondition";
import { EXCLUDE_LABEL, isBarKind, isMinuteOnlyKind, isMinutePeriod, MARKET_LABEL, MINUTE_UNCOVERED_EXCLUDES, NO_CONDITIONS_SENTENCE, RANK_TOOLTIP } from "../../lib/screener";
import { CHOICE_HINT, CHOICE_LABEL, CustomParams, fieldName, KindFields, NumberBox, Word, type LineUi } from "../screen-dialog/ConditionFields";
import { addCondition, changeKind, checkCondition, chooseIndicator, draftMinuteBars, editCondition, editNumber, excludesIn, hasPivotBreakoutOption, KIND_GROUPS, MARKETS, MAX_CONDITIONS, moveCondition, placeCondition, removeCondition, setMinuteBars, toggleExclude, toggleMarket, togglePivotBreakoutOption, kindChoiceOf, type ConditionDraft, type FieldKey, type KindChoice, type ScreenDraft } from "../screen-dialog/screenForm";
import { ChevronIcon, CloseIcon, CopyIcon, GripIcon, MoreIcon, PlusIcon } from "../../ui/icons";
import type { MenuItem } from "../menu/Menu";
import { Select } from "../menu/Select";
import { PopGroup, PopoverFrame, PopSearchField } from "../overlay/PopoverFrame";
import { Popover } from "../../ui/Popover";
import { MINUTE_PERIOD_SELECT_OPTIONS, PERIOD_SELECT_OPTIONS } from "./NumberToken";
import { useCustomContext } from "./customContext";
import { openIndicatorCode } from "./indicatorCodeLink";
import { checkPastDraft, PAST_MARKET_CAP_NOTE, PAST_STATUS_EXCLUDE_NOTE, type PastEligibility } from "./pastEligibility";
import { ScreenerMenu } from "./ScreenerMenu";

interface Props {
  draft: ScreenDraft;
  locked: boolean;
  ids?: string;
  pastMode?: boolean;
  pastEligibility?: PastEligibility | null;
  onChange(change: (draft: ScreenDraft) => ScreenDraft): void;
}

const TARGET_ROW = "sentence-part";
const TARGET_CHIPS = "flex min-h-7 flex-wrap items-center gap-1 text-s text-text-2";
const ROW_ADD = "h-[var(--ctl-s)] w-[var(--ctl-s)] justify-center px-0";
export const CONDITIONS_NOTE = "1봉은 최신 봉입니다. 3봉은 최신 봉부터 거꾸로 3개입니다.";
const EXCLUDE_GROUPS = [{ group: "kind", label: "종류" }, { group: "status", label: "상태" }] as const;

export function SentenceFields({ draft, locked, pastMode = false, onChange }: Props) {
  const pastEligibility = pastMode ? checkPastDraft(draft) : null;
  const skippedExcludes = pastEligibility?.skippedExcludes ?? [];
  const hasSkippedExclude = skippedExcludes.length > 0;
  return <fieldset data-chart-control disabled={locked} aria-label="문장형 조건식" className="sentence-parts min-w-0 border-0 px-4 pb-3 text-s disabled:text-text-3 disabled:[&_*]:text-text-3">
    <div className="flex flex-col gap-2">
      <div className={TARGET_ROW} role="group" aria-label="대상 시장">
        <span className="sentence-part-name">대상</span>
        <div className={TARGET_CHIPS}>
        {MARKETS.map((market) => <button key={market} type="button" aria-pressed={draft.markets.includes(market)} onClick={() => onChange((d) => toggleMarket(d, market))} className="ui-chip">{MARKET_LABEL[market]}</button>)}
        {draft.markets.length === 0 && <span className="text-text-3">두 시장 모두</span>}
        </div>
      </div>
      <div className={TARGET_ROW} role="group" aria-label="제외">
        <span className="sentence-part-name">제외</span>
        <div className={TARGET_CHIPS}>
        {EXCLUDE_GROUPS.flatMap(({ group }) => excludesIn(group)).filter((kind) => draft.exclude.includes(kind)).map((kind) => (
          <button
            key={kind}
            type="button"
            data-past-skipped={skippedExcludes.includes(kind) ? "true" : undefined}
            aria-label={`${EXCLUDE_LABEL[kind]} 제외 해제`}
            className="ui-chip"
            onClick={() => onChange((d) => toggleExclude(d, kind))}
          >
            {EXCLUDE_LABEL[kind]}
            <CloseIcon size={10} />
          </button>
        ))}
        <ScreenerMenu label="제외 추가" className={ROW_ADD} items={EXCLUDE_GROUPS.map(({ group, label }) => ({ kind: "group", label, labelShown: true, items: excludesIn(group).map((kind) => ({ kind: "check", label: EXCLUDE_LABEL[kind], checked: draft.exclude.includes(kind), onSelect: () => onChange((d) => toggleExclude(d, kind)) })) }))}><PlusIcon size={12} /></ScreenerMenu>
        </div>
      </div>
      {hasSkippedExclude && <p data-past-skipped-note className="sentence-part-note text-xs text-text-3">{PAST_STATUS_EXCLUDE_NOTE}</p>}
    </div>
    <div className="sentence-part">
      <span className="sentence-part-name">조건</span>
      <SentenceConditions draft={draft} locked={locked} pastMode={pastMode} pastEligibility={pastEligibility} onChange={onChange} />
    </div>
  </fieldset>;
}

function duplicateCondition(draft: ScreenDraft, key: number): ScreenDraft {
  const index = draft.conditions.findIndex((c) => c.key === key);
  const source = draft.conditions[index];
  if (!source || draft.conditions.length >= MAX_CONDITIONS) return draft;
  const copy: ConditionDraft = { ...source, key: Math.max(...draft.conditions.map((c) => c.key)) + 1 };
  return { ...draft, conditions: [...draft.conditions.slice(0, index + 1), copy, ...draft.conditions.slice(index + 1)] };
}

export function SentenceConditions({ draft, locked, ids: given, pastMode = false, pastEligibility: givenEligibility, onChange }: Props) {
  const own = useId();
  const ids = given ?? own;
  const custom = useCustomContext("choices");
  const [dragKey, setDragKey] = useState<number | null>(null);
  const full = draft.conditions.length >= MAX_CONDITIONS;
  const nextPeriod: ScreenPeriod = draft.conditions.at(-1)?.period ?? "D";
  const hasMinute = draft.conditions.some((line) => isBarKind(line.kind) && isMinutePeriod(line.period));
  const minuteMode = draftMinuteBars(draft);
  const hasUncoveredKind = hasMinute && MINUTE_UNCOVERED_EXCLUDES.some((kind) => !draft.exclude.includes(kind));
  const pastEligibility = givenEligibility !== undefined ? givenEligibility : pastMode ? checkPastDraft(draft) : null;
  return <div className="min-w-0 space-y-2">
    {hasMinute && (
      <div role="group" aria-label="분봉 기준" className="flex flex-wrap items-center gap-1">
        <button type="button" aria-pressed={minuteMode === "confirmed"} onClick={() => onChange((d) => setMinuteBars(d, "confirmed"))} className="ui-chip">확정 봉</button>
        <button type="button" aria-pressed={minuteMode === "current"} onClick={() => onChange((d) => setMinuteBars(d, "current"))} className="ui-chip">현재 봉 포함</button>
      </div>
    )}
    {draft.conditions.length === 0 ? <p className="text-text-3">{NO_CONDITIONS_SENTENCE}</p> : <ol aria-label="조건" className="sentence-lines space-y-1">
      {draft.conditions.map((line, index) => {
        const pivotItems: MenuItem[] = line.kind === "volume_pivot_breakout"
          ? [
              { kind: "check", label: "연속 돌파", checked: hasPivotBreakoutOption(line, "streak"), onSelect: () => onChange((d) => editCondition(d, togglePivotBreakoutOption(line, "streak"))) },
              { kind: "check", label: "첫 돌파 거리", checked: hasPivotBreakoutOption(line, "within"), onSelect: () => onChange((d) => editCondition(d, togglePivotBreakoutOption(line, "within"))) },
              { kind: "check", label: "종가 위치", checked: hasPivotBreakoutOption(line, "closeRange"), onSelect: () => onChange((d) => editCondition(d, togglePivotBreakoutOption(line, "closeRange"))) },
              { kind: "separator" },
            ]
          : [];
        return (
          <li key={line.key} className="-mx-1 flex gap-1 rounded-m px-1 py-0.5 hover:bg-[var(--hover)]" onDragOver={(e) => { if (dragKey !== null) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (dragKey !== null) onChange((d) => placeCondition(d, dragKey, line.key)); setDragKey(null); }}>
            <button type="button" draggable={!locked} aria-label={`조건 ${index + 1} 순서 끌어서 바꾸기`} className="mt-0.5 flex h-6 flex-none cursor-grab items-center text-text-2" onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(line.key)); setDragKey(line.key); }} onDragEnd={() => setDragKey(null)}><GripIcon size={14} /></button>
            <SentenceCondition
              ids={ids}
              line={line}
              index={index}
              custom={custom}
              pastBlockReason={pastEligibility?.conditionReasons.get(index)}
              pastMarketCapNote={pastEligibility?.marketCapConditionIndices.has(index) ?? false}
              onChange={(next) => onChange((d) => editCondition(d, next))}
              onKind={(kind) => onChange((d) => changeKind(d, line.key, kind))}
              onIndicator={(entry) => onChange((d) => chooseIndicator(d, line.key, entry))}
            />
            <ScreenerMenu label={`조건 ${index + 1} 메뉴`} className="h-6 w-6 justify-center px-0" items={[
              ...pivotItems,
              { kind: "action", label: "위로 옮기기", disabled: index === 0, onSelect: () => onChange((d) => moveCondition(d, line.key, -1)) },
              { kind: "action", label: "아래로 옮기기", disabled: index === draft.conditions.length - 1, onSelect: () => onChange((d) => moveCondition(d, line.key, 1)) },
              { kind: "action", label: "복제", icon: <CopyIcon size={14} />, disabled: full, onSelect: () => onChange((d) => duplicateCondition(d, line.key)) },
              { kind: "separator" },
              { kind: "action", label: "조건 지우기", danger: true, onSelect: () => onChange((d) => removeCondition(d, line.key)) },
            ]}><MoreIcon size={14} /></ScreenerMenu>
          </li>
        );
      })}
    </ol>}
    <AddCondition disabled={full} custom={custom} onAdd={(pick) => onChange((d) => { const added = addCondition(d, nextPeriod); const line = added.conditions.at(-1); if (!line || added === d) return d; return "kind" in pick ? changeKind(added, line.key, pick.kind) : chooseIndicator(added, line.key, pick.entry); })} />
    {hasUncoveredKind && <p className="text-xs text-text-3">분봉이 없는 종목(ETF·ETN 등)은 분봉 조건 실행 시 판정에서 빠집니다.</p>}
    {full && <p className="text-xs text-text-2">조건은 {MAX_CONDITIONS}개까지 넣을 수 있습니다.</p>}
    <p className="text-xs text-text-2">{CONDITIONS_NOTE}</p>
  </div>;
}

interface LineProps {
  ids: string;
  line: ConditionDraft;
  index: number;
  custom?: CustomContext;
  pastBlockReason?: string;
  pastMarketCapNote?: boolean;
  onChange(line: ConditionDraft): void;
  onKind(kind: KindChoice): void;
  onIndicator?(entry: ShelfEntry): void;
}

export function SentenceCondition({ ids, line, index, custom, pastBlockReason, pastMarketCapNote = false, onChange, onKind, onIndicator }: LineProps) {
  const checked = checkCondition(line, custom);
  const kindButton = useRef<HTMLButtonElement>(null);
  const [kindQuery, setKindQuery] = useState<string | null>(null);
  const ui: LineUi = { label: `조건 ${index + 1}`, base: `${ids}-condition-${line.key}`, kind: kindChoiceOf(line), errors: checked.ok ? {} : checked.errors, numberPeriod: { value: line.period, apply: (field, value, period) => onChange(editNumber(line, field, value, period)) }, custom };
  const entry = line.kind === "custom_indicator" ? custom?.shelf.entries.find((held) => held.id === line.indicatorId) : undefined;
  const hold = custom && checked.ok && checked.condition.kind === "custom_indicator" ? conditionHold(checked.condition, custom.shelf) : null;
  const specs = entry?.definition?.params ?? [];
  const jump = !checked.ok ? checked.jump : undefined;
  const isBar = isBarKind(line.kind);
  const minutePeriod = isBar && isMinutePeriod(line.period) ? line.period : null;
  const showVolumePercentNote = minutePeriod !== null && line.kind === "volume_percent";
  const longMinuteHighN = minutePeriod !== null && checked.ok && (checked.condition.kind === "new_high" || checked.condition.kind === "new_low") && checked.condition.n >= 200 ? checked.condition.n : null;
  return <div className="min-w-0 flex-1">
    <div className="sentence-condition flex flex-wrap items-center gap-x-1 gap-y-1 leading-relaxed">
      <button ref={kindButton} type="button" aria-label={`${ui.label} 종류`} aria-haspopup="dialog" aria-expanded={kindQuery !== null} className="sentence-kind" title={line.kind === "rank" ? RANK_TOOLTIP : undefined} onClick={() => setKindQuery("")}>{entry?.name ?? CHOICE_LABEL[ui.kind]}<ChevronIcon /></button>
      {kindQuery !== null && <KindSearch label={`${ui.label} 종류 바꾸기`} anchor={kindButton} query={kindQuery} current={ui.kind} currentIndicator={entry?.id} custom={onIndicator ? custom : undefined} onQuery={setKindQuery} onPick={(pick) => { setKindQuery(null); if ("kind" in pick) onKind(pick.kind); else onIndicator?.(pick.entry); }} onClose={() => setKindQuery(null)} />}
      {isBar && <>
        <Select label={`${ui.label} 봉 주기`} value={line.period} options={isMinuteOnlyKind(line.kind) ? MINUTE_PERIOD_SELECT_OPTIONS : PERIOD_SELECT_OPTIONS} onChange={(period) => onChange({ ...line, period })} className="ui-field px-2" />
        <span>최근</span>
        <Word><NumberBox ui={ui} field="recentBars" value={line.recentBars} onChange={(recentBars) => onChange({ ...line, recentBars })} />봉</Word>
        <span>이내에</span>
      </>}
      <KindFields ui={ui} line={line} onChange={onChange} />
      {isBar && <span>봉이 있다</span>}
      {pastBlockReason && (
        <span data-past-block className="ml-1 rounded-s bg-[var(--danger-soft)] px-2 py-0.5 text-xs text-danger">
          과거 실행 불가
        </span>
      )}
    </div>
    {line.kind === "custom_indicator" && (
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <CustomParams ui={ui} line={line} onChange={onChange} />
        {entry && <button type="button" className="btn btn-sm btn-ghost text-text-3 phone:hidden" aria-label={`${ui.label} 지표 코드 보기`} onClick={() => openIndicatorCode(entry.id)}>코드 보기</button>}
      </div>
    )}
    {hold && <p role={hold.kind === "broken" ? "alert" : "status"} className={`mt-1 text-xs ${hold.kind === "broken" ? "text-danger" : "text-text-3"}`}>{hold.message}</p>}
    {line.kind === "custom_indicator" && minutePeriod !== null && <p className="mt-1 text-xs text-text-3">{CUSTOM_MINUTE_NOTE}</p>}
    {pastBlockReason && <p role="alert" className="mt-1 text-xs text-danger">{pastBlockReason}</p>}
    {pastMarketCapNote && <p data-past-approx className="mt-1 text-xs text-text-3">{PAST_MARKET_CAP_NOTE}</p>}
    {showVolumePercentNote && <p className="mt-1 text-xs text-text-3">09:00 봉은 전 거래일 마지막 봉과 견줍니다</p>}
    {longMinuteHighN !== null && <p className="mt-1 text-xs text-text-3">분봉 {longMinuteHighN.toLocaleString("ko-KR")}봉은 여러 거래일에 걸친 기간입니다</p>}
    {line.kind === "quote_wall" && (
      <p className="mt-1 text-xs text-text-3">KRX 호가 · 가격대마다 최댓값(priceMax) 기준 · 피크 없는 과거 봉은 거짓으로 봅니다</p>
    )}
    {(line.kind === "quote_totals" || line.kind === "quote_ratio") && (
      <p className="mt-1 text-xs text-text-3">
        KRX 호가 총잔량(주식 수) 기준 · {line.kind === "quote_totals" ? "전환은" : "돌파·연속 유지는"} 당일 안에서만 판정 · 15:30 마감 동시호가 봉은 총잔량이 없어 거짓입니다
      </p>
    )}
    {(Object.entries(ui.errors) as [FieldKey, string][]).map(([key, message]) => <p key={key} id={`${ui.base}-${key}-error`} role="alert" className="mt-1 text-xs text-danger">{fieldName(ui.kind, key, specs)}: {message}</p>)}
    {jump && entry && <button type="button" className="btn btn-sm mt-1 phone:hidden" onClick={() => openIndicatorCode(entry.id, jump)}>코드에서 보기</button>}
  </div>;
}

export const conditionChoices = (query: string) => KIND_GROUPS.flatMap((group) => group.kinds.map((kind) => ({ kind, group: group.label, label: CHOICE_LABEL[kind] }))).filter((choice) => `${choice.group} ${choice.label} ${choice.kind}`.toLowerCase().includes(query.trim().toLowerCase()));

type KindPick = { readonly kind: KindChoice } | { readonly entry: ShelfEntry };

function AddCondition({ disabled, custom, onAdd }: { disabled: boolean; custom: CustomContext; onAdd(pick: KindPick): void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  return <>
    <button ref={anchor} type="button" data-add-condition disabled={disabled} aria-keyshortcuts="N" aria-expanded={query !== null} aria-haspopup="dialog" className="btn btn-sm w-full text-text-2" onClick={() => setQuery("")}><PlusIcon size={14} />조건 추가</button>
    {query !== null && <KindSearch label="조건 추가" anchor={anchor} query={query} custom={custom} onQuery={setQuery} onPick={(pick) => { setQuery(null); onAdd(pick); }} onClose={() => setQuery(null)} />}
  </>;
}

interface SearchProps {
  label: string;
  anchor: RefObject<HTMLButtonElement | null>;
  query: string;
  current?: KindChoice;
  currentIndicator?: string;
  custom?: CustomContext;
  onQuery(query: string): void;
  onPick(pick: KindPick): void;
  onClose(): void;
}

const INDICATOR_GROUP = "내 지표";
const NEW_INDICATOR = "새로 만들기";

function refusalOf({ definition }: ShelfEntry): string | null {
  if (!definition) return "지표 코드에 오류가 있습니다";
  if (definition.unscreenable !== null) return definition.unscreenable.replaceAll("`", "");
  return definition.choices.length === 0 ? "고를 값이 없습니다. 코드에 변수를 만드세요." : null;
}

const searched = (text: string, query: string) => text.toLowerCase().includes(query.trim().toLowerCase());

function IndicatorChoices({ entries, status, query, current, onPick, onCreate }: { entries: readonly ShelfEntry[]; status: CustomContext["shelf"]["status"]; query: string; current?: string; onPick(entry: ShelfEntry): void; onCreate(): void }) {
  const shown = entries.filter((entry) => searched(`${INDICATOR_GROUP} ${entry.name}`, query));
  const creatable = searched(`${INDICATOR_GROUP} ${NEW_INDICATOR}`, query);
  if (shown.length === 0 && !creatable) return null;
  return <PopGroup label={INDICATOR_GROUP}>
    {shown.map((entry) => {
      const refusal = refusalOf(entry);
      const hint = refusal ?? pickerChoices(entry.definition!.choices).map((choice) => choice.name).join(", ");
      return <button key={entry.id} type="button" disabled={refusal !== null} aria-current={entry.id === current || undefined} className={`${CHOICE_ROW} disabled:text-[var(--text-off)]`} onClick={() => onPick(entry)}><span className="flex-none">{entry.name}</span><span className={`min-w-0 flex-1 text-right text-xs text-text-3 ${refusal === null ? "truncate" : "whitespace-normal"}`}>{hint}</span></button>;
    })}
    {status === "loading" && <p className="py-1 text-xs text-text-3">내 지표 불러오는 중</p>}
    {status === "error" && <p className="py-1 text-xs text-danger">내 지표를 불러오지 못했습니다</p>}
    {creatable && <button type="button" className={`${CHOICE_ROW} text-text-2`} onClick={onCreate}><PlusIcon size={12} />{NEW_INDICATOR}</button>}
  </PopGroup>;
}

const CHOICE_ROW = "tb-btn -mx-2 flex h-auto min-h-[var(--ctl-m)] w-[calc(100%+2*var(--s2))] justify-start gap-3 px-2 text-s focus-visible:bg-[var(--hover)] aria-[current=true]:text-text";

function KindSearch({ label, anchor, query, current, currentIndicator, custom, onQuery, onPick, onClose }: SearchProps) {
  const options = useRef<HTMLDivElement>(null);
  const choices = conditionChoices(query);
  const groups = KIND_GROUPS.map((group) => ({ label: group.label, choices: choices.filter((choice) => choice.group === group.label) })).filter((group) => group.choices.length > 0);
  const leading = groups[0]?.label === KIND_GROUPS[0]!.label ? 1 : 0;
  const popGroup = (group: (typeof groups)[number]) => <PopGroup key={group.label} label={group.label}>
    {group.choices.map((choice) => <button key={choice.kind} type="button" title={CHOICE_HINT[choice.kind]} aria-current={choice.kind === current || undefined} className={CHOICE_ROW} onClick={() => onPick({ kind: choice.kind })}><span className="flex-none">{choice.label}</span><span aria-hidden="true" className="min-w-0 flex-1 truncate text-right text-xs text-text-3">{CHOICE_HINT[choice.kind]}</span></button>)}
  </PopGroup>;
  return <Popover anchor={anchor} role="dialog" aria-label={label} onClose={onClose} className="flex max-h-[50vh] w-[360px] flex-col">
    <PopoverFrame
      head={{
        search: (
          <PopSearchField
            autoFocus
            aria-label="조건 종류 검색"
            placeholder="신고가, 이동평균, RSI…"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                const entry = custom?.shelf.entries.find((held) => refusalOf(held) === null && searched(`${INDICATOR_GROUP} ${held.name}`, query));
                if (!choices[0] && !entry) return;
                e.preventDefault();
                onPick(choices[0] ? { kind: choices[0].kind } : { entry: entry! });
              }
              if (e.key === "ArrowDown") { e.preventDefault(); options.current?.querySelector("button")?.focus(); }
            }}
          />
        ),
      }}
    >
      <div ref={options} aria-label="조건 종류" onKeyDown={(e) => {
        const buttons = [...(options.current?.querySelectorAll("button") ?? [])];
        const index = buttons.findIndex((button) => button === document.activeElement);
        const next = e.key === "ArrowDown" ? index + 1 : e.key === "ArrowUp" ? index - 1 : e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : null;
        if (next !== null) { e.preventDefault(); e.stopPropagation(); buttons[(next + buttons.length) % buttons.length]?.focus(); }
      }}>
        {groups.slice(0, leading).map(popGroup)}
        {custom && <IndicatorChoices entries={custom.shelf.entries} status={custom.shelf.status} query={query} current={currentIndicator} onPick={(entry) => onPick({ entry })} onCreate={() => { onClose(); openIndicatorCode(null); }} />}
        {groups.slice(leading).map(popGroup)}
        {choices.length === 0 && !(custom && custom.shelf.entries.some((entry) => searched(`${INDICATOR_GROUP} ${entry.name}`, query))) && <p className="p-2 text-s text-text-2">맞는 조건이 없습니다</p>}
      </div>
    </PopoverFrame>
  </Popover>;
}
