import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import { kstIsoDate } from "../../lib/kst";

const SESSION_OPEN_SECONDS = 9 * 3_600;
const SESSION_CLOSE_SECONDS = 15.5 * 3_600;

export interface Spark {
  path: string;
  baseY: number;
}

export function seriesSparkOf(
  points: readonly { at: number; value: number }[],
  open: number,
  close: number,
  baseValue: number,
  width: number,
  height: number,
  maxGapSec?: number,
): Spark | null {
  const session = points.filter((point) => point.at >= open && point.at <= close).toSorted((a, b) => a.at - b.at);
  if (session.length === 0) return null;
  const values = [baseValue, ...session.map((point) => point.value)];
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const yOf = (value: number) => (high === low ? height / 2 : height - ((value - low) / (high - low)) * height);
  const xOf = (at: number) => ((at - open) / (close - open)) * width;
  const path = session
    .map((point, index) => {
      const prev = index > 0 ? session[index - 1] : undefined;
      const command = prev === undefined || (maxGapSec !== undefined && point.at - prev.at > maxGapSec) ? "M" : "L";
      return `${command}${xOf(point.at).toFixed(1)} ${yOf(point.value).toFixed(1)}`;
    })
    .join(" ");
  return { path, baseY: yOf(baseValue) };
}

export function sparkOf(bars: readonly Bar[], day: KstDate | undefined, baseClose: number, width: number, height: number): Spark | null {
  const latest = bars.at(-1);
  if (latest === undefined) return null;
  const sessionDay = day ?? kstIsoDate(latest.t);
  const dayStart = Date.parse(`${sessionDay}T00:00:00+09:00`) / 1000;
  return seriesSparkOf(
    bars.map((bar) => ({ at: bar.t, value: bar.c })),
    dayStart + SESSION_OPEN_SECONDS,
    dayStart + SESSION_CLOSE_SECONDS,
    baseClose,
    width,
    height,
  );
}
