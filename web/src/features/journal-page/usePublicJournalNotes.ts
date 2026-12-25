import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { JournalEntry } from "../../api/generated/contract/JournalEntry";
import type { JournalNoteDraft } from "../../journal/journalDocuments";
import { monthsInRange } from "../../session/documents";
import type { JournalNote, JournalTrade } from "./journalTypes";

const MEMO_DEBOUNCE_MS = 150;

export interface NoteSaveState {
  readonly tradeId: string;
  readonly status: "idle" | "saving" | "saved" | "error";
  readonly error: string | null;
}

interface PendingSave {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly tradeId: string;
  readonly seq: number;
  readonly previousNote: JournalNote | undefined;
  readonly draft: JournalNoteDraft;
}

interface ResolvedAccount {
  readonly raw: string;
  readonly opaque: string;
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

function hasNoteContent(entry: JournalEntry): boolean {
  return entry.memo.trim() !== "" || entry.tags.length > 0;
}

function findTradeEntry(trade: JournalTrade, remoteByOrder: ReadonlyMap<string, JournalEntry>): JournalEntry | undefined {
  const entries = trade.buys.flatMap((buy) => remoteByOrder.get(entryKey(buy.day, buy.orderNo)) ?? []);
  return entries.find(hasNoteContent) ?? entries[0];
}

function noteMonths(range: readonly [string, string], trades: readonly JournalTrade[]): readonly string[] {
  const [from, to] = range;
  const buyMonths = trades
    .filter((trade) => trade.exitDay >= from && trade.exitDay <= to)
    .flatMap((trade) => trade.buys.map((buy) => buy.day.slice(0, 7)));
  return [...new Set([...monthsInRange(from, to), ...buyMonths])].sort();
}

export function usePublicJournalNotes(
  enabled: boolean,
  accountRef: string | null,
  range: readonly [string, string],
  trades: readonly JournalTrade[],
) {
  const queryClient = useQueryClient();
  const [resolvedAccount, setResolvedAccount] = useState<ResolvedAccount | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, JournalNote>>({});
  const [saveState, setSaveState] = useState<NoteSaveState>({ tradeId: "", status: "idle", error: null });
  const pendingRef = useRef<Map<string, PendingSave>>(new Map());
  const seqRef = useRef<Map<string, number>>(new Map());
  const accountRefRef = useRef<string | null>(accountRef);
  accountRefRef.current = accountRef;

  useEffect(() => {
    setResolvedAccount(null);
    if (!enabled || accountRef === null || accountRef === "") return;
    let active = true;
    void import("../../journal/opaqueAccount")
      .then(({ opaqueAccountRef }) => opaqueAccountRef(accountRef))
      .then(
        (opaque) => {
          if (active) setResolvedAccount({ raw: accountRef, opaque });
        },
        (error: unknown) => {
          if (active) {
            setSaveState({
              tradeId: "",
              status: "error",
              error: error instanceof Error && error.message !== "" ? error.message : "계좌 식별자를 계산하지 못했습니다",
            });
          }
        },
      );
    return () => {
      active = false;
    };
  }, [enabled, accountRef]);

  useEffect(() => {
    setOptimistic({});
    setSaveState({ tradeId: "", status: "idle", error: null });
    seqRef.current.clear();
  }, [accountRef]);

  const months = useMemo(() => (enabled ? noteMonths(range, trades) : []), [enabled, range, trades]);
  const accountMatches = resolvedAccount !== null && resolvedAccount.raw === accountRef;
  const queryKey = useMemo(() => ["journal", "documents", accountRef ?? "", ...months] as const, [accountRef, months]);

  const monthsQuery = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const { readJournalMonths } = await import("../../journal/journalDocuments");
      return readJournalMonths(months, undefined, signal, queryClient);
    },
    enabled: enabled && accountRef !== null && accountMatches && months.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  });

  const remoteByOrder = useMemo(() => {
    const map = new Map<string, JournalEntry>();
    if (!accountMatches || monthsQuery.data === undefined) return map;
    for (const monthDoc of monthsQuery.data) {
      for (const entry of monthDoc.body.entries) {
        if (entry.accountRef !== resolvedAccount.opaque && entry.accountRef !== accountRef) continue;
        map.set(entryKey(entry.day, entry.orderNo), entry);
      }
    }
    return map;
  }, [accountMatches, monthsQuery.data, resolvedAccount, accountRef]);

  const notes = useMemo<Record<string, JournalNote>>(() => {
    const out: Record<string, JournalNote> = {};
    for (const trade of trades) {
      const remote = findTradeEntry(trade, remoteByOrder);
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
    (tradeId: string, seq: number, previousNote: JournalNote | undefined, draft: JournalNoteDraft) => {
      setSaveState({ tradeId, status: "saving", error: null });
      void import("../../journal/journalDocuments")
        .then(async ({ journalMonthQueryKey, saveJournalEntry }) => {
          const saved = await saveJournalEntry(draft);
          queryClient.setQueryData(journalMonthQueryKey(saved.month), saved);
          return saved;
        })
        .then(
          () => {
            void queryClient.invalidateQueries({ queryKey: ["journal", "documents", draft.accountRef] });
            if (accountRefRef.current !== draft.accountRef || seqRef.current.get(tradeId) !== seq) return;
            setOptimistic((prev) => {
              if (!Object.hasOwn(prev, tradeId)) return prev;
              const next = { ...prev };
              delete next[tradeId];
              return next;
            });
            setSaveState({ tradeId, status: "saved", error: null });
          },
          (error: unknown) => {
            if (accountRefRef.current !== draft.accountRef || seqRef.current.get(tradeId) !== seq) return;
            setOptimistic((prev) => {
              const next = { ...prev };
              if (previousNote !== undefined) next[tradeId] = previousNote;
              else delete next[tradeId];
              return next;
            });
            const message = error instanceof Error && error.message !== "" ? error.message : "메모를 저장하지 못했습니다";
            setSaveState({ tradeId, status: "error", error: message });
          },
        );
    },
    [queryClient],
  );

  const flushPending = useCallback(() => {
    for (const [key, pending] of pendingRef.current.entries()) {
      clearTimeout(pending.timer);
      pendingRef.current.delete(key);
      commitDraft(pending.tradeId, pending.seq, pending.previousNote, pending.draft);
    }
  }, [commitDraft]);

  useEffect(() => flushPending, [flushPending]);

  const scheduleDraft = useCallback(
    (trade: JournalTrade, note: JournalNote, previousNote: JournalNote | undefined, immediate: boolean) => {
      if (accountRef === null || accountRef === "") return;
      const ref = findTradeEntry(trade, remoteByOrder) ?? tradeEntryRef(trade);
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
      const baseline = prev !== undefined ? prev.previousNote : previousNote;
      if (prev !== undefined) {
        clearTimeout(prev.timer);
        pendingRef.current.delete(key);
      }
      const seq = (seqRef.current.get(trade.id) ?? 0) + 1;
      seqRef.current.set(trade.id, seq);
      if (immediate) {
        commitDraft(trade.id, seq, baseline, draft);
        return;
      }
      setSaveState({ tradeId: trade.id, status: "saving", error: null });
      const timer = setTimeout(() => {
        pendingRef.current.delete(key);
        commitDraft(trade.id, seq, baseline, draft);
      }, MEMO_DEBOUNCE_MS);
      pendingRef.current.set(key, { timer, tradeId: trade.id, seq, previousNote: baseline, draft });
    },
    [accountRef, commitDraft, remoteByOrder],
  );

  const saveMemo = useCallback(
    (trade: JournalTrade, memo: string, fallbackTags: readonly string[]) => {
      const current = notes[trade.id];
      const nextNote: JournalNote = { memo, tags: current?.tags ?? fallbackTags };
      setOptimistic((prev) => ({ ...prev, [trade.id]: nextNote }));
      scheduleDraft(trade, nextNote, optimistic[trade.id], false);
    },
    [notes, optimistic, scheduleDraft],
  );

  const toggleTradeTag = useCallback(
    (trade: JournalTrade, tag: string, fallbackMemo: string, fallbackTags: readonly string[]) => {
      const current = notes[trade.id];
      const tags = new Set(current?.tags ?? fallbackTags);
      if (tags.has(tag)) tags.delete(tag);
      else tags.add(tag);
      const nextNote: JournalNote = { memo: current?.memo ?? fallbackMemo, tags: [...tags] };
      setOptimistic((prev) => ({ ...prev, [trade.id]: nextNote }));
      scheduleDraft(trade, nextNote, optimistic[trade.id], true);
    },
    [notes, optimistic, scheduleDraft],
  );

  return { notes, saveState, saveMemo, toggleTradeTag, flushPending };
}
