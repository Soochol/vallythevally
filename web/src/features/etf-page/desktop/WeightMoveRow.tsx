import type { CSSProperties } from "react";
import { aboutWon, weightText } from "./etfText";
import { sideOf, type WeightMove } from "./stockMoves";

function moveText(move: WeightMove) {
  if (move.kind === "added") return <>새로 <b>{weightText(move.afterBps)}%</b></>;
  if (move.kind === "removed") return <>{weightText(move.beforeBps)}% <b>모두</b></>;
  return <>{weightText(move.beforeBps)} → <b>{weightText(move.afterBps)}%</b></>;
}

export const largestWeight = (moves: readonly WeightMove[]): number => Math.max(1, ...moves.map((move) => Math.max(move.beforeBps, move.afterBps)));

export function WeightMoveRow({ name, move, won = null, scaleBps, onOpen }: { name: string; move: WeightMove; won?: number | null; scaleBps: number; onOpen?: () => void }) {
  const before = (move.beforeBps / scaleBps) * 100;
  const after = (move.afterBps / scaleBps) * 100;
  const track = { "--eb-before": `${before}%`, "--eb-after": `${after}%`, "--eb-from": `${Math.min(before, after)}%`, "--eb-span": `${Math.abs(after - before)}%` } as CSSProperties;
  const body = (
    <>
      <span className="eb-row-name">{name}</span>
      <span className="eb-track" style={track} aria-hidden="true"><i /><s /><u /></span>
      <span className="eb-row-value">{moveText(move)}</span>
      {won !== null && <span className="eb-row-value">약 {aboutWon(won)}</span>}
    </>
  );
  return onOpen === undefined
    ? <div className="eb-row" data-side={sideOf(move.kind)} data-won={won !== null}>{body}</div>
    : <button type="button" className="eb-row" data-side={sideOf(move.kind)} data-won={won !== null} onClick={onOpen}>{body}</button>;
}
