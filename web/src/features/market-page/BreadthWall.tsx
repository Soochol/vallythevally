import { useLayoutEffect, useMemo, useRef } from "react";
import type { MarketOverviewHistogramBucket } from "../../api/generated/MarketOverviewHistogramBucket";
import { useElementSize } from "../heatmap-page/useElementSize";
import { bucketTone, formatPercent } from "./derivedFormat";
import { bucketIndexOf, layoutWall } from "./wallModel";
import { formatCount } from "./marketFormat";
import { prepareCanvas, readRiverInks } from "./river/riverCanvas";
import { useThemeName } from "./river/useThemeName";

export interface WallStock {
  readonly code: string;
  readonly name: string;
  readonly changeRate: number;
}

const TONE_STRENGTH = [100, 86, 68, 46, 0, 46, 68, 86, 100] as const;

export function BreadthWall({ buckets, marked, litCode }: { buckets: readonly MarketOverviewHistogramBucket[]; marked: readonly WallStock[]; litCode: string | null }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { w } = useElementSize(boxRef);
  const theme = useThemeName();
  const layout = useMemo(() => layoutWall(buckets.map((bucket) => bucket.count), w), [buckets, w]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || w === 0) return;
    const context = prepareCanvas(canvas, w, layout.height);
    if (context === null) return;
    const inks = readRiverInks(canvas);
    const style = getComputedStyle(canvas);
    const text = style.getPropertyValue("--text").trim();
    const { pitch, columns, columnWidth, height } = layout;
    context.font = `500 12px ${style.fontFamily}`;
    buckets.forEach((bucket, index) => {
      const stocks = marked.filter((stock) => bucketIndexOf(stock.changeRate) === index);
      const tone = bucketTone(bucket.label);
      const left = columnWidth * index;
      const base = tone === "flat" ? `color-mix(in srgb, ${inks.investor.other} 55%, ${inks.page})` : `color-mix(in srgb, ${inks[tone]} ${TONE_STRENGTH[index] ?? 100}%, ${inks.page})`;
      for (let dot = 0; dot < bucket.count; dot += 1) {
        const stock = stocks[bucket.count - 1 - dot];
        const lit = stock !== undefined && stock.code === litCode;
        context.globalAlpha = stock !== undefined ? 1 : stocks.length > 0 ? 0.5 : 0.9;
        context.fillStyle = stock !== undefined ? text : base;
        context.beginPath();
        context.arc(left + (dot % columns) * pitch + pitch / 2, height - (Math.floor(dot / columns) + 0.5) * pitch, pitch * (lit ? 1.1 : stock !== undefined ? 0.5 : 0.4), 0, Math.PI * 2);
        context.fill();
      }
      if (stocks.length === 0) return;
      context.globalAlpha = 1;
      context.fillStyle = text;
      const top = height - Math.ceil(bucket.count / columns) * pitch - 12;
      context.fillText(stocks.find((stock) => stock.code === litCode)?.name ?? `${stocks.length}종목`, left, Math.max(12, top));
    });
    context.globalAlpha = 1;
  }, [buckets, marked, litCode, layout, w, theme]);

  return (
    <div ref={boxRef}>
      <canvas ref={canvasRef} className="wl-canvas" style={{ height: layout.height }} aria-hidden="true" />
      <ol className="wl-buckets" aria-label="등락률 9구간 종목 수">
        {buckets.map((bucket) => (
          <li key={bucket.label} data-bucket={bucket.label}>
            <b className="mk-num" data-tone={bucketTone(bucket.label)}>{formatCount(bucket.count)}</b>
            <span>{bucket.label}</span>
            <small className="mk-num">{formatPercent(bucket.sharePct)}</small>
          </li>
        ))}
      </ol>
    </div>
  );
}
