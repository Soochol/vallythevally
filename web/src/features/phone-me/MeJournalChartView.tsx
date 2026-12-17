import { useCallback, useMemo, useState } from "react";
import { ArrowLeftIcon, ChartIcon } from "../../ui/icons";
import { JournalCandleChart } from "../journal-page/JournalCandleChart";
import type { BarFillCluster } from "../journal-page/journalChartOverlay";
import {
  autoTfOf,
  dayShortLabel,
  formatHoldDuration,
  formatPct,
  formatWon,
  tradePnl,
  tradeRetPct,
} from "../journal-page/journalEngine";
import { JOURNAL_TFS, type JournalBar, type JournalFill, type JournalTf, type JournalTrade } from "../journal-page/journalTypes";
import "../journal-page/journalPage.css";
import { Chip, Segmented } from "../phone-ui";
import { buildPickedFillsSheet, isSameJournalFill } from "./meJournalChartModel";
import { directionOfNumber } from "./meJournalModel";
import { ColHead } from "../ui/ColHead";
import { ShellAlertButton } from "../status/ShellAlertButton";

export interface MeJournalChartViewProps {
  readonly trade: JournalTrade;
  readonly today: string;
  readonly initialAfterCost: boolean;
  readonly onBack: () => void;
  readonly onOpenStock: (symbol: string) => void;
}

const TF_OPTIONS = JOURNAL_TFS.map((entry) => ({ value: entry.tf, label: entry.label }));

export function MeJournalChartView({
  trade,
  today,
  initialAfterCost,
  onBack,
  onOpenStock,
}: MeJournalChartViewProps) {
  const [tf, setTf] = useState<JournalTf>(() => autoTfOf(trade));
  const [afterCost, setAfterCost] = useState(initialAfterCost);
  const [picked, setPicked] = useState<{
    readonly clusters: readonly BarFillCluster[];
    readonly bar: JournalBar | null;
  } | null>(null);
  const [highlightFill, setHighlightFill] = useState<JournalFill | null>(null);

  const trades = useMemo(() => [trade] as const, [trade]);
  const pnl = tradePnl(trade, afterCost);
  const ret = tradeRetPct(trade, afterCost);
  const tone = directionOfNumber(pnl);
  const arrow = pnl > 0 ? "▲ " : pnl < 0 ? "▼ " : "";

  const sheet = useMemo(
    () => (picked === null ? null : buildPickedFillsSheet(picked.clusters, picked.bar, tf)),
    [picked, tf],
  );

  const handlePickFills = useCallback((clusters: readonly BarFillCluster[], bar: JournalBar | null) => {
    if (clusters.length === 0) {
      setPicked(null);
      setHighlightFill(null);
      return;
    }
    setPicked({ clusters, bar });
    setHighlightFill(clusters[0]?.fills[0] ?? null);
  }, []);

  const handleTfChange = (nextTf: JournalTf) => {
    setTf(nextTf);
    setPicked(null);
    setHighlightFill(null);
  };

  const closeSheet = () => {
    setPicked(null);
    setHighlightFill(null);
  };

  return (
    <div className="phone-shell-screen phone-me-chart-screen" data-testid="phone-me-journal-chart">
      <header className="phone-me-header">
        <button
          type="button"
          className="phone-shell-icon-btn"
          aria-label="뒤로"
          onClick={onBack}
        >
          <ArrowLeftIcon size={20} />
        </button>
        <div className="phone-me-header-meta">
          <h1 className="phone-me-header-title">{trade.name}</h1>
          <span className="phone-me-status">
            {dayShortLabel(trade.exitDay)} · 매매 1건
          </span>
        </div>
        <div className="phone-shell-header-actions">
          <ShellAlertButton variant="phone" />
          <button
            type="button"
            className="phone-shell-icon-btn"
            aria-label="종목 허브"
            onClick={() => onOpenStock(trade.code)}
          >
            <ChartIcon size={20} />
          </button>
        </div>
      </header>

      <div className="phone-me-chart-summary">
        <span className="phone-me-chart-pnl num" data-tone={tone}>
          {formatWon(pnl)}
        </span>
        <span className="phone-me-chart-ret num" data-tone={tone}>
          {arrow}
          {formatPct(ret, 2)} · {afterCost ? "비용 후" : "비용 전"}
        </span>
        <span className="phone-me-chart-hold">보유 {formatHoldDuration(trade)}</span>
      </div>

      <div className="phone-me-chart-toolbar">
        <Segmented<JournalTf>
          label="일지 차트 주기"
          options={TF_OPTIONS}
          value={tf}
          onChange={handleTfChange}
          className="phone-me-tf-seg"
        />
        <Chip
          pressed={afterCost}
          onPressedChange={setAfterCost}
          className="phone-me-cost-chip"
        >
          비용 후
        </Chip>
      </div>

      <div className="phone-me-chart-canvas">
        <JournalCandleChart
          trades={trades}
          tf={tf}
          today={today}
          afterCost={afterCost}
          highlightFill={highlightFill}
          resetTick={0}
          onPickFills={handlePickFills}
        />
      </div>

      {sheet !== null && (
        <section
          className="phone-me-fill-sheet"
          aria-label="체결 상세"
          data-testid="phone-me-fill-sheet"
        >
          <div className="phone-me-fill-sheet-head">
            <div className="phone-me-fill-sheet-title-wrap">
              <h2 className="phone-me-fill-sheet-title">체결 상세</h2>
              <span className="phone-me-fill-sheet-sub">
                {sheet.barLabel} · {sheet.summaryLabel}
              </span>
            </div>
            <button
              type="button"
              className="phone-me-fill-sheet-close"
              onClick={closeSheet}
            >
              닫기
            </button>
          </div>

          <ColHead data-surface="phone" className="phone-me-fill-colhead" aria-hidden="true">
            <span>시각</span>
            <span>구분</span>
            <span className="phone-me-align-right">가격</span>
            <span className="phone-me-align-right">수량</span>
          </ColHead>

          <ul className="phone-me-fill-list">
            {sheet.fills.map((fill, index) => {
              const active = isSameJournalFill(highlightFill, fill);
              const isBuy = fill.side === "buy";
              return (
                <li key={`${fill.orderNo}-${fill.timeLabel}-${index}`}>
                  <button
                    type="button"
                    className="phone-me-fill-row"
                    data-testid="phone-me-fill-row"
                    data-active={active ? "true" : undefined}
                    data-side={fill.side}
                    onClick={() => setHighlightFill(active ? null : fill)}
                  >
                    <span className="num phone-me-fill-time">{fill.timeLabel}</span>
                    <span>
                      <span className="phone-me-side-tag" data-side={fill.side}>
                        {isBuy ? "▲ 매수" : "▼ 매도"}
                      </span>
                    </span>
                    <b className="num phone-me-align-right">{formatWon(fill.price, false)}</b>
                    <span className="num phone-me-align-right">{fill.qty.toLocaleString("ko-KR")}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="phone-me-fill-kpis" data-testid="phone-me-fill-kpis">
            <div className="phone-me-fill-kpi">
              <b className="num">{formatWon(sheet.avgPrice, false)}</b>
              <span>평균가</span>
            </div>
            <div className="phone-me-fill-kpi">
              <b className="num">{sheet.totalQty.toLocaleString("ko-KR")}</b>
              <span>합계 수량</span>
            </div>
            <div className="phone-me-fill-kpi">
              <b className="num">{formatWon(sheet.totalAmount, false)}</b>
              <span>금액</span>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
