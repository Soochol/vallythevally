import type { ThemeMode } from "../../persist/theme";
import "./theme-thumbnail.css";

const CANDLES = [
  { x: 12, y: 26, h: 9, up: true },
  { x: 24, y: 22, h: 11, up: true },
  { x: 36, y: 24, h: 8, up: false },
  { x: 48, y: 17, h: 13, up: true },
  { x: 60, y: 13, h: 10, up: true },
  { x: 72, y: 17, h: 9, up: false },
  { x: 84, y: 11, h: 11, up: true },
  { x: 96, y: 8, h: 9, up: true },
  { x: 108, y: 12, h: 9, up: false },
] as const;

export function CandleFigure() {
  return (
    <svg className="ui-candles" viewBox="0 0 128 42" aria-hidden="true">
      {CANDLES.map(({ x, y, h, up }) => (
        <g key={x} className={up ? "ui-candle-up" : "ui-candle-down"}>
          <rect x={x} y={y} width="6" height={h} />
          <rect x={x + 2.5} y={y - 4} width="1" height={h + 8} />
        </g>
      ))}
    </svg>
  );
}

export function ThemeThumbnail({ mode }: { mode: ThemeMode }) {
  return (
    <span data-theme={mode} className="ui-theme-thumb">
      <CandleFigure />
    </span>
  );
}
