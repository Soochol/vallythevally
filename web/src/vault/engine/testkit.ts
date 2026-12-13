import type { HostDeps, HostSocket } from "./host";
import { encodeMarketBatch } from "./marketWireEncode.testkit";
import { FRAME_MARKET, FRAME_OUTPUTS, type EngineEvent, type EngineLike, type EngineMarketData, type EngineOutput } from "./types";

export class FakeClock {
  nowMs = 1_000;
  private nextHandle = 1;
  private readonly timers = new Map<number, { at: number; run: () => void }>();

  setTimer = (run: () => void, ms: number): number => {
    const handle = this.nextHandle++;
    this.timers.set(handle, { at: this.nowMs + ms, run });
    return handle;
  };

  clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };

  get pending(): number {
    return this.timers.size;
  }

  advance(ms: number): void {
    const target = this.nowMs + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.nowMs = Math.max(this.nowMs, due[1].at);
      due[1].run();
    }
    this.nowMs = target;
  }
}

export class FakeSocket implements HostSocket {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly sent: string[] = [];
  closed = false;

  constructor(
    readonly url: string,
    readonly protocols?: readonly string[],
  ) {}

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  receive(text: string): void {
    this.onmessage?.({ data: text } as MessageEvent);
  }

  drop(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }
}

export type ScriptedMarketOutput = { readonly type: "event"; readonly value: { readonly type: "market"; readonly key: string; readonly data: readonly EngineMarketData[] } };
export type ScriptedOutput = EngineOutput | ScriptedMarketOutput;

export class ScriptedEngine implements EngineLike {
  readonly inputs: { nowMs: number; input: { type: string; value?: unknown } }[] = [];
  private readonly replies: (ScriptedOutput[] | ((input: { type: string; value?: unknown }) => ScriptedOutput[]))[] = [];
  private market = new Uint8Array(0);
  private outputs = "";
  wakeAt: number | undefined;

  reply(outputs: ScriptedOutput[] | ((input: { type: string; value?: unknown }) => ScriptedOutput[])): this {
    this.replies.push(outputs);
    return this;
  }

  step(nowMs: number, input: string): string {
    const parsed = JSON.parse(input) as { type: string; value?: unknown };
    this.inputs.push({ nowMs, input: parsed });
    const next = this.replies.shift();
    const outputs = typeof next === "function" ? next(parsed) : (next ?? []);
    return JSON.stringify(outputs);
  }

  wsFrame(nowMs: number, key: string, text: string): number {
    this.market = new Uint8Array(0);
    this.outputs = "";
    const input = { type: "ws_frame", value: { key, text } };
    this.inputs.push({ nowMs, input });
    const next = this.replies.shift();
    const outputs = typeof next === "function" ? next(input) : (next ?? []);
    const marketItems: EngineMarketData[] = [];
    const other: ScriptedOutput[] = [];
    for (const output of outputs) {
      if (output.type === "event" && output.value.type === "market") {
        marketItems.push(...(output as ScriptedMarketOutput).value.data);
      } else {
        other.push(output);
      }
    }
    let flags = 0;
    if (marketItems.length > 0) {
      this.market = new Uint8Array(encodeMarketBatch(marketItems));
      flags |= FRAME_MARKET;
    }
    if (other.length > 0) {
      this.outputs = JSON.stringify(other);
      flags |= FRAME_OUTPUTS;
    }
    return flags;
  }

  takeMarket(): Uint8Array {
    const next = this.market;
    this.market = new Uint8Array(0);
    return next;
  }

  takeOutputs(): string {
    const next = this.outputs;
    this.outputs = "";
    return next;
  }

  nextWakeMs(): number | undefined {
    return this.wakeAt;
  }
}

export interface Rig {
  readonly clock: FakeClock;
  readonly engine: ScriptedEngine;
  readonly sockets: FakeSocket[];
  readonly events: EngineEvent[];
  readonly fetched: { url: string; init: Parameters<HostDeps["fetch"]>[1] }[];
  deps(fetcher: HostDeps["fetch"]): HostDeps;
}

export function makeRig(): Rig {
  const clock = new FakeClock();
  const engine = new ScriptedEngine();
  const sockets: FakeSocket[] = [];
  const events: EngineEvent[] = [];
  const fetched: Rig["fetched"] = [];
  return {
    clock,
    engine,
    sockets,
    events,
    fetched,
    deps: (fetcher) => ({
      engine,
      endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" },
      beforeOrderSend: () => Promise.resolve(true),
      fetch: (url, init) => {
        fetched.push({ url, init });
        return fetcher(url, init);
      },
      openSocket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket;
      },
      now: () => clock.nowMs,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    }),
  };
}
