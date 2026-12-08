import { describe, expect, test } from "vitest";
import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import { ApiRequestError } from "../api/http";
import { GatewayBars, MAX_SEEK_PAGES } from "./bars";
import { GatewayUnanswered } from "./client";

function harness(replies: GatewayOutcome[]) {
  const calls: GatewayCall[] = [];
  const bars = new GatewayBars({ call: async (call) => (calls.push(call), replies.shift()!) });
  return { bars, calls };
}

const bar = (t: number, closeCenti: number) => ({ t, openCenti: 7_000_000, highCenti: 7_200_000, lowCenti: 6_900_000, closeCenti, volume: 1000 });
const page = (bars: ReturnType<typeof bar>[], next: string | null, current: ReturnType<typeof bar> | null = null): GatewayOutcome => ({ status: "ok", reply: { type: "bars", bars, current, next, unknownSymbol: false } });

describe("내 키 봉 폴백", () => {
  test("첫 쪽은 커서 없이 묻고 진행 봉은 current로, 다음 쪽은 받은 연속 키로 묻는다", async () => {
    const { bars, calls } = harness([page([bar(100, 7_050_000), bar(200, 7_100_000)], "k1", bar(300, 7_150_000)), page([bar(50, 7_000_000)], null)]);
    const first = await bars.page({ symbol: "005930", venue: "combined", period: "D" });
    expect(first).toMatchObject({ bars: [{ t: 100, c: 70500 }, { t: 200, c: 71000 }], current: { t: 300, c: 71500 }, nextBefore: 100 });
    const second = await bars.page({ symbol: "005930", venue: "combined", period: "D", before: 100 });
    expect(second).toMatchObject({ nextBefore: null, current: null });
    expect(calls.map((call) => (call.type === "bars" ? call.cursor : "?"))).toEqual([null, "k1"]);
  });

  test("운영자 키로 받은 쪽 다음의 과거 스크롤은 처음부터 연속 조회를 따라가 before보다 이전 봉을 찾는다", async () => {
    const { bars, calls } = harness([page([bar(400, 1), bar(500, 1)], "k1"), page([bar(250, 1), bar(300, 1)], "k2")]);
    const older = await bars.page({ symbol: "005930", venue: "combined", period: "D", before: 350 });
    expect(older.bars.map((item) => item.t)).toEqual([250, 300]);
    expect(older.nextBefore).toBe(250);
    expect(calls.map((call) => (call.type === "bars" ? call.cursor : "?"))).toEqual([null, "k1"]);
  });

  test("지수와 실패는 폴백 실패로 알린다", async () => {
    const { bars, calls } = harness([{ status: "err", error: { code: "rate_limited", retryAfterMs: null } } as unknown as GatewayOutcome]);
    await expect(bars.page({ symbol: "KOSPI", venue: null, period: "D" })).rejects.toBeInstanceOf(ApiRequestError);
    await expect(bars.page({ symbol: "005930", venue: "krx", period: "D" })).rejects.toMatchObject({ code: "kiwoom_unavailable" });
    expect(calls).toHaveLength(1);
  });

  test("찾기 쪽을 다 써도 더 이전 쪽이 있으면 같은 before로 이어 묻게 한다", async () => {
    const replies = Array.from({ length: MAX_SEEK_PAGES }, (_, index) => page([bar(900 + index, 1)], `k${index + 1}`));
    const { bars, calls } = harness([...replies, page([bar(100, 1)], null)]);
    const empty = await bars.page({ symbol: "005930", venue: "combined", period: "1m", before: 500 });
    expect(empty).toMatchObject({ bars: [], nextBefore: 500, seeking: true });
    const deeper = await bars.page({ symbol: "005930", venue: "combined", period: "1m", before: 500 });
    expect(deeper.bars.map((item) => item.t)).toEqual([100]);
    expect(calls.at(-1)).toMatchObject({ cursor: `k${MAX_SEEK_PAGES}` });
  });

  test("게이트웨이 한도와 무응답은 재시도 시각과 network로 알린다", async () => {
    const { bars } = harness([{ status: "err", error: { code: "rate_limited", retryAtMs: 1_700_000_000_500, manualActionRequired: false } }]);
    await expect(bars.page({ symbol: "005930", venue: "krx", period: "D" })).rejects.toMatchObject({ code: "kiwoom_unavailable", reason: "rate_limited", retryAt: 1_700_000_001 });
    const silent = new GatewayBars({ call: async () => Promise.reject(new GatewayUnanswered(true)) });
    await expect(silent.page({ symbol: "005930", venue: "krx", period: "D" })).rejects.toMatchObject({ code: "network" });
  });

  test("게이트웨이 오류 코드는 원인별 사유와 문장으로 보존한다", async () => {
    const failures = async (error: Record<string, unknown>) => {
      const { bars } = harness([{ status: "err", error } as unknown as GatewayOutcome]);
      return bars.page({ symbol: "005930", venue: "krx", period: "D" }).catch((x: unknown) => x);
    };
    expect(await failures({ code: "broker_unavailable", retryAtMs: 1_700_000_000_500, manualActionRequired: false })).toMatchObject({ code: "kiwoom_unavailable", reason: "upstream_maintenance", retryAt: 1_700_000_001 });
    expect(await failures({ code: "not_connected", manualActionRequired: false })).toMatchObject({ reason: "not_connected", message: expect.stringContaining("연결되어 있지 않습니다") });
    expect(await failures({ code: "token_invalid", manualActionRequired: false })).toMatchObject({ reason: "token_invalid", message: expect.stringContaining("만료") });
    expect(await failures({ code: "auth_blocked", manualActionRequired: true })).toMatchObject({ reason: "auth_blocked", manualActionRequired: false, message: expect.stringContaining("차단") });
    expect(await failures({ code: "unknown", manualActionRequired: false })).toMatchObject({ code: "kiwoom_unavailable", reason: null, message: "운영자 키로 봉을 받지 못했고 내 키로도 받지 못했습니다" });
  });
});
