import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import { JOURNAL_MAX_RECORDS, JOURNAL_WINDOW_MS, type JournalRecord, type OrderJournal, type OrderSwitchState, type OrderSwitchStore } from "./orders";

export interface JournalStorage {
  orderJournal(): Promise<JournalRecord[]>;
  saveOrderJournal(records: readonly JournalRecord[]): Promise<void>;
  engineOrderSwitch(): Promise<OrderSwitchState | null>;
  saveEngineOrderSwitch(state: OrderSwitchState): Promise<void>;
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
      const records = (await this.storage.orderJournal()).filter((record) => record.atMs > cutoff);
      const result = change(records);
      if ("next" in result) await this.storage.saveOrderJournal(result.next.slice(-JOURNAL_MAX_RECORDS));
      return result.value;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  get(key: string): Promise<JournalRecord | undefined> {
    return this.mutate((records) => ({ value: records.find((record) => record.key === key) }));
  }

  put(record: JournalRecord): Promise<void> {
    return this.mutate((records) => ({ next: [...records.filter((held) => held.key !== record.key), record], value: undefined }));
  }

  settle(key: string, outcome: GatewayOutcome, text?: string): Promise<void> {
    return this.mutate((records) => {
      const held = records.find((record) => record.key === key);
      if (!held) return { value: undefined };
      const settled: JournalRecord = text === undefined ? { ...held, outcome } : { ...held, outcome, text };
      return { next: records.map((record) => (record === held ? settled : record)), value: undefined };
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
