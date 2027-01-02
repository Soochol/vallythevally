import { type DragEvent, useId, useRef, useState } from "react";
import type { Condition } from "../../api/generated/Condition";
import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import { partner } from "../../lib/josa";
import { CUSTOM_MINUTE_NOTE, conditionHold, type CustomContext } from "../../lib/customCondition";
import { EXCLUDE_LABEL, isBarKind, isMinuteOnlyKind, isMinutePeriod, MARKET_LABEL, MINUTE_UNCOVERED_EXCLUDES, NO_CONDITIONS_SENTENCE, RANK_TOOLTIP } from "../../lib/screener";
import { blockPlaces, clausesOf, droppedLine, type DropSpot, JOIN_LABEL, type Join } from "../screen-dialog/clauses";
import { CHOICE_LABEL, CustomParams, errorText, KindFields, NumberBox, Word, type LineUi } from "../screen-dialog/ConditionFields";
import { FULL_CONDITIONS, pickCondition, type PickTarget } from "../screen-dialog/conditionPick";
import { checkCondition, draftMinuteBars, duplicateCondition, editCondition, editNumber, excludesIn, hasPivotBreakoutOption, MARKETS, MAX_CONDITIONS, moveCondition, placeCondition, removeCondition, setJoin, setMinuteBars, toggleExclude, toggleMarket, togglePivotBreakoutOption, fieldsOf, kindChoiceOf, restoredLine, type ConditionDraft, type FieldKey, type ScreenDraft } from "../screen-dialog/screenForm";
import { ChevronIcon, CloseIcon, CopyIcon, GripIcon, MoreIcon, PlusIcon } from "../../ui/icons";
import type { MenuItem } from "../menu/Menu";
import { Select } from "../menu/Select";
import { MINUTE_PERIOD_SELECT_OPTIONS, PERIOD_SELECT_OPTIONS } from "./NumberToken";
import { useCustomContext } from "./customContext";
import { openIndicatorCode } from "./indicatorCodeLink";
import { type CreateFromSearch, type KindPick, KindSearch } from "./KindSearch";
import type { ScriptSpan } from "../../wasm/script/script.js";
import { checkPastDraft, PAST_MARKET_CAP_NOTE, PAST_STATUS_EXCLUDE_NOTE, type PastEligibility } from "./pastEligibility";
import { ScreenerMenu } from "./ScreenerMenu";
import { SHOWS_CODE } from "./conditionCodeKinds";
import type { LineCode } from "./useConditionCode";
import { useFullRefusal } from "./useFullRefusal";

interface Props {
  draft: ScreenDraft;
  locked: boolean;
  ids?: string;
  pastMode?: boolean;
  pastEligibility?: PastEligibility | null;
  code?: LineCode;
  onChange(change: (draft: ScreenDraft) => ScreenDraft): void;
}

const TARGET_ROW = "sentence-part";
const TARGET_CHIPS = "flex min-h-7 flex-wrap items-center gap-1 text-s text-text-2";
const ROW_ADD = "h-[var(--ctl-s)] w-[var(--ctl-s)] justify-center px-0";
export const PREVIOUS_DAY_NOTE = "09:00 봉은 전 거래일 마지막 봉과 견줍니다";
export const CONDITIONS_NOTE = "1봉은 최신 봉입니다. 3봉은 최신 봉부터 거꾸로 3개입니다.";
const NEW_INDICATOR = "새로 만들기";
const CREATE_FROM_CODE = "코드로 새로 만들기";
const SHELVED_CODE = "쓰던 코드를 내 지표에 남겼습니다";
const EXCLUDE_GROUPS = [{ group: "kind", label: "종류" }, { group: "status", label: "상태" }] as const;

export function SentenceFields({ draft, locked, pastMode = false, code, onChange }: Props) {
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
      <SentenceConditions draft={draft} locked={locked} pastMode={pastMode} pastEligibility={pastEligibility} code={code} onChange={onChange} />
    </div>
  </fieldset>;
}

export function SentenceConditions({ draft, locked, ids: given, pastMode = false, pastEligibility: givenEligibility, code, onChange }: Props) {
  const own = useId();
  const ids = given ?? own;
  const custom = useCustomContext("choices");
  const [drag, setDrag] = useState<{ key: number; over: DropSpot | null } | null>(null);
  const clauses = clausesOf(draft);
  const places = blockPlaces(clauses);
  const preview = drag?.over ? droppedLine(clauses, drag.key, drag.over) : null;
  const previewJoin: Join = preview?.some((clause) => clause.length > 1 && clause.some((line) => line.key === drag?.key)) ? "or" : "and";
  const dropMark = (spot: DropSpot, side: "before" | "after") => (drag?.over && sameSpot(drag.over, spot) ? { "data-drop": side, "data-drop-word": JOIN_LABEL[previewJoin] } : {});
  const dropZone = (spot: DropSpot) => ({
    onDragOver: (e: DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      e.stopPropagation();
      if (!drag.over || !sameSpot(drag.over, spot)) setDrag({ ...drag, over: spot });
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (drag) onChange((d) => placeCondition(d, drag.key, spot));
      setDrag(null);
    },
  });
  const lineSide = (key: number) => (draft.conditions.findIndex((line) => line.key === drag?.key) < draft.conditions.findIndex((line) => line.key === key) ? "after" : "before");
  const pending = code?.pending === true;
  const full = draft.conditions.length + (pending ? 1 : 0) >= MAX_CONDITIONS;
  const nextPeriod: ScreenPeriod = draft.conditions.at(-1)?.period ?? "D";
  const hasMinute = draft.conditions.some((line) => isBarKind(line.kind) && isMinutePeriod(line.period));
  const minuteMode = draftMinuteBars(draft);
  const hasUncoveredKind = hasMinute && MINUTE_UNCOVERED_EXCLUDES.some((kind) => !draft.exclude.includes(kind));
  const pastEligibility = givenEligibility !== undefined ? givenEligibility : pastMode ? checkPastDraft(draft) : null;
  const refusal = useFullRefusal(draft);
  const pick = (target: PickTarget, chosen: KindPick) => {
    if (!pickCondition(draft, target, chosen).ok) return refusal.refuse();
    onChange((d) => {
      const picked = pickCondition(d, target, chosen);
      return picked.ok ? picked.draft : d;
    });
  };
  return <div className="min-w-0 space-y-2">
    {hasMinute && (
      <div role="group" aria-label="분봉 기준" className="flex flex-wrap items-center gap-1">
        <button type="button" aria-pressed={minuteMode === "confirmed"} onClick={() => onChange((d) => setMinuteBars(d, "confirmed"))} className="ui-chip">확정 봉</button>
        <button type="button" aria-pressed={minuteMode === "current"} onClick={() => onChange((d) => setMinuteBars(d, "current"))} className="ui-chip">현재 봉 포함</button>
      </div>
    )}
    {draft.conditions.length === 0 && !pending ? <p className="text-text-3">{NO_CONDITIONS_SENTENCE}</p> : <div onDragLeave={(e) => { if (drag?.over && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrag({ ...drag, over: null }); }}>
    <div aria-hidden="true" data-drop-edge="top" className="sentence-drop-edge" {...dropZone({ kind: "top" })} {...dropMark({ kind: "top" }, "after")} />
    <ol aria-label="조건" className="sentence-lines">
      {draft.conditions.map((line, index) => {
        const place = places[index];
        const join: Join = place === "middle" || place === "last" ? "or" : "and";
        const above = draft.conditions[index - 1];
        const pivotItems: MenuItem[] = line.kind === "volume_pivot_breakout"
          ? [
              { kind: "check", label: "연속 돌파", checked: hasPivotBreakoutOption(line, "streak"), onSelect: () => onChange((d) => editCondition(d, togglePivotBreakoutOption(line, "streak"))) },
              { kind: "check", label: "첫 돌파 거리", checked: hasPivotBreakoutOption(line, "within"), onSelect: () => onChange((d) => editCondition(d, togglePivotBreakoutOption(line, "within"))) },
              { kind: "check", label: "종가 위치", checked: hasPivotBreakoutOption(line, "closeRange"), onSelect: () => onChange((d) => editCondition(d, togglePivotBreakoutOption(line, "closeRange"))) },
              { kind: "separator" },
            ]
          : [];
        return (
          <li key={line.key} data-block={place}>
            {above && (
              <div className="sentence-join" {...dropZone({ kind: "between", above: above.key, below: line.key })} {...dropMark({ kind: "between", above: above.key, below: line.key }, "before")}>
                <button type="button" aria-label={`조건 ${partner(String(index))} ${index + 1} 사이: ${JOIN_LABEL[join]}`} data-join={join} className="sentence-join-button" onClick={() => onChange((d) => setJoin(d, line.key, join === "or" ? "and" : "or"))}>{JOIN_LABEL[join]}</button>
              </div>
            )}
            <div ref={code?.openedLine === line.key ? revealRow : undefined} className="sentence-line" aria-current={code?.openedLine === line.key || undefined} data-copied={code?.copiedLine === line.key || undefined} onAnimationEnd={code?.copiedLine === line.key ? code.settled : undefined} {...dropZone({ kind: "line", key: line.key })} {...(drag && drag.key !== line.key ? dropMark({ kind: "line", key: line.key }, lineSide(line.key)) : {})}>
              <button type="button" draggable={!locked} aria-label={`조건 ${index + 1} 순서 끌어서 바꾸기`} className="mt-0.5 flex h-6 flex-none cursor-grab items-center text-text-2" onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(line.key)); setDrag({ key: line.key, over: null }); }} onDragEnd={() => setDrag(null)}><GripIcon size={14} /></button>
              <SentenceCondition
                ids={ids}
                line={line}
                index={index}
                custom={custom}
                code={code}
                pastBlockReason={pastEligibility?.conditionReasons.get(index)}
                pastMarketCapNote={pastEligibility?.marketCapConditionIndices.has(index) ?? false}
                onChange={(next) => onChange((d) => editCondition(d, next))}
                onPick={(chosen) => pick({ replace: line.key }, chosen)}
              />
              <ScreenerMenu label={`조건 ${index + 1} 메뉴`} className="h-6 w-6 justify-center px-0" items={[
                ...pivotItems,
                { kind: "action", label: "위로 옮기기", disabled: index === 0, onSelect: () => onChange((d) => moveCondition(d, line.key, -1)) },
                { kind: "action", label: "아래로 옮기기", disabled: index === draft.conditions.length - 1, onSelect: () => onChange((d) => moveCondition(d, line.key, 1)) },
                { kind: "action", label: "복제", icon: <CopyIcon size={14} />, disabled: full, onSelect: () => onChange((d) => duplicateCondition(d, line.key)) },
                { kind: "separator" },
                { kind: "action", label: "조건 지우기", danger: true, onSelect: () => onChange((d) => removeCondition(d, line.key)) },
              ]}><MoreIcon size={14} /></ScreenerMenu>
            </div>
          </li>
        );
      })}
      {pending && <PendingCondition joined={draft.conditions.length > 0} />}
    </ol>
    <div aria-hidden="true" data-drop-edge="bottom" className="sentence-drop-edge" {...dropZone({ kind: "bottom" })} {...dropMark({ kind: "bottom" }, "before")} />
    </div>}
    {code?.resume && <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-text-2">{SHELVED_CODE}<button type="button" className="btn btn-sm" onClick={code.resume}>이어 쓰기</button></p>}
    <AddCondition disabled={full} custom={custom} create={code && { label: CREATE_FROM_CODE, run: code.create }} onAdd={(chosen) => pick({ add: nextPeriod }, chosen)} />
    {hasUncoveredKind && <p className="text-xs text-text-3">분봉이 없는 종목(ETF·ETN 등)은 분봉 조건 실행 시 판정에서 빠집니다.</p>}
    {(refusal.refused || full) && <p role={refusal.refused ? "alert" : undefined} className="text-xs text-text-2">{FULL_CONDITIONS}</p>}
    <p className="text-xs text-text-2">{CONDITIONS_NOTE}</p>
  </div>;
}

const sameSpot = (a: DropSpot, b: DropSpot) => JSON.stringify(a) === JSON.stringify(b);
const revealRow = (row: HTMLElement | null) => row?.scrollIntoView({ block: "nearest" });

function PendingCondition({ joined }: { joined: boolean }) {
  return (
    <li data-code-pending>
      {joined && <div className="sentence-join"><span className="sentence-join-button inline-flex items-center">{JOIN_LABEL.and}</span></div>}
      <div ref={revealRow} className="sentence-line" aria-current="true">
        <span aria-hidden="true" className="w-[14px] flex-none" />
        <div className="min-w-0 flex-1 leading-relaxed">
          <p className="font-semibold">새 조건</p>
          <p className="text-xs text-text-3">코드를 쓰면 조건이 됩니다</p>
        </div>
      </div>
    </li>
  );
}

interface LineProps {
  ids: string;
  line: ConditionDraft;
  index: number;
  custom?: CustomContext;
  code?: LineCode;
  pastBlockReason?: string;
  pastMarketCapNote?: boolean;
  onChange(line: ConditionDraft): void;
  onPick(pick: KindPick): void;
}

export function SentenceCondition({ ids, line, index, custom, code, pastBlockReason, pastMarketCapNote = false, onChange, onPick }: LineProps) {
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
  const showPreviousDayNote = minutePeriod !== null && (line.kind === "volume_percent" || (line.kind === "price_compare" && line.bar !== "same"));
  const longMinuteHighN = minutePeriod !== null && checked.ok && (checked.condition.kind === "new_high" || checked.condition.kind === "new_low") && checked.condition.n >= 200 ? checked.condition.n : null;
  const openCode = (indicatorId: string, reveal?: ScriptSpan) => (code ? code.open(indicatorId, line.key, reveal) : openIndicatorCode({ indicatorId, window: null, reveal }));
  const createBlank = () => (code ? code.openBlank(line) : openIndicatorCode({ indicatorId: null, window: null }));
  return <div className="min-w-0 flex-1">
    <div className="sentence-condition flex flex-wrap items-center gap-x-1 gap-y-1 leading-relaxed">
      <button ref={kindButton} type="button" aria-label={`${ui.label} 종류`} aria-haspopup="dialog" aria-expanded={kindQuery !== null} className="sentence-kind" title={line.kind === "rank" ? RANK_TOOLTIP : undefined} onClick={() => setKindQuery("")}>{entry?.name ?? CHOICE_LABEL[ui.kind]}<ChevronIcon /></button>
      {kindQuery !== null && <KindSearch label={`${ui.label} 종류 바꾸기`} anchor={kindButton} query={kindQuery} current={ui.kind} currentIndicator={entry?.id} custom={custom} create={{ label: NEW_INDICATOR, run: createBlank }} onQuery={setKindQuery} onPick={(pick) => { setKindQuery(null); onPick(pick); }} onClose={() => setKindQuery(null)} />}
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
        {entry && <button type="button" className="btn btn-sm btn-ghost text-text-3 phone:hidden" aria-label={`${ui.label} 지표 코드 보기`} onClick={() => openCode(entry.id)}>코드 보기</button>}
      </div>
    )}
    {code && SHOWS_CODE[line.kind] && (
      <div className="mt-1 flex text-xs phone:hidden">
        <button type="button" className="btn btn-sm btn-ghost -ml-2 text-text-3 aria-pressed:text-text" aria-label={`${ui.label} 코드 보기`} aria-pressed={code.openedLine === line.key} disabled={!checked.ok} onClick={() => checked.ok && code.openBase(line.key, index + 1, checked.condition, CHOICE_LABEL[ui.kind])}>코드 보기</button>
      </div>
    )}
    {line.kind === "custom_indicator" && line.copiedFrom && <CopiedFrom label={ui.label} original={line.copiedFrom} onRestore={(original) => {
      onChange(restoredLine(line, original));
      if (code?.openedLine === line.key) code.openBase(line.key, index + 1, original, CHOICE_LABEL[kindChoiceOf(fieldsOf(original))]);
    }} />}
    {hold && <p role={hold.kind === "broken" ? "alert" : "status"} className={`mt-1 text-xs ${hold.kind === "broken" ? "text-danger" : "text-text-3"}`}>{hold.message}</p>}
    {line.kind === "custom_indicator" && minutePeriod !== null && <p className="mt-1 text-xs text-text-3">{CUSTOM_MINUTE_NOTE}</p>}
    {pastBlockReason && <p role="alert" className="mt-1 text-xs text-danger">{pastBlockReason}</p>}
    {pastMarketCapNote && <p data-past-approx className="mt-1 text-xs text-text-3">{PAST_MARKET_CAP_NOTE}</p>}
    {showPreviousDayNote && <p className="mt-1 text-xs text-text-3">{PREVIOUS_DAY_NOTE}</p>}
    {longMinuteHighN !== null && <p className="mt-1 text-xs text-text-3">분봉 {longMinuteHighN.toLocaleString("ko-KR")}봉은 여러 거래일에 걸친 기간입니다</p>}
    {line.kind === "quote_wall" && (
      <p className="mt-1 text-xs text-text-3">KRX 호가 · 가격대마다 최댓값(priceMax) 기준 · 피크 없는 과거 봉은 거짓으로 봅니다</p>
    )}
    {(line.kind === "quote_totals" || line.kind === "quote_ratio") && (
      <p className="mt-1 text-xs text-text-3">
        KRX 호가 총잔량(주식 수) 기준 · {line.kind === "quote_totals" ? "전환은" : "돌파·연속 유지는"} 당일 안에서만 판정 · 15:30 마감 동시호가 봉은 총잔량이 없어 거짓입니다
      </p>
    )}
    {(Object.entries(ui.errors) as [FieldKey, string][]).map(([key, message]) => <p key={key} id={`${ui.base}-${key}-error`} role="alert" className="mt-1 text-xs text-danger">{errorText(ui.kind, key, message, specs)}</p>)}
    {jump && entry && <button type="button" className="btn btn-sm mt-1 phone:hidden" onClick={() => openCode(entry.id, jump)}>코드에서 보기</button>}
  </div>;
}

function CopiedFrom({ label, original, onRestore }: { label: string; original: Condition; onRestore(original: Condition): void }) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-3">
      <span>{CHOICE_LABEL[kindChoiceOf(fieldsOf(original))]}에서 복사함</span>
      <button type="button" className="btn btn-sm btn-ghost" aria-label={`${label} 기본 조건으로`} onClick={() => onRestore(original)}>기본 조건으로</button>
    </div>
  );
}

function AddCondition({ disabled, custom, create, onAdd }: { disabled: boolean; custom: CustomContext; create?: CreateFromSearch; onAdd(pick: KindPick): void }) {
  const blank = create ?? { label: NEW_INDICATOR, run: () => openIndicatorCode({ indicatorId: null, window: null }) };
  const anchor = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  return <>
    <button ref={anchor} type="button" data-add-condition disabled={disabled} aria-keyshortcuts="N" aria-expanded={query !== null} aria-haspopup="dialog" className="btn btn-sm w-full text-text-2" onClick={() => setQuery("")}><PlusIcon size={14} />조건 추가</button>
    {query !== null && <KindSearch label="조건 추가" anchor={anchor} query={query} custom={custom} create={blank} onQuery={setQuery} onPick={(pick) => { setQuery(null); onAdd(pick); }} onClose={() => setQuery(null)} />}
  </>;
}
