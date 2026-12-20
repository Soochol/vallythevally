import { getJson } from "./http";
import type { KstDate } from "./generated/KstDate";
import type { NewsArticle } from "./generated/NewsArticle";
import type { NewsItem } from "./generated/NewsItem";
import type { NewsPage } from "./generated/NewsPage";

export type NewsResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly cancelled: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNullableString = (value: unknown): value is string | null => value === null || typeof value === "string";

function parseNewsItem(raw: unknown): NewsItem | null {
  if (!isRecord(raw)) return null;
  const { id, date, time, seq, pressCode, categoryCode, pressName, title, symbols, symbolName } = raw;
  if (
    typeof id !== "string" ||
    typeof date !== "string" ||
    typeof time !== "string" ||
    typeof seq !== "string" ||
    typeof pressCode !== "string" ||
    typeof categoryCode !== "string" ||
    typeof pressName !== "string" ||
    typeof title !== "string" ||
    !Array.isArray(symbols) ||
    !symbols.every((symbol): symbol is string => typeof symbol === "string") ||
    !isNullableString(symbolName)
  ) {
    return null;
  }
  return { id, date, time, seq, pressCode, categoryCode, pressName, title, symbols, symbolName };
}

function parseNewsPage(raw: unknown): NewsPage | null {
  if (!isRecord(raw) || !Array.isArray(raw.items) || !isNullableString(raw.nextCursor)) return null;
  const items: NewsItem[] = [];
  for (const entry of raw.items) {
    const parsed = parseNewsItem(entry);
    if (parsed === null) return null;
    items.push(parsed);
  }
  return { items, nextCursor: raw.nextCursor };
}

function parseNewsArticle(raw: unknown): NewsArticle | null {
  if (!isRecord(raw)) return null;
  const { id, pressName, title, bodyHtml } = raw;
  if (typeof id !== "string" || !isNullableString(pressName) || !isNullableString(title) || typeof bodyHtml !== "string") {
    return null;
  }
  return { id, pressName, title, bodyHtml };
}

export function newsListPath(params: {
  readonly date: KstDate;
  readonly symbol: string | null;
  readonly cursor: string | null;
}): string {
  const query = new URLSearchParams({ date: params.date });
  if (params.symbol !== null) query.set("symbol", params.symbol);
  if (params.cursor !== null) query.set("cursor", params.cursor);
  return `/api/news?${query.toString()}`;
}

export function newsArticlePath(params: {
  readonly date: KstDate;
  readonly seq: string;
  readonly pressCode: string;
  readonly categoryCode: string;
}): string {
  const query = new URLSearchParams({
    date: params.date,
    seq: params.seq,
    pressCode: params.pressCode,
    categoryCode: params.categoryCode,
  });
  return `/api/news/article?${query.toString()}`;
}

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === "AbortError";
}

async function fetchNews<T>(
  path: string,
  parse: (raw: unknown) => T | null,
  signal?: AbortSignal,
): Promise<NewsResult<T>> {
  if (signal?.aborted) return { ok: false, cancelled: true };
  let raw: unknown;
  try {
    raw = await getJson<unknown>(path, signal);
  } catch (error) {
    return { ok: false, cancelled: Boolean(signal?.aborted || isAbortError(error)) };
  }
  const data = parse(raw);
  if (data === null) return { ok: false, cancelled: false };
  return { ok: true, data };
}

export function fetchNewsList(
  params: { readonly date: KstDate; readonly symbol: string | null; readonly cursor: string | null },
  signal?: AbortSignal,
): Promise<NewsResult<NewsPage>> {
  return fetchNews(newsListPath(params), parseNewsPage, signal);
}

export function fetchNewsArticle(
  params: { readonly date: KstDate; readonly seq: string; readonly pressCode: string; readonly categoryCode: string },
  signal?: AbortSignal,
): Promise<NewsResult<NewsArticle>> {
  return fetchNews(newsArticlePath(params), parseNewsArticle, signal);
}
