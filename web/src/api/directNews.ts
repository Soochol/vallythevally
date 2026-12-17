import type { EngineMarketQuery, EngineMarketQueryError, EngineMarketQueryOutcome } from "./directMarketRoute";
import type { KstDate } from "./generated/KstDate";
import type { NewsArticle } from "./generated/NewsArticle";
import type { NewsItem } from "./generated/NewsItem";
import type { NewsPage } from "./generated/NewsPage";

export type DirectMarketCaller = (query: EngineMarketQuery, signal?: AbortSignal) => Promise<EngineMarketQueryOutcome>;

export type NewsErrorReason =
  | "not_connected"
  | "rate_limited"
  | "broker_unavailable"
  | "invalid_request"
  | "cancelled";

export type NewsResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly reason: NewsErrorReason };

let activeCaller: DirectMarketCaller | null = null;

export function installDirectMarketCaller(caller: DirectMarketCaller | null): void {
  activeCaller = caller;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNullableString = (value: unknown): value is string | null => value === null || typeof value === "string";

function mapQueryError(reason: EngineMarketQueryError): NewsErrorReason {
  switch (reason) {
    case "not_connected":
    case "rate_limited":
    case "broker_unavailable":
    case "invalid_request":
    case "cancelled":
      return reason;
    case "beyond_direct_range":
    case "unknown_symbol":
      return "invalid_request";
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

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

async function callDirect<T>(
  query: EngineMarketQuery,
  parse: (raw: unknown) => T | null,
  signal?: AbortSignal,
): Promise<NewsResult<T>> {
  if (signal?.aborted) return { ok: false, reason: "cancelled" };
  const caller = activeCaller;
  if (caller === null) return { ok: false, reason: "not_connected" };
  let outcome: EngineMarketQueryOutcome;
  try {
    outcome = await caller(query, signal);
  } catch {
    return { ok: false, reason: signal?.aborted ? "cancelled" : "broker_unavailable" };
  }
  if (outcome.status === "err") return { ok: false, reason: mapQueryError(outcome.reason) };
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(outcome.json);
  } catch {
    return { ok: false, reason: "broker_unavailable" };
  }
  const data = parse(parsedJson);
  if (data === null) return { ok: false, reason: "broker_unavailable" };
  return { ok: true, data };
}

export function fetchNewsList(
  params: { readonly date: KstDate; readonly symbol: string | null; readonly cursor: string | null },
  signal?: AbortSignal,
): Promise<NewsResult<NewsPage>> {
  return callDirect(
    { type: "news_list", date: params.date, symbol: params.symbol, cursor: params.cursor },
    parseNewsPage,
    signal,
  );
}

export function fetchNewsArticle(
  params: { readonly date: KstDate; readonly seq: string; readonly pressCode: string; readonly categoryCode: string },
  signal?: AbortSignal,
): Promise<NewsResult<NewsArticle>> {
  return callDirect(
    {
      type: "news_article",
      date: params.date,
      seq: params.seq,
      pressCode: params.pressCode,
      categoryCode: params.categoryCode,
    },
    parseNewsArticle,
    signal,
  );
}
