import { type KeyboardEvent, type RefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { KINDS, specName, type IndicatorKind } from "../../chart/indicators/kinds";
import { MAX_COMPARE, PERIOD_PROFILE_LABEL, periodProfileOf, type IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { symbolSub } from "../../lib/symbol";
import { ensureCustomIndicators, useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { useCodePanel } from "../../stores/codePanel";
import { useCell, useLayoutStore } from "../../stores/layout";
import { type AddSection, runToastUndo, useSelectionStore, visibleToasts } from "../../stores/selection";
import { useVisitorRealtimeClosed } from "../../stores/visitorGate";
import { CloseIcon } from "../../ui/icons";
import { applyPeriodSettingsToAllWithUndo } from "../chart-settings/applyAll";
import { addButton } from "../indicator-dialog/compareForm";
import { drawsNothing, isDrawable, nothingToDraw } from "../indicator-dialog/customConfig";
import { useValidator } from "../indicator-dialog/IndicatorSettingsForm";
import { PopSearchField } from "../overlay/PopoverFrame";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { highlight, normalizeQuery } from "../search/highlight";
import { applyPlan } from "./applyPlan";
import { readsRealtimeBook } from "./execute";
import { candidateSpec, categoryOf, FINDER_CATEGORIES, MINE_CATEGORY, numbersOf, planCustom, planKind, planSpec, type AddPlan, type FinderCategory } from "./finderModel";
import { rememberedOf, type MemoryKey } from "./memory";
import { addRows, indicatorPeriodBadge, stepRow } from "./model";
import type { IndicatorCandidate } from "./parseInput";
import { useIndicatorPreview } from "./preview";
import { useCompareRows, type SymbolRow } from "./useCompareRows";

type KindRow = { kind: "kind"; key: string; category: FinderCategory; candidate: IndicatorCandidate; type: Exclude<IndicatorKind, "custom">; typed: boolean };
type CustomRow = { kind: "custom"; key: string; category: typeof MINE_CATEGORY; entry: LibraryEntry };
type Row = KindRow | CustomRow | SymbolRow;

const onChartText = (count: number): string => (count > 1 ? `차트에 ${count}개` : count === 1 ? "차트에 있음" : "");

export function IndicatorFinder({ cellId, section, inputRef }: {
  cellId: WindowId;
  section: AddSection;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const cell = useCell(cellId);
  const settings = cell.chartSettings;
  const comparing = section === "compare";
  const [input, setInput] = useState("");
  const [active, setActive] = useState(0);
  const [pointed, setPointed] = useState<"mouse" | "keyboard" | "left" | null>(null);
  const [muted, setMuted] = useState<string | null>(null);
  const [noticeId, setNoticeId] = useState<number | null>(null);
  const notice = useSelectionStore((s) => visibleToasts(s).find((toast) => toast.id === noticeId) ?? null);
  const [category, setCategory] = useState<FinderCategory>(FINDER_CATEGORIES[0]);
  const [previewIds] = useState(() => [crypto.randomUUID(), crypto.randomUUID()] as const);
  const validator = useValidator();
  const ids = useId();
  const list = useRef<HTMLDivElement>(null);
  const jumpTo = useRef<FinderCategory | null>(null);
  const query = normalizeQuery(input);
  const compare = useCompareRows(cellId, query, comparing);
  const library = useCustomIndicators((s) => s.entries);
  const libraryFailed = useCustomIndicators((s) => s.status === "error");
  const visitorClosed = useVisitorRealtimeClosed();
  const profile = periodProfileOf(cell.period);
  const profileLabel = PERIOD_PROFILE_LABEL[profile];
  useEffect(() => { void ensureCustomIndicators(); }, []);

  const kindRows = useMemo((): KindRow[] => addRows(settings, input)
    .flatMap((row): KindRow[] => {
      const type = row.candidate.kind;
      return type === "custom" ? [] : [{ kind: "kind", key: row.key, category: categoryOf(type), candidate: row.candidate, type, typed: row.kind === "candidate" }];
    })
    .sort((a, b) => FINDER_CATEGORIES.indexOf(a.category) - FINDER_CATEGORIES.indexOf(b.category)), [settings, input]);
  const customRows = useMemo((): CustomRow[] => library
    .filter((entry) => query === "" || [entry.name, entry.description ?? ""].some((text) => highlight(text, query).some((part) => part.match)))
    .map((entry) => ({ kind: "custom", key: `custom:${entry.id}`, category: MINE_CATEGORY, entry })), [library, query]);
  const rows: Row[] = comparing ? compare.rows : [...kindRows, ...customRows];

  const activeIndex = rows.length === 0 ? -1 : Math.min(active, rows.length - 1);
  const activeRow = activeIndex < 0 ? null : rows[activeIndex]!;
  const optionId = (index: number) => `${ids}-option-${index}`;

  const configsOf = (row: KindRow | CustomRow): readonly IndicatorConfig[] => settings.indicators.filter((item) => (
    row.kind === "kind" ? item.spec.kind === row.type : item.spec.kind === "custom" && item.spec.indicatorId === row.entry.id
  ));

  const remembered = (memory: MemoryKey) => rememberedOf(cellId, profile, memory);

  const planOf = (row: KindRow | CustomRow): AddPlan | null => {
    if (row.kind === "custom") return planCustom(settings.indicators, row.entry, remembered);
    if (!row.typed) return planKind(settings.indicators, row.type, row.candidate.form.text.method === "ema" ? "ema" : "sma", remembered);
    const spec = candidateSpec(row.candidate, validator);
    return spec ? planSpec(settings.indicators, spec) : null;
  };

  const previewOf = (row: Row | null) => {
    if (!row || row.kind === "symbol" || pointed === "left" || (pointed === null && query === "") || row.key === muted) return null;
    const plan = planOf(row);
    const shown = plan?.type === "add" ? plan : plan?.type === "restore" ? plan.configs[0]! : null;
    if (!shown || (visitorClosed && readsRealtimeBook(shown.spec))) return null;
    const placement = "placement" in shown ? shown.placement : shown.panel === "price" ? "price" as const : "panel" as const;
    return { kind: "add" as const, id: previewIds[0], panelId: previewIds[1], spec: shown.spec, style: shown.style, placement };
  };

  const clearPreview = () => {
    const current = useIndicatorPreview.getState().current;
    if (current?.cellId === cellId && current.preview.kind === "add") useIndicatorPreview.getState().set(cellId, null);
  };
  const preview = previewOf(activeRow);
  const previewSignature = JSON.stringify(preview);
  useLayoutEffect(() => {
    if (preview) useIndicatorPreview.getState().set(cellId, preview);
    else clearPreview();
  }, [previewSignature, cellId]);
  useEffect(() => () => clearPreview(), [cellId]);

  useEffect(() => { setActive(0); setPointed(null); setMuted(null); }, [input, section]);
  useEffect(() => {
    if (activeIndex >= 0 && pointed !== "mouse") document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const refocus = () => inputRef.current?.focus({ preventScroll: true });

  const point = (index: number, by: "mouse" | "keyboard") => {
    if (rows[index]?.key !== muted) setMuted(null);
    setActive(index);
    setPointed(by);
  };

  const nameOf = (row: KindRow | CustomRow) => (added: readonly IndicatorConfig[]) => {
    if (row.kind === "custom") return row.entry.name;
    return added.length === 1 ? specName(added[0]!.spec) : KINDS[row.type].label;
  };

  const run = (row: Row) => {
    setNoticeId(null);
    if (row.kind === "symbol") {
      compare.toggle(row);
      return refocus();
    }
    const plan = planOf(row);
    if (plan === null) {
      if (row.kind === "custom" && drawsNothing(row.entry)) {
        useSelectionStore.getState().showToast(nothingToDraw(row.entry.name));
        return;
      }
      if (row.kind === "custom") useCodePanel.getState().openCode({ kind: "mine", indicatorId: row.entry.id, configId: null, chart: cellId, beside: cellId });
      return;
    }
    setMuted(row.key);
    const applied = applyPlan(cellId, plan, nameOf(row));
    setNoticeId(applied.noticeId);
    if (applied.added && row.kind === "kind" && row.typed) setInput("");
    refocus();
  };

  const type = (value: string) => {
    setNoticeId(null);
    setInput(value);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setNoticeId(null);
      point(stepRow(activeIndex, event.key === "ArrowDown" ? 1 : -1, rows.length), "keyboard");
    } else if (event.key === "Enter" && activeRow) {
      event.preventDefault();
      run(activeRow);
    }
  };

  const scrollToCategory = (target: FinderCategory) => {
    const box = list.current;
    const head = box?.querySelector<HTMLElement>(`[data-category="${CSS.escape(target)}"]`);
    if (box && head) box.scrollTop += head.getBoundingClientRect().top - box.getBoundingClientRect().top;
  };
  const pickCategory = (target: FinderCategory) => {
    jumpTo.current = target;
    setNoticeId(null);
    setCategory(target);
    if (comparing) useSelectionStore.getState().showIndicatorWindow("indicators", "indicators");
    else scrollToCategory(target);
    refocus();
  };
  useLayoutEffect(() => {
    if (!comparing && jumpTo.current !== null) scrollToCategory(jumpTo.current);
  }, [comparing]);
  const onScroll = () => {
    const box = list.current;
    if (!box || comparing || query !== "") return;
    const top = box.getBoundingClientRect().top;
    let seen: FinderCategory = FINDER_CATEGORIES[0];
    for (const head of box.querySelectorAll<HTMLElement>("[data-category]")) {
      if (head.getBoundingClientRect().top - top < 40) seen = head.dataset.category as FinderCategory;
    }
    const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 2;
    setCategory(atEnd && jumpTo.current !== null ? jumpTo.current : seen);
  };

  const groupHead = (label: FinderCategory) => <li key={`head:${label}`} role="presentation" data-category={label} className="ind-find-group">{label}</li>;

  const option = (row: Row, index: number) => {
    const current = index === activeIndex && (pointed === "mouse" || pointed === "keyboard" || query !== "" || comparing);
    const shared = {
      id: optionId(index),
      role: "option",
      "aria-selected": row.kind === "symbol" ? row.on : index === activeIndex,
      "data-current": current || undefined,
      onMouseMove: () => { if (index !== activeIndex || pointed !== "mouse") point(index, "mouse"); },
      onClick: () => run(row),
    } as const;
    if (row.kind === "symbol") {
      const blocked = !row.on && (row.reason !== null || settings.compare.length >= MAX_COMPARE);
      return <li key={row.key} {...shared} aria-label={row.info.name} aria-checked={row.on} aria-disabled={blocked || undefined} title={blocked ? row.reason ?? undefined : undefined} className="ui-switch ind-find-row" data-size="sm">
        <span className="ind-find-name"><b>{row.info.name}</b><span>{symbolSub(row.info.code, row.info)}</span></span>
        <span aria-hidden="true" className="ui-switch-track"><span /></span>
      </li>;
    }
    const count = configsOf(row).length;
    const inId = `${optionId(index)}-on`;
    const plan = planOf(row);
    const tail = <span id={inId} className="ind-find-in">{onChartText(count)}</span>;
    if (row.kind === "custom") {
      return <li key={row.key} {...shared} aria-label={row.entry.name} aria-describedby={count > 0 ? inId : undefined} aria-disabled={plan === null || undefined} className="ind-find-row">
        <span className="ind-find-name">
          <b>{row.entry.name}</b>
          {row.entry.description && <span className="ind-find-desc">{row.entry.description}</span>}
          {row.entry.definition?.params.map((param) => <span key={param.id} className="tabular-nums">{param.value}</span>)}
          {!isDrawable(row.entry) && <span>고칠 곳 있음</span>}
          {drawsNothing(row.entry) && <span>그릴 것 없음</span>}
        </span>
        {tail}
      </li>;
    }
    const badge = indicatorPeriodBadge(row.type);
    const name = row.typed ? row.candidate.label : KINDS[row.type].label;
    const numbers = row.typed || !plan || plan.type === "present" ? [] : numbersOf(plan.type === "add" ? plan.spec : plan.configs[0]!.spec);
    return <li key={row.key} {...shared} aria-label={name} aria-describedby={count > 0 ? inId : undefined} aria-disabled={row.typed && row.candidate.errors.length > 0 || undefined} data-indicator-kind-row={row.type} className="ind-find-row">
      <span className="ind-find-name">
        <b>{name}</b>
        {(plan?.type === "present" && !row.typed ? numbersOf(configsOf(row)[0]!.spec) : numbers).map((value, i) => <span key={i} className="tabular-nums">{value}</span>)}
        {badge && <span className="win-tag">{badge}</span>}
      </span>
      {tail}
    </li>;
  };

  const items = () => {
    const out = rows.flatMap((row, index) => {
      const head = row.kind !== "symbol" && row.category !== (rows[index - 1] as KindRow | CustomRow | undefined)?.category;
      return head ? [groupHead(row.category), option(row, index)] : [option(row, index)];
    });
    if (comparing || query !== "") return out;
    if (customRows.length === 0) out.push(groupHead(MINE_CATEGORY));
    if (libraryFailed) {
      out.push(<li key="failed" role="presentation" className="ind-find-mine">
        <span className="ind-find-note">내 지표를 불러오지 못했습니다.</span>
        <button type="button" className="ia-more" onClick={() => void ensureCustomIndicators()}>다시 시도</button>
      </li>);
    }
    out.push(<li key="new" role="presentation" className="ind-find-mine">
      <button type="button" className="ia-more" onClick={() => useCodePanel.getState().openCode({ kind: "new", chart: cellId, beside: cellId })}>새로 만들기</button>
    </li>);
    return out;
  };

  const full = settings.compare.length >= MAX_COMPARE;
  const typedError = activeRow?.kind === "kind" && activeRow.typed ? activeRow.candidate.errors[0]?.message ?? null : null;

  return (
    <div className="ind-find" data-compare={comparing || undefined}>
      <div className="ind-find-search">
        <PopSearchField ref={inputRef} role="combobox" aria-label="지표·비교 찾기" aria-expanded={rows.length > 0} aria-controls={`${ids}-list`} aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined} aria-autocomplete="list"
          value={input} autoComplete="off" spellCheck={false}
          placeholder={comparing ? "비교할 종목 이름·코드" : "이름으로 찾기 · 이평 60, rsi 7, bb 20 2"}
          onChange={(event) => type(event.target.value)}
          onKeyDown={onKeyDown}
          trailing={input !== "" && <button type="button" className="ia-clear" aria-label="입력 지우기" onClick={() => { type(""); refocus(); }}><CloseIcon size={12} /></button>} />
      </div>
      <nav className="ind-find-cats" aria-label="분류">
        {FINDER_CATEGORIES.map((item) => (
          <button key={item} type="button" className="ind-find-cat" aria-current={!comparing && category === item ? "true" : undefined} onClick={() => pickCategory(item)}>{item}</button>
        ))}
        <button type="button" className="ind-find-cat ind-find-cat-compare" aria-pressed={comparing}
          onClick={() => { useSelectionStore.getState().showIndicatorWindow("indicators", comparing ? "indicators" : "compare"); type(""); refocus(); }}>
          종목 비교
        </button>
      </nav>
      <div className="ind-find-body">
        {comparing && <p className="ind-find-compare-note"><b className="tabular-nums">비교 종목 {settings.compare.length}/{MAX_COMPARE}</b>{full ? addButton(settings, null, cell.symbol).reason : "같은 시점부터의 % 변화로 견줍니다. 비교 종목이 있는 동안 가격 축은 %입니다."}</p>}
        <div ref={list} className="ind-find-scroll" onScroll={onScroll} onMouseLeave={() => setPointed("left")}>
          <ul id={`${ids}-list`} role="listbox" aria-label={comparing ? "비교 종목" : "지표 종류"} aria-multiselectable={comparing || undefined}>
            {items()}
            {rows.length === 0 && !comparing && <li role="presentation">
              <EmptyState title="맞는 지표가 없습니다" action={`종목 비교에서 ‘${input.trim()}’ 찾기`} onAction={() => { useSelectionStore.getState().showIndicatorWindow("indicators", "compare"); refocus(); }}>이름·약어·초성으로 찾아보세요. 예: 볼밴, macd, 이평 60</EmptyState>
            </li>}
            {rows.length === 0 && comparing && !compare.search.isFetching && !compare.search.isError && <li role="presentation">
              <EmptyState title={query === "" ? "비교할 종목을 찾아보세요" : "맞는 종목이 없습니다"} action={query === "" ? undefined : "입력 지우기"} onAction={() => { setInput(""); refocus(); }}>종목 이름·코드·초성으로 찾습니다.</EmptyState>
            </li>}
            {comparing && !compare.symbols.selectable && compare.search.isFetching && <li role="presentation"><Skeleton label="비교 종목 찾는 중" /></li>}
            {comparing && compare.search.isError && <li role="presentation"><ErrorState message="종목을 찾지 못했습니다. 다시 시도해 보세요." retry={() => void compare.search.refetch()} /></li>}
          </ul>
        </div>
      </div>
      {!comparing && <footer className="pop-frame-foot ind-find-foot">
        <div className="ia-foot-body">
          <div className="cs-foot-actions">
            {notice ? <span className="ind-find-notice">
              <span>{notice.text}</span>
              {notice.undo?.available() && <button type="button" className="ia-more" onClick={() => { runToastUndo(notice); refocus(); }}>되돌리기</button>}
            </span> : <span className="cs-foot ia-foot-scope">{`이 칸 ${profileLabel}에만 · 바로 반영`}</span>}
            <button type="button" className="cs-apply-all-btn" title={`현재 ${profileLabel} 지표 구성을 모든 차트의 ${profileLabel}에 적용하고 기본값으로 저장`} onClick={() => { setNoticeId(null); applyPeriodSettingsToAllWithUndo(cellId, "indicators"); }}>
              {`모든 ${profileLabel}에 적용`}
            </button>
          </div>
          {!settings.showLegend && settings.indicators.some((config) => config.panel === "price") && <span className="cs-foot">
            범례가 꺼져 있어 가격 위 지표를 설정하거나 지울 수 없습니다 <button type="button" className="ia-more" onClick={() => { useLayoutStore.getState().setShowLegend(cellId, true); refocus(); }}>범례 켜기</button>
          </span>}
          {typedError && <span role="alert" className="text-danger">{typedError}</span>}
        </div>
      </footer>}
    </div>
  );
}
