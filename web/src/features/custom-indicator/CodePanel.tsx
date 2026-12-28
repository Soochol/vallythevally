import { type RefObject, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { isCustom } from "../../chart/indicators/custom";
import type { IndicatorSpec, Validate } from "../../chart/indicators/kinds";
import { loadValidator } from "../../chart/indicators/validate";
import type { WindowId } from "../../layout/kinds";
import { placeOf, REOPEN_CODE_KEY, useCodePanel, type CodeTarget } from "../../stores/codePanel";
import { keepLastCode } from "../../persist/lastCode";
import { holdCodeSheet } from "../../stores/customIndicatorStage";
import { ensureCustomIndicators, MAX_CUSTOM_INDICATORS, removeEntry, saveEntry, useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useIsVisitor } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { openLoginPrompt } from "../../stores/visitorGate";
import { CloseIcon } from "../../ui/icons";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { customConfigsOf, drawsNothing, isDrawable } from "../indicator-dialog/customConfig";
import { takeOffChart, toggleCustomIndicator } from "../indicator-command/customActions";
import { addDefaultIndicator } from "../indicator-command/maActions";
import { useIndicatorPreview } from "../indicator-command/preview";
import { ErrorState, Skeleton } from "../overlay/State";
import { freshName } from "./code/names";
import { entryOfSnippet } from "./code/snippet";
import { SNIPPET_MIME } from "./dictionary/types";
import { dropOnChart } from "./drop";
import { useIndicatorScreenUse } from "../screener/IndicatorScreenUse";
import { IndicatorEditor } from "./IndicatorEditor";
import type { IndicatorLanguage } from "./indicatorLanguage";
import { loadIndicatorLanguage } from "./language";
import type { LoadItem, MineItem } from "./loadItems";
import { LoadMenu } from "./LoadMenu";
import { plotLooks, shownPlace } from "./panelChart";
import { clippedName, openPanelSession, takenNames, type Opened, type PanelSession } from "./panelSession";
import { canUndo, isUnwritten } from "./panelState";
import { justCopied, saveView } from "./saveStatus";
import "./codePanel.css";

let validate: Validate | null = null;

const allowsSpec = (spec: IndicatorSpec) => validate?.(spec).ok !== false;

let current: { readonly target: CodeTarget; readonly opened: Opened } | null = null;

function endCurrent(): void {
  const held = current;
  current = null;
  if (held && "session" in held.opened) held.opened.session.end();
}

useCodePanel.subscribe((state) => {
  if (current && state.target !== current.target) endCurrent();
});

function openFor(target: CodeTarget, language: IndicatorLanguage): Opened {
  if (current?.target === target) return current.opened;
  endCurrent();
  const opened = openPanelSession(target, language.analyze, () => useCodePanel.getState().close(), allowsSpec, (reopened) => useCodePanel.setState({ target: reopened }));
  current = { target, opened };
  return opened;
}

type ReopenMarker =
  | { readonly kind: "mine"; readonly id: string; readonly onChart: boolean }
  | { readonly kind: "builtin"; readonly configId: string; readonly cellId: string; readonly draft: string };

function takeReopenMarker(): ReopenMarker | null {
  try {
    const marker = JSON.parse(sessionStorage.getItem(REOPEN_CODE_KEY) ?? "null") as Record<string, unknown> | null;
    sessionStorage.removeItem(REOPEN_CODE_KEY);
    const { id, onChart, configId, cellId, draft } = marker ?? {};
    if (typeof configId === "string" && typeof cellId === "string" && typeof draft === "string") return { kind: "builtin", configId, cellId, draft };
    return typeof id === "string" ? { kind: "mine", id, onChart: onChart === true } : null;
  } catch {
    return null;
  }
}

function reopenBuiltin({ configId, cellId, draft }: Extract<ReopenMarker, { kind: "builtin" }>): void {
  const drawing = chartWindows(useLayoutStore.getState().layout).filter((chart) => chart.chartSettings.indicators.some((config) => config.id === configId));
  const cell = drawing.find((chart) => chart.id === cellId) ?? drawing[0];
  if (cell) useCodePanel.getState().openCode({ kind: "builtin", configId, chart: cell.id, beside: cell.id, draft });
}

function reopenAfterLogin(): void {
  useCodePanel.setState({ resume: false });
  const marker = takeReopenMarker();
  if (marker?.kind === "builtin") return reopenBuiltin(marker);
  const entry = useCustomIndicators.getState().entries.find((held) => held.id === marker?.id);
  const charts = chartWindows(useLayoutStore.getState().layout);
  const drawing = charts.find((chart) => entry && customConfigsOf(chart.chartSettings, entry.id).length > 0);
  const cell = drawing ?? charts.find((chart) => chart.id === useSelectionStore.getState().activeCell) ?? charts[0];
  if (!marker || !entry || !cell) return;
  if (!drawing && marker.onChart && !drawsNothing(entry)) toggleCustomIndicator(cell.id, entry);
  useCodePanel.getState().openCode({ kind: "mine", indicatorId: entry.id, configId: null, chart: cell.id, beside: cell.id });
}

function markerFor(session: PanelSession): ReopenMarker | null {
  const { stage, id, source, compiled } = session.snapshot().panel;
  if (stage !== "original") return { kind: "mine", id, onChart: session.line() !== null };
  const { target } = session;
  return target.kind === "builtin" && source !== compiled.source ? { kind: "builtin", configId: target.configId, cellId: target.chart, draft: source } : null;
}

function rememberForLogin(session: PanelSession): void {
  const marker = markerFor(session);
  if (marker) {
    try {
      sessionStorage.setItem(REOPEN_CODE_KEY, JSON.stringify(marker));
    } catch (error) {
      console.warn("로그인 뒤에 코드 판을 다시 열 표시를 남기지 못했습니다", error);
    }
  }
  openLoginPrompt();
}

function useChartDrop(session: PanelSession | null, language: IndicatorLanguage | null): void {
  useEffect(() => {
    if (!session || !language) return;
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
      session.write(plan.source);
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

const chartOf = (cellId: WindowId) => chartWindows(useLayoutStore.getState().layout).find((chart) => chart.id === cellId);

const openCode = (target: CodeTarget): void => useCodePanel.getState().openCode(target);

function hasRoom(): boolean {
  if (useCustomIndicators.getState().entries.length < MAX_CUSTOM_INDICATORS) return true;
  useSelectionStore.getState().showToast(`내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있습니다`, { tone: "error" });
  return false;
}

type CodePlace = Pick<CodeTarget, "chart" | "beside">;

function openNew(place: CodePlace): void {
  if (hasRoom()) openCode({ kind: "new", ...place });
}

function openItem(place: CodePlace, item: LoadItem): void {
  const cellId = place.chart;
  if (item.type === "builtin") {
    if (item.refused !== null) return;
    if (item.configId !== null) return openCode({ kind: "builtin", configId: item.configId, ...place });
    const added = addDefaultIndicator(cellId, item.kind);
    if (added === null) return;
    openCode({ kind: "builtin", configId: added, ...place });
    useSelectionStore.getState().showToast(`${item.name} 지표를 차트에 넣고 열었습니다`);
    return;
  }
  const entry = useCustomIndicators.getState().entries.find((held) => held.id === item.id);
  if (!entry) return;
  if (item.configId === null && isDrawable(entry) && !drawsNothing(entry)) toggleCustomIndicator(cellId, entry);
  const line = customConfigsOf(chartOf(cellId)?.chartSettings ?? { indicators: [] }, item.id)[0];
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
  readonly target: CodeTarget;
}

interface SessionEditorProps {
  readonly session: PanelSession;
  readonly language: IndicatorLanguage;
  readonly menu: LoadState | null;
  onMenu(menu: LoadState | null): void;
  readonly removed: Removed | null;
  onRemoved(removed: Removed): void;
}

function restoreEntry({ id, name, source, look, description, originSource }: LibraryEntry): void {
  saveEntry({ id, name, source, look, description, originSource }).catch(() => {});
}

interface SessionLoadMenuProps extends Pick<SessionEditorProps, "session" | "onMenu"> {
  readonly menu: LoadState;
  readonly anchor: RefObject<HTMLElement | null>;
}

function SessionLoadMenu({ session, anchor, menu, onMenu }: SessionLoadMenuProps) {
  const cellId = session.target.chart;
  const entries = useCustomIndicators((s) => s.entries);
  const cell = useLayoutStore((s) => chartWindows(s.layout).find((chart) => chart.id === cellId));
  if (!cell) return null;
  const chart = { period: cell.period, indicators: cell.chartSettings.indicators };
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

function SessionEditor({ session, language, menu, onMenu, removed, onRemoved }: SessionEditorProps) {
  const { panel, save } = useSyncExternalStore(session.subscribe, session.snapshot);
  const cellId = session.target.chart;
  useEffect(() => rememberCode(session), [session, panel.stage, panel.id]);
  useLayoutStore((s) => chartWindows(s.layout).find((chart) => chart.id === cellId)?.chartSettings);
  const preview = useIndicatorPreview((s) => (s.current?.cellId === cellId ? s.current.preview : null));
  const entry = useCustomIndicators((s) => s.entries.find((held) => held.id === panel.id));
  const visitor = useIsVisitor();
  const analysis = useMemo(() => language.analyze(panel.source), [language, panel.source]);
  const compiled = useMemo(() => language.analyze(panel.compiled.source), [language, panel.compiled.source]);
  const line = session.line();
  const shown = line && preview?.id === line.id ? preview.spec : line?.spec;
  const original = panel.stage === "original";
  const screenUse = useIndicatorScreenUse(original ? null : panel.id);
  const view = saveView({ panel, save, unsaved: entry?.unsaved, updatedAt: entry?.updatedAt, visitor });
  const untouched = view.kind === "unwritten" || view.kind === "original";
  const drawn = session.drawn();
  const addable = !original && entry !== undefined && isDrawable(entry) && !drawsNothing(entry);
  const toggleOnChart = () => {
    if (drawn.length > 0) takeOffChart(cellId, drawn, session.base?.label ?? panel.name);
    else if (entry) toggleCustomIndicator(cellId, entry);
  };
  const removeOpened = (opened: LibraryEntry) => {
    const target: CodeTarget = { kind: "new", ...placeOf(session.target) };
    openCode(target);
    removeEntry(opened.id);
    onRemoved({ entry: opened, target });
  };
  const copy = original ? session.copy : panel.stage === "fresh" || panel.compiled.source === "" ? null : () => session.duplicate(openCode);

  return (
    <IndicatorEditor
      cellId={cellId}
      name={panel.name}
      onRename={(name) => session.edit({ type: "name", name })}
      base={original ? session.base : null}
      description={panel.description}
      onDescribe={(description) => session.edit({ type: "description", description })}
      view={view}
      copied={justCopied(panel)}
      onRetry={session.retry}
      onLogin={visitor && !untouched ? () => rememberForLogin(session) : null}
      restore={original || panel.origin === null || panel.stage === "fresh" ? null : { changed: panel.source !== panel.origin, run: session.restoreOrigin }}
      canUndo={canUndo(panel)}
      onUndo={session.undo}
      onCopy={copy}
      chart={drawn.length > 0 || addable ? { on: drawn.length > 0, toggle: toggleOnChart } : null}
      removal={entry && !original ? { conditions: screenUse.conditions, run: () => removeOpened(entry) } : null}
      removed={removed?.target === session.target && isUnwritten(panel) ? { name: removed.entry.name, restore: () => restoreEntry(removed.entry) } : null}
      source={panel.source}
      onSource={session.write}
      analysis={analysis}
      used={screenUse.used}
      screenUse={screenUse.notice}
      reveal={session.target.kind === "mine" ? session.target.reveal : undefined}
      params={shown && isCustom(shown) ? shown.params : panel.params}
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

const clearsSearch = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement && target.type === "search" && target.value !== "";

function useEscapeToClose(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || ownsChartKeyboard(event) || clearsSearch(event.target)) return;
      if (useSelectionStore.getState().dialog) return;
      event.preventDefault();
      useCodePanel.getState().close();
    };
    document.body.addEventListener("keydown", onKeyDown);
    return () => document.body.removeEventListener("keydown", onKeyDown);
  }, [open]);
}

export function CodePanel() {
  const target = useCodePanel((s) => s.target);
  const resume = useCodePanel((s) => s.resume);
  const status = useCustomIndicators((s) => s.status);
  const visitor = useIsVisitor();
  const [language, setLanguage] = useState<IndicatorLanguage | null>(null);
  const [languageFailed, setLanguageFailed] = useState(false);
  const [menu, setMenu] = useState<LoadState | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [opened, setOpened] = useState<{ target: CodeTarget; result: Opened; key: number } | null>(null);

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
    if (resume && !visitor && status === "ready") reopenAfterLogin();
  }, [resume, visitor, status]);

  const ready = status === "ready";
  useEffect(() => {
    if (!target || !language || !ready) return;
    const result = openFor(target, language);
    if ("refused" in result && result.refused === "gone") useCodePanel.getState().close();
    else setOpened((held) => (held?.target === target ? held : { target, result, key: (held?.key ?? 0) + 1 }));
  }, [target, language, ready]);

  const live = opened && opened.target === target ? opened : null;
  const session = live && "session" in live.result ? live.result.session : null;
  useChartDrop(session, language);
  useReopenRestored(removed, session);
  useEscapeToClose(target !== null);

  if (!target) return null;
  const body = () => {
    if (session && language) return <SessionEditor key={live!.key} session={session} language={language} menu={menu} onMenu={setMenu} removed={removed} onRemoved={setRemoved} />;
    const message = live
      ? `내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있습니다`
      : languageFailed || status === "error" ? "지표 코드 판을 불러오지 못했습니다" : null;
    return (
      <div className="code-sheet-state">
        <button type="button" className="icon-btn" aria-label="판 닫기" onClick={() => useCodePanel.getState().close()}><CloseIcon size={14} /></button>
        {message === null ? <Skeleton label="지표 코드 판 여는 중" /> : live ? <p role="alert">{message}</p> : <ErrorState message={message} retry={load} />}
      </div>
    );
  };

  return (
    <aside ref={holdCodeSheet} className="code-sheet" aria-label="지표 코드 판">
      {body()}
    </aside>
  );
}
