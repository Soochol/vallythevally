import { type RefObject, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { isCustom } from "../../chart/indicators/custom";
import { useMediaQuery } from "../../lib/media";
import { REOPEN_CODE_KEY, useCustomIndicatorPanel, type CustomCodeTarget } from "../../stores/customIndicatorPanel";
import { ensureCustomIndicators, MAX_CUSTOM_INDICATORS, useCustomIndicators } from "../../stores/customIndicators";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useIsVisitor } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { openLoginPrompt } from "../../stores/visitorGate";
import { CloseIcon } from "../../ui/icons";
import { SheetResizeHandle } from "../community/SheetResizeHandle";
import { clampSheetDragWidth, SHEET_PUSH_QUERY } from "../community/sheetLayout";
import { useAvailableSheetWidth } from "../community/useAvailableSheetWidth";
import { customConfigsOf } from "../indicator-dialog/customConfig";
import { toggleCustomIndicator } from "../indicator-command/customActions";
import { useIndicatorPreview } from "../indicator-command/preview";
import { ErrorState, Skeleton } from "../overlay/State";
import { SNIPPET_MIME } from "./dictionary/types";
import { dropOnChart } from "./drop";
import { IndicatorEditor } from "./IndicatorEditor";
import type { IndicatorLanguage } from "./indicatorLanguage";
import { loadIndicatorLanguage } from "./language";
import { plotLooks, shownPlace } from "./panelChart";
import { openPanelSession, type Opened, type PanelSession } from "./panelSession";
import { drawnLabels } from "./drawnLabels";
import { canUndo } from "./panelState";
import "../community/community.css";
import "./codePanel.css";

const WIDTH_KEY = "vally:code-panel-width";
const DEFAULT_WIDTH = 460;
const WIDTH_STEP = 40;

let current: { readonly target: CustomCodeTarget; readonly opened: Opened } | null = null;

function endCurrent(): void {
  const held = current;
  current = null;
  if (held && "session" in held.opened) held.opened.session.end();
}

useCustomIndicatorPanel.subscribe((state) => {
  if (current && state.target !== current.target) endCurrent();
});

function openFor(target: CustomCodeTarget, language: IndicatorLanguage): Opened {
  if (current?.target === target) return current.opened;
  endCurrent();
  const opened = openPanelSession(target, language.analyze, () => useCustomIndicatorPanel.getState().close());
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
  if (cell) useCustomIndicatorPanel.getState().openCode({ kind: "builtin", configId, cellId: cell.id, draft });
}

function reopenAfterLogin(): void {
  useCustomIndicatorPanel.setState({ resume: false });
  const marker = takeReopenMarker();
  if (marker?.kind === "builtin") return reopenBuiltin(marker);
  const entry = useCustomIndicators.getState().entries.find((held) => held.id === marker?.id);
  const charts = chartWindows(useLayoutStore.getState().layout);
  const drawing = charts.find((chart) => entry && customConfigsOf(chart.chartSettings, entry.id).length > 0);
  const cell = drawing ?? charts.find((chart) => chart.id === useSelectionStore.getState().activeCell) ?? charts[0];
  if (!marker || !entry || !cell) return;
  if (!drawing && marker.onChart) toggleCustomIndicator(cell.id, entry);
  useCustomIndicatorPanel.getState().openCode({ kind: "mine", indicatorId: entry.id, configId: null, cellId: cell.id });
}

function markerFor(session: PanelSession): ReopenMarker | null {
  const { stage, id, source, compiled } = session.snapshot().panel;
  if (stage !== "original") return { kind: "mine", id, onChart: session.line() !== null };
  const { target } = session;
  return target.kind === "builtin" && source !== compiled.source ? { kind: "builtin", configId: target.configId, cellId: target.cellId, draft: source } : null;
}

function rememberForLogin(session: PanelSession): void {
  session.login();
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
    const chart = `[data-cell="${CSS.escape(session.target.cellId)}"]`;
    const aimed = (event: DragEvent) => event.dataTransfer?.types.includes(SNIPPET_MIME) === true && event.target instanceof Element && event.target.closest(chart) !== null;
    const over = (event: DragEvent) => {
      if (!aimed(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
    };
    const drop = (event: DragEvent) => {
      if (!aimed(event)) return;
      event.preventDefault();
      const plan = dropOnChart(session.snapshot().panel.source, event.dataTransfer!, language.accepts);
      if (!plan) return;
      const analysis = language.analyze(plan.source);
      session.edit({ type: "source", source: plan.source, labels: analysis.ok ? drawnLabels(analysis.indicator) : null });
    };
    document.addEventListener("dragover", over);
    document.addEventListener("drop", drop);
    return () => {
      document.removeEventListener("dragover", over);
      document.removeEventListener("drop", drop);
    };
  }, [session, language]);
}

function SessionEditor({ session, language }: { session: PanelSession; language: IndicatorLanguage }) {
  const { panel, save } = useSyncExternalStore(session.subscribe, session.snapshot);
  const { cellId } = session.target;
  useLayoutStore((s) => chartWindows(s.layout).find((chart) => chart.id === cellId)?.chartSettings);
  const preview = useIndicatorPreview((s) => (s.current?.cellId === cellId ? s.current.preview : null));
  const visitor = useIsVisitor();
  const analysis = useMemo(() => language.analyze(panel.source), [language, panel.source]);
  const compiled = useMemo(() => language.analyze(panel.compiled.source), [language, panel.compiled.source]);
  const line = session.line();
  const shown = line && preview?.id === line.id ? preview.spec : line?.spec;

  return (
    <IndicatorEditor
      title={panel.name}
      onRename={(name) => session.edit({ type: "name", name })}
      source={panel.source}
      onSource={(source) => {
        const read = language.analyze(source);
        session.edit({ type: "source", source, labels: read.ok ? drawnLabels(read.indicator) : null });
      }}
      notice={panel.stage === "original" ? session.notice : null}
      analysis={analysis}
      params={shown && isCustom(shown) ? shown.params : panel.params}
      onParam={(key, value, phase) => (phase === "preview" ? session.previewParam(key, value) : session.edit({ type: "param", key, value }))}
      plots={compiled.ok ? plotLooks(compiled.indicator, panel.look, line) : []}
      onPlotLook={(label, patch) => session.edit({ type: "look", label, patch })}
      place={shownPlace(panel.look, line)}
      onPlace={(place) => session.edit({ type: "place", place })}
      canUndo={canUndo(panel)}
      onUndo={session.undo}
      save={visitor ? { kind: "login", onSave: () => rememberForLogin(session) } : { kind: "auto", state: panel.stage === "original" || panel.stage === "fresh" || panel.source !== panel.compiled.source ? null : save }}
      onClose={() => useCustomIndicatorPanel.getState().close()}
    />
  );
}

function storedWidth(): number {
  try {
    const stored = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function useCodePanelWidth(containerRef: RefObject<HTMLElement | null>) {
  const availableWidth = useAvailableSheetWidth({ containerRef });
  const [width, setWidth] = useState(storedWidth);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const resolved = clampSheetDragWidth(width, availableWidth);
  const keep = (next: number) => {
    const clamped = clampSheetDragWidth(next, availableWidth);
    setWidth(clamped);
    try {
      localStorage.setItem(WIDTH_KEY, String(clamped));
    } catch (error) {
      console.warn("코드 판 폭을 저장하지 못했습니다", error);
    }
  };
  return {
    shown: dragWidth ?? resolved,
    handle: {
      width: resolved,
      shownWidth: dragWidth ?? resolved,
      maxWidth: clampSheetDragWidth(Number.MAX_SAFE_INTEGER, availableWidth),
      availableWidth,
      onDrag: setDragWidth,
      onRelease: keep,
      onStep: (direction: "wider" | "narrower") => keep(resolved + (direction === "wider" ? WIDTH_STEP : -WIDTH_STEP)),
      onReset: () => keep(DEFAULT_WIDTH),
    },
  };
}

export function CodePanel({ containerRef }: { containerRef: RefObject<HTMLElement | null> }) {
  const target = useCustomIndicatorPanel((s) => s.target);
  const resume = useCustomIndicatorPanel((s) => s.resume);
  const status = useCustomIndicators((s) => s.status);
  const visitor = useIsVisitor();
  const push = useMediaQuery(SHEET_PUSH_QUERY);
  const { shown, handle } = useCodePanelWidth(containerRef);
  const [language, setLanguage] = useState<IndicatorLanguage | null>(null);
  const [languageFailed, setLanguageFailed] = useState(false);
  const [opened, setOpened] = useState<{ target: CustomCodeTarget; result: Opened; key: number } | null>(null);

  const load = () => {
    setLanguageFailed(false);
    void ensureCustomIndicators();
    loadIndicatorLanguage().then(setLanguage, () => setLanguageFailed(true));
  };
  useEffect(load, []);

  useEffect(() => {
    if (resume && !visitor && status === "ready") reopenAfterLogin();
  }, [resume, visitor, status]);

  const ready = status === "ready";
  useEffect(() => {
    if (!target || !language || !ready) return;
    const result = openFor(target, language);
    if ("refused" in result && result.refused === "gone") useCustomIndicatorPanel.getState().close();
    else setOpened((held) => (held?.target === target ? held : { target, result, key: (held?.key ?? 0) + 1 }));
  }, [target, language, ready]);

  const live = opened && opened.target === target ? opened : null;
  const session = live && "session" in live.result ? live.result.session : null;
  useChartDrop(session, language);

  if (!target) return null;
  const body = () => {
    if (session && language) return <SessionEditor key={live!.key} session={session} language={language} />;
    const message = live
      ? `내 지표는 ${MAX_CUSTOM_INDICATORS}개까지 저장할 수 있습니다`
      : languageFailed || status === "error" ? "지표 코드 판을 불러오지 못했습니다" : null;
    return (
      <div className="code-sheet-state">
        <button type="button" className="icon-btn" aria-label="판 닫기" onClick={() => useCustomIndicatorPanel.getState().close()}><CloseIcon size={14} /></button>
        {message === null ? <Skeleton label="지표 코드 판 여는 중" /> : live ? <p role="alert">{message}</p> : <ErrorState message={message} retry={load} />}
      </div>
    );
  };

  return (
    <aside className="comm-sheet code-sheet phone:hidden" style={{ width: shown }} aria-label="지표 코드 판" data-sheet-mode={push ? "push" : "overlay"}>
      <SheetResizeHandle {...handle} />
      <div className="comm-panel-inner">{body()}</div>
    </aside>
  );
}
