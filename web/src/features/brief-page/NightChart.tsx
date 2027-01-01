import { type PointerEvent, useMemo, useState } from "react";
import type { MarketBriefGauge } from "../../api/generated/MarketBriefGauge";
import type { MarketBriefMoment } from "../../api/generated/MarketBriefMoment";
import { formatLevel, signedRate, toneOf } from "../market-page/marketFormat";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { Rate } from "./BriefParts";
import { clockText, gaugeText, nightPlot, valueNear } from "./briefModel";

const GaugeTip = ({ gauge: { name, unit }, value }: { readonly gauge: MarketBriefGauge; readonly value: number | null }) =>
  value === null ? null : unit === "yield" ? <TipRow name={name}>{formatLevel(value)}%</TipRow> : <TipRow name={name} tone={toneOf(value)}>{signedRate(value)}</TipRow>;

interface NightChartProps {
  readonly gauge: MarketBriefGauge;
  readonly gauges: readonly MarketBriefGauge[];
  readonly moments: readonly MarketBriefMoment[];
}

export function NightChart({ gauge, gauges, moments }: NightChartProps) {
  const plot = useMemo(() => nightPlot(gauge, gauges, moments), [gauge, gauges, moments]);
  const [pointed, setPointed] = useState<number | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  if (plot === null) return null;

  const { minutes, opened, path, under } = plot;
  const point = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const minute = Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * minutes);
    setPointed(minute);
    showTip(event, `${gauge.name} ${minute}`, () => (
      <>
        <TipTitle>{clockText(opened, minute)}</TipTitle>
        <GaugeTip gauge={gauge} value={valueNear(path, minute)} />
        {under !== null && <GaugeTip gauge={under.gauge} value={valueNear(under.path, minute)} />}
      </>
    ));
  };
  const leave = () => {
    setPointed(null);
    hideTip();
  };
  const cursor = pointed !== null && <i data-cursor="" style={{ left: `${Math.min(100, (pointed / minutes) * 100)}%` }} />;

  return (
    <div className="brief-night" role="img" aria-label={`${[gauge, under?.gauge].flatMap((shown) => shown?.name ?? []).join(", ")}의 간밤 흐름`} onPointerMove={point} onPointerLeave={leave}>
      <p>{gauge.name} <b>{gauge.unit === "yield" ? gaugeText(gauge).value : <Rate value={gauge.change} />}</b>{gauge.chart?.settled && <small>정산가 기준, 선은 1시간마다의 거래 가격</small>}</p>
      <div className="brief-night-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{plot.zero !== null && <path d={`M0 ${plot.zero}H100`} data-line="zero" />}<path d={plot.line} data-line={gauge.unit === "yield" ? "1" : "0"} /></svg>
        {plot.marks.map(({ text, left, top, align, below }) => <u key={text} data-align={align} data-below={below || undefined} style={{ left: `${left}%`, top: `${top}%` }}><span>{text}</span></u>)}
        {cursor}
      </div>
      {under !== null && (
        <>
          <p>{under.gauge.name} <b>{gaugeText(under.gauge).value}</b></p>
          <div className="brief-night-plot" data-short=""><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d={under.line} data-line="1" /></svg>{cursor}</div>
        </>
      )}
      <p className="brief-axis" aria-hidden="true">{plot.axis.map((time) => <span key={time}>{time}</span>)}</p>
      {tip}
    </div>
  );
}
