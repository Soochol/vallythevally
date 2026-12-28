import { useMemo, useState } from "react";
import type { BacktestDiagnostic } from "../../api/generated/BacktestDiagnostic";
import type { StrategyOrigin } from "../../api/generated/StrategyOrigin";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { ChevronIcon, MoreIcon } from "../../ui/icons";
import type { ScriptAnalysis } from "../../wasm/script/script";
import { EmptyState, Skeleton } from "../overlay/State";
import { PhoneHeaderPortal } from "../phone-shell/headerPortal";
import { usePhoneViews } from "../phone-shell/phoneViews";
import {
  formatNumber,
  locate,
  setParamValue,
  setPeriod,
  setStart,
  type Located,
  type LocatedParam,
  type PeriodCode,
} from "./codeText";
import { direction, formatPercent, formatPoints, formatRatio } from "./compare";
import type { Curves, Focus } from "./curves";
import { findTradeIndex } from "./diagnostics";
import type { SpeechMode } from "./offline";
import { EquityChart } from "./EquityChart";
import { CloseBuyNotice } from "./report/CloseBuyNotice";
import { fillTimesOf } from "./report/fillTimes";
import {
  PhoneBacktestMetricsSheet,
  PhoneBacktestMoreSheet,
  PhoneBacktestSignalSheet,
  PhoneBacktestStrategySheet,
  PhoneBacktestTradeSheet,
} from "./PhoneBacktestSheets";
import type { ExperimentRun } from "./runs";
import { reasonText } from "./trades";
import type { RunPhase } from "./useBacktestRun";
import { LIGHT_LABEL, type VerdictReport } from "./verdict";
import type { CandidatesState } from "./VerdictPanel";
import type { WindowReturn } from "./workbench";

export type PhoneBacktestTab = "result" | "trades" | "params";

const PHONE_BACKTEST_VIEWS: readonly { readonly id: PhoneBacktestTab; readonly label: string }[] = [
  { id: "result", label: "결과" },
  { id: "trades", label: "거래" },
  { id: "params", label: "조건" },
];

export type PhoneBacktestSheet =
  | { readonly kind: "strategy" }
  | { readonly kind: "more" }
  | { readonly kind: "signal"; readonly id: string }
  | { readonly kind: "trade"; readonly index: number }
  | { readonly kind: "metrics" }
  | null;

export interface PhoneBacktestViewProps {
  readonly activeName: string;
  readonly source: string;
  readonly origin?: StrategyOrigin;
  readonly phase: RunPhase;
  readonly result: BacktestResult | null;
  readonly resultSource: string | null;
  readonly located: Located | null;
  readonly approximate: boolean;
  readonly current: boolean;
  readonly stale: boolean;
  readonly failure: string | null;
  readonly diagnostics: ReadonlyArray<Pick<BacktestDiagnostic, "line" | "col" | "category" | "message">>;
  readonly verdictReport: VerdictReport | null;
  readonly curves: Curves | null;
  readonly focus: Focus;
  readonly windows: readonly WindowReturn[];
  readonly runs: readonly ExperimentRun[];
  readonly minute: boolean;
  readonly pinnable: boolean;
  readonly canUndo: boolean;
  readonly candidatesState: CandidatesState;
  readonly onFocus: (focus: Focus) => void;
  readonly onPickSource: (source: string, kind: SpeechMode | "open", origin?: StrategyOrigin) => void;
  readonly onUndo: () => void;
  readonly onApplyEdit: (located: Located) => void;
  readonly onApplyParamsAndRun: (located: Located) => void;
  readonly onRerun: () => void;
  readonly onRecordRun: () => void;
  readonly onOpenRun: (run: ExperimentRun) => void;
  readonly onLoadCandidates: () => void;
  readonly onCloseCandidates: () => void;
}

export interface PhoneBacktestScreenProps {
  readonly activeName: string;
  readonly source: string;
  readonly origin?: StrategyOrigin;
  readonly analysis: ScriptAnalysis | null;
  readonly run: {
    readonly phase: RunPhase;
    readonly resultSource: string | null;
    readonly located: Located | null;
    readonly failure: string | null;
  };
  readonly serverPending: boolean;
  readonly result: BacktestResult | null;
  readonly stale: boolean;
  readonly diagnostics: ReadonlyArray<Pick<BacktestDiagnostic, "line" | "col" | "category" | "message">>;
  readonly verdictReport: VerdictReport | null;
  readonly curves: Curves | null;
  readonly focus: Focus;
  readonly windows: readonly WindowReturn[];
  readonly runs: readonly ExperimentRun[];
  readonly minute: boolean;
  readonly pinnable: boolean;
  readonly canUndo: boolean;
  readonly candidatesState: CandidatesState;
  readonly onFocus: (focus: Focus) => void;
  readonly onPickSource: (source: string, kind: SpeechMode | "open", origin?: StrategyOrigin) => void;
  readonly onUndo: () => void;
  readonly onEdit: (located: Located) => void;
  readonly onTune: (located: Located) => void;
  readonly onRunNow: () => void;
  readonly onLoadMinute: () => void;
  readonly onRecordRun: () => void;
  readonly onOpenRun: (run: ExperimentRun) => void;
  readonly onLoadCandidates: () => void;
  readonly onCloseCandidates: () => void;
}

export function PhoneBacktestScreen({
  analysis,
  run,
  serverPending,
  minute,
  source,
  onEdit,
  onTune,
  onRunNow,
  onLoadMinute,
  ...rest
}: PhoneBacktestScreenProps) {
  const phoneLocated = run.located ?? (analysis?.ok ? locate(source, analysis.source) : null);
  const phoneCurrent = phoneLocated !== null && phoneLocated.source === source;
  const triggerRun = () => {
    if (!minute) onRunNow();
    else onLoadMinute();
  };
  return (
    <PhoneBacktestView
      {...rest}
      source={source}
      phase={run.phase}
      resultSource={run.resultSource}
      located={phoneLocated}
      approximate={analysis?.ok ? fillTimesOf(analysis.summary).buyAt === "close" : false}
      current={phoneCurrent}
      failure={minute || !serverPending ? run.failure : null}
      minute={minute}
      onApplyEdit={onEdit}
      onApplyParamsAndRun={(nextLocated) => {
        onTune(nextLocated);
        triggerRun();
      }}
      onRerun={triggerRun}
    />
  );
}

function paramStep(param: LocatedParam): number {
  if (param.step !== null && param.step !== undefined) return param.step;
  if (Number.isInteger(param.low) && Number.isInteger(param.high) && Number.isInteger(param.value)) {
    return 1;
  }
  return (param.high - param.low) / 100;
}

export function PhoneBacktestView({
  activeName,
  source,
  origin,
  phase,
  result,
  resultSource,
  located,
  approximate,
  current,
  stale,
  failure,
  diagnostics,
  verdictReport,
  curves,
  focus,
  windows,
  runs,
  minute,
  pinnable,
  canUndo,
  candidatesState,
  onFocus,
  onPickSource,
  onUndo,
  onApplyEdit,
  onApplyParamsAndRun,
  onRerun,
  onRecordRun,
  onOpenRun,
  onLoadCandidates,
  onCloseCandidates,
}: PhoneBacktestViewProps) {
  const [activeTab, setActiveTab] = useState<PhoneBacktestTab>("result");
  usePhoneViews({
    label: "백테스트 보기",
    items: PHONE_BACKTEST_VIEWS,
    activeId: activeTab,
    onSelect: (id) => {
      const next = PHONE_BACKTEST_VIEWS.find((view) => view.id === id);
      if (next) setActiveTab(next.id);
    },
  });
  const [sheet, setSheet] = useState<PhoneBacktestSheet>(null);
  const [draft, setDraft] = useState<{ readonly baseSource: string; readonly located: Located } | null>(null);

  const activeLocated = draft !== null && draft.baseSource === source ? draft.located : located;
  const previewSource = activeLocated?.source ?? source;
  const params = activeLocated?.params ?? [];

  const activeSignal = useMemo(() => {
    if (sheet?.kind !== "signal" || verdictReport === null) return null;
    return verdictReport.signals.find((sig) => sig.key === sheet.id) ?? null;
  }, [sheet, verdictReport]);

  const activeTrade = useMemo(() => {
    if (sheet?.kind !== "trade" || result === null) return null;
    return result.trades[sheet.index] ?? null;
  }, [sheet, result]);

  const passedCount = useMemo(
    () => (verdictReport ? verdictReport.signals.filter((sig) => sig.tone === "ok").length : 0),
    [verdictReport],
  );

  const handleParamChange = (paramId: number, value: number) => {
    if (activeLocated === null) return;
    const next = setParamValue(activeLocated, paramId, value);
    setDraft({ baseSource: source, located: next });
  };

  const handleSetPeriod = (code: PeriodCode) => {
    if (activeLocated === null) return;
    const next = setPeriod(activeLocated, code);
    setDraft(null);
    onApplyEdit(next);
  };

  const handleSetStart = (start: string | null) => {
    if (activeLocated === null) return;
    const next = setStart(activeLocated, start);
    setDraft(null);
    onApplyEdit(next);
  };

  const handleSelectDiagnosticTrade = (colIndex: number) => {
    if (result === null) return;
    const matched = findTradeIndex(result, colIndex);
    if (matched >= 0) {
      setSheet({ kind: "trade", index: matched });
    }
  };

  const handleRerun = () => {
    if (activeLocated !== null && activeLocated.source !== source) {
      setDraft(null);
      onApplyParamsAndRun(activeLocated);
    } else {
      onRerun();
    }
    setActiveTab("result");
  };

  const totalReturn = result ? result.metrics.totalReturn : null;
  const maxDrawdown = result ? -result.metrics.maxDrawdown : null;
  const winRate = result ? result.metrics.positionWinRate : null;
  const profitFactor = result ? result.metrics.profitFactor : null;
  const benchmark = result?.benchmark ?? null;

  return (
    <div className="phone-shell-screen phone-bt-root" data-testid="backtest-page">
      <PhoneHeaderPortal
        owner="backtest"
        titleSlot={
          <button
            type="button"
            className="phone-bt-strategy-btn"
            aria-haspopup="dialog"
            data-testid="phone-bt-strategy-trigger"
            onClick={() => setSheet({ kind: "strategy" })}
          >
            <span className="phone-bt-strategy-name">{activeName}</span>
            <ChevronIcon size={16} />
          </button>
        }
        actions={
          <button
            type="button"
            className="phone-shell-icon-btn"
            aria-label="전략 더 보기"
            aria-haspopup="dialog"
            data-testid="phone-bt-more-trigger"
            onClick={() => setSheet({ kind: "more" })}
          >
            <MoreIcon size={20} />
          </button>
        }
      />

      <div className="phone-shell-scroll">
        <div className="phone-bt-body">
          {phase === "failed" && failure && (
            <p className="phone-bt-banner phone-bt-banner-danger" role="alert">
              {failure}
            </p>
          )}
          {stale && (
            <p className="phone-bt-banner phone-bt-banner-warn" role="note">
              {diagnostics.length > 0 ? "코드에 오류가 있어 마지막으로 통과한 결과를 보여 주는 중입니다" : "고치기 전 결과를 보여 주는 중입니다"}
            </p>
          )}
          {diagnostics.length > 0 && !stale && (
            <p className="phone-bt-banner phone-bt-banner-danger" role="alert">
              {`${diagnostics[0]!.line}줄 ${diagnostics[0]!.col}칸 · ${diagnostics[0]!.message}`}
            </p>
          )}

          {activeTab === "result" && (
            <>
              {result && verdictReport ? (
                <>
                  <section className="phone-bt-verdict-box">
                    <div className="phone-bt-verdict-top">
                      <span
                        className="phone-bt-dot"
                        data-tone={verdictReport.light}
                        aria-hidden="true"
                      />
                      <h1 className="phone-bt-verdict-text" data-testid="phone-bt-verdict">
                        {verdictReport.headline}
                      </h1>
                    </div>
                    <p className="phone-bt-verdict-sub">
                      {`${LIGHT_LABEL[verdictReport.light]} · 통과 ${passedCount}/${verdictReport.signals.length} · ${result.firstDay ?? "—"} ~ ${result.lastDay ?? "—"} · ${result.tradeCount.toLocaleString("ko-KR")}건`}
                    </p>
                  </section>

                  {approximate && <CloseBuyNotice />}

                  <dl className="phone-bt-kpis" data-testid="phone-bt-kpis">
                    <div className="phone-bt-kpi" data-kpi="total">
                      <dt>총수익률</dt>
                      <dd data-dir={direction(totalReturn)}>{formatPercent(totalReturn)}</dd>
                    </div>
                    <div className="phone-bt-kpi" data-kpi="mdd">
                      <dt>최대 낙폭</dt>
                      <dd data-dir={direction(maxDrawdown)}>{formatPercent(maxDrawdown)}</dd>
                    </div>
                    <div className="phone-bt-kpi" data-kpi="win">
                      <dt>승률</dt>
                      <dd>{formatPercent(winRate, 0)}</dd>
                    </div>
                    <div className="phone-bt-kpi" data-kpi="pf">
                      <dt>수익 팩터</dt>
                      <dd>{formatRatio(profitFactor)}</dd>
                    </div>
                  </dl>

                  {curves && (
                    <section className="phone-bt-equity-card" data-testid="phone-bt-equity">
                      <EquityChart curves={curves} focus={focus} onFocus={onFocus} />
                      {benchmark && (
                        <p className="phone-bt-bench-line" data-testid="phone-bt-bench-line">
                          {`전략 ${formatPercent(totalReturn)} · ${benchmark.name} ${formatPercent(benchmark.totalReturn)} · 차이 ${
                            benchmark.excessReturn !== null ? formatPoints(benchmark.excessReturn) : "—"
                          }`}
                        </p>
                      )}
                    </section>
                  )}

                  <section aria-label="검증 6개">
                    <h2 className="phone-bt-sec-title">검증 6개</h2>
                    <div className="phone-bt-checks" data-testid="phone-bt-checks">
                      {verdictReport.signals.map((sig) => (
                        <button
                          key={sig.key}
                          type="button"
                          className="phone-bt-check-row"
                          data-signal={sig.key}
                          onClick={() => setSheet({ kind: "signal", id: sig.key })}
                        >
                          <span className="phone-bt-dot" data-tone={sig.tone} aria-hidden="true" />
                          <span className="phone-bt-check-name">{sig.title}</span>
                          <span className="phone-bt-check-val">{sig.value}</span>
                        </button>
                      ))}
                    </div>
                  </section>

                  <div className="phone-bt-action-row">
                    <button
                      type="button"
                      className="phone-bt-sec-btn"
                      onClick={() => setSheet({ kind: "metrics" })}
                    >
                      전체 지표 보기
                    </button>
                    {!minute && (
                      <button
                        type="button"
                        className="phone-bt-sec-btn"
                        disabled={!current || candidatesState.status === "loading"}
                        onClick={onLoadCandidates}
                      >
                        {candidatesState.status === "loading" ? "후보 조회 중" : "오늘의 후보 보기"}
                      </button>
                    )}
                  </div>

                  {candidatesState.status !== "idle" && (
                    <section className="phone-bt-candidates-card" aria-label="최근 진입 후보">
                      <div className="phone-bt-candidates-top">
                        <h3 className="phone-bt-sec-title">최근 진입 후보</h3>
                        <button type="button" className="phone-bt-opt-btn" onClick={onCloseCandidates}>
                          닫기
                        </button>
                      </div>
                      {candidatesState.status === "loading" && (
                        <p className="phone-bt-caption">마지막 봉 진입 후보를 계산하고 있습니다.</p>
                      )}
                      {candidatesState.status === "error" && (
                        <p className="phone-bt-banner phone-bt-banner-danger" role="alert">
                          {candidatesState.message}
                        </p>
                      )}
                      {candidatesState.status === "ready" &&
                        (candidatesState.data.candidates.length === 0 ? (
                          <p className="phone-bt-caption">진입 신호가 뜬 종목이 없습니다.</p>
                        ) : (
                          <ul className="phone-bt-candidates-list">
                            {candidatesState.data.candidates.map((item, idx) => (
                              <li key={item.code} className="phone-bt-candidate-item">
                                <span>{`${idx + 1}. ${item.name || item.code}`}</span>
                                <span className="phone-bt-caption">{item.code}</span>
                              </li>
                            ))}
                          </ul>
                        ))}
                    </section>
                  )}
                </>
              ) : phase === "running" || phase === "idle" ? (
                <Skeleton label="백테스트 결과를 계산하는 중" rows={6} />
              ) : (
                <EmptyState
                  kind="none"
                  title={
                    minute
                      ? "분봉 전략은 PC에서 분봉을 불러와 실행합니다"
                      : "실행 결과가 없습니다"
                  }
                />
              )}
            </>
          )}

          {activeTab === "trades" && (
            <>
              {result && result.trades.length > 0 ? (
                <div className="phone-bt-trade-list" data-testid="phone-bt-trade-list">
                  {result.trades.map((trade, index) => {
                    const ret = trade.returnPct;
                    return (
                      <button
                        key={`${trade.code}-${trade.entryDate}-${index}`}
                        type="button"
                        className="phone-bt-trade-row"
                        data-testid="phone-bt-trade-row"
                        onClick={() => setSheet({ kind: "trade", index })}
                      >
                        <span className="phone-bt-trade-left">
                          <span className="phone-bt-trade-name">{trade.name || trade.code}</span>
                          <span className="phone-bt-trade-sub">
                            {`${trade.entryDate} ~ ${trade.exitDate ?? "보유 중"} · ${reasonText(trade)}`}
                          </span>
                        </span>
                        <span className="phone-bt-trade-ret" data-dir={direction(ret)}>
                          {ret === null ? "—" : `${ret > 0 ? "+" : ""}${ret.toFixed(2)}%`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <EmptyState kind="none" title="거래 내역이 없습니다" />
              )}
            </>
          )}

          {activeTab === "params" && (
            <>
              <pre className="phone-bt-code" data-testid="phone-bt-readonly-code">
                {previewSource}
              </pre>
              <p className="phone-bt-caption">
                코드는 PC에서 고칠 수 있습니다. 여기서는 값만 바꿉니다.
              </p>

              <div className="phone-bt-params" data-testid="phone-bt-params">
                {params.length === 0 ? (
                  <p className="phone-bt-caption">조절할 파라미터가 없습니다.</p>
                ) : (
                  params.map((param) => {
                    const label = param.label || param.name || `param ${param.id + 1}`;
                    const step = paramStep(param);
                    return (
                      <label key={param.id} className="phone-bt-param-card">
                        <span className="phone-bt-param-top">
                          <span className="phone-bt-param-name">{label}</span>
                          <span className="phone-bt-param-val">{formatNumber(param.value)}</span>
                        </span>
                        <input
                          type="range"
                          className="phone-bt-param-slider"
                          aria-label={label}
                          min={param.low}
                          max={param.high}
                          step={step}
                          value={param.value}
                          onChange={(event) => handleParamChange(param.id, Number(event.target.value))}
                        />
                      </label>
                    );
                  })
                )}
              </div>

              <button
                type="button"
                className="phone-bt-rerun-btn"
                data-testid="phone-bt-rerun"
                disabled={phase === "running"}
                onClick={handleRerun}
              >
                {phase === "running" ? "계산 중" : "다시 돌리기"}
              </button>
            </>
          )}
        </div>
      </div>

      <PhoneBacktestStrategySheet
        open={sheet?.kind === "strategy"}
        activeName={activeName}
        onClose={() => setSheet(null)}
        onPickSource={onPickSource}
      />

      <PhoneBacktestMoreSheet
        open={sheet?.kind === "more"}
        source={previewSource}
        origin={origin}
        located={activeLocated}
        current={current}
        result={result}
        runs={runs}
        pinnable={pinnable}
        canUndo={canUndo}
        onClose={() => setSheet(null)}
        onSetPeriod={handleSetPeriod}
        onSetStart={handleSetStart}
        onPickSource={onPickSource}
        onUndo={onUndo}
        onRecordRun={onRecordRun}
        onOpenRun={onOpenRun}
        onOpenMetrics={() => setSheet({ kind: "metrics" })}
      />

      <PhoneBacktestSignalSheet
        signal={activeSignal}
        report={verdictReport}
        windows={windows}
        benchName={benchmark?.name ?? null}
        onClose={() => setSheet(null)}
      />

      <PhoneBacktestTradeSheet
        trade={activeTrade}
        result={result}
        source={resultSource}
        minute={minute}
        onSelectTrade={handleSelectDiagnosticTrade}
        onClose={() => setSheet(null)}
      />

      <PhoneBacktestMetricsSheet
        open={sheet?.kind === "metrics"}
        result={result}
        onClose={() => setSheet(null)}
      />
    </div>
  );
}
