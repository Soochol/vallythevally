import { STAGE_SHOW_AFTER_MS } from "../features/order/orderStage";
import { nextRevealMs, useUnresolvedStore, type UnresolvedState } from "../features/order/unresolved";
import { HttpOrderAudit, type OrderAudit } from "../vault/engine/orderAudit";
import { LEDGER_POLL_MS } from "../vault/engine/orderBudget";
import type { DeskEvent } from "../vault/engine/types";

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

export function browserLedgerAudit(): HttpOrderAudit {
  return new HttpOrderAudit({ baseUrl: "", fetch: (url, init) => fetch(url, init), setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as number) });
}

export function watchLedger(deps: LedgerWatchDeps): LedgerWatch {
  const store = useUnresolvedStore;
  let stopped = false;
  let reading: Promise<void> | null = null;
  let asked: string[] = [];
  let pollTimer: unknown = null;
  let revealTimer: unknown = null;

  const schedule = (): void => {
    if (stopped) return;
    const state = store.getState();
    if (pollTimer !== null) deps.clearTimer(pollTimer);
    pollTimer = showsOpenLines(state) ? deps.setTimer(() => {
      pollTimer = null;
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

  const applied = (): void => {
    const gone = Object.keys(store.getState().gone);
    if (gone.length > 0) void refresh(gone);
    schedule();
  };

  const refresh = (keys: readonly string[] = []): Promise<void> => {
    asked = [...new Set([...asked, ...keys, ...Object.keys(store.getState().gone)])];
    if (reading !== null) return reading;
    const wanted = asked;
    asked = [];
    const run = (async () => {
      const view = await deps.audit.ledger(wanted);
      if (view === null || stopped) return;
      const state = store.getState();
      for (const { idempotencyKey, result } of view.results) state.close(idempotencyKey, result);
      const answered = new Set(view.results.map((row) => row.idempotencyKey));
      state.forget(wanted.filter((key) => !answered.has(key) && !view.open.some((row) => row.idempotencyKey === key)));
      if (store.getState().applyLedger({ version: view.version, open: view.open }, deps.now())) deps.heard(view.version);
    })()
      .catch(() => undefined)
      .finally(() => {
        reading = null;
        const fresh = Object.keys(store.getState().gone).filter((key) => !wanted.includes(key));
        if (!stopped && (asked.length > 0 || fresh.length > 0)) void refresh(fresh);
        else schedule();
      });
    reading = run;
    return run;
  };

  const stopEvents = deps.events((event) => {
    const state = store.getState();
    switch (event.type) {
      case "order_ledger":
        if (state.applyLedger(event.ledger, deps.now())) applied();
        return;
      case "order_view":
        state.view(event.key, event.view);
        return;
      default:
        return;
    }
  });

  void refresh();

  return {
    refresh,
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
