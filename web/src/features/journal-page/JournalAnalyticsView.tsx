import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { Badge } from "../ui/Badge";
import { PageFloat } from "../pages/PageDrop";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import {
  activeFilterTokens,
  buildCalendarWeeks,
  buildSymbolTableRows,
  clamp,
  DOW_KO,
  dayOfWeek,
  formatCompactWon,
  formatMinutes,
  formatPct,
  formatPeriodLabel,
  formatUtcMsToDay,
  formatWon,
  isPeriodAtToday,
  pad2,
  parseDayUtcMs,
  toneClass,
  tradePnl,
} from "./journalEngine";
import { AllFillsButton, type FillRequest } from "./AllFillsRequest";
import { useJournalStore } from "./journalStore";
import type { JournalPeriod, JournalSummary, JournalTrade } from "./journalTypes";
import { PeriodPnlSection } from "./PeriodPnlSection";
import { AnalyticsDayGrid, AnalyticsMonthGrid } from "./AnalyticsCalendar";
import { AnalyticsSymbolTable } from "./AnalyticsSymbolTable";
import { HistoryGapState, type HistoryGap } from "./HistoryGapState";
import { salePnl, type OpenSale } from "./realizedTrades";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { TipDrop } from "../overlay/TipDrop";
import { pointRect } from "../overlay/tipPlace";
import { journalTone } from "./journalTone";

const SALE_MINUTE = 1020;

interface Props {
  readonly allTrades: readonly JournalTrade[];
  readonly filteredAllTrades: readonly JournalTrade[];
  readonly periodTrades: readonly JournalTrade[];
  readonly filteredTrades: readonly JournalTrade[];
  readonly allSales: readonly OpenSale[];
  readonly sales: readonly OpenSale[];
  readonly counting: boolean;
  readonly fillRequest: FillRequest | null;
  readonly summary: JournalSummary;
  readonly range: readonly [string, string];
  readonly today: string;
  readonly isSyncingHistory: boolean;
  readonly pendingDays: number;
  readonly historyError: string | null;
  readonly historyGap: HistoryGap | null;
  readonly onRetryHistory: () => void;
}

interface FlowHover {
  readonly x: number;
  readonly title: string;
  readonly rows: readonly { readonly label: string; readonly value: string; readonly tone?: "up" | "dn" | "" }[];
  readonly targetDay: string | null;
  readonly targetTradeId: string | null;
}

export function JournalAnalyticsView({
  allTrades,
  filteredAllTrades,
  periodTrades,
  filteredTrades,
  allSales,
  sales,
  counting,
  fillRequest,
  summary,
  range,
  today,
  isSyncingHistory,
  pendingDays,
  historyError,
  historyGap,
  onRetryHistory,
}: Props) {
  const navigate = useNavigate();
  const tlRef = useRef<HTMLDivElement | null>(null);
  const [tlSize, setTlSize] = useState<{ w: number; h: number }>({ w: 860, h: 468 });
  const [flowHover, setFlowHover] = useState<FlowHover | null>(null);
  const flowRef = useRef<HTMLDivElement | null>(null);
  const flowAnchor = (x: number) => {
    const box = flowRef.current?.getBoundingClientRect();
    return box && pointRect(box.left + x, box.top);
  };

  const period = useJournalStore((s) => s.period);
  const afterCost = useJournalStore((s) => s.afterCost);
  const filters = useJournalStore((s) => s.filters);
  const view = useJournalStore((s) => s.view);
  const demoMode = useJournalStore((s) => s.demoMode);

  const setPeriodType = useJournalStore((s) => s.setPeriodType);
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const stepPeriod = useJournalStore((s) => s.stepPeriod);
  const jumpToday = useJournalStore((s) => s.jumpToday);
  const toggleAfterCost = useJournalStore((s) => s.toggleAfterCost);
  const setFilter = useJournalStore((s) => s.setFilter);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const setView = useJournalStore((s) => s.setView);
  const selectTrade = useJournalStore((s) => s.selectTrade);
  const keepPeriod = useJournalStore((s) => s.keepPeriod);
  const setDemoMode = useJournalStore((s) => s.setDemoMode);

  useEffect(() => {
    const el = tlRef.current;
    if (el === null) return;
    const sync = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setTlSize({ w: el.clientWidth, h: el.clientHeight });
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view, historyGap]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || ownsChartKeyboard(e)) return;
      const target = e.target;
      if (target instanceof Element && target.matches("textarea, input, select")) return;
      if (e.key === "Escape") clearFilter("*");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [clearFilter]);

  const symbolNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const sale of allSales) map.set(sale.code, sale.name);
    for (const t of allTrades) map.set(t.code, t.name);
    return map;
  }, [allTrades, allSales]);

  const tokens = useMemo(() => activeFilterTokens(filters, symbolNames), [filters, symbolNames]);
  const isAtToday = isPeriodAtToday(period, range, today);

  const tradingDaysInRange = useMemo(() => {
    const out: string[] = [];
    const startMs = parseDayUtcMs(range[0]);
    const endMs = parseDayUtcMs(range[1]);
    for (let ms = startMs; ms <= endMs; ms += 864e5) {
      const dow = new Date(ms).getUTCDay();
      if (dow >= 1 && dow <= 5) out.push(formatUtcMsToDay(ms));
    }
    if (out.length === 0) out.push(range[0]);
    return out;
  }, [range]);

  const flowModel = useMemo(() => {
    const W = Math.max(280, tlSize.w);
    const H = Math.max(240, tlSize.h);
    const single = range[0] === range[1];
    const dayIndex = new Map(tradingDaysInRange.map((d, i) => [d, i]));
    const top = 18;
    const axis = 22;
    const gap = 18;
    const barsH = Math.round((H - axis) * 0.28);
    const lineH = Math.max(40, H - axis - barsH - gap - top);
    const n = single ? 540 : tradingDaysInRange.length;
    const sw = W / Math.max(1, n);

    const xAt = (day: string, minute: number) => {
      const within = clamp(minute - 480 + 0.5, 0, 540);
      return single ? within * sw : ((dayIndex.get(day) ?? 0) + within / 540) * sw;
    };
    const results = [
      ...filteredTrades.map((t) => ({ day: t.exitDay, minute: t.exitMin, name: t.name, pnl: tradePnl(t, afterCost), trade: t as JournalTrade | null })),
      ...sales.map((sale) => ({ day: sale.day, minute: SALE_MINUTE, name: sale.name, pnl: salePnl(sale, afterCost), trade: null })),
    ].sort((left, right) => left.day.localeCompare(right.day) || left.minute - right.minute);

    let cum = 0;
    let cmin = 0;
    let cmax = 0;
    const pts: { x: number; cum: number; pnl: number; name: string; trade: JournalTrade | null }[] = [];
    const sums = new Map<string, number>();
    const cnt = new Map<string, number>();
    const cumEnd = new Map<string, number>();

    for (const { day, minute, name, pnl, trade } of results) {
      cum += pnl;
      pts.push({ x: xAt(day, minute), cum, pnl, name, trade });
      if (cum < cmin) cmin = cum;
      if (cum > cmax) cmax = cum;
      sums.set(day, (sums.get(day) ?? 0) + pnl);
      if (trade !== null) cnt.set(day, (cnt.get(day) ?? 0) + 1);
      cumEnd.set(day, cum);
    }

    const cr = cmax - cmin || 1;
    const cy = (v: number) => top + ((cmax - v) / cr) * lineH;
    const y0 = cy(0);

    let dLine = `M0 ${y0.toFixed(1)}`;
    for (const p of pts) dLine += `H${p.x.toFixed(1)}V${cy(p.cum).toFixed(1)}`;
    dLine += `H${W}`;
    const dArea = `${dLine}V${y0.toFixed(1)}H0Z`;

    const bars = single
      ? pts.map((p) => ({ x: p.x, v: p.pnl }))
      : [...sums.entries()].map(([day, v]) => ({ x: ((dayIndex.get(day) ?? 0) + 0.5) * sw, v }));

    const bp = Math.max(0, ...bars.map((b) => b.v));
    const bn = Math.max(0, ...bars.map((b) => -b.v));
    const bs = barsH / (bp + bn || 1);
    const by0 = top + lineH + gap + bp * bs;
    const bw = single ? 6 : Math.max(2, Math.min(16, sw * 0.6));

    const labels: { x: number; text: string }[] = [];
    if (single) {
      for (let h = 8; h <= 17; h += 1) labels.push({ x: (h * 60 - 480) * sw, text: `${h}시` });
    } else if (tradingDaysInRange.length <= 6) {
      for (let i = 0; i < tradingDaysInRange.length; i += 1) {
        const d = tradingDaysInRange[i]!;
        const dd = Number(d.slice(8, 10));
        labels.push({ x: (i + 0.5) * sw, text: `${dd}일 ${DOW_KO[dayOfWeek(d)]}` });
      }
    } else if (tradingDaysInRange.length <= 32) {
      for (let i = 0; i < tradingDaysInRange.length; i += 1) {
        const d = tradingDaysInRange[i]!;
        if (i === 0 || dayOfWeek(d) === 1) {
          labels.push({ x: i * sw, text: `${Number(d.slice(5, 7))}.${Number(d.slice(8, 10))}` });
        }
      }
    } else {
      for (let i = 0; i < tradingDaysInRange.length; i += 1) {
        const d = tradingDaysInRange[i]!;
        const prev = i > 0 ? tradingDaysInRange[i - 1]! : "";
        if (i === 0 || d.slice(0, 7) !== prev.slice(0, 7)) {
          const m = Number(d.slice(5, 7));
          labels.push({ x: i * sw, text: m === 1 || i === 0 ? `${d.slice(0, 4)}.${m}` : `${m}월` });
        }
      }
    }

    const filteredLabels = labels.filter((l, i) => i === 0 || l.x - labels[i - 1]!.x > 46);
    const endCum = pts.length > 0 ? pts[pts.length - 1]!.cum : 0;

    return {
      W,
      H,
      top,
      axis,
      gap,
      lineH,
      single,
      sw,
      n,
      pts,
      sums,
      cnt,
      cumEnd,
      dLine,
      dArea,
      y0,
      bars,
      bs,
      by0,
      bw,
      labels: filteredLabels,
      endY: cy(endCum),
      areaColor: cum > 0 ? "var(--up)" : cum < 0 ? "var(--down)" : "var(--text-3)",
    };
  }, [filteredTrades, sales, tradingDaysInRange, range, afterCost, tlSize]);

  const calendarMonth = useMemo(
    () => buildCalendarWeeks(period.anchor, range, filteredAllTrades, afterCost, allSales),
    [period.anchor, range, filteredAllTrades, afterCost, allSales],
  );

  const yearMonths = useMemo(() => {
    if (period.type !== "year" && period.type !== "all") return [];
    const map = new Map<string, { ym: string; firstDay: string; pnl: number; count: number; sold: boolean }>();
    const startYear = Number(range[0].slice(0, 4));
    const startMonth = Number(range[0].slice(5, 7));
    const endYear = Number(range[1].slice(0, 4));
    const endMonth = Number(range[1].slice(5, 7));
    let y = startYear;
    let m = startMonth;
    while (y < endYear || (y === endYear && m <= endMonth)) {
      const ym = `${y}-${pad2(m)}`;
      map.set(ym, { ym, firstDay: `${ym}-15`, pnl: 0, count: 0, sold: false });
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
    for (const t of filteredTrades) {
      const ym = t.exitDay.slice(0, 7);
      const entry = map.get(ym);
      if (entry !== undefined) {
        entry.pnl += tradePnl(t, afterCost);
        entry.count += 1;
        entry.sold = true;
      }
    }
    for (const sale of sales) {
      const entry = map.get(sale.day.slice(0, 7));
      if (entry !== undefined) {
        entry.pnl += salePnl(sale, afterCost);
        entry.sold = true;
      }
    }
    return [...map.values()];
  }, [period.type, range, filteredTrades, sales, afterCost]);

  const symbolRows = useMemo(
    () => buildSymbolTableRows(filteredTrades, afterCost, sales),
    [filteredTrades, afterCost, sales],
  );

  const jumpToPeriod = (nextPeriod: JournalPeriod) => {
    setPeriod(nextPeriod);
    void navigate("/journal");
  };

  const jumpToDay = (day: string) => {
    jumpToPeriod({ type: "day", anchor: day });
  };

  const jumpToMonth = (firstDay: string) => {
    jumpToPeriod({ type: "month", anchor: firstDay });
  };

  const jumpToSymbol = (code: string) => {
    setFilter("sym", code);
    void navigate("/journal");
  };

  const netTone = toneClass(summary.net);
  const retTone = toneClass(summary.retPct);

  const tlMetaText =
    view === "cal"
        ? period.type === "year" || period.type === "all"
          ? `${yearMonths.filter((m) => m.sold && m.pnl > 0).length}승월 · ${yearMonths.filter((m) => m.sold && m.pnl < 0).length}패월`
          : `${calendarMonth.year}년 ${calendarMonth.month}월 · ${calendarMonth.winDays}승일 · ${calendarMonth.lossDays}패일`
        : `${symbolRows.length}개 종목`;

  return (
    <div className="jrn-shell" data-testid="journal-analytics-view">
      <header className="jrn-top">
        <PageFloat>
          <div className="jrn-top-inner" data-private="">
            <Segmented
              label="기간 단위"
              mode="pressed"
              size="sm"
              value={period.type}
              options={[
                { value: "day", label: "일" },
                { value: "week", label: "주" },
                { value: "month", label: "월" },
                { value: "year", label: "년" },
                { value: "all", label: "전체" },
              ]}
              onChange={(p) => setPeriodType(p)}
            />
            <div className="jrn-step">
              <button
                type="button"
                className="jrn-icon-btn"
                aria-label="이전 기간"
                disabled={period.type === "all"}
                onClick={() => stepPeriod(-1, today)}
              >
                ‹
              </button>
              <span className="jrn-step-label" data-testid="analytics-period-label">
                {formatPeriodLabel(period, range)}
              </span>
              <button
                type="button"
                className="jrn-icon-btn"
                aria-label="다음 기간"
                disabled={period.type === "all" || isAtToday}
                onClick={() => stepPeriod(1, today)}
              >
                ›
              </button>
              {!isAtToday && (
                <button type="button" className="jrn-txt-btn" onClick={() => jumpToday(today)}>
                  오늘
                </button>
              )}
            </div>
            <div className="jrn-tokens" aria-label="적용된 조건">
              {tokens.map((tk) => (
                <button key={tk.key} type="button" className="jrn-tok" onClick={() => clearFilter(tk.key)}>
                  <span>{tk.label}</span>
                  <span aria-hidden="true">×</span>
                </button>
              ))}
              {tokens.length > 1 && (
                <button type="button" className="jrn-txt-btn" onClick={() => clearFilter("*")}>
                  모두 지우기
                </button>
              )}
            </div>
            <span className="jrn-grow" />
            {isSyncingHistory && (
              <span className="jrn-mute jrn-fs-xs" data-testid="analytics-sync-status">
                {pendingDays > 0 ? `과거 체결 불러오는 중 (${pendingDays}일 남음)` : "체결 불러오는 중…"}
              </span>
            )}
            {fillRequest !== null && <AllFillsButton request={fillRequest} />}
            {historyError !== null && (
              <button type="button" className="jrn-txt-btn" data-testid="analytics-retry-history" onClick={onRetryHistory}>
                {`${historyError} · 다시 시도`}
              </button>
            )}
            {demoMode && (
              <button type="button" className="jrn-txt-btn" onClick={() => setDemoMode(false)}>
                예시 데이터 닫기
              </button>
            )}
            <Switch
              size="sm"
              checked={afterCost}
              testId="analytics-cost-switch"
              className="jrn-cost-switch"
              label={<span className="text-s text-text-2">{afterCost ? "세후" : "세전"}</span>}
              onChange={toggleAfterCost}
            />
            {tokens.length > 0 && (
              <button type="button" className="jrn-route-btn jrn-route-primary" onClick={() => void navigate("/journal")}>
                {counting ? "조건 거래 복기 ↗" : `조건 거래 ${summary.count}건 복기 ↗`}
              </button>
            )}
          </div>
        </PageFloat>
      </header>

      {historyGap !== null ? (
        <div className="jrn-state-wrap">
          <HistoryGapState gap={historyGap} errorText={historyError} onRetry={onRetryHistory} />
        </div>
      ) : (
        <div className="jrn-an-page">
          <section className="jrn-an-hero" aria-label="실현손익 결산">
            <div>
              <div className="jrn-h-kicker">
                <span>{`${formatPeriodLabel(period, range)} 실현손익`}</span>
                {period.type === "all" && (
                  <Badge tone="neutral" size="xs" className="jrn-all-note-badge">
                    최근 365일 + 저장분
                  </Badge>
                )}
              </div>
              <div className="jrn-h-scope">
                {!counting && summary.count !== periodTrades.length ? `조건 적용 ${summary.count}건 · 기간 전체 ${periodTrades.length}건` : ""}
              </div>
              <div className="jrn-h-net-row">
                <div className="jrn-h-net" data-testid="analytics-net-pnl">
                  <span className={netTone ? `jrn-${netTone}` : ""}>{formatWon(summary.net)}</span>
                  <small>원</small>
                </div>
                <div className={`jrn-h-ret${retTone ? ` jrn-${retTone}` : ""}`}>{formatPct(summary.retPct)}</div>
              </div>

              <div className="jrn-ledger">
                <div className="jrn-ledger-row">
                  <span>판 금액</span>
                  <b>{`${formatWon(summary.sellAmt, false)}원`}</b>
                </div>
                <div className="jrn-ledger-row">
                  <span>산 금액</span>
                  <b>{`${formatWon(summary.buyAmt, false)}원`}</b>
                </div>
                <div className="jrn-ledger-row">
                  <span>수수료와 세금</span>
                  <b className={afterCost ? undefined : "jrn-mute line-through"}>{`${summary.costEstimated ? "약 " : ""}${formatWon(summary.cost, false)}원`}</b>
                </div>
                <dl className="jrn-ledger-facts">
                  <div className="jrn-ledger-row">
                    <dt>거래</dt>
                    <dd>{counting ? "—" : `${summary.count}건 (스윙 ${summary.swingCount})`}</dd>
                  </div>
                  <div className="jrn-ledger-row">
                    <dt>승률</dt>
                    <dd>{!counting && summary.count > 0 ? `${summary.winRate.toFixed(1)}% (${summary.wins}승 ${summary.losses}패)` : "—"}</dd>
                  </div>
                  <div className="jrn-ledger-row">
                    <dt>평균 수익, 평균 손실</dt>
                    <dd>
                      <span className="jrn-up">{!counting && summary.wins > 0 ? formatCompactWon(summary.avgWin) : "—"}</span>
                      {", "}
                      <span className="jrn-dn">{!counting && summary.losses > 0 ? formatCompactWon(summary.avgLoss) : "—"}</span>
                    </dd>
                  </div>
                  <div className="jrn-ledger-row">
                    <dt>손익비</dt>
                    <dd>{!counting && summary.wins > 0 && summary.losses > 0 ? summary.rr.toFixed(2) : "—"}</dd>
                  </div>
                  <div className="jrn-ledger-row">
                    <dt>최대 낙폭</dt>
                    <dd>{!counting && summary.mdd < 0 ? formatCompactWon(summary.mdd) : "—"}</dd>
                  </div>
                </dl>
              </div>
            </div>

            <div className="jrn-tl-col">
              <div className="jrn-tl-head">
                <Segmented
                  label="기간별 보기"
                  mode="pressed"
                  size="sm"
                  value={view}
                  options={[
                    { value: "flow", label: "흐름" },
                    { value: "cal", label: "달력" },
                    { value: "table", label: "종목별 표" },
                  ]}
                  onChange={setView}
                />
                <div className="jrn-tl-right">
                  <span>{view === "flow" ? "" : tlMetaText}</span>
                </div>
              </div>

              <div ref={tlRef} className="jrn-tl-body" data-testid="analytics-explorer-body">
                {view === "flow" && (
                  flowModel.pts.length === 0 ? (
                    <div className="jrn-tl-empty">이 조건에 해당하는 청산 거래가 없습니다</div>
                  ) : (
                    <div
                      ref={flowRef}
                      className="jrn-flow-wrap"
                      onMouseMove={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const x = e.clientX - rect.left;
                        if (flowModel.single) {
                          let best = flowModel.pts[0]!;
                          for (const p of flowModel.pts) {
                            if (Math.abs(p.x - x) < Math.abs(best.x - x)) best = p;
                          }
                          setFlowHover({
                            x: best.x,
                            title: best.name,
                            rows: [
                              ...(best.trade === null ? [] : [{ label: "청산", value: formatMinutes(best.trade.exitMin) }]),
                              { label: "손익", value: `${formatWon(best.pnl)}원`, tone: toneClass(best.pnl) },
                              { label: "누적", value: `${formatWon(best.cum)}원` },
                            ],
                            targetDay: null,
                            targetTradeId: best.trade?.id ?? null,
                          });
                        } else {
                          const idx = clamp(Math.floor(x / flowModel.sw), 0, tradingDaysInRange.length - 1);
                          const day = tradingDaysInRange[idx]!;
                          let ce = 0;
                          for (let i = idx; i >= 0; i -= 1) {
                            const d = tradingDaysInRange[i]!;
                            if (flowModel.cumEnd.has(d)) {
                              ce = flowModel.cumEnd.get(d)!;
                              break;
                            }
                          }
                          const v = flowModel.sums.get(day) ?? 0;
                          const [, m, dd] = day.split("-").map(Number);
                          setFlowHover({
                            x: (idx + 0.5) * flowModel.sw,
                            title: `${m}월 ${dd}일 ${DOW_KO[dayOfWeek(day)]}`,
                            rows: [
                              { label: "당일", value: `${formatWon(v)}원`, tone: toneClass(v) },
                              { label: "누적", value: `${formatWon(ce)}원` },
                              { label: "거래", value: counting ? "—" : `${flowModel.cnt.get(day) ?? 0}건` },
                            ],
                            targetDay: day,
                            targetTradeId: null,
                          });
                        }
                      }}
                      onMouseLeave={() => setFlowHover(null)}
                      onClick={() => {
                        if (flowHover === null) return;
                        if (flowHover.targetTradeId !== null) {
                          keepPeriod();
                          selectTrade(flowHover.targetTradeId);
                          void navigate("/journal");
                        } else if (flowHover.targetDay !== null) {
                          jumpToDay(flowHover.targetDay);
                        }
                      }}
                    >
                      <svg width={flowModel.W} height={flowModel.H} role="img" aria-label="누적 실현손익 흐름">
                        <defs>
                          <linearGradient id="jrnFlowGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={flowModel.areaColor} stopOpacity="0.16" />
                            <stop offset="100%" stopColor={flowModel.areaColor} stopOpacity="0" />
                          </linearGradient>
                        </defs>
                        <text x="0" y="10">누적</text>
                        <text x="0" y={flowModel.top + flowModel.lineH + flowModel.gap - 4}>
                          {flowModel.single ? "거래마다, 누르면 차트로 복기합니다" : "날마다, 누르면 그날 매매를 복기합니다"}
                        </text>
                        <line className="jrn-z-dash" x1="0" x2={flowModel.W} y1={flowModel.y0} y2={flowModel.y0} />
                        <line className="jrn-z-line" x1="0" x2={flowModel.W} y1={flowModel.by0} y2={flowModel.by0} />
                        <path d={flowModel.dArea} fill="url(#jrnFlowGrad)" />
                        {flowModel.bars.map((b, i) => {
                          const bh = Math.max(2, Math.abs(b.v) * flowModel.bs);
                          return (
                            <rect
                              key={i}
                              className={b.v > 0 ? "jrn-f-up" : b.v < 0 ? "jrn-f-dn" : "jrn-f-flat"}
                              x={b.x - flowModel.bw / 2}
                              y={b.v >= 0 ? flowModel.by0 - bh : flowModel.by0}
                              width={flowModel.bw}
                              height={bh}
                              rx="1.5"
                              opacity="0.88"
                            />
                          );
                        })}
                        <path className="jrn-cum-path" d={flowModel.dLine} />
                        <circle className="jrn-f-ink" cx={flowModel.W} cy={flowModel.endY} r="3.2" />
                        {flowHover !== null && (
                          <line
                            className="jrn-guide"
                            x1={flowHover.x}
                            x2={flowHover.x}
                            y1={flowModel.top}
                            y2={flowModel.H - flowModel.axis}
                          />
                        )}
                        {flowModel.labels.map((l, i) => (
                          <text key={i} x={clamp(l.x, 12, flowModel.W - 24)} y={flowModel.H - 5}>
                            {l.text}
                          </text>
                        ))}
                      </svg>
                      {flowHover !== null && (
                        <TipDrop anchor={() => flowAnchor(flowHover.x)} placement="right" contentKey="flow">
                          <TipTitle>{flowHover.title}</TipTitle>
                          {flowHover.rows.map((r) => <TipRow key={r.label} name={r.label} tone={journalTone(r.tone)}>{r.value}</TipRow>)}
                        </TipDrop>
                      )}
                    </div>
                  )
                )}

                {view === "cal" && (
                  period.type === "year" || period.type === "all" ? (
                    <AnalyticsMonthGrid counting={counting} months={yearMonths} showYear={period.type === "all"} onPick={jumpToMonth} />
                  ) : (
                    <AnalyticsDayGrid counting={counting} weeks={calendarMonth.weeks} widest={calendarMonth.maxAbs} period={period} firstDay={range[0]} onPick={jumpToDay} />
                  )
                )}

                {view === "table" && (
                  symbolRows.length === 0 ? (
                    <div className="jrn-tl-empty">이 조건에 해당하는 청산 거래가 없습니다</div>
                  ) : (
                    <AnalyticsSymbolTable rows={symbolRows} summary={summary} counting={counting} afterCost={afterCost} onPick={jumpToSymbol} />
                  )
                )}
              </div>
              <div className="jrn-tl-hint">
                날짜·월·종목을 누르면 그 기간이나 종목만 남긴 매매 복기로 갑니다
              </div>
            </div>
          </section>

          <PeriodPnlSection
            allTrades={allTrades}
            filteredTrades={filteredTrades}
            sales={sales}
            counting={counting}
            summary={summary}
            range={range}
            today={today}
            onJumpToPeriod={jumpToPeriod}
          />
        </div>
      )}
    </div>
  );
}
