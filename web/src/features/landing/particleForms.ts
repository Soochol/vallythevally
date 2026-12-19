import {
  type CandleFormExtras,
  clamp,
  createRng,
  curveOf,
  type FormSlotWriter,
  MIDPOINT_ROW,
  NON_DEPTH_ROW,
  type OrderBookFormExtras,
  snap,
  type TimelineSpan,
} from "./particleTypes";
import { rasterizeWordmark } from "./wordmark";

const L1_TICKS = [1, 2, 1, 2, 3, 5, 2, 1, 3, 2, 1, 2, 3, 1, 2, 1, 2, 3] as const;

interface SyntheticCandle {
  readonly open: number;
  readonly close: number;
  readonly high: number;
  readonly low: number;
  readonly volume: number;
}

interface TreemapTile {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

type TreemapDot = readonly [number, number, number, number, number];

function splitTiles(x: number, y: number, w: number, h: number, weights: readonly number[], out: TreemapTile[]): void {
  if (weights.length <= 1) {
    out.push({ x, y, w, h });
    return;
  }
  const total = weights.reduce((sum, value) => sum + value, 0);
  let acc = 0;
  let cut = 0;
  while (cut < weights.length - 1 && acc + weights[cut]! <= total / 2) {
    acc += weights[cut]!;
    cut += 1;
  }
  if (cut === 0) {
    acc = weights[0]!;
    cut = 1;
  }
  const ratio = acc / total;
  if (w >= h) {
    splitTiles(x, y, w * ratio, h, weights.slice(0, cut), out);
    splitTiles(x + w * ratio, y, w * (1 - ratio), h, weights.slice(cut), out);
  } else {
    splitTiles(x, y, w, h * ratio, weights.slice(0, cut), out);
    splitTiles(x, y + h * ratio, w, h * (1 - ratio), weights.slice(cut), out);
  }
}

export function buildNoiseForm(w: FormSlotWriter): void {
  const { width, height, stage, count, put, setHero } = w;
  const rand = createRng(11);
  for (let i = 0; i < count; i++) {
    const colorPick = rand();
    const alphaPick = rand();
    put(
      i,
      rand() * width,
      rand() * height,
      colorPick < 0.64 ? 0 : colorPick < 0.82 ? 1 : 2,
      alphaPick < 0.5 ? 0 : alphaPick < 0.86 ? 1 : 2,
      rand(),
    );
  }
  setHero({
    x: clamp(stage.x + stage.w * 0.3, 0, width),
    y: clamp(stage.y + stage.h * 0.44, 0, height),
    size: 7,
    round: 0,
  });
}

export function buildCandleForm(w: FormSlotWriter): CandleFormExtras {
  const { width, height, stage, count, compact, put, setHero, addAnnotation } = w;
  const live = new Uint8Array(count);
  const rand = createRng(23);
  const candleCount = compact ? 14 : 24;
  const chartHeight = stage.h * 0.78;
  const volTop = stage.y + stage.h * 0.84;
  const volHeight = stage.h * 0.16;
  const candleWidth = stage.w / candleCount;
  const bodyWidth = Math.max(6, candleWidth * 0.56);
  const candles: SyntheticCandle[] = [];
  let price = 0.3;
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < candleCount; k++) {
    const open = price;
    let close = open + (rand() - 0.4) * 0.17;
    if (k === candleCount - 1) close = open + 0.11;
    const high = Math.max(open, close) + rand() * 0.06;
    const low = Math.min(open, close) - rand() * 0.06;
    candles.push({ open, close, high, low, volume: 0.25 + Math.abs(close - open) * 4 + rand() * 0.35 });
    price = close;
    lo = Math.min(lo, low);
    hi = Math.max(hi, high);
  }
  const span = hi - lo || 1;
  const priceToY = (value: number) => stage.y + chartHeight * (0.96 - ((value - lo) / span) * 0.92);
  const weights = candles.map((candle) => (
    Math.max(8, Math.abs(priceToY(candle.open) - priceToY(candle.close))) * bodyWidth
    + (priceToY(candle.low) - priceToY(candle.high)) * 3
  ));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const maxVolume = Math.max(...candles.map((candle) => candle.volume));
  const ma = candles.map((_, k) => {
    let sum = 0;
    let samples = 0;
    for (let j = Math.max(0, k - 4); j <= k; j++) {
      sum += candles[j]!.close;
      samples += 1;
    }
    return sum / samples;
  });
  const volCount = Math.floor(count * 0.2);
  const maCount = Math.floor(count * 0.12);
  for (let i = 0; i < count; i++) {
    if (i < maCount) {
      const u = rand() * (candleCount - 1);
      const k = Math.floor(u);
      const frac = u - k;
      const nextMa = ma[Math.min(candleCount - 1, k + 1)]!;
      const curMa = ma[k]!;
      put(
        i,
        stage.x + (u + 0.5) * candleWidth,
        priceToY(curMa + (nextMa - curMa) * frac) - 10,
        0,
        2,
        0.12 + 0.88 * (u / (candleCount - 1)),
      );
      continue;
    }
    let pick = rand() * totalWeight;
    let k = 0;
    while (k < candleCount - 1 && pick > weights[k]!) {
      pick -= weights[k]!;
      k += 1;
    }
    const candle = candles[k]!;
    const up = candle.close >= candle.open;
    const cx = stage.x + (k + 0.5) * candleWidth;
    const ord = (k + rand() * 0.8) / candleCount;
    if (i < maCount + volCount) {
      put(
        i,
        snap(cx + (rand() - 0.5) * bodyWidth),
        snap(volTop + volHeight - rand() * (candle.volume / maxVolume) * volHeight),
        up ? 1 : 2,
        1,
        ord,
      );
      continue;
    }
    const top = priceToY(Math.max(candle.open, candle.close));
    const bottom = Math.max(top + 8, priceToY(Math.min(candle.open, candle.close)));
    if (rand() * weights[k]! < (bottom - top) * bodyWidth) {
      put(i, snap(cx + (rand() - 0.5) * bodyWidth), snap(top + rand() * (bottom - top)), up ? 1 : 2, 2, ord);
    } else {
      put(i, cx, priceToY(candle.low) + rand() * (priceToY(candle.high) - priceToY(candle.low)), up ? 1 : 2, 1, ord);
    }
    if (k === candleCount - 1) live[i] = 1;
  }
  const last = candles[candleCount - 1]!;
  const liveOpenY = priceToY(last.open);
  setHero({
    x: clamp(stage.x + (candleCount - 0.5) * candleWidth, 0, width),
    y: clamp(priceToY(last.close), 0, height),
    size: 7,
    round: 0,
  });
  addAnnotation({ x: stage.x + 1.5 * candleWidth, y: priceToY(ma[1]!) - 64, label: "5봉 이동평균", align: "left" });
  addAnnotation({ x: stage.x, y: volTop - 18, label: "거래량", align: "left", tone: "dim" });
  return { live, liveOpenY };
}

export function buildOrderBookForm(w: FormSlotWriter): OrderBookFormExtras {
  const { width, height, stage, count, compact, put, setHero, addAnnotation } = w;
  const rows = compact ? 7 : 10;
  const rowOf = new Uint8Array(count);
  rowOf.fill(NON_DEPTH_ROW);
  const depthDx = new Float32Array(count);
  const depthCx = stage.x + stage.w * 0.5;
  const timeline: TimelineSpan = { x0: stage.x, x1: stage.x + stage.w, y: stage.y + stage.h * 0.97 };

  const rand = createRng(37);
  const bookHeight = stage.h * 0.86;
  const rowHeight = bookHeight / (rows * 2 + 1);
  const halfWidth = stage.w * 0.5;
  const lengths: number[] = [];
  for (let j = 0; j < rows * 2; j++) {
    const dist = j < rows ? rows - j : j - rows + 1;
    lengths.push(halfWidth * (0.2 + 0.8 * Math.pow(dist / rows, 0.8)) * (0.62 + 0.38 * rand()));
  }
  const totalLength = lengths.reduce((sum, length) => sum + length, 0);
  const midCount = Math.floor(count * 0.04);
  const timelineCount = Math.floor(count * 0.07);
  const fillCount = Math.floor(count * 0.018);
  const marks: readonly (readonly [number, number])[] = [
    [0.24, 1],
    [0.47, 1],
    [0.66, 2],
  ];
  const fillRow = rows + 2;
  for (let i = 0; i < count; i++) {
    if (i < midCount) {
      rowOf[i] = MIDPOINT_ROW;
      depthDx[i] = (rand() - 0.5) * halfWidth * 0.5;
      put(i, depthCx + depthDx[i]!, stage.y + rows * rowHeight + rowHeight * 0.5, 0, 2, rand() * 0.1);
      continue;
    }
    if (i < midCount + timelineCount) {
      if (rand() < 0.2) {
        const mark = marks[Math.floor(rand() * marks.length)]!;
        put(
          i,
          timeline.x0 + stage.w * mark[0] + (rand() - 0.5) * 5,
          timeline.y - 5 - rand() * 5,
          mark[1],
          2,
          0.8 + rand() * 0.2,
        );
      } else {
        const u = rand();
        put(i, timeline.x0 + u * stage.w, timeline.y, 0, 0, 0.6 + u * 0.4);
      }
      continue;
    }
    if (i < midCount + timelineCount + fillCount) {
      put(
        i,
        snap(depthCx + halfWidth * 0.94 + (rand() - 0.5) * 9),
        snap(stage.y + (fillRow + 1 + 0.5) * rowHeight + (rand() - 0.5) * 9),
        1,
        2,
        0.9 + rand() * 0.1,
      );
      continue;
    }
    let pick = rand() * totalLength;
    let j = 0;
    while (j < rows * 2 - 1 && pick > lengths[j]!) {
      pick -= lengths[j]!;
      j += 1;
    }
    const ask = j < rows;
    const u = rand();
    rowOf[i] = j;
    depthDx[i] = (ask ? -1 : 1) * u * lengths[j]!;
    const dist = ask ? rows - j : j - rows + 1;
    put(
      i,
      depthCx + depthDx[i]!,
      snap(stage.y + ((ask ? j : j + 1) + 0.22 + rand() * 0.56) * rowHeight),
      ask ? 2 : 1,
      u < 0.45 ? 2 : 1,
      (dist / rows) * 0.75 + rand() * 0.2,
    );
  }
  setHero({
    x: clamp(timeline.x0, 0, width),
    y: clamp(timeline.y, 0, height),
    size: 7,
    round: 0,
  });
  addAnnotation({ x: stage.x, y: stage.y + rowHeight * 0.4, label: "매도 잔량", align: "left", tone: "down" });
  addAnnotation({ x: stage.x + stage.w, y: stage.y + rows * 2 * rowHeight - 2, label: "매수 잔량", align: "right", tone: "up" });
  addAnnotation({
    x: depthCx + halfWidth * 0.94 - 12,
    y: stage.y + (fillRow + 1 + 0.5) * rowHeight - 7,
    label: "내 체결 · 매수 5",
    align: "right",
  });
  addAnnotation({ x: stage.x, y: timeline.y - 24, label: "시간 막대 · 점은 내 체결", align: "left", tone: "dim" });
  return { rows, rowOf, depthDx, depthCx, timeline };
}

export function buildTreemapForm(w: FormSlotWriter): void {
  const { width, height, stage, count, compact, put, setHero } = w;
  const rand = createRng(53);
  const tileCount = compact ? 10 : 17;
  const weights = Array.from({ length: tileCount }, (_, k) => 1 / (k + 1.6) + rand() * 0.05).sort((a, b) => b - a);
  const tiles: TreemapTile[] = [];
  splitTiles(stage.x, stage.y, stage.w, stage.h, weights, tiles);
  const step = Math.sqrt((stage.w * stage.h) / Math.max(1, count)) * 1.16;
  const gap = step * 0.75;
  const dots: TreemapDot[] = [];
  let heroTile: { tile: TreemapTile; change: number; nx: number; ny: number; ox: number; oy: number } | null = null;
  tiles.forEach((tile, tileIndex) => {
    const change = (rand() - 0.44) * 10;
    const color = Math.abs(change) < 0.5 ? 0 : change > 0 ? 1 : 2;
    const alpha = Math.abs(change) > 3 ? 2 : Math.abs(change) > 1.4 ? 1 : 0;
    const nx = Math.max(1, Math.floor((tile.w - gap * 2) / step) + 1);
    const ny = Math.max(1, Math.floor((tile.h - gap * 2) / step) + 1);
    const ox = tile.x + (tile.w - (nx - 1) * step) / 2;
    const oy = tile.y + (tile.h - (ny - 1) * step) / 2;
    for (let a = 0; a < nx; a++) {
      for (let b = 0; b < ny; b++) {
        dots.push([ox + a * step, oy + b * step, color, alpha, (tileIndex + rand()) / tiles.length]);
      }
    }
    if (tileIndex >= 2 && change > 3 && (!heroTile || change > heroTile.change) && tile.w > step * 3) {
      heroTile = { tile, change, nx, ny, ox, oy };
    }
  });
  for (let i = dots.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const swap = dots[i]!;
    dots[i] = dots[j]!;
    dots[j] = swap;
  }
  for (let i = 0; i < count; i++) {
    const dot = dots[i % dots.length]!;
    put(i, dot[0], dot[1], dot[2], dot[3], dot[4]);
  }
  const fallbackTile = tiles[2] ?? tiles[0]!;
  const resolvedHero = heroTile ?? {
    tile: fallbackTile,
    change: 3.4,
    nx: 1,
    ny: 1,
    ox: fallbackTile.x + fallbackTile.w / 2,
    oy: fallbackTile.y + fallbackTile.h / 2,
  };
  setHero({
    x: clamp(resolvedHero.ox + Math.floor(resolvedHero.nx / 2) * step, 0, width),
    y: clamp(resolvedHero.oy + Math.floor(resolvedHero.ny / 2) * step, 0, height),
    size: 9,
    round: 0,
    metricTag: `+${resolvedHero.change.toFixed(1)}%`,
  });
}

export function buildSimilarPatternForm(w: FormSlotWriter): void {
  const { width, height, stage, count, compact, put, setHero, addAnnotation } = w;
  const rand = createRng(61);
  const cols = compact ? 3 : 4;
  const gridRows = 3;
  const cells = cols * gridRows;
  const gapX = stage.w * 0.05;
  const gapY = stage.h * 0.09;
  const cellW = (stage.w - gapX * (cols - 1)) / cols;
  const cellH = (stage.h - gapY * (gridRows - 1)) / gridRows;
  const samples = 30;
  const motif = curveOf([
    [0, 0.55],
    [0.22, 0.44],
    [0.45, 0.16],
    [0.6, 0.27],
    [0.76, 0.3],
    [0.9, 0.66],
    [1, 0.95],
  ]);
  const matches: readonly number[] = compact ? [4, 5, 7] : [5, 6, 10];
  const series: number[][] = [];
  for (let k = 0; k < cells; k++) {
    const points: number[] = [];
    let value = 0.5;
    const isMatch = k === 0 || matches.includes(k);
    for (let j = 0; j < samples; j++) {
      if (isMatch) {
        points.push(motif(j / (samples - 1)) + (k === 0 ? 0 : (rand() - 0.5) * 0.09));
      } else {
        value += (rand() - 0.5) * 0.22;
        points.push(value);
      }
    }
    const minValue = Math.min(...points);
    const maxValue = Math.max(...points);
    const range = maxValue - minValue || 1;
    series.push(points.map((point) => (point - minValue) / range));
  }
  const cellXY = (k: number, t: number, out: [number, number]) => {
    const cx = stage.x + (k % cols) * (cellW + gapX);
    const cy = stage.y + Math.floor(k / cols) * (cellH + gapY);
    const fp = t * (samples - 1);
    const a = Math.floor(fp);
    const b = Math.min(samples - 1, a + 1);
    const frac = fp - a;
    const s = series[k]!;
    out[0] = cx + t * cellW;
    out[1] = cy + cellH * (0.92 - (s[a]! + (s[b]! - s[a]!) * frac) * 0.84);
  };
  const boxCount = Math.floor(count * 0.07);
  const weights: number[] = [];
  let totalWeight = 0;
  for (let k = 0; k < cells; k++) {
    const weight = k === 0 ? 2.6 : matches.includes(k) ? 2.2 : 1;
    weights.push(weight);
    totalWeight += weight;
  }
  const bx = stage.x - 8;
  const by = stage.y - 8;
  const bw = cellW + 16;
  const bh = cellH + 16;
  const perimeter = 2 * (bw + bh);
  const pointOut: [number, number] = [0, 0];
  for (let i = 0; i < count; i++) {
    if (i < boxCount) {
      const d = rand() * perimeter;
      let x: number;
      let y: number;
      if (d < bw) {
        x = bx + d;
        y = by;
      } else if (d < bw + bh) {
        x = bx + bw;
        y = by + d - bw;
      } else if (d < 2 * bw + bh) {
        x = bx + bw - (d - bw - bh);
        y = by + bh;
      } else {
        x = bx;
        y = by + bh - (d - 2 * bw - bh);
      }
      put(i, x, y, 0, 1, 0.1 + (d / perimeter) * 0.12);
      continue;
    }
    let pick = rand() * totalWeight;
    let k = 0;
    while (k < cells - 1 && pick > weights[k]!) {
      pick -= weights[k]!;
      k += 1;
    }
    const t = rand();
    cellXY(k, t, pointOut);
    const matchIndex = matches.indexOf(k);
    if (k === 0) {
      put(i, pointOut[0], pointOut[1] + (rand() - 0.5) * 2, 0, 2, t * 0.14);
    } else if (matchIndex >= 0) {
      put(i, pointOut[0], pointOut[1] + (rand() - 0.5) * 2, 1, 2, 0.66 + matchIndex * 0.1 + t * 0.12);
    } else {
      put(i, pointOut[0], pointOut[1] + (rand() - 0.5) * 2, 0, 0, 0.22 + (k / cells) * 0.34 + t * 0.06);
    }
  }
  cellXY(0, 1, pointOut);
  setHero({
    x: clamp(pointOut[0], 0, width),
    y: clamp(pointOut[1], 0, height),
    size: 7,
    round: 0,
  });
  const firstMatch = matches[0]!;
  addAnnotation({
    x: stage.x + (firstMatch % cols) * (cellW + gapX),
    y: stage.y + Math.floor(firstMatch / cols) * (cellH + gapY) - 16,
    label: "닮은 과거",
    align: "left",
    tone: "up",
  });
}

export function buildBacktestForm(w: FormSlotWriter): void {
  const { width, height, stage, count, compact, put, setHero, addAnnotation } = w;
  const rand = createRng(71);
  const steps = 140;
  const real: number[] = [0];
  const ghost: number[] = [0];
  let realVal = 0;
  let ghostVal = 0;
  for (let k = 1; k <= steps; k++) {
    const shock = (rand() - 0.5) * 0.085;
    const drift = 0.85 / steps;
    const drawdown = k > 52 && k < 70 ? -0.021 : k > 104 && k < 114 ? -0.016 : 0;
    realVal += drift + shock + drawdown;
    ghostVal += drift * 1.25 + shock * 0.8 + 0.0042;
    real.push(realVal);
    ghost.push(ghostVal);
  }
  const minVal = Math.min(...real);
  const maxVal = Math.max(...ghost);
  const topHeight = stage.h * 0.6;
  const valToY = (value: number) => stage.y + topHeight * (0.97 - ((value - minVal) / (maxVal - minVal || 1)) * 0.94);
  const sampleAt = (arr: readonly number[], u: number) => {
    const fp = u * steps;
    const a = Math.floor(fp);
    const b = Math.min(steps, a + 1);
    return arr[a]! + (arr[b]! - arr[a]!) * (fp - a);
  };
  const gridCount = Math.floor(count * 0.3);
  const realCount = Math.floor(count * 0.3);
  const ghostCount = Math.floor(count * 0.2);
  const holdoutCount = Math.floor(count * 0.05);
  const gridCols = compact ? 9 : 14;
  const gridRows = 4;
  const gridTop = stage.y + stage.h * 0.74;
  const gridHeight = stage.h * 0.26;
  const cellW = stage.w / gridCols;
  const cellH = gridHeight / gridRows;
  const holdoutX = 0.7;
  const trades: readonly (readonly [number, number])[] = [
    [0.2, 1],
    [0.36, 2],
    [0.47, 1],
    [0.6, 2],
    [0.78, 1],
    [0.93, 2],
  ];
  for (let i = 0; i < count; i++) {
    if (i < gridCount) {
      const a = Math.floor(rand() * gridCols);
      const b = Math.floor(rand() * gridRows);
      const val = Math.exp(
        -(Math.pow((a / (gridCols - 1) - 0.58) / 0.3, 2) + Math.pow((b / (gridRows - 1) - 0.4) / 0.6, 2)),
      );
      const px = stage.x + a * cellW + 3 + snap(rand() * (cellW - 7));
      const py = gridTop + b * cellH + 3 + snap(rand() * (cellH - 7));
      put(
        i,
        px,
        py,
        val > 0.42 ? 1 : 0,
        val > 0.72 ? 2 : val > 0.42 ? 1 : 0,
        0.45 + 0.5 * (a / gridCols) + rand() * 0.05,
      );
      continue;
    }
    if (i < gridCount + realCount) {
      const u = rand();
      put(i, stage.x + u * stage.w, valToY(sampleAt(real, u)) + (rand() - 0.5) * 2.4, 0, 2, u * 0.9);
      continue;
    }
    if (i < gridCount + realCount + ghostCount) {
      const u = rand();
      put(i, stage.x + u * stage.w, valToY(sampleAt(ghost, u)) + (rand() - 0.5) * 2, 0, 0, u * 0.9 + 0.08);
      continue;
    }
    if (i < gridCount + realCount + ghostCount + holdoutCount) {
      put(i, stage.x + holdoutX * stage.w, stage.y + snap(rand() * topHeight), 0, 0, 0.7 + rand() * 0.1);
      continue;
    }
    const trade = trades[Math.floor(rand() * trades.length)]!;
    const buy = trade[1] === 1;
    const angle = rand() * 6.283;
    const radius = Math.sqrt(rand()) * 5;
    put(
      i,
      stage.x + trade[0] * stage.w + Math.cos(angle) * radius,
      valToY(sampleAt(real, trade[0])) + (buy ? 14 : -14) + Math.sin(angle) * radius,
      trade[1],
      2,
      trade[0] * 0.9 + 0.05,
    );
  }
  setHero({
    x: clamp(stage.x + 0.47 * stage.w, 0, width),
    y: clamp(valToY(sampleAt(real, 0.47)) + 14, 0, height),
    size: 8,
    round: 0,
  });
  addAnnotation({ x: stage.x + stage.w, y: valToY(sampleAt(ghost, 1)) - 20, label: "환상 곡선", align: "right", tone: "dim" });
  addAnnotation({ x: stage.x + stage.w, y: valToY(sampleAt(real, 1)) + 10, label: "실제 곡선", align: "right" });
  addAnnotation({ x: stage.x + holdoutX * stage.w + 8, y: stage.y + topHeight - 14, label: "봉인 구간", align: "left", tone: "dim" });
  addAnnotation({ x: stage.x, y: gridTop - 18, label: "감도 지도", align: "left", tone: "dim" });
}

export function buildReviewForm(w: FormSlotWriter): void {
  const { width, height, stage, count, put, setHero, addAnnotation } = w;
  const rand = createRng(89);
  const uIn = 0.22;
  const uOut = 0.8;
  const price = curveOf([
    [0, 0.42],
    [0.1, 0.47],
    [0.22, 0.45],
    [0.33, 0.3],
    [0.45, 0.52],
    [0.62, 0.86],
    [0.71, 0.72],
    [0.8, 0.68],
    [0.9, 0.6],
    [1, 0.64],
  ]);
  const wobble = (u: number) => Math.sin(u * 61) * 0.012 + Math.sin(u * 137 + 1) * 0.008;
  const yOf = (u: number) => stage.y + stage.h * (0.94 - (price(u) + wobble(u)) * 0.86);
  const yIn = yOf(uIn);
  const uMfe = 0.62;
  const uMae = 0.33;
  const pathCount = Math.floor(count * 0.4);
  const lineCount = Math.floor(count * 0.07);
  const fillCount = Math.floor(count * 0.33);
  const mfeCount = Math.floor(count * 0.1);
  for (let i = 0; i < count; i++) {
    if (i < pathCount) {
      const u = rand();
      const inTrade = u >= uIn && u <= uOut;
      put(i, stage.x + u * stage.w, yOf(u) + (rand() - 0.5) * 2.4, 0, inTrade ? 2 : 0, u * 0.92);
      continue;
    }
    if (i < pathCount + lineCount) {
      const u = uIn + rand() * (uOut - uIn);
      put(i, snap(stage.x + u * stage.w), yIn, 0, 1, u * 0.92);
      continue;
    }
    if (i < pathCount + lineCount + fillCount) {
      const u = uIn + rand() * (uOut - uIn);
      const yp = yOf(u);
      const t = rand();
      const y = yIn + (yp - yIn) * t;
      const above = yp < yIn;
      put(i, snap(stage.x + u * stage.w), snap(y), above ? 1 : 2, t > 0.7 ? 1 : 0, u * 0.92 + 0.06);
      continue;
    }
    const isMfe = i < pathCount + lineCount + fillCount + mfeCount;
    const u = isMfe ? uMfe : uMae;
    const t = rand();
    put(i, stage.x + u * stage.w, yIn + (yOf(u) - yIn) * t, isMfe ? 1 : 2, 2, u * 0.92 + 0.05);
  }
  setHero({
    x: clamp(stage.x + uOut * stage.w, 0, width),
    y: clamp(yOf(uOut), 0, height),
    size: 8,
    round: 0,
  });
  addAnnotation({ x: stage.x + uIn * stage.w - 10, y: yIn - 34, label: "진입", align: "right" });
  addAnnotation({ x: stage.x + uMfe * stage.w, y: yOf(uMfe) - 34, label: "MFE", sub: "가장 유리했던 폭", align: "center", tone: "up" });
  addAnnotation({ x: stage.x + uMae * stage.w, y: yOf(uMae) + 12, label: "MAE", sub: "가장 불리했던 폭", align: "center", tone: "down" });
}

export function buildWordmarkForm(w: FormSlotWriter): void {
  const { width, height, stage, count, compact, put, setHero } = w;
  const rand = createRng(97);
  const fontSize = Math.max(24, Math.round(Math.min(stage.w * 0.36, stage.h * (compact ? 0.62 : 0.5))));
  const raster = rasterizeWordmark(fontSize, count * 0.84);
  const pts = raster.points;
  for (let i = pts.length / 2 - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const sx = pts[i * 2]!;
    const sy = pts[i * 2 + 1]!;
    pts[i * 2] = pts[j * 2]!;
    pts[i * 2 + 1] = pts[j * 2 + 1]!;
    pts[j * 2] = sx;
    pts[j * 2 + 1] = sy;
  }
  const baseY = stage.y + stage.h * (compact ? 0.62 : 0.56);
  const left = stage.x + (stage.w - raster.totalWidth) / 2 - 4;
  const top = baseY - fontSize;
  const tickCount = Math.floor(count * 0.16);
  const tickTop = baseY + fontSize * 0.2;
  const unit = fontSize * 0.03;
  const tickSum = L1_TICKS.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < count; i++) {
    if (i < tickCount || pts.length === 0) {
      let pick = rand() * tickSum;
      let k = 0;
      while (k < L1_TICKS.length - 1 && pick > L1_TICKS[k]!) {
        pick -= L1_TICKS[k]!;
        k += 1;
      }
      const maxH = 5 * unit;
      const barH = L1_TICKS[k]! * unit;
      put(
        i,
        left + 4 + ((k * 2 + 0.5) / 35) * raster.totalWidth + (rand() < 0.5 ? -1.5 : 1.5),
        tickTop + maxH - snap(rand() * barH),
        k === 5 ? 1 : 0,
        k === 5 ? 2 : 1,
        0.7 + (k / 18) * 0.3,
      );
      continue;
    }
    const j = ((i - tickCount) % (pts.length / 2)) * 2;
    put(
      i,
      left + pts[j]!,
      top + pts[j + 1]!,
      0,
      rand() < 0.78 ? 2 : 1,
      (pts[j]! / raster.width) * 0.7 + rand() * 0.08,
    );
  }
  setHero({
    x: clamp(left + 4 + raster.tWidth + raster.iWidth / 2, 0, width),
    y: clamp(baseY - fontSize * 0.76, 0, height),
    size: Math.max(10, fontSize * 0.17),
    round: 1,
  });
}
