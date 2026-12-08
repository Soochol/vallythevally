const BASE_MS = 5_000;
const MAX_MS = 60_000;

export class Backoff {
  private failures = 0;
  private retryAtMs: number | null = null;

  get retryAt(): number | null {
    return this.retryAtMs;
  }

  ready(nowMs: number): boolean {
    return this.retryAtMs === null || nowMs >= this.retryAtMs;
  }

  fail(nowMs: number): number {
    this.failures += 1;
    const delay = Math.min(MAX_MS, BASE_MS * 2 ** Math.min(this.failures - 1, 6));
    this.retryAtMs = nowMs + delay;
    return delay;
  }

  reset(): void {
    this.failures = 0;
    this.retryAtMs = null;
  }
}
