import type { QueryClient } from "@tanstack/react-query";
import type { EntryContexts } from "../api/generated/EntryContexts";
import type { DocumentWrite } from "../api/generated/contract/DocumentWrite";
import type { JournalChartContext } from "../api/generated/contract/JournalChartContext";
import type { JournalEntry } from "../api/generated/contract/JournalEntry";
import type { JournalMonth } from "../api/generated/contract/JournalMonth";
import { ApiRequestError, responseError } from "../api/http";
import { withReadRetry } from "../api/retry";
import { useServerClock } from "../api/serverClock";
import { documentFetch } from "../session/documentFetch";
import { journalEntryToContext, monthsInRange } from "../session/documents";
import { reportSignedOut } from "../session/signedOut";
import { opaqueAccountRef } from "./opaqueAccount";

const JOURNAL_DOCUMENT_BASE = "/v1/documents/journal";

interface StoredJournalDocument {
  readonly id: string;
  readonly version: number;
  readonly body: unknown;
  readonly deleted: boolean;
}

export interface LoadedJournalMonth {
  readonly month: string;
  readonly version: number;
  readonly body: JournalMonth;
}

export interface JournalNoteDraft {
  readonly accountRef: string;
  readonly day: string;
  readonly orderNo: string;
  readonly code?: string;
  readonly memo: string;
  readonly tags: readonly string[];
  readonly chart?: JournalChartContext;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntry(raw: unknown): JournalEntry | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.accountRef !== "string" || typeof raw.day !== "string" || typeof raw.orderNo !== "string") return null;
  const memo = typeof raw.memo === "string" ? raw.memo : "";
  const tags = Array.isArray(raw.tags) ? raw.tags.filter((item): item is string => typeof item === "string") : [];
  const entry: JournalEntry = {
    accountRef: raw.accountRef,
    day: raw.day,
    orderNo: raw.orderNo,
    memo,
    tags,
  };
  if (typeof raw.code === "string" && raw.code !== "") entry.code = raw.code;
  if (isRecord(raw.chart)) {
    const chart: JournalChartContext = {
      indicators: Array.isArray(raw.chart.indicators)
        ? raw.chart.indicators.filter((item): item is string => typeof item === "string")
        : [],
    };
    if (typeof raw.chart.period === "string" && raw.chart.period !== "") chart.period = raw.chart.period;
    entry.chart = chart;
  }
  return entry;
}

function parseMonthBody(body: unknown): JournalMonth {
  if (!isRecord(body) || !Array.isArray(body.entries)) {
    return { revision: 0, entries: [] };
  }
  const revision = typeof body.revision === "number" && Number.isFinite(body.revision) ? body.revision : 0;
  const entries: JournalEntry[] = [];
  for (const item of body.entries) {
    const parsed = parseEntry(item);
    if (parsed !== null) entries.push(parsed);
  }
  return { revision, entries };
}

async function readErrorCode(res: Response): Promise<{ readonly code: string; readonly message: string; readonly retryAt: number | null }> {
  try {
    const body = (await res.json()) as { code?: unknown; message?: unknown; retryAt?: unknown };
    return {
      code: typeof body.code === "string" ? body.code : "",
      message: typeof body.message === "string" ? body.message : `HTTP ${res.status}`,
      retryAt: typeof body.retryAt === "number" && Number.isFinite(body.retryAt) ? body.retryAt : null,
    };
  } catch {
    return { code: "", message: `HTTP ${res.status}`, retryAt: null };
  }
}

export async function readJournalMonth(
  month: string,
  fetcher: typeof fetch = documentFetch,
  signal?: AbortSignal,
): Promise<LoadedJournalMonth> {
  let res: Response;
  try {
    res = await fetcher(`${JOURNAL_DOCUMENT_BASE}/${encodeURIComponent(month)}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
  }
  useServerClock.getState().observe(res.headers.get("Date"), performance.now());
  if (res.status === 401) {
    reportSignedOut();
    throw new ApiRequestError("signed_out", "로그인이 필요합니다");
  }
  if (res.status === 404) {
    return { month, version: 0, body: { revision: 0, entries: [] } };
  }
  if (!res.ok) {
    if (res.status === 429) throw await responseError(res);
    const err = await readErrorCode(res);
    throw new ApiRequestError("internal", err.message, { retryAt: err.retryAt });
  }
  const doc = (await res.json()) as StoredJournalDocument;
  if (doc.deleted) {
    return { month, version: doc.version, body: { revision: 0, entries: [] } };
  }
  return { month, version: doc.version, body: parseMonthBody(doc.body) };
}

const JOURNAL_MONTH_STALE_MS = 30_000;

export function journalMonthQueryKey(month: string): readonly ["journal", "month", string] {
  return ["journal", "month", month];
}

export function readJournalMonths(
  months: readonly string[],
  fetcher: typeof fetch = documentFetch,
  signal?: AbortSignal,
  queryClient?: QueryClient,
): Promise<readonly LoadedJournalMonth[]> {
  const unique = [...new Set(months)].sort();
  if (queryClient === undefined) {
    return Promise.all(unique.map((month) => withReadRetry((s) => readJournalMonth(month, fetcher, s), signal)));
  }
  return Promise.all(
    unique.map((month) =>
      queryClient.fetchQuery({
        queryKey: journalMonthQueryKey(month),
        queryFn: ({ signal: querySignal }) => readJournalMonth(month, fetcher, querySignal),
        staleTime: JOURNAL_MONTH_STALE_MS,
      }),
    ),
  );
}

function sanitizeEntry(entry: JournalEntry): JournalEntry {
  const clean: JournalEntry = {
    accountRef: entry.accountRef,
    day: entry.day,
    orderNo: entry.orderNo,
    memo: entry.memo,
    tags: [...entry.tags],
  };
  if (entry.code !== undefined && entry.code !== "") clean.code = entry.code;
  if (entry.chart !== undefined) {
    const chart: JournalChartContext = { indicators: [...(entry.chart.indicators ?? [])] };
    if (entry.chart.period !== undefined && entry.chart.period !== "") chart.period = entry.chart.period;
    clean.chart = chart;
  }
  return clean;
}

export function applyJournalDraft(current: JournalMonth, entry: JournalEntry, nowMs: number): JournalMonth {
  const existing = current.entries.find(
    (item) => item.accountRef === entry.accountRef && item.day === entry.day && item.orderNo === entry.orderNo,
  );
  const merged: JournalEntry =
    entry.chart !== undefined || existing?.chart === undefined ? entry : { ...entry, chart: existing.chart };
  const filtered = current.entries.filter(
    (item) => !(item.accountRef === entry.accountRef && item.day === entry.day && item.orderNo === entry.orderNo),
  );
  const empty = merged.memo.trim() === "" && merged.tags.length === 0 && merged.chart === undefined;
  const entries = empty ? filtered : [...filtered, sanitizeEntry(merged)];
  entries.sort((a, b) => a.day.localeCompare(b.day) || a.orderNo.localeCompare(b.orderNo) || a.accountRef.localeCompare(b.accountRef));
  return {
    revision: Math.max(nowMs, current.revision + 1),
    entries,
  };
}

const monthWriteQueues = new Map<string, Promise<void>>();

function enqueueMonthWrite<T>(month: string, run: () => Promise<T>): Promise<T> {
  const prev = monthWriteQueues.get(month) ?? Promise.resolve();
  const next = prev.then(run);
  const tracked = next
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      if (monthWriteQueues.get(month) === tracked) monthWriteQueues.delete(month);
    });
  monthWriteQueues.set(month, tracked);
  return next;
}

export async function saveJournalEntry(
  draft: JournalNoteDraft,
  fetcher: typeof fetch = documentFetch,
  now: () => number = () => Date.now(),
): Promise<LoadedJournalMonth> {
  const month = draft.day.slice(0, 7);
  const opaqueRef = await opaqueAccountRef(draft.accountRef);
  const entry: JournalEntry = {
    accountRef: opaqueRef,
    day: draft.day,
    orderNo: draft.orderNo,
    memo: draft.memo,
    tags: [...draft.tags],
    ...(draft.code !== undefined && draft.code !== "" ? { code: draft.code } : {}),
    ...(draft.chart !== undefined ? { chart: draft.chart } : {}),
  };

  return enqueueMonthWrite(month, async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const loaded = await readJournalMonth(month, fetcher);
      const nextBody = applyJournalDraft(loaded.body, entry, now());
      const payload: DocumentWrite = { readVersion: loaded.version, body: nextBody };
      const res = await fetcher(`${JOURNAL_DOCUMENT_BASE}/${encodeURIComponent(month)}`, {
        method: "PUT",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        reportSignedOut();
        throw new ApiRequestError("signed_out", "로그인이 필요합니다");
      }
      if (res.status === 409 && attempt === 0) continue;
      if (!res.ok) {
        const err = await readErrorCode(res);
        throw new ApiRequestError("internal", err.message);
      }
      const saved = (await res.json()) as StoredJournalDocument;
      return { month, version: saved.version, body: parseMonthBody(saved.body) };
    }
    throw new ApiRequestError("conflict", "일지 문서를 저장하는 동안 충돌이 발생했습니다");
  });
}

export async function fetchPublicEntryContexts(
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
  fetcher: typeof fetch = documentFetch,
  queryClient?: QueryClient,
): Promise<EntryContexts> {
  if (range === null) {
    return { accountRef: accountRef ?? "", from: "", to: "", items: [], pendingDays: 0 };
  }
  const [from, to] = range;
  const months = monthsInRange(from, to);
  if (months.length === 0) {
    return { accountRef: accountRef ?? "", from, to, items: [], pendingDays: 0 };
  }
  const opaqueRef = accountRef !== null && accountRef !== "" ? await opaqueAccountRef(accountRef) : null;
  const loaded = await readJournalMonths(months, fetcher, signal, queryClient);
  const items = [];
  for (const monthDoc of loaded) {
    for (const entry of monthDoc.body.entries) {
      if (entry.day < from || entry.day > to) continue;
      if (opaqueRef !== null && entry.accountRef !== opaqueRef && entry.accountRef !== accountRef) continue;
      items.push(journalEntryToContext(entry));
    }
  }
  items.sort((a, b) => a.day.localeCompare(b.day) || a.orderNo.localeCompare(b.orderNo));
  return { accountRef: accountRef ?? "", from, to, items, pendingDays: 0 };
}
