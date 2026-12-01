import { describe, expect, it } from "vitest";
import type { BarsPage } from "../../../api/generated/BarsPage";
import { fetchMinute, type PageSource, type StockProgress } from "./fetch";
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

describe("분봉 받기", () => {
  it("범위 시작보다 오래된 쪽이 나오면 멈추고 범위 안 봉만 오름차순으로 모은다", async () => {
    const times = Array.from({ length: 10 }, (_, i) => DAY - 3 * 86_400 + i * 86_400);
    const { source, asked } = pagesOf(times, 3);
    const progress: StockProgress[] = [];
    const [stock] = await fetchMinute(["005930"], "60m", { from: "2026-11-02", to: "2026-11-05" }, source, new AbortController().signal, (p) => progress.push(p));
    expect(Array.from(stock!.t)).toEqual(times.filter((t) => t >= DAY && t < DAY + 4 * 86_400));
    expect(asked).toHaveLength(3);
    expect(progress.at(-1)).toMatchObject({ code: "005930", state: "done", pages: 3, bars: 4 });
  });

  it("한 종목이 실패해도 나머지를 받고 실패를 진행률에 적는다", async () => {
    const { source } = pagesOf([DAY + 3600], 5);
    const progress: StockProgress[] = [];
    const loaded = await fetchMinute(["999999", "005930"], "60m", { from: "2026-11-02", to: "2026-11-02" }, source, new AbortController().signal, (p) => progress.push(p));
    expect(loaded.map((s) => s.code)).toEqual(["005930"]);
    expect(progress.find((p) => p.code === "999999")).toMatchObject({ state: "failed", message: "없는 종목" });
  });
});
