import { formatKstClock, kstDateOf } from "../../lib/time";
import { TIP_IDS, type TipId } from "./tips";

export const HELP_PROGRESS_KEY = "vv.moment-help";
export const TIP_GAP_MS = 10 * 60_000;
export const TIPS_PER_DAY = 3;
export const TIMES_PER_TIP = 2;

export interface HelpProgress {
  readonly learned: readonly TipId[];
  readonly shown: Readonly<Partial<Record<TipId, number>>>;
  readonly day: string;
  readonly shownToday: number;
  readonly lastShownAt: number;
}

export const NO_PROGRESS: HelpProgress = { learned: [], shown: {}, day: "", shownToday: 0, lastShownAt: 0 };

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

export function parseProgress(raw: unknown): HelpProgress {
  if (typeof raw !== "object" || raw === null) return NO_PROGRESS;
  const { learned, shown, day, shownToday, lastShownAt } = raw as Record<string, unknown>;
  const counts = typeof shown === "object" && shown !== null ? (shown as Record<string, unknown>) : {};
  return {
    learned: Array.isArray(learned) ? TIP_IDS.filter((id) => learned.includes(id)) : [],
    shown: Object.fromEntries(TIP_IDS.flatMap((id) => (isCount(counts[id]) ? [[id, counts[id]]] : []))),
    day: typeof day === "string" ? day : "",
    shownToday: isCount(shownToday) ? shownToday : 0,
    lastShownAt: isCount(lastShownAt) ? lastShownAt : 0,
  };
}

export function readProgress(): HelpProgress {
  try {
    return parseProgress(JSON.parse(globalThis.localStorage?.getItem(HELP_PROGRESS_KEY) ?? "null"));
  } catch {
    return NO_PROGRESS;
  }
}

export function writeProgress(progress: HelpProgress): void {
  try {
    globalThis.localStorage?.setItem(HELP_PROGRESS_KEY, JSON.stringify(progress));
  } catch {
    return;
  }
}

export const resetProgress = (): void => writeProgress(NO_PROGRESS);

const dayOf = (now: number) => kstDateOf(Math.floor(now / 1000));

export function isOpeningRush(now: number): boolean {
  const minute = formatKstClock(Math.floor(now / 1000));
  return minute >= "08:50" && minute < "09:10";
}

export const isWorthTelling = (progress: HelpProgress, tip: TipId): boolean =>
  !progress.learned.includes(tip) && (progress.shown[tip] ?? 0) < TIMES_PER_TIP;

export function maySpeak(progress: HelpProgress, tip: TipId, now: number): boolean {
  if (!isWorthTelling(progress, tip) || isOpeningRush(now)) return false;
  if (progress.lastShownAt <= now && now - progress.lastShownAt < TIP_GAP_MS) return false;
  return progress.day !== dayOf(now) || progress.shownToday < TIPS_PER_DAY;
}

export function withShown(progress: HelpProgress, tip: TipId, now: number): HelpProgress {
  const day = dayOf(now);
  return {
    ...progress,
    shown: { ...progress.shown, [tip]: (progress.shown[tip] ?? 0) + 1 },
    day,
    shownToday: progress.day === day ? progress.shownToday + 1 : 1,
    lastShownAt: now,
  };
}

export const withLearned = (progress: HelpProgress, tip: TipId): HelpProgress =>
  progress.learned.includes(tip) ? progress : { ...progress, learned: [...progress.learned, tip] };
