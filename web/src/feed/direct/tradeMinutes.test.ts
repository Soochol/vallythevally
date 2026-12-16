import { describe, expect, test } from "vitest";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { FrameKind } from "../../api/generated/contract/FrameKind";
import type { MinuteBars } from "../../api/generated/contract/MinuteBars";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import type { PastBars } from "./pastBars";
import { MINUTE_MS, SEED_TIMEOUT_MS, TradeMinutes } from "./tradeMinutes";

const MIN = 1_700_000_040_000;
const print = (atMs: number, price: number, quantity = 1): TradePrint => ({ atMs, price, quantity, side: "buy", venue: "krx" });
const page = (current: BarsPage["current"], asOf?: number): BarsPage => ({ symbol: "005930", venue: "combined", period: "1m", bars: [], current, nextBefore: null, seq: null, ...(asOf === undefined ? {} : { asOf }) });
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function rig(answer: (() => Promise<BarsPage>) | null = null) {
  const frames: { kind: FrameKind; data: MinuteBars }[] = [];
  const queries: unknown[] = [];
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const past: PastBars = (query) => {
    queries.push(query);
    return answer ? answer() : Promise.resolve(page(null));
  };
  const minutes = new TradeMinutes("005930", {
    past,
    now: () => MIN + 5_000,
    emit: (kind, data) => frames.push({ kind, data }),
    setTimer: (run, ms) => {
      const timer = { at: ms, run, live: true };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => ((handle as { live: boolean }).live = false),
  });
  return { minutes, frames, queries, timers };
}

describe("체결로 만드는 진행 중 1분봉", () => {
  test("씨앗이 있으면 그 분을 바탕으로 두고 coveredFromMs는 그 분의 시작이다", async () => {
    const r = rig(() => Promise.resolve(page({ t: MIN / 1000, o: 100, h: 110, l: 95, c: 105, v: 1_000 }, MIN / 1000 + 10)));
    expect(r.queries).toEqual([{ symbol: "005930", venue: "combined", period: "1m", limit: 60 }]);
    await flush();
    expect(r.frames).toEqual([{ kind: "snapshot", data: { coveredFromMs: MIN, bars: [{ startMs: MIN, open: 100, high: 110, low: 95, close: 105, volume: 1_000 }] } }]);
    r.minutes.push([print(MIN + 10_000, 120, 5), print(MIN + 10_001, 90, 2), print(MIN + 20_000, 101, 3)]);
    expect(r.frames[1]).toEqual({ kind: "delta", data: { coveredFromMs: MIN, bars: [{ startMs: MIN, open: 100, high: 110, low: 90, close: 101, volume: 1_005 }] } });
  });

  test("씨앗을 받은 서버 시각 이전의 체결은 더하지 않는다", async () => {
    const r = rig(() => Promise.resolve(page({ t: MIN / 1000, o: 100, h: 110, l: 95, c: 105, v: 1_000 }, MIN / 1000 + 10)));
    await flush();
    r.minutes.push([print(MIN + 9_999, 500, 7), print(MIN + 10_000, 500, 7)]);
    expect(r.frames).toHaveLength(1);
  });

  test("씨앗이 없으면 첫 체결의 다음 분 시작이 coveredFromMs이고, 첫 분도 봉으로 낸다", async () => {
    const r = rig();
    await flush();
    expect(r.frames).toEqual([]);
    r.minutes.push([print(MIN + 30_000, 100, 4), print(MIN + 40_000, 103, 1)]);
    expect(r.frames).toEqual([{ kind: "snapshot", data: { coveredFromMs: MIN + MINUTE_MS, bars: [{ startMs: MIN, open: 100, high: 103, low: 100, close: 103, volume: 5 }] } }]);
  });

  test("분 경계의 체결은 새 봉을 열고 delta에는 바뀐 분만 싣는다", async () => {
    const r = rig();
    await flush();
    r.minutes.push([print(MIN + 59_999, 100)]);
    r.minutes.push([print(MIN + MINUTE_MS, 101), print(MIN + MINUTE_MS + 1, 102)]);
    expect(r.frames[1]).toEqual({ kind: "delta", data: { coveredFromMs: MIN + MINUTE_MS, bars: [{ startMs: MIN + MINUTE_MS, open: 101, high: 102, low: 101, close: 102, volume: 2 }] } });
  });

  test("체결이 없는 분은 봉을 만들지 않는다", async () => {
    const r = rig();
    await flush();
    r.minutes.push([print(MIN + 1_000, 100)]);
    r.minutes.push([print(MIN + 3 * MINUTE_MS + 1_000, 110)]);
    expect(r.frames[1]!.data.bars.map((bar) => bar.startMs)).toEqual([MIN + 3 * MINUTE_MS]);
  });

  test("늦게 온 같은 분 체결은 고저·거래량만 바꾸고 종가는 최신 체결을 지킨다", async () => {
    const r = rig();
    await flush();
    r.minutes.push([print(MIN + 50_000, 100)]);
    r.minutes.push([print(MIN + MINUTE_MS + 1_000, 101)]);
    r.minutes.push([print(MIN + 20_000, 120, 3)]);
    expect(r.frames[2]!.data.bars).toEqual([{ startMs: MIN, open: 100, high: 120, low: 100, close: 100, volume: 4 }]);
  });

  test("씨앗 분보다 이른 분의 체결은 버린다", async () => {
    const r = rig(() => Promise.resolve(page({ t: MIN / 1000, o: 100, h: 100, l: 100, c: 100, v: 1 }, 1)));
    await flush();
    r.minutes.push([print(MIN - 1_000, 999)]);
    expect(r.frames).toHaveLength(1);
  });

  test("같은 시간대의 확정 1분봉도 씨앗으로 싣고 그 시간대의 시작부터 덮은 것으로 알린다", async () => {
    const hour = MIN - (MIN % 3_600_000);
    const closed = (t: number) => ({ t: t / 1000, o: 100, h: 100, l: 100, c: 100, v: 1 });
    const r = rig(() => Promise.resolve({ ...page(closed(MIN), MIN / 1000 + 10), bars: [closed(hour - MINUTE_MS), closed(hour), closed(MIN - MINUTE_MS)] }));
    await flush();
    expect(r.frames[0]!.data.coveredFromMs).toBe(hour);
    expect(r.frames[0]!.data.bars.map((bar) => bar.startMs)).toEqual([hour, MIN - MINUTE_MS, MIN]);
  });

  test("저장 자료로 받은 봉은 씨앗으로 쓰지 않는다", async () => {
    const saved = { t: MIN / 1000 - 60, o: 100, h: 100, l: 100, c: 100, v: 1 };
    const r = rig(() => Promise.resolve({ ...page(null), bars: [saved], source: "saved" }));
    await flush();
    r.minutes.push([print(MIN + 30_000, 101)]);
    expect(r.frames).toEqual([{ kind: "snapshot", data: { coveredFromMs: MIN + MINUTE_MS, bars: [{ startMs: MIN, open: 101, high: 101, low: 101, close: 101, volume: 1 }] } }]);
  });

  test("씨앗 응답을 기다리는 동안의 체결은 모았다가 첫 snapshot에 함께 낸다", async () => {
    let resolve!: (value: BarsPage) => void;
    const r = rig(() => new Promise<BarsPage>((done) => (resolve = done)));
    r.minutes.push([print(MIN + 20_000, 101)]);
    expect(r.frames).toEqual([]);
    resolve(page({ t: MIN / 1000, o: 100, h: 100, l: 100, c: 100, v: 1 }, MIN / 1000 + 10));
    await flush();
    expect(r.frames).toEqual([{ kind: "snapshot", data: { coveredFromMs: MIN, bars: [{ startMs: MIN, open: 100, high: 101, low: 100, close: 101, volume: 2 }] } }]);
  });

  test("씨앗 요청이 실패하면 씨앗 없이 진행한다", async () => {
    const r = rig(() => Promise.reject(new Error("offline")));
    r.minutes.push([print(MIN + 20_000, 101)]);
    await flush();
    expect(r.frames[0]).toEqual({ kind: "snapshot", data: { coveredFromMs: MIN + MINUTE_MS, bars: [{ startMs: MIN, open: 101, high: 101, low: 101, close: 101, volume: 1 }] } });
  });

  test("씨앗이 시간 안에 오지 않으면 씨앗 없이 진행한다", async () => {
    const r = rig(() => new Promise<BarsPage>(() => undefined));
    r.minutes.push([print(MIN + 20_000, 101)]);
    expect(r.timers[0]!.at).toBe(SEED_TIMEOUT_MS);
    r.timers[0]!.run();
    expect(r.frames).toHaveLength(1);
  });

  test("닫으면 더 내지 않는다", async () => {
    const r = rig();
    await flush();
    r.minutes.close();
    r.minutes.push([print(MIN + 1_000, 100)]);
    expect(r.frames).toEqual([]);
  });
});
