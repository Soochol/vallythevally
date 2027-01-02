import { useId, useState } from "react";
import type { MarketBriefFigure } from "../../api/generated/MarketBriefFigure";
import type { MarketBriefLinked } from "../../api/generated/MarketBriefLinked";
import type { MarketBriefStep } from "../../api/generated/MarketBriefStep";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { Sources, StockName } from "./BriefParts";
import { figureText } from "./briefModel";

export const Figure = ({ figure }: { readonly figure: MarketBriefFigure }) => (
  <span>{figure.name} <b className="brief-rate" data-tone={figure.kind === "change" ? toneOf(figure.value) : undefined}>{figureText(figure)}</b></span>
);

interface StoryStepProps {
  readonly step: MarketBriefStep;
  readonly number: number | undefined;
}

export function StoryStep({ step, number }: StoryStepProps) {
  const [open, setOpen] = useState(false);
  const told = useId();
  return (
    <li>
      <button type="button" aria-expanded={open} aria-controls={told} onClick={() => setOpen(!open)}>
        <time>{step.when}</time>
        <span><strong>{number !== undefined && <b className="brief-number">{number}</b>}{step.title}</strong><small>{step.figures.map((figure) => <Figure key={figure.name} figure={figure} />)}</small></span>
      </button>
      <div id={told} hidden={!open}>
        <p>{step.text} <Sources ids={step.sources} /></p>
        {step.abroad.length > 0 && <ul>{step.abroad.map((said) => <li key={said.text}><Sources ids={said.sources} /><p>{said.text}</p></li>)}</ul>}
      </div>
    </li>
  );
}

export function LinkedGroup({ group }: { readonly group: MarketBriefLinked }) {
  return (
    <li>
      <h3>{group.title}</h3>
      <div>{group.us.map((figure) => <Figure key={figure.name} figure={figure} />)}</div>
      <p>{group.text} <Sources ids={group.sources} /></p>
      <ul>{group.stocks.map((stock) => <li key={stock.code}><StockName {...stock} />{stock.percent !== null && <span className="brief-rate">{signedRate(stock.percent)}</span>}</li>)}</ul>
    </li>
  );
}
