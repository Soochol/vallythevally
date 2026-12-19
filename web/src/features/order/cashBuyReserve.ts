import { accountScopeOf } from "./orderQueryKeys";

export const ACCEPTED_RESERVE_TTL_MS = 60_000;
export const MAX_ACCEPTED_RESERVES = 64;

export type CashBuyReservation =
  | {
      readonly id: string;
      readonly account: string;
      readonly amount: number;
      readonly state: "sending";
      readonly settledSeq: null;
      readonly since: number;
    }
  | {
      readonly id: string;
      readonly account: string;
      readonly amount: number;
      readonly state: "accepted";
      readonly settledSeq: number;
      readonly since: number;
    };

export interface CashBuyReserve {
  markRead(): number;
  begin(id: string, account: string | null, amount: number): void;
  accept(id: string): void;
  release(id: string): void;
  clear(account?: string | null): void;
  subscribe(listener: () => void): () => void;
  snapshot(): readonly CashBuyReservation[];
}

function pruneAccepted(entries: readonly CashBuyReservation[], nowMs: number): readonly CashBuyReservation[] {
  const freshAccepted = entries.filter(
    (entry) => entry.state === "accepted" && nowMs - entry.since <= ACCEPTED_RESERVE_TTL_MS,
  );
  const keptAccepted =
    freshAccepted.length > MAX_ACCEPTED_RESERVES
      ? new Set(freshAccepted.slice(freshAccepted.length - MAX_ACCEPTED_RESERVES).map((entry) => entry.id))
      : new Set(freshAccepted.map((entry) => entry.id));
  return entries.filter((entry) => entry.state === "sending" || keptAccepted.has(entry.id));
}

export function createCashBuyReserve(now: () => number = Date.now): CashBuyReserve {
  let seq = 0;
  let entries: readonly CashBuyReservation[] = [];
  const listeners = new Set<() => void>();

  const set = (next: readonly CashBuyReservation[]) => {
    if (next.length === entries.length && next.every((entry, index) => entry === entries[index])) return;
    entries = next;
    for (const listener of listeners) listener();
  };

  return {
    markRead() {
      seq += 1;
      return seq;
    },
    begin(id, account, amount) {
      if (!Number.isFinite(amount) || !(amount > 0)) return;
      const scope = accountScopeOf(account);
      const next: CashBuyReservation = {
        id,
        account: scope,
        amount,
        state: "sending",
        settledSeq: null,
        since: now(),
      };
      set([...entries.filter((entry) => entry.id !== id), next]);
    },
    accept(id) {
      const target = entries.find((entry) => entry.id === id && entry.state === "sending");
      if (target === undefined) return;
      seq += 1;
      const nowMs = now();
      const settled: CashBuyReservation = {
        id: target.id,
        account: target.account,
        amount: target.amount,
        state: "accepted",
        settledSeq: seq,
        since: nowMs,
      };
      const updated = entries.map((entry) => (entry.id === id ? settled : entry));
      set(pruneAccepted(updated, nowMs));
    },
    release(id) {
      set(entries.filter((entry) => entry.id !== id));
    },
    clear(account) {
      if (account === undefined) {
        set([]);
        return;
      }
      const scope = accountScopeOf(account);
      set(entries.filter((entry) => entry.account !== scope));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => entries,
  };
}

export function reservedCashFor(
  entries: readonly CashBuyReservation[],
  account: string | null,
  fetchedSeq: number,
): number {
  const scope = accountScopeOf(account);
  let total = 0;
  for (const entry of entries) {
    if (entry.account !== scope) continue;
    if (entry.state === "sending" || entry.settledSeq > fetchedSeq) {
      total += entry.amount;
    }
  }
  return total;
}

export const cashBuyReserve = createCashBuyReserve();
