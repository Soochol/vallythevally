import { TipTitle } from "../../overlay/TipContent";
import { dayText, plainWon } from "./etfText";
import { SIDE_NAME } from "./moneyRiver";
import type { PlacedNode, RiverLayout } from "./riverLayout";
import { type FlowSource, type NodeDay, nodeDays, nodeParts } from "./riverTipModel";
import { streakText, timesText, type UsualFlow } from "./usualFlow";

const CHART_WIDTH = 256;
const CHART_HEIGHT = 64;
const BAR_GAP = 3;
const SMALLEST_BAR = 1.5;
const WHOLE_PERCENT_FROM = 0.1;

export const shareText = (share: number): string => `${(share * 100).toFixed(share < WHOLE_PERCENT_FROM ? 1 : 0)}%`;

function DayBars({ days }: { days: readonly NodeDay[] }) {
  const highest = Math.max(0, ...days.map((day) => day.won));
  const lowest = Math.min(0, ...days.map((day) => day.won));
  if (highest === lowest) return null;
  const scale = (CHART_HEIGHT - 2) / (highest - lowest);
  const zero = 1 + highest * scale;
  const slot = CHART_WIDTH / days.length;
  return (
    <>
      <svg className="eb-tip-days" viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} aria-hidden="true">
        {days.map((day, index) => {
          const height = Math.max(SMALLEST_BAR, Math.abs(day.won) * scale);
          return <rect key={day.date} data-side={day.won < 0 ? "out" : "in"} data-on={day.inSpan} x={index * slot + BAR_GAP / 2} y={day.won < 0 ? zero : zero - height} width={slot - BAR_GAP} height={height} rx={1.5} />;
        })}
        <line x1={0} x2={CHART_WIDTH} y1={zero} y2={zero} />
      </svg>
      <span className="eb-tip-ends"><small>{dayText(days[0]!.date)}</small><small>{dayText(days.at(-1)!.date)}</small></span>
    </>
  );
}

export function RiverTip({ node, layout, usual, spanDays, source }: { node: PlacedNode; layout: RiverLayout; usual: UsualFlow | undefined; spanDays: number; source: FlowSource }) {
  const streak = usual === undefined || node.rest ? null : streakText(usual, node.side);
  const opposite = node.side === "in" ? "out" : "in";
  const other = node.column === 3 && !node.rest ? layout.nodes.get(`${opposite}:3:${node.key}`) : undefined;
  const parts = nodeParts(node, layout);
  const facts = [
    usual !== undefined && !node.rest ? { id: "usual", text: `평소 ${spanDays}일의`, value: timesText(usual.times) } : null,
    streak === null ? null : { id: "streak", text: streak, value: null },
    node.tradedShare === null ? null : { id: "traded", text: "하루 거래대금의", value: shareText(node.tradedShare) },
    other === undefined ? null : { id: "other", text: SIDE_NAME[opposite], value: plainWon(other.won) },
  ].filter((fact) => fact !== null);
  return (
    <div className="eb-tip" data-side={node.side}>
      <span className="eb-tip-head"><TipTitle>{node.name}</TipTitle>{node.column !== 0 && <small>{SIDE_NAME[node.side]}</small>}</span>
      <strong data-tone={node.side === "in" ? "up" : "down"}>{plainWon(node.won)}</strong>
      {facts.length > 0 && <span className="eb-tip-facts">{facts.map(({ id, text, value }) => <span key={id}>{text}{value !== null && <> <b>{value}</b></>}</span>)}</span>}
      <DayBars days={nodeDays(node, source)} />
      {parts.length > 1 && <span className="eb-tip-band" aria-hidden="true">{parts.map((part) => <i key={part.id} data-rest={part.rest} style={{ flexGrow: part.won / node.won }} />)}</span>}
      {parts.map((part) => <span key={part.id} className="eb-tip-part"><i data-rest={part.rest} aria-hidden="true" /><span>{part.name}</span> <b>{plainWon(part.won)}</b></span>)}
    </div>
  );
}
