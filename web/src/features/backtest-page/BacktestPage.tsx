import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type UIEvent } from "react";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import type { BacktestDiagnostic } from "../../api/generated/BacktestDiagnostic";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { PageFrame } from "../pages/PageFrame";
import type { ScriptAnalysis, ScriptEntry } from "../../wasm/script/script";
import { formatNumber, highlightLine, locate, periodIn, setParamValue, setPeriod, setStart, SPANS, startFor, startIn, TOOLBAR_PERIODS, type Located, type PeriodCode } from "./codeText";
import { accept, caretPosition, nameAt, prefixAt } from "./completion";
import { useLanguageService, type LanguageService } from "./languageService";
import { TracePanel, TradesTable, useTradeSelection } from "./BacktestDetails";
import { ALL, curvesOf, focusFits, inMonth, monthOf, type Focus } from "./curves";
import { DEFAULT_VIEW, reasonCounts, tradeKey, viewTrades, type TradeView } from "./trades";
import { EquityChart } from "./EquityChart";
import { MonthlyHeatmap } from "./MonthlyHeatmap";
import { TradeDiagnostics } from "./TradeDiagnostics";
import { tradeAt } from "./diagnostics";
import { claimIncoming } from "./fromScreen";
import { readDraft, writeDraft } from "./draft";
import { SpeechPanel } from "./SpeechPanel";
import { StrategyDrawer } from "./StrategyDrawer";
import { SweepPanel } from "./SweepPanel";
import { kpiChanges, kpis, metricRows, type Pinned } from "./compare";
import { versus } from "./benchmark";
import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import { nameOf } from "./drawer";
import { useBacktestRun, type RunPhase } from "./useBacktestRun";
import { MinutePanel } from "./minute/MinutePanel";
import { kstToday, parseCodes, planMinute } from "./minute/limits";
import { useMinuteRun } from "./minute/useMinuteRun";
import { CheckList, LayoutSwitch, MetricsDrawer, Splitter, TabBar, TabPanel, VerdictStrip, ViewSwitch, WindowReturns } from "./Workbench";
import { BADGE_LABEL, checksOf, editorTabAfter, PARAMS_IN_STRIP, readAutoRun, readLayout, RESULT_TABS, RUN_LIMIT_MS, WIDE_MIN, windowReturns, writeAutoRun, writeLayout, type EditorTab, type Layout, type NarrowView, type ResultTab } from "./workbench";
import { isTypingTarget } from "../../lib/typingTarget";
import { useSelectionStore } from "../../stores/selection";
import { KeySheet, TemplateGallery } from "./Guides";
import { keyAction, keysBlocked } from "./keys";
import { GROUP_LABEL, TEMPLATES } from "./templates";
import "./backtestPage.css";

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
          if (event.defaultPrevented) return;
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

function ParamStrip({ located, startedFrom, current, onSet }: { located: Located | null; startedFrom: Located | null; current: boolean; onSet: (id: number, value: number) => void }) {
  const [open, setOpen] = useState(false);
  const keyOf = (param: Located["params"][number]) => `${param.id}|${param.name ?? ""}|${param.low}|${param.high}`;
  const defaults = new Map(startedFrom?.params.map((param) => [keyOf(param), param.value] as const));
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
        const initial = defaults.get(keyOf(param)) ?? param.value;
        return (
          <div key={param.id} className="bt-param">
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
  const [pinned, setPinned] = useState<Pinned | null>(null);
  const [focus, setFocus] = useState<Focus>(ALL);
  const [drawerRunning, setDrawerRunning] = useState(false);
  const pinnable = run.result !== null && run.resultSource === source && !drawerRunning;
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [view, setView] = useState<NarrowView>("result");
  const [resultTab, setResultTab] = useState<ResultTab>("perf");
  const [editorTab, setEditorTab] = useState<EditorTab>("readback");
  const hasErrors = diagnostics.length > 0;
  const [hadErrors, setHadErrors] = useState(hasErrors);
  if (hadErrors !== hasErrors) {
    setHadErrors(hasErrors);
    setEditorTab(editorTabAfter(editorTab, hadErrors, hasErrors));
  }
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
    if (pinnable && run.result) setPinned({ name: nameOf(source), result: run.result });
  };
  const format = () => {
    const formatted = service?.format(source);
    if (!formatted?.ok || formatted.text === source) return;
    setCompletion({ items: [], active: 0 });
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
  const editorTabs: Array<{ id: EditorTab; label: string }> = [
    { id: "readback", label: "읽은 대로" },
    { id: "errors", label: diagnostics.length > 0 ? `오류 ${diagnostics.length}` : "오류" },
    { id: "help", label: "도움" },
  ];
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
  const result = run.result;
  const checks = useMemo(() => (result ? checksOf(result) : null), [result]);
  const windows = useMemo(() => (result ? windowReturns(result) : []), [result]);
  const curves = useMemo(() => (result ? curvesOf(result, pinned) : null), [result, pinned]);
  const [fittedFor, setFittedFor] = useState({ result, pinned });
  if (fittedFor.result !== result || fittedFor.pinned !== pinned) {
    setFittedFor({ result, pinned });
    if (result && curves && !focusFits(focus, curves.dates, result.monthly)) setFocus(ALL);
  }
  const activeName = nameOf(source);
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
              <StrategyDrawer source={source} result={run.resultSource === source ? run.result : null} onOpen={replace} onPin={(name, pinnedResult) => setPinned({ name, result: pinnedResult })} onRunning={setDrawerRunning} saver={saver} />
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
              <RailLibrary activeName={activeName} onPick={replace} onOpenGallery={() => setDialog("templates")} />
            </aside>
            <div className="bt-page" ref={splitBox}>
              <section className="bt-code-pane" aria-label="전략 코드 편집">
                {incoming && (
                  <p className="bt-banner bt-banner-warning" role="status">
                    조건식 「{incoming.name}」에서 열었습니다.{incoming.unsupported.length > 0 ? ` 옮기지 못한 것: ${incoming.unsupported.join(" / ")}` : ""}
                  </p>
                )}
                <SpeechPanel source={source} canUndo={history.length > 0} onApply={replace} onUndo={undo} />
                <CodeEditor
                  source={source}
                  onChange={(text) => {
                    forgetTuning();
                    setSource(text);
                  }}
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
                    <button type="button" className="bt-tool" disabled={!service} onClick={format}>
                      서식 맞추기
                    </button>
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
              <Splitter split={layout.split} container={splitBox} onSplit={(split) => setLayout((now) => ({ ...now, split }))} />
              <section className="bt-result-pane" aria-label="백테스트 결과">
                <div className="bt-result-head" ref={head}>
                  {checks && <VerdictStrip checks={checks} stale={stale} onOpenVerify={() => setResultTab("verify")} />}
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
                  <ParamStrip located={run.located} startedFrom={tunedFrom?.located ?? null} current={current} onSet={(id, value) => run.located && tune(setParamValue(run.located, id, value))} />
                </div>
                <div className="bt-result-body">
                  {stale && (
                    <p className="bt-banner bt-banner-warning" role="note">
                      코드에 오류가 있어 마지막으로 통과한 결과를 보여 주는 중입니다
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
                          {pinned && <ComparePanel pinned={pinned} result={result} onUnpin={() => setPinned(null)} />}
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
                      {result && checks ? (
                        <>
                          <CheckList checks={checks} />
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
                          <WindowReturns windows={windows} benchName={result.benchmark?.name ?? null} />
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
