import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import type { ChatMessageItem } from "../../api/community";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { getJson } from "../../api/http";
import { useSymbolInfos } from "../../api/queries";
import { fetchQuotes } from "../../api/userData";
import { liveQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { useVenue } from "../../stores/ui";
import { useWatchQuotes } from "../../stores/watchQuote";
import { quoteRateTone, type QuoteRateTone } from "../board/useBoardSymbolQuotes";
import { useWindowVisible } from "../workspace/windowVisibility";
import { type ChatSegment, parseSymbolMentions } from "./SymbolChip";

export interface ResolvedChatSymbol {
  readonly info: SymbolInfo;
  readonly changeRate: number | null;
  readonly tone: QuoteRateTone;
  readonly expected: boolean;
}

export interface ChatMentionTokens {
  readonly codeTokens: readonly string[];
  readonly nameTokens: readonly { readonly key: string; readonly query: string }[];
}

export function chatMentionKey(segment: Extract<ChatSegment, { kind: "symbol" }>): string {
  return segment.isCode
    ? `code:${segment.token.toUpperCase()}`
    : `name:${segment.token.toLowerCase()}`;
}

export function collectUniqueChatMentions(
  messages: readonly Pick<ChatMessageItem, "body">[],
): ChatMentionTokens {
  const seenCodes = new Set<string>();
  const codeTokens: string[] = [];
  const seenNames = new Set<string>();
  const nameTokens: { readonly key: string; readonly query: string }[] = [];

  for (const msg of messages) {
    for (const segment of parseSymbolMentions(msg.body)) {
      if (segment.kind !== "symbol") continue;
      if (segment.isCode) {
        const upper = segment.token.toUpperCase();
        if (!seenCodes.has(upper)) {
          seenCodes.add(upper);
          codeTokens.push(upper);
        }
      } else {
        const lower = segment.token.toLowerCase();
        if (!seenNames.has(lower)) {
          seenNames.add(lower);
          nameTokens.push({ key: lower, query: segment.token });
        }
      }
    }
  }

  return { codeTokens, nameTokens };
}

export function findExactSymbolByName(
  rows: readonly SymbolInfo[],
  name: string,
): SymbolInfo | null {
  const target = name.toLowerCase();
  return rows.find((row) => row.name.toLowerCase() === target) ?? null;
}

export function useChatSymbolQuotes(
  messages: readonly Pick<ChatMessageItem, "body">[],
): ReadonlyMap<string, ResolvedChatSymbol> {
  const venue = useVenue();
  const visible = useWindowVisible();
  const { codeTokens, nameTokens } = useMemo(
    () => collectUniqueChatMentions(messages),
    [messages],
  );

  const codeInfos = useSymbolInfos(codeTokens, { enabled: codeTokens.length > 0 });

  const nameInfoByKey = useQueries({
    queries: nameTokens.map(({ key, query }) => ({
      queryKey: ["chat-symbol-name", key] as const,
      queryFn: async ({ signal }: { signal: AbortSignal }): Promise<SymbolInfo | null> => {
        const rows = await getJson<SymbolInfo[]>(
          `/api/symbols?q=${encodeURIComponent(query)}`,
          signal,
        );
        return findExactSymbolByName(rows, query);
      },
      staleTime: Infinity,
    })),
    combine: (results) => {
      const record: Record<string, SymbolInfo | null> = {};
      nameTokens.forEach((entry, index) => {
        record[entry.key] = results[index]?.data ?? null;
      });
      return record;
    },
  });

  const resolvedInfoByKey = useMemo(() => {
    const map = new Map<string, SymbolInfo>();
    for (const info of codeInfos) {
      map.set(`code:${info.code.toUpperCase()}`, info);
    }
    for (const [key, info] of Object.entries(nameInfoByKey)) {
      if (info) {
        map.set(`name:${key}`, info);
      }
    }
    return map;
  }, [codeInfos, nameInfoByKey]);

  const resolvedCodes = useMemo(() => {
    const unique = new Set<string>();
    for (const info of resolvedInfoByKey.values()) {
      unique.add(info.code);
    }
    return [...unique].sort();
  }, [resolvedInfoByKey]);

  const codesKey = resolvedCodes.join(",");

  const quotesQuery = useQuery({
    queryKey: ["chat-symbol-quotes", codesKey, venue] as const,
    queryFn: ({ signal }) => fetchQuotes(resolvedCodes, venue, signal),
    enabled: resolvedCodes.length > 0,
    staleTime: 30_000,
  });

  const watchQuotes = useWatchQuotes(resolvedCodes);
  useEffect(() => (visible && codesKey !== "" ? quoteBook.lease(codesKey.split(","), { tier: "heatmap" }) : undefined), [visible, codesKey]);

  return useMemo(() => {
    const fetchedByCode = new Map(
      (quotesQuery.data ?? []).map((item) => [item.symbol, item]),
    );
    const result = new Map<string, ResolvedChatSymbol>();
    for (const [mentionKey, info] of resolvedInfoByKey.entries()) {
      const bookEntry = watchQuotes.get(info.code);
      const quote =
        (bookEntry ? liveQuoteOf(bookEntry) : null) ??
        fetchedByCode.get(info.code) ??
        bookEntry?.quote ??
        null;
      const changeRate = quote?.changeRate ?? null;
      result.set(mentionKey, {
        info,
        changeRate,
        tone: quoteRateTone(changeRate),
        expected: quote?.source === "expected",
      });
    }
    return result;
  }, [quotesQuery.data, resolvedInfoByKey, watchQuotes]);
}
