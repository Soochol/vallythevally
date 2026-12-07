import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { JournalEntry } from "../../api/generated/contract/JournalEntry";
import type { JournalNoteDraft } from "../../journal/journalDocuments";
import { monthsInRange } from "../../public-mode/documents";
import type { JournalNote, JournalTrade } from "./journalTypes";

const MEMO_DEBOUNCE_MS = 150;

interface PendingSave {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly draft: JournalNoteDraft;
}

function entryKey(day: string, orderNo: string): string {
  return `${day}\u001f${orderNo}`;
}

export function tradeEntryRef(trade: JournalTrade): { readonly day: string; readonly orderNo: string } {
  const firstBuy = trade.buys[0];
  return {
    day: firstBuy?.day ?? trade.entryDay,
    orderNo: firstBuy?.orderNo ?? trade.id,
  };
}

export function usePublicJournalNotes(
  enabled: boolean,
  accountRef: string | null,
  range: readonly [string, string],
  trades: readonly JournalTrade[],
) {
  const queryClient = useQueryClient();
  const [opaqueRef, setOpaqueRef] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, JournalNote>>({});
  const pendingRef = useRef<Map<string, PendingSave>>(new Map());

  useEffect(() => {
    if (!enabled || accountRef === null || accountRef === "") {
      setOpaqueRef(null);
      return;
    }
    let active = true;
    void import("../../journal/opaqueAccount")
      .then(({ opaqueAccountRef }) => opaqueAccountRef(accountRef))
      .then((resolved) => {
        if (active) setOpaqueRef(resolved);
      });
    return () => {
      active = false;
    };
  }, [enabled, accountRef]);

  useEffect(() => {
    setOptimistic({});
  }, [accountRef]);

  const months = useMemo(() => (enabled ? monthsInRange(range[0], range[1]) : []), [enabled, range]);
  const queryKey = useMemo(() => ["journal", "documents", accountRef ?? "", ...months] as const, [accountRef, months]);

  const monthsQuery = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const { readJournalMonths } = await import("../../journal/journalDocuments");
      return readJournalMonths(months, fetch, signal);
    },
    enabled: enabled && accountRef !== null && months.length > 0,
    staleTime: 30_000,
    retry: false,
  });

  const remoteByOrder = useMemo(() => {
    const map = new Map<string, JournalEntry>();
    if (monthsQuery.data === undefined) return map;
    for (const monthDoc of monthsQuery.data) {
      for (const entry of monthDoc.body.entries) {
        if (opaqueRef !== null && entry.accountRef !== opaqueRef && entry.accountRef !== accountRef) continue;
        map.set(entryKey(entry.day, entry.orderNo), entry);
      }
    }
    return map;
  }, [monthsQuery.data, opaqueRef, accountRef]);

  const notes = useMemo<Record<string, JournalNote>>(() => {
    const out: Record<string, JournalNote> = {};
    for (const trade of trades) {
      const ref = tradeEntryRef(trade);
      const remote = remoteByOrder.get(entryKey(ref.day, ref.orderNo));
      if (remote !== undefined) {
        out[trade.id] = { memo: remote.memo, tags: remote.tags };
      }
    }
    for (const [id, note] of Object.entries(optimistic)) {
      out[id] = note;
    }
    return out;
  }, [trades, remoteByOrder, optimistic]);

  const commitDraft = useCallback(
    (draft: JournalNoteDraft) => {
      void import("../../journal/journalDocuments")
        .then(({ saveJournalEntry }) => saveJournalEntry(draft))
        .then(
          () => {
            void queryClient.invalidateQueries({ queryKey: ["journal", "documents", draft.accountRef] });
          },
          () => undefined,
        );
    },
    [queryClient],
  );

  const flushPending = useCallback(() => {
    for (const [key, pending] of pendingRef.current.entries()) {
      clearTimeout(pending.timer);
      pendingRef.current.delete(key);
      commitDraft(pending.draft);
    }
  }, [commitDraft]);

  useEffect(() => flushPending, [flushPending]);

  const scheduleDraft = useCallback(
    (trade: JournalTrade, note: JournalNote, immediate: boolean) => {
      if (accountRef === null || accountRef === "") return;
      const ref = tradeEntryRef(trade);
      const draft: JournalNoteDraft = {
        accountRef,
        day: ref.day,
        orderNo: ref.orderNo,
        code: trade.code,
        memo: note.memo,
        tags: note.tags,
      };
      const key = entryKey(ref.day, ref.orderNo);
      const prev = pendingRef.current.get(key);
      if (prev !== undefined) {
        clearTimeout(prev.timer);
        pendingRef.current.delete(key);
      }
      if (immediate) {
        commitDraft(draft);
        return;
      }
      const timer = setTimeout(() => {
        pendingRef.current.delete(key);
        commitDraft(draft);
      }, MEMO_DEBOUNCE_MS);
      pendingRef.current.set(key, { timer, draft });
    },
    [accountRef, commitDraft],
  );

  const saveMemo = useCallback(
    (trade: JournalTrade, memo: string, fallbackTags: readonly string[]) => {
      const current = notes[trade.id];
      const nextNote: JournalNote = { memo, tags: current?.tags ?? fallbackTags };
      setOptimistic((prev) => ({ ...prev, [trade.id]: nextNote }));
      scheduleDraft(trade, nextNote, false);
    },
    [notes, scheduleDraft],
  );

  const toggleTradeTag = useCallback(
    (trade: JournalTrade, tag: string, fallbackMemo: string, fallbackTags: readonly string[]) => {
      const current = notes[trade.id];
      const tags = new Set(current?.tags ?? fallbackTags);
      if (tags.has(tag)) tags.delete(tag);
      else tags.add(tag);
      const nextNote: JournalNote = { memo: current?.memo ?? fallbackMemo, tags: [...tags] };
      setOptimistic((prev) => ({ ...prev, [trade.id]: nextNote }));
      scheduleDraft(trade, nextNote, true);
    },
    [notes, scheduleDraft],
  );

  return { notes, saveMemo, toggleTradeTag, flushPending };
}
