import { describe, expect, test, vi } from "vitest";
import type { BarsQuery, SeriesKey } from "../../api/bars";
import type { BacktestVi } from "../../api/generated/BacktestVi";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { FetchedPage } from "../barFeed";
import type { IndicatorConfig } from "../settings";
import { type MaterialFeedDeps, MaterialFeeds } from "./materialFeeds";

const at = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const day = (date: string, c = 100): Bar => ({ t: at(`${date}T00:00:00`), o: c, h: c, l: c, c, v: 1 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const page = (bars: Bar[], nextBefore: number | null = null): FetchedPage => ({ symbol: "005930", venue: "krx", period: "D", bars, current: null, nextBefore, seq: 0 });
const NO_VI: BacktestVi = { code: "005930", covered: [], days: [] };

const custom = (series: string[], frames: string[] = []): IndicatorConfig =>
  ({ id: "mine", panel: "p", visible: true, style: { colors: [], width: 1 }, spec: { kind: "custom", indicatorId: "doc", params: {}, definition: { series, frames, plots: [], marks: [], fills: [] } } }) as unknown as IndicatorConfig;

function setup(configs: IndicatorConfig[], options: { bars?: Bar[]; period?: Period; symbol?: string; venue?: SeriesKey["venue"]; pages?: (q: BarsQuery) => Promise<FetchedPage>; vi?: MaterialFeedDeps["fetchVi"]; now?: string } = {}) {
  const state = { bars: options.bars ?? [day("2026-11-09"), day("2026-11-10")], configs, now: at(options.now ?? "2026-11-10T16:00:00"), regularHours: false, viTimes: [] as number[] };
  const fetchPage = vi.fn(options.pages ?? (() => Promise.resolve(page([]))));
  const fetchVi = vi.fn(options.vi ?? (() => Promise.resolve(NO_VI)));
  const changed = vi.fn();
  const feeds = new MaterialFeeds(
    {
      bars: () => state.bars,
      series: (period) => ({ symbol: options.symbol ?? "005930", venue: options.venue === undefined ? "krx" : options.venue, period, ...(state.regularHours ? { regularHours: true } : {}) }),
      period: () => options.period ?? "D",
      configs: () => state.configs,
      viTimes: () => state.viTimes,
      changed,
    },
    { fetchPage, fetchVi, now: () => state.now, tradingHours: () => ({}) },
  );
  const asked = () => fetchPage.mock.calls.map(([q]) => `${q.symbol} ${q.period}${q.before === undefined ? "" : " older"}`);
  return { feeds, state, fetchPage, fetchVi, changed, asked };
}

describe("긴 봉 받기", () => {
  const weeks = [day("2026-11-02", 10), day("2026-11-09", 20), day("2026-11-16", 30)];

  test("새 주에 들면 다시 받고 확정 봉만 넘긴다", async () => {
    const f = setup([custom([], ["1W"])], { pages: () => Promise.resolve(page(weeks)) });
    f.feeds.sync(true);
    await settle();
    f.feeds.sync(false);
    expect(f.asked()).toEqual(["005930 W"]);
    expect(Array.from(f.feeds.frames(f.state.configs)["1W"]!.c)).toEqual([10]);
    f.state.bars = [...f.state.bars, day("2026-11-16")];
    f.state.now = at("2026-11-16T09:00:00");
    f.feeds.sync(false);
    await settle();
    expect(f.asked()).toEqual(["005930 W", "005930 W"]);
    expect(Array.from(f.feeds.frames(f.state.configs)["1W"]!.c)).toEqual([10, 20]);
    expect(f.changed.mock.calls).toEqual([[true], [true]]);
  });

  test("기본 봉 첫 구간의 앞 봉에 닿을 때까지 더 받고 늦은 응답이 빈 차트에 와도 조용하다", async () => {
    const f = setup([custom([], ["1W"])], { pages: (q) => Promise.resolve(q.before === undefined ? page([day("2026-11-09")], at("2026-11-09T00:00:00")) : page([day("2026-11-02")])) , bars: [day("2026-11-03"), day("2026-11-16")], now: "2026-11-16T16:00:00" });
    f.feeds.sync(true);
    await settle();
    expect(f.asked()).toEqual(["005930 W", "005930 W older"]);
    expect(f.feeds.frames(f.state.configs)["1W"]!.t).toHaveLength(2);
    f.state.regularHours = true;
    f.feeds.sync(true);
    f.state.bars = [];
    await settle();
    expect(f.changed).toHaveBeenCalledTimes(2);
  });

  test("못 받으면 결측으로 두고 다음 기회에만 다시 받는다", async () => {
    let fail = true;
    const f = setup([custom([], ["1W"])], { pages: () => (fail ? Promise.reject(new Error("끊김")) : Promise.resolve(page(weeks))) });
    f.feeds.sync(true);
    await settle();
    f.feeds.sync(false);
    f.feeds.sync(false);
    await settle();
    expect(f.fetchPage).toHaveBeenCalledTimes(1);
    expect(f.feeds.frames(f.state.configs)).toEqual({});
    fail = false;
    f.feeds.sync(true);
    await settle();
    expect(f.fetchPage).toHaveBeenCalledTimes(2);
    expect(Object.keys(f.feeds.frames(f.state.configs))).toEqual(["1W"]);
  });

  test("기본 주기보다 길지 않으면 받지 않고, 정규장 전환은 다시 받는다", async () => {
    const f = setup([custom([], ["1D", "1W"])], { pages: () => Promise.resolve(page(weeks)) });
    f.feeds.sync(true);
    await settle();
    expect(f.asked()).toEqual(["005930 W"]);
    f.state.regularHours = true;
    f.feeds.sync(true);
    await settle();
    expect(f.fetchPage.mock.calls.map(([q]) => q.regularHours)).toEqual([undefined, true]);
  });
});

describe("지수 받기", () => {
  test("쓰는 지수만 받고 과거 봉까지 이어 받아 같은 시각에 놓는다", async () => {
    const f = setup([custom(["kosdaq"])], { pages: (q) => Promise.resolve(q.before === undefined ? page([day("2026-11-10", 2)], at("2026-11-10T00:00:00")) : page([day("2026-11-09", 1)])) });
    f.feeds.sync(true);
    await settle();
    await settle();
    expect(f.asked()).toEqual(["IDX:101 D", "IDX:101 D older"]);
    expect(Array.from(f.feeds.column("kosdaq", f.state.bars))).toEqual([1, 2]);
    expect(Array.from(f.feeds.column("kospi", f.state.bars))).toEqual([Number.NaN, Number.NaN]);
  });

  test("받지 못하면 되풀이하지 않고 다음 기회에 다시 받는다", async () => {
    const f = setup([custom(["kospi"])], { pages: () => Promise.reject(new Error("끊김")) });
    f.feeds.sync(true);
    await settle();
    f.feeds.sync(false);
    await settle();
    expect(f.fetchPage).toHaveBeenCalledTimes(1);
    f.feeds.sync(true);
    await settle();
    expect(f.fetchPage).toHaveBeenCalledTimes(2);
  });
});

describe("VI 받기", () => {
  const recorded: BacktestVi = { code: "005930", covered: ["2026-11-09"], days: [{ date: "2026-11-09", intervals: [[at("2026-11-09T10:00:00"), at("2026-11-09T10:02:00")]] }] };

  test("봉 구간을 366일 이하로 나눠 한 번씩 받고 실시간 VI를 합친다", async () => {
    const bars = [day("2024-11-04"), day("2026-11-09"), day("2026-11-10")];
    const f = setup([custom(["vi_count"])], { bars, vi: (_code, from) => Promise.resolve(from > "2025-11-09" ? recorded : NO_VI) });
    f.feeds.sync(true);
    for (let i = 0; i < 4; i++) await settle();
    f.feeds.sync(false);
    expect(f.fetchVi.mock.calls.map(([, from, to]) => [from, to])).toEqual([["2025-11-10", "2026-11-10"], ["2024-11-09", "2025-11-09"], ["2024-11-04", "2024-11-08"]]);
    f.state.viTimes = [at("2026-11-10T11:00:00")];
    expect(Array.from(f.feeds.column("vi_count", bars))).toEqual([Number.NaN, 1, 1]);
  });

  test("NXT 차트에는 KRX 기록을 섞지 않고 로그인 전 401은 실시간으로 아는 VI만 남긴다", async () => {
    const nxt = setup([custom(["vi_count"])], { venue: "nxt", vi: () => Promise.resolve(recorded) });
    nxt.feeds.sync(true);
    await settle();
    await settle();
    expect(Array.from(nxt.feeds.column("vi_count", nxt.state.bars))).toEqual([0, Number.NaN]);
    const denied = setup([custom(["vi_count"])], { vi: () => Promise.reject(new Error("401")) });
    denied.feeds.sync(true);
    await settle();
    denied.feeds.sync(false);
    await settle();
    expect(denied.fetchVi).toHaveBeenCalledTimes(1);
    denied.state.viTimes = [at("2026-11-10T11:00:00")];
    expect(Array.from(denied.feeds.column("vi_count", denied.state.bars))).toEqual([Number.NaN, 1]);
  });
});
