import { useId, useState } from "react";
import type { MarketBriefFigure } from "../../api/generated/MarketBriefFigure";
import type { MarketBriefLinked } from "../../api/generated/MarketBriefLinked";
import type { MarketBriefStep } from "../../api/generated/MarketBriefStep";
import { toneOf } from "../market-page/marketFormat";
import { Sources, StockRates } from "./BriefParts";
import { figureText } from "./briefModel";

export const Figure = ({ figure }: { readonly figure: MarketBriefFigure }) => (
  <span>{figure.name} <b className="brief-rate" data-tone={figure.kind === "change" ? toneOf(figure.value) : undefined}>{figureText(figure)}</b></span>
);

export function StoryStep({ step }: { readonly step: MarketBriefStep }) {
  const [open, setOpen] = useState(false);
  const told = useId();
  return (
    <li>
      <button type="button" aria-expanded={open} aria-controls={told} onClick={() => setOpen(!open)}>
        <time>{step.when}</time>
        <span><strong>{step.title}</strong><small>{step.figures.map((figure) => <Figure key={figure.name} figure={figure} />)}</small></span>
      </button>
      <div id={told} hidden={!open}>
        <p>{step.text} <Sources ids={step.sources} /></p>
        {step.abroad.length > 0 && <ul>{step.abroad.map((said) => <li key={said.text}><Sources ids={said.sources} /><p>{said.text}</p></li>)}</ul>}
      </div>
    </li>
  );
}

export function LinkedGroup({ group }: { readonly group: MarketBriefLinked }) {
  const [open, setOpen] = useState(false);
  const told = useId();
  return (
    <li>
      <h3><button type="button" aria-expanded={open} aria-controls={told} onClick={() => setOpen(!open)}>{group.title}{group.us.map((figure) => <small key={figure.name}><Figure figure={figure} /></small>)}</button></h3>
      <p id={told} hidden={!open}>{group.text} <Sources ids={group.sources} /></p>
      <StockRates stocks={group.stocks} />
    </li>
  );
}
