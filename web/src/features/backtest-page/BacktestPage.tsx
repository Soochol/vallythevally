import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import { PageFrame } from "../pages/PageFrame";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { EmptyState, Skeleton } from "../overlay/State";
import { locate, periodIn, setParamValue, type Located } from "./codeText";
import type { EditPace } from "../code-editor/editPace";
import { useLanguageService } from "../code-editor/languageService";
import { SAME_TYPING_MS } from "../custom-indicator/panelState";
import { ALL, curvesOf, focusFits, monthOf, type Focus } from "./curves";
import { EquityChart } from "./EquityChart";
import { MonthlyHeatmap } from "./MonthlyHeatmap";
import { readDraft, writeDraft } from "./draft";
import type { StrategyOrigin } from "../../api/generated/StrategyOrigin";
import { sellsOnlyAfter, sameBuyPart, withBuyPart } from "./fromScreen/buyPart";
import { takeIncomingStrategy, useIncomingStrategy } from "./fromScreen/incoming";
import { OriginLine } from "./fromScreen/OriginLine";
import { leftOutText, sameDoc, type StrategyDoc } from "./fromScreen/origin";
import { useOriginStatus } from "./fromScreen/useOriginStatus";
import { SpeechPanel, type SpeechRequest } from "./SpeechPanel";
import { SweepPanel } from "./SweepPanel";
import { TimingPanel } from "./TimingPanel";
import { ReachSection } from "./ReachSection";
import { useTiming } from "./useTiming";
import { canFillAtClose, fillTimesOf, retimed, takeProfitsOf, withTakeProfit } from "./report/fillTimes";
import { barUnitOf } from "./report/ruleSentence";
import { nameOf, newId, readOpened, setName, type Opened } from "./drawer";
import type { SpeechMode } from "./offline";
import { fetchBacktestCandidates, fetchBacktestVerdict, runBacktest } from "../../api/backtest";
import { failureText } from "./failureText";
import { RunDiffPanel, RunHistoryRail, type RunCompareTarget } from "./RunDiff";
import { buildRun, codeFingerprint, extractRunParams, generationChanged, getRunStore, nextSeq, type ExperimentRun } from "./runs";
import type { CandidatesState } from "./VerdictPanel";
import { judgeVerdict, type ServerVerdictState, type TerrainSummary } from "./verdict";
import { useBacktestRun } from "./useBacktestRun";
import { MinutePanel } from "./minute/MinutePanel";
import { kstToday, parseCodes, planMinute, readMinuteCodes, writeMinuteCodes } from "./minute/limits";
import { useMinuteRun } from "./minute/useMinuteRun";
import { MetricsDialog } from "./Workbench";
import { readAutoRun, windowReturns, writeAutoRun } from "./workbench";
import { isTypingTarget } from "../../lib/typingTarget";
import { useSelectionStore } from "../../stores/selection";
import { useStrategyCode } from "../../lib/strategyCodeHost";
import { keyAction, keysBlocked } from "./keys";
import { PhoneBacktestScreen } from "./PhoneBacktestView";
import { CandidatesColumn } from "./report/CandidatesColumn";
import { EditorPane } from "./report/EditorPane";
import { Hero } from "./report/Hero";
import { MineDialog } from "./report/MineDialog";
import { NewStrategyDialog } from "./report/NewStrategyDialog";
import { plainMessage } from "../code-editor/plainMessage";
import { RuleSentenceView } from "./report/RuleSentence";
import { useTuningBasis } from "./report/tuningBasis";
import { RunBar } from "./report/RunBar";
import { TopBar } from "./report/TopBar";
import { TradeSection } from "./report/TradeSection";
import { TrustSection } from "./report/TrustSection";
import { useStrategies } from "./report/useStrategies";
import { hasNoTrades } from "./report/headline";
import { useLasting } from "../code-editor/useLasting";
import "./backtestPage.css";

const HISTORY = 100;
const STALE_MARK_DELAY_MS = 1500;
const IMPORTED_HOLD_BARS = 20;

type PickKind = SpeechMode | "open";

interface Earlier {
  doc: StrategyDoc;
  reopen?: Opened | null;
  typedAt?: number;
}

export function BacktestPage() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [doc, setDoc] = useState(readDraft);
  const { source, origin } = doc;
  const setSource = (next: string) => setDoc((now) => ({ ...now, source: next }));
  const [history, setHistory] = useState<Earlier[]>([]);
  const [undone, setUndone] = useState<Earlier[]>([]);
  const remember = (entry: Earlier) => {
    setHistory((h) => [...h, entry].slice(-HISTORY));
    setUndone([]);
  };
  const change = (next: StrategyDoc, leaving: Omit<Earlier, "doc">) => {
    if (sameDoc(next, doc)) return;
    forgetTuning();
    remember({ doc, ...leaving });
    setDoc(next);
  };
  const replace = (next: string) => change({ ...doc, source: next }, {});
  const record = (next: string) => {
    if (next !== source) remember({ doc });
  };
  const write = (next: string, pace: EditPace) => {
    const now = performance.now();
    const last = history.at(-1);
    if (pace === "typing" && last?.typedAt !== undefined && now - last.typedAt < SAME_TYPING_MS) setHistory((h) => [...h.slice(0, -1), { ...last, typedAt: now }]);
    else remember(pace === "typing" ? { doc, typedAt: now } : { doc });
    forgetTuning();
    setSource(next);
  };
  const switchStrategy = (next: StrategyDoc) => change(next, { reopen: readOpened() });
  const startNew = (next: StrategyDoc) => {
    if (sameDoc(next, doc)) return;
    switchStrategy(next);
    strategies.reopen(null);
  };
  const pick = (next: string, kind: PickKind, from?: StrategyOrigin) => (kind === "new" ? startNew({ source: next }) : kind === "open" ? switchStrategy({ source: next, origin: from }) : replace(next));
  const undo = () => {
    const at = history.findLastIndex((entry) => !sameDoc(entry.doc, doc) || entry.reopen !== undefined);
    const previous = history[at];
    if (previous === undefined) return;
    setHistory((h) => h.slice(0, at));
    setUndone((u) => [...u, { doc, ...(previous.reopen === undefined ? {} : { reopen: readOpened() }) }]);
    forgetTuning();
    setDoc(previous.doc);
    if (previous.reopen !== undefined) strategies.reopen(previous.reopen);
  };
  const redo = () => {
    const next = undone.at(-1);
    if (next === undefined) return;
    setUndone((u) => u.slice(0, -1));
    setHistory((h) => [...h, { doc, ...(next.reopen === undefined ? {} : { reopen: readOpened() }) }].slice(-HISTORY));
    forgetTuning();
    setDoc(next.doc);
    if (next.reopen !== undefined) strategies.reopen(next.reopen);
  };
  const language = useLanguageService();
  const service = language.value;
  const analysis = useMemo(() => service?.analyze(source) ?? null, [service, source]);
  const strategyInfo = analysis?.ok ? analysis.strategy : null;
  const minute = strategyInfo?.minute ?? false;
  const [auto, setAuto] = useState(readAutoRun);
  useEffect(() => writeAutoRun(auto), [auto]);
  const server = useBacktestRun(source, !minute, auto);
  const [codesText, setCodesText] = useState(readMinuteCodes);
  useEffect(() => writeMinuteCodes(codesText), [codesText]);
  const plan = useMemo(() => (minute && strategyInfo ? planMinute(strategyInfo.period, parseCodes(codesText), strategyInfo.start, strategyInfo.end, kstToday(Date.now())) : null), [minute, strategyInfo, codesText]);
  const minuteRun = useMinuteRun(source, plan);
  const minuteLocated = useMemo(() => (minute && analysis?.ok ? locate(source, analysis.source) : null), [minute, analysis, source]);
  const run = minute
    ? { phase: minuteRun.phase, result: minuteRun.result, cached: false, diagnostics: minuteRun.diagnostics, located: minuteLocated, resultSource: minuteRun.resultSource, failure: minuteRun.failure, resultLocated: null, adopt: (_: Located) => undefined }
    : server;
  useEffect(() => writeDraft(doc), [doc]);
  const [formatTick, setFormatTick] = useState(0);
  const current = run.located !== null && run.located.source === source;
  const [kpiBase, setKpiBase] = useState<BacktestMetrics | null>(null);
  const basis = useTuningBasis();
  const forgetTuning = () => {
    setKpiBase(null);
    basis.forget();
  };
  const edit = (next: Located) => {
    record(next.source);
    forgetTuning();
    run.adopt(next);
    setSource(next.source);
  };
  const tune = (next: Located, merge = false) => {
    if (!merge) record(next.source);
    const settled = run.result !== null && run.resultSource === source && run.located?.source === source;
    if (!kpiBase && settled) setKpiBase(run.result!.metrics);
    basis.tuned(spelled);
    run.adopt(next);
    setSource(next.source);
  };
  const restructure = (next: Located) => {
    tune(next);
    basis.restructured(next);
  };
  const diagnostics = analysis ? analysis.diagnostics : run.phase === "invalid" ? run.diagnostics : [];
  const written = useMemo(() => (analysis?.ok ? locate(source, analysis.source) : null), [analysis, source]);
  const spelled = current ? run.located : written;
  const outdated = run.result !== null && run.resultSource !== source;
  const coming = minute
    ? minuteRun.fresh && minuteRun.phase !== "failed" && minuteRun.phase !== "invalid"
    : server.pending && !server.cancelled && (auto || server.phase === "running");
  const arriving = outdated && diagnostics.length === 0 && coming;
  const overdue = useLasting(arriving, STALE_MARK_DELAY_MS);
  const stale = outdated && (!arriving || overdue);
  const runStore = useMemo(() => getRunStore(), []);
  const [compareSession] = useState(newId);
  const [runs, setRuns] = useState<ExperimentRun[]>([]);
  const [compareTarget, setCompareTarget] = useState<RunCompareTarget | null>(null);
  const [compareBusy, setCompareBusy] = useState(false);
  const [openedRun, setOpenedRun] = useState<{ source: string; generation: number; seq: number } | null>(null);
  const compareAbort = useRef<AbortController | null>(null);
  const [focus, setFocus] = useState<Focus>(ALL);
  const [drawerRunning, setDrawerRunning] = useState(false);
  const pinnable = run.result !== null && run.resultSource === source && !drawerRunning;
  const activeName = nameOf(source);
  const currentFingerprint = useMemo(() => codeFingerprint(source), [source]);
  const [sweepTerrain, setSweepTerrain] = useState<{ source: string; summary: TerrainSummary } | null>(null);
  const terrain = sweepTerrain?.source === run.resultSource ? sweepTerrain.summary : null;
  const result = run.result;
  const [verdictSession] = useState(newId);
  const [candidatesSession] = useState(newId);
  const verdictSource = !minute && run.result !== null ? run.resultSource : null;
  const verdictGeneration = !minute && run.result !== null ? run.result.generation : null;
  const [verdictFetch, setVerdictFetch] = useState<{ source: string; generation: number; state: ServerVerdictState } | null>(null);
  useEffect(() => {
    if (verdictSource === null || verdictGeneration === null) return;
    const controller = new AbortController();
    fetchBacktestVerdict({ source: verdictSource, params: [], session: verdictSession }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setVerdictFetch({ source: verdictSource, generation: verdictGeneration, state: { status: "ready", data } });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = failureText(error, "판정을 계산하지 못했습니다");
        setVerdictFetch({ source: verdictSource, generation: verdictGeneration, state: { status: "error", message } });
      });
    return () => controller.abort();
  }, [verdictSource, verdictGeneration, verdictSession]);
  const serverVerdict: ServerVerdictState | null = useMemo(() => {
    if (verdictSource === null || verdictGeneration === null) return null;
    if (verdictFetch && verdictFetch.source === verdictSource && verdictFetch.generation === verdictGeneration) return verdictFetch.state;
    return { status: "loading" };
  }, [verdictSource, verdictGeneration, verdictFetch]);
  const timing = useTiming(desktop ? verdictSource : null, verdictGeneration);
  const [candidatesFetch, setCandidatesFetch] = useState<{ source: string; generation: number; state: CandidatesState } | null>(null);
  const candidatesAbort = useRef<AbortController | null>(null);
  useEffect(() => () => candidatesAbort.current?.abort(), []);
  const candidatesState: CandidatesState = useMemo(() => {
    if (verdictGeneration === null || !candidatesFetch) return { status: "idle" };
    if (candidatesFetch.source !== source || candidatesFetch.generation !== verdictGeneration) return { status: "idle" };
    return candidatesFetch.state;
  }, [verdictGeneration, candidatesFetch, source]);
  const loadCandidates = () => {
    if (verdictGeneration === null || !current) return;
    candidatesAbort.current?.abort();
    const controller = new AbortController();
    candidatesAbort.current = controller;
    const targetSource = source;
    const generation = verdictGeneration;
    setCandidatesFetch({ source: targetSource, generation, state: { status: "loading" } });
    fetchBacktestCandidates({ source: targetSource, params: [], session: candidatesSession }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setCandidatesFetch({ source: targetSource, generation, state: { status: "ready", data } });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = failureText(error, "최근 진입 후보를 불러오지 못했습니다");
        setCandidatesFetch({ source: targetSource, generation, state: { status: "error", message } });
      });
  };
  const closeCandidates = () => {
    candidatesAbort.current?.abort();
    setCandidatesFetch(null);
  };
  const verdictReport = useMemo(() => (result ? judgeVerdict(result, serverVerdict, terrain) : null), [result, serverVerdict, terrain]);
  useEffect(() => {
    let alive = true;
    runStore.list(activeName).then(
      (listed) => alive && setRuns(listed),
      () => alive && setRuns([]),
    );
    return () => {
      alive = false;
    };
  }, [runStore, activeName]);
  useEffect(() => () => compareAbort.current?.abort(), []);
  const strategyCode = useStrategyCode();
  const codeOpen = strategyCode.shown;
  const editorMemory = useRef<unknown>(null);
  const toggleCode = () => (codeOpen ? strategyCode.close() : strategyCode.open());
  const shell = useRef<HTMLDivElement>(null);
  const [dialog, setDialog] = useState<"new" | "mine" | "metrics" | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [speech, setSpeech] = useState<SpeechRequest | null>(null);
  const tradeStepper = useRef<((by: 1 | -1) => void) | null>(null);
  const openHotkeySheet = useSelectionStore((s) => s.openHotkeySheet);
  const strategies = useStrategies(doc, run.resultSource === source ? run.result : null, switchStrategy, desktop);
  const incoming = useIncomingStrategy((s) => s.strategy);
  useEffect(() => {
    const imported = takeIncomingStrategy();
    if (!imported) return;
    startNew(imported);
    server.runNow();
  }, [incoming]);
  const originStatus = useOriginStatus(desktop ? origin : undefined);
  const buyChanged = useMemo(() => origin !== undefined && !sameBuyPart(source, origin.source), [source, origin]);
  const [swapRefusal, setSwapRefusal] = useState<{ source: string; reasons: string[] } | null>(null);
  const refuseSwap = (reasons: string[]) => setSwapRefusal({ source, reasons });
  const swapBuyPart = (donor: string, next: StrategyOrigin) => {
    const swapped = withBuyPart(source, donor);
    if (!swapped.ok) return refuseSwap([swapped.reason]);
    const read = service?.analyze(swapped.source);
    if (!read?.ok) return refuseSwap(["바꾼 코드를 읽을 수 없어 적용하지 않았습니다. 코드에 고칠 곳이 있는지 확인해 주세요"]);
    setSwapRefusal(null);
    change({ source: swapped.source, origin: next }, {});
  };
  const reimport = () => {
    if (originStatus.kind !== "changed" || !origin) return;
    const { reply, screen } = originStatus;
    if (reply.kind === "nothing") return refuseSwap(reply.leftOut.length > 0 ? reply.leftOut.map(leftOutText) : ["옮길 수 있는 조건이 없습니다"]);
    swapBuyPart(reply.source, { screenId: screen.id, name: screen.name, fingerprint: reply.fingerprint, source: reply.source, leftOut: reply.leftOut });
  };
  const curveStore = useRef(new Map<string, number[]>());
  useEffect(() => {
    if (run.result && run.resultSource !== null) curveStore.current.set(nameOf(run.resultSource), run.result.equity.map((point) => point.equity));
  }, [run.result, run.resultSource]);
  const pin = () => {
    if (!pinnable || !run.result) return;
    setCompareTarget({
      name: activeName,
      source,
      params: extractRunParams(current ? run.located : null, run.result),
      result: run.result,
    });
  };
  const recordCurrent = () => {
    if (!pinnable || !run.result) return;
    const entry = buildRun({
      id: newId(),
      seq: nextSeq(runs),
      strategyKey: activeName,
      source,
      origin,
      located: current ? run.located : null,
      result: run.result,
      verdict: verdictReport?.light ?? "ok",
    });
    void runStore.save(entry).then(setRuns);
  };
  const selectCompareRun = async (item: ExperimentRun) => {
    compareAbort.current?.abort();
    const label = `#${item.seq} ${item.memo || item.name}`;
    if (item.source === source && run.result && run.resultSource === source) {
      setCompareTarget({ name: label, source: item.source, params: item.params, result: run.result, runId: item.id, seq: item.seq });
      return;
    }
    const controller = new AbortController();
    compareAbort.current = controller;
    setCompareBusy(true);
    try {
      const response = await runBacktest({ source: item.source, params: [], session: compareSession }, controller.signal);
      if (controller.signal.aborted || response.kind !== "done") return;
      setCompareTarget({ name: label, source: item.source, params: item.params, result: response.result, runId: item.id, seq: item.seq });
    } catch {
      return;
    } finally {
      if (compareAbort.current === controller) setCompareBusy(false);
    }
  };
  const toggleCompare = () => {
    if (compareTarget) {
      setCompareTarget(null);
      return;
    }
    const candidate = runs.find((r) => r.fingerprint !== currentFingerprint) ?? runs[0];
    if (candidate) void selectCompareRun(candidate);
  };
  const openRun = (item: ExperimentRun) => {
    setOpenedRun({ source: item.source, generation: item.generation, seq: item.seq });
    change({ source: item.source, origin: item.origin }, {});
  };
  const updateRunMemo = (id: string, memo: string) => {
    void runStore.updateMemo(id, memo).then(() => {
      setRuns((prev) => prev.map((r) => (r.id === id ? { ...r, memo } : r)));
      setCompareTarget((prev) => {
        if (!prev || prev.runId !== id) return prev;
        const found = runs.find((r) => r.id === id);
        if (!found) return prev;
        return { ...prev, name: `#${found.seq} ${memo || found.name}` };
      });
    });
  };
  const removeRun = (id: string) => {
    void runStore.remove(id).then(() => {
      setRuns((prev) => prev.filter((r) => r.id !== id));
      setCompareTarget((prev) => (prev?.runId === id ? null : prev));
    });
  };
  const format = () => {
    setFormatTick((n) => n + 1);
    const formatted = service?.format(source);
    if (!formatted?.ok || formatted.text === source) return;
    replace(formatted.text);
  };
  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    onKey.current = (event) => {
      if (keysBlocked(event)) return;
      const action = keyAction(event, isTypingTarget(event.target));
      if (!action) return;
      if (action.kind === "trade" && !tradeStepper.current) return;
      event.preventDefault();
      switch (action.kind) {
        case "run":
          return minute ? undefined : server.runNow();
        case "code":
          return toggleCode();
        case "speak":
          return requestAnimationFrame(() => shell.current?.querySelector<HTMLElement>(".bt-speech-input")?.focus());
        case "format":
          return format();
        case "pin":
          return pin();
        case "save":
          return void strategies.save();
        case "trade":
          return tradeStepper.current?.(action.by);
        case "keys":
          return openHotkeySheet("strategy");
      }
    };
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, []);
  const windows = useMemo(() => (result ? windowReturns(result) : []), [result]);
  const curves = useMemo(() => (result ? curvesOf(result, compareTarget) : null), [result, compareTarget]);
  const analyze = useMemo(() => (service ? (text: string) => service.analyze(text) : null), [service]);
  const currentParams = useMemo(() => (result ? extractRunParams(current ? run.located : null, result) : []), [result, current, run.located]);
  const generationNotice = openedRun && source === openedRun.source && result && run.resultSource === openedRun.source && generationChanged(openedRun, result) ? "자료가 바뀌어 다시 계산했습니다" : null;
  const [fittedFor, setFittedFor] = useState({ result, compareTarget });
  if (fittedFor.result !== result || fittedFor.compareTarget !== compareTarget) {
    setFittedFor({ result, compareTarget });
    if (result && curves && !focusFits(focus, curves.dates, result.monthly)) setFocus(ALL);
  }
  if (!desktop) {
    return (
      <PhoneBacktestScreen
        activeName={activeName}
        source={source}
        analysis={analysis}
        run={run}
        serverPending={server.pending}
        result={result}
        stale={stale}
        diagnostics={diagnostics}
        verdictReport={verdictReport}
        windows={windows}
        runs={runs}
        minute={minute}
        pinnable={pinnable}
        canUndo={history.length > 0}
        candidatesState={candidatesState}
        origin={origin}
        onPickSource={pick}
        onUndo={undo}
        onEdit={edit}
        onTune={tune}
        onRunNow={server.runNow}
        onLoadMinute={minuteRun.load}
        onRecordRun={recordCurrent}
        onOpenRun={openRun}
        onLoadCandidates={loadCandidates}
        onCloseCandidates={closeCandidates}
      />
    );
  }
  const firstProblem = diagnostics[0];
  const pinned = compareTarget !== null;
  const hasTrades = result !== null && result.tradeCount > 0;
  const times = analysis?.ok ? fillTimesOf(analysis.summary) : null;
  const barUnit = barUnitOf(spelled ? (periodIn(spelled) ?? "1D") : "1D", minute);
  const timingShown = times?.hold != null && canFillAtClose(source, minute) && !(timing?.status === "ready" && timing.data?.cells.length === 0);
  const sweepShown = !minute && run.located !== null && run.located.params.length > 0;
  const applyCode = (next: Located | null) => next && edit(next);
  return (
    <PageFrame title="백테스트" titleDisplay="sr-only" fullWidth drop>
      <div className="bt-shell" ref={shell}>
        <div className="bt-report">
          <TopBar
            name={activeName}
            state={strategies.state}
            busy={strategies.busy}
            count={strategies.list?.length ?? null}
            canUndo={history.length > 0}
            codeOpen={codeOpen}
            onRename={(name) => replace(setName(source, name))}
            onNew={() => setDialog("new")}
            onMine={() => setDialog("mine")}
            onSave={() => void strategies.save()}
            onUndo={undo}
            onToggleCode={toggleCode}
          />
          {strategies.note && (
            <p className={strategies.note.tone === "ok" ? "bt-muted bt-note" : "bt-banner bt-banner-danger"} role={strategies.note.tone === "ok" ? "status" : "alert"}>
              {strategies.note.text}
            </p>
          )}
          <RunBar
            run={minute ? { phase: run.phase, result: run.result, cached: false, pending: false, cancelled: false, startedAt: null } : server}
            failure={minute || !server.pending ? run.failure : null}
            auto={auto}
            minute={minute}
            located={run.located}
            current={current}
            onEdit={edit}
            onAuto={(next) => {
              setAuto(next);
              if (next && server.pending && server.phase !== "running") server.runNow();
            }}
            onRun={server.runNow}
            onCancel={server.cancel}
            onKeys={() => openHotkeySheet("strategy")}
          />
          <div className="bt-results" role="region" aria-label="백테스트 결과" data-stale={stale ? "" : undefined}>
            {firstProblem && (
              <div className="bt-banner bt-banner-warning bt-problem" role="note">
                <span>
                  코드에 고칠 곳이 있습니다. {firstProblem.line}번째 줄: {plainMessage(firstProblem.message)}
                  {stale ? " 아래는 고치기 전 결과입니다." : ""}
                </span>
                {!codeOpen && (
                  <button type="button" className="btn btn-sm" onClick={() => strategyCode.open({ line: firstProblem.line, col: firstProblem.col })}>
                    고치러 가기
                  </button>
                )}
              </div>
            )}
            {generationNotice && (
              <p className="bt-banner bt-banner-info" role="status">
                {generationNotice}
              </p>
            )}
            <div className="bt-hero">
              <RuleSentenceView
                analysis={analysis}
                located={origin || run.located ? (spelled ?? run.located) : null}
                startedFrom={basis.located}
                current={spelled !== null}
                waiting={arriving && !current}
                analyze={analyze}
                onTune={tune}
                onRestructure={restructure}
                columns={result?.columns ?? null}
                imported={
                  origin && {
                    leftOut: origin.leftOut,
                    source: (
                      <OriginLine
                        origin={origin}
                        status={originStatus}
                        buyChanged={buyChanged}
                        disabled={!service}
                        refusal={swapRefusal?.source === source ? swapRefusal.reasons : []}
                        onRestore={() => swapBuyPart(origin.source, origin)}
                        onReimport={reimport}
                      />
                    ),
                    sell: strategyInfo?.period === "1D" && sellsOnlyAfter(source, IMPORTED_HOLD_BARS) && <p className="bt-sell-note">조건식에는 파는 때가 없어 {IMPORTED_HOLD_BARS}일 뒤에 파는 것으로 새로 넣었습니다</p>,
                  }
                }
                stale={stale}
                onOpenCode={(at) => strategyCode.open(at)}
                outcome={
                  result ? (
                    <Hero result={result} base={kpiBase} stale={stale} onAllMetrics={() => setDialog("metrics")} />
                  ) : run.phase === "running" ? (
                    <Skeleton label="백테스트를 계산하는 중" shape="chart" />
                  ) : (
                    <EmptyState title={minute ? "분봉을 받으면 결과가 나옵니다" : "아직 결과가 없습니다"}>{minute ? "아래에서 종목을 정하고 분봉을 받으세요." : "코드를 고치면 바로 다시 계산합니다."}</EmptyState>
                  )
                }
              />
              <SpeechPanel variant="report" source={source} request={speech} onApply={pick} onFocusCode={() => strategyCode.open("keep")} />
              {plan && (
                <MinutePanel
                  plan={plan}
                  codesText={codesText}
                  onCodes={setCodesText}
                  loading={minuteRun.loading}
                  progress={minuteRun.progress}
                  fresh={minuteRun.fresh}
                  onLoad={minuteRun.load}
                  onCancel={minuteRun.cancel}
                />
              )}
            </div>
            {result && curves && (
              <div className="bt-curve-split" data-map={sweepShown || timingShown ? "" : undefined} data-stale={stale ? "" : undefined}>
                <div className="bt-curve">
                  <EquityChart curves={curves} focus={focus} onFocus={setFocus} report={{ holdout: verdictReport?.segment?.splitDate ?? null, traded: hasTrades }} />
                  <div className="bt-curve-tools">
                    <button type="button" className="btn btn-sm" disabled={!pinned && !pinnable} onClick={() => (pinned ? setCompareTarget(null) : pin())}>
                      {pinned ? "겹친 곡선 풀기" : "지금 곡선 남겨 두기"}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" aria-expanded={historyOpen} onClick={() => setHistoryOpen((open) => !open)}>
                      실험 기록 {runs.length}개
                    </button>
                  </div>
                  {compareTarget && <RunDiffPanel target={compareTarget} result={result} currentSource={source} currentParams={currentParams} onClose={() => setCompareTarget(null)} />}
                  {historyOpen && (
                    <RunHistoryRail
                      runs={runs}
                      currentFingerprint={currentFingerprint}
                      canRecord={pinnable}
                      comparing={compareTarget !== null}
                      comparedRunId={compareTarget?.runId ?? null}
                      compareBusy={compareBusy}
                      onRecord={recordCurrent}
                      onToggleCompare={toggleCompare}
                      onSelectCompare={(item) => void selectCompareRun(item)}
                      onOpen={openRun}
                      onMemo={updateRunMemo}
                      onRemove={removeRun}
                    />
                  )}
                </div>
                {(sweepShown || timingShown) && (
                  <div className="bt-curve-side">
                    {timingShown && times && timing && (
                      <TimingPanel
                        times={times}
                        bar={barUnit}
                        timing={timing}
                        disabled={!current || outdated || !spelled || !service}
                        onPick={(cell) => spelled && service && applyCode(retimed(spelled, { buyAt: cell.buyAt, hold: { bars: cell.bars, at: cell.sellAt } }, (text) => service.analyze(text)))}
                      />
                    )}
                    {sweepShown && run.located && (
                      <SweepPanel
                        source={source}
                        written={spelled}
                        params={(spelled ?? run.located).params}
                        neighbors={hasTrades ? (verdictReport?.neighbors ?? null) : null}
                        neighborParams={(run.resultLocated ?? run.located).params}
                        outdated={outdated}
                        checking={!serverVerdict || serverVerdict.status === "loading"}
                        onTerrain={(summary) => setSweepTerrain(summary ? { source, summary } : null)}
                        onApply={(x, y) => {
                          if (!spelled) return;
                          const moved = setParamValue(spelled, x.id, x.value);
                          edit(y ? setParamValue(moved, y.id, y.value) : moved);
                        }}
                      />
                    )}
                  </div>
                )}
              </div>
            )}
            {result && !minute && times && timing && (
              <ReachSection
                buyAt={times.buyAt}
                bar={barUnit}
                timing={timing}
                reportsFailure={!timingShown}
                takeProfit={takeProfitsOf(source, analysis?.ok ? analysis.summary : [])}
                disabled={!current || !spelled || !service}
                onPick={(pct) => spelled && service && applyCode(withTakeProfit(spelled, pct, (text) => service.analyze(text)))}
              />
            )}
            {result && verdictReport && hasTrades && <TrustSection result={result} report={verdictReport} server={serverVerdict} windows={windows} />}
            {result && <TradeSection result={result} minute={minute} source={run.resultSource} month={monthOf(focus)} onClearMonth={() => setFocus(ALL)} stepper={tradeStepper} />}
            {result && curves && (
              <div className="bt-tail page-section">
                {hasTrades && <MonthlyHeatmap months={result.monthly} dates={curves.dates} focus={focus} onFocus={setFocus} />}
                <CandidatesColumn minute={minute} current={current} candidates={candidatesState} onLoad={loadCandidates} onClose={closeCandidates} />
              </div>
            )}
          </div>
        </div>
      </div>
      {codeOpen && strategyCode.sheet && createPortal(
        <EditorPane
          source={source}
          diagnostics={diagnostics}
          analysis={analysis}
          language={language}
          formatTick={formatTick}
          memory={editorMemory}
          request={strategyCode.request}
          onClose={strategyCode.close}
          canUndo={history.length > 0}
          onUndo={undo}
          onRedo={redo}
          onChange={write}
          onFormat={format}
        />,
        strategyCode.sheet,
      )}
      {dialog === "new" && (
        <NewStrategyDialog
          analyze={analyze}
          onPick={(picked) => {
            startNew({ source: picked });
            setDialog(null);
          }}
          onSay={(sentence) => {
            setSpeech((last) => ({ id: (last?.id ?? 0) + 1, sentence, mode: "new" }));
            setDialog(null);
          }}
          onWriteCode={(picked) => {
            startNew({ source: picked });
            setDialog(null);
            strategyCode.open();
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "mine" && (
        <MineDialog
          strategies={strategies}
          curveOf={(name) => curveStore.current.get(name) ?? null}
          onPin={(name, pinnedResult, pinnedSource) => setCompareTarget({ name, source: pinnedSource, params: extractRunParams(null, pinnedResult), result: pinnedResult })}
          onRunning={setDrawerRunning}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "metrics" && result && <MetricsDialog metrics={result.metrics} benchmark={result.benchmark} idle={hasNoTrades(result)} onClose={() => setDialog(null)} />}
    </PageFrame>
  );
}
