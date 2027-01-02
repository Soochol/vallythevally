import { type PointerEvent, useMemo, useState } from "react";
import type { MarketBriefFlow } from "../../api/generated/MarketBriefFlow";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { BriefSection, Rate, Sources, Won } from "./BriefParts";
import { clockText, type FlowEvent, flowEvents, flowPlot, supplyPlot, valueNear, wonText } from "./briefModel";

function EventText({ event }: { readonly event: FlowEvent }) {
  if (event.kind === "told") return <p>{event.text} <Sources ids={event.sources} /></p>;
  const { name, low, percent, foreignEok, institutionEok } = event;
  return (
    <>
      <p>{name} 그날 {low ? "저점" : "고점"} <Rate value={percent} /></p>
      {foreignEok !== null && institutionEok !== null && <small>그때까지 {name} 순매수 외국인 <Won eok={foreignEok} /> · 기관 <Won eok={institutionEok} /></small>}
    </>
  );
}

export function BriefFlow({ flow }: { readonly flow: MarketBriefFlow }) {
  const { opened, lines, supply } = flow;
  const events = useMemo(() => flowEvents(flow), [flow]);
  const plot = useMemo(() => flowPlot(flow, events), [flow, events]);
  const under = useMemo(() => supplyPlot(supply, plot.minutes), [supply, plot]);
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
        {supply.map(({ name, path }) => {
          const eok = valueNear(path, minute);
          return eok !== null && <TipRow key={name} name={name} tone={toneOf(eok)}>{wonText(eok)}</TipRow>;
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
          {supply.length > 0 && (
            <>
              <p className="brief-legend">코스피 순매수 누적{supply.map(({ name }, index) => <span key={name} data-line={index + 2}>{name}</span>)}</p>
              <div className="brief-plot" data-short="" role="img" aria-label="코스피 외국인과 기관의 순매수 누적" onPointerMove={point} onPointerLeave={leave}>
                <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                  <path d={`M0 ${under.zero}H100`} data-line="zero" />
                  {supply.map(({ name }, index) => <path key={name} d={under.paths[index]} data-line={index + 2} />)}
                </svg>
                {pointedMinute !== null && <i data-cursor="" style={{ left: `${(pointedMinute / plot.minutes) * 100}%` }} />}
              </div>
            </>
          )}
          <p className="brief-axis" aria-hidden="true">{plot.axis.map((time) => <span key={time}>{time}</span>)}</p>
        </div>
        <ol className="brief-beats">
          {events.map((event, index) => (
            <li key={`${event.time}${event.kind}${index}`} {...pointed(index + 1)}>
              <b>{index + 1}</b>
              <div><time>{event.time}</time><EventText event={event} /></div>
            </li>
          ))}
        </ol>
      </div>
      {tip}
    </BriefSection>
  );
}
