import { useSendSymbol } from "../pages/sendSymbol";
import { SymbolMark } from "../list/SymbolMark";
import { formatEok, signedRate, toneOf } from "./marketFormat";
import type { LeaderRow, LeaderSides } from "./netLeadersView";

const MISSING = "—";
const MIN_FILL_PERCENT = 2;

export type LeaderSide = "sell" | "buy";

const SIDE_LABEL: Record<LeaderSide, string> = { buy: "산 종목", sell: "판 종목" };

export const reachOf = ({ bought, sold }: LeaderSides): number => Math.max(1, ...[...bought, ...sold].map((row) => Math.abs(row.netEok)));

function LeaderButton({ row, side, reach, rated }: { row: LeaderRow; side: LeaderSide; reach: number; rated: boolean }) {
  const send = useSendSymbol();
  return (
    <button type="button" className="iv-leader" data-side={side} data-code={row.code} data-opens-chart="" onClick={() => send({ code: row.code, name: row.name })}>
      <i style={{ width: `${Math.max(MIN_FILL_PERCENT, (Math.abs(row.netEok) / reach) * 100)}%` }} aria-hidden="true" />
      <SymbolMark code={row.code} name={row.name} />
      <b className="iv-leader-name" data-symbol-name="">{row.name}</b>
      {rated && <small className="iv-leader-rate mk-num" data-tone={row.changeRate === null ? undefined : toneOf(row.changeRate)}>{row.changeRate === null ? MISSING : signedRate(row.changeRate)}</small>}
      <span className="iv-leader-amount mk-num">{formatEok(Math.abs(row.netEok))}</span>
    </button>
  );
}

export function LeaderList({ side, sides, reach, rated }: { side: LeaderSide; sides: LeaderSides; reach: number; rated: boolean }) {
  const rows = side === "buy" ? sides.bought : sides.sold;
  return (
    <div className="iv-side" role="group" aria-label={SIDE_LABEL[side]}>
      <h4 className="iv-side-name">{SIDE_LABEL[side]}</h4>
      {rows.length === 0 ? <p className="iv-side-none">종목이 없습니다</p> : rows.map((row) => <LeaderButton key={row.code} row={row} side={side} reach={reach} rated={rated} />)}
    </div>
  );
}
