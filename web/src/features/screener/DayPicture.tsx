import type { KstDate } from "../../api/generated/KstDate";
import type { ScreenerLine } from "../../api/generated/ScreenerLine";
import type { ScreenerLineLevel } from "../../api/generated/ScreenerLineLevel";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { direction } from "../../lib/format";
import { dayLineKey, useDayLineStore } from "./dayLines";
import "./screener-list.css";

const LINE_TOP = 3;
const LINE_BOTTOM = 26;
const BAR_TOP = 29;
const BAR_BOTTOM = 40;

export interface PictureRow {
  readonly symbol: SymbolCode;
  readonly day: KstDate;
  readonly close: number;
  readonly changeRate: number | null;
  readonly tradedMillionWon?: number;
}

export interface DayShape {
  readonly path: string;
  readonly last: string;
  readonly bars: string;
  readonly lastBar: string;
  readonly level: number | null;
  readonly dot: number;
}

export function dayShape(line: ScreenerLine, row: PictureRow): DayShape | null {
  const fresh = line.lastDay < row.day;
  const closes = [...(fresh ? line.closes.slice(1) : line.closes.slice(0, -1)), row.close];
  const traded = [...(fresh ? line.tradedMillionWon.slice(1) : line.tradedMillionWon.slice(0, -1)), row.tradedMillionWon ?? line.tradedMillionWon.at(-1) ?? 0];
  if (closes.length < 2) return null;
  const shown = line.level === null ? closes : [...closes, line.level];
  const low = Math.min(...shown);
  const high = Math.max(...shown);
  const most = Math.max(1, ...traded);
  const step = 100 / (closes.length - 1);
  const y = (price: number) => Math.round((high === low ? (LINE_TOP + LINE_BOTTOM) / 2 : LINE_BOTTOM - ((price - low) / (high - low)) * (LINE_BOTTOM - LINE_TOP)) * 100) / 100;
  const points = closes.map((price, at) => `${Math.round(at * step * 100) / 100} ${y(price)}`);
  const width = Math.round(step * 60) / 100;
  const bar = (value: number, at: number) => {
    const top = Math.round((BAR_BOTTOM - ((BAR_BOTTOM - BAR_TOP) * value) / most) * 100) / 100;
    const left = Math.round(Math.min(at * step, 100 - width) * 100) / 100;
    return `M${left} ${BAR_BOTTOM}V${top}h${width}V${BAR_BOTTOM}Z`;
  };
  return {
    path: `M${points.join("L")}`,
    last: `M${points.slice(-2).join("L")}`,
    bars: traded.slice(0, -1).map(bar).join(""),
    lastBar: bar(traded.at(-1)!, traded.length - 1),
    level: line.level === null ? null : y(line.level),
    dot: y(row.close),
  };
}

export function DayPicture({ row, level, dim = false }: { readonly row: PictureRow; readonly level: ScreenerLineLevel | null; readonly dim?: boolean }) {
  const line = useDayLineStore((s) => s.lines[dayLineKey(row.symbol, row.day, level)] ?? null);
  const shape = line === null ? null : dayShape(line, row);
  return (
    <span className="scr-picture" data-day-picture={shape === null ? undefined : ""} data-tone={direction(row.changeRate ?? 0)} data-dim={dim || undefined} aria-hidden="true">
      {shape !== null && (
        <>
          <svg viewBox="0 0 100 40" preserveAspectRatio="none">
            <path className="scr-picture-bars" d={shape.bars} />
            <path className="scr-picture-bar" d={shape.lastBar} />
            {shape.level !== null && <path className="scr-picture-level" d={`M0 ${shape.level}H100`} />}
            <path className="scr-picture-line" d={shape.path} />
            <path className="scr-picture-last" d={shape.last} />
          </svg>
          <i style={{ top: `${(shape.dot / 40) * 100}%` }} />
        </>
      )}
    </span>
  );
}
