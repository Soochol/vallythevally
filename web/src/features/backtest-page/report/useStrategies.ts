import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import type { StrategySummary } from "../../../api/generated/StrategySummary";
import { ApiRequestError } from "../../../api/http";
import { withReadRetry } from "../../../api/retry";
import { deleteStrategy, fetchStrategy, saveStrategy } from "../../../api/strategies";
import { copyName, nameOf, newId, nextRevision, readOpened, runOf, writeOpened, type Opened } from "../drawer";
import { strategiesQuery } from "../strategiesQuery";
import { sameDoc, type StrategyDoc } from "../fromScreen/origin";
import { object } from "../../../lib/josa";

export type SaveState = "new" | "saved" | "changed";

export interface StrategyNote {
  tone: "ok" | "error";
  text: string;
}

export interface FetchedStrategy extends StrategyDoc {
  name: string;
}

const reasonOf = (error: unknown, fallback: string) => (error instanceof ApiRequestError ? error.message : fallback);

const listFailureOf = (error: unknown) => reasonOf(error, "저장한 전략을 읽지 못했습니다");

export function useStrategies(doc: StrategyDoc, result: BacktestResult | null, onOpen: (doc: StrategyDoc) => void, listed: boolean) {
  const { source, origin } = doc;
  const [opened, setOpened] = useState<Opened | null>(readOpened);
  const { data, error: listError, refetch } = useQuery({ ...strategiesQuery, enabled: listed });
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
  const refresh = useCallback(async () => {
    const { error } = await refetch();
    if (error) setNote({ tone: "error", text: listFailureOf(error) });
  }, [refetch]);
  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await saveStrategy({ id: opened?.id ?? newId(), name: nameOf(source), source, origin, lastRun: result ? runOf(result, Math.floor(Date.now() / 1000)) : null, revision: nextRevision(opened?.revision ?? 0) });
      remember({ id: saved.id, revision: saved.revision, source, origin });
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
      onOpen({ source: strategy.source, origin: strategy.origin });
      remember({ id: strategy.id, revision: strategy.revision, source: strategy.source, origin: strategy.origin });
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
      const copy = await saveStrategy({ id: newId(), name: copyName(strategy.name), source: strategy.source, origin: strategy.origin, lastRun: strategy.lastRun, revision: nextRevision(0) });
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
  const state: SaveState = opened === null ? "new" : sameDoc(opened, doc) ? "saved" : "changed";
  return { state, opened, reopen: remember, openedId: opened?.id ?? null, list: data ?? null, listFailure: listError ? listFailureOf(listError) : null, busy, note, armed, disarm: () => setArmed(null), setNote, refresh, save, open, read, duplicate, remove };
}

export type Strategies = ReturnType<typeof useStrategies>;
