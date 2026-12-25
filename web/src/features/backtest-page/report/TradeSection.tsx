import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { BacktestParamValue } from "../../../api/generated/BacktestParamValue";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import type { BacktestTrade } from "../../../api/generated/BacktestTrade";
import { Segmented } from "../../ui/Segmented";
import { useLinkSymbol } from "../../pages/sendSymbol";
import { TracePanel, TradesTable } from "../BacktestDetails";
import { inMonth } from "../curves";
import { findTradeIndex, tradeAt } from "../diagnostics";
import { TradeDiagnostics } from "../TradeDiagnostics";
import { DEFAULT_VIEW, reasonCounts, reasonText, REASON_LABEL, tradeKey, viewTrades, type TradeView } from "../trades";
import { TradeWall, percentOfTrade } from "./TradeWall";
import { koreanDate } from "./wording";
import { useSeen } from "./useSeen";
import { candlesOf, dayText, GROUPINGS, wallOf, wallTitle, type Grouping, type LabelOf } from "./tradeWall";

type Pick = { kind: "candle"; index: number } | { kind: "row"; trade: BacktestTrade };

function columnIndexOf(result: BacktestResult, trade: BacktestTrade): number | null {
  for (let index = 0; index < result.columns.returnPct.length; index += 1) {
    const at = tradeAt(result.columns, index);
    if (at.code === trade.code && at.entryDate === trade.entryDate && result.columns.barsHeld[index] === trade.barsHeld && Math.abs(result.columns.returnPct[index]! - (trade.returnPct ?? Number.NaN)) <= 0.006) return index;
  }
  return null;
}

interface Props {
  result: BacktestResult;
  minute: boolean;
  source: string | null;
  month: string | null;
  onClearMonth: () => void;
  stepper: RefObject<((by: 1 | -1) => void) | null>;
}

const NO_PARAMS: BacktestParamValue[] = [];

function sellLabels(result: BacktestResult, source: string | null): LabelOf {
  const signals = result.trades.filter((trade) => trade.reason === "signal");
  const labels = new Set(signals.map((trade) => trade.label));
  const only = labels.size === 1 && (result.trades.length >= result.tradeCount || source?.match(/^\s*sell\(/gm)?.length === 1) ? (signals[0]?.label ?? null) : null;
  const known = new Map(signals.map((trade) => [`${trade.code}|${trade.entryDate}|${trade.barsHeld}`, trade.label]));
  return (index) => {
    if (result.columns.reasons[result.columns.reason[index]!] !== "signal") return null;
    if (only) return only;
    const at = tradeAt(result.columns, index);
    return known.get(`${at.code}|${at.entryDate}|${result.columns.barsHeld[index]}`) || null;
  };
}

export function TradeSection({ result, minute, source, month, onClearMonth, stepper }: Props) {
  const [grouping, setGrouping] = useState<Grouping>("reason");
  const [tableOpen, setTableOpen] = useState(false);
  const [view, setView] = useState<TradeView>(DEFAULT_VIEW);
  const [picked, setPicked] = useState<{ result: BacktestResult; pick: Pick } | null>(null);
  const link = useLinkSymbol();
  const unit = result.period === "1D" || minute ? "일" : "봉";
  const labelOf = useMemo(() => sellLabels(result, source), [result, source]);
  const wall = useMemo(() => wallOf(result.columns, grouping, minute ? "봉" : unit, month, labelOf), [result.columns, grouping, unit, minute, month, labelOf]);
  const best = useMemo(() => candlesOf(wall).reduce<{ index: number; ret: number } | null>((found, candle) => (found && found.ret >= candle.ret ? found : candle), null), [wall]);
  const pick: Pick | null = picked?.result === result ? picked.pick : best ? { kind: "candle", index: best.index } : null;
  const trade = useMemo(() => {
    if (!pick) return null;
    if (pick.kind === "row") return pick.trade;
    const at = findTradeIndex(result, pick.index);
    return at < 0 ? null : result.trades[at]!;
  }, [pick?.kind, pick?.kind === "candle" ? pick.index : pick?.trade, result]);
  const selectedIndex = useMemo(() => (pick === null ? null : pick.kind === "candle" ? pick.index : columnIndexOf(result, pick.trade)), [pick?.kind, pick?.kind === "candle" ? pick.index : pick?.trade, result]);
  const choose = (next: Pick, chosen: BacktestTrade | null) => {
    setPicked({ result, pick: next });
    if (chosen) link({ code: chosen.code, name: chosen.name || undefined });
  };
  const chooseCandle = (index: number) => {
    const at = findTradeIndex(result, index);
    choose({ kind: "candle", index }, at < 0 ? null : result.trades[at]!);
  };
  const pickFromDiagnostics = (index: number) => {
    setView((now) => ({ ...now, reason: null }));
    const at = findTradeIndex(result, index);
    if (at >= 0 && !inMonth(result.trades[at]!, month)) onClearMonth();
    chooseCandle(index);
  };
  const counts = useMemo(() => reasonCounts(result.trades.filter((t) => inMonth(t, month))), [result.trades, month]);
  const effective = view.reason !== null && !counts.some((c) => c.key === view.reason) ? { ...view, reason: null } : view;
  const listed = useMemo(() => viewTrades(result.trades, month, effective), [result.trades, month, effective.reason, effective.sort, effective.descending]);
  const chosen = picked?.result === result;
  const rowSelected = chosen && trade && listed.some((t) => tradeKey(t) === tradeKey(trade)) ? trade : null;
  const section = useRef<HTMLElement>(null);
  const seen = useSeen(section);
  useEffect(() => {
    if (tableOpen) return;
    stepper.current = (by) => {
      const candles = candlesOf(wall);
      const at = candles.findIndex((candle) => candle.index === selectedIndex);
      const next = candles[Math.min(candles.length - 1, Math.max(0, at + by))];
      if (next) chooseCandle(next.index);
    };
    return () => {
      stepper.current = null;
    };
  });
  const fromColumns = pick?.kind === "candle" && trade === null ? tradeAt(result.columns, pick.index) : null;
  return (
    <section ref={section} className="bt-trade-section page-section" aria-label="매매">
      <div className="bt-part-head">
        <div className="bt-part-row">
          <h2 className="page-section-title">{wallTitle(wall)}</h2>
          {result.tradeCount > 0 && (
            <div className="bt-trade-tools">
              {month !== null && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={onClearMonth}>
                  {month} 거르기 풀기
                </button>
              )}
              <Segmented<Grouping> label="늘어놓기" size="sm" mode="pressed" options={GROUPINGS} value={grouping} onChange={setGrouping} />
              <button type="button" className="btn btn-ghost btn-sm" aria-expanded={tableOpen} onClick={() => setTableOpen((open) => !open)}>
                {tableOpen ? "표 접기" : "표로 보기"}
              </button>
            </div>
          )}
        </div>
        {result.tradeCount > 0 && <p className="bt-part-lead">매매 한 건이 캔들 하나입니다. 산 값에서 시작해 판 값에서 끝나고, 꼬리는 들고 있는 동안 가장 높았던 때와 낮았던 때입니다.</p>}
      </div>
      {wall.total > 0 && <TradeWall wall={wall} columns={result.columns} selected={selectedIndex} onSelect={chooseCandle} />}
      {tableOpen && (
        <>
          <TradesTable result={result} listed={listed} counts={counts} view={effective} onView={setView} selected={rowSelected} onSelect={(next) => choose({ kind: "row", trade: next }, next)} month={month} onClearMonth={onClearMonth} stepper={stepper} />
          <TradeDiagnostics columns={result.columns} onPick={pickFromDiagnostics} />
        </>
      )}
      {fromColumns && pick?.kind === "candle" && (
        <dl className="bt-trade-facts" aria-label="고른 매매">
          <div>
            <dt>종목</dt>
            <dd className="bt-num">{fromColumns.code}</dd>
          </div>
          <div>
            <dt>산 날</dt>
            <dd className="bt-num">{koreanDate(dayText(result.columns.entryDay[pick.index]!))}</dd>
          </div>
          <div>
            <dt>판 이유</dt>
            <dd>{REASON_LABEL[result.columns.reasons[result.columns.reason[pick.index]!] ?? "signal"]}</dd>
          </div>
          <div>
            <dt>손익</dt>
            <dd className="bt-num">{percentOfTrade(result.columns.returnPct[pick.index]!)}</dd>
          </div>
          <div>
            <dt>가장 높을 때</dt>
            <dd className="bt-num">{percentOfTrade(result.columns.mfePct[pick.index]!)}</dd>
          </div>
          <div>
            <dt>가장 낮을 때</dt>
            <dd className="bt-num">{percentOfTrade(result.columns.maePct[pick.index]!)}</dd>
          </div>
          <p className="bt-muted">불러온 최근 {result.trades.length.toLocaleString("ko-KR")}건 밖의 매매라 가격 차트는 열 수 없습니다.</p>
        </dl>
      )}
      {trade && (
        <div className="bt-trade-one">
          <div className="bt-trade-chart">{!minute && source !== null && seen && <TracePanel source={source} params={NO_PARAMS} trade={trade} trades={result.trades} solo />}</div>
          <div className="bt-trade-side">
            <h3 className="page-part-title">
              {trade.name || trade.code}{" "}
              <span className="bt-num" data-dir={trade.returnPct === null || trade.returnPct === 0 ? undefined : trade.returnPct < 0 ? "down" : "up"}>
                {trade.returnPct === null ? "" : percentOfTrade(trade.returnPct)}
              </span>
            </h3>
          <dl className="bt-trade-facts" aria-label="고른 매매">
            <div>
              <dt>산 날</dt>
              <dd className="bt-num">{koreanDate(trade.entryDate)}</dd>
            </div>
            <div>
              <dt>판 날</dt>
              <dd className="bt-num">{trade.exitDate ? koreanDate(trade.exitDate) : "보유 중"}</dd>
            </div>
            <div>
              <dt>판 이유</dt>
              <dd>{reasonText(trade)}</dd>
            </div>
            <div>
              <dt>손익</dt>
              <dd className="bt-num">{trade.returnPct === null ? "—" : percentOfTrade(trade.returnPct)}</dd>
            </div>
            <div>
              <dt>가장 높을 때</dt>
              <dd className="bt-num">{percentOfTrade(trade.mfePct)}</dd>
            </div>
            <div>
              <dt>가장 낮을 때</dt>
              <dd className="bt-num">{percentOfTrade(trade.maePct)}</dd>
            </div>
          </dl>
          </div>
        </div>
      )}
    </section>
  );
}
