import type { BacktestTradeColumns } from "../../../api/generated/BacktestTradeColumns";
import { wonText } from "./wonText";
import { candlesOf, dayText, wallGuides, wallScale, type Candle, type Wall } from "./tradeWall";

const SLOT = 10;
const HEIGHT = 100;

export const percentOfTrade = (value: number) => `${value < 0 ? "−" : "+"}${Math.abs(value).toFixed(1)}%`;

export const candleText = (columns: BacktestTradeColumns, candle: Candle) => `${columns.codes[columns.code[candle.index]!]} ${dayText(candle.day)} ${percentOfTrade(candle.ret)}`;

interface Props {
  wall: Wall;
  columns: BacktestTradeColumns;
  selected: number | null;
  onSelect: (index: number) => void;
}

export function TradeWall({ wall, columns, selected, onSelect }: Props) {
  const candles = candlesOf(wall);
  const scale = wallScale(candles);
  const y = (percent: number) => scale.at(percent) * HEIGHT;
  const gain = Math.max(0, ...wall.groups.map((group) => group.profit));
  const loss = Math.max(0, ...wall.groups.map((group) => -group.profit));
  const spread = gain + loss || 1;
  const zero = (gain / spread) * 100;
  const reach = (profit: number) => (Math.abs(profit) / spread) * 100;
  const guides = wallGuides(scale);
  const chosen = candles.find((candle) => candle.index === selected) ?? null;
  const step = (by: number) => {
    const at = candles.findIndex((candle) => candle.index === selected);
    const next = candles[at < 0 ? 0 : Math.min(candles.length - 1, Math.max(0, at + by))];
    if (next) onSelect(next.index);
  };
  return (
    <div className="bt-wall">
      <div className="bt-wall-axis" aria-hidden="true">
        {guides.map((guide) => (
          <span key={guide} className="bt-num" style={{ top: `${(scale.at(guide) * 100).toFixed(2)}%` }}>
            {guide === 0 ? "산 값" : `${guide < 0 ? "−" : "+"}${Math.abs(guide)}%`}
          </span>
        ))}
      </div>
      <div
        className="bt-wall-scroll"
        role="group"
        tabIndex={0}
        aria-label="매매 캔들. 좌우 화살표로 한 건씩 고릅니다"
        data-candles={candles.length}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          step(event.key === "ArrowLeft" ? -1 : 1);
        }}
      >
        {wall.groups.map((group) => (
          <figure key={group.key} className="bt-wall-group" data-group={group.key} style={{ flexGrow: Math.max(1, group.candles.length) }}>
            <svg viewBox={`0 0 ${Math.max(1, group.candles.length) * SLOT} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
              {guides.map((guide) => (
                <line key={guide} className={guide === 0 ? "bt-wall-zero" : "bt-wall-guide"} x1="0" x2={Math.max(1, group.candles.length) * SLOT} y1={y(guide)} y2={y(guide)} vectorEffect="non-scaling-stroke" />
              ))}
              {group.candles.map((candle, at) => (
                <g key={candle.index} data-dir={candle.ret < 0 ? "down" : "up"} data-selected={candle.index === selected ? "" : undefined} onClick={() => onSelect(candle.index)}>
                  <rect className="bt-wall-hit" x={at * SLOT} width={SLOT} y="0" height={HEIGHT} />
                  <line x1={at * SLOT + SLOT / 2} x2={at * SLOT + SLOT / 2} y1={y(candle.mfe)} y2={y(candle.mae)} vectorEffect="non-scaling-stroke" />
                  <rect className="bt-wall-body" x={at * SLOT + SLOT * 0.2} width={SLOT * 0.6} y={Math.min(y(0), y(candle.ret))} height={Math.max(0.6, Math.abs(y(candle.ret) - y(0)))} />
                </g>
              ))}
            </svg>
            <figcaption>
              <span className="bt-wall-sum">
                <span className="bt-wall-band">
                  <span className="bt-wall-base" style={{ top: `${zero}%` }} />
                  <i aria-hidden="true" data-negative={group.profit < 0 ? "" : undefined} style={group.profit < 0 ? { top: `${zero}%`, height: `${reach(group.profit)}%` } : { bottom: `${100 - zero}%`, height: `${reach(group.profit)}%` }} />
                  <span className="bt-num" data-dir={group.profit < 0 ? "down" : group.profit > 0 ? "up" : undefined} style={group.profit < 0 ? { top: `${zero + reach(group.profit)}%` } : { bottom: `${100 - zero + reach(group.profit)}%` }}>
                    {wonText(group.profit)}
                  </span>
                </span>
              </span>
              <b title={group.label}>{group.label}</b>
              <span className="bt-num bt-muted">
                {group.wins.toLocaleString("ko-KR")}승 {group.losses.toLocaleString("ko-KR")}패
              </span>
            </figcaption>
          </figure>
        ))}
      </div>
      <p className="sr-only" aria-live="polite" data-testid="wall-selection">
        {chosen ? candleText(columns, chosen) : ""}
      </p>
      {wall.total > wall.shown && (
        <p className="bt-muted bt-num bt-wall-note">
          최근 {wall.shown.toLocaleString("ko-KR")}건만 그렸습니다(전체 {wall.total.toLocaleString("ko-KR")}건).
        </p>
      )}
    </div>
  );
}
