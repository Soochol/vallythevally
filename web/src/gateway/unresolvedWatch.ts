import { STAGE_SHOW_AFTER_MS } from "../features/order/orderStage";
import { nextRevealMs, recheckedKeys, useUnresolvedStore, type UnresolvedState } from "../features/order/unresolved";
import { HttpOrderAudit, LEDGER_RESULT_KEYS_MAX, type OrderAudit } from "../vault/engine/orderAudit";
import { LEDGER_POLL_MS } from "../vault/engine/orderBudget";
import type { OrderLedgerSnapshot } from "../api/generated/contract/OrderLedgerSnapshot";
import type { DeskEvent } from "../vault/engine/types";

export const PENDING_ASKS_MAX = 64;
export const RECHECKED_MAX = 32;

export interface LedgerWatchDeps {
  readonly events: (handler: (event: DeskEvent) => void) => () => void;
  readonly audit: Pick<OrderAudit, "ledger">;
  readonly heard: (version: number) => void;
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

export interface LedgerWatch {
  refresh(keys?: readonly string[]): Promise<void>;
  apply(ledger: OrderLedgerSnapshot): void;
  versionHeard(version: number): void;
  engineUp(up: boolean): void;
  stop(): void;
}

const showsOpenLines = (state: UnresolvedState): boolean =>
  (state.ledger?.open ?? []).some((row) => {
    const seen = state.firstSeen[row.idempotencyKey];
    return seen !== undefined && state.nowMs - seen >= STAGE_SHOW_AFTER_MS;
  });

let installed: LedgerWatch | null = null;

export function installLedgerWatch(watch: LedgerWatch | null): void {
  installed = watch;
}

export const installedLedgerWatch = (): LedgerWatch | null => installed;

export function applyThroughWatch(ledger: OrderLedgerSnapshot, heard: (version: number) => void): void {
  if (installed !== null) return installed.apply(ledger);
  if (useUnresolvedStore.getState().applyLedger(ledger)) heard(ledger.version);
}

export function browserLedgerAudit(): HttpOrderAudit {
  return new HttpOrderAudit({ baseUrl: "", fetch: (url, init) => fetch(url, init), setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) });
}

export function watchLedger(deps: LedgerWatchDeps): LedgerWatch {
  const store = useUnresolvedStore;
  let stopped = false;
  let reading: Promise<void> | null = null;
  let asked: string[] = [];
  let recheckDue = false;
  let readRetry = false;
  const pending = new Set<string>();
  let pollTimer: unknown = null;
  let revealTimer: unknown = null;

  const schedule = (): void => {
    if (stopped) return;
    const state = store.getState();
    if (pollTimer !== null) deps.clearTimer(pollTimer);
    pollTimer = showsOpenLines(state) || readRetry ? deps.setTimer(() => {
      pollTimer = null;
      readRetry = false;
      void refresh();
    }, LEDGER_POLL_MS) : null;
    if (revealTimer !== null) deps.clearTimer(revealTimer);
    const reveal = nextRevealMs(state);
    revealTimer = reveal === null ? null : deps.setTimer(() => {
      revealTimer = null;
      store.getState().tick(deps.now());
      schedule();
    }, Math.max(0, reveal - state.nowMs));
  };

  const applied = (previous: number | null): void => {
    const state = store.getState();
    const gone = Object.keys(state.gone);
    const moved = previous !== null && state.ledger !== null && state.ledger.version > previous;
    if (moved && recheckedKeys(deps.now(), RECHECKED_MAX).length > 0) recheckDue = true;
    if (gone.length > 0 || recheckDue) void refresh(gone);
    schedule();
  };

  const remember = (keys: readonly string[]): void => {
    for (const key of keys) {
      pending.delete(key);
      pending.add(key);
    }
    for (const key of pending) {
      if (pending.size <= PENDING_ASKS_MAX) break;
      pending.delete(key);
    }
  };

  const refresh = (keys: readonly string[] = []): Promise<void> => {
    remember(keys);
    asked = [...new Set([...asked, ...keys, ...Object.keys(store.getState().gone)])];
    if (reading !== null) return reading;
    const rechecked = recheckedKeys(deps.now(), RECHECKED_MAX);
    const rechecking = rechecked.length > 0;
    const wanted = [...new Set([...asked, ...pending, ...rechecked])];
    asked = [];
    recheckDue = false;
    const run = (async () => {
      const view = await deps.audit.ledger(wanted);
      if (view === null && (rechecking || wanted.length > LEDGER_RESULT_KEYS_MAX)) readRetry = true;
      if (view === null || stopped) return;
      const state = store.getState();
      for (const { idempotencyKey, result } of view.results) state.close(idempotencyKey, result);
      const answered = new Set(view.results.map((row) => row.idempotencyKey));
      const absent = wanted.filter((key) => !answered.has(key) && !view.open.some((row) => row.idempotencyKey === key));
      for (const key of [...answered, ...absent]) pending.delete(key);
      state.forget(absent);
      if (store.getState().applyLedger({ version: view.version, open: view.open, claimed: view.claimed }, deps.now())) deps.heard(view.version);
    })()
      .catch(() => undefined)
      .finally(() => {
        reading = null;
        const fresh = Object.keys(store.getState().gone).filter((key) => !wanted.includes(key));
        if (!stopped && (asked.length > 0 || fresh.length > 0 || recheckDue)) void refresh(fresh);
        else schedule();
      });
    reading = run;
    return run;
  };

  const stopEvents = deps.events((event) => {
    const state = store.getState();
    switch (event.type) {
      case "order_ledger": {
        const previous = state.ledger?.version ?? null;
        if (state.applyLedger(event.ledger, deps.now())) applied(previous);
        return;
      }
      case "order_view":
        state.view(event.key, event.view);
        return;
      case "order_closed":
        pending.delete(event.key);
        state.close(event.key, event.result);
        return;
      default:
        return;
    }
  });

  void refresh();

  return {
    refresh,
    apply: (ledger) => {
      if (stopped) return;
      const previous = store.getState().ledger?.version ?? null;
      if (!store.getState().applyLedger(ledger, deps.now())) return;
      deps.heard(ledger.version);
      applied(previous);
    },
    versionHeard: (version) => {
      const held = store.getState().ledger;
      if (held === null || version > held.version) void refresh();
    },
    engineUp: (up) => {
      store.getState().setEngineUp(up);
      if (up) void refresh();
    },
    stop: () => {
      stopped = true;
      stopEvents();
      if (pollTimer !== null) deps.clearTimer(pollTimer);
      if (revealTimer !== null) deps.clearTimer(revealTimer);
      pollTimer = null;
      revealTimer = null;
    },
  };
}
