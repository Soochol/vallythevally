import type { Bar } from "../../api/generated/Bar";
import { formatUtcMsToDay } from "./journalEngine";
import type { JournalBar } from "./journalTypes";

const KST_OFFSET_MS = 9 * 3600_000;

export function toJournalBars(bars: readonly Bar[]): readonly JournalBar[] {
  return bars.map((b) => {
    const kstMs = b.t * 1000 + KST_OFFSET_MS;
    const dt = new Date(kstMs);
    const day = formatUtcMsToDay(kstMs);
    const minutes = dt.getUTCHours() * 60 + dt.getUTCMinutes();
    return { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, day, minutes };
  });
}
