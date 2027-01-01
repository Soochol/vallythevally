/// <reference lib="dom" />
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { WANT_PRIORITY, SeatWants } from "../../feed/seats";
import { EngineHandle, initSync } from "../../wasm/engine/engine.js";
import { EngineHost } from "./host";
import { decodeMarketBatch, joinMarketItems, skimMarketBatch } from "./marketWire";
import { encodeMarketBatch } from "./marketWireEncode.testkit";
import { FakeClock, FakeSocket } from "./testkit";
import type { EngineMarketData, EngineOutput } from "./types";
import { wantedSymbols } from "../symbolDemand";

initSync({ module: readFileSync(new URL("../../wasm/engine/engine_bg.wasm", import.meta.url)) });

function tick(clock: FakeClock, ms: number): number {
  clock.advance(ms);
  return clock.nowMs;
}

function bootWasm(symbols: readonly string[]) {
  const clock = new FakeClock();
  const handle = EngineHandle.withCapabilities(clock.nowMs, 5_000, false, false);
  const keyId = "A".repeat(43);
  const issued = JSON.parse(
    handle.step(
      tick(clock, 10),
      JSON.stringify({
        type: "command",
        value: {
          type: "add_key",
          id: keyId,
          key: { broker: "kiwoom", label: "주", appKey: "K1", appSecret: "S1", accountNo: "50000001-00" },
        },
      }),
    ),
  ) as EngineOutput[];
  const tokenId = (issued[0] as Extract<EngineOutput, { type: "http" }>).value.id;
  handle.step(
    tick(clock, 10),
    JSON.stringify({
      type: "http",
      value: {
        id: tokenId,
        result: {
          type: "answered",
          status: 200,
          body: JSON.stringify({ expires_dt: "20991231235959", token_type: "bearer", token: "TOK", return_code: 0, return_msg: "" }),
        },
      },
    }),
  );
  handle.step(tick(clock, 1), JSON.stringify({ type: "ws_opened", value: { key: keyId } }));
  handle.wsFrame(tick(clock, 1), keyId, JSON.stringify({ trnm: "LOGIN", return_code: 0, return_msg: "" }));
  handle.step(tick(clock, 1), JSON.stringify({ type: "command", value: { type: "want_symbols", symbols } }));
  handle.wsFrame(tick(clock, 1), keyId, JSON.stringify({ trnm: "REG", return_code: 0, return_msg: "" }));
  return { clock, handle, keyId };
}

describe("실제 WASM 교차·SeatWants 정합 (3-W4b)", () => {
  const handles: EngineHandle[] = [];

  afterEach(() => {
    for (const handle of handles.splice(0)) handle.free();
  });

  test("저장된 v4 골든 파일(JSON·BIN)이 decodeMarketBatch와 encodeMarketBatch에 맞고 v1·v2·v3 구형도 읽는다", () => {
    const v4Json = new URL("../../../../crates/engine-wasm/tests/fixtures/market_wire_v4.json", import.meta.url);
    const v4Bin = new URL("../../../../crates/engine-wasm/tests/fixtures/market_wire_v4.bin", import.meta.url);
    const items = JSON.parse(readFileSync(v4Json, "utf8")) as EngineMarketData[];
    const expected = new Uint8Array(readFileSync(v4Bin));
    expect(decodeMarketBatch(expected.buffer.slice(expected.byteOffset, expected.byteOffset + expected.byteLength))).toEqual(items);
    expect(new Uint8Array(encodeMarketBatch(items))).toEqual(expected);
    const v4Refs = skimMarketBatch(expected);
    expect(v4Refs).not.toBeNull();
    expect(decodeMarketBatch(joinMarketItems(v4Refs!))).toEqual(items);

    for (const ver of ["v3", "v2", "v1"] as const) {
      const legacyJson = new URL(`../../../../crates/engine-wasm/tests/fixtures/market_wire_${ver}.json`, import.meta.url);
      const legacyBin = new URL(`../../../../crates/engine-wasm/tests/fixtures/market_wire_${ver}.bin`, import.meta.url);
      const legacyItems = JSON.parse(readFileSync(legacyJson, "utf8")) as EngineMarketData[];
      const legacyBytes = new Uint8Array(readFileSync(legacyBin));
      expect(decodeMarketBatch(legacyBytes.buffer.slice(legacyBytes.byteOffset, legacyBytes.byteOffset + legacyBytes.byteLength))).toEqual(legacyItems);
      const legacyRefs = skimMarketBatch(legacyBytes);
      expect(legacyRefs).not.toBeNull();
      expect(decodeMarketBatch(joinMarketItems(legacyRefs!))).toEqual(legacyItems);
    }
  });

  test("EngineHost+EngineHandle에 키움 체결·호가·프로그램·거래원 프레임을 넣으면 step JSON 경로와 같은 MarketData가 디코드된다", async () => {
    const frames = [
      JSON.stringify({
        trnm: "REAL",
        data: [{ type: "0B", item: "005930_AL", values: { "20": "093001", "10": "+71200", "15": "+3", "13": "100", "11": "0", "228": "112.34", "851": "9395", "9081": "KRX" } }],
      }),
      JSON.stringify({
        trnm: "REAL",
        data: [{ type: "0D", item: "005930_AL", values: { "21": "093002", "41": "71300", "61": "10", "51": "71200", "71": "20", "121": "500", "125": "600", "291": "+71200", "292": "10", "294": "+200" } }],
      }),
      JSON.stringify({
        trnm: "REAL",
        data: [{ type: "0w", item: "005930_AL", values: { "20": "093003", "10": "71200", "202": "10", "204": "20", "206": "30", "208": "40", "210": "20", "212": "5", "214": "20", "216": "5" } }],
      }),
      JSON.stringify({
        trnm: "REAL",
        data: [{ type: "0F", item: "005930_AL", values: { "20": "093004", "301": "001", "302": "한국", "303": "100", "304": "10", "401": "002", "402": "미래", "403": "200", "404": "20", "261": "-5", "262": "2" } }],
      }),
    ];

    const stepRig = bootWasm(["005930"]);
    handles.push(stepRig.handle);
    const expected: EngineMarketData[] = [];
    for (const frame of frames) {
      const outputs = JSON.parse(
        stepRig.handle.step(tick(stepRig.clock, 10), JSON.stringify({ type: "ws_frame", value: { key: stepRig.keyId, text: frame } })),
      ) as { type: string; value: { type: string; data?: EngineMarketData[] } }[];
      for (const out of outputs) {
        if (out.type === "event" && out.value.type === "market" && out.value.data) expected.push(...out.value.data);
      }
    }

    const hostClock = new FakeClock();
    const hostHandle = EngineHandle.withCapabilities(hostClock.nowMs, 5_000, false, false);
    handles.push(hostHandle);
    const sockets: FakeSocket[] = [];
    const actual: EngineMarketData[] = [];
    const host = new EngineHost(
      {
        engine: hostHandle,
        endpoints: { restUrl: "https://rest.synthetic.test", wsUrl: "wss://ws.synthetic.test" },
        beforeOrderSend: async () => true,
        fetch: async (url) =>
          url.endsWith("/oauth2/token")
            ? { status: 200, text: async () => JSON.stringify({ expires_dt: "20991231235959", token_type: "bearer", token: "TOK", return_code: 0, return_msg: "" }) }
            : { status: 200, text: async () => "{}" },
        openSocket: (url) => {
          const s = new FakeSocket(url);
          sockets.push(s);
          return s;
        },
        now: () => hostClock.nowMs,
        setTimer: hostClock.setTimer,
        clearTimer: hostClock.clearTimer,
      },
      () => undefined,
      (batch) => {
        const refs = skimMarketBatch(batch);
        expect(refs).not.toBeNull();
        actual.push(...decodeMarketBatch(joinMarketItems(refs!))!);
      },
    );
    const keyId = "A".repeat(43);
    host.command({ type: "add_key", id: keyId, key: { broker: "kiwoom", label: "주", appKey: "K1", appSecret: "S1", accountNo: "50000001-00" } });
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
    const socket = sockets[0]!;
    socket.open();
    socket.receive(JSON.stringify({ trnm: "LOGIN", return_code: 0, return_msg: "" }));
    host.command({ type: "want_symbols", symbols: ["005930"] });
    socket.receive(JSON.stringify({ trnm: "REG", return_code: 0, return_msg: "" }));
    for (const frame of frames) {
      hostClock.advance(10);
      socket.receive(frame);
    }
    expect(actual).toEqual(expected);
    expect(actual.some((item) => item.type === "quote")).toBe(true);
    expect(actual.filter((item) => item.type === "expected").map((item) => [item.symbol, item.state.price, item.state.previousClose])).toEqual([["005930", 71_200, 71_000]]);
    host.dispose();
  });

  test("SeatWants가 내보내는 주식·지수 종목 문자열은 WASM 엔진 MarketData.symbol과 정확히 일치한다", () => {
    const sent: (readonly string[])[] = [];
    const clock = new FakeClock();
    const wants = new SeatWants((demand) => sent.push(wantedSymbols(demand)), { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    wants.add("005930", WANT_PRIORITY.trades);
    wants.add("IDX:001", WANT_PRIORITY.other);
    clock.advance(100);
    expect(sent).toHaveLength(1);
    const symbols = sent[0]!;

    const rig = bootWasm(symbols);
    handles.push(rig.handle);

    const tradeFlags = rig.handle.wsFrame(
      tick(rig.clock, 10),
      rig.keyId,
      JSON.stringify({ trnm: "REAL", data: [{ type: "0B", item: "005930_AL", values: { "20": "093001", "10": "+71200", "15": "+3", "13": "100", "11": "0", "9081": "KRX" } }] }),
    );
    expect(tradeFlags).toBe(1);
    const decodedTrade = decodeMarketBatch(joinMarketItems(skimMarketBatch(rig.handle.takeMarket())!))!;
    expect(decodedTrade[0]!.symbol).toBe(symbols.find((s) => s === "005930"));

    const idxFrame = JSON.stringify({
      trnm: "REAL",
      data: [{ type: "0J", item: "001", values: { "20": "093001", "10": "+2650.12", "11": "+12.30", "12": "+0.47", "15": "+1000", "13": "250000" } }],
    });
    const idxAt = tick(rig.clock, 10);
    const idxStep = JSON.parse(
      rig.handle.step(
        idxAt,
        JSON.stringify({
          type: "ws_frame",
          value: {
            key: rig.keyId,
            text: idxFrame,
          },
        }),
      ),
    ) as { type: string; value: { type: string; data?: EngineMarketData[] } }[];
    const idxExpected = idxStep.find((out) => out.type === "event" && out.value.type === "market")?.value.data;
    expect(idxExpected?.[0]?.symbol).toBe(symbols.find((s) => s === "IDX:001"));

    const idxFlags = rig.handle.wsFrame(idxAt, rig.keyId, idxFrame);
    expect(idxFlags).toBe(1);
    const idxRefs = skimMarketBatch(rig.handle.takeMarket());
    expect(idxRefs).not.toBeNull();
    expect(idxRefs!.map((ref) => [ref.symbol, ref.coalesceKey])).toEqual([["IDX:001", "index|IDX:001"]]);
    expect(decodeMarketBatch(joinMarketItems(idxRefs!))).toEqual(idxExpected);
  });

  test.skipIf(process.env.TIKK_BENCH !== "1")("한 프로세스 벤치: 1만 프레임 옛 길(JSON+TS인코더) 대 새 길(wsFrame+skim+join)", () => {
    const N = 10_000;
    const frame = JSON.stringify({
      trnm: "REAL",
      data: [{ type: "0B", item: "005930_AL", values: { "20": "093001", "10": "+71200", "15": "+3", "13": "100", "11": "0", "9081": "KRX" } }],
    });

    const oldRig = bootWasm(["005930"]);
    handles.push(oldRig.handle);
    const tOld0 = performance.now();
    for (let i = 0; i < N; i += 1) {
      const reply = oldRig.handle.step(oldRig.clock.nowMs + i, JSON.stringify({ type: "ws_frame", value: { key: oldRig.keyId, text: frame } }));
      const outputs = JSON.parse(reply) as { type: string; value: { type: string; data?: EngineMarketData[] } }[];
      for (const out of outputs) {
        if (out.type === "event" && out.value.type === "market" && out.value.data) encodeMarketBatch(out.value.data);
      }
    }
    const oldMs = performance.now() - tOld0;

    const newRig = bootWasm(["005930"]);
    handles.push(newRig.handle);
    const tNew0 = performance.now();
    for (let i = 0; i < N; i += 1) {
      const flags = newRig.handle.wsFrame(newRig.clock.nowMs + i, newRig.keyId, frame);
      if ((flags & 1) !== 0) {
        const refs = skimMarketBatch(newRig.handle.takeMarket());
        if (refs) joinMarketItems(refs);
      }
    }
    const newMs = performance.now() - tNew0;
    console.log(`MARKET_WIRE_BENCH frames=${N} oldMs=${oldMs.toFixed(1)} newMs=${newMs.toFixed(1)} ratio=${(oldMs / Math.max(0.01, newMs)).toFixed(2)}x`);
    expect(newMs).toBeLessThan(oldMs);
  });
});
