import type { Bar } from "../../api/generated/Bar";
import { kstBucketStartSec, kstDay } from "../../lib/kst";

export function latestDayBars(bars: readonly Bar[]): readonly Bar[] {
  const last = bars.at(-1);
  if (last === undefined) return [];
  const day = kstDay(last.t);
  return bars.filter((bar) => kstDay(bar.t) === day && bar.v > 0);
}

export function groupBars(bars: readonly Bar[], minutes: number): readonly Bar[] {
  const grouped: Bar[] = [];
  for (const bar of bars) {
    const t = kstBucketStartSec(bar.t, minutes);
    const open = grouped.at(-1);
    if (open === undefined || open.t !== t) {
      grouped.push({ ...bar, t });
      continue;
    }
    grouped[grouped.length - 1] = {
      t,
      o: open.o,
      h: Math.max(open.h, bar.h),
      l: Math.min(open.l, bar.l),
      c: bar.c,
      v: open.v + bar.v,
    };
  }
  return grouped;
}

export function movingAverage(bars: readonly Bar[], length: number): readonly (number | null)[] {
  let sum = 0;
  return bars.map((bar, index) => {
    sum += bar.c;
    if (index >= length) sum -= bars[index - length]!.c;
    return index < length - 1 ? null : sum / length;
  });
}
