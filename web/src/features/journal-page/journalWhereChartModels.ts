import {
  clamp,
  formatHoldDuration,
  formatPct,
  slotIdxOf,
  toneClass,
  tradePnl,
  tradeRetPct,
} from "./journalEngine";
import type { JournalTrade } from "./journalTypes";
import {
  aggregateWhere,
  breakevenRatio,
  buildAggTooltipRows,
  buildHoldScale,
  buildTradeTooltip,
  buildUniformSessionScale,
  computeNiceAxis,
  formatHoldMinutes,
  formatProfitRatio,
  formatWhereWon,
  formatWinRate,
  layoutBeeswarm,
  medianOf,
  quantileOf,
  roundedVerticalBarPath,
  STYLE_QUAD_MIN_TRADES,
  WHERE_HOLDS,
  WHERE_SESSIONS,
  WHERE_STYLES,
  type WhereAgg,
  type WhereHoldDef,
  type WhereSessionDef,
  type WhereStyleDef,
  type WhereTone,
  type WhereTooltipContent,
  type WhereTooltipRow,
} from "./journalWhereModel";
import { placeRibbonLabels, type RibbonLabelSpot } from "./journalRibbonLabels";

const END_LABEL_ID = "end";
const END_LABEL_FONT = 13;
const DOT_LABEL_FONT = 12;
const LABEL_CEILING = 52;

export interface RibbonBand {
  readonly session: WhereSessionDef;
  readonly x0: number;
  readonly x1: number;
  readonly cx: number;
  readonly agg: WhereAgg;
  readonly tintOpacity: number;
  readonly buyCount: number;
  readonly sellCount: number;
  readonly tooltip: WhereTooltipContent;
}

export interface RibbonPoint {
  readonly x: number;
  readonly y: number;
  readonly cum: number;
  readonly trade: JournalTrade;
  readonly pnl: number;
  readonly tooltip: WhereTooltipContent;
  readonly label: string;
  readonly labelSpot: RibbonLabelSpot | undefined;
}

export interface RibbonModel {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly plotHeight: number;
  readonly y0: number;
  readonly finalCum: number;
  readonly endX: number;
  readonly endY: number;
  readonly endLabel: string;
  readonly endLabelSpot: RibbonLabelSpot | undefined;
  readonly linePath: string;
  readonly areaPath: string;
  readonly yTicks: readonly { readonly value: number; readonly y: number; readonly label: string }[];
  readonly bands: readonly RibbonBand[];
  readonly points: readonly RibbonPoint[];
  readonly showSparseDots: boolean;
  readonly buyStripY: number;
  readonly sellStripY: number;
  readonly buyTicks: readonly number[];
  readonly sellTicks: readonly number[];
  readonly boundaryY: number;
  readonly boundaryLabels: readonly { readonly x: number; readonly label: string; readonly anchor: "start" | "middle" | "end" }[];
}

export function buildRibbonModel(
  trades: readonly JournalTrade[],
  afterCost: boolean,
  width: number,
): RibbonModel {
  const height = 356;
  const left = 60;
  const right = 16;
  const top = 62;
  const plotHeight = 168;
  const scale = buildUniformSessionScale(left, width - right);

  const bySlot = WHERE_SESSIONS.map((s) =>
    aggregateWhere(
      trades.filter((t) => t.entrySlot === s.idx),
      afterCost,
    ),
  );
  const maxAbsSlot = Math.max(1, ...bySlot.map((a) => Math.abs(a.net)));

  const sorted = trades
    .slice()
    .sort((a, b) => a.entrySlot - b.entrySlot || a.entryMin - b.entryMin || a.entryOrd - b.entryOrd);

  let cum = 0;
  const rawPts: { x: number; cum: number; trade: JournalTrade | null; pnl: number }[] = [
    { x: left, cum: 0, trade: null, pnl: 0 },
  ];
  for (const trade of sorted) {
    const pnl = tradePnl(trade, afterCost);
    cum += pnl;
    rawPts.push({ x: scale.xOfMinute(trade.entryMin, trade.entrySlot), cum, trade, pnl });
  }
  rawPts.push({ x: width - right, cum, trade: null, pnl: 0 });

  const minVal = Math.min(0, ...rawPts.map((p) => p.cum));
  const maxVal = Math.max(0, ...rawPts.map((p) => p.cum));
  const axis = computeNiceAxis(minVal, maxVal, 4);
  const yOf = (v: number) => top + plotHeight - ((v - axis.lo) / (axis.hi - axis.lo)) * plotHeight;
  const y0 = yOf(0);

  const linePath = `M${rawPts.map((p) => `${p.x.toFixed(1)},${yOf(p.cum).toFixed(1)}`).join("L")}`;
  const areaPath = `${linePath}L${(width - right).toFixed(1)},${y0.toFixed(1)}L${left.toFixed(1)},${y0.toFixed(1)}Z`;

  const yTicks = axis.ticks.map((value) => ({
    value,
    y: yOf(value),
    label: value === 0 ? "0" : formatWhereWon(value),
  }));

  const buyCounts = new Array<number>(WHERE_SESSIONS.length).fill(0);
  const sellCounts = new Array<number>(WHERE_SESSIONS.length).fill(0);
  const buyTicks: number[] = [];
  const sellTicks: number[] = [];

  for (const trade of trades) {
    for (const fill of trade.buys) {
      const slot = slotIdxOf(fill.minutes, trade.venue);
      buyCounts[slot] = (buyCounts[slot] ?? 0) + 1;
      buyTicks.push(scale.xOfMinute(fill.minutes, slot));
    }
    for (const fill of trade.sells) {
      const slot = slotIdxOf(fill.minutes, trade.venue);
      sellCounts[slot] = (sellCounts[slot] ?? 0) + 1;
      sellTicks.push(scale.xOfMinute(fill.minutes, slot));
    }
  }

  const bands: RibbonBand[] = WHERE_SESSIONS.map((session, i) => {
    const [x0, x1] = scale.bands[i]!;
    const agg = bySlot[i]!;
    const bu = buyCounts[i]!;
    const se = sellCounts[i]!;
    const rows: WhereTooltipRow[] =
      agg.n > 0
        ? [...buildAggTooltipRows(agg), { label: "체결", value: `매수 ${bu} · 매도 ${se}` }]
        : [
            { label: "진입", value: "없음" },
            { label: "체결", value: `매수 ${bu} · 매도 ${se}` },
          ];
    return {
      session,
      x0,
      x1,
      cx: (x0 + x1) / 2,
      agg,
      tintOpacity: agg.n > 0 ? 0.05 + 0.14 * (Math.abs(agg.net) / maxAbsSlot) : 0,
      buyCount: bu,
      sellCount: se,
      tooltip: {
        title: `${session.name} · ${session.short}`,
        rows,
        foot: "이 시간대에 진입한 거래 기준 · 클릭해 필터",
      },
    };
  });

  const dots = rawPts
    .filter((p): p is { x: number; cum: number; trade: JournalTrade; pnl: number } => p.trade !== null)
    .map((p) => ({
      x: p.x,
      y: yOf(p.cum),
      cum: p.cum,
      trade: p.trade,
      pnl: p.pnl,
      tooltip: buildTradeTooltip(p.trade, afterCost),
      label: `${p.trade.name} ${formatWhereWon(p.pnl)}`,
    }));

  const showSparseDots = trades.length <= 12;
  const endY = yOf(cum);
  const endLabel = `장 마감까지 누적 ${formatWhereWon(cum)}`;
  const labelSpots = placeRibbonLabels(
    [
      {
        id: END_LABEL_ID,
        text: endLabel,
        fontSize: END_LABEL_FONT,
        dotX: width - right,
        dotY: endY,
        preferBelow: cum >= 0 && y0 - endY > 28,
        priority: Number.POSITIVE_INFINITY,
      },
      ...(showSparseDots ? dots : []).map((dot) => ({
        id: dot.trade.id,
        text: dot.label,
        fontSize: DOT_LABEL_FONT,
        dotX: dot.x,
        dotY: dot.y,
        preferBelow: dot.pnl < 0,
        priority: Math.abs(dot.pnl),
      })),
    ],
    { x0: left, x1: width, y0: LABEL_CEILING, y1: top + plotHeight + 14 },
  );
  const points: RibbonPoint[] = dots.map((dot) => ({ ...dot, labelSpot: labelSpots.get(dot.trade.id) }));

  const buyStripY = top + plotHeight + 18;
  const sellStripY = buyStripY + 30;
  const boundaryY = sellStripY + 36;
  const boundaryLabels = [
    ...WHERE_SESSIONS.map((session, i) => ({
      x: scale.bands[i]![0],
      label: session.boundaryLabel,
      anchor: (i === 0 ? "start" : "middle") as "start" | "middle" | "end",
    })),
    { x: width - right, label: "20:00", anchor: "end" as const },
  ];

  return {
    width,
    height,
    left,
    right,
    top,
    plotHeight,
    y0,
    finalCum: cum,
    endX: width - right,
    endY,
    endLabel,
    endLabelSpot: labelSpots.get(END_LABEL_ID),
    linePath,
    areaPath,
    yTicks,
    bands,
    points,
    showSparseDots,
    buyStripY,
    sellStripY,
    buyTicks,
    sellTicks,
    boundaryY,
    boundaryLabels,
  };
}

export interface MatrixCellModel {
  readonly key: string;
  readonly entrySlot: number;
  readonly exitCol: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly impossible: boolean;
  readonly agg: WhereAgg;
  readonly opacity: number;
  readonly strongInk: boolean;
  readonly tooltip: WhereTooltipContent | null;
}

export interface MatrixModel {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly colLabels: readonly string[];
  readonly rowTotals: readonly { readonly session: WhereSessionDef; readonly y: number; readonly agg: WhereAgg }[];
  readonly colTotals: readonly { readonly col: number; readonly cx: number; readonly agg: WhereAgg }[];
  readonly colTotalY: number;
  readonly cells: readonly MatrixCellModel[];
}

export function buildMatrixModel(
  trades: readonly JournalTrade[],
  afterCost: boolean,
  width: number,
): MatrixModel {
  const left = 112;
  const right = 92;
  const top = 66;
  const cellHeight = 34;
  const colCount = WHERE_SESSIONS.length + 1;
  const cellWidth = (width - left - right) / colCount;
  const height = top + WHERE_SESSIONS.length * cellHeight + 50;
  const colLabels = [...WHERE_SESSIONS.map((s) => s.short), "익일+"];

  const grouped = new Map<string, JournalTrade[]>();
  for (const trade of trades) {
    const col = trade.swing ? WHERE_SESSIONS.length : trade.exitSlot;
    const key = `${trade.entrySlot}-${col}`;
    const list = grouped.get(key);
    if (list !== undefined) list.push(trade);
    else grouped.set(key, [trade]);
  }

  let maxAbsNet = 1;
  const cellAggs = new Map<string, WhereAgg>();
  for (const [key, list] of grouped) {
    const agg = aggregateWhere(list, afterCost);
    cellAggs.set(key, agg);
    maxAbsNet = Math.max(maxAbsNet, Math.abs(agg.net));
  }

  const cells: MatrixCellModel[] = [];
  for (let i = 0; i < WHERE_SESSIONS.length; i += 1) {
    for (let j = 0; j < colCount; j += 1) {
      const key = `${i}-${j}`;
      const impossible = j < WHERE_SESSIONS.length && j < i;
      const list = grouped.get(key) ?? [];
      const agg = cellAggs.get(key) ?? aggregateWhere([], afterCost);
      const opacity = agg.n > 0 ? 0.3 + 0.68 * (Math.abs(agg.net) / maxAbsNet) : 0;
      const foot =
        list.length > 0 && list.length <= 3
          ? list.map((t) => `${t.name} ${formatWhereWon(tradePnl(t, afterCost))}`).join(" · ")
          : agg.n > 0
            ? "클릭해 이 조합 거래만 보기"
            : undefined;
      cells.push({
        key,
        entrySlot: i,
        exitCol: j,
        x: left + j * cellWidth,
        y: top + i * cellHeight,
        width: cellWidth,
        height: cellHeight,
        impossible,
        agg,
        opacity,
        strongInk: opacity > 0.58,
        tooltip:
          agg.n > 0
            ? {
                title: `${WHERE_SESSIONS[i]!.short} 진입 → ${colLabels[j]!} 청산`,
                rows: buildAggTooltipRows(agg),
                foot,
              }
            : null,
      });
    }
  }

  const rowTotals = WHERE_SESSIONS.map((session, i) => ({
    session,
    y: top + i * cellHeight + cellHeight / 2 + 4,
    agg: aggregateWhere(
      trades.filter((t) => t.entrySlot === i),
      afterCost,
    ),
  }));

  const colTotals = colLabels.map((_, j) => ({
    col: j,
    cx: left + j * cellWidth + cellWidth / 2,
    agg: aggregateWhere(
      trades.filter((t) => (j === WHERE_SESSIONS.length ? t.swing : !t.swing && t.exitSlot === j)),
      afterCost,
    ),
  }));

  return {
    width,
    height,
    left,
    right,
    top,
    cellWidth,
    cellHeight,
    colLabels,
    rowTotals,
    colTotals,
    colTotalY: top + WHERE_SESSIONS.length * cellHeight + 24,
    cells,
  };
}

export interface QuadBubbleModel {
  readonly style: WhereStyleDef;
  readonly agg: WhereAgg;
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly pinned: boolean;
  readonly labelX: number;
  readonly labelAnchor: "start" | "end";
  readonly detailText: string;
  readonly netText: string;
  readonly netTone: WhereTone;
  readonly tooltip: WhereTooltipContent;
}

export interface QuadModel {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly plotHeight: number;
  readonly curvePath: string;
  readonly winAreaPath: string;
  readonly lossAreaPath: string;
  readonly curveLabelX: number;
  readonly curveLabelY: number;
  readonly winZoneX: number;
  readonly winZoneY: number;
  readonly lossZoneX: number;
  readonly lossZoneY: number;
  readonly xTicks: readonly { readonly value: number; readonly x: number; readonly label: string }[];
  readonly yTicks: readonly { readonly value: number; readonly y: number; readonly label: string }[];
  readonly bubbles: readonly QuadBubbleModel[];
}

export function buildQuadModel(
  trades: readonly JournalTrade[],
  afterCost: boolean,
  width: number,
): QuadModel {
  const height = 372;
  const left = 58;
  const right = 24;
  const top = 30;
  const plotHeight = 280;
  const lo = 0.125;
  const hi = 8;
  const xOf = (wr: number) => left + (wr / 100) * (width - left - right);
  const yOf = (pf: number) => top + plotHeight - ((Math.log(pf) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * plotHeight;

  const curvePts: readonly [number, number][] = (() => {
    const out: [number, number][] = [];
    const startP = 100 / (1 + hi);
    const endP = 100 / (1 + lo);
    for (let p = startP; p < endP; p += 1) {
      const be = breakevenRatio(p);
      if (be !== null) out.push([xOf(p), yOf(be)]);
    }
    out.push([xOf(endP), yOf(lo)]);
    return out;
  })();

  const curveCoords = curvePts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L");
  const curvePath = `M${curveCoords}`;
  const winAreaPath = `M${curveCoords}L${xOf(100).toFixed(1)},${(top + plotHeight).toFixed(1)}L${xOf(100).toFixed(1)},${top.toFixed(1)}Z`;
  const lossAreaPath = `M${curveCoords}L${xOf(0).toFixed(1)},${(top + plotHeight).toFixed(1)}L${xOf(0).toFixed(1)},${top.toFixed(1)}Z`;

  const xTicks = [0, 25, 50, 75, 100].map((value) => ({ value, x: xOf(value), label: `${value}%` }));
  const yTicks = [0.25, 0.5, 1, 2, 4].map((value) => ({ value, y: yOf(value), label: `${value}배` }));

  const styleAggs = WHERE_STYLES.map((style) => ({
    style,
    agg: aggregateWhere(
      trades.filter((t) => t.styleIdx === style.idx),
      afterCost,
    ),
  }));
  const maxN = Math.max(1, ...styleAggs.map((item) => item.agg.n));

  const bubbles: QuadBubbleModel[] = [];
  for (const { style, agg } of styleAggs) {
    if (agg.n === 0 || agg.wr === null) continue;
    const pinned = agg.pf === null;
    const cx = xOf(agg.wr);
    const cy = pinned ? (agg.w > 0 ? top + 16 : top + plotHeight - 16) : yOf(clamp(agg.pf!, lo, hi));
    const rawR = 9 + Math.sqrt(agg.n / maxN) * 17;
    const r = pinned ? Math.min(rawR, 12) : rawR;
    const placeLeft = cx > width - right - 240;
    const be = breakevenRatio(agg.wr);
    const ratioPart = pinned ? (agg.w > 0 ? "손실 없음" : "수익 없음") : agg.pf!.toFixed(2);
    bubbles.push({
      style,
      agg,
      cx,
      cy,
      r,
      pinned,
      labelX: placeLeft ? cx - r - 9 : cx + r + 9,
      labelAnchor: placeLeft ? "end" : "start",
      detailText: `승률 ${formatWinRate(agg.wr)} · 손익비 ${ratioPart} · `,
      netText: formatWhereWon(agg.net),
      netTone: toneClass(agg.net),
      tooltip: {
        title: `${style.name} — ${style.sub}`,
        rows: [...buildAggTooltipRows(agg), { label: "본전 손익비", value: formatProfitRatio(be) }],
        foot: pinned ? "수익과 손실이 각각 1건 이상 있어야 손익비가 계산됩니다" : "클릭해 이 진입 방식만 필터",
      },
    });
  }

  const labelBe = breakevenRatio(28) ?? 2.57;

  return {
    width,
    height,
    left,
    right,
    top,
    plotHeight,
    curvePath,
    winAreaPath,
    lossAreaPath,
    curveLabelX: xOf(28) + 8,
    curveLabelY: yOf(labelBe) - 4,
    winZoneX: xOf(80),
    winZoneY: yOf(3),
    lossZoneX: xOf(20),
    lossZoneY: yOf(0.4),
    xTicks,
    yTicks,
    bubbles,
  };
}

export interface StripMeanMarker {
  readonly kind: "win" | "loss";
  readonly x: number;
  readonly label: string;
  readonly labelOffsetY: number;
}

export interface StripLaneDef {
  readonly key: string;
  readonly label: string;
  readonly toneClass: string | null;
  readonly has: (trade: JournalTrade) => boolean;
}

export interface StripLaneModel {
  readonly lane: StripLaneDef;
  readonly agg: WhereAgg;
  readonly topY: number;
  readonly centerY: number;
  readonly points: readonly {
    readonly x: number;
    readonly y: number;
    readonly pnl: number;
    readonly trade: JournalTrade;
    readonly tooltip: WhereTooltipContent;
  }[];
  readonly markers: readonly StripMeanMarker[];
}

export interface StripModel {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly rowHeight: number;
  readonly xTicks: readonly { readonly value: number; readonly x: number; readonly label: string }[];
  readonly minX: number;
  readonly maxX: number;
  readonly lanes: readonly StripLaneModel[];
}

export const STRIP_MARKER_ROW_HEIGHT = 84;

export function buildStripModel(
  trades: readonly JournalTrade[],
  afterCost: boolean,
  width: number,
  defs: readonly StripLaneDef[],
  rowHeight: number,
): StripModel {
  const left = 128;
  const right = 24;
  const top = 34;
  const height = top + defs.length * rowHeight + 34;

  const rets = trades.map((t) => tradeRetPct(t, afterCost));
  const axis = computeNiceAxis(Math.min(-1, ...rets) * 1.05, Math.max(1, ...rets) * 1.05, 7);
  const xOf = (v: number) => left + ((v - axis.lo) / (axis.hi - axis.lo)) * (width - left - right);

  const xTicks = axis.ticks.map((value) => ({
    value,
    x: xOf(value),
    label: value === 0 ? "0" : formatPct(value, Number.isInteger(value) ? 0 : 1),
  }));

  const lanes: StripLaneModel[] = defs.map((lane, i) => {
    const group = trades.filter(lane.has);
    const agg = aggregateWhere(group, afterCost);
    const topY = top + i * rowHeight;
    const centerY = topY + rowHeight / 2;
    const laid = layoutBeeswarm(
      group.map((trade) => ({ x: xOf(tradeRetPct(trade, afterCost)), item: trade })),
      4.5,
    );
    const points = laid.map((p) => ({
      x: p.x,
      y: centerY + p.dy,
      pnl: tradePnl(p.item, afterCost),
      trade: p.item,
      tooltip: buildTradeTooltip(p.item, afterCost),
    }));

    const markers: StripMeanMarker[] = [];
    if (agg.n >= 3 && rowHeight >= STRIP_MARKER_ROW_HEIGHT) {
      const winX = agg.awr !== null ? xOf(agg.awr) : null;
      const lossX = agg.alr !== null ? xOf(agg.alr) : null;
      const tooClose = winX !== null && lossX !== null && Math.abs(winX - lossX) < 110;
      if (winX !== null && agg.awr !== null) {
        markers.push({
          kind: "win",
          x: winX,
          label: `평균 수익 ${formatPct(agg.awr, 1)}`,
          labelOffsetY: -33,
        });
      }
      if (lossX !== null && agg.alr !== null) {
        markers.push({
          kind: "loss",
          x: lossX,
          label: `평균 손실 ${formatPct(agg.alr, 1)}`,
          labelOffsetY: tooClose ? 40 : -33,
        });
      }
    }

    return { lane, agg, topY, centerY, points, markers };
  });

  return {
    width,
    height,
    left,
    right,
    top,
    rowHeight,
    xTicks,
    minX: xOf(axis.lo),
    maxX: xOf(axis.hi),
    lanes,
  };
}

export interface MirrorBucketModel {
  readonly hold: WhereHoldDef;
  readonly x0: number;
  readonly x1: number;
  readonly cx: number;
  readonly agg: WhereAgg;
  readonly winBarPath: string | null;
  readonly winBarTopY: number;
  readonly lossBarPath: string | null;
  readonly lossBarBottomY: number;
  readonly tooltip: WhereTooltipContent;
}

export interface MirrorMedianMarker {
  readonly kind: "win" | "loss";
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly textX: number;
  readonly anchor: "start" | "end";
}

export interface MirrorModel {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly halfHeight: number;
  readonly y0: number;
  readonly labelY: number;
  readonly rugY: number;
  readonly buckets: readonly MirrorBucketModel[];
  readonly rugTicks: readonly { readonly x: number; readonly win: boolean; readonly trade: JournalTrade; readonly tooltip: WhereTooltipContent }[];
  readonly medianMarkers: readonly MirrorMedianMarker[];
}

export function buildMirrorModel(
  trades: readonly JournalTrade[],
  afterCost: boolean,
  width: number,
): MirrorModel {
  const left = 70;
  const right = 16;
  const top = 20;
  const halfHeight = 84;
  const y0 = top + 26 + halfHeight;
  const labelY = y0 + halfHeight + 44;
  const rugY = labelY + 78;
  const height = rugY + 62;

  const scale = buildHoldScale(left, width - right);
  const aggs = WHERE_HOLDS.map((hold) =>
    aggregateWhere(
      trades.filter((t) => t.holdBucket === hold.idx),
      afterCost,
    ),
  );
  const maxGross = Math.max(1, ...aggs.map((a) => Math.max(a.gw, Math.abs(a.gl))));

  const buckets: MirrorBucketModel[] = WHERE_HOLDS.map((hold, i) => {
    const [x0, x1] = scale.bands[i]!;
    const cx = (x0 + x1) / 2;
    const agg = aggs[i]!;
    const winH = agg.w > 0 ? Math.max(3, (agg.gw / maxGross) * halfHeight) : 0;
    const lossH = agg.l > 0 ? Math.max(3, (Math.abs(agg.gl) / maxGross) * halfHeight) : 0;
    return {
      hold,
      x0,
      x1,
      cx,
      agg,
      winBarPath: agg.w > 0 ? roundedVerticalBarPath(cx - 12, y0 - 1, y0 - winH, 24) : null,
      winBarTopY: y0 - winH,
      lossBarPath: agg.l > 0 ? roundedVerticalBarPath(cx - 12, y0 + 1, y0 + lossH, 24) : null,
      lossBarBottomY: y0 + lossH,
      tooltip: {
        title: hold.name,
        rows: agg.n > 0 ? buildAggTooltipRows(agg) : [{ label: "거래", value: "없음" }],
        foot: agg.n > 0 ? "클릭해 이 보유 구간만 필터" : undefined,
      },
    };
  });

  const rugTicks = trades
    .filter((t) => tradePnl(t, afterCost) !== 0)
    .map((trade) => ({
      x: scale.xOfTrade(trade),
      win: tradePnl(trade, afterCost) > 0,
      trade,
      tooltip: buildTradeTooltip(trade, afterCost),
    }));

  const wins = trades.filter((t) => tradePnl(t, afterCost) > 0);
  const losses = trades.filter((t) => tradePnl(t, afterCost) < 0);
  const mw = medianOf(wins.map((t) => t.holdMin));
  const ml = medianOf(losses.map((t) => t.holdMin));
  const word = trades.length < STYLE_QUAD_MIN_TRADES ? "" : "중앙 ";

  const medianMarkers: MirrorMedianMarker[] = [];
  if (mw !== null) {
    const x = scale.xOfMinutes(mw, wins.some((t) => t.swing));
    const y = rugY - 32;
    const placeRight = x < width - right - 230;
    const extra = ml !== null && mw > ml * 1.3 ? ` · 손실보다 ${(mw / Math.max(1, ml)).toFixed(1)}배 오래 보유` : "";
    medianMarkers.push({
      kind: "win",
      x,
      y,
      text: `수익 거래 ${word}${formatHoldMinutes(mw)}${extra}`,
      textX: placeRight ? x + 11 : x - 11,
      anchor: placeRight ? "start" : "end",
    });
  }
  if (ml !== null) {
    const x = scale.xOfMinutes(ml, losses.some((t) => t.swing));
    const y = rugY + 32;
    const placeRight = x < width - right - 230;
    const extra = mw !== null && ml > mw ? ` · 수익보다 ${(ml / Math.max(1, mw)).toFixed(1)}배 오래 보유` : "";
    medianMarkers.push({
      kind: "loss",
      x,
      y,
      text: `손실 거래 ${word}${formatHoldMinutes(ml)}${extra}`,
      textX: placeRight ? x + 11 : x - 11,
      anchor: placeRight ? "start" : "end",
    });
  }

  return {
    width,
    height,
    left,
    right,
    top,
    halfHeight,
    y0,
    labelY,
    rugY,
    buckets,
    rugTicks,
    medianMarkers,
  };
}

export interface ScatterBucketModel {
  readonly hold: WhereHoldDef;
  readonly x0: number;
  readonly x1: number;
  readonly cx: number;
  readonly count: number;
  readonly iqrBox: { readonly y: number; readonly height: number } | null;
  readonly medianLine: { readonly y: number; readonly label: string } | null;
}

export interface ScatterPointModel {
  readonly x: number;
  readonly y: number;
  readonly pnl: number;
  readonly trade: JournalTrade;
  readonly directLabel: string | null;
  readonly directLabelX: number;
  readonly directLabelAnchor: "start" | "end";
  readonly tooltip: WhereTooltipContent;
}

export interface ScatterModel {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly plotHeight: number;
  readonly yTicks: readonly { readonly value: number; readonly y: number; readonly label: string }[];
  readonly buckets: readonly ScatterBucketModel[];
  readonly points: readonly ScatterPointModel[];
}

export function buildScatterModel(
  trades: readonly JournalTrade[],
  afterCost: boolean,
  width: number,
): ScatterModel {
  const height = 372;
  const left = 58;
  const right = 16;
  const top = 20;
  const plotHeight = 272;
  const scale = buildHoldScale(left, width - right);

  const rets = trades.map((t) => tradeRetPct(t, afterCost));
  const axis = computeNiceAxis(Math.min(-1, ...rets) * 1.06, Math.max(1, ...rets) * 1.06, 6);
  const yOf = (v: number) => top + plotHeight - ((v - axis.lo) / (axis.hi - axis.lo)) * plotHeight;

  const yTicks = axis.ticks.map((value) => ({
    value,
    y: yOf(value),
    label: value === 0 ? "0" : formatPct(value, Number.isInteger(value) ? 0 : 1),
  }));

  const buckets: ScatterBucketModel[] = WHERE_HOLDS.map((hold, i) => {
    const [x0, x1] = scale.bands[i]!;
    const cx = (x0 + x1) / 2;
    const groupRets = trades.filter((t) => t.holdBucket === i).map((t) => tradeRetPct(t, afterCost));
    let iqrBox: { readonly y: number; readonly height: number } | null = null;
    if (groupRets.length >= 4) {
      const q1 = quantileOf(groupRets, 0.25);
      const q3 = quantileOf(groupRets, 0.75);
      if (q1 !== null && q3 !== null) {
        iqrBox = { y: yOf(q3), height: Math.max(2, yOf(q1) - yOf(q3)) };
      }
    }
    let medianLine: { readonly y: number; readonly label: string } | null = null;
    if (groupRets.length >= 3) {
      const m = medianOf(groupRets);
      if (m !== null) {
        medianLine = { y: yOf(m), label: formatPct(m, 1) };
      }
    }
    return { hold, x0, x1, cx, count: groupRets.length, iqrBox, medianLine };
  });

  const showDirectLabels = trades.length <= 6;
  const points: ScatterPointModel[] = trades.map((trade) => {
    const x = scale.xOfTrade(trade);
    const ret = tradeRetPct(trade, afterCost);
    const y = yOf(ret);
    const placeLeft = x > width - right - 150;
    return {
      x,
      y,
      pnl: tradePnl(trade, afterCost),
      trade,
      directLabel: showDirectLabels ? `${trade.name} · ${formatHoldDuration(trade)}` : null,
      directLabelX: placeLeft ? x - 9 : x + 9,
      directLabelAnchor: placeLeft ? "end" : "start",
      tooltip: buildTradeTooltip(trade, afterCost),
    };
  });

  return {
    width,
    height,
    left,
    right,
    top,
    plotHeight,
    yTicks,
    buckets,
    points,
  };
}
