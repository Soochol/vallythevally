import { describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "../../../api/http";
import type { Bar } from "../../../api/generated/Bar";
import type { JournalTrade } from "../journalTypes";
import { PATH_BEFORE_MINUTES, barsUnavailable, fetchTradeBars, planBarRequests, runBarQueue, type BarPorts, type BarRequest } from "./minuteBars";
import { minuteStamp } from "./ruleEngine";

const trade = (code: string, entryDay: string, exitDay: string, entryMin = 540, exitMin = 930) =>
  ({ code, venue: "krx", entryDay, exitDay, entryMin, exitMin }) as JournalTrade;

const bar = (iso: string): Bar => ({ t: Date.parse(iso) / 1000, o: 1, h: 1, l: 1, c: 1, v: 1 }) as Bar;

const request = (exitDay: string, from: number, to = minuteStamp(exitDay, 930)): BarRequest => ({ key: "k", code: "005930", venue: "krx", exitDay, from, to });

const combinedSession = (day: string): Bar[] => Array.from({ length: 720 }, (_, index) => bar(new Date(Date.parse(`${day}T08:00:00+09:00`) + index * 60_000).toISOString()));

const serverPage = (held: readonly Bar[]) => vi.fn(async (query: { limit?: number; before?: number }) => {
  const older = held.filter((item) => query.before === undefined || item.t < query.before);
  const bars = older.slice(-(query.limit ?? 500));
  return { bars, nextBefore: older.length > bars.length ? bars[0]!.t : null };
});

describe("봉 받기 계획", () => {
  it("같은 종목의 같은 날 매매는 한 번만 받고, 가장 이른 산 시각의 조금 앞까지 받는다", () => {
    const plan = planBarRequests([trade("005930", "2026-07-20", "2026-07-20", 600), trade("005930", "2026-07-20", "2026-07-20", 540)]);
    expect(plan.requests.map((item) => item.from)).toEqual([minuteStamp("2026-07-20", 540) - PATH_BEFORE_MINUTES]);
  });

  it("상한을 넘으면 최근 매매부터 남기고 빠진 매매를 센다", () => {
    const plan = planBarRequests([
      trade("005930", "2026-07-01", "2026-07-01"),
      trade("005930", "2026-07-03", "2026-07-03"),
      trade("000660", "2026-07-02", "2026-07-02"),
    ], 2);
    expect(plan.requests.map((item) => item.exitDay)).toEqual(["2026-07-03", "2026-07-02"]);
    expect(plan.cappedTradeCount).toBe(1);
  });

  it("지난 날은 날짜로 건너뛰고, 산 시각까지 이어서 받는다", async () => {
    const jump = vi.fn()
      .mockResolvedValueOnce({ bars: [bar("2026-07-21T00:00:00Z")], nextBefore: 77 })
      .mockResolvedValueOnce({ bars: [bar("2026-07-20T00:00:00Z")], nextBefore: 33 });
    const latest = vi.fn();
    const bars = await fetchTradeBars(request("2026-07-21", minuteStamp("2026-07-20", 540)), "2026-07-25", new AbortController().signal, { jump, latest } as unknown as BarPorts);
    expect(bars.map((item) => [item.day, item.minutes])).toEqual([["2026-07-20", 540], ["2026-07-21", 540]]);
    expect(jump.mock.calls.map(([query]) => [query.date, query.before])).toEqual([["2026-07-21", Date.parse("2026-07-21T15:31:00+09:00") / 1000], ["2026-07-21", 77]]);
    expect(latest).not.toHaveBeenCalled();
  });

  it("오늘 매매는 최신 페이지를 받는다", async () => {
    const jump = vi.fn();
    const latest = vi.fn().mockResolvedValue({ bars: [], nextBefore: null });
    await fetchTradeBars(request("2026-07-25", 0), "2026-07-25", new AbortController().signal, { jump, latest } as unknown as BarPorts);
    expect(latest).toHaveBeenCalledOnce();
    expect(jump).not.toHaveBeenCalled();
  });
});

describe("실제 길이의 분봉", () => {
  const held = [...combinedSession("2026-07-17"), ...combinedSession("2026-07-20"), ...combinedSession("2026-07-21")];
  const read = async (trades: readonly JournalTrade[]) => {
    const jump = serverPage(held);
    const [planned] = planBarRequests(trades).requests;
    const bars = await fetchTradeBars(planned!, "2026-07-25", new AbortController().signal, { jump, latest: vi.fn() } as unknown as BarPorts);
    return { bars, calls: jump.mock.calls.length };
  };
  const at = (day: string, minutes: number) => ({ day, minutes });

  it("당일 매매는 산 시각부터 판 시각까지 한 번에 받는다", async () => {
    const { bars, calls } = await read([trade("005930", "2026-07-20", "2026-07-20", 545, 920)]);
    expect(calls).toBe(1);
    expect(bars.at(-1)).toMatchObject(at("2026-07-20", 920));
    expect(bars.some((item) => item.day === "2026-07-20" && item.minutes === 545)).toBe(true);
  });

  it("전날 산 매매도 한 번에 받는다", async () => {
    const { bars, calls } = await read([trade("005930", "2026-07-20", "2026-07-21", 900, 600)]);
    expect(calls).toBe(1);
    expect(minuteStamp(bars[0]!.day, bars[0]!.minutes)).toBeLessThanOrEqual(minuteStamp("2026-07-20", 900));
  });
});

describe("봉 받기 순서", () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ ...request("2026-07-01", 0), key: String(index) }));

  it("한꺼번에 둘까지만 받는다", async () => {
    let running = 0;
    let peak = 0;
    await runBarQueue(many(6), async () => {
      running += 1;
      peak = Math.max(peak, running);
      await Promise.resolve();
      running -= 1;
    }, new AbortController().signal);
    expect(peak).toBe(2);
  });

  it("실패하면 새 요청을 멈추고 알린다", async () => {
    const load = vi.fn().mockRejectedValue(new Error("down"));
    await expect(runBarQueue(many(6), load, new AbortController().signal)).rejects.toThrow("down");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("취소하면 남은 요청을 보내지 않는다", async () => {
    const controller = new AbortController();
    const load = vi.fn(async () => controller.abort());
    await runBarQueue(many(6), load, controller.signal);
    expect(load.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("없는 종목은 실패가 아니라 봉 없음이다", () => {
    expect(barsUnavailable(new ApiRequestError("not_found", ""))).toBe(true);
    expect(barsUnavailable(new Error("x"))).toBe(false);
  });
});
