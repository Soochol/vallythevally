import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import { kstIsoDate } from "../../lib/kst";

const SESSION_OPEN_SECONDS = 9 * 3_600;
const SESSION_CLOSE_SECONDS = 15.5 * 3_600;

export interface Spark {
  path: string;
  baseY: number;
}

export function sparkOf(bars: readonly Bar[], day: KstDate | undefined, baseClose: number, width: number, height: number): Spark | null {
  const latest = bars.at(-1);
  if (latest === undefined) return null;
  const sessionDay = day ?? kstIsoDate(latest.t);
  const dayStart = Date.parse(`${sessionDay}T00:00:00+09:00`) / 1000;
  const [open, close] = [dayStart + SESSION_OPEN_SECONDS, dayStart + SESSION_CLOSE_SECONDS];
  const session = bars.filter((bar) => bar.t >= open && bar.t <= close).toSorted((a, b) => a.t - b.t);
  if (session.length === 0) return null;
  const values = [baseClose, ...session.map((bar) => bar.c)];
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const yOf = (value: number) => (high === low ? height / 2 : height - ((value - low) / (high - low)) * height);
  const xOf = (at: number) => ((at - open) / (close - open)) * width;
  const path = session.map((bar, index) => `${index === 0 ? "M" : "L"}${xOf(bar.t).toFixed(1)} ${yOf(bar.c).toFixed(1)}`).join(" ");
  return { path, baseY: yOf(baseClose) };
}
