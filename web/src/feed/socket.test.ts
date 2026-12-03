import { afterEach, describe, expect, test, vi } from "vitest";
import type { HubSocketEvents } from "./hub";
import { browserHubDeps } from "./socket";

class FakeWebSocket {
  static last: FakeWebSocket | null = null;
  binaryType = "";
  readonly sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.last = this;
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.closed = true;
  }
}

describe("browserHubDeps", () => {
  afterEach(() => {
    FakeWebSocket.last = null;
    vi.unstubAllGlobals();
  });

  test("WebSocket의 open·text·binary·close(code, reason) 이벤트를 HubSocketEvents로 전달한다", () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const open = vi.fn();
    const text = vi.fn();
    const binary = vi.fn();
    const close = vi.fn();
    const events: HubSocketEvents = { open, text, binary, close };

    const handle = browserHubDeps().connect("wss://rt.tikk.trading/v1/feed?ticket=t1", events);
    const ws = FakeWebSocket.last!;
    expect(ws.url).toBe("wss://rt.tikk.trading/v1/feed?ticket=t1");
    expect(ws.binaryType).toBe("arraybuffer");

    ws.onopen?.();
    expect(open).toHaveBeenCalledTimes(1);

    ws.onmessage?.({ data: '{"type":"subscribed"}' });
    expect(text).toHaveBeenCalledWith('{"type":"subscribed"}');

    const payload = new Uint8Array([2, 1, 5]).buffer;
    ws.onmessage?.({ data: payload });
    expect(binary).toHaveBeenCalledWith(payload);

    ws.onmessage?.({ data: 123 });
    expect(text).toHaveBeenCalledTimes(1);
    expect(binary).toHaveBeenCalledTimes(1);

    handle.send('{"type":"subscribe"}');
    expect(ws.sent).toEqual(['{"type":"subscribe"}']);

    ws.onclose?.({ code: 4029, reason: "connection_limit" });
    expect(close).toHaveBeenCalledWith(4029, "connection_limit");

    handle.close();
    expect(ws.closed).toBe(true);
  });
});
