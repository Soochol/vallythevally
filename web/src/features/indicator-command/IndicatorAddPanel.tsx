import { Fragment, lazy, Suspense, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { KINDS } from "../../chart/indicators/kinds";
import { MAX_COMPARE, PERIOD_PROFILE_LABEL, periodProfileOf } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { readChartBackgroundHex } from "../../chart/theme";
import { symbolSub } from "../../lib/symbol";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { ensureCustomIndicators, useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { useCustomIndicatorPanel } from "../../stores/customIndicatorPanel";
import { useCell } from "../../stores/layout";
import type { AddSection } from "../../stores/selection";
import { applyPeriodSettingsToAllWithUndo } from "../chart-settings/applyAll";
import { CloseIcon } from "../../ui/icons";
import { addButton } from "../indicator-dialog/compareForm";
import { useValidator } from "../indicator-dialog/IndicatorSettingsForm";
import { removeIndicatorsWithUndo, restoreIndicators } from "../indicator-inspector/removalUndo";
import { PopoverFrame, PopSearchField } from "../overlay/PopoverFrame";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { highlight, normalizeQuery } from "../search/highlight";
import { Kbd } from "../ui/Kbd";
import { TextButton } from "../ui/WindowRows";
import { addIndicatorCommand } from "./execute";
import { candidateSpec, draftedStyle } from "./finderModel";
import { toggleMaPeriod } from "./maActions";
import { forgetRemembered, rememberedOf } from "./memory";
import { MaPeriodButtons } from "./MaPeriodButtons";
import { addRows, indicatorPeriodBadge, stepRow, type AddRow } from "./model";
import type { IndicatorCandidate } from "./parseInput";
import { useIndicatorPreview } from "./preview";
import { useCompareRows, type SymbolRow } from "./useCompareRows";

const loadCustomRows = () => import("./CustomAddRows");
const CustomAddRow = lazy(() => loadCustomRows().then((module) => ({ default: module.CustomAddRow })));
const loadCustomActions = () => import("./customActions");

type CustomRow = { kind: "custom"; key: string; group: typeof MINE_GROUP; entry: LibraryEntry };
type Row = AddRow | CustomRow | SymbolRow;

const MINE_GROUP = "내 지표";

export function IndicatorAddPanel({ cellId, section, onSection, autoFocus = false }: {
  cellId: WindowId;
  section: AddSection;
  onSection(section: AddSection): void;
  autoFocus?: boolean;
}) {
  const cell = useCell(cellId);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const chartBg = themeKey ? readChartBackgroundHex() : "";
  const settings = cell.chartSettings;
  const [input, setInput] = useState("");
  const [active, setActive] = useState(0);
  const [driven, setDriven] = useState(false);
  const [previewIds] = useState(() => [crypto.randomUUID(), crypto.randomUUID()] as const);
  const validator = useValidator();
  const inputRef = useRef<HTMLInputElement>(null);
  const ids = useId();
  const comparing = section === "compare";
  const query = normalizeQuery(input);
  const compare = useCompareRows(cellId, query, comparing);
  const { symbols, search } = compare;

  const indicatorRows = useMemo(() => (comparing ? [] : addRows(settings, input)), [comparing, settings, input]);
  const library = useCustomIndicators((s) => s.entries);
  const libraryFailed = useCustomIndicators((s) => s.status === "error");
  const customRows = useMemo((): CustomRow[] => (comparing ? [] : library
    .filter((entry) => query === "" || highlight(entry.name, query).some((part) => part.match))
    .map((entry) => ({ kind: "custom", key: `custom:${entry.id}`, group: MINE_GROUP, entry }))), [comparing, library, query]);
  useEffect(() => { if (!comparing) void ensureCustomIndicators(); }, [comparing]);
  const rows: Row[] = comparing ? compare.rows : [...customRows, ...indicatorRows];

  const activeIndex = rows.length === 0 ? -1 : Math.min(active, rows.length - 1);
  const activeRow = activeIndex < 0 ? null : rows[activeIndex]!;
  const optionId = (index: number) => `${ids}-option-${index}`;

  useEffect(() => { setActive(0); setDriven(false); }, [input, section]);
  const pointRow = (index: number) => { setActive(index); setDriven(true); };
  useEffect(() => {
    if (activeIndex >= 0) document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const clearAddPreview = () => {
    const current = useIndicatorPreview.getState().current;
    if (current?.cellId === cellId && current.preview.kind === "add") useIndicatorPreview.getState().set(cellId, null);
  };
  const previewed = activeRow?.kind === "candidate" ? activeRow.candidate : null;
  useEffect(() => {
    const spec = previewed ? candidateSpec(previewed, validator) : null;
    if (!spec) return clearAddPreview();
    useIndicatorPreview.getState().set(cellId, { kind: "add", id: previewIds[0], panelId: previewIds[1], spec, ...draftedStyle(settings.indicators, spec) });
  }, [previewed, validator, settings.indicators, cellId]);
  useEffect(() => () => clearAddPreview(), [cellId]);

  const refocus = () => inputRef.current?.focus();

  const addNew = (candidate: IndicatorCandidate): boolean => {
    const spec = candidateSpec(candidate, validator);
    if (!spec) return false;
    const { style, placement } = draftedStyle(settings.indicators, spec);
    return addIndicatorCommand(cellId, spec, style, placement) !== null;
  };

  const profile = periodProfileOf(cell.period);
  const profileLabel = PERIOD_PROFILE_LABEL[profile];

  const toggleKind = (candidate: IndicatorCandidate) => {
    const kind = candidate.kind;
    const existing = settings.indicators.filter((item) => item.spec.kind === kind);
    if (existing.length > 0) return removeIndicatorsWithUndo(cellId, existing, `${KINDS[kind].label} ${existing.length}개를 지웠습니다`);
    const last = rememberedOf(cellId, profile, kind);
    if (last.length === 0) return void addNew(candidate);
    forgetRemembered(cellId, profile, kind);
    restoreIndicators(cellId, last);
  };

  const toggleCustom = (entry: LibraryEntry) => {
    void loadCustomActions().then((actions) => actions.toggleCustomIndicator(cellId, entry));
  };

  const run = (row: Row) => {
    if (row.kind === "symbol") compare.toggle(row);
    else if (row.kind === "custom") toggleCustom(row.entry);
    else if (row.kind === "switch") toggleKind(row.candidate);
    else if (addNew(row.candidate)) setInput("");
    refocus();
  };

  const maLines = settings.indicators.filter((item) => item.spec.kind === "ma");
  const full = settings.compare.length >= MAX_COMPARE;
  const typedError = activeRow?.kind === "candidate" ? activeRow.candidate.errors[0]?.message ?? null : null;

  const searchRow = (
    <div className="ia-search-row">
      <PopSearchField ref={(node) => { inputRef.current = node; if (node && autoFocus) node.setAttribute("autofocus", ""); }} role="combobox" aria-label="지표·비교 찾기" aria-expanded={rows.length > 0} aria-controls={`${ids}-list`} aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined} aria-autocomplete="list"
        value={input} autoComplete="off" spellCheck={false}
        placeholder={comparing ? "비교할 종목 이름·코드" : "이름으로 찾기 · 이평 60, rsi 7, bb 20 2"}
        onChange={(event) => setInput(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            pointRow(stepRow(activeIndex, event.key === "ArrowDown" ? 1 : -1, rows.length));
          } else if (event.key === "Enter" && activeRow) {
            event.preventDefault();
            run(activeRow);
          }
        }}
        trailing={input !== "" && <button type="button" className="ia-clear" aria-label="입력 지우기" onClick={() => { setInput(""); refocus(); }}><CloseIcon size={12} /></button>} />
    <TextButton className="ia-compare" pressed={comparing} onClick={() => { onSection(comparing ? "indicators" : "compare"); setInput(""); refocus(); }}>종목 비교</TextButton>
    </div>
  );
  const note = comparing ? <p className="ia-note"><b className="tabular-nums">비교 종목 {settings.compare.length}/{MAX_COMPARE}</b>{full ? addButton(settings, null, cell.symbol).reason : "같은 시점부터의 % 변화로 견줍니다. 비교 종목이 있는 동안 가격 축은 %입니다."}</p> : null;
  const switchRow = (row: Extract<AddRow, { kind: "switch" }>, index: number) => {
    const kind = row.candidate.kind;
    const on = row.count > 0;
    const current = index === activeIndex;
    const badge = indicatorPeriodBadge(kind);
    const name = <><span>{KINDS[kind].label}</span>{row.count > 1 && <small>{row.count}개</small>}{badge && <span className="win-tag">{badge}</span>}</>;
    return <li id={optionId(index)} role="option" aria-label={KINDS[kind].label} aria-selected={on} aria-checked={on} data-current={current || undefined}
      className="ui-switch ia-row" data-size="sm" onMouseEnter={() => pointRow(index)} onClick={() => run(row)}>
      <span className="ia-row-name">{name}</span>
      {on && KINDS[kind].fields.length > 0 && <button type="button" className="ia-more" aria-label={`${KINDS[kind].label} 하나 더`} title="같은 지표를 하나 더 넣습니다. 값은 범례나 패널의 설정에서 바꿉니다" onClick={(event) => { event.stopPropagation(); addNew(row.candidate); refocus(); }}>하나 더</button>}
      <span aria-hidden="true" className="ui-switch-track"><span /></span>
    </li>;
  };

  const mineTail = (
    <>
      {customRows.length === 0 && <li role="presentation" className="ia-group">{MINE_GROUP}</li>}
      {libraryFailed && <li role="presentation" className="ia-mine">
        <span className="ia-mine-note">내 지표를 불러오지 못했습니다.</span>
        <button type="button" className="ia-more" onClick={() => void ensureCustomIndicators()}>다시 시도</button>
      </li>}
      <li role="presentation" className="ia-mine">
        <button type="button" className="ia-new" onClick={() => useCustomIndicatorPanel.getState().openCode({ kind: "new", cellId })}>+ 새 지표 만들기</button>
      </li>
    </>
  );

  const renderRow = (row: Row, index: number) => {
    const current = index === activeIndex;
    if (row.kind === "symbol") {
      const blocked = !row.on && (row.reason !== null || full);
      return <li key={row.key} id={optionId(index)} role="option" aria-label={row.info.name} aria-selected={row.on} aria-checked={row.on} aria-disabled={blocked || undefined} data-current={current || undefined} title={blocked ? row.reason ?? undefined : undefined}
        className="ui-switch ia-row" data-size="sm" onMouseEnter={() => pointRow(index)} onClick={() => run(row)}>
        <span className="ia-row-name"><span>{row.info.name}</span><small>{symbolSub(row.info.code, row.info)}</small></span>
        <span aria-hidden="true" className="ui-switch-track"><span /></span>
      </li>;
    }
    const showGroup = row.group !== (rows[index - 1] as AddRow | CustomRow | undefined)?.group;
    if (row.kind === "custom") {
      return <Fragment key={row.key}>
        {showGroup && <li role="presentation" className="ia-group">{row.group}</li>}
        <Suspense fallback={null}>
          <CustomAddRow cellId={cellId} entry={row.entry} optionId={optionId(index)} current={current}
            onPoint={() => pointRow(index)} onRun={() => run(row)} />
        </Suspense>
      </Fragment>;
    }
    const lead = index === customRows.length && query === "" ? mineTail : null;
    const kind = row.candidate.kind;
    const badge = indicatorPeriodBadge(kind);
    if (row.kind === "candidate") {
      return <Fragment key={row.key}>
        {lead}
        {showGroup && <li role="presentation" className="ia-group">{row.group}</li>}
        <li id={optionId(index)} role="option" aria-label={`${row.candidate.label} 더하기`} aria-selected={false} aria-disabled={row.candidate.errors.length > 0 || undefined} data-current={current || undefined}
          className="ia-row ia-candidate" onMouseEnter={() => pointRow(index)} onClick={() => run(row)}>
          <span className="ia-row-name"><span>{row.candidate.label} 더하기</span>{badge && <span className="win-tag">{badge}</span>}</span>
          <Kbd>Enter</Kbd>
        </li>
      </Fragment>;
    }
    return <Fragment key={row.key}>
      {lead}
      {showGroup && <li role="presentation" className="ia-group">{row.group}</li>}
      {switchRow(row, index)}
      {kind === "ma" && <li role="presentation" className="ia-ma">
        <MaPeriodButtons lines={maLines} chartBg={chartBg} onToggle={(period) => { toggleMaPeriod(cellId, period); refocus(); }} />
      </li>}
    </Fragment>;
  };

  const list = (
    <ul id={`${ids}-list`} role="listbox" aria-label={comparing ? "비교 종목" : "지표 종류"} aria-multiselectable="true" data-driven={driven || input !== "" || undefined} className="ia-list">
      {rows.map(renderRow)}
      {rows.length === 0 && !comparing && <li role="presentation">
        <EmptyState title="맞는 지표가 없습니다" action={`종목 비교에서 ‘${input.trim()}’ 찾기`} onAction={() => { onSection("compare"); refocus(); }}>이름·약어·초성으로 찾아보세요. 예: 볼밴, macd, 이평 60</EmptyState>
      </li>}
      {rows.length === 0 && comparing && !search.isFetching && !search.isError && <li role="presentation">
        <EmptyState title={query === "" ? "비교할 종목을 찾아보세요" : "맞는 종목이 없습니다"} action={query === "" ? undefined : "입력 지우기"} onAction={() => { setInput(""); refocus(); }}>종목 이름·코드·초성으로 찾습니다.</EmptyState>
      </li>}
      {comparing && !symbols.selectable && search.isFetching && <li role="presentation"><Skeleton label="비교 종목 찾는 중" /></li>}
      {comparing && search.isError && <li role="presentation"><ErrorState message="종목을 찾지 못했습니다. 다시 시도해 보세요." retry={() => void search.refetch()} /></li>}
    </ul>
  );
  const footer = comparing ? null : (
    <div className="ia-foot-body">
      <div className="cs-foot-actions">
        <span className="cs-foot ia-foot-scope">{`이 칸 ${profileLabel}에만 · 바로 반영`}</span>
        <button
          type="button"
          className="cs-apply-all-btn"
          title={`현재 ${profileLabel} 지표 구성을 모든 차트의 ${profileLabel}에 적용하고 기본값으로 저장`}
          onClick={() => applyPeriodSettingsToAllWithUndo(cellId, "indicators")}
        >
          {`모든 ${profileLabel}에 적용`}
        </button>
      </div>
      {typedError && <span role="alert" className="text-danger">{typedError}</span>}
    </div>
  );

  return <PopoverFrame head={{ search: searchRow }} footer={footer ?? undefined} className="ia-panel ia-framed">
    {note}
    {list}
  </PopoverFrame>;
}