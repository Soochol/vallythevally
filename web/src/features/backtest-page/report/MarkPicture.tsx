import type { ReactNode } from "react";
import type { Mark } from "./ruleSentence";

const bars = (heights: number[], base: number, lit: number) =>
  heights.map((height, at) => <rect key={at} x={2 + at * 7} y={height >= 0 ? base - height : base} width={4} height={Math.abs(height)} className={at >= lit ? "bt-mark-on" : "bt-mark-off"} />);

const PICTURES: Record<Exclude<Mark, "code">, ReactNode> = {
  high: (
    <>
      <path d="M2 9H50" className="bt-mark-guide" />
      <path d="M2 18L9 12L16 16L23 11L30 19L38 15L49 4" className="bt-mark-price" />
    </>
  ),
  volume: (
    <>
      <path d="M2 15H50" className="bt-mark-guide" />
      {bars([6, 8, 5, 7, 6, 8, 20], 23, 6)}
    </>
  ),
  flow: (
    <>
      <path d="M2 13H50" className="bt-mark-guide" />
      {bars([-5, -7, 3, 5, 7, 8, 10], 13, 2)}
    </>
  ),
  average: (
    <>
      <path d="M2 20Q26 18 50 11" className="bt-mark-average" />
      <path d="M2 15L12 9L22 13L34 5L49 3" className="bt-mark-price" />
    </>
  ),
  cross: (
    <>
      <path d="M2 14Q26 15 50 10" className="bt-mark-average" />
      <path d="M2 19L16 20L30 13L49 3" className="bt-mark-price" />
    </>
  ),
  rsi: (
    <>
      <path d="M2 6H50" className="bt-mark-guide" />
      <path d="M2 17L12 12L22 18L34 10L49 12" className="bt-mark-price" />
    </>
  ),
  cap: (
    <>
      {[4, 7, 10, 14, 18].map((height, at) => (
        <rect key={height} x={4 + at * 10} y={22 - height} width={6} height={height} className={at > 2 ? "bt-mark-strong" : "bt-mark-off"} />
      ))}
    </>
  ),
  rank: (
    <>
      {[18, 14, 11, 8, 5].map((height, at) => (
        <rect key={height} x={4 + at * 10} y={22 - height} width={6} height={height} className={at < 2 ? "bt-mark-strong" : "bt-mark-off"} />
      ))}
    </>
  ),
  candle: (
    <>
      <path d="M26 2V22" className="bt-mark-wick" />
      <rect x={21} y={6} width={10} height={12} className="bt-mark-on" />
    </>
  ),
};

export function MarkPicture({ mark }: { mark: Mark }) {
  if (mark === "code")
    return (
      <span className="bt-mark" data-mark={mark} aria-hidden="true">
        {"{ }"}
      </span>
    );
  return (
    <svg className="bt-mark" data-mark={mark} width={52} height={24} viewBox="0 0 52 24" aria-hidden="true">
      {PICTURES[mark]}
    </svg>
  );
}
