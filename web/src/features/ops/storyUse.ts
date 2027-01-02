import type { OpsCell } from "../../api/generated/contract/OpsCell";
import type { OpsStoryUse } from "../../api/generated/contract/OpsStoryUse";
import { formatCell, formatCount } from "./statusModel";

const DAY_FORMAT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" });

export interface StorySpending {
  readonly calls: number;
  readonly tokens: number;
  readonly costMicros: number;
}

export function storySpending(rows: readonly OpsStoryUse[]): StorySpending {
  return rows.reduce(
    (sum, row) => ({ calls: sum.calls + row.calls, tokens: sum.tokens + row.inputTokens + row.outputTokens, costMicros: sum.costMicros + row.costMicros }),
    { calls: 0, tokens: 0, costMicros: 0 },
  );
}

export function storyRowsToday(rows: readonly OpsStoryUse[], generatedAt: number): readonly OpsStoryUse[] {
  const today = DAY_FORMAT.format(generatedAt * 1000);
  return rows.filter((row) => row.date === today);
}

export const storyUsd = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;

export const modelName = (model: string): string => (/haiku/.test(model) ? "하이쿠" : /sonnet/.test(model) ? "소넷" : model);

export function storySpendingText(cell: OpsCell<OpsStoryUse[]>, pick: (rows: readonly OpsStoryUse[]) => readonly OpsStoryUse[] = (rows) => rows): string {
  return formatCell(cell, (rows) => {
    const { calls, tokens, costMicros } = storySpending(pick(rows));
    return `${storyUsd(costMicros)} · ${formatCount(tokens)}토큰 · ${formatCount(calls)}번`;
  });
}
