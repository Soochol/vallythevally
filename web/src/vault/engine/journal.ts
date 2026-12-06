import { JOURNAL_MAX_RECORDS, JOURNAL_WINDOW_MS, type JournalRecord, type JournalState, type OrderJournal, type OrderSwitchState, type OrderSwitchStore } from "./orders";

export interface JournalStorage {
  orderJournal(): Promise<JournalRecord[]>;
  saveOrderJournal(records: readonly JournalRecord[]): Promise<void>;
  engineOrderSwitch(): Promise<OrderSwitchState | null>;
  saveEngineOrderSwitch(state: OrderSwitchState): Promise<void>;
}

const VALID_STATES: ReadonlySet<JournalState> = new Set(["claimed", "permitted", "sent", "settled", "reported"]);

export function normalizeJournalRecord(raw: JournalRecord | Omit<JournalRecord, "state">): JournalRecord {
  if ("state" in raw && VALID_STATES.has(raw.state)) return raw;
  return { ...raw, state: raw.outcome !== undefined ? "reported" : "sent" };
}

export class StoreOrderJournal implements OrderJournal {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: JournalStorage,
    private readonly now: () => number,
  ) {}

  private mutate<T>(change: (records: JournalRecord[]) => { next: JournalRecord[]; value: T } | { value: T }): Promise<T> {
    const run = this.chain.then(async () => {
      const cutoff = this.now() - JOURNAL_WINDOW_MS;
      const records = (await this.storage.orderJournal()).map(normalizeJournalRecord).filter((record) => record.atMs > cutoff);
      const result = change(records);
      if ("next" in result) await this.storage.saveOrderJournal(result.next.slice(-JOURNAL_MAX_RECORDS));
      return result.value;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  load(): Promise<JournalRecord[]> {
    return this.mutate((records) => ({ value: records }));
  }

  put(record: JournalRecord): Promise<void> {
    return this.mutate((records) => ({ next: [...records.filter((held) => held.key !== record.key), record], value: undefined }));
  }

  remove(key: string): Promise<void> {
    return this.mutate((records) => {
      const next = records.filter((held) => held.key !== key);
      return next.length === records.length ? { value: undefined } : { next, value: undefined };
    });
  }
}

export class StoreOrderSwitch implements OrderSwitchStore {
  constructor(private readonly storage: JournalStorage) {}

  load(): Promise<OrderSwitchState | null> {
    return this.storage.engineOrderSwitch();
  }

  save(state: OrderSwitchState): Promise<void> {
    return this.storage.saveEngineOrderSwitch(state);
  }
}
