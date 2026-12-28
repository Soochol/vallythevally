import { DEFAULT_SOURCE } from "./defaultSource";
import { parseOrigin, type StrategyDoc } from "./fromScreen/origin";

const DRAFT_KEY = "vally.backtest.draft";
const ORIGIN_KEY = "vally.backtest.draft.origin";

function readOrigin(source: string): StrategyDoc {
  try {
    const stored = JSON.parse(localStorage.getItem(ORIGIN_KEY) ?? "null") as { source?: unknown; origin?: unknown } | null;
    const origin = stored?.source === source ? parseOrigin(stored.origin) : undefined;
    return origin ? { source, origin } : { source };
  } catch {
    return { source };
  }
}

export function readDraft(): StrategyDoc {
  try {
    const source = localStorage.getItem(DRAFT_KEY);
    return source === null ? { source: DEFAULT_SOURCE } : readOrigin(source);
  } catch {
    return { source: DEFAULT_SOURCE };
  }
}

export function writeDraft({ source, origin }: StrategyDoc) {
  try {
    if (origin === undefined) localStorage.removeItem(ORIGIN_KEY);
    else localStorage.setItem(ORIGIN_KEY, JSON.stringify({ source, origin }));
    localStorage.setItem(DRAFT_KEY, source);
  } catch {
    return;
  }
}
