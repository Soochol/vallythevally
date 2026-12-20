import type { Broker } from "../../api/generated/contract/Broker";
import { FRAME_BAD_KEY, FRAME_MARKET, FRAME_OUTPUTS, type EngineCommandWire, type EngineEvent, type EngineFailStage, type EngineHttpCall, type EngineHttpResult, type EngineInput, type EngineLike, type EngineOutput } from "./types";
import type { EngineEndpoints } from "./endpoints";
import { buildKisHttpRequest, isKisOrderPath, kisBridgeWsTarget, kisNextPageKey, type KisBridgeConfig } from "./kisBridge";
import { buildTossHttpRequest, isTossOrderPath, tossBridgeWsTarget, type TossBridgeConfig } from "./tossBridge";

export const HTTP_TIMEOUT_MS = 10_000;
const MAX_TIMER_MS = 2_147_483_647;

export interface HostSocket {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(text: string): void;
  close(): void;
}

export interface HostDeps {
  readonly engine: EngineLike;
  readonly endpoints: EngineEndpoints;
  readonly kisBridge?: KisBridgeConfig | null;
  readonly tossBridge?: TossBridgeConfig | null;
  readonly fetch: (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{ readonly status: number; readonly headers?: { get(name: string): string | null }; text(): Promise<string> }>;
  readonly openSocket: (url: string, protocols?: readonly string[]) => HostSocket;
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly measure?: () => boolean;
  readonly epochNow?: () => number;
  readonly beforeOrderSend: (key: string) => Promise<boolean>;
  readonly onOrderSend?: (key: string, atMs: number) => void;
}

const SOCKET_OPEN = 1;
const KIWOOM_ORDER_PATHS: ReadonlySet<string> = new Set(["/api/dostk/ordr", "/api/dostk/crdordr"]);

function failed(stage: EngineFailStage, timedOut: boolean): EngineHttpResult {
  return { type: "failed", stage, timedOut };
}

type HostQueueItem =
  | { readonly input: EngineInput }
  | { readonly frame: { readonly key: string; readonly text: string }; readonly t1?: number };

export class EngineHost {
  private readonly sockets = new Map<string, HostSocket>();
  private readonly queue: HostQueueItem[] = [];
  private draining = false;
  private wake: unknown = null;
  private disposed = false;
  private faultCount = 0;
  private kisBridge: KisBridgeConfig | null;
  private tossBridge: TossBridgeConfig | null;

  constructor(
    private readonly deps: HostDeps,
    private readonly onEvent: (event: EngineEvent) => void,
    private readonly onMarket: (batch: Uint8Array, timing?: { readonly t1: number; readonly t2: number }) => void,
  ) {
    this.kisBridge = deps.kisBridge ?? null;
    this.tossBridge = deps.tossBridge ?? null;
  }

  faults(): number {
    return this.faultCount;
  }

  setKisBridge(bridge: KisBridgeConfig | null): void {
    this.kisBridge = bridge;
    this.command({ type: "set_host_capabilities", kis: this.kisBridge !== null, toss: this.tossBridge !== null });
  }

  setBridges(kis: KisBridgeConfig | null, toss: TossBridgeConfig | null): void {
    this.kisBridge = kis;
    this.tossBridge = toss;
    this.command({ type: "set_host_capabilities", kis: this.kisBridge !== null, toss: this.tossBridge !== null });
  }

  command(command: EngineCommandWire): void {
    this.dispatch({ type: "command", value: command });
  }

  dispatch(input: EngineInput): void {
    if (this.disposed) return;
    this.enqueue({ input });
  }

  dispatchFrame(key: string, text: string, t1?: number): void {
    if (this.disposed) return;
    this.enqueue(t1 === undefined ? { frame: { key, text } } : { frame: { key, text }, t1 });
  }

  private enqueue(item: HostQueueItem): void {
    this.queue.push(item);
    if (this.draining) return;
    this.draining = true;
    try {
      for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
        if ("frame" in next) this.stepFrame(next.frame, next.t1);
        else this.step(next.input);
      }
    } finally {
      this.draining = false;
    }
    this.schedule();
  }

  dispose(): void {
    this.disposed = true;
    this.queue.length = 0;
    if (this.wake !== null) this.deps.clearTimer(this.wake);
    this.wake = null;
    for (const socket of this.sockets.values()) this.detach(socket);
    this.sockets.clear();
  }

  openSockets(): number {
    return this.sockets.size;
  }

  private step(input: EngineInput): void {
    this.deliverOutputs(this.deps.engine.step(this.deps.now(), JSON.stringify(input)));
  }

  private stepFrame(frame: { readonly key: string; readonly text: string }, t1?: number): void {
    const flags = this.deps.engine.wsFrame(this.deps.now(), frame.key, frame.text);
    if ((flags & FRAME_BAD_KEY) !== 0) {
      this.faultCount += 1;
      return;
    }
    const outputsJson = (flags & FRAME_OUTPUTS) !== 0 ? this.deps.engine.takeOutputs() : "";
    const market = (flags & FRAME_MARKET) !== 0 ? this.deps.engine.takeMarket() : null;
    const t2 = t1 !== undefined && this.deps.epochNow ? this.deps.epochNow() : undefined;
    const timing = t1 !== undefined && t2 !== undefined ? { t1, t2 } : undefined;
    if (outputsJson !== "") this.deliverOutputs(outputsJson);
    if (market !== null && market.byteLength > 0) this.onMarket(market, timing);
  }

  private deliverOutputs(reply: string): void {
    const outputs = JSON.parse(reply) as readonly EngineOutput[] | { readonly error: string };
    if (!Array.isArray(outputs)) return;
    for (const output of outputs as readonly EngineOutput[]) this.execute(output);
  }

  private execute(output: EngineOutput): void {
    switch (output.type) {
      case "http":
        return this.http(output.value);
      case "ws_open":
        return this.open(output.value.key, output.value.broker ?? "kiwoom", output.value.token);
      case "ws_send": {
        const socket = this.sockets.get(output.value.key);
        if (socket?.readyState === SOCKET_OPEN) socket.send(output.value.text);
        return;
      }
      case "ws_close": {
        const socket = this.sockets.get(output.value.key);
        if (!socket) return;
        this.sockets.delete(output.value.key);
        this.detach(socket);
        return;
      }
      case "event":
        return this.onEvent(output.value);
    }
  }

  private detach(socket: HostSocket): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    socket.close();
  }

  private open(key: string, broker: Broker, token?: string): void {
    const previous = this.sockets.get(key);
    if (previous) this.detach(previous);
    let socket: HostSocket;
    if (broker === "kis") {
      if (this.kisBridge === null) {
        this.dispatch({ type: "ws_closed", value: { key } });
        return;
      }
      const target = kisBridgeWsTarget(this.kisBridge);
      socket = this.deps.openSocket(target.url, target.protocols);
    } else if (broker === "toss") {
      if (this.tossBridge === null || !token) {
        this.dispatch({ type: "ws_closed", value: { key } });
        return;
      }
      const target = tossBridgeWsTarget(this.tossBridge, token);
      socket = this.deps.openSocket(target.url, target.protocols);
    } else {
      socket = this.deps.openSocket(this.deps.endpoints.wsUrl);
    }
    this.sockets.set(key, socket);
    const live = () => this.sockets.get(key) === socket;
    socket.onopen = () => live() && this.dispatch({ type: "ws_opened", value: { key } });
    socket.onmessage = (event) => {
      if (!live() || typeof event.data !== "string") return;
      const t1 = this.deps.measure?.() && this.deps.epochNow ? this.deps.epochNow() : undefined;
      this.dispatchFrame(key, event.data, t1);
    };
    socket.onclose = () => {
      if (!live()) return;
      this.sockets.delete(key);
      this.dispatch({ type: "ws_closed", value: { key } });
    };
    socket.onerror = null;
  }

  private http(call: EngineHttpCall): void {
    const key = call.orderKey;
    if (key === undefined) return this.fetchCall(call);
    void this.deps
      .beforeOrderSend(key)
      .catch(() => false)
      .then((marked) => {
        if (this.disposed) return;
        if (marked) this.fetchCall(call, key);
        else this.dispatch({ type: "http", value: { id: call.id, result: failed("connect", false) } });
      });
  }

  private fetchCall(call: EngineHttpCall, orderKey?: string): void {
    const broker = call.broker ?? "kiwoom";
    let url: string;
    let method: "GET" | "POST";
    let headers: Record<string, string>;
    let body: string | undefined;
    if (broker === "kis") {
      if (this.kisBridge === null) {
        this.dispatch({ type: "http", value: { id: call.id, result: failed("connect", false) } });
        return;
      }
      const request = buildKisHttpRequest(this.kisBridge, call);
      url = request.url;
      method = request.method;
      headers = request.headers;
      body = request.body;
    } else if (broker === "toss") {
      if (this.tossBridge === null) {
        this.dispatch({ type: "http", value: { id: call.id, result: failed("connect", false) } });
        return;
      }
      const request = buildTossHttpRequest(this.tossBridge, call);
      url = request.url;
      method = request.method;
      headers = request.headers;
      body = request.body;
    } else {
      url = `${this.deps.endpoints.restUrl}${call.path}`;
      method = "POST";
      headers = { "api-id": call.apiId, "content-type": "application/json;charset=UTF-8" };
      if (call.token !== null) headers.authorization = `Bearer ${call.token}`;
      if (call.continueKey !== undefined) {
        headers["cont-yn"] = "Y";
        headers["next-key"] = call.continueKey;
      }
      body = call.body;
    }
    const orderPath = broker === "kis" ? isKisOrderPath(call.path) : broker === "toss" ? isTossOrderPath(call.path) : KIWOOM_ORDER_PATHS.has(call.path);
    const abort = new AbortController();
    let timedOut = false;
    const timer = this.deps.setTimer(() => {
      timedOut = true;
      abort.abort();
    }, HTTP_TIMEOUT_MS);
    if (orderKey !== undefined && this.deps.measure?.() && this.deps.epochNow) this.deps.onOrderSend?.(orderKey, this.deps.epochNow());
    void this.deps
      .fetch(url, { method, headers, ...(body === undefined ? {} : { body }), signal: abort.signal })
      .then(
        async (response): Promise<EngineHttpResult> => {
          try {
            const responseBody = await response.text();
            const contYn = broker === "kiwoom" ? response.headers?.get("cont-yn") : null;
            const rawKiwoomNext = contYn === "Y" ? response.headers?.get("next-key")?.trim() : "";
            const nextKey = broker === "kis" ? kisNextPageKey(response.headers) : broker === "kiwoom" && rawKiwoomNext ? rawKiwoomNext : undefined;
            const continuesWithoutKey = broker === "kiwoom" && contYn === "Y" && nextKey === undefined;
            return {
              type: "answered",
              status: response.status,
              body: responseBody,
              ...(nextKey ? { nextKey } : {}),
              ...(continuesWithoutKey ? { continuesWithoutKey: true } : {}),
            };
          } catch {
            return failed(timedOut ? "await_response" : "read_body", timedOut);
          }
        },
        (): EngineHttpResult => (timedOut ? failed("await_response", true) : failed(orderPath ? "await_response" : "connect", false)),
      )
      .then((result) => {
        this.deps.clearTimer(timer);
        this.dispatch({ type: "http", value: { id: call.id, result } });
      });
  }

  private schedule(): void {
    if (this.wake !== null) this.deps.clearTimer(this.wake);
    this.wake = null;
    if (this.disposed) return;
    const at = this.deps.engine.nextWakeMs();
    if (at === undefined) return;
    this.wake = this.deps.setTimer(() => {
      this.wake = null;
      this.dispatch({ type: "tick" });
    }, Math.min(MAX_TIMER_MS, Math.max(0, at - this.deps.now())));
  }
}
