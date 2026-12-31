import type { Market } from "../../api/generated/Market";
import { LINE_LABEL, TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";
import { MARKET_LABEL } from "./derivedFormat";
import type { FlowFigures } from "./flowFigures";
import { amountText } from "./InvestorAmount";
import { toneOf } from "./marketFormat";
import { MARKETS } from "./marketUrlState";
import type { TopSelectionControls } from "./topSelection";
import "./detailLines.css";

export function DetailLinePicker({ figures, selection }: { figures: Record<Market, FlowFigures | null>; selection: TopSelectionControls }) {
  const amountOf = (line: ToggleLine, market: Market): number | null => figures[market]?.[line] ?? null;
  const usable = (line: ToggleLine) => selection.lines.has(line) || MARKETS.some((market) => amountOf(line, market) !== null);
  const pick = (line: ToggleLine) => {
    for (const shown of selection.lines) if (shown !== line) selection.toggleLine(shown);
    selection.toggleLine(line);
  };
  return (
    <div className="iv-details" role="group" aria-label="그래프에 더할 세부 주체 고르기" data-testid="institution-detail">
      <span className="iv-detail-markets" aria-hidden="true">
        {MARKETS.map((market) => <small key={market}>{MARKET_LABEL[market]}</small>)}
      </span>
      {TOGGLE_LINES.map((line) => (
        <button key={line} type="button" className="iv-detail" data-line={line} aria-pressed={selection.lines.has(line)} disabled={!usable(line)} onClick={() => pick(line)}>
          <span className="iv-detail-name">{LINE_LABEL[line]}</span>
          {MARKETS.map((market) => {
            const value = amountOf(line, market);
            return (
              <small key={market} className="iv-detail-amount mk-num" data-market={market} data-tone={value === null ? undefined : toneOf(Math.round(value))} aria-label={`${MARKET_LABEL[market]} ${amountText(value)}`}>
                {amountText(value)}
              </small>
            );
          })}
        </button>
      ))}
    </div>
  );
}
