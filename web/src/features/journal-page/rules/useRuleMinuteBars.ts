import { synthesizeDemoBars } from "../demoBars";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { JournalBar, JournalTrade } from "../journalTypes";
import type { TradeBars } from "./ruleEngine";
import { barKeyOf, barsUnavailable, fetchTradeBars, planBarRequests, runBarQueue, type BarRequest } from "./minuteBars";

const MAX_CACHED_GROUPS = 600;

interface CachedBars {
  readonly from: number;
  readonly to: number;
  readonly bars: readonly JournalBar[];
}

const cache = new Map<string, CachedBars>();

export interface RuleMinuteBars {
  readonly barsOf: (trade: JournalTrade) => TradeBars;
  readonly done: number;
  readonly total: number;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly cappedTradeCount: number;
  readonly retry: () => void;
}

const held = (request: BarRequest): boolean => {
  const found = cache.get(request.key);
  return found !== undefined && found.from <= request.from && found.to >= request.to;
};

export function useRuleMinuteBars(trades: readonly JournalTrade[], wanted: boolean, demo: boolean, today: string): RuleMinuteBars {
  const [version, setVersion] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const plan = useMemo(() => planBarRequests(trades), [trades]);
  const planned = useMemo(() => new Set(plan.requests.map((request) => request.key)), [plan]);
  const planKey = useMemo(() => plan.requests.map((request) => `${request.key}@${request.from}-${request.to}`).join(","), [plan]);
  const demoBars = useMemo(() => {
    if (!demo || !wanted) return null;
    const groups = new Map<string, JournalTrade[]>();
    for (const trade of trades) groups.set(barKeyOf(trade), [...(groups.get(barKeyOf(trade)) ?? []), trade]);
    return new Map([...groups].map(([key, group]) => [key, synthesizeDemoBars(group, "1")]));
  }, [demo, wanted, trades]);

  useEffect(() => {
    if (!wanted || demo) return;
    const controller = new AbortController();
    setFailed(false);
    const missing = plan.requests.filter((request) => !held(request));
    runBarQueue(
      missing,
      async (request) => {
        let bars: readonly JournalBar[] = [];
        try {
          bars = await fetchTradeBars(request, today, controller.signal);
        } catch (error) {
          if (!barsUnavailable(error)) throw error;
        }
        if (controller.signal.aborted) return;
        if (cache.size >= MAX_CACHED_GROUPS) cache.clear();
        cache.set(request.key, { from: request.from, to: request.to, bars });
        setVersion((value) => value + 1);
      },
      controller.signal,
    ).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [wanted, demo, today, planKey, attempt]);

  const barsOf = useCallback(
    (trade: JournalTrade): TradeBars => {
      if (demoBars !== null) {
        const bars = demoBars.get(barKeyOf(trade));
        return bars === undefined ? { kind: "missing" } : { kind: "loaded", bars };
      }
      const found = cache.get(barKeyOf(trade));
      if (found !== undefined) return found.bars.length === 0 ? { kind: "missing" } : { kind: "loaded", bars: found.bars };
      return planned.has(barKeyOf(trade)) ? { kind: "pending" } : { kind: "missing" };
    },
    [demoBars, planned, version],
  );

  const done = demo ? plan.requests.length : plan.requests.filter(held).length;
  return {
    barsOf,
    done,
    total: plan.requests.length,
    loading: wanted && !demo && !failed && done < plan.requests.length,
    failed: wanted && !demo && failed,
    cappedTradeCount: demo ? 0 : plan.cappedTradeCount,
    retry: () => setAttempt((value) => value + 1),
  };
}
