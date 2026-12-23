import { describe, expect, it, vi } from "vitest";
import * as backtestApi from "../../../api/backtest";
import * as barsApi from "../../../api/bars";
import type { BarsPage } from "../../../api/generated/BarsPage";
import { ApiRequestError } from "../../../api/http";
import { apiPages, apiVi, fetchMinute, type PageSource, type StockProgress, type ViSource } from "./fetch";
import { kstStartSeconds } from "./limits";

const DAY = kstStartSeconds("2026-11-02");
const bar = (t: number) => ({ t, o: 1, h: 1, l: 1, c: t, v: 1 });

function pagesOf(times: number[], size: number): { source: PageSource; asked: (number | undefined)[] } {
  const asked: (number | undefined)[] = [];
  const source: PageSource = async (code, _period, before) => {
    asked.push(before);
    if (code === "999999") throw new Error("없는 종목");
    const older = times.filter((t) => before === undefined || t < before);
    const bars = older.slice(-size).map(bar);
    const rest = older.length - bars.length;
    return { symbol: code, venue: "krx", period: "60m", bars, current: null, nextBefore: rest > 0 ? bars[0]!.t : null, seq: null } as BarsPage;
  };
  return { source, asked };
}

const noVi: ViSource = async (code) => ({ code, covered: [], days: [] });

describe("분봉 받기", () => {
  it("범위 시작보다 오래된 쪽이 나오면 멈추고 범위 안 봉만 오름차순으로 모은다", async () => {
    const times = Array.from({ length: 10 }, (_, i) => DAY - 3 * 86_400 + i * 86_400);
    const { source, asked } = pagesOf(times, 3);
    const progress: StockProgress[] = [];
    const [stock] = await fetchMinute(["005930"], "60m", { from: "2026-11-02", to: "2026-11-05" }, source, new AbortController().signal, (p) => progress.push(p), noVi);
    expect(Array.from(stock!.t)).toEqual(times.filter((t) => t >= DAY && t < DAY + 4 * 86_400));
    expect(asked).toHaveLength(3);
    expect(progress.at(-1)).toMatchObject({ code: "005930", state: "done", pages: 3, bars: 4 });
  });

  it("한 종목이 실패해도 나머지를 받고 실패를 진행률에 적는다", async () => {
    const { source } = pagesOf([DAY + 3600], 5);
    const progress: StockProgress[] = [];
    const loaded = await fetchMinute(["999999", "005930"], "60m", { from: "2026-11-02", to: "2026-11-02" }, source, new AbortController().signal, (p) => progress.push(p), noVi);
    expect(loaded.map((s) => s.code)).toEqual(["005930"]);
    expect(progress.find((p) => p.code === "999999")).toMatchObject({ state: "failed", message: "없는 종목" });
  });

  it("종목마다 VI 구간을 받아 시작·끝 쌍으로 펴고, 기록 일수를 진행률에 적으며, 읽지 못하면 구간 없이 간다", async () => {
    const { source } = pagesOf([DAY + 3600], 5);
    const vi: ViSource = async (code) => {
      if (code === "000660") throw new Error("시세 저장소 없음");
      return { code, covered: ["2026-11-02", "2026-11-03"], days: [{ date: "2026-11-02", intervals: [[DAY + 3600, DAY + 3720], [DAY + 7200, DAY + 7300]] }] };
    };
    const progress: StockProgress[] = [];
    const loaded = await fetchMinute(["005930", "000660"], "60m", { from: "2026-11-02", to: "2026-11-03" }, source, new AbortController().signal, (p) => progress.push(p), vi);
    expect(Array.from(loaded[0]!.vi)).toEqual([DAY + 3600, DAY + 3720, DAY + 7200, DAY + 7300]);
    expect(loaded[1]!.vi.length).toBe(0);
    expect(progress.filter((p) => p.state === "done").map((p) => [p.code, p.viDays ?? null, p.message ?? null])).toEqual([
      ["005930", 2, null],
      ["000660", null, "VI 기록을 읽지 못해 VI 구간 없이 돕니다: 시세 저장소 없음"],
    ]);
  });

  it("apiPages와 apiVi는 429 retryAt 뒤 재시도해 성공하고 3연속 실패하면 예외를 던진다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const limited = () => new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });
    const ac = new AbortController();
    try {
      let pageCalls = 0;
      vi.spyOn(barsApi, "fetchBarsPage").mockImplementation(async () => {
        pageCalls += 1;
        if (pageCalls === 1) throw limited();
        return { symbol: "005930", venue: "krx", period: "60m", bars: [bar(DAY)], current: null, nextBefore: null, seq: null };
      });
      const p1 = apiPages("005930", "60m", undefined, ac.signal);
      await vi.advanceTimersByTimeAsync(3_500);
      expect((await p1).bars).toHaveLength(1);
      expect(pageCalls).toBe(2);

      let viCalls = 0;
      vi.spyOn(backtestApi, "fetchBacktestVi").mockImplementation(async () => {
        viCalls += 1;
        if (viCalls === 1) throw limited();
        return { code: "005930", covered: ["2026-11-02"], days: [] };
      });
      const p2 = apiVi("005930", { from: "2026-11-02", to: "2026-11-02" }, ac.signal);
      await vi.advanceTimersByTimeAsync(3_500);
      expect((await p2).covered).toEqual(["2026-11-02"]);
      expect(viCalls).toBe(2);

      let failCalls = 0;
      vi.spyOn(barsApi, "fetchBarsPage").mockImplementation(async () => {
        failCalls += 1;
        throw limited();
      });
      const p3 = apiPages("005930", "60m", undefined, ac.signal).catch((e: unknown) => e);
      for (let i = 0; i < 3; i += 1) await vi.advanceTimersByTimeAsync(3_500);
      expect(failCalls).toBe(3);
      expect(await p3).toBeInstanceOf(ApiRequestError);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});
