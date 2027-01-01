import { type PointerEvent, useMemo, useState } from "react";
import type { MarketBriefFlow } from "../../api/generated/MarketBriefFlow";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { BriefSection, Rate, Sources } from "./BriefParts";
import { clockText, flowPlot, valueNear } from "./briefModel";

export function BriefFlow({ flow }: { readonly flow: MarketBriefFlow }) {
  const { opened, lines, beats } = flow;
  const plot = useMemo(() => flowPlot(flow), [flow]);
  const [pointedBeat, setPointedBeat] = useState<number | null>(null);
  const [pointedMinute, setPointedMinute] = useState<number | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  if (lines.length === 0) return null;

  const point = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const minute = Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * plot.minutes);
    setPointedMinute(minute);
    showTip(event, String(minute), () => (
      <>
        <TipTitle>{clockText(opened, minute)}</TipTitle>
        {lines.map(({ name, path }) => {
          const value = valueNear(path, minute);
          return value !== null && <TipRow key={name} name={name} tone={toneOf(value)}>{signedRate(value)}</TipRow>;
        })}
      </>
    ));
  };
  const leave = () => {
    setPointedMinute(null);
    hideTip();
  };
  const pointed = (number: number) => ({ "data-pointed": pointedBeat === number ? "" : undefined, onPointerEnter: () => setPointedBeat(number), onPointerLeave: () => setPointedBeat(null) });

  return (
    <BriefSection title="장중 흐름">
      <div className="brief-flow">
        <div>
          <p className="brief-legend">{lines.map(({ name, percent }, index) => <span key={name} data-line={index}>{name} <Rate value={percent} /></span>)}</p>
          <div className="brief-plot" role="img" aria-label={`${lines.map(({ name }) => name).join(", ")}의 장중 등락률`} onPointerMove={point} onPointerLeave={leave}>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
              <path d={`M0 ${plot.zero}H100`} data-line="zero" />
              {lines.map(({ name }, index) => <path key={name} d={plot.paths[index]} data-line={index} />)}
            </svg>
            {plot.marks.map(({ number, share, lowered }) => <i key={number} data-lowered={lowered ? "" : undefined} style={{ left: `${share}%` }} {...pointed(number)}><b>{number}</b></i>)}
            {pointedMinute !== null && <i data-cursor="" style={{ left: `${(pointedMinute / plot.minutes) * 100}%` }} />}
          </div>
          <p className="brief-axis" aria-hidden="true">{plot.axis.map((time) => <span key={time}>{time}</span>)}</p>
        </div>
        <ol className="brief-beats">
          {beats.map((beat, index) => (
            <li key={`${beat.time}${beat.text}`} {...pointed(index + 1)}>
              <b>{index + 1}</b>
              <div><time>{beat.time}</time><p>{beat.text} <Sources ids={beat.sources} /></p></div>
            </li>
          ))}
        </ol>
      </div>
      {tip}
    </BriefSection>
  );
}
