import { type KeyboardEvent, type PointerEvent, useMemo, useRef, useState } from "react";
import { type EtfSharesDays, useEtfShares } from "../../api/etf";
import type { EtfSharesPoint } from "../../api/generated/EtfSharesPoint";
import { ApiRequestError } from "../../api/http";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { Failure, Loading, Notice } from "./EtfStates";
import { HelpTip } from "./HelpTip";
import { type KpiCell, KpiStrip } from "./KpiStrip";
import { SharesNotConfiguredCard, SharesStatusBanner } from "./SharesStatusCard";
import { SortHeader } from "./SortHeader";
import {
  flowDirectionOf,
  formatAumWon,
  formatFlowWon,
  formatPremiumBps,
  formatSharesCount,
  formatSignedPercent,
} from "./etfModel";
import type { SharesDaysOption, SharesOverlayKey, SharesUrlState } from "./etfUrlState";
import { type SortAccessors, nextSort, sortRows } from "./tableSort";
import { TableHead } from "../ui/ColHead";

const LEDGER_VISIBLE_ROWS = 10;

const DAYS_CHOICES: readonly SegmentedOption<SharesDaysOption>[] = [
  { value: "20", label: "20일" },
  { value: "60", label: "60일" },
  { value: "120", label: "120일" },
];

const OVERLAY_OPTIONS: readonly { key: SharesOverlayKey; label: string; tone: string }[] = [
  { key: "shares", label: "상장좌수", tone: "accent" },
  { key: "cumFlow", label: "누적 순유입", tone: "series1" },
  { key: "aum", label: "순자산(AUM)", tone: "ind1" },
  { key: "nav", label: "NAV", tone: "series2" },
];

const LEDGER_ACCESSORS: SortAccessors<EtfSharesPoint> = {
  date: (point) => point.date,
  shares: (point) => point.listedShares,
  delta: (point) => (point.splitAdjusted ? 0 : point.shareDelta),
  flow: (point) => (point.splitAdjusted ? 0 : point.netFlowWon),
  cumFlow: (point) => point.cumNetFlowWon,
  aum: (point) => point.aumWon,
  nav: (point) => point.nav,
  close: (point) => point.closePrice,
};

export const toSharesDays = (value: SharesDaysOption): EtfSharesDays =>
  value === "20" ? 20 : value === "120" ? 120 : 60;

const CHART_W = 900;
const CHART_H = 370;
const PAD_L = 74;
const PAD_R = 72;
const TOP_Y = 20;
const TOP_H = 176;
const TOP_BOT = TOP_Y + TOP_H;
const BOT_Y = TOP_BOT + 26;
const BOT_H = 110;
const BOT_BOT = BOT_Y + BOT_H;
const PLOT_W = CHART_W - PAD_L - PAD_R;

interface AxisScale {
  min: number;
  max: number;
  y: (value: number) => number;
}

function makeScale(values: readonly number[], includeZero: boolean): AxisScale {
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (includeZero) {
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const span = Math.max(1, max - min);
  const lo = min - span * 0.08;
  const full = span * 1.16;
  return {
    min: lo,
    max: lo + full,
    y: (value: number) => TOP_BOT - ((value - lo) / full) * TOP_H,
  };
}

function SharesComboChart({
  points,
  overlays,
  desktop,
}: {
  points: readonly EtfSharesPoint[];
  overlays: Record<SharesOverlayKey, boolean>;
  desktop: boolean;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const count = points.length;
  const xAt = (idx: number) => PAD_L + (count <= 1 ? PLOT_W / 2 : (idx / (count - 1)) * PLOT_W);

  const sharesScale = useMemo(() => makeScale(points.map((p) => p.listedShares), false), [points]);
  const cumScale = useMemo(() => makeScale(points.map((p) => p.cumNetFlowWon), true), [points]);
  const aumScale = useMemo(() => makeScale(points.map((p) => p.aumWon), false), [points]);
  const navScale = useMemo(() => makeScale(points.map((p) => p.nav), false), [points]);

  const secondaryKey: SharesOverlayKey | null = overlays.cumFlow
    ? "cumFlow"
    : overlays.aum
      ? "aum"
      : overlays.nav
        ? "nav"
        : null;

  const maxAbsFlow = useMemo(
    () => Math.max(100_000_000, ...points.map((p) => Math.abs(p.netFlowWon))),
    [points],
  );

  const midBot = BOT_Y + BOT_H / 2;
  const barWidth = Math.max(3, Math.min(14, (PLOT_W / Math.max(1, count)) * 0.65));

  const sharesPolyline = points.map((p, i) => `${xAt(i).toFixed(1)},${sharesScale.y(p.listedShares).toFixed(1)}`).join(" ");
  const sharesArea =
    count > 0
      ? `M ${xAt(0).toFixed(1)},${TOP_BOT} L ${sharesPolyline.replace(/ /g, " L ")} L ${xAt(count - 1).toFixed(1)},${TOP_BOT} Z`
      : "";

  const cumPolyline = points.map((p, i) => `${xAt(i).toFixed(1)},${cumScale.y(p.cumNetFlowWon).toFixed(1)}`).join(" ");
  const aumPolyline = points.map((p, i) => `${xAt(i).toFixed(1)},${aumScale.y(p.aumWon).toFixed(1)}`).join(" ");
  const navPolyline = points.map((p, i) => `${xAt(i).toFixed(1)},${navScale.y(p.nav).toFixed(1)}`).join(" ");

  const xTickIndices = useMemo(() => {
    const tickCount = Math.min(6, count);
    if (tickCount === 0) return [];
    return Array.from({ length: tickCount }, (_, idx) =>
      Math.round((idx / Math.max(1, tickCount - 1)) * (count - 1)),
    );
  }, [count]);

  const updatePointerIndex = (event: PointerEvent<SVGRectElement>) => {
    const svg = svgRef.current;
    if (svg === null || count === 0) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((event.clientX - rect.left) / rect.width) * CHART_W;
    const ratio = Math.max(0, Math.min(1, (relX - PAD_L) / PLOT_W));
    setHoveredIdx(Math.round(ratio * (count - 1)));
  };

  const handleStageKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setHoveredIdx((current) => Math.max(0, (current ?? count - 1) - 1));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setHoveredIdx((current) => Math.min(count - 1, current === null ? 0 : current + 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setHoveredIdx(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setHoveredIdx(count - 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setHoveredIdx(null);
    }
  };

  const latest = points[count - 1]!;
  const hovered = hoveredIdx !== null ? points[hoveredIdx] ?? null : null;
  const hoverX = hoveredIdx !== null ? xAt(hoveredIdx) : 0;
  const placeLeft = hoverX > CHART_W * 0.6;

  return (
    <>
      <div className="etf-lens-bar" data-hover={hovered !== null ? "true" : "false"} role="status">
        {hovered !== null ? (
          <>
            <span className="etf-lens-focus-name">{hovered.date}</span>
            <span className="etf-lens-focus-stat">
              상장좌수 {hovered.listedShares.toLocaleString("ko-KR")}좌
            </span>
            <span className="etf-lens-focus-stat">
              증감 {hovered.splitAdjusted ? "분할보정" : formatSharesCount(hovered.shareDelta, true)}
            </span>
            <span className="etf-lens-focus-stat">
              순유입 {hovered.splitAdjusted ? "0억" : formatFlowWon(hovered.netFlowWon, true)}
            </span>
            <span className="etf-lens-focus-stat">누적 {formatFlowWon(hovered.cumNetFlowWon, true)}</span>
            <span className="etf-lens-focus-stat">AUM {formatAumWon(hovered.aumWon)}</span>
          </>
        ) : (
          <>
            <span className="etf-lens-swatch" data-swatch="accent">
              상장좌수 {formatSharesCount(latest.listedShares)}
            </span>
            <span className="etf-lens-swatch" data-swatch="up">
              일별 순유입
            </span>
            <span className="etf-lens-swatch" data-swatch="down">
              일별 순유출
            </span>
            <span className="etf-lens-note">
              {desktop
                ? `구간 누적 ${formatFlowWon(latest.cumNetFlowWon, true)} · 포인터나 좌우 화살표로 날짜별 좌수·자금·NAV를 봅니다`
                : `구간 누적 ${formatFlowWon(latest.cumNetFlowWon, true)}`}
            </span>
          </>
        )}
      </div>

      <div
        className="etf-shares-stage"
        ref={stageRef}
        tabIndex={0}
        role="group"
        aria-label="일자별 상장좌수 및 추정 순자금 유출입 차트"
        onFocus={() => setHoveredIdx((current) => (current === null && count > 0 ? count - 1 : current))}
        onBlur={() => setHoveredIdx(null)}
        onKeyDown={handleStageKeyDown}
      >
        <svg
          ref={svgRef}
          className="etf-shares-svg"
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          role="img"
          aria-label="일자별 상장좌수 및 추정 순자금 유출입 차트"
        >
          <text x={PAD_L + 4} y={TOP_Y + 11} className="etf-shares-section-label">
            상장좌수 추이 (좌축)
          </text>
          <text x={PAD_L + 4} y={BOT_Y - 6} className="etf-shares-section-label">
            일별 추정 순유입 · 순유출
          </text>

          {[0, 0.33, 0.67, 1].map((step) => {
            const y = TOP_BOT - step * TOP_H;
            const value = sharesScale.min + step * (sharesScale.max - sharesScale.min);
            return (
              <g key={step}>
                <line x1={PAD_L} y1={y} x2={CHART_W - PAD_R} y2={y} className="etf-curve-grid" />
                <text x={PAD_L - 8} y={y + 4} textAnchor="end" className="etf-shares-axis">
                  {formatSharesCount(Math.round(value))}
                </text>
              </g>
            );
          })}

          {secondaryKey !== null &&
            [0, 0.5, 1].map((step) => {
              const y = TOP_BOT - step * TOP_H;
              const scale =
                secondaryKey === "cumFlow" ? cumScale : secondaryKey === "aum" ? aumScale : navScale;
              const value = scale.min + step * (scale.max - scale.min);
              const text =
                secondaryKey === "cumFlow"
                  ? formatFlowWon(value, true)
                  : secondaryKey === "aum"
                    ? formatAumWon(value)
                    : `${Math.round(value).toLocaleString("ko-KR")}원`;
              return (
                <text
                  key={step}
                  x={CHART_W - PAD_R + 8}
                  y={y + 4}
                  textAnchor="start"
                  className="etf-shares-axis-right"
                  data-overlay={secondaryKey}
                >
                  {text}
                </text>
              );
            })}

          {overlays.shares && count > 0 && (
            <>
              <path d={sharesArea} className="etf-curve-area" />
              <polyline points={sharesPolyline} fill="none" className="etf-curve-line" />
            </>
          )}
          {overlays.cumFlow && count > 0 && (
            <polyline points={cumPolyline} fill="none" className="etf-shares-line-cum" />
          )}
          {overlays.aum && count > 0 && (
            <polyline points={aumPolyline} fill="none" className="etf-shares-line-aum" />
          )}
          {overlays.nav && count > 0 && (
            <polyline points={navPolyline} fill="none" className="etf-shares-line-nav" />
          )}

          <line x1={PAD_L} y1={TOP_BOT} x2={CHART_W - PAD_R} y2={TOP_BOT} className="etf-curve-grid" />
          <line x1={PAD_L} y1={midBot} x2={CHART_W - PAD_R} y2={midBot} className="etf-shares-zero" />

          <text x={PAD_L - 8} y={BOT_Y + 10} textAnchor="end" className="etf-shares-axis" data-tone="up">
            +{formatFlowWon(maxAbsFlow, false)}
          </text>
          <text x={PAD_L - 8} y={midBot + 4} textAnchor="end" className="etf-shares-axis">
            0
          </text>
          <text x={PAD_L - 8} y={BOT_BOT - 2} textAnchor="end" className="etf-shares-axis" data-tone="down">
            -{formatFlowWon(maxAbsFlow, false)}
          </text>

          {points.map((point, idx) => {
            const cx = xAt(idx);
            if (point.splitAdjusted) {
              return (
                <g key={point.date} data-split-date={point.date}>
                  <line x1={cx} y1={TOP_Y} x2={cx} y2={BOT_BOT} className="etf-shares-split-line" />
                  <text x={cx} y={TOP_Y + 14} textAnchor="middle" className="etf-shares-split-label">
                    분할보정
                  </text>
                </g>
              );
            }
            const h = (Math.abs(point.netFlowWon) / maxAbsFlow) * (BOT_H / 2 - 6);
            const y = point.netFlowWon >= 0 ? midBot - h : midBot;
            return (
              <rect
                key={point.date}
                x={cx - barWidth / 2}
                y={y}
                width={barWidth}
                height={Math.max(1.2, h)}
                rx={1.5}
                className="etf-shares-flow-bar"
                data-tone={point.netFlowWon >= 0 ? "up" : "down"}
              />
            );
          })}

          {xTickIndices.map((idx) => (
            <text
              key={idx}
              x={xAt(idx)}
              y={BOT_BOT + 18}
              textAnchor="middle"
              className="etf-shares-axis"
            >
              {points[idx]!.date.slice(5)}
            </text>
          ))}

          {hovered !== null && (
            <g className="etf-shares-crosshair">
              <line x1={hoverX} y1={TOP_Y} x2={hoverX} y2={BOT_BOT} className="etf-curve-hover-line" />
              {overlays.shares && (
                <circle
                  cx={hoverX}
                  cy={sharesScale.y(hovered.listedShares)}
                  r={4.5}
                  className="etf-curve-hover-dot"
                />
              )}
              {overlays.cumFlow && (
                <circle
                  cx={hoverX}
                  cy={cumScale.y(hovered.cumNetFlowWon)}
                  r={4}
                  className="etf-shares-hover-cum"
                />
              )}
            </g>
          )}

          <rect
            x={PAD_L}
            y={TOP_Y}
            width={PLOT_W}
            height={BOT_BOT - TOP_Y}
            className="etf-shares-hit"
            onPointerMove={updatePointerIndex}
            onPointerDown={updatePointerIndex}
            onPointerLeave={() => setHoveredIdx(null)}
          />
        </svg>

        {hovered !== null && (
          <div
            className="etf-shares-tooltip"
            data-testid="etf-shares-tooltip"
            data-side={placeLeft ? "left" : "right"}
          >
            <div className="etf-radar-tt-head">
              <strong>{hovered.date}</strong>
              {hovered.splitAdjusted ? (
                <Badge tone="warning">분할보정</Badge>
              ) : (
                <Badge
                  tone={
                    hovered.netFlowWon > 0 ? "up" : hovered.netFlowWon < 0 ? "down" : "neutral"
                  }
                >
                  {hovered.netFlowWon > 0 ? "설정 유입" : hovered.netFlowWon < 0 ? "환매 유출" : "변동 없음"}
                </Badge>
              )}
            </div>
            <dl className="etf-shares-tt-grid">
              <dt>상장좌수</dt>
              <dd>{hovered.listedShares.toLocaleString("ko-KR")}좌</dd>
              <dt>좌수 증감</dt>
              <dd data-direction={flowDirectionOf(hovered.shareDelta)}>
                {hovered.splitAdjusted ? "분할 (0 처리)" : formatSharesCount(hovered.shareDelta, true)}
              </dd>
              <dt>추정 순유입</dt>
              <dd data-direction={flowDirectionOf(hovered.netFlowWon)}>
                {hovered.splitAdjusted ? "0억" : formatFlowWon(hovered.netFlowWon, true)}
              </dd>
              <dt>구간 누적</dt>
              <dd data-direction={flowDirectionOf(hovered.cumNetFlowWon)}>
                {formatFlowWon(hovered.cumNetFlowWon, true)}
              </dd>
              <dt>순자산총액</dt>
              <dd>{formatAumWon(hovered.aumWon)}</dd>
              <dt>NAV / 종가</dt>
              <dd>
                {Math.round(hovered.nav).toLocaleString("ko-KR")} /{" "}
                {hovered.closePrice.toLocaleString("ko-KR")}원
              </dd>
              <dt>괴리율</dt>
              <dd>{formatPremiumBps(hovered.premiumBps)}</dd>
            </dl>
          </div>
        )}
      </div>
    </>
  );
}

interface SharesTabProps {
  code: string;
  state: SharesUrlState;
  onChange: (next: SharesUrlState) => void;
  onOpenFlows: () => void;
  onOpenHistory: () => void;
}

export function SharesTab({ code, state, onChange, onOpenFlows, onOpenHistory }: SharesTabProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const { days: daysOption, overlays: activeOverlays, order } = state;
  const [showAllLedger, setShowAllLedger] = useState(false);
  const overlays = useMemo<Record<SharesOverlayKey, boolean>>(
    () => ({
      shares: activeOverlays.includes("shares"),
      cumFlow: activeOverlays.includes("cumFlow"),
      aum: activeOverlays.includes("aum"),
      nav: activeOverlays.includes("nav"),
    }),
    [activeOverlays],
  );
  const series = useEtfShares(code, toSharesDays(daysOption));

  const toggleOverlay = (key: SharesOverlayKey) => {
    const active = activeOverlays.includes(key);
    if (active && activeOverlays.length <= 1) return;
    const next = active ? activeOverlays.filter((item) => item !== key) : [...activeOverlays, key];
    onChange({ ...state, overlays: next });
  };

  const points = series.data?.points ?? [];
  const effectiveOrder = order ?? { key: "date", descending: true };
  const sortedLedger = useMemo(
    () => sortRows(points, effectiveOrder, LEDGER_ACCESSORS),
    [points, effectiveOrder],
  );
  const shownLedger = showAllLedger ? sortedLedger : sortedLedger.slice(0, LEDGER_VISIBLE_ROWS);

  if (series.isPending) return <Loading label="상장좌수·자금 흐름을 불러오는 중입니다" />;
  if (series.isError) {
    const missing = series.error instanceof ApiRequestError && series.error.code === "not_found";
    return missing ? (
      <Notice title="상장좌수 자료가 없는 ETF입니다" role="alert">
        {code} 코드의 KRX 상장좌수 수집본을 찾지 못했습니다.
      </Notice>
    ) : (
      <Failure what="상장좌수·자금 흐름" retry={() => void series.refetch()} />
    );
  }

  const { status, inCatalog, latest } = series.data;

  if (status.state === "not_configured") {
    return <SharesNotConfiguredCard />;
  }

  if (latest === null || points.length === 0) {
    return (
      <>
        <SharesStatusBanner status={status} />
        <Notice title="수집된 상장좌수 시계열이 아직 없습니다">
          KRX 일별매매정보가 수집되면 날짜별 상장좌수와 순자금 유출입이 여기에 표시됩니다.
        </Notice>
      </>
    );
  }

  const prevPoint = points.length >= 2 ? points[points.length - 2]! : latest;
  const lastPoint = points[points.length - 1]!;
  const daySharePct =
    prevPoint.listedShares > 0 && !lastPoint.splitAdjusted
      ? (lastPoint.shareDelta / prevPoint.listedShares) * 100
      : null;
  const hasSplit = points.some((p) => p.splitAdjusted);

  const kpiCells: readonly KpiCell[] = [
    {
      label: "현재 상장좌수",
      value: formatSharesCount(latest.listedShares),
      sub: (
        <span data-direction={flowDirectionOf(lastPoint.shareDelta)}>
          전일 대비 {formatSharesCount(lastPoint.shareDelta, true)} ({formatSignedPercent(daySharePct)})
        </span>
      ),
    },
    {
      label: "순자산총액 (AUM)",
      value: formatAumWon(latest.aumWon),
      sub: `NAV ${Math.round(latest.nav).toLocaleString("ko-KR")}원 · 괴리율 ${formatPremiumBps(latest.premiumBps)}`,
    },
    {
      label: "5일 누적 순유입",
      value: formatFlowWon(latest.netFlow5dWon, true),
      valueClassName: "etf-flow-kpi",
      valueDirection: flowDirectionOf(latest.netFlow5dWon),
      sub: `좌수 ${formatSignedPercent(latest.shareChange5dPct)}${
        Math.abs(latest.streakDays) >= 2
          ? ` · ${latest.streakDays > 0 ? `▲${latest.streakDays}일 연속` : `▼${Math.abs(latest.streakDays)}일 연속`}`
          : ""
      }`,
    },
    {
      label: "20일 누적 순유입",
      value: formatFlowWon(latest.netFlow20dWon, true),
      valueClassName: "etf-flow-kpi",
      valueDirection: flowDirectionOf(latest.netFlow20dWon),
      sub: `좌수 ${formatSignedPercent(latest.shareChange20dPct)}`,
    },
  ];

  const handleSort = (key: string) => {
    onChange({ ...state, order: nextSort(effectiveOrder, key) });
  };

  if (!desktop) {
    return (
      <>
        <SharesStatusBanner status={status} />

        <section className="phone-etf-kpi-grid" aria-label="상장좌수 요약">
          <div className="phone-etf-kpi">
            <span className="phone-etf-kpi-label">현재 상장좌수</span>
            <span className="phone-etf-kpi-val">{formatSharesCount(latest.listedShares)}</span>
            <span className="phone-etf-kpi-sub">
              전일 대비 {formatSharesCount(lastPoint.shareDelta, true)} ({formatSignedPercent(daySharePct)})
            </span>
          </div>
          <div className="phone-etf-kpi">
            <span className="phone-etf-kpi-label">순자산총액</span>
            <span className="phone-etf-kpi-val">{formatAumWon(latest.aumWon)}</span>
            <span className="phone-etf-kpi-sub">
              NAV {Math.round(latest.nav).toLocaleString("ko-KR")}원
            </span>
          </div>
          <div className="phone-etf-kpi">
            <span className="phone-etf-kpi-label">5일 순유입</span>
            <span
              className="phone-etf-kpi-val"
              data-direction={flowDirectionOf(latest.netFlow5dWon)}
            >
              {formatFlowWon(latest.netFlow5dWon, true)}
            </span>
            <span className="phone-etf-kpi-sub">좌수 {formatSignedPercent(latest.shareChange5dPct)}</span>
          </div>
          <div className="phone-etf-kpi">
            <span className="phone-etf-kpi-label">20일 순유입</span>
            <span
              className="phone-etf-kpi-val"
              data-direction={flowDirectionOf(latest.netFlow20dWon)}
            >
              {formatFlowWon(latest.netFlow20dWon, true)}
            </span>
            <span className="phone-etf-kpi-sub">좌수 {formatSignedPercent(latest.shareChange20dPct)}</span>
          </div>
        </section>

        <section className="phone-etf-card" aria-label="상장좌수·자금 유출입 차트">
          <div className="phone-etf-sec-row">
            <h3 className="phone-etf-sec-title">상장좌수 · 추정 순유입</h3>
            {hasSplit && <Badge tone="warning">분할 보정</Badge>}
          </div>
          <div className="phone-etf-chip-scroll" role="group" aria-label="시계열 기간">
            {DAYS_CHOICES.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className="phone-etf-chip-btn"
                aria-pressed={daysOption === opt.value}
                onClick={() => onChange({ ...state, days: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="phone-etf-chip-scroll" role="group" aria-label="보조 추이선">
            {OVERLAY_OPTIONS.map((option) => (
              <button
                key={option.key}
                type="button"
                className="phone-etf-chip-btn"
                aria-pressed={overlays[option.key]}
                onClick={() => toggleOverlay(option.key)}
              >
                <span className="etf-overlay-dot" data-tone={option.tone} aria-hidden="true" />
                {option.label}
              </button>
            ))}
          </div>
          <SharesComboChart points={points} overlays={overlays} desktop={false} />
        </section>

        <section className="phone-etf-card" aria-label="일별 상장좌수 원장">
          <div className="phone-etf-sec-row">
            <h3 className="phone-etf-sec-title">일별 내역 ({points.length}영업일)</h3>
          </div>
          <div className="phone-etf-chip-wrap">
            <button type="button" className="phone-etf-btn" onClick={onOpenFlows}>
              전체 자금 흐름
            </button>
            {inCatalog && (
              <button type="button" className="phone-etf-btn" onClick={onOpenHistory}>
                바뀐 종목 보기
              </button>
            )}
          </div>
          <div className="phone-etf-ledger-list">
            {shownLedger.map((point) => (
              <div key={point.date} className="phone-etf-ledger-row" data-date={point.date}>
                <span className="phone-etf-row-main">
                  <span className="phone-etf-row-title">
                    {point.date} {point.splitAdjusted && <Badge tone="warning">분할보정</Badge>}
                  </span>
                  <span className="phone-etf-row-sub">
                    <span>좌수 {formatSharesCount(point.listedShares)}</span>
                    <span>
                      {point.splitAdjusted
                        ? "분할"
                        : formatSharesCount(point.shareDelta, true)}
                    </span>
                  </span>
                </span>
                <span className="phone-etf-row-side">
                  <span
                    className="phone-etf-row-val"
                    data-direction={flowDirectionOf(point.splitAdjusted ? 0 : point.netFlowWon)}
                  >
                    {point.splitAdjusted ? "0억" : formatFlowWon(point.netFlowWon, true)}
                  </span>
                  <span className="phone-etf-row-note">
                    AUM {formatAumWon(point.aumWon)}
                  </span>
                </span>
              </div>
            ))}
          </div>
          {sortedLedger.length > LEDGER_VISIBLE_ROWS && (
            <button
              type="button"
              className="phone-etf-btn"
              aria-expanded={showAllLedger}
              onClick={() => setShowAllLedger(!showAllLedger)}
            >
              {showAllLedger
                ? `상위 ${LEDGER_VISIBLE_ROWS}개만 보기`
                : `모두 보기 (${sortedLedger.length}개)`}
            </button>
          )}
        </section>
      </>
    );
  }

  return (
    <>
      <SharesStatusBanner status={status} />

      <KpiStrip label="상장좌수 요약" cells={kpiCells} />

      <section className="etf-card etf-card-wide" aria-label="상장좌수·자금 유출입 차트">
        <div className="etf-card-head">
          <h3 className="page-section-title">
            일자별 상장좌수 · 추정 순자금 유출입
            {hasSplit && <Badge tone="warning">분할 보정 포함</Badge>}
            <HelpTip
              label="좌수·자금 차트 설명"
              text="상단은 상장좌수 및 보조 추이선, 하단은 일별 추정 순유입·순유출(Δ상장좌수 × 당일 NAV) 막대입니다."
            />
          </h3>
          <div className="etf-controls">
            <div className="etf-chip-row" role="group" aria-label="보조 추이선">
              {OVERLAY_OPTIONS.map((option) => (
                <Chip
                  key={option.key}
                  pressed={overlays[option.key]}
                  onPressedChange={() => toggleOverlay(option.key)}
                >
                  <span className="etf-overlay-dot" data-tone={option.tone} aria-hidden="true" />
                  {option.label}
                </Chip>
              ))}
            </div>
            <span className="etf-controls-sep" aria-hidden="true" />
            <Segmented
              label="시계열 기간"
              mode="pressed"
              size="sm"
              className="etf-seg-inline"
              options={DAYS_CHOICES}
              value={daysOption}
              onChange={(next) => onChange({ ...state, days: next })}
            />
          </div>
        </div>
        <SharesComboChart points={points} overlays={overlays} desktop={true} />
      </section>

      <section className="etf-card etf-card-wide" aria-label="일별 상장좌수 원장">
        <div className="etf-card-head">
          <h3 className="page-section-title">일별 상장좌수 · 자금 유출입 원장 ({points.length}영업일)</h3>
          <div className="etf-entity-actions">
            <button type="button" className="btn btn-sm" onClick={onOpenFlows}>
              전체 자금 흐름
            </button>
            {inCatalog && (
              <button type="button" className="btn btn-sm" onClick={onOpenHistory}>
                PDF 편입 변경 보기
              </button>
            )}
          </div>
        </div>
        <div className="etf-table-wrap">
          <table className="etf-table" aria-label="일별 상장좌수 원장 표">
            <TableHead data-surface="page">
              <tr>
                <SortHeader columnKey="date" label="기준일" sort={effectiveOrder} onSort={handleSort} />
                <SortHeader columnKey="shares" label="상장좌수" sort={effectiveOrder} onSort={handleSort} numeric />
                <SortHeader columnKey="delta" label="좌수 증감" sort={effectiveOrder} onSort={handleSort} numeric hide="s" />
                <SortHeader columnKey="flow" label="추정 순유입/유출" sort={effectiveOrder} onSort={handleSort} numeric />
                <SortHeader columnKey="cumFlow" label="구간 누적" sort={effectiveOrder} onSort={handleSort} numeric hide="m" />
                <SortHeader columnKey="aum" label="순자산총액" sort={effectiveOrder} onSort={handleSort} numeric hide="s" />
                <SortHeader columnKey="nav" label="NAV" sort={effectiveOrder} onSort={handleSort} numeric hide="m" />
                <SortHeader columnKey="close" label="종가 (괴리율)" sort={effectiveOrder} onSort={handleSort} numeric hide="m" />
              </tr>
            </TableHead>
            <tbody>
              {shownLedger.map((point) => (
                <tr key={point.date} data-date={point.date}>
                  <td>
                    <span className="etf-kind-cell">
                      <span>{point.date}</span>
                      {point.splitAdjusted && <Badge tone="warning">분할보정</Badge>}
                    </span>
                  </td>
                  <td className="etf-num">{point.listedShares.toLocaleString("ko-KR")}</td>
                  <td className="etf-num etf-hide-s" data-direction={flowDirectionOf(point.shareDelta)}>
                    {point.splitAdjusted
                      ? "분할 (0 처리)"
                      : point.shareDelta === 0
                        ? "-"
                        : `${point.shareDelta > 0 ? "+" : ""}${point.shareDelta.toLocaleString("ko-KR")}`}
                  </td>
                  <td className="etf-num" data-direction={flowDirectionOf(point.netFlowWon)}>
                    {point.splitAdjusted ? "0억" : formatFlowWon(point.netFlowWon, true)}
                  </td>
                  <td className="etf-num etf-hide-m" data-direction={flowDirectionOf(point.cumNetFlowWon)}>
                    {formatFlowWon(point.cumNetFlowWon, true)}
                  </td>
                  <td className="etf-num etf-hide-s">{formatAumWon(point.aumWon)}</td>
                  <td className="etf-num etf-hide-m">{Math.round(point.nav).toLocaleString("ko-KR")}원</td>
                  <td className="etf-num etf-hide-m">
                    {point.closePrice.toLocaleString("ko-KR")}원{" "}
                    <span className="etf-muted">({formatPremiumBps(point.premiumBps)})</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sortedLedger.length > LEDGER_VISIBLE_ROWS && (
            <button
              type="button"
              className="btn etf-show-all"
              aria-expanded={showAllLedger}
              onClick={() => setShowAllLedger(!showAllLedger)}
            >
              {showAllLedger
                ? `상위 ${LEDGER_VISIBLE_ROWS}개만 보기`
                : `모두 보기 (${sortedLedger.length}개)`}
            </button>
          )}
        </div>
      </section>
    </>
  );
}
