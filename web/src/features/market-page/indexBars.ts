import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";
import { kstDay, kstDayStartOf } from "../../lib/kst";

const SESSION_OPEN_SECONDS = 9 * 3_600;
const SESSION_CLOSE_SECONDS = 15.5 * 3_600;
const PLOT_TOP = 4;
const PLOT_HEIGHT = 92;

export const barsOf = (page: BarsPage | undefined): readonly Bar[] => (page === undefined ? [] : page.current === null ? page.bars : [...page.bars, page.current]);

export interface IndexSpark {
  readonly points: string;
  readonly baseY: number;
}

const rounded = (value: number): number => Math.round(value * 100) / 100;

export function indexSparkOf(bars: readonly Bar[], previousClose: number): IndexSpark | null {
  const last = bars.at(-1);
  if (last === undefined) return null;
  const dayStart = kstDayStartOf(kstDay(last.t));
  const [from, to] = [dayStart + SESSION_OPEN_SECONDS, dayStart + SESSION_CLOSE_SECONDS];
  const session = bars.filter((bar) => bar.t >= from && bar.t <= to);
  if (session.length < 2) return null;
  const closes = session.map((bar) => bar.c);
  const low = Math.min(previousClose, ...closes);
  const high = Math.max(previousClose, ...closes);
  const span = high - low || 1;
  const y = (value: number) => rounded(PLOT_TOP + ((high - value) / span) * PLOT_HEIGHT);
  const x = (t: number) => rounded(((t - from) / (to - from)) * 100);
  return { points: session.map((bar) => `${x(bar.t)},${y(bar.c)}`).join(" "), baseY: y(previousClose) };
}
