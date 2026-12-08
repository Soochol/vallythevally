import type { AccumulateHost } from "../vault/engine/accumulateHook";

export const APP_RPC_TIMEOUT_MS = 10_000;

interface Waiting<T> {
  readonly resolve: (value: T | null) => void;
  readonly timer: unknown;
}

export class AppRpc<T> {
  private readonly waiting = new Map<number, Waiting<T>>();
  private nextId = 1;

  constructor(private readonly timers: Pick<AccumulateHost, "setTimer" | "clearTimer">) {}

  ask(send: (requestId: number) => void): Promise<T | null> {
    const requestId = this.nextId++;
    return new Promise((resolve) => {
      const timer = this.timers.setTimer(() => {
        this.waiting.delete(requestId);
        resolve(null);
      }, APP_RPC_TIMEOUT_MS);
      this.waiting.set(requestId, { resolve, timer });
      send(requestId);
    });
  }

  answer(requestId: number, value: T | null): void {
    const found = this.waiting.get(requestId);
    if (!found) return;
    this.waiting.delete(requestId);
    this.timers.clearTimer(found.timer);
    found.resolve(value);
  }

  cancel(): void {
    for (const found of this.waiting.values()) {
      this.timers.clearTimer(found.timer);
      found.resolve(null);
    }
    this.waiting.clear();
  }
}
