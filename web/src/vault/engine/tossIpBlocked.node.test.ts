import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EngineHandle, initSync } from "../../wasm/engine/engine.js";
import { EngineHost } from "./host";
import { FakeSocket } from "./testkit";
import type { EngineEvent } from "./types";

initSync({ module: readFileSync(new URL("../../wasm/engine/engine_bg.wasm", import.meta.url)) });

const START_MS = Date.UTC(2026, 11, 21, 1, 0, 0);
const TOSS_KEY_ID = `${"T".repeat(42)}A`;
const IP_DENIED_BODY = JSON.stringify({ error: "access_denied", error_description: "IP address not allowed" });
const TOKEN_OK_BODY = JSON.stringify({ access_token: "SYNTH-TOSS-TOKEN-1", token_type: "Bearer", expires_in: 86400 });
const ACCOUNTS_OK_BODY = JSON.stringify({ result: [{ accountNo: "12345678901", accountSeq: 3, accountType: "BROKERAGE" }] });

let engine: EngineHandle | null = null;
let host: EngineHost | null = null;

beforeEach(() => {
  vi.useFakeTimers({ now: START_MS, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});

afterEach(() => {
  host?.dispose();
  host = null;
  vi.clearAllTimers();
  engine?.free();
  engine = null;
  vi.useRealTimers();
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

describe("토스 IP 거절 WASM 엔진 가짜 시계 검증", () => {
  test("403 access_denied 이후 가짜 시계를 진행해도 자동 재시도가 없고 retry_key로만 1회 재시도한다", async () => {
    let blockIp = true;
    const fetchedPaths: string[] = [];
    const events: EngineEvent[] = [];

    engine = EngineHandle.withCapabilities(Date.now(), 5_000, false, true);
    host = new EngineHost(
      {
        engine,
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test/socket" },
        bridges: { kis: null, toss: { port: 43123, ticket: "synth-ticket" } },
        fetch: async (url) => {
          const path = new URL(url).pathname.replace(/^\/toss\/rest/, "");
          fetchedPaths.push(path);
          if (path === "/oauth2/token") {
            return blockIp
              ? { status: 403, text: async () => IP_DENIED_BODY }
              : { status: 200, text: async () => TOKEN_OK_BODY };
          }
          if (path === "/api/v1/accounts") {
            return { status: 200, text: async () => ACCOUNTS_OK_BODY };
          }
          return { status: 404, text: async () => "{}" };
        },
        openSocket: (url, protocols) => new FakeSocket(url, protocols),
        now: () => Date.now(),
        setTimer: (run, ms) => setTimeout(run, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        beforeOrderSend: async () => true,
      },
      (event) => events.push(event),
      () => undefined,
    );

    host.command({
      type: "add_key",
      id: TOSS_KEY_ID,
      key: {
        broker: "toss",
        label: "토스 계좌",
        appKey: "SYNTH-TOSS-CLIENT-ID",
        appSecret: "SYNTH-TOSS-CLIENT-SECRET",
      },
    });
    await flushMicrotasks();

    expect(fetchedPaths).toEqual(["/oauth2/token"]);
    expect(events).toContainEqual({
      type: "key",
      key: TOSS_KEY_ID,
      view: { type: "blocked", reason: "ip_blocked", sinceMs: START_MS },
    });

    for (const minutes of [1, 5, 15, 60]) {
      await vi.advanceTimersByTimeAsync(minutes * 60_000);
      await flushMicrotasks();
    }
    expect(fetchedPaths).toEqual(["/oauth2/token"]);

    blockIp = false;
    host.command({ type: "retry_key", id: TOSS_KEY_ID });
    await flushMicrotasks();

    expect(fetchedPaths.filter((path) => path === "/oauth2/token")).toHaveLength(2);
    expect(events).toContainEqual({
      type: "key",
      key: TOSS_KEY_ID,
      view: { type: "ready" },
    });
  });
});
