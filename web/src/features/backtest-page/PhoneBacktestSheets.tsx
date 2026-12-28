import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { BacktestParamValue } from "../../api/generated/BacktestParamValue";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import type { BacktestTrade } from "../../api/generated/BacktestTrade";
import type { StrategyOrigin } from "../../api/generated/StrategyOrigin";
import type { StrategySummary } from "../../api/generated/StrategySummary";
import { ApiRequestError } from "../../api/http";
import { fetchStrategy, saveStrategy } from "../../api/strategies";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import { TracePanel } from "./BacktestDetails";
import {
  periodIn,
  SPANS,
  startFor,
  startIn,
  TOOLBAR_PERIODS,
  type Located,
  type PeriodCode,
} from "./codeText";
import { direction } from "./compare";
import { nameOf, newId, nextRevision, readOpened, runOf, writeOpened } from "./drawer";
import { kstToday } from "./minute/limits";
import type { ExperimentRun } from "./runs";
import { hasNoTrades } from "./report/headline";
import { SpeechPanel } from "./SpeechPanel";
import type { SpeechMode } from "./offline";
import { strategiesQuery } from "./strategiesQuery";
import { GROUP_LABEL, TEMPLATES } from "./templates";
import { TradeDiagnostics } from "./TradeDiagnostics";
import { reasonText } from "./trades";
import { LIGHT_LABEL, SIGNAL_TONE_LABEL, type VerdictReport, type VerdictSignal } from "./verdict";
import { NeighborGrid } from "./VerdictPanel";
import { CheckList, MetricSheet, WindowReturns } from "./Workbench";
import type { WindowReturn } from "./workbench";
import { object } from "../../lib/josa";

const EMPTY_PARAMS: BacktestParamValue[] = [];
const NO_STRATEGIES: readonly StrategySummary[] = [];

function formatPrice(value: number | null): string {
  return value === null ? "—" : `${Math.round(value).toLocaleString("ko-KR")}원`;
}

function savedSummaryText(summary: StrategySummary): string {
  const run = summary.lastRun;
  if (!run) return "실행 기록 없음";
  const cagr = run.cagr !== null && Number.isFinite(run.cagr) ? `${(run.cagr * 100).toFixed(1)}%` : "—";
  const mdd = Number.isFinite(run.maxDrawdown) ? `${(-run.maxDrawdown * 100).toFixed(1)}%` : "—";
  return `연 ${cagr} · 낙폭 ${mdd} · 거래 ${run.trades.toLocaleString("ko-KR")}건`;
}

export interface PhoneBacktestStrategySheetProps {
  readonly open: boolean;
  readonly activeName: string;
  readonly onClose: () => void;
  readonly onPickSource: (source: string, kind: SpeechMode | "open", origin?: StrategyOrigin) => void;
}

export function PhoneBacktestStrategySheet({
  open,
  activeName,
  onClose,
  onPickSource,
}: PhoneBacktestStrategySheetProps) {
  const { data: savedList = NO_STRATEGIES } = useQuery({ ...strategiesQuery, enabled: open });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  useEffect(() => {
    if (open) setLoadError(null);
  }, [open]);

  const handleOpenSaved = async (summary: StrategySummary) => {
    setOpeningId(summary.id);
    setLoadError(null);
    try {
      const strategy = await fetchStrategy(summary.id);
      onPickSource(strategy.source, "open", strategy.origin);
      writeOpened({ id: strategy.id, revision: strategy.revision, source: strategy.source, origin: strategy.origin });
      onClose();
    } catch (error: unknown) {
      setLoadError(error instanceof ApiRequestError ? error.message : "전략을 열지 못했습니다");
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <PhoneBottomSheet
      open={open}
      ariaLabel="전략 선택"
      title="전략 선택"
      testId="phone-bt-strategy-sheet"
      onClose={onClose}
    >
      {loadError && <p className="phone-bt-banner phone-bt-banner-danger">{loadError}</p>}

      {savedList.length > 0 && (
        <div className="phone-bt-sheet-group">
          <span className="phone-bt-sheet-label">저장한 전략</span>
          <div className="phone-bt-sheet-list">
            {savedList.map((item) => (
              <button
                key={item.id}
                type="button"
                className="phone-bt-sheet-item"
                aria-current={activeName === item.name ? "true" : undefined}
                disabled={openingId === item.id}
                onClick={() => void handleOpenSaved(item)}
              >
                <span className="phone-bt-sheet-item-title">{item.name}</span>
                <span className="phone-bt-sheet-item-sub">{savedSummaryText(item)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="phone-bt-sheet-group">
        <span className="phone-bt-sheet-label">템플릿</span>
        <div className="phone-bt-sheet-list">
          {TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              className="phone-bt-sheet-item"
              aria-current={activeName === template.name ? "true" : undefined}
              onClick={() => {
                onPickSource(template.source, "new");
                onClose();
              }}
            >
              <span className="phone-bt-sheet-item-title">{template.name}</span>
              <span className="phone-bt-sheet-item-sub">
                {`${GROUP_LABEL[template.group]} · ${template.summary}`}
              </span>
            </button>
          ))}
        </div>
      </div>
    </PhoneBottomSheet>
  );
}

export interface PhoneBacktestMoreSheetProps {
  readonly open: boolean;
  readonly source: string;
  readonly origin?: StrategyOrigin;
  readonly located: Located | null;
  readonly current: boolean;
  readonly result: BacktestResult | null;
  readonly runs: readonly ExperimentRun[];
  readonly pinnable: boolean;
  readonly canUndo: boolean;
  readonly onClose: () => void;
  readonly onSetPeriod: (code: PeriodCode) => void;
  readonly onSetStart: (start: string | null) => void;
  readonly onPickSource: (source: string, kind: SpeechMode | "open", origin?: StrategyOrigin) => void;
  readonly onUndo: () => void;
  readonly onRecordRun: () => void;
  readonly onOpenRun: (run: ExperimentRun) => void;
  readonly onOpenMetrics: () => void;
}

export function PhoneBacktestMoreSheet({
  open,
  source,
  origin,
  located,
  current,
  result,
  runs,
  pinnable,
  canUndo,
  onClose,
  onSetPeriod,
  onSetStart,
  onPickSource,
  onUndo,
  onRecordRun,
  onOpenRun,
  onOpenMetrics,
}: PhoneBacktestMoreSheetProps) {
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const today = useMemo(() => kstToday(Date.now()), []);
  const activePeriod = periodIn(located);
  const activeStart = startIn(located);

  useEffect(() => {
    setSaveMessage(null);
  }, [open, source]);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveMessage(null);
    const opened = readOpened();
    const id = opened?.id ?? newId();
    const name = nameOf(source);
    try {
      const saved = await saveStrategy({
        id,
        name,
        source,
        origin,
        lastRun: result ? runOf(result, Math.floor(Date.now() / 1000)) : null,
        revision: nextRevision(opened?.revision ?? 0),
      });
      writeOpened({ id: saved.id, revision: saved.revision, source, origin });
      setSaveMessage(`${object(`「${saved.name}」`)} 저장했습니다`);
    } catch (error: unknown) {
      setSaveMessage(error instanceof ApiRequestError ? error.message : "저장하지 못했습니다");
    } finally {
      setSaving(false);
    }
  };

  return (
    <PhoneBottomSheet
      open={open}
      ariaLabel="전략 더 보기"
      title="전략 더 보기"
      testId="phone-bt-more-sheet"
      onClose={onClose}
    >
      <div className="phone-bt-sheet-group">
        <span className="phone-bt-sheet-label">봉 주기</span>
        <div className="phone-bt-chip-wrap" role="group" aria-label="봉 주기">
          {TOOLBAR_PERIODS.map(({ code, label }) => (
            <button
              key={code}
              type="button"
              className="phone-bt-opt-btn"
              aria-pressed={activePeriod === code}
              disabled={!current}
              onClick={() => onSetPeriod(code)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="phone-bt-sheet-group">
        <span className="phone-bt-sheet-label">조회 기간</span>
        <div className="phone-bt-chip-wrap" role="group" aria-label="조회 기간">
          {SPANS.map(({ label, years }) => {
            const targetStart = startFor(years, today);
            return (
              <button
                key={label}
                type="button"
                className="phone-bt-opt-btn"
                aria-pressed={activeStart === targetStart}
                disabled={!current}
                onClick={() => onSetStart(targetStart)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="phone-bt-sheet-group">
        <span className="phone-bt-sheet-label">전략 관리</span>
        <div className="phone-bt-action-row">
          <button
            type="button"
            className="phone-bt-opt-btn"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving ? "저장 중" : "전략 저장"}
          </button>
          <button
            type="button"
            className="phone-bt-opt-btn"
            disabled={!result}
            onClick={onOpenMetrics}
          >
            전체 지표 보기
          </button>
        </div>
        {saveMessage && <p className="phone-bt-caption">{saveMessage}</p>}
      </div>

      <div className="phone-bt-sheet-group">
        <span className="phone-bt-sheet-label">말로 수정하기</span>
        <SpeechPanel
          source={source}
          canUndo={canUndo}
          onApply={(next, mode) => {
            onPickSource(next, mode);
            onClose();
          }}
          onUndo={onUndo}
        />
      </div>

      <div className="phone-bt-sheet-group">
        <span className="phone-bt-sheet-label">실행 기록</span>
        <button
          type="button"
          className="phone-bt-opt-btn"
          disabled={!pinnable}
          onClick={onRecordRun}
        >
          현재 결과 기록하기
        </button>
        {runs.length > 0 && (
          <div className="phone-bt-sheet-list">
            {runs.slice(0, 8).map((item) => (
              <button
                key={item.id}
                type="button"
                className="phone-bt-sheet-item"
                onClick={() => {
                  onOpenRun(item);
                  onClose();
                }}
              >
                <span className="phone-bt-sheet-item-title">
                  {`#${item.seq} ${item.memo || item.name}`}
                </span>
                <span className="phone-bt-sheet-item-sub">
                  {`${LIGHT_LABEL[item.verdict]} · 총수익 ${(item.metrics.totalReturn * 100).toFixed(1)}%`}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </PhoneBottomSheet>
  );
}

export interface PhoneBacktestSignalSheetProps {
  readonly signal: VerdictSignal | null;
  readonly report: VerdictReport | null;
  readonly windows: readonly WindowReturn[];
  readonly benchName: string | null;
  readonly onClose: () => void;
}

export function PhoneBacktestSignalSheet({
  signal,
  report,
  windows,
  benchName,
  onClose,
}: PhoneBacktestSignalSheetProps) {
  return (
    <PhoneBottomSheet
      open={signal !== null && report !== null}
      ariaLabel={signal ? `${signal.title} 검증 상세` : "검증 상세"}
      title={signal?.title}
      testId="phone-bt-signal-sheet"
      onClose={onClose}
    >
      {signal && report && (
        <div className="phone-bt-signal-body">
          <div className="phone-bt-signal-top">
            <span className="phone-bt-verdict-top">
              <span className="phone-bt-dot" data-tone={signal.tone} aria-hidden="true" />
              <span>{SIGNAL_TONE_LABEL[signal.tone]}</span>
            </span>
            <span className="phone-bt-signal-val">{signal.value}</span>
          </div>
          <p className="phone-bt-signal-desc">{signal.detail}</p>
          {signal.key === "terrain" && report.neighbors && (
            <NeighborGrid cells={report.neighbors} />
          )}
          <div className="phone-bt-embedded">
            <CheckList checks={report.limits} />
          </div>
          <div className="phone-bt-embedded">
            <WindowReturns windows={[...windows]} benchName={benchName} />
          </div>
        </div>
      )}
    </PhoneBottomSheet>
  );
}

export interface PhoneBacktestTradeSheetProps {
  readonly trade: BacktestTrade | null;
  readonly result: BacktestResult | null;
  readonly source: string | null;
  readonly minute: boolean;
  readonly onSelectTrade: (index: number) => void;
  readonly onClose: () => void;
}

export function PhoneBacktestTradeSheet({
  trade,
  result,
  source,
  minute,
  onSelectTrade,
  onClose,
}: PhoneBacktestTradeSheetProps) {
  return (
    <PhoneBottomSheet
      open={trade !== null && result !== null}
      ariaLabel={trade ? `${trade.name || trade.code} 거래 상세` : "거래 상세"}
      title={trade ? trade.name || trade.code : undefined}
      testId="phone-bt-trade-sheet"
      onClose={onClose}
    >
      {trade && result && (
        <div className="phone-bt-trade-sheet-body">
          <dl className="phone-bt-trade-meta">
            <div className="phone-bt-trade-stat">
              <dt>진입</dt>
              <dd>{`${trade.entryDate} · ${formatPrice(trade.entryPrice)}`}</dd>
            </div>
            <div className="phone-bt-trade-stat">
              <dt>청산</dt>
              <dd>
                {trade.exitDate
                  ? `${trade.exitDate} · ${formatPrice(trade.exitPrice)}`
                  : "보유 중"}
              </dd>
            </div>
            <div className="phone-bt-trade-stat">
              <dt>수익률</dt>
              <dd data-dir={direction(trade.returnPct)}>
                {trade.returnPct === null ? "—" : `${trade.returnPct > 0 ? "+" : ""}${trade.returnPct.toFixed(2)}%`}
              </dd>
            </div>
            <div className="phone-bt-trade-stat">
              <dt>사유 · 보유</dt>
              <dd>{`${reasonText(trade)} · ${trade.barsHeld}봉`}</dd>
            </div>
          </dl>

          {!minute && source !== null && (
            <div className="phone-bt-embedded">
              <TracePanel
                source={source}
                params={EMPTY_PARAMS}
                trade={trade}
                trades={result.trades}
              />
            </div>
          )}

          <div className="phone-bt-embedded">
            <TradeDiagnostics columns={result.columns} onPick={(index) => onSelectTrade(index)} />
          </div>
        </div>
      )}
    </PhoneBottomSheet>
  );
}

export interface PhoneBacktestMetricsSheetProps {
  readonly open: boolean;
  readonly result: BacktestResult | null;
  readonly onClose: () => void;
}

export function PhoneBacktestMetricsSheet({
  open,
  result,
  onClose,
}: PhoneBacktestMetricsSheetProps) {
  return (
    <PhoneBottomSheet
      open={open && result !== null}
      ariaLabel="전체 지표"
      title="전체 지표"
      testId="phone-bt-metrics-sheet"
      onClose={onClose}
    >
      {result && (
        <div className="phone-bt-embedded">
          <MetricSheet metrics={result.metrics} benchmark={result.benchmark} idle={hasNoTrades(result)} />
        </div>
      )}
    </PhoneBottomSheet>
  );
}
