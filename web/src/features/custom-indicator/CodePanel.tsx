import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { type CustomDefinition, isCustom } from "../../chart/indicators/custom";
import type { Condition } from "../../api/generated/Condition";
import type { IndicatorSpec, Validate } from "../../chart/indicators/kinds";
import { loadValidator } from "../../chart/indicators/validate";
import type { WindowId } from "../../layout/kinds";
import { placeOf, useCodePanel, type IndicatorCodeTarget } from "../../stores/codePanel";
import { baseLinkOf, useConditionLink } from "../../stores/conditionLink";
import { keepLastCode } from "../../persist/lastCode";
import { ensureCustomIndicators, MAX_CUSTOM_INDICATORS, removeEntry, saveEntry, useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useIsVisitor } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { openLoginPrompt } from "../../stores/visitorGate";
import { CloseIcon } from "../../ui/icons";
import { customConfigsOf, drawsNothing, isDrawable } from "../indicator-dialog/customConfig";
import { takeOffChart, toggleCustomIndicator } from "../indicator-command/customActions";
import { addDefaultIndicator } from "../indicator-command/maActions";
import { keepReopenMarker, takeReopenMarker, type ReopenMarker } from "../code-panel/reopenMarker";
import { requestCode } from "../code-panel/requestCode";
import { CodeSheet } from "../code-panel/CodeSheet";
import { useIndicatorPreview } from "../indicator-command/preview";
import { ErrorState, Skeleton } from "../overlay/State";
import { freshName } from "./code/names";
import { entryOfSnippet } from "./code/snippet";
import { SNIPPET_MIME } from "./dictionary/types";
import { dropOnChart } from "./drop";
import { conditionRefusal, lineOutgrew, usedBeyondLine } from "../screener/codeCondition";
import { CodeUseRow } from "../screener/CodeUseRow";
import { useIndicatorScreenUse } from "../screener/IndicatorScreenUse";
import { screenHubFor } from "../screener/useScreenEditing";
import { isBarCondition } from "../../lib/screener";
import { IndicatorEditor } from "./IndicatorEditor";
import type { IndicatorLanguage } from "./indicatorLanguage";
import { loadIndicatorLanguage } from "./language";
import type { LoadItem, MineItem } from "./loadItems";
import { LoadMenu } from "./LoadMenu";
import { plotLooks, shownPlace } from "./panelChart";
import { clippedName, openPanelSession, takenNames, type BaseConditionSeed, type Opened, type PanelSession, type ReadCode } from "./panelSession";
import { canUndo, editsSinceCopy, isUnwritten } from "./panelState";
import { conditionStatus } from "./conditionHead";
import { type BaseConditionCode, useBaseConditionCode } from "./useBaseConditionCode";
import { justCopied, saveView } from "./saveStatus";
import "./codePanel.css";

let validate: Validate | null = null;

const allowsSpec = (spec: IndicatorSpec) => validate?.(spec).ok !== false;

let current: { readonly target: IndicatorCodeTarget; readonly opened: Opened } | null = null;

function endCurrent(): void {
  const held = current;
  current = null;
  if (held && "session" in held.opened) held.opened.session.end();
}

useCodePanel.subscribe((state) => {
  if (current && state.target !== current.target) endCurrent();
});

function refusalFor(indicatorId: string, opened: Condition) {
  return (definition: CustomDefinition): string | null => {
    const { link } = useConditionLink.getState();
    const condition = (link?.indicatorId === indicatorId ? link.base?.condition : undefined) ?? opened;
    return conditionRefusal(definition, isBarCondition(condition) ? condition.period : "D");
  };
}

type ConditionTarget = Extract<IndicatorCodeTarget, { kind: "condition" }>;

function reopenBase(target: ConditionTarget): void {
  const held = baseLinkOf(target.indicatorId);
  if (!held) return;
  const { condition, number } = held.base;
  const indicatorId = crypto.randomUUID();
  useCodePanel.getState().openCode({ ...target, indicatorId, condition }, { ...held.link, indicatorId, base: { condition, number, phase: "untouched" } });
}

function seedFor(target: ConditionTarget, read: ReadCode, client: QueryClient): BaseConditionSeed {
  return {
    read,
    refusal: refusalFor(target.indicatorId, target.condition),
    outgrown: (from) => lineOutgrew(target.indicatorId, from),
    usedElsewhere: (indicatorId) => usedBeyondLine(screenHubFor(client), indicatorId),
    reopen: () => reopenBase(target),
  };
}

function openFor(target: IndicatorCodeTarget, language: IndicatorLanguage, read: ReadCode | null, client: QueryClient): Opened {
  if (current?.target === target) return current.opened;
  const panel = current && "session" in current.opened ? current.opened.session.snapshot().panel : null;
  const earlier = target.kind === "mine" && panel?.id === target.indicatorId && panel.stage !== "original" ? editsSinceCopy(panel) : [];
  endCurrent();
  const opened = openPanelSession(target, language.analyze, () => useCodePanel.getState().close(), allowsSpec, (reopened) => useCodePanel.setState({ target: reopened }), target.kind === "condition" && read ? seedFor(target, read, client) : null, earlier);
  current = { target, opened };
  return opened;
}

function markerFor(session: PanelSession): ReopenMarker | null {
  const { stage, id, source, compiled } = session.snapshot().panel;
  if (stage !== "original") return { kind: "mine", id, onChart: session.line() !== null };
  const { target } = session;
  return target.kind === "builtin" && source !== compiled.source ? { kind: "builtin", configId: target.configId, cellId: target.chart, draft: source } : null;
}

function rememberForLogin(session: PanelSession): void {
  const marker = markerFor(session);
  if (marker) keepReopenMarker(marker);
  openLoginPrompt();
}

function useChartDrop(session: PanelSession | null, language: IndicatorLanguage | null): void {
  useEffect(() => {
    if (!session || !language || session.target.chart === null) return;
    const chart = `[data-cell="${CSS.escape(session.target.chart)}"]`;
    const aimed = (event: DragEvent) => event.dataTransfer?.types.includes(SNIPPET_MIME) === true && event.target instanceof Element && event.target.closest(chart) !== null;
    const over = (event: DragEvent) => {
      if (!aimed(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
    };
    const drop = (event: DragEvent) => {
      if (!aimed(event)) return;
      event.preventDefault();
      const before = session.snapshot().panel.source;
      const plan = dropOnChart(before, event.dataTransfer!, language.accepts);
      if (!plan) return;
      session.write(plan.source, "whole");
      const entry = entryOfSnippet(event.dataTransfer!.getData(SNIPPET_MIME));
      if (entry?.kind === "recipe" && before.trim() === "") session.fill(entry.ko, entry.description);
    };
    document.addEventListener("dragover", over);
    document.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragover", over);
      document.removeEventListener("drop", drop);
    };
  }, [session, language]);
}

const chartOf = (cellId: WindowId | null) => chartWindows(useLayoutStore.getState().layout).find((chart) => chart.id === cellId);

const openCode = (target: IndicatorCodeTarget): void => useCodePanel.getState().openCode(target);

function hasRoom(): boolean {
  if (useCustomIndicators.getState().entries.length < MAX_CUSTOM_INDICATORS) return true;
  useSelectionStore.getState().showToast(`내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있습니다`, { tone: "error" });
  return false;
}

type CodePlace = Pick<IndicatorCodeTarget, "chart" | "beside">;

function openNew(place: CodePlace): void {
  if (hasRoom()) openCode({ kind: "new", ...place });
}

function openItem(place: CodePlace, item: LoadItem): void {
  const { chart, beside } = place;
  if (item.type === "builtin") {
    if (chart === null || item.refused !== null) return;
    if (item.configId !== null) return openCode({ kind: "builtin", configId: item.configId, chart, beside });
    const added = addDefaultIndicator(chart, item.kind);
    if (added === null) return;
    openCode({ kind: "builtin", configId: added, chart, beside });
    useSelectionStore.getState().showToast(`${item.name} 지표를 차트에 넣고 열었습니다`);
    return;
  }
  const entry = useCustomIndicators.getState().entries.find((held) => held.id === item.id);
  if (!entry) return;
  if (chart !== null && chart === beside && item.configId === null && isDrawable(entry) && !drawsNothing(entry)) toggleCustomIndicator(chart, entry);
  const line = customConfigsOf(chartOf(chart)?.chartSettings ?? { indicators: [] }, item.id)[0];
  openCode({ kind: "mine", indicatorId: item.id, configId: line?.id ?? null, ...place });
}

function copyItem(item: MineItem): void {
  const entry = useCustomIndicators.getState().entries.find((held) => held.id === item.id);
  if (!entry || !hasRoom()) return;
  const { source, look, description } = entry;
  const name = freshName(clippedName(entry.name, " 복사본"), takenNames());
  saveEntry({ id: crypto.randomUUID(), name, source, look, description, originSource: source }).catch(() => {});
}

interface LoadState {
  readonly removed: LibraryEntry | null;
}

interface Removed {
  readonly entry: LibraryEntry;
  readonly target: IndicatorCodeTarget;
}

interface SessionEditorProps {
  readonly session: PanelSession;
  readonly language: IndicatorLanguage;
  readonly menu: LoadState | null;
  onMenu(menu: LoadState | null): void;
  readonly removed: Removed | null;
  onRemoved(removed: Removed): void;
  readonly code: BaseConditionCode;
}

function restoreEntry({ id, name, source, look, description, originSource }: LibraryEntry): void {
  saveEntry({ id, name, source, look, description, originSource }).catch(() => {});
}

interface SessionLoadMenuProps extends Pick<SessionEditorProps, "session" | "onMenu"> {
  readonly menu: LoadState;
  readonly anchor: RefObject<HTMLElement | null>;
}

function SessionLoadMenu({ session, anchor, menu, onMenu }: SessionLoadMenuProps) {
  const cellId = session.target.chart === session.target.beside ? session.target.chart : null;
  const entries = useCustomIndicators((s) => s.entries);
  const cell = useLayoutStore((s) => chartWindows(s.layout).find((chart) => chart.id === cellId));
  if (cellId !== null && !cell) return null;
  const chart = cell ? { period: cell.period, indicators: cell.chartSettings.indicators } : null;
  const close = () => onMenu(null);
  const opensNow = (id: string) => session.snapshot().panel.stage !== "original" && session.snapshot().panel.id === id;
  return (
    <LoadMenu
      anchor={anchor}
      entries={entries}
      chart={chart}
      removed={menu.removed && !entries.some((entry) => entry.id === menu.removed?.id) ? menu.removed.name : null}
      onRestore={() => {
        if (menu.removed) restoreEntry(menu.removed);
        onMenu({ removed: null });
      }}
      onOpen={(item) => {
        close();
        openItem(placeOf(session.target), item);
      }}
      onNew={() => {
        close();
        openNew(placeOf(session.target));
      }}
      onCopy={copyItem}
      onRemove={(item) => {
        const removed = useCustomIndicators.getState().entries.find((held) => held.id === item.id) ?? null;
        if (opensNow(item.id)) openCode({ kind: "new", ...placeOf(session.target) });
        removeEntry(item.id);
        onMenu({ removed });
      }}
      onClose={close}
    />
  );
}

function rememberCode({ target, snapshot }: PanelSession): void {
  const { stage, id } = snapshot().panel;
  if (stage === "fresh") return;
  if (stage !== "original") return keepLastCode({ kind: "mine", indicatorId: id });
  if (target.kind !== "builtin") return;
  const config = chartOf(target.chart)?.chartSettings.indicators.find((held) => held.id === target.configId);
  if (config) keepLastCode({ kind: "builtin", configId: config.id, indicator: config.spec.kind });
}

function SessionEditor({ session, language, menu, onMenu, removed, onRemoved, code }: SessionEditorProps) {
  const { panel, save } = useSyncExternalStore(session.subscribe, session.snapshot);
  const cellId = session.target.chart;
  useEffect(() => rememberCode(session), [session, panel.stage, panel.id]);
  useLayoutStore((s) => chartWindows(s.layout).find((chart) => chart.id === cellId)?.chartSettings);
  const preview = useIndicatorPreview((s) => (s.current?.cellId === cellId ? s.current.preview : null));
  const entry = useCustomIndicators((s) => s.entries.find((held) => held.id === panel.id));
  const visitor = useIsVisitor();
  const entryCount = useCustomIndicators((s) => s.entries.length);
  const linked = useConditionLink((s) => (s.link?.indicatorId === panel.id ? s.link.base ?? null : null));
  const analysis = useMemo(() => language.analyze(panel.source), [language, panel.source]);
  const compiled = useMemo(() => language.analyze(panel.compiled.source), [language, panel.compiled.source]);
  const line = session.line();
  const shown = line && preview?.id === line.id ? preview.spec : line?.spec;
  const original = panel.stage === "original";
  const screenUse = useIndicatorScreenUse(original ? null : panel.id, panel.source !== panel.compiled.source);
  const view = saveView({ panel, save, unsaved: entry?.unsaved, updatedAt: entry?.updatedAt, visitor });
  const untouched = view.kind === "unwritten" || view.kind === "original";
  const drawn = session.drawn();
  const addable = !original && entry !== undefined && isDrawable(entry) && !drawsNothing(entry);
  const onChart = cellId === null || (drawn.length === 0 && !addable) ? null : {
    on: drawn.length > 0,
    toggle: () => {
      if (drawn.length > 0) takeOffChart(cellId, drawn, session.base?.label ?? panel.name);
      else if (entry) toggleCustomIndicator(cellId, entry);
    },
  };
  const removeOpened = (opened: LibraryEntry) => {
    const target: IndicatorCodeTarget = { kind: "new", ...placeOf(session.target) };
    openCode(target);
    removeEntry(opened.id);
    onRemoved({ entry: opened, target });
  };
  const condition = session.target.kind === "condition" ? session.target : null;
  const refusal = condition && original && compiled.ok && analysis.ok && panel.source !== panel.compiled.source ? refusalFor(condition.indicatorId, condition.condition)({ name: panel.name, source: panel.source, ...analysis.indicator }) : null;
  const full = entry === undefined && entryCount >= MAX_CUSTOM_INDICATORS;
  const copy = original ? (condition ? null : session.copy) : panel.stage === "fresh" || panel.compiled.source === "" ? null : () => session.duplicate(openCode);
  const lock = condition && original ? (visitor ? "all" : "settings") : undefined;

  const fromLine = useConditionLink((s) => s.link?.indicatorId === panel.id);
  const usable = !original && condition === null && lock === undefined && panel.source.trim() !== "";
  const chosenParams = shown && isCustom(shown) ? shown.params : panel.params;

  return (
    <IndicatorEditor
      cellId={cellId}
      name={panel.name}
      onRename={(name) => session.edit({ type: "name", name })}
      base={original ? session.base : null}
      lock={lock}
      description={panel.description}
      onDescribe={(description) => session.edit({ type: "description", description })}
      view={view}
      status={condition ? conditionStatus({ panel, base: linked, view, full, code, visitor, outgrown: session.outgrown(), openLatest: session.openLatest, revert: session.revert }) : null}
      copied={justCopied(panel)}
      onRetry={session.retry}
      onLogin={visitor && !untouched ? () => rememberForLogin(session) : null}
      restore={original || panel.origin === null || panel.stage === "fresh" ? null : { changed: panel.source !== panel.origin, run: session.restoreOrigin }}
      canUndo={canUndo(panel)}
      onUndo={session.undo}
      onRedo={session.redo}
      onCopy={copy}
      chart={onChart}
      removal={entry && !original ? { conditions: screenUse.conditions, run: () => removeOpened(entry) } : null}
      removed={removed?.target === session.target && isUnwritten(panel) ? { name: removed.entry.name, restore: () => restoreEntry(removed.entry) } : null}
      source={panel.source}
      onSource={session.write}
      analysis={analysis}
      used={screenUse.used}
      codeUse={usable && compiled.ok && !screenUse.saysWhyNot ? <CodeUseRow key={panel.id} id={panel.id} name={panel.name} indicator={compiled.indicator} params={chosenParams} beside={session.target.beside} searchable={!fromLine} onLogin={visitor ? () => rememberForLogin(session) : null} /> : null}
      screenUse={refusal ? <div className="ci-screens"><p role="status">{refusal}</p></div> : screenUse.notice}
      reveal={session.target.kind === "mine" ? session.target.reveal : undefined}
      params={chosenParams}
      onParam={(key, value, phase) => (phase === "preview" ? session.previewParam(key, value) : session.edit({ type: "param", key, value }))}
      plots={compiled.ok ? plotLooks(compiled.indicator, panel.look, line) : []}
      onPlotLook={(label, patch) => session.edit({ type: "look", label, patch })}
      place={shownPlace(panel.look, line)}
      onPlace={(place) => session.edit({ type: "place", place })}
      onTune={session.tuneNumber}
      onFill={session.fill}
      loading={menu !== null}
      onLoading={(open) => onMenu(open ? { removed: null } : null)}
      load={(anchor) => menu && <SessionLoadMenu session={session} anchor={anchor} menu={menu} onMenu={onMenu} />}
      onClose={() => useCodePanel.getState().close()}
    />
  );
}

function useReopenRestored(removed: Removed | null, session: PanelSession | null): void {
  const back = useCustomIndicators((s) => removed !== null && s.entries.some((entry) => entry.id === removed.entry.id));
  useEffect(() => {
    if (!back || !removed || session?.target !== removed.target || !isUnwritten(session.snapshot().panel)) return;
    openCode({ kind: "mine", indicatorId: removed.entry.id, configId: null, ...placeOf(removed.target) });
  }, [back, removed, session]);
}

export function CodePanel() {
  const target = useCodePanel((s) => (s.target?.kind === "strategy" ? null : s.target));
  const resume = useCodePanel((s) => s.resume);
  const status = useCustomIndicators((s) => s.status);
  const visitor = useIsVisitor();
  const [language, setLanguage] = useState<IndicatorLanguage | null>(null);
  const [languageFailed, setLanguageFailed] = useState(false);
  const [menu, setMenu] = useState<LoadState | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [opened, setOpened] = useState<{ target: IndicatorCodeTarget; result: Opened; key: number } | null>(null);

  const load = () => {
    setLanguageFailed(false);
    void ensureCustomIndicators();
    loadIndicatorLanguage().then(setLanguage, () => setLanguageFailed(true));
    loadValidator().then(
      (loaded) => {
        validate = loaded;
      },
      (error: unknown) => console.warn("지표 검사기를 불러오지 못했습니다", error),
    );
  };
  useEffect(load, []);

  useEffect(() => {
    if (!resume || visitor || status !== "ready") return;
    useCodePanel.setState({ resume: false });
    const marker = takeReopenMarker();
    if (marker) void requestCode({ from: "login", marker });
  }, [resume, visitor, status]);

  const ready = status === "ready";
  const client = useQueryClient();
  const base = useBaseConditionCode(target);
  const awaitingCode = target?.kind === "condition" && base.read === null;
  useEffect(() => {
    if (!target || !language || !ready || awaitingCode) return;
    const result = openFor(target, language, base.read, client);
    if ("refused" in result && result.refused === "gone") useCodePanel.getState().close();
    else setOpened((held) => (held?.target === target ? held : { target, result, key: (held?.key ?? 0) + 1 }));
  }, [target, language, ready, awaitingCode]);

  const live = opened && opened.target === target ? opened : null;
  const session = live && "session" in live.result ? live.result.session : null;
  useEffect(() => {
    if (session && base.read) session.followCode(base.read);
  }, [session, base.read]);
  useChartDrop(session, language);
  useReopenRestored(removed, session);

  if (!target) return null;
  const body = () => {
    if (session && language) return <SessionEditor key={live!.key} session={session} language={language} menu={menu} onMenu={setMenu} removed={removed} onRemoved={setRemoved} code={base} />;
    const codeFailure = awaitingCode && base.failure !== null ? `조건 코드를 받지 못했습니다. ${base.failure}` : null;
    if (codeFailure !== null) return (
      <div className="code-sheet-state">
        <button type="button" className="icon-btn" aria-label="판 닫기" onClick={() => useCodePanel.getState().close()}><CloseIcon size={14} /></button>
        <ErrorState message={codeFailure} retry={base.retry} />
      </div>
    );
    const message = live
      ? `내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있습니다`
      : languageFailed || status === "error" ? "지표 코드 판을 불러오지 못했습니다" : null;
    return (
      <div className="code-sheet-state">
        <button type="button" className="icon-btn" aria-label="판 닫기" onClick={() => useCodePanel.getState().close()}><CloseIcon size={14} /></button>
        {message === null ? <Skeleton label={awaitingCode ? "조건 코드 받는 중" : "지표 코드 판 여는 중"} /> : live ? <p role="alert">{message}</p> : <ErrorState message={message} retry={load} />}
      </div>
    );
  };

  return (
    <CodeSheet label="지표 코드 판">
      {body()}
    </CodeSheet>
  );
}
