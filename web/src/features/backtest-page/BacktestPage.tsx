import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import type { BacktestDiagnostic } from "../../api/generated/BacktestDiagnostic";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { PageFrame } from "../pages/PageFrame";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import type { ScriptAnalysis } from "../../wasm/script/script";
import { formatNumber, locate, periodIn, setParamValue, setPeriod, setStart, SPANS, startFor, startIn, TOOLBAR_PERIODS, type Located, type PeriodCode } from "./codeText";
import { CodeEditor } from "./CodeEditor";
import { useLanguageService, type LanguageService } from "./languageService";
import { TracePanel, TradesTable, useTradeSelection } from "./BacktestDetails";
import { ALL, curvesOf, focusFits, inMonth, monthOf, type Focus } from "./curves";
import { DEFAULT_VIEW, reasonCounts, tradeKey, viewTrades, type TradeView } from "./trades";
import { EquityChart } from "./EquityChart";
import { MonthlyHeatmap } from "./MonthlyHeatmap";
import { TradeDiagnostics } from "./TradeDiagnostics";
import { tradeAt } from "./diagnostics";
import { readDraft, writeDraft } from "./draft";
import { SpeechPanel } from "./SpeechPanel";
import { StrategyDrawer } from "./StrategyDrawer";
import { SweepPanel } from "./SweepPanel";
import { kpiChanges, kpis } from "./compare";
import { versus } from "./benchmark";
import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import { nameOf, newId } from "./drawer";
import { fetchBacktestCandidates, fetchBacktestVerdict, runBacktest } from "../../api/backtest";
import { failureText } from "./failureText";
import { RunDiffPanel, RunHistoryRail, type RunCompareTarget } from "./RunDiff";
import { buildRun, codeFingerprint, extractRunParams, generationChanged, getRunStore, nextSeq, type ExperimentRun } from "./runs";
import { NextStepsPanel, VerdictQuadrantMap, VerdictSignalsPanel, VerdictStrip, type CandidatesState } from "./VerdictPanel";
import { judgeVerdict, type ServerVerdictState, type TerrainSummary } from "./verdict";
import { useBacktestRun, type RunPhase } from "./useBacktestRun";
import { MinutePanel } from "./minute/MinutePanel";
import { kstToday, parseCodes, planMinute } from "./minute/limits";
import { useMinuteRun } from "./minute/useMinuteRun";
import { CheckList, LayoutSwitch, MetricsDrawer, Splitter, TabBar, TabPanel, ViewSwitch, WindowReturns } from "./Workbench";
import { BADGE_LABEL, readAutoRun, readLayout, RESULT_TABS, RUN_LIMIT_MS, WIDE_MIN, windowReturns, writeAutoRun, writeLayout, type Layout, type NarrowView, type ResultTab } from "./workbench";
import { isTypingTarget } from "../../lib/typingTarget";
import { useSelectionStore } from "../../stores/selection";
import { KeySheet, TemplateGallery } from "./Guides";
import { keyAction, keysBlocked } from "./keys";
import { GROUP_LABEL, TEMPLATES } from "./templates";
import { PhoneBacktestView } from "./PhoneBacktestView";
import "./backtestPage.css";

const CATEGORY_LABEL: Record<BacktestDiagnostic["category"], string> = {
  blocked: "막힘",
  outside_subset: "서브셋 밖",
  syntax: "문법",
  invalid: "검사",
  limit: "한도",
  not_yet: "아직 지원 안 함",
};

function EditorStatusLine({ source, diagnostics, analysis, readbackOpen, onToggleReadback, service, onFormat }: { source: string; diagnostics: ReadonlyArray<Pick<BacktestDiagnostic, "line" | "col" | "category" | "message">>; analysis: ScriptAnalysis | null; readbackOpen: boolean; onToggleReadback: () => void; service: LanguageService | null; onFormat: () => void }) {
  const lineCount = source.split("\n").length;
  const firstError = diagnostics[0];
  const firstSummary = analysis?.ok ? analysis.summary[0]?.text ?? "" : "";
  return (
    <div className="bt-editor-status">
      <div className="bt-status-line" data-error={firstError ? "" : undefined}>
        <span className="bt-dot" data-tone={firstError ? "bad" : "ok"} aria-hidden="true" />
        <span className="bt-status-text bt-num">
          {firstError ? (
            <>
              오류 {diagnostics.length}건 · {firstError.line}줄 {firstError.col}칸 {firstError.message}
            </>
          ) : (
            <>
              오류 없음 · {lineCount}줄{firstSummary ? ` · ${firstSummary}` : ""}
            </>
          )}
        </span>
        <div className="bt-status-actions">
          <button type="button" className="bt-tool" aria-expanded={readbackOpen} disabled={!analysis?.ok} onClick={onToggleReadback}>
            읽은 대로
          </button>
          <button type="button" className="bt-tool" disabled={!service} onClick={onFormat}>
            서식 맞추기
          </button>
        </div>
      </div>
      {diagnostics.length > 0 && (
        <div className="bt-status-drawer">
          <Diagnostics diagnostics={diagnostics} />
        </div>
      )}
      {diagnostics.length === 0 && readbackOpen && (
        <div className="bt-status-drawer">
          <ReadBack analysis={analysis} />
        </div>
      )}
    </div>
  );
}

function ReadBack({ analysis }: { analysis: ScriptAnalysis | null }) {
  if (!analysis?.ok) return <p className="bt-muted">코드를 읽을 수 있게 되면 읽은 대로 풀어 보입니다.</p>;
  return (
    <section className="bt-readback" aria-label="읽은 대로">
      <ol>
        {analysis.summary.map((line, index) => (
          <li key={index} data-line={line.line}>
            {line.line > 0 && <span className="bt-readback-at bt-num">{line.line}줄</span>}
            <span>{line.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Diagnostics({ diagnostics }: { diagnostics: ReadonlyArray<Pick<BacktestDiagnostic, "line" | "col" | "category" | "message">> }) {
  if (diagnostics.length === 0) return <p className="bt-muted">오류가 없습니다.</p>;
  return (
    <ul className="bt-diagnostics" aria-label="코드 오류">
      {diagnostics.map((d, i) => (
        <li key={i} data-line={d.line} data-category={d.category}>
          <span className="bt-diag-at">
            {d.line}줄 {d.col}칸
          </span>
          <span className="bt-diag-kind">{CATEGORY_LABEL[d.category]}</span>
          <span>{d.message}</span>
        </li>
      ))}
    </ul>
  );
}

function ParamNumber({ name, value, low, high, step, disabled, onCommit }: { name: string; value: number; low: number; high: number; step: number; disabled: boolean; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string | null) => {
    const typed = Number(text);
    if (text === null || text.trim() === "" || !Number.isFinite(typed)) return;
    const next = Math.min(high, Math.max(low, typed));
    if (next !== value) onCommit(next);
  };
  return (
    <input
      type="number"
      className="bt-param-input bt-num"
      aria-label={`${name} 값`}
      min={low}
      max={high}
      step={step}
      value={draft ?? formatNumber(value)}
      disabled={disabled}
      onFocus={() => setDraft(formatNumber(value))}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        commit(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit(draft);
          setDraft(null);
        } else if (event.key === "Escape") setDraft(null);
      }}
    />
  );
}

function ParamDock({ located, startedFrom, current, onSet }: { located: Located | null; startedFrom: Located | null; current: boolean; onSet: (id: number, value: number) => void }) {
  const keyOf = (param: Located["params"][number]) => `${param.id}|${param.name ?? ""}|${param.low}|${param.high}`;
  const defaults = new Map(startedFrom?.params.map((param) => [keyOf(param), param.value] as const));
  return (
    <section className="bt-dock" aria-label="파라미터 독">
      <div className="bt-dock-head">
        <h2>파라미터</h2>
        <span className="bt-dock-tag">param() ↔ 조절기</span>
      </div>
      {!located || located.params.length === 0 ? (
        <p className="bt-muted bt-params-empty">숫자를 param(기본값, 최소, 최대)로 쓰면 조절기가 생깁니다.</p>
      ) : (
        <div className="bt-params" role="group" aria-label="파라미터">
          {located.params.map((param, index) => {
            const name = param.label ?? param.name ?? `param ${param.id + 1}`;
            const step = param.step ?? (Number.isInteger(param.low) && Number.isInteger(param.high) && Number.isInteger(param.value) ? 1 : (param.high - param.low) / 100);
            const initial = defaults.get(keyOf(param)) ?? param.value;
            const axis = index === 0 ? "X" : index === 1 ? "Y" : null;
            return (
              <div key={param.id} className="bt-param">
                {axis && (
                  <span className="bt-param-axis" data-axis={axis} title={`스윕 ${axis}축`}>
                    {axis}
                  </span>
                )}
                <span className="bt-param-name">{name}</span>
                <input
                  type="range"
                  aria-label={name}
                  title={`두 번 누르면 처음 값 ${formatNumber(initial)}으로`}
                  min={param.low}
                  max={param.high}
                  step={step}
                  value={param.value}
                  disabled={!current}
                  onChange={(event) => onSet(param.id, Number(event.target.value))}
                  onDoubleClick={() => onSet(param.id, initial)}
                />
                <ParamNumber name={name} value={param.value} low={param.low} high={param.high} step={step} disabled={!current} onCommit={(value) => onSet(param.id, value)} />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function PeriodButtons({ located, current, onSet }: { located: Located | null; current: boolean; onSet: (code: PeriodCode) => void }) {
  const active = periodIn(located);
  return (
    <div className="bt-periods" role="group" aria-label="봉 주기">
      {TOOLBAR_PERIODS.map(({ code, label }) => (
        <button key={code} type="button" aria-pressed={active === code} disabled={!current} onClick={() => onSet(code)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Kpis({ result, base }: { result: BacktestResult; base: BacktestMetrics | null }) {
  const items = kpis(result.metrics);
  const changes = base ? kpiChanges(base, result.metrics) : null;
  return (
    <dl className="bt-kpis">
      {items.map((item) => (
        <div key={item.key} className="bt-kpi" data-kpi={item.key} data-value={item.value ?? ""}>
          <dt>{item.label}</dt>
          <dd className="bt-num" data-dir={item.dir}>
            {item.text}
          </dd>
          {changes?.get(item.key) && (
            <span className="bt-kpi-change bt-num" data-verdict={changes.get(item.key)!.verdict ?? undefined} aria-label={`조절 전보다 ${changes.get(item.key)!.text}`}>
              {changes.get(item.key)!.text}
            </span>
          )}
        </div>
      ))}
    </dl>
  );
}

function Versus({ benchmark, stale }: { benchmark: BacktestBenchmark; stale: boolean }) {
  return (
    <dl className="bt-versus" aria-label="벤치마크 대비" data-stale={stale ? "" : undefined}>
      {versus(benchmark).map((item) => (
        <div key={item.key} data-versus={item.key}>
          <dt>{item.label}</dt>
          <dd className="bt-num" data-dir={item.dir}>
            {item.text}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Status({ phase, result, failure }: { phase: string; result: BacktestResult | null; failure: string | null }) {
  if (phase === "failed" && failure) return <p className="bt-banner bt-banner-danger" role="alert">{failure}</p>;
  if (!result) return <p className="bt-muted" role="status">코드를 고치면 바로 다시 계산합니다.</p>;
  return (
    <>
      <p className="bt-muted bt-num" role="status" data-phase={phase}>
        {result.stocks.toLocaleString("ko-KR")}종목 · {result.period} · {result.firstDay ?? "—"} ~ {result.lastDay ?? "—"}
        {result.survivorsOnly && (
          <span className="bt-survivors" title="상장폐지 종목은 보존을 시작한 뒤에 빠진 것만 포함합니다. 그 전 상장폐지분은 아직 없어 결과가 실제보다 좋게 나올 수 있습니다.">
            {result.delisted > 0 ? ` · 상장폐지 ${result.delisted.toLocaleString("ko-KR")}종목 포함(보존 뒤분만)` : " · 생존 종목만"}
          </span>
        )}
      </p>
      {result.badges.length > 0 && (
        <ul className="bt-badges" aria-label="계열 배지">
          {result.badges.map((badge) => (
            <li key={badge.series} className="bt-series-badge" data-kind={badge.kind} title={badge.message}>
              <b>{BADGE_LABEL[badge.kind]}</b> {badge.series}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

interface RunView {
  phase: RunPhase;
  result: BacktestResult | null;
  cached: boolean;
  pending: boolean;
  cancelled: boolean;
  startedAt: number | null;
}

function RunPill({ run, auto, minute, onAuto, onRun, onCancel }: { run: RunView; auto: boolean; minute: boolean; onAuto: (auto: boolean) => void; onRun: () => void; onCancel: () => void }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (run.phase !== "running") return;
    const timer = window.setInterval(() => setNow(performance.now()), 200);
    return () => window.clearInterval(timer);
  }, [run.phase]);
  const elapsed = run.phase === "running" && run.startedAt !== null ? Math.max(0, now - run.startedAt) : 0;
  const state = run.phase === "running" ? "running" : run.cancelled ? "cancelled" : run.pending ? (auto ? "waiting" : "manual") : run.phase === "invalid" ? "invalid" : run.phase === "failed" ? "failed" : run.result ? (run.cached ? "cached" : "done") : "idle";
  const text = {
    running: "계산 중",
    invalid: "코드 오류",
    failed: "실패",
    waiting: "곧 계산",
    manual: "고친 코드 계산 전",
    cancelled: "취소함 · Ctrl+Enter로 다시",
    cached: "캐시",
    done: `완료 · ${run.result?.elapsedMs.toLocaleString("ko-KR") ?? 0}ms`,
    idle: "대기",
  }[state];
  return (
    <div className="bt-run" role="group" aria-label="실행">
      {!minute && (
        <div className="bt-segment bt-run-mode" role="group" aria-label="실행 방식" title="수동이면 Ctrl+Enter나 계산 단추로만 계산합니다">
          <button type="button" aria-pressed={auto} onClick={() => onAuto(true)}>
            자동
          </button>
          <button type="button" aria-pressed={!auto} onClick={() => onAuto(false)}>
            수동
          </button>
        </div>
      )}
      <span className="bt-run-pill bt-num" role="status" data-state={state}>
        {text}
        {elapsed > 1000 && <span className="bt-run-bar" aria-hidden="true" style={{ width: `${Math.min(100, (elapsed / RUN_LIMIT_MS) * 100).toFixed(1)}%` }} />}
      </span>
      {state === "running" && elapsed > 1000 && (
        <button type="button" className="bt-tool" onClick={onCancel}>
          취소
        </button>
      )}
      {!minute && (!auto || state === "cancelled") && state !== "running" && (
        <button type="button" className="bt-tool" onClick={onRun} title="Ctrl+Enter">
          계산
        </button>
      )}
    </div>
  );
}

function SpanPicker({ located, current, today, onSet }: { located: Located | null; current: boolean; today: string; onSet: (start: string | null) => void }) {
  const start = startIn(located);
  const preset = SPANS.find(({ years }) => startFor(years, today) === start);
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  const custom = (located !== null && pickingFor === located.source) || preset === undefined;
  return (
    <div className="bt-span" role="group" aria-label="기간">
      <select
        aria-label="기간 고르기"
        value={custom ? "custom" : preset.label}
        disabled={!current}
        onChange={(event) => {
          const chosen = SPANS.find(({ label }) => label === event.target.value);
          setPickingFor(chosen === undefined ? (located?.source ?? null) : null);
          if (chosen) onSet(startFor(chosen.years, today));
        }}
      >
        {SPANS.map(({ label }) => (
          <option key={label} value={label}>
            {label}
          </option>
        ))}
        <option value="custom">직접</option>
      </select>
      {custom && <input type="date" className="bt-span-date" aria-label="시작일 직접" value={start ?? ""} max={today} disabled={!current} onChange={(event) => onSet(event.target.value || null)} />}
    </div>
  );
}

function RailLibrary({ activeName, onPick, onOpenGallery }: { activeName: string; onPick: (source: string) => void; onOpenGallery: () => void }) {
  return (
    <section className="bt-rail-section" aria-label="라이브러리">
      <div className="bt-rail-head">
        <h2>라이브러리</h2>
        <button type="button" className="bt-rail-mini" onClick={onOpenGallery}>
          전체
        </button>
      </div>
      <ul className="bt-rail-lib">
        {TEMPLATES.map((template) => (
          <li key={template.id}>
            <button type="button" className="bt-rail-item" aria-current={activeName === template.name ? "true" : undefined} onClick={() => onPick(template.source)}>
              <span className="bt-rail-group">{GROUP_LABEL[template.group]}</span>
              <span className="bt-rail-name">{template.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const HISTORY = 30;

const MINUTE_CODES_KEY = "vally.backtest.minuteCodes";

function readMinuteCodes(): string {
  try {
    return window.localStorage.getItem(MINUTE_CODES_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeMinuteCodes(text: string) {
  try {
    window.localStorage.setItem(MINUTE_CODES_KEY, text);
  } catch {
    return;
  }
}

export function BacktestPage() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [source, setSource] = useState(readDraft);
  const [history, setHistory] = useState<string[]>([]);
  const replace = (next: string) => {
    if (next === source) return;
    forgetTuning();
    setHistory((h) => [...h, source].slice(-HISTORY));
    setSource(next);
  };
  const undo = () => {
    const previous = history.at(-1);
    if (previous === undefined) return;
    setHistory((h) => h.slice(0, -1));
    forgetTuning();
    setSource(previous);
  };
  const service = useLanguageService();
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
    ? { phase: minuteRun.phase, result: minuteRun.result, cached: false, diagnostics: minuteRun.diagnostics, located: minuteLocated, resultSource: minuteRun.resultSource, failure: minuteRun.failure, adopt: (_: Located) => undefined }
    : server;
  useEffect(() => writeDraft(source), [source]);
  const [readbackOpen, setReadbackOpen] = useState(false);
  const [formatTick, setFormatTick] = useState(0);
  const current = run.located !== null && run.located.source === source;
  const [tunedFrom, setTunedFrom] = useState<{ metrics: BacktestMetrics | null; located: Located } | null>(null);
  const kpiBase = tunedFrom?.metrics ?? null;
  const forgetTuning = () => setTunedFrom(null);
  const [pickNote, setPickNote] = useState<{ result: BacktestResult; text: string } | null>(null);
  const pickFromChart = (shown: BacktestResult, index: number) => {
    const { code, entryDate } = tradeAt(shown.columns, index);
    const reason = shown.columns.reasons[shown.columns.reason[index]!];
    const trade = shown.trades.find((t) => t.code === code && t.entryDate === entryDate && t.reason === reason && t.barsHeld === shown.columns.barsHeld[index] && t.returnPct !== null && Math.abs(t.returnPct - shown.columns.returnPct[index]!) <= 0.006);
    if (!trade) {
      setPickNote({ result: shown, text: `${code} ${entryDate} 거래는 거래 표에 실은 최근 ${shown.trades.length.toLocaleString("ko-KR")}건 밖이라 타점을 열 수 없습니다.` });
      return;
    }
    setPickNote(null);
    if (!inMonth(trade, monthOf(focus))) setFocus(ALL);
    setTradeView((view) => (view.reason === null ? view : { ...view, reason: null }));
    select(trade);
    setResultTab("trades");
  };
  const edit = (next: Located) => {
    forgetTuning();
    run.adopt(next);
    setSource(next.source);
  };
  const tune = (next: Located) => {
    const settled = run.result !== null && run.resultSource === source && run.located?.source === source;
    if (!tunedFrom && settled) setTunedFrom({ metrics: run.result!.metrics, located: run.located! });
    run.adopt(next);
    setSource(next.source);
  };
  const diagnostics = analysis ? analysis.diagnostics : run.phase === "invalid" ? run.diagnostics : [];
  const stale = run.phase === "invalid" && run.result !== null && (minute || !server.pending);
  const { selected, select } = useTradeSelection(run.result);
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
  const terrain = sweepTerrain?.source === source ? sweepTerrain.summary : null;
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
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [view, setView] = useState<NarrowView>("result");
  const [resultTab, setResultTab] = useState<ResultTab>("perf");
  const splitBox = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = head.current;
    const pane = element?.parentElement;
    if (!element || !pane) return;
    const observer = new ResizeObserver(() => pane.style.setProperty("--bt-head-h", `${element.offsetHeight}px`));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => writeLayout(layout), [layout]);
  const [dialog, setDialog] = useState<"templates" | "metrics" | "keys" | null>(null);
  const saver = useRef<(() => void) | null>(null);
  const tradeStepper = useRef<((by: 1 | -1) => void) | null>(null);
  const [tradeView, setTradeView] = useState<TradeView>(DEFAULT_VIEW);
  const openHotkeySheet = useSelectionStore((s) => s.openHotkeySheet);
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
      setResultTab("perf");
      return;
    }
    const controller = new AbortController();
    compareAbort.current = controller;
    setCompareBusy(true);
    try {
      const response = await runBacktest({ source: item.source, params: [], session: compareSession }, controller.signal);
      if (controller.signal.aborted || response.kind !== "done") return;
      setCompareTarget({ name: label, source: item.source, params: item.params, result: response.result, runId: item.id, seq: item.seq });
      setResultTab("perf");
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
    replace(item.source);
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
      const wide = (shell.current?.clientWidth ?? 0) >= WIDE_MIN;
      if (action.kind === "mode" && !wide) return;
      if (action.kind === "trade" && (resultTab !== "trades" || !(wide || view === "result") || !tradeStepper.current)) return;
      event.preventDefault();
      switch (action.kind) {
        case "run":
          return minute ? undefined : server.runNow();
        case "mode":
          return setLayout((now) => ({ ...now, mode: now.mode === "studio" ? "focus" : "studio" }));
        case "speak":
          setView("code");
          return requestAnimationFrame(() => shell.current?.querySelector<HTMLElement>(".bt-speech-input")?.focus());
        case "tab": {
          const picked = RESULT_TABS[action.index];
          if (!picked) return;
          setView("result");
          return setResultTab(picked.id);
        }
        case "format":
          return format();
        case "pin":
          return pin();
        case "save":
          return saver.current?.();
        case "trade":
          return tradeStepper.current?.(action.by);
        case "keys":
          return setDialog("keys");
      }
    };
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, []);
  const resultTabs = useMemo(
    () =>
      RESULT_TABS.map((tab) => ({
        id: tab.id,
        label: (
          <>
            {tab.label}
            <span className="bt-tab-q" aria-hidden="true">
              {tab.question}
            </span>
          </>
        ),
      })),
    [],
  );
  const windows = useMemo(() => (result ? windowReturns(result) : []), [result]);
  const curves = useMemo(() => (result ? curvesOf(result, compareTarget) : null), [result, compareTarget]);
  const currentParams = useMemo(() => (result ? extractRunParams(current ? run.located : null, result) : []), [result, current, run.located]);
  const generationNotice = openedRun && source === openedRun.source && result && run.resultSource === openedRun.source && generationChanged(openedRun, result) ? "자료가 바뀌어 다시 계산했습니다" : null;
  const [fittedFor, setFittedFor] = useState({ result, compareTarget });
  if (fittedFor.result !== result || fittedFor.compareTarget !== compareTarget) {
    setFittedFor({ result, compareTarget });
    if (result && curves && !focusFits(focus, curves.dates, result.monthly)) setFocus(ALL);
  }
  if (!desktop) {
    const phoneLocated = run.located ?? (analysis?.ok ? locate(source, analysis.source) : null);
    const phoneCurrent = phoneLocated !== null && phoneLocated.source === source;
    return (
      <PhoneBacktestView
        activeName={activeName}
        source={source}
        phase={run.phase}
        result={result}
        resultSource={run.resultSource}
        located={phoneLocated}
        current={phoneCurrent}
        stale={stale}
        failure={minute || !server.pending ? run.failure : null}
        diagnostics={diagnostics}
        verdictReport={verdictReport}
        curves={curves}
        focus={focus}
        windows={windows}
        runs={runs}
        minute={minute}
        pinnable={pinnable}
        canUndo={history.length > 0}
        candidatesState={candidatesState}
        onFocus={setFocus}
        onPickSource={replace}
        onUndo={undo}
        onSetPeriod={(code) => phoneLocated && edit(setPeriod(phoneLocated, code))}
        onSetStart={(start) => phoneLocated && edit(setStart(phoneLocated, start))}
        onApplyParamsAndRun={(nextLocated) => {
          tune(nextLocated);
          if (!minute) server.runNow();
          else minuteRun.load();
        }}
        onRerun={() => {
          if (!minute) server.runNow();
          else minuteRun.load();
        }}
        onRecordRun={recordCurrent}
        onOpenRun={openRun}
        onLoadCandidates={loadCandidates}
        onCloseCandidates={closeCandidates}
      />
    );
  }
  return (
    <PageFrame title="백테스트" fullWidth>
      <div className="bt-shell" ref={shell}>
        <div className="bt-bench" data-layout={layout.mode} data-view={view} style={{ "--bt-code-share": `${(layout.split * 100).toFixed(1)}%` } as CSSProperties}>
          <div className="bt-command" role="group" aria-label="명령 띠">
            <button type="button" className="bt-tool" onClick={() => setDialog("templates")}>
              템플릿
            </button>
            <PeriodButtons located={run.located} current={current} onSet={(code) => run.located && edit(setPeriod(run.located, code))} />
            <SpanPicker located={run.located} current={current} today={kstToday(Date.now())} onSet={(start) => run.located && edit(setStart(run.located, start))} />
            <div className="bt-command-status">
              <RunPill
                run={minute ? { phase: run.phase, result: run.result, cached: false, pending: false, cancelled: false, startedAt: null } : server}
                auto={auto}
                minute={minute}
                onAuto={(next) => {
                  setAuto(next);
                  if (next && server.pending && server.phase !== "running") server.runNow();
                }}
                onRun={server.runNow}
                onCancel={server.cancel}
              />
              <Status phase={run.phase} result={run.result} failure={minute || !server.pending ? run.failure : null} />
            </div>
            <button type="button" className="bt-tool" aria-label="단축키" title="단축키 (?)" onClick={() => setDialog("keys")}>
              ?
            </button>
            <LayoutSwitch mode={layout.mode} onMode={(mode) => setLayout((now) => ({ ...now, mode }))} />
            <ViewSwitch view={view} onView={setView} />
          </div>
          <div className="bt-studio">
            <aside className="bt-rail" aria-label="스튜디오 레일">
              <StrategyDrawer
                source={source}
                result={run.resultSource === source ? run.result : null}
                onOpen={replace}
                onPin={(name, pinnedResult, pinnedSource) =>
                  setCompareTarget({
                    name,
                    source: pinnedSource,
                    params: extractRunParams(null, pinnedResult),
                    result: pinnedResult,
                  })
                }
                onRunning={setDrawerRunning}
                saver={saver}
              />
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
              <RailLibrary activeName={activeName} onPick={replace} onOpenGallery={() => setDialog("templates")} />
            </aside>
            <div className="bt-page" ref={splitBox}>
              <section className="bt-code-pane" aria-label="전략 코드 편집">
                <SpeechPanel source={source} canUndo={history.length > 0} onApply={replace} onUndo={undo} />
                <CodeEditor
                  source={source}
                  onChange={(text) => {
                    forgetTuning();
                    setSource(text);
                  }}
                  diagnostics={diagnostics}
                  service={service}
                  formatTick={formatTick}
                />
                <EditorStatusLine
                  source={source}
                  diagnostics={diagnostics}
                  analysis={analysis}
                  readbackOpen={readbackOpen}
                  onToggleReadback={() => setReadbackOpen((open) => !open)}
                  service={service}
                  onFormat={format}
                />
                <ParamDock located={run.located} startedFrom={tunedFrom?.located ?? null} current={current} onSet={(id, value) => run.located && tune(setParamValue(run.located, id, value))} />
              </section>
              <Splitter split={layout.split} container={splitBox} onSplit={(split) => setLayout((now) => ({ ...now, split }))} />
              <section className="bt-result-pane" aria-label="백테스트 결과">
                <div className="bt-result-head" ref={head}>
                  {verdictReport && <VerdictStrip report={verdictReport} stale={stale} onOpenVerify={() => setResultTab("verify")} />}
                  {result && (
                    <div className="bt-pin-row" data-stale={stale ? "" : undefined}>
                      <Kpis result={result} base={kpiBase} />
                      <div className="bt-pin-actions">
                        <button type="button" className="bt-tool" disabled={!pinnable} onClick={pin} title="지금 결과를 A로 고정하고 이후 편집과 비교">
                          A로 고정
                        </button>
                      </div>
                    </div>
                  )}
                  {result?.benchmark && <Versus benchmark={result.benchmark} stale={stale} />}
                </div>
                <div className="bt-result-body">
                  {stale && (
                    <p className="bt-banner bt-banner-warning" role="note">
                      코드에 오류가 있어 마지막으로 통과한 결과를 보여 주는 중입니다
                    </p>
                  )}
                  {generationNotice && (
                    <p className="bt-banner bt-banner-info" role="status">
                      {generationNotice}
                    </p>
                  )}
                  <div className="bt-result-tabs-row">
                    <TabBar label="결과 보기" idPrefix="bt-result" tabs={resultTabs} active={resultTab} onPick={setResultTab} />
                    <button type="button" className="bt-tool" disabled={!result} onClick={() => setDialog("metrics")}>
                      전체 지표
                    </button>
                  </div>
                  <div className="bt-result" data-stale={stale ? "" : undefined}>
                    <TabPanel idPrefix="bt-result" id="perf" active={resultTab === "perf"}>
                      {result && curves ? (
                        <>
                          {compareTarget && <RunDiffPanel target={compareTarget} result={result} currentSource={source} currentParams={currentParams} onClose={() => setCompareTarget(null)} />}
                          <EquityChart curves={curves} focus={focus} onFocus={setFocus} />
                          <MonthlyHeatmap months={result.monthly} dates={curves.dates} focus={focus} onFocus={setFocus} />
                        </>
                      ) : (
                        <Waiting minute={minute} />
                      )}
                    </TabPanel>
                    <TabPanel idPrefix="bt-result" id="trades" active={resultTab === "trades"}>
                      {result ? (
                        <>
                          <div className="bt-trades-split">
                            <TradesTab result={result} minute={minute} source={run.resultSource} selected={selected} onSelect={select} month={monthOf(focus)} onClearMonth={() => setFocus(ALL)} stepper={tradeStepper} view={tradeView} onView={setTradeView} />
                          </div>
                          {pickNote?.result === result && (
                            <p className="bt-banner bt-banner-info" role="status">
                              {pickNote.text}
                            </p>
                          )}
                          <TradeDiagnostics columns={result.columns} onPick={(index) => pickFromChart(result, index)} />
                        </>
                      ) : (
                        <Waiting minute={minute} />
                      )}
                    </TabPanel>
                    <TabPanel idPrefix="bt-result" id="verify" active={resultTab === "verify"}>
                      {result && verdictReport ? (
                        <>
                          <VerdictSignalsPanel report={verdictReport} />
                          <VerdictQuadrantMap report={verdictReport} />
                          <CheckList checks={verdictReport.limits} />
                          {run.located && !minute && (
                            <SweepPanel
                              source={source}
                              params={run.located.params}
                              current={current}
                              onTerrain={(summary) => setSweepTerrain(summary ? { source, summary } : null)}
                              onApply={(x, y) => {
                                if (!run.located) return;
                                const moved = setParamValue(run.located, x.id, x.value);
                                edit(y ? setParamValue(moved, y.id, y.value) : moved);
                              }}
                            />
                          )}
                          <WindowReturns windows={windows} benchName={result.benchmark?.name ?? null} />
                          <NextStepsPanel
                            report={verdictReport}
                            minute={minute}
                            current={current}
                            candidates={candidatesState}
                            onLoadCandidates={loadCandidates}
                            onCloseCandidates={closeCandidates}
                          />
                        </>
                      ) : (
                        <Waiting minute={minute} />
                      )}
                    </TabPanel>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
      {dialog === "templates" && (
        <TemplateGallery
          busy={drawerRunning || (!minute && (server.phase === "running" || (auto && server.pending && !server.cancelled)))}
          generation={minute ? null : (run.result?.generation ?? null)}
          onPick={(template) => {
            replace(template.source);
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "metrics" && result && <MetricsDrawer metrics={result.metrics} benchmark={result.benchmark} onClose={() => setDialog(null)} />}
      {dialog === "keys" && (
        <KeySheet
          onAllKeys={() => {
            setDialog(null);
            openHotkeySheet();
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </PageFrame>
  );
}

function Waiting({ minute }: { minute: boolean }) {
  return <p className="bt-muted">{minute ? "분봉 전략은 왼쪽 레일에서 분봉을 받으면 돌아갑니다." : "결과가 나오면 여기에 보입니다."}</p>;
}

function TradesTab({ result, minute, source, selected, onSelect, month, onClearMonth, stepper, view: chosen, onView }: { result: BacktestResult; minute: boolean; source: string | null; selected: BacktestTrade | null; onSelect: (trade: BacktestTrade) => void; month: string | null; onClearMonth: () => void; stepper: RefObject<((by: 1 | -1) => void) | null>; view: TradeView; onView: (view: TradeView) => void }) {
  const noParams = useMemo(() => [], []);
  const counts = useMemo(() => reasonCounts(result.trades.filter((t) => inMonth(t, month))), [result.trades, month]);
  const view = useMemo(() => (chosen.reason !== null && !counts.some((c) => c.key === chosen.reason) ? { ...chosen, reason: null } : chosen), [chosen, counts]);
  const listed = useMemo(() => viewTrades(result.trades, month, view), [result.trades, month, view]);
  const shown = selected && listed.some((t) => tradeKey(t) === tradeKey(selected)) ? selected : null;
  return (
    <>
      <TradesTable result={result} listed={listed} counts={counts} view={view} onView={onView} selected={shown} onSelect={onSelect} month={month} onClearMonth={onClearMonth} stepper={stepper} />
      {!minute && (shown && source !== null ? <TracePanel source={source} params={noParams} trade={shown} trades={result.trades} /> : <p className="bt-muted bt-trace-empty">거래 줄을 고르면 이 자리에 타점 차트가 나옵니다.</p>)}
    </>
  );
}
