import { useCallback, useEffect, useRef, useState } from "react";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import type { StrategySummary } from "../../../api/generated/StrategySummary";
import { ApiRequestError } from "../../../api/http";
import { withReadRetry } from "../../../api/retry";
import { deleteStrategy, fetchStrategies, fetchStrategy, saveStrategy } from "../../../api/strategies";
import { copyName, nameOf, newId, nextRevision, readOpened, runOf, writeOpened, type Opened } from "../drawer";
import { object } from "../../../lib/josa";

export type SaveState = "new" | "saved" | "changed";

export interface StrategyNote {
  tone: "ok" | "error";
  text: string;
}

export interface FetchedStrategy {
  name: string;
  source: string;
}

const reasonOf = (error: unknown, fallback: string) => (error instanceof ApiRequestError ? error.message : fallback);

export function useStrategies(source: string, result: BacktestResult | null, onOpen: (source: string) => void, listed: boolean) {
  const [opened, setOpened] = useState<Opened | null>(readOpened);
  const [list, setList] = useState<StrategySummary[] | null>(null);
  const [listFailure, setListFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<StrategyNote | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const reads = useRef<AbortController | null>(null);
  const signalOfReads = useCallback(() => {
    reads.current ??= new AbortController();
    return reads.current.signal;
  }, []);
  useEffect(
    () => () => {
      reads.current?.abort();
      reads.current = null;
    },
    [],
  );
  const remember = (next: Opened | null) => {
    setOpened(next);
    writeOpened(next);
  };
  const refresh = useCallback(
    (quiet = false) => {
      const signal = signalOfReads();
      setListFailure(null);
      return withReadRetry((s) => fetchStrategies(s), signal)
        .then((items) => {
          if (!signal.aborted) setList(items);
        })
        .catch((error: unknown) => {
          if (signal.aborted) return;
          const text = reasonOf(error, "저장한 전략을 읽지 못했습니다");
          setListFailure(text);
          if (!quiet) setNote({ tone: "error", text });
        });
    },
    [signalOfReads],
  );
  useEffect(() => {
    if (listed) void refresh(true);
  }, [refresh, listed]);
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await saveStrategy({ id: opened?.id ?? newId(), name: nameOf(source), source, lastRun: result ? runOf(result, Math.floor(Date.now() / 1000)) : null, revision: nextRevision(opened?.revision ?? 0) });
      remember({ id: saved.id, revision: saved.revision, source });
      setNote({ tone: "ok", text: `${object(`「${saved.name}」`)} 저장했습니다` });
      void refresh();
    } catch (error: unknown) {
      setNote({ tone: "error", text: reasonOf(error, "저장하지 못했습니다") });
    } finally {
      setBusy(false);
    }
  };
  const read = async (id: string, failure: string): Promise<FetchedStrategy | null> => {
    const signal = signalOfReads();
    try {
      const strategy = await withReadRetry((s) => fetchStrategy(id, s), signal);
      return signal.aborted ? null : strategy;
    } catch (error: unknown) {
      if (!signal.aborted) setNote({ tone: "error", text: reasonOf(error, failure) });
      return null;
    }
  };
  const open = async (id: string): Promise<boolean> => {
    const signal = signalOfReads();
    try {
      const strategy = await withReadRetry((s) => fetchStrategy(id, s), signal);
      if (signal.aborted) return false;
      onOpen(strategy.source);
      remember({ id: strategy.id, revision: strategy.revision, source: strategy.source });
      setNote({ tone: "ok", text: `${object(`「${strategy.name}」`)} 열었습니다` });
      return true;
    } catch (error: unknown) {
      if (!signal.aborted) setNote({ tone: "error", text: reasonOf(error, "전략을 열지 못했습니다") });
      return false;
    }
  };
  const duplicate = async (id: string) => {
    const signal = signalOfReads();
    try {
      const strategy = await withReadRetry((s) => fetchStrategy(id, s), signal);
      if (signal.aborted) return;
      const copy = await saveStrategy({ id: newId(), name: copyName(strategy.name), source: strategy.source, lastRun: strategy.lastRun, revision: nextRevision(0) });
      setNote({ tone: "ok", text: `${object(`「${copy.name}」`)} 만들었습니다` });
      void refresh();
    } catch (error: unknown) {
      if (!signal.aborted) setNote({ tone: "error", text: reasonOf(error, "복제하지 못했습니다") });
    }
  };
  const remove = async (summary: StrategySummary) => {
    if (armed !== summary.id) {
      setArmed(summary.id);
      return;
    }
    setArmed(null);
    try {
      await deleteStrategy(summary.id);
      if (opened?.id === summary.id) remember(null);
      setNote({ tone: "ok", text: `${object(`「${summary.name}」`)} 지웠습니다` });
      void refresh();
    } catch (error: unknown) {
      setNote({ tone: "error", text: reasonOf(error, "지우지 못했습니다") });
    }
  };
  const state: SaveState = opened === null ? "new" : opened.source === source ? "saved" : "changed";
  return { state, opened, reopen: remember, openedId: opened?.id ?? null, list, listFailure, busy, note, armed, disarm: () => setArmed(null), setNote, refresh, save, open, read, duplicate, remove };
}

export type Strategies = ReturnType<typeof useStrategies>;
