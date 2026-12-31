import { useEffect } from "react";
import { create } from "zustand";
import type { KstDate } from "../../api/generated/KstDate";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerLine } from "../../api/generated/ScreenerLine";
import type { ScreenerLineLevel } from "../../api/generated/ScreenerLineLevel";
import type { ScreenerLineRow } from "../../api/generated/ScreenerLineRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DAY_LINE_CHUNK, fetchDayLines } from "../../api/screener";

const HELD_MAX = 6_000;
const RETRY_MS = 30_000;
const GATHER_MS = 60;

type Lines = Readonly<Record<string, ScreenerLine | null>>;

export const useDayLineStore = create<{ readonly lines: Lines }>()(() => ({ lines: {} }));

const asked = new Map<string, number>();

export function resetDayLines(): void {
  asked.clear();
  useDayLineStore.setState({ lines: {} });
}

export const dayLineKey = (symbol: SymbolCode, day: KstDate, level: ScreenerLineLevel | null): string => `${symbol}@${day}@${level === null ? "" : `${level.field}${level.n}`}`;

export function levelOf(screen: Screen): ScreenerLineLevel | null {
  const found = screen.conditions.find((condition) => condition.kind === "new_high" && condition.period === "D" && condition.field !== "volume" && condition.field !== "traded_value");
  return found?.kind === "new_high" ? { field: found.field, n: found.n } : null;
}

async function ask(rows: readonly ScreenerLineRow[], level: ScreenerLineLevel | null): Promise<void> {
  const keys = rows.map((row) => dayLineKey(row.symbol, row.day, level));
  const now = Date.now();
  for (const key of keys) asked.set(key, now);
  try {
    const { lines } = await fetchDayLines({ rows: [...rows], level });
    const found = new Map(lines.map((line) => [dayLineKey(line.symbol, line.day, level), line]));
    const held = useDayLineStore.getState().lines;
    const kept = Object.keys(held).length > HELD_MAX ? {} : held;
    if (kept !== held) for (const key of Object.keys(held)) asked.delete(key);
    useDayLineStore.setState({ lines: { ...kept, ...Object.fromEntries(keys.map((key) => [key, found.get(key) ?? null])) } });
  } catch {
    return;
  }
}

function askMissing(rows: readonly ScreenerLineRow[], level: ScreenerLineLevel | null): void {
  const { lines } = useDayLineStore.getState();
  const now = Date.now();
  const missing = [...new Map(rows.map((row) => [dayLineKey(row.symbol, row.day, level), row])).entries()]
    .filter(([key]) => lines[key] === undefined && now - (asked.get(key) ?? -RETRY_MS) >= RETRY_MS)
    .map(([, row]) => row);
  for (let at = 0; at < missing.length; at += DAY_LINE_CHUNK) void ask(missing.slice(at, at + DAY_LINE_CHUNK), level);
}

export function useDayLines(rows: readonly ScreenerLineRow[], level: ScreenerLineLevel | null, enabled: boolean): void {
  const wanted = enabled ? rows.map((row) => `${row.symbol}@${row.day}`).join(" ") : "";
  const levelText = level === null ? "" : JSON.stringify(level);
  useEffect(() => {
    if (wanted === "") return;
    const timer = setTimeout(() => {
      const asking = wanted.split(" ").map((pair): ScreenerLineRow => ({ symbol: pair.slice(0, pair.indexOf("@")), day: pair.slice(pair.indexOf("@") + 1) }));
      askMissing(asking, levelText === "" ? null : (JSON.parse(levelText) as ScreenerLineLevel));
    }, GATHER_MS);
    return () => clearTimeout(timer);
  }, [wanted, levelText]);
}
