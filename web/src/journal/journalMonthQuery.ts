import { queryOptions } from "@tanstack/react-query";
import { rereadOnReturn } from "../api/rereadOnReturn";
import type { JournalMonth } from "../api/generated/contract/JournalMonth";

const JOURNAL_MONTH_STALE_MS = 30_000;

export interface LoadedJournalMonth {
  readonly month: string;
  readonly version: number;
  readonly body: JournalMonth;
}

export const journalMonthQuery = (month: string, fetcher?: typeof fetch) =>
  queryOptions({
    queryKey: ["journal", "month", month] as const,
    queryFn: async ({ client, queryKey }): Promise<LoadedJournalMonth> => {
      const { readJournalMonth } = await import("./journalDocuments");
      const read = await readJournalMonth(month, fetcher);
      const held = client.getQueryData<LoadedJournalMonth>(queryKey);
      return held !== undefined && held.version > read.version ? held : read;
    },
    staleTime: JOURNAL_MONTH_STALE_MS,
    refetchOnWindowFocus: rereadOnReturn,
  });
