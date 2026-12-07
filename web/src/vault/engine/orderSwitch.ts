export interface OrderSwitchState {
  readonly enabled: boolean;
  readonly signedAtMs: number;
}

export interface OrderSwitchStorage {
  engineOrderSwitch(): Promise<OrderSwitchState | null>;
  saveEngineOrderSwitch(state: OrderSwitchState): Promise<void>;
  dropOrderJournal(): Promise<void>;
}
