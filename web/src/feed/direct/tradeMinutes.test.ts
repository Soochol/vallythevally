import { describe, expect, test } from "vitest";
import type { FrameKind } from "../../api/generated/contract/FrameKind";
import type { MinuteBars } from "../../api/generated/contract/MinuteBars";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import { MINUTE_MS, TradeMinutes } from "./tradeMinutes";

const MIN = 1_700_000_040_000;
const print = (atMs: number, price: number, quantity = 1): TradePrint => ({ atMs, price, quantity, side: "buy", venue: "krx" });

function rig() {
  const frames: { kind: FrameKind; data: MinuteBars }[] = [];
  return { minutes: new TradeMinutes((kind, data) => frames.push({ kind, data })), frames };
}

describe("체결로 만드는 진행 중 1분봉", () => {
  test("첫 체결 바로 뒤가 coveredFromMs이고, 첫 분도 봉으로 낸다", () => {
    const r = rig();
    r.minutes.push([print(MIN + 30_000, 100, 4), print(MIN + 40_000, 103, 1)]);
    expect(r.frames).toEqual([{ kind: "snapshot", data: { coveredFromMs: MIN + 30_001, bars: [{ startMs: MIN, open: 100, high: 103, low: 100, close: 103, volume: 5 }] } }]);
  });

  test("분 경계의 체결은 새 봉을 열고 delta에는 바뀐 분만 싣는다", () => {
    const r = rig();
    r.minutes.push([print(MIN + 59_999, 100)]);
    r.minutes.push([print(MIN + MINUTE_MS, 101), print(MIN + MINUTE_MS + 1, 102)]);
    expect(r.frames[1]).toEqual({ kind: "delta", data: { coveredFromMs: MIN + MINUTE_MS, bars: [{ startMs: MIN + MINUTE_MS, open: 101, high: 102, low: 101, close: 102, volume: 2 }] } });
  });

  test("체결이 없는 분은 봉을 만들지 않는다", () => {
    const r = rig();
    r.minutes.push([print(MIN + 1_000, 100)]);
    r.minutes.push([print(MIN + 3 * MINUTE_MS + 1_000, 110)]);
    expect(r.frames[1]!.data.bars.map((bar) => bar.startMs)).toEqual([MIN + 3 * MINUTE_MS]);
  });

  test("늦게 온 같은 분 체결은 고저·거래량만 바꾸고 종가는 최신 체결을 지킨다", () => {
    const r = rig();
    r.minutes.push([print(MIN + 50_000, 100)]);
    r.minutes.push([print(MIN + MINUTE_MS + 1_000, 101)]);
    r.minutes.push([print(MIN + 20_000, 120, 3)]);
    expect(r.frames[2]!.data.bars).toEqual([{ startMs: MIN, open: 100, high: 120, low: 100, close: 100, volume: 4 }]);
  });

  test("첫 체결의 분보다 이른 분의 체결은 버린다", () => {
    const r = rig();
    r.minutes.push([print(MIN, 100)]);
    r.minutes.push([print(MIN - 1_000, 999)]);
    expect(r.frames).toHaveLength(1);
  });

  test("닫으면 더 내지 않는다", () => {
    const r = rig();
    r.minutes.close();
    r.minutes.push([print(MIN + 1_000, 100)]);
    expect(r.frames).toEqual([]);
  });
});
