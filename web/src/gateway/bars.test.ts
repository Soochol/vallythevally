import { describe, expect, test } from "vitest";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import { ApiRequestError } from "../api/http";
import { GatewayBars } from "./bars";

function harness(replies: GatewayOutcome[]) {
  const calls: GatewayCall[] = [];
  const bars = new GatewayBars({ call: async (call) => (calls.push(call), replies.shift()!) });
  return { bars, calls };
}

const bar = (t: number, closeCenti: number) => ({ t, openCenti: 7_000_000, highCenti: 7_200_000, lowCenti: 6_900_000, closeCenti, volume: 1000 });

describe("내 키 봉 폴백", () => {
  test("첫 쪽은 커서 없이 묻고, 다음 쪽은 받은 연속 키로 묻는다", async () => {
    const { bars, calls } = harness([
      { status: "ok", reply: { type: "bars", bars: [bar(100, 7_050_000), bar(200, 7_100_000)], next: "k1", unknownSymbol: false } },
      { status: "ok", reply: { type: "bars", bars: [bar(50, 7_000_000)], next: null, unknownSymbol: false } },
    ]);
    const first = await bars.page({ symbol: "005930", venue: "combined", period: "D" });
    expect(first).toMatchObject({ bars: [{ t: 100, c: 70500 }, { t: 200, c: 71000 }], nextBefore: 100, current: null });
    const second = await bars.page({ symbol: "005930", venue: "combined", period: "D", before: 100 });
    expect(second.nextBefore).toBeNull();
    expect(calls.map((call) => (call.type === "bars" ? call.cursor : "?"))).toEqual([null, "k1"]);
  });

  test("모르는 커서·통합 아닌 지수·실패는 폴백 실패로 알린다", async () => {
    const { bars, calls } = harness([{ status: "err", error: { code: "rate_limited", retryAfterMs: null } } as unknown as GatewayOutcome]);
    await expect(bars.page({ symbol: "005930", venue: "combined", period: "D", before: 999 })).rejects.toBeInstanceOf(ApiRequestError);
    await expect(bars.page({ symbol: "KOSPI", venue: null, period: "D" })).rejects.toBeInstanceOf(ApiRequestError);
    await expect(bars.page({ symbol: "005930", venue: "krx", period: "D" })).rejects.toMatchObject({ code: "kiwoom_unavailable" });
    expect(calls).toHaveLength(1);
  });
});
