import { type KeyboardEvent, type PointerEvent, useMemo, useRef, useState } from "react";
import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import { useElementSize } from "../heatmap-page/useElementSize";
import { Chip } from "../ui/Chip";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { MaMarks } from "./HoldingsTable";
import { formatMedianRealChange, formatRealChange } from "./etfModel";
import type { RadarLimitOption, RadarScaleOption, RadarZoomPreset } from "./etfUrlState";
import {
  type RadarBrushDomain,
  computeRadarLayout,
  findNearestRadarItem,
  formatRadarTick,
  placeRadarLabels,
  rowEdgeCount,
  rowEtfCount,
  rowMagnitude,
} from "./radarLayout";

const SCALE_CHOICES: readonly SegmentedOption<RadarScaleOption>[] = [
  { value: "log", label: "로그" },
  { value: "lin", label: "선형" },
];

const RADAR_WIDTH_STEP = 16;

const ZOOM_PRESETS: readonly RadarZoomPreset[] = ["all", "hi", "dense", "surge", "new"];

interface DragState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  active: boolean;
}

export interface ConvictionRadarProps {
  rows: readonly EtfAccumulationRow[];
  direction: EtfAccumulationDirection;
  limit: RadarLimitOption;
  scale: RadarScaleOption;
  zoom: RadarZoomPreset;
  brush: RadarBrushDomain | null;
  selected: string | null;
  hovered: string | null;
  legend: readonly { tone: string; label: string }[];
  zoneLabel: string;
  nullLabel: string;
  verb: string;
  edgeLabel: string;
  countHeader: string;
  onLimitChange: (next: RadarLimitOption) => void;
  onScaleChange: (next: RadarScaleOption) => void;
  onZoomChange: (next: RadarZoomPreset) => void;
  onBrushChange: (next: RadarBrushDomain | null) => void;
  onResetZoom: () => void;
  onHoverChange: (code: string | null) => void;
  onSelect: (code: string) => void;
}

function zoomLabel(preset: RadarZoomPreset, direction: EtfAccumulationDirection, nullLabel: string): string {
  if (preset === "all") return "전체";
  if (preset === "hi") return "고확신";
  if (preset === "dense") return "밀집 구간";
  if (preset === "surge") return direction === "sell" ? "비중 급감" : "비중 급증";
  return nullLabel;
}

export function ConvictionRadar({
  rows,
  direction,
  limit,
  scale,
  zoom,
  brush,
  selected,
  hovered,
  legend,
  zoneLabel,
  nullLabel,
  verb,
  edgeLabel,
  countHeader,
  onLimitChange,
  onScaleChange,
  onZoomChange,
  onBrushChange,
  onResetZoom,
  onHoverChange,
  onSelect,
}: ConvictionRadarProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const { w: measuredW } = useElementSize(stageRef);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [radarHover, setRadarHover] = useState(false);

  const svgW = Math.max(300, measuredW > 0 ? Math.round(measuredW / RADAR_WIDTH_STEP) * RADAR_WIDTH_STEP : 640);

  const layout = useMemo(
    () =>
      computeRadarLayout(rows, {
        direction,
        width: svgW,
        limit,
        scale,
        zoom,
        brush,
      }),
    [rows, direction, svgW, limit, scale, zoom, brush],
  );

  const labels = useMemo(() => placeRadarLabels(layout, selected), [layout, selected]);

  const rowByCode = useMemo(() => new Map(rows.map((row) => [row.code, row])), [rows]);

  const limitChoices: readonly SegmentedOption<RadarLimitOption>[] = useMemo(
    () => [
      { value: "20", label: "Top 20" },
      { value: "50", label: "Top 50" },
      { value: "all", label: `전체 ${rows.length}` },
    ],
    [rows.length],
  );

  const isZoomed = brush !== null || zoom !== "all";
  const hoveredItem = hovered !== null ? layout.byCode.get(hovered) ?? null : null;
  const hoveredRow = hovered !== null ? rowByCode.get(hovered) ?? null : null;

  const ghostCoords = useMemo(() => {
    if (hoveredItem !== null || hoveredRow === null) return null;
    if (!layout.isInViewDomain(hoveredRow)) return null;
    const mag = rowMagnitude(hoveredRow, direction);
    const x = mag === null ? layout.laneX(hoveredRow.code) : layout.xFor(mag);
    const y = layout.yFor(rowEtfCount(hoveredRow, direction));
    return { x, y };
  }, [hoveredItem, hoveredRow, layout, direction]);

  const guideCoords = hoveredItem !== null ? { x: hoveredItem.cx, y: hoveredItem.cy, r: hoveredItem.r } : ghostCoords !== null ? { x: ghostCoords.x, y: ghostCoords.y, r: 6 } : null;
  const hasHoverInRadar = hovered !== null && layout.byCode.has(hovered);

  const pointOf = (event: PointerEvent<SVGRectElement>): [number, number] => {
    const svg = svgRef.current;
    if (svg === null) return [0, 0];
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return [0, 0];
    return [
      ((event.clientX - rect.left) * layout.width) / rect.width,
      ((event.clientY - rect.top) * layout.height) / rect.height,
    ];
  };

  const handlePointerDown = (event: PointerEvent<SVGRectElement>) => {
    if (event.pointerType === "mouse" && event.button === 0) {
      const [x, y] = pointOf(event);
      setDrag({ startX: x, startY: y, curX: x, curY: y, active: false });
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
  };

  const handlePointerMove = (event: PointerEvent<SVGRectElement>) => {
    const [x, y] = pointOf(event);
    if (drag !== null) {
      const active = Math.abs(x - drag.startX) > 8 && Math.abs(y - drag.startY) > 8;
      setDrag({ ...drag, curX: x, curY: y, active });
      return;
    }
    if (event.pointerType !== "mouse") return;
    const hit = findNearestRadarItem(layout.items, x, y, 14);
    setRadarHover(hit !== null);
    onHoverChange(hit !== null ? hit.row.code : null);
  };

  const handlePointerUp = (event: PointerEvent<SVGRectElement>) => {
    const [x, y] = pointOf(event);
    if (drag !== null && drag.active) {
      const xa = Math.min(drag.startX, x);
      const xb = Math.max(drag.startX, x);
      const ya = Math.min(drag.startY, y);
      const yb = Math.max(drag.startY, y);
      setDrag(null);
      setRadarHover(false);
      const c0 = Math.max(0.5, Math.floor(layout.invY(yb) + 0.5) - 0.5);
      const c1 = Math.max(c0 + 1, Math.ceil(layout.invY(ya) - 0.5) + 0.5);
      const lane =
        layout.viewDomain.lane === "only" || xa >= layout.divX
          ? "only"
          : xb > layout.divX && layout.viewDomain.lane === "side"
            ? "side"
            : "none";
      const x0 = lane === "only" ? layout.viewDomain.x0 : layout.invX(xa);
      const x1 = lane === "only" ? layout.viewDomain.x1 : layout.invX(Math.min(xb, layout.divX));
      onHoverChange(null);
      onBrushChange({ x0, x1, c0, c1, lane });
      return;
    }
    setDrag(null);
    const hit = findNearestRadarItem(layout.items, x, y, event.pointerType === "mouse" ? 14 : 24);
    if (hit !== null) {
      setRadarHover(false);
      onSelect(hit.row.code);
    }
  };

  const handlePointerLeave = () => {
    if (drag === null) {
      setRadarHover(false);
      onHoverChange(null);
    }
  };

  const handleDoubleClick = () => {
    if (isZoomed) {
      setRadarHover(false);
      onResetZoom();
    }
  };

  const handleSvgKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (layout.items.length === 0) return;
    const currentIdx = hovered !== null ? layout.items.findIndex((item) => item.row.code === hovered) : -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = layout.items[Math.min(layout.items.length - 1, currentIdx + 1)]!;
      setRadarHover(true);
      onHoverChange(next.row.code);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      const nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1;
      const next = layout.items[nextIdx]!;
      setRadarHover(true);
      onHoverChange(next.row.code);
    } else if ((event.key === "Enter" || event.key === " ") && hovered !== null) {
      event.preventDefault();
      setRadarHover(false);
      onSelect(hovered);
    } else if (event.key === "Escape") {
      setRadarHover(false);
      onHoverChange(null);
    }
  };

  const sortedBubbles = useMemo(() => layout.bubbles.toSorted((a, b) => b.r - a.r), [layout.bubbles]);
  const inViewCount = layout.inViewRows.length;
  const shownCount = layout.items.length;

  const liveSummary =
    hoveredRow === null
      ? ""
      : `${hoveredRow.name}, ${countHeader} ${rowEtfCount(hoveredRow, direction)}개, 중앙 실질 증감 ${
          hoveredRow.medianRealChange === null ? nullLabel : formatMedianRealChange(hoveredRow.medianRealChange)
        }`;

  const tooltipRow = radarHover && hoveredItem !== null && layout.width >= 420 ? hoveredItem.row : null;
  const tooltipPos = useMemo(() => {
    if (hoveredItem === null) return null;
    const stageW = stageRef.current?.clientWidth || layout.width;
    const stageH = stageRef.current?.clientHeight || layout.height;
    const scaleX = stageW / layout.width;
    const px = hoveredItem.cx * scaleX;
    const py = hoveredItem.cy * scaleX;
    const tipW = 240;
    const left = Math.max(4, px + hoveredItem.r + 14 + tipW > stageW ? px - hoveredItem.r - 14 - tipW : px + hoveredItem.r + 14);
    const top = Math.max(4, Math.min(Math.max(4, stageH - 180), py - 40));
    return { left, top };
  }, [hoveredItem, layout.width, layout.height]);

  return (
    <section className="etf-card etf-acc-radar" aria-label="컨빅션 버블 레이더">
      <div className="etf-card-head">
        <h3 className="page-section-title">컨빅션 버블 레이더</h3>
        <div className="etf-radar-legend">
          {legend.map((item) => (
            <span key={item.tone} data-tone={item.tone}>
              {item.label}
            </span>
          ))}
        </div>
      </div>
      <div className="etf-radar-tools">
        <span className="etf-radar-tool-group">
          <span className="etf-radar-tool-label">표시</span>
          <Segmented
            label="표시 수"
            mode="pressed"
            size="xs"
            className="etf-seg-inline"
            options={limitChoices}
            value={limit}
            onChange={onLimitChange}
          />
        </span>
        <span className="etf-radar-tool-group">
          <span className="etf-radar-tool-label">스케일</span>
          <Segmented
            label="스케일"
            mode="pressed"
            size="xs"
            className="etf-seg-inline"
            options={SCALE_CHOICES}
            value={scale}
            onChange={onScaleChange}
          />
        </span>
        <span className="etf-radar-tool-group" role="group" aria-label="구간 줌">
          <span className="etf-radar-tool-label">구간</span>
          <span className="etf-radar-tool-chips">
            {ZOOM_PRESETS.map((preset) => (
              <Chip
                key={preset}
                size="xs"
                pressed={brush === null && zoom === preset}
                onPressedChange={() => onZoomChange(preset)}
              >
                {zoomLabel(preset, direction, nullLabel)}
              </Chip>
            ))}
            {brush !== null && (
              <Chip size="xs" pressed onPressedChange={() => onResetZoom()}>
                직접 확대 ✕
              </Chip>
            )}
            {isZoomed && (
              <button type="button" className="btn btn-sm" onClick={onResetZoom}>
                리셋
              </button>
            )}
          </span>
        </span>
      </div>
      <div
        ref={stageRef}
        className="etf-radar-stage"
        data-has-hover={hasHoverInRadar ? "true" : undefined}
      >
        <svg
          ref={svgRef}
          className="etf-radar-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          tabIndex={0}
          role="group"
          aria-label={`컨빅션 버블 레이더 ${shownCount}종목, 좌우 화살표로 이동`}
          onKeyDown={handleSvgKeyDown}
        >
          {layout.viewDomain.lane !== "none" && (
            <>
              <rect
                className="etf-radar-lane"
                x={layout.divX}
                y={layout.top}
                width={Math.max(0, layout.right - layout.divX)}
                height={layout.plotH}
              />
              {layout.viewDomain.lane === "side" && (
                <line
                  className="etf-radar-lane-divider"
                  x1={layout.divX}
                  x2={layout.divX}
                  y1={layout.top}
                  y2={layout.bottom}
                />
              )}
              <text
                className="etf-radar-lane-tick"
                data-direction={direction}
                x={(layout.divX + layout.right) / 2}
                y={layout.bottom + 16}
                textAnchor="middle"
              >
                {nullLabel}
              </text>
            </>
          )}
          {layout.zone.show && (
            <>
              <rect
                className="etf-radar-zone"
                data-direction={direction}
                x={layout.zone.x}
                y={layout.zone.y}
                width={layout.zone.width}
                height={layout.zone.height}
              />
              {layout.zone.showLabel && (
                <text
                  className="etf-radar-zone-label"
                  data-direction={direction}
                  x={layout.right - 8}
                  y={layout.top + 14}
                  textAnchor="end"
                >
                  {zoneLabel}
                </text>
              )}
            </>
          )}
          {layout.yTicks.map((tick) => (
            <g key={tick}>
              <line
                className="etf-curve-grid"
                x1={layout.left}
                x2={layout.right}
                y1={layout.yFor(tick)}
                y2={layout.yFor(tick)}
              />
              <text className="etf-radar-tick" x={layout.left - 6} y={layout.yFor(tick) + 4} textAnchor="end">
                {tick}
              </text>
            </g>
          ))}
          {layout.xTicks.map((tick) => {
            const isClippedMax = layout.viewDomain.clip && Math.abs(tick - layout.viewDomain.maxM) < 1e-6;
            return (
              <g key={tick}>
                <line
                  className="etf-curve-grid"
                  x1={layout.xFor(tick)}
                  x2={layout.xFor(tick)}
                  y1={layout.top}
                  y2={layout.bottom}
                />
                <text className="etf-radar-tick" x={layout.xFor(tick)} y={layout.bottom + 16} textAnchor="middle">
                  {formatRadarTick(tick, direction)}
                  {isClippedMax ? "↑" : ""}
                </text>
              </g>
            );
          })}
          <text className="etf-radar-axis-title" x={Math.max(4, layout.left - 28)} y={16}>
            동시 {verb} ETF 수 ↑
          </text>
          <text
            className="etf-radar-axis-title"
            x={layout.viewDomain.lane === "only" ? layout.right : layout.divX - 4}
            y={layout.height - 6}
            textAnchor="end"
          >
            {layout.viewDomain.lane === "only"
              ? "가로 위치는 겹침 회피용"
              : `중앙 실질 증감률 (${scale === "log" ? "로그" : "선형"}) →`}
          </text>
          {layout.dots.map((item) => {
            const isSel = selected === item.row.code;
            const isHov = hovered === item.row.code;
            return (
              <circle
                key={item.row.code}
                className="etf-radar-dot"
                data-bubble-code={item.row.code}
                data-tone={item.tone}
                data-selected={isSel ? "true" : undefined}
                data-hovered={isHov ? "true" : undefined}
                cx={item.cx}
                cy={item.cy}
                r={isSel ? item.r + 2 : item.r}
              />
            );
          })}
          {sortedBubbles.map((item) => {
            const isSel = selected === item.row.code;
            const isHov = hovered === item.row.code;
            return (
              <g
                key={item.row.code}
                className="etf-radar-bubble"
                data-bubble-code={item.row.code}
                data-tone={item.tone}
                data-selected={isSel ? "true" : undefined}
                data-hovered={isHov ? "true" : undefined}
              >
                <circle className="etf-radar-circle" cx={item.cx} cy={item.cy} r={item.r} />
                {item.r >= 8 && (
                  <text className="etf-radar-count" x={item.cx} y={item.cy + 4} textAnchor="middle">
                    {item.count}
                  </text>
                )}
              </g>
            );
          })}
          {labels.map((label) => {
            const isSel = selected === label.code;
            const isHov = hovered === label.code;
            return (
              <g key={label.code}>
                {label.far && (
                  <line
                    className="etf-radar-leader"
                    x1={label.cx}
                    y1={label.cy - label.r}
                    x2={label.x}
                    y2={label.y + 3}
                  />
                )}
                <text
                  className="etf-radar-label"
                  data-label-code={label.code}
                  data-strong={isSel || isHov ? "true" : undefined}
                  x={label.x}
                  y={label.y}
                  textAnchor={label.anchor}
                >
                  {label.name}
                </text>
              </g>
            );
          })}
          {guideCoords !== null && (
            <g className="etf-radar-guides" aria-hidden="true">
              <line x1={layout.left} x2={guideCoords.x} y1={guideCoords.y} y2={guideCoords.y} />
              <line x1={guideCoords.x} x2={guideCoords.x} y1={guideCoords.y} y2={layout.bottom} />
              {ghostCoords !== null && (
                <circle className="etf-radar-ghost" cx={ghostCoords.x} cy={ghostCoords.y} r={6} />
              )}
            </g>
          )}
          {drag !== null && drag.active && (
            <rect
              className="etf-radar-brush"
              x={Math.min(drag.startX, drag.curX)}
              y={Math.min(drag.startY, drag.curY)}
              width={Math.abs(drag.curX - drag.startX)}
              height={Math.abs(drag.curY - drag.startY)}
            />
          )}
          <rect
            className="etf-radar-overlay"
            data-testid="etf-radar-overlay"
            x={0}
            y={0}
            width={layout.width}
            height={layout.height}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerLeave}
            onDoubleClick={handleDoubleClick}
          />
        </svg>
        <div className="sr-only" role="status" aria-live="polite" data-testid="etf-radar-live">
          {liveSummary}
        </div>
        {tooltipRow !== null && tooltipPos !== null && (
          <div
            role="tooltip"
            className="etf-radar-tooltip"
            data-testid="etf-radar-tooltip"
            style={{ left: `${tooltipPos.left}px`, top: `${tooltipPos.top}px` }}
          >
            <div className="etf-radar-tt-head">
              <strong>{tooltipRow.name}</strong>
              <span className="etf-row-code">{tooltipRow.code}</span>
            </div>
            <dl className="etf-radar-tt-stats">
              <div>
                <dt>{countHeader}</dt>
                <dd className="etf-num">
                  {rowEtfCount(tooltipRow, direction)}개
                  {rowEdgeCount(tooltipRow, direction) > 0 && ` (${edgeLabel} ${rowEdgeCount(tooltipRow, direction)})`}
                </dd>
              </div>
              <div>
                <dt>중앙 실질 증감</dt>
                <dd className="etf-num" data-direction={direction === "buy" ? "up" : "down"}>
                  {tooltipRow.medianRealChange === null
                    ? nullLabel
                    : formatMedianRealChange(tooltipRow.medianRealChange)}
                </dd>
              </div>
            </dl>
            <div className="etf-radar-tt-ma">
              <span>이평선 20·60·120</span>
              <MaMarks ma={tooltipRow.ma} />
            </div>
            {tooltipRow.contributors.length > 0 && (
              <ul className="etf-radar-tt-funds">
                {tooltipRow.contributors.slice(0, 3).map((contributor) => (
                  <li key={contributor.fundCode}>
                    <span className="etf-radar-tt-fname">{contributor.fundName}</span>
                    <span className="etf-num">
                      {contributor.kind === "added"
                        ? "편입"
                        : contributor.kind === "removed"
                          ? "편출"
                          : contributor.realChange === null
                            ? "-"
                            : formatRealChange(contributor.realChange)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="etf-radar-tt-foot">클릭하면 인스펙터에 고정</div>
          </div>
        )}
      </div>
      <div className="etf-radar-foot">
        <span>
          <strong>{shownCount}</strong> / {inViewCount}종목 표시
          {inViewCount < rows.length ? ` (구간 밖 ${rows.length - inViewCount})` : ""}
        </span>
        <span>
          버블 {layout.bubbles.length} · 점 {layout.dots.length} · 라벨 {labels.length}
        </span>
        <span>드래그로 확대 · 더블클릭 리셋 · ←→ 순위 이동</span>
      </div>
    </section>
  );
}
