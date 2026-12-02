import { useEffect, useMemo, useRef, useState, type CSSProperties, type UIEvent } from "react";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import type { BacktestDiagnostic } from "../../api/generated/BacktestDiagnostic";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { PageFrame } from "../pages/PageFrame";
import type { ScriptAnalysis, ScriptEntry } from "../../wasm/script/script";
import { highlightLine, locate, periodIn, PERIODS, setParamValue, setPeriod, type Located, type PeriodCode } from "./codeText";
import { accept, caretPosition, nameAt, prefixAt } from "./completion";
import { useLanguageService, type LanguageService } from "./languageService";
import { MonthlyTable, TracePanel, TradesTable, useTradeSelection } from "./BacktestDetails";
import { claimIncoming } from "./fromScreen";
import { readDraft, writeDraft } from "./draft";
import { SpeechPanel } from "./SpeechPanel";
import { StrategyDrawer } from "./StrategyDrawer";
import { SweepPanel } from "./SweepPanel";
import { alignEquity, kpis, metricRows, type Pinned } from "./compare";
import { versus } from "./benchmark";
import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import { nameOf } from "./drawer";
import { useBacktestRun } from "./useBacktestRun";
import { MinutePanel } from "./minute/MinutePanel";
import { kstToday, parseCodes, planMinute } from "./minute/limits";
import { useMinuteRun } from "./minute/useMinuteRun";
import { CheckList, MetricSheet, ModeSwitch, Splitter, TabBar, TabPanel, ViewSwitch } from "./Workbench";
import { BADGE_LABEL, checksOf, illusionGap, isModeToggle, PARAMS_IN_STRIP, WIDE_MIN, readLayout, resultTabs, editorTabAfter, writeLayout, type EditorTab, type Layout, type NarrowView, type ResultTab } from "./workbench";
import "./backtestPage.css";

const percent = (value: number | null | undefined, digits = 1) => (value === null || value === undefined || !Number.isFinite(value) ? "—" : `${(value * 100).toFixed(digits)}%`);

const CATEGORY_LABEL: Record<BacktestDiagnostic["category"], string> = {
  blocked: "막힘",
  outside_subset: "서브셋 밖",
  syntax: "문법",
  invalid: "검사",
  limit: "한도",
  not_yet: "아직 지원 안 함",
};

interface EditorProps {
  source: string;
  onChange: (next: string) => void;
  diagnostics: ReadonlyArray<{ line: number }>;
  service: LanguageService | null;
  onCaret: (caret: number) => void;
  completions: ScriptEntry[];
  active: number;
  onCompletions: (items: ScriptEntry[], active: number) => void;
}

function CodeEditor({ source, onChange, diagnostics, service, onCaret, completions, active, onCompletions }: EditorProps) {
  const highlight = useRef<HTMLPreElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const lines = useMemo(() => source.split("\n"), [source]);
  const errorLines = useMemo(() => new Set(diagnostics.map((d) => d.line)), [diagnostics]);
  const caret = input.current?.selectionStart ?? 0;
  const at = caretPosition(source, caret);
  const open = completions.length > 0;
  const place = (next: string, position: number) => {
    onChange(next);
    onCaret(position);
    requestAnimationFrame(() => input.current?.setSelectionRange(position, position));
  };
  const take = (entry: ScriptEntry) => {
    const done = accept(source, input.current?.selectionStart ?? caret, entry);
    onCompletions([], 0);
    place(done.source, done.caret);
  };
  const sync = (event: UIEvent<HTMLTextAreaElement>) => {
    const { scrollTop, scrollLeft } = event.currentTarget;
    if (highlight.current) {
      highlight.current.scrollTop = scrollTop;
      highlight.current.scrollLeft = scrollLeft;
    }
    setScroll({ top: scrollTop, left: scrollLeft });
  };
  return (
    <div className="bt-editor">
      <pre ref={highlight} className="bt-code bt-code-view" aria-hidden="true">
        {lines.map((line, index) => (
          <div key={index} className="bt-line" data-error={errorLines.has(index + 1) ? "" : undefined}>
            <span className="bt-gutter">{index + 1}</span>
            <span className="bt-text">
              {highlightLine(line).map((token, k) => (
                <span key={k} className={`bt-tok-${token.kind}`}>
                  {token.text}
                </span>
              ))}
              {"\n"}
            </span>
          </div>
        ))}
      </pre>
      <textarea
        ref={input}
        className="bt-code bt-code-input"
        aria-label="전략 코드"
        aria-autocomplete="list"
        aria-controls={open ? "bt-completions" : undefined}
        aria-activedescendant={open ? `bt-completion-${active}` : undefined}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        wrap="off"
        value={source}
        onChange={(event) => {
          const next = event.target.value;
          const position = event.target.selectionStart;
          onChange(next);
          onCaret(position);
          const typed = (event.nativeEvent as InputEvent).inputType === "insertText";
          const prefix = prefixAt(next, position);
          onCompletions(service && typed && prefix.length > 0 ? service.complete(next, prefix) : [], 0);
        }}
        onSelect={(event) => onCaret(event.currentTarget.selectionStart)}
        onBlur={() => onCompletions([], 0)}
        onScroll={sync}
        onKeyDown={(event) => {
          if (open) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : completions.length - 1;
              onCompletions(completions, (active + step) % completions.length);
              return;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              event.preventDefault();
              take(completions[active]!);
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              onCompletions([], 0);
              return;
            }
          }
          if (event.key !== "Tab") return;
          event.preventDefault();
          const { selectionStart, selectionEnd } = event.currentTarget;
          place(`${source.slice(0, selectionStart)}    ${source.slice(selectionEnd)}`, selectionStart + 4);
        }}
      />
      {open && (
        <ul
          id="bt-completions"
          role="listbox"
          aria-label="자동 완성"
          className="bt-completions"
          style={{ top: `calc(${at.line} * 1.6em + var(--size-8) - ${scroll.top}px)`, left: `calc(var(--size-48) + ${at.col}ch - ${scroll.left}px)` }}
        >
          {completions.map((entry, index) => (
            <li
              key={entry.name}
              id={`bt-completion-${index}`}
              role="option"
              aria-selected={index === active}
              data-kind={entry.kind}
              onMouseDown={(event) => {
                event.preventDefault();
                take(entry);
              }}
            >
              <span className="bt-completion-name">{entry.name}</span>
              <span className="bt-completion-sig">{entry.signature}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Description({ entry }: { entry: ScriptEntry | null }) {
  return (
    <section className="bt-describe" aria-label="함수 설명" aria-live="polite">
      {entry ? (
        <>
          <code className="bt-num">{entry.signature}</code>
          <span>{entry.doc}</span>
        </>
      ) : (
        <span className="bt-muted">커서를 이름에 두면 설명이 나옵니다. 글자를 치면 자동 완성이 뜹니다.</span>
      )}
    </section>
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

function ParamStrip({ located, current, onSet }: { located: Located | null; current: boolean; onSet: (id: number, value: number) => void }) {
  const [open, setOpen] = useState(false);
  if (!located || located.params.length === 0) return <p className="bt-muted bt-params-empty">숫자를 param(기본값, 최소, 최대)로 쓰면 조절기가 생깁니다.</p>;
  const hidden = located.params.length - PARAMS_IN_STRIP;
  const shown = open ? located.params : located.params.slice(0, PARAMS_IN_STRIP);
  return (
    <div className="bt-params" role="group" aria-label="파라미터">
      {hidden > 0 && (
        <button type="button" className="bt-tool bt-params-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "접기" : `${hidden}개 더`}
        </button>
      )}
      {shown.map((param) => {
        const name = param.label ?? param.name ?? `param ${param.id + 1}`;
        const step = param.step ?? (Number.isInteger(param.low) && Number.isInteger(param.high) && Number.isInteger(param.value) ? 1 : (param.high - param.low) / 100);
        return (
          <label key={param.id} className="bt-param">
            <span className="bt-param-name">{name}</span>
            <input
              type="range"
              aria-label={name}
              min={param.low}
              max={param.high}
              step={step}
              value={param.value}
              disabled={!current}
              onChange={(event) => onSet(param.id, Number(event.target.value))}
            />
            <output className="bt-num">{param.value}</output>
          </label>
        );
      })}
    </div>
  );
}

function PeriodButtons({ located, current, onSet }: { located: Located | null; current: boolean; onSet: (code: PeriodCode) => void }) {
  const active = periodIn(located);
  return (
    <div className="bt-periods" role="group" aria-label="봉 주기">
      {PERIODS.map(({ code, label }) => (
        <button key={code} type="button" aria-pressed={active === code} disabled={!current} onClick={() => onSet(code)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function FormatButton({ service, source, onFormat }: { service: LanguageService | null; source: string; onFormat: (text: string) => void }) {
  return (
    <button
      type="button"
      className="bt-tool"
      disabled={!service}
      onClick={() => {
        const formatted = service?.format(source);
        if (formatted?.ok && formatted.text !== source) onFormat(formatted.text);
      }}
    >
      서식 맞추기
    </button>
  );
}

function Kpis({ result }: { result: BacktestResult }) {
  const items = kpis(result.metrics);
  return (
    <dl className="bt-kpis">
      {items.map((item) => (
        <div key={item.key} className="bt-kpi" data-kpi={item.key} data-value={item.value ?? ""}>
          <dt>{item.label}</dt>
          <dd className="bt-num" data-dir={item.dir}>
            {item.text}
          </dd>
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

const CHART_W = 1000;
const EQUITY_H = 220;
const DRAWDOWN_H = 90;

function polyline(values: Array<number | null>, x: (i: number) => number, y: (v: number) => number): string[] {
  const runs: string[] = [];
  let current: string[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (current.length > 1) runs.push(current.join(" "));
      current = [];
      return;
    }
    current.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (current.length > 1) runs.push(current.join(" "));
  return runs;
}

function onDates(dates: string[], curve: ReadonlyArray<{ date: string; equity: number }>, start: number): { values: Array<number | null>; known: number[] } {
  const byDate = new Map(curve.map((p) => [p.date, (p.equity / start) * 100]));
  const values = dates.map((d) => byDate.get(d) ?? null);
  return { values, known: values.filter((v): v is number => v !== null) };
}

function EquityChart({ result, pinned }: { result: BacktestResult; pinned: Pinned | null }) {
  const points = result.equity;
  if (points.length < 2) return <p className="bt-muted">수익곡선을 그릴 봉이 모자랍니다.</p>;
  const start = result.metrics.startEquity;
  const aligned = pinned ? alignEquity(pinned.result, result) : null;
  const values = aligned ? aligned.b : points.map((p) => (p.equity / start) * 100);
  const pinValues = aligned ? aligned.a : [];
  const known = [...values, ...pinValues].filter((v): v is number => v !== null);
  const lo = Math.min(...known, 100);
  const hi = Math.max(...known, 100);
  const span = hi - lo || 1;
  const count = values.length;
  const x = (i: number) => (i / Math.max(count - 1, 1)) * CHART_W;
  const dates = aligned ? aligned.dates : points.map((p) => p.date);
  const benchmark = result.benchmark;
  const ghost = onDates(dates, result.ghost, start);
  const bench = onDates(dates, benchmark?.equity ?? [], start);
  const lowest = Math.min(lo, ...ghost.known, ...bench.known);
  const highest = Math.max(hi, ...ghost.known, ...bench.known);
  const fullSpan = highest - lowest || span;
  const yy = (v: number) => EQUITY_H - ((v - lowest) / fullSpan) * EQUITY_H;
  const lines = polyline(values, x, yy);
  const pinLines = polyline(pinValues, x, yy);
  const ghostLines = polyline(ghost.values, x, yy);
  const benchLines = polyline(bench.values, x, yy);
  const illusion = illusionGap(result);
  const dx = (i: number) => (i / (points.length - 1)) * CHART_W;
  const deepest = Math.max(...points.map((p) => p.drawdown), 0.0001);
  const dd = points.map((p, i) => `${dx(i).toFixed(1)},${((p.drawdown / deepest) * DRAWDOWN_H).toFixed(1)}`).join(" ");
  const base = yy(100);
  const first = aligned ? aligned.dates[0] : points[0]!.date;
  const last = aligned ? aligned.dates[aligned.dates.length - 1] : points[points.length - 1]!.date;
  return (
    <figure className="bt-chart">
      <figcaption className="bt-chart-caption">
        <span>수익곡선 (시작 = 100)</span>
        <span className="bt-legend" aria-label="곡선 범례">
          <span data-line="b">{pinned ? "B 지금" : "수익곡선"}</span>
          {pinned && <span data-line="a">A {pinned.name}</span>}
          {ghostLines.length > 0 && <span data-line="ghost">환상 곡선</span>}
          {benchmark && benchLines.length > 0 && <span data-line="bench">{benchmark.name}</span>}
        </span>
        <span className="bt-num">
          {first} ~ {last}
        </span>
      </figcaption>
      <svg className="bt-equity" viewBox={`0 0 ${CHART_W} ${EQUITY_H}`} preserveAspectRatio="none" role="img" aria-label="수익곡선" data-points={points.length} data-pinned={pinned ? pinValues.filter((v) => v !== null).length : undefined}>
        <line x1="0" x2={CHART_W} y1={base} y2={base} className="bt-baseline" />
        {ghostLines.map((line, i) => (
          <polyline key={`g${i}`} points={line} className="bt-equity-ghost" vectorEffect="non-scaling-stroke" />
        ))}
        {benchLines.map((line, i) => (
          <polyline key={`bench${i}`} points={line} className="bt-equity-bench" vectorEffect="non-scaling-stroke" />
        ))}
        {pinLines.map((line, i) => (
          <polyline key={`a${i}`} points={line} className="bt-equity-pin" vectorEffect="non-scaling-stroke" />
        ))}
        {lines.map((line, i) => (
          <polyline key={`b${i}`} points={line} className="bt-equity-line" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {illusion !== null && (
        <p className="bt-muted bt-num" aria-label="환상 곡선과의 차이">
          비용·체결 제약을 끈 환상 곡선보다 {Math.abs(illusion).toFixed(1)}%p {illusion >= 0 ? "낮습니다" : "높습니다"}
        </p>
      )}
      <figcaption className="bt-chart-caption">
        <span>낙폭 (MDD {percent(-result.metrics.maxDrawdown)})</span>
      </figcaption>
      <svg className="bt-drawdown" viewBox={`0 0 ${CHART_W} ${DRAWDOWN_H}`} preserveAspectRatio="none" role="img" aria-label="낙폭">
        <polygon points={`0,0 ${dd} ${CHART_W},0`} className="bt-drawdown-area" />
      </svg>
    </figure>
  );
}

function ComparePanel({ pinned, result, onUnpin }: { pinned: Pinned; result: BacktestResult; onUnpin: () => void }) {
  const rows = metricRows(pinned.result.metrics, result.metrics);
  return (
    <section className="bt-compare" aria-label="A 대 B">
      <div className="bt-compare-head">
        <h2 className="bt-section-title">A 대 B</h2>
        <button type="button" className="bt-tool" onClick={onUnpin}>
          고정 풀기
        </button>
      </div>
      <div className="bt-compare-scroll">
        <table className="bt-compare-table" aria-label="A 대 B 지표">
          <thead>
            <tr>
              <th scope="col">지표</th>
              <th scope="col">A {pinned.name}</th>
              <th scope="col">B 지금</th>
              <th scope="col">B − A</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} data-metric={row.key}>
                <th scope="row">{row.label}</th>
                <td className="bt-num">{row.a}</td>
                <td className="bt-num">{row.b}</td>
                <td className="bt-num" data-verdict={row.verdict ?? undefined}>
                  {row.diff}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}


function Status({ phase, result, cached, failure }: { phase: string; result: BacktestResult | null; cached: boolean; failure: string | null }) {
  if (phase === "failed" && failure) return <p className="bt-banner bt-banner-danger" role="alert">{failure}</p>;
  if (!result) return <p className="bt-muted" role="status">{phase === "running" ? "계산 중…" : "코드를 고치면 바로 다시 계산합니다."}</p>;
  return (
    <>
    <p className="bt-muted bt-num" role="status" data-phase={phase}>
      {phase === "running" ? "다시 계산 중… · " : ""}
      {result.stocks.toLocaleString("ko-KR")}종목 · {result.period} · {result.firstDay ?? "—"} ~ {result.lastDay ?? "—"} · {cached ? "캐시" : `${result.elapsedMs}ms`}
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
  const [claim] = useState(claimIncoming);
  const [source, setSource] = useState(() => {
    const draft = readDraft();
    return claim && claim.previous === draft && claim.incoming.source !== draft ? claim.incoming.source : draft;
  });
  const fresh = claim !== null && claim.incoming.source === source;
  const incoming = fresh ? claim.incoming : null;
  const [history, setHistory] = useState<string[]>(() => (fresh ? [claim.previous] : []));
  const replace = (next: string) => {
    if (next === source) return;
    setHistory((h) => [...h, source].slice(-HISTORY));
    setSource(next);
  };
  const undo = () => {
    const previous = history.at(-1);
    if (previous === undefined) return;
    setHistory((h) => h.slice(0, -1));
    setSource(previous);
  };
  const service = useLanguageService();
  const analysis = useMemo(() => service?.analyze(source) ?? null, [service, source]);
  const strategyInfo = analysis?.ok ? analysis.strategy : null;
  const minute = strategyInfo?.minute ?? false;
  const server = useBacktestRun(source, !minute);
  const [codesText, setCodesText] = useState(readMinuteCodes);
  useEffect(() => writeMinuteCodes(codesText), [codesText]);
  const plan = useMemo(() => (minute && strategyInfo ? planMinute(strategyInfo.period, parseCodes(codesText), strategyInfo.start, strategyInfo.end, kstToday(Date.now())) : null), [minute, strategyInfo, codesText]);
  const minuteRun = useMinuteRun(source, plan);
  const minuteLocated = useMemo(() => (minute && analysis?.ok ? locate(source, analysis.source) : null), [minute, analysis, source]);
  const run = minute
    ? { phase: minuteRun.phase, result: minuteRun.result, cached: false, diagnostics: minuteRun.diagnostics, located: minuteLocated, resultSource: minuteRun.resultSource, failure: minuteRun.failure, adopt: (_: Located) => undefined }
    : server;
  const [caret, setCaret] = useState(0);
  const [completion, setCompletion] = useState<{ items: ScriptEntry[]; active: number }>({ items: [], active: 0 });
  useEffect(() => writeDraft(source), [source]);
  const described = useMemo(() => {
    const chosen = completion.items[completion.active];
    if (chosen) return chosen;
    const name = nameAt(source, caret);
    return name && service ? service.describe(source, name) : null;
  }, [completion, source, caret, service]);
  const current = run.located !== null && run.located.source === source;
  const edit = (next: Located) => {
    run.adopt(next);
    setSource(next.source);
  };
  const diagnostics = analysis ? analysis.diagnostics : run.phase === "invalid" ? run.diagnostics : [];
  const stale = run.phase === "invalid" && run.result !== null;
  const { selected, select } = useTradeSelection(run.result);
  const [pinned, setPinned] = useState<Pinned | null>(null);
  const pinnable = run.result !== null && run.resultSource === source;
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [view, setView] = useState<NarrowView>("result");
  const [resultTab, setResultTab] = useState<ResultTab>("overview");
  const [editorTab, setEditorTab] = useState<EditorTab>("readback");
  const hasErrors = diagnostics.length > 0;
  const [hadErrors, setHadErrors] = useState(hasErrors);
  if (hadErrors !== hasErrors) {
    setHadErrors(hasErrors);
    setEditorTab(editorTabAfter(editorTab, hadErrors, hasErrors));
  }
  const bench = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const focusBeforeAnalyze = useRef<HTMLElement | null>(null);
  useEffect(() => writeLayout(layout), [layout]);
  useEffect(() => {
    if (layout.mode === "analyze") return;
    const target = focusBeforeAnalyze.current;
    focusBeforeAnalyze.current = null;
    if (target?.isConnected && document.activeElement === document.body) target.focus();
  }, [layout.mode]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isModeToggle(event) || (shell.current?.clientWidth ?? 0) < WIDE_MIN) return;
      event.preventDefault();
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) focusBeforeAnalyze.current = document.activeElement;
      setLayout((now) => ({ ...now, mode: now.mode === "write" ? "analyze" : "write" }));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const editorTabs: Array<{ id: EditorTab; label: string }> = [
    { id: "readback", label: "읽은 대로" },
    { id: "errors", label: diagnostics.length > 0 ? `오류 ${diagnostics.length}` : "오류" },
    { id: "help", label: "도움" },
  ];
  const result = run.result;
  return (
    <PageFrame title="백테스트" fullWidth>
      <div className="bt-shell" ref={shell}>
        <div className="bt-bench" data-mode={layout.mode} data-view={view} style={{ "--bt-code-share": `${(layout.split * 100).toFixed(1)}%` } as CSSProperties}>
          <div className="bt-command" role="group" aria-label="명령 띠">
            <StrategyDrawer source={source} result={run.resultSource === source ? run.result : null} onOpen={replace} onPin={(name, pinnedResult) => setPinned({ name, result: pinnedResult })} />
            <PeriodButtons located={run.located} current={current} onSet={(code) => run.located && edit(setPeriod(run.located, code))} />
            <div className="bt-command-status">
              <Status phase={run.phase} result={run.result} cached={run.cached} failure={run.failure} />
            </div>
            <ModeSwitch mode={layout.mode} onMode={(mode) => setLayout((now) => ({ ...now, mode }))} />
            <ViewSwitch view={view} onView={setView} />
          </div>
          <div className="bt-page" ref={bench}>
            <section className="bt-code-pane" aria-label="전략 코드 편집">
              {incoming && (
                <p className="bt-banner bt-banner-warning" role="status">
                  조건식 「{incoming.name}」에서 열었습니다.{incoming.unsupported.length > 0 ? ` 옮기지 못한 것: ${incoming.unsupported.join(" / ")}` : ""}
                </p>
              )}
              <SpeechPanel source={source} canUndo={history.length > 0} onApply={replace} onUndo={undo} />
              <CodeEditor
                source={source}
                onChange={setSource}
                diagnostics={diagnostics}
                service={service}
                onCaret={setCaret}
                completions={completion.items}
                active={completion.active}
                onCompletions={(items, active) => setCompletion({ items, active })}
              />
              <div className="bt-editor-foot">
                <div className="bt-editor-tabs">
                  <TabBar label="편집기 아래" idPrefix="bt-editor" tabs={editorTabs} active={editorTab} onPick={setEditorTab} />
                  <FormatButton service={service} source={source} onFormat={replace} />
                </div>
                <TabPanel idPrefix="bt-editor" id="readback" active={editorTab === "readback"}>
                  <ReadBack analysis={analysis} />
                </TabPanel>
                <TabPanel idPrefix="bt-editor" id="errors" active={editorTab === "errors"}>
                  <Diagnostics diagnostics={diagnostics} />
                </TabPanel>
                <TabPanel idPrefix="bt-editor" id="help" active={editorTab === "help"}>
                  <Description entry={described} />
                </TabPanel>
              </div>
            </section>
            <Splitter split={layout.split} container={bench} onSplit={(split) => setLayout((now) => ({ ...now, split }))} />
            <section className="bt-result-pane" aria-label="백테스트 결과">
              <div className="bt-result-head">
                {result && (
                  <div className="bt-pin-row" data-stale={stale ? "" : undefined}>
                    <Kpis result={result} />
                    <div className="bt-pin-actions">
                      <button type="button" className="bt-tool" aria-controls="bt-result-panel-analysis" onClick={() => setResultTab("analysis")}>
                        지표 더 보기
                      </button>
                      <button type="button" className="bt-tool" disabled={!pinnable} onClick={() => setPinned({ name: nameOf(source), result })} title="지금 결과를 A로 고정하고 이후 편집과 비교">
                        A로 고정
                      </button>
                    </div>
                  </div>
                )}
                {result?.benchmark && <Versus benchmark={result.benchmark} stale={stale} />}
                <ParamStrip located={run.located} current={current} onSet={(id, value) => run.located && edit(setParamValue(run.located, id, value))} />
              </div>
              <div className="bt-result-body">
                {stale && (
                  <p className="bt-banner bt-banner-warning" role="note">
                    코드에 오류가 있어 마지막으로 통과한 결과를 보여 주는 중입니다
                  </p>
                )}
                <TabBar label="결과 보기" idPrefix="bt-result" tabs={resultTabs(minute)} active={resultTab} onPick={setResultTab} />
                <div className="bt-result" data-stale={stale ? "" : undefined}>
                  <TabPanel idPrefix="bt-result" id="overview" active={resultTab === "overview"}>
                    {result ? (
                      <>
                        {pinned && <ComparePanel pinned={pinned} result={result} onUnpin={() => setPinned(null)} />}
                        <EquityChart result={result} pinned={pinned} />
                        <MonthlyTable months={result.monthly} />
                      </>
                    ) : (
                      <Waiting minute={minute} />
                    )}
                  </TabPanel>
                  <TabPanel idPrefix="bt-result" id="trades" active={resultTab === "trades"} className="bt-trades-split">
                    {result ? <TradesTab result={result} minute={minute} source={run.resultSource} selected={selected} onSelect={select} /> : <Waiting minute={minute} />}
                  </TabPanel>
                  <TabPanel idPrefix="bt-result" id="analysis" active={resultTab === "analysis"}>
                    {result ? <MetricSheet result={result} /> : <Waiting minute={minute} />}
                  </TabPanel>
                  <TabPanel idPrefix="bt-result" id="tuning" active={resultTab === "tuning"}>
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
                    {run.located && !minute && (
                      <SweepPanel
                        source={source}
                        params={run.located.params}
                        current={current}
                        onApply={(x, y) => {
                          if (!run.located) return;
                          const moved = setParamValue(run.located, x.id, x.value);
                          edit(y ? setParamValue(moved, y.id, y.value) : moved);
                        }}
                      />
                    )}
                    {!plan && !run.located && <p className="bt-muted">코드를 한 번 돌리면 감도 지도를 쓸 수 있습니다.</p>}
                  </TabPanel>
                  <TabPanel idPrefix="bt-result" id="checks" active={resultTab === "checks"}>
                    {result ? <CheckList checks={checksOf(result)} /> : <Waiting minute={minute} />}
                  </TabPanel>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </PageFrame>
  );
}

function Waiting({ minute }: { minute: boolean }) {
  return <p className="bt-muted">{minute ? "분봉 전략은 자료 탭에서 분봉을 받으면 돌아갑니다." : "결과가 나오면 여기에 보입니다."}</p>;
}

function TradesTab({ result, minute, source, selected, onSelect }: { result: BacktestResult; minute: boolean; source: string | null; selected: BacktestTrade | null; onSelect: (trade: BacktestTrade) => void }) {
  const noParams = useMemo(() => [], []);
  return (
    <>
      <TradesTable result={result} selected={selected} onSelect={onSelect} />
      {!minute && (selected && source !== null ? <TracePanel source={source} params={noParams} trade={selected} trades={result.trades} /> : <p className="bt-muted bt-trace-empty">거래 줄을 고르면 이 자리에 타점 차트가 나옵니다.</p>)}
    </>
  );
}
