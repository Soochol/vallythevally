import { useEffect, useRef, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isIndexCode } from "../../lib/symbol";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import {
  type ConsensusAxisPoint,
  DirectionBar,
  EmptyState,
  Skeleton,
} from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import {
  type FlowAxisState,
  SPOOFING_COST_LABEL,
  STRIP_BUCKETS,
} from "./flowModel";
import { useStockFlow } from "./useStockFlow";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const DIR_GLYPH = { up: "▲", down: "▼", flat: "" } as const;

export interface StockFlowSectionProps {
  readonly code: SymbolCode;
  readonly liveActive: boolean;
  readonly onConsensusChange?: (axes: readonly ConsensusAxisPoint[]) => void;
}

export function StockFlowSection({
  code,
  liveActive,
  onConsensusChange,
}: StockFlowSectionProps) {
  const beforeConnect = useBeforeConnect();
  const isIndex = isIndexCode(code);

  if (isIndex) {
    return (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title="지수는 종목 수급을 제공하지 않습니다" />
      </div>
    );
  }

  if (beforeConnect !== null) {
    return (
      <div className="phone-stock-section-empty">
        <BeforeConnectCard notice={beforeConnect} />
      </div>
    );
  }

  return (
    <StockFlowContent
      code={code}
      liveActive={liveActive}
      onConsensusChange={onConsensusChange}
    />
  );
}

function StockFlowContent({
  code,
  liveActive,
  onConsensusChange,
}: StockFlowSectionProps) {
  const { model, loading } = useStockFlow(code, liveActive);

  useEffect(() => {
    onConsensusChange?.(model.consensusAxes);
  }, [model.consensusAxes, onConsensusChange]);

  if (loading) {
    return (
      <div className="phone-stock-section-empty">
        <Skeleton label="수급 불러오는 중" shape="row" rows={5} />
      </div>
    );
  }

  return (
    <div className="phone-stock-flow-scroll" data-testid="phone-stock-flow">
      <div className="phone-stock-flow-summary" data-testid="phone-stock-flow-summary">
        <div className="phone-stock-flow-summary-main">
          <strong className="num text-m font-[600]">
            {`주체 ${model.totalCount} 중 ${model.availableCount} 확보`}
          </strong>
          {model.availableCount > 0 && (
            <span className="num text-s text-text-2">
              {`매수 ${model.buyCount} · 매도 ${model.sellCount}`}
            </span>
          )}
        </div>
        <span className="text-xs text-text-3">1분마다 갱신</span>
      </div>

      <ul className="phone-stock-flow-axes" aria-label="다섯 주체 수급">
        {model.axes.map((axis) => (
          <FlowAxisRow key={axis.key} axis={axis} />
        ))}
      </ul>

      <FlowStripCard axes={model.axes} availableCount={model.availableCount} />
    </div>
  );
}

function FlowAxisRow({ axis }: { readonly axis: FlowAxisState }) {
  if (axis.kind === "missing") {
    return (
      <li
        data-flow-axis={axis.key}
        data-axis-state="missing"
        className="phone-stock-axis-row phone-stock-axis-missing"
      >
        <div className="phone-stock-axis-head">
          <span className="phone-stock-axis-title">
            <span
              aria-hidden="true"
              className="phone-stock-axis-dot"
              style={{ background: `var(${axis.colorVar})` }}
            />
            <span className="font-[600] text-text-2">{axis.label}</span>
          </span>
          <span className="phone-stock-cost-badge">{SPOOFING_COST_LABEL[axis.cost]}</span>
          <span className="text-xs text-text-3">{axis.reason}</span>
        </div>
      </li>
    );
  }

  const glyph = DIR_GLYPH[axis.direction];
  return (
    <li
      data-flow-axis={axis.key}
      data-axis-state="available"
      className="phone-stock-axis-row"
    >
      <div className="phone-stock-axis-head">
        <span className="phone-stock-axis-title">
          <span
            aria-hidden="true"
            className="phone-stock-axis-dot"
            style={{ background: `var(${axis.colorVar})` }}
          />
          <span className="font-[600] text-text">{axis.label}</span>
        </span>
        <span className="phone-stock-cost-badge" data-cost={axis.cost}>
          {SPOOFING_COST_LABEL[axis.cost]}
        </span>
      </div>

      <div className="phone-stock-axis-meter">
        <DirectionBar
          value={axis.normalizedValue}
          maxAbs={1}
          width="100%"
          label={`${axis.label} ${axis.valueText}`}
          className="phone-stock-axis-dirbar"
        />
        <strong className={`num phone-stock-axis-val ${DIR_CLASS[axis.direction]}`}>
          {glyph && <span aria-hidden="true">{glyph} </span>}
          {axis.valueText}
        </strong>
      </div>

      <p className="phone-stock-axis-evidence">{axis.evidence}</p>
    </li>
  );
}

function FlowStripCard({
  axes,
  availableCount,
}: {
  readonly axes: readonly FlowAxisState[];
  readonly availableCount: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const theme = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const width = Math.max(240, canvas.clientWidth || 300);
    const rowHeight = 18;
    const rowGap = 4;
    const height = axes.length * rowHeight + (axes.length - 1) * rowGap;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);

    const rootStyle = getComputedStyle(document.documentElement);
    const upColor = rootStyle.getPropertyValue("--up").trim() || "currentColor";
    const downColor = rootStyle.getPropertyValue("--down").trim() || "currentColor";
    const flatColor = rootStyle.getPropertyValue("--text-2").trim() || "currentColor";
    const lineColor = rootStyle.getPropertyValue("--line").trim() || "currentColor";
    const surfaceColor = rootStyle.getPropertyValue("--surface").trim() || "transparent";

    const cellGap = 2;
    const cellW = Math.max(2, (width - cellGap * (STRIP_BUCKETS - 1)) / STRIP_BUCKETS);

    axes.forEach((axis, rowIndex) => {
      const y = rowIndex * (rowHeight + rowGap);
      if (axis.kind === "missing") {
        context.fillStyle = surfaceColor;
        context.fillRect(0, y, width, rowHeight);
        context.strokeStyle = lineColor;
        context.lineWidth = 1;
        context.beginPath();
        for (let x = -rowHeight; x < width + rowHeight; x += 8) {
          context.moveTo(x, y + rowHeight);
          context.lineTo(x + rowHeight, y);
        }
        context.stroke();
        return;
      }

      for (let col = 0; col < STRIP_BUCKETS; col += 1) {
        const value = axis.strip[col] ?? null;
        const x = col * (cellW + cellGap);
        if (value === null) {
          context.globalAlpha = 0.25;
          context.fillStyle = flatColor;
          context.fillRect(x, y, cellW, rowHeight);
          continue;
        }
        if (Math.abs(value) < 0.05) {
          context.globalAlpha = 0.35;
          context.fillStyle = flatColor;
          context.fillRect(x, y, cellW, rowHeight);
          continue;
        }
        context.globalAlpha = 0.28 + Math.min(1, Math.abs(value)) * 0.72;
        context.fillStyle = value > 0 ? upColor : downColor;
        context.fillRect(x, y, cellW, rowHeight);
      }
      context.globalAlpha = 1;
    });
  }, [axes, theme]);

  return (
    <section className="phone-stock-strip-card" aria-label="최근 30분 주체별 띠">
      <div className="phone-stock-strip-head">
        <strong className="text-s font-[600]">최근 30분 × 5주체</strong>
        <span className="text-xs text-text-3">1분 칸 · 매수 ▲ / 매도 ▼</span>
      </div>

      <div className="phone-stock-strip-body">
        <div className="phone-stock-strip-labels" aria-hidden="true">
          {axes.map((axis) => (
            <span key={axis.key} className="phone-stock-strip-label">
              <span
                className="phone-stock-axis-dot"
                style={{ background: `var(${axis.colorVar})` }}
              />
              <span>{axis.shortLabel}</span>
            </span>
          ))}
        </div>
        <canvas
          ref={canvasRef}
          role="img"
          data-testid="phone-stock-flow-strip"
          data-available-axes={availableCount}
          aria-label={`최근 30분 5주체 1분 띠, ${availableCount}개 주체 자료 확보`}
          className="phone-stock-strip-canvas"
        />
      </div>

      <div className="num phone-stock-strip-ticks">
        <span>30분 전</span>
        <span>15분 전</span>
        <span>지금</span>
      </div>
    </section>
  );
}
