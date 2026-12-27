import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type BarsQuery, type SeriesKey, seriesKeyId } from "../../api/bars";
import type { BacktestVi } from "../../api/generated/BacktestVi";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import { ApiRequestError } from "../../api/http";
import type { SubEvent } from "../../feed/marketSocket";
import type { FetchedPage } from "../barFeed";
import type { IndicatorConfig } from "../settings";
import { type MaterialFeedDeps, MaterialFeeds } from "./materialFeeds";

const at = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const day = (date: string, c = 100): Bar => ({ t: at(`${date}T00:00:00`), o: c, h: c, l: c, c, v: 1 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const page = (bars: Bar[], nextBefore: number | null = null): FetchedPage => ({ symbol: "005930", venue: "krx", period: "D", bars, current: null, nextBefore, seq: 0 });
const NO_VI: BacktestVi = { code: "005930", covered: [], days: [] };

const custom = (series: string[], frames: string[] = []): IndicatorConfig =>
  ({ id: "mine", panel: "p", visible: true, style: { colors: [], width: 1 }, spec: { kind: "custom", indicatorId: "doc", params: {}, definition: { series, frames, symbols: [], plots: [], marks: [], fills: [] } } }) as unknown as IndicatorConfig;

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
      committedT: () => null,
      replayCursor: () => null,
      tick: () => {},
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
    expect(f.changed.mock.calls).toEqual([[["1W"]], [["1W"]]]);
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

function fakeSocket() {
  const subs = new Set<{ id: string; handler: (m: SubEvent) => void }>();
  let seq = 0;
  return {
    socket: {
      subscribe: (key: SeriesKey, handler: (m: SubEvent) => void) => {
        const sub = { id: seriesKeyId(key), handler };
        subs.add(sub);
        return () => void subs.delete(sub);
      },
    },
    open: () => [...subs].map((sub) => sub.id).sort(),
    emit: (symbol: string, type: "bar" | "confirmed", bar: Bar) => {
      seq += 1;
      for (const sub of [...subs]) if (sub.id.startsWith(`${symbol}|`)) sub.handler({ type, seq, bar } as SubEvent);
    },
    resync: () => {
      for (const sub of [...subs]) sub.handler({ type: "resync" });
    },
  };
}

const minute = (hhmm: string, c = 100): Bar => ({ t: at(`2026-11-10T${hhmm}:00`), o: c, h: c, l: c, c, v: 1 });

const reading = (symbols: string[], frames: string[] = [], id = "mine"): IndicatorConfig => {
  const config = custom([], frames);
  const spec = config.spec as Extract<IndicatorConfig["spec"], { kind: "custom" }>;
  return { ...config, id, spec: { ...spec, definition: { ...spec.definition!, symbols } } };
};

interface Chart {
  symbol: string;
  venue: SeriesKey["venue"];
  period: Period;
  regularHours: boolean;
  bars: Bar[];
  configs: IndicatorConfig[];
  committed: number | null;
  cursor: number | null;
}

function chart(configs: IndicatorConfig[], deps: Pick<MaterialFeedDeps, "fetchPage" | "socket">, options: Partial<Chart> = {}) {
  const state: Chart = { symbol: "005930", venue: "krx", period: "1m", regularHours: false, bars: [minute("09:00"), minute("09:01")], configs, committed: at("2026-11-10T09:00:00"), cursor: null, ...options };
  const ticks: [string, string, number, number][] = [];
  const changed: (readonly string[] | null)[] = [];
  const feeds = new MaterialFeeds(
    {
      bars: () => state.bars,
      series: (period) => ({ symbol: state.symbol, venue: state.venue, period, ...(state.regularHours ? { regularHours: true } : {}) }),
      period: () => state.period,
      configs: () => state.configs,
      viTimes: () => [],
      committedT: () => state.committed,
      replayCursor: () => state.cursor,
      tick: (symbol, kind, bar) => void ticks.push([symbol, kind, bar.t, bar.c]),
      changed: (codes) => void changed.push(codes),
    },
    deps,
  );
  const load = async () => {
    feeds.sync(true);
    await vi.advanceTimersByTimeAsync(0);
  };
  const closes = (code: string) => Array.from(feeds.frames(state.configs)[code]?.c ?? []);
  return { feeds, state, ticks, changed, load, closes, send: () => feeds.frames(state.configs, true) };
}

const serving = (bars: (q: BarsQuery) => Bar[], current: (q: BarsQuery) => Bar | null = () => null) =>
  vi.fn((q: BarsQuery): Promise<FetchedPage> => Promise.resolve({ symbol: q.symbol, venue: q.venue, period: q.period, bars: bars(q), current: current(q), nextBefore: null, seq: 0 }));

const asked = (fetchPage: ReturnType<typeof serving>) => fetchPage.mock.calls.map(([q]) => `${q.symbol} ${q.venue} ${q.period}${q.regularHours ? " 정규장" : ""}`);

describe("지표 코드가 읽는 긴 분봉과 다른 종목", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const MINUTE_CODES = ["3m", "5m", "10m", "15m", "30m", "60m"];

  test.each<[Period, string[]]>([
    ["1m", ["3m", "5m", "10m", "15m", "30m", "60m"]],
    ["3m", ["15m", "30m", "60m"]],
    ["5m", ["10m", "15m", "30m", "60m"]],
    ["10m", ["30m", "60m"]],
    ["15m", ["30m", "60m"]],
    ["30m", ["60m"]],
    ["60m", []],
    ["D", []],
  ])("%s 차트는 나누어떨어지는 긴 분봉만 받는다", async (period, expected) => {
    const fetchPage = serving(() => [minute("09:00")]);
    const f = chart([reading([], MINUTE_CODES)], { fetchPage }, { period });
    await f.load();
    expect(fetchPage.mock.calls.map(([q]) => q.period)).toEqual(expected);
    f.feeds.dispose();
  });

  test("긴 분봉은 확정 봉만 넘기고 새 확정 봉이 올 때만 다시 계산을 알린다", async () => {
    const net = fakeSocket();
    const fetchPage = serving(() => [minute("08:30", 1), minute("08:45", 2)], () => minute("09:00", 3));
    const f = chart([reading([], ["15m"])], { fetchPage, socket: net.socket });
    await f.load();
    expect(f.changed).toEqual([["15m"]]);
    f.send();
    expect(f.closes("15m")).toEqual([1, 2]);
    net.emit("005930", "bar", minute("09:00", 4));
    expect(f.changed).toHaveLength(1);
    net.emit("005930", "confirmed", minute("09:00", 5));
    expect(f.changed).toEqual([["15m"], ["15m"]]);
    expect(f.closes("15m")).toEqual([1, 2, 5]);
    expect(f.ticks).toEqual([]);
    f.feeds.dispose();
  });

  test.each<[SeriesKey["venue"], string, boolean, string]>([
    ["krx", "005930", false, "000660 krx 1m"],
    ["combined", "005930", false, "000660 combined 1m"],
    ["nxt", "005930", false, "000660 combined 1m"],
    ["combined", "005930", true, "000660 combined 1m 정규장"],
    [null, "IDX:001", false, "000660 krx 1m"],
  ])("%s 거래소의 %s 차트는 상대 종목을 비교와 같은 거래소로 받는다", async (venue, symbol, regularHours, expected) => {
    const fetchPage = serving(() => [minute("09:00")]);
    const f = chart([reading(["000660"])], { fetchPage }, { venue, symbol, regularHours });
    await f.load();
    expect(asked(fetchPage)).toEqual([expected]);
    f.feeds.dispose();
  });

  test("차트와 같은 종목을 읽어도 받는다", async () => {
    const fetchPage = serving(() => [minute("09:00", 7)]);
    const f = chart([reading(["005930"])], { fetchPage });
    await f.load();
    expect(f.closes("005930")).toEqual([7]);
    f.feeds.dispose();
  });

  test("상대 종목의 틱은 진행 중 봉으로, 확정은 한 번 전하고, 지난 자리가 달라지면 다시 계산한다", async () => {
    const net = fakeSocket();
    const fetchPage = serving(() => [minute("09:00", 10)], () => minute("09:01", 20));
    const f = chart([reading(["000660"])], { fetchPage, socket: net.socket });
    await f.load();
    expect(f.send()["000660"]).toMatchObject({ forming: true });
    expect(f.closes("000660")).toEqual([10, 20]);
    net.emit("000660", "bar", minute("09:01", 21));
    net.emit("000660", "confirmed", minute("09:01", 22));
    net.emit("000660", "bar", minute("09:02", 30));
    expect(f.ticks).toEqual([
      ["000660", "preview", minute("09:01").t, 21],
      ["000660", "confirm", minute("09:01").t, 22],
      ["000660", "preview", minute("09:02").t, 30],
    ]);
    expect(f.changed).toHaveLength(1);
    f.state.committed = minute("09:02").t;
    net.emit("000660", "bar", minute("09:02", 31));
    expect(f.changed).toEqual([["000660"], ["000660"]]);
    f.feeds.dispose();
  });

  test("차트가 확정한 뒤에 온 상대 봉과 늘어난 앞 이력은 다시 계산한다", async () => {
    const net = fakeSocket();
    const fetchPage = vi.fn((q: BarsQuery): Promise<FetchedPage> =>
      Promise.resolve({ symbol: q.symbol, venue: q.venue, period: q.period, bars: q.before === undefined ? [minute("09:00", 2)] : [minute("08:59", 1)], current: null, nextBefore: q.before === undefined ? minute("09:00").t : null, seq: 0 }),
    );
    const f = chart([reading(["000660"])], { fetchPage, socket: net.socket }, { bars: [minute("09:00"), minute("09:01")], committed: minute("09:01").t });
    await f.load();
    f.send();
    net.emit("000660", "confirmed", minute("09:01", 3));
    expect(f.changed.at(-1)).toEqual(["000660"]);
    f.send();
    const before = f.changed.length;
    f.state.bars = [minute("08:59"), ...f.state.bars];
    await f.load();
    expect(f.changed.length).toBe(before + 1);
    expect(f.closes("000660")).toEqual([1, 2, 3]);
    f.feeds.dispose();
  });

  test("읽는 지표가 보일 때만 받고, 여러 칸이 같은 자료를 읽어도 요청과 구독은 한 번이다", async () => {
    const net = fakeSocket();
    const fetchPage = serving(() => [minute("09:00", 5)]);
    const plain = chart([reading([])], { fetchPage, socket: net.socket });
    await plain.load();
    expect(fetchPage).toHaveBeenCalledTimes(0);
    expect(net.open()).toEqual([]);

    const one = chart([reading(["000660"], ["15m"])], { fetchPage, socket: net.socket });
    const two = chart([reading(["000660"], [], "a"), reading(["000660"], [], "b")], { fetchPage, socket: net.socket }, { symbol: "035420" });
    await one.load();
    await two.load();
    expect(asked(fetchPage)).toEqual(["005930 krx 15m", "000660 krx 1m"]);
    expect(net.open()).toEqual(["000660|krx|1m|A", "005930|krx|15m|A"]);
    expect(two.closes("000660")).toEqual([5]);

    one.state.configs = [{ ...one.state.configs[0]!, visible: false }];
    await one.load();
    expect(net.open()).toEqual(["000660|krx|1m|A"]);
    two.state.configs = [two.state.configs[0]!];
    await two.load();
    expect(net.open()).toEqual(["000660|krx|1m|A"]);
    two.state.configs = [];
    await two.load();
    expect(net.open()).toEqual([]);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  test("차트 종목을 바꾸면 그 종목의 긴 분봉을 놓고, 닫으면 구독이 남지 않는다", async () => {
    const net = fakeSocket();
    const fetchPage = serving(() => [minute("09:00")]);
    const f = chart([reading(["000660"], ["15m"])], { fetchPage, socket: net.socket });
    await f.load();
    f.state.symbol = "035420";
    f.state.bars = [];
    await f.load();
    expect(net.open()).toEqual(["000660|krx|1m|A", "035420|krx|15m|A"]);
    expect(asked(fetchPage)).toEqual(["005930 krx 15m", "000660 krx 1m", "035420 krx 15m"]);
    f.feeds.dispose();
    expect(net.open()).toEqual([]);
  });

  test("없는 종목은 이유를 남기고 다시 받지 않으며 다른 종목은 그대로 받는다", async () => {
    const net = fakeSocket();
    const ok = serving(() => [minute("09:00", 5)]);
    const fetchPage = vi.fn((q: BarsQuery) => (q.symbol === "999999" ? Promise.reject(new ApiRequestError("unknown_symbol", "없는 종목입니다")) : ok(q)));
    const f = chart([reading(["999999", "000660"])], { fetchPage, socket: net.socket });
    await f.load();
    const spec = f.state.configs[0]!.spec as Extract<IndicatorConfig["spec"], { kind: "custom" }>;
    expect(f.feeds.reason(spec)).toBe("없는 종목: 999999");
    expect(f.changed).toContainEqual([]);
    expect(f.closes("000660")).toEqual([5]);
    net.resync();
    await vi.advanceTimersByTimeAsync(600_000);
    await f.load();
    expect(fetchPage.mock.calls.filter(([q]) => q.symbol === "999999")).toHaveLength(1);
    expect(net.open()).toEqual(["000660|krx|1m|A"]);
    f.feeds.dispose();
  });

  test("받지 못하면 받아 둔 값을 남긴 채 간격을 늘려 다시 받는다", async () => {
    const net = fakeSocket();
    let down = true;
    let close = 1;
    const fetchPage = vi.fn((q: BarsQuery): Promise<FetchedPage> =>
      down ? Promise.reject(new ApiRequestError("network", "끊김")) : Promise.resolve({ symbol: q.symbol, venue: q.venue, period: q.period, bars: [minute("09:00", close)], current: null, nextBefore: null, seq: 0 }),
    );
    const f = chart([reading(["000660"])], { fetchPage, socket: net.socket });
    await f.load();
    expect(f.closes("000660")).toEqual([]);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    down = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.closes("000660")).toEqual([1]);
    f.send();

    down = true;
    net.resync();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.closes("000660")).toEqual([1]);
    down = false;
    close = 2;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(f.closes("000660")).toEqual([2]);
    expect(f.changed.at(-1)).toEqual(["000660"]);
    f.feeds.dispose();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetchPage).toHaveBeenCalledTimes(5);
  });

  test.each(["signed_out", "kiwoom_auth_failed"] as const)("%s로 멈춘 요청은 차트가 다시 불러올 때 이어 받고 실시간 값도 이어진다", async (code) => {
    const net = fakeSocket();
    let down = true;
    const fetchPage = vi.fn((q: BarsQuery): Promise<FetchedPage> =>
      down ? Promise.reject(new ApiRequestError(code, "막힘")) : Promise.resolve({ symbol: q.symbol, venue: q.venue, period: q.period, bars: [minute("09:00", 7)], current: null, nextBefore: null, seq: 0 }),
    );
    const f = chart([reading(["000660"], ["15m"])], { fetchPage, socket: net.socket });
    await f.load();
    down = false;
    await f.load();
    expect([f.closes("000660"), f.closes("15m")]).toEqual([[7], [7]]);
    down = true;
    net.resync();
    await vi.advanceTimersByTimeAsync(600_000);
    down = false;
    await f.load();
    net.emit("000660", "bar", minute("09:01", 105));
    expect(f.closes("000660")).toEqual([7, 105]);
    f.feeds.dispose();
  });

  test.each([
    ["상대 종목", reading(["000660"])],
    ["지수", custom(["kospi"])],
  ])("거래가 드문 차트에서도 %s의 봉을 차트의 첫 봉까지 쉬어 가며 받는다", async (_name, config) => {
    const PAGES = 45;
    const last = minute("15:00").t;
    const fetchPage = vi.fn((q: BarsQuery): Promise<FetchedPage> => {
      const t = (q.before ?? last + 60) - 60;
      return Promise.resolve({ symbol: q.symbol, venue: q.venue, period: q.period, bars: [{ ...minute("15:00", 1), t }], current: null, nextBefore: t, seq: 0 });
    });
    const f = chart([config], { fetchPage }, { bars: [{ ...minute("15:00"), t: last - (PAGES - 1) * 60 }, minute("15:00")] });
    await f.load();
    expect(fetchPage.mock.calls.length).toBeLessThan(PAGES);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchPage).toHaveBeenCalledTimes(PAGES);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetchPage).toHaveBeenCalledTimes(PAGES);
    f.feeds.dispose();
  });

  test("과거 봉을 받지 못해도 받은 값은 남고 다시 받는다", async () => {
    let down = true;
    const fetchPage = vi.fn((q: BarsQuery): Promise<FetchedPage> => {
      if (q.before !== undefined && down) return Promise.reject(new ApiRequestError("network", "끊김"));
      return Promise.resolve({ symbol: q.symbol, venue: q.venue, period: q.period, bars: [q.before === undefined ? minute("09:00", 2) : minute("08:59", 1)], current: null, nextBefore: q.before === undefined ? minute("09:00").t : null, seq: 0 });
    });
    const f = chart([reading(["000660"])], { fetchPage }, { bars: [minute("08:59"), minute("09:00")] });
    await f.load();
    expect(f.closes("000660")).toEqual([2]);
    down = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(f.closes("000660")).toEqual([1, 2]);
    f.feeds.dispose();
  });

  test("다시보기에서는 현재 시각까지 끝난 상대 봉만 넘긴다", async () => {
    const net = fakeSocket();
    const fetchPage = serving(() => [minute("09:00", 1), minute("09:01", 2), minute("09:02", 3)], () => minute("09:03", 4));
    const f = chart([reading(["000660"])], { fetchPage, socket: net.socket }, { cursor: minute("09:01").t + 30, committed: minute("09:00").t });
    await f.load();
    expect(f.send()["000660"]).not.toHaveProperty("forming");
    expect(f.closes("000660")).toEqual([1]);
    f.state.cursor = minute("09:02").t;
    f.feeds.flush();
    expect(f.ticks).toEqual([["000660", "confirm", minute("09:01").t, 2]]);
    net.emit("000660", "bar", minute("09:03", 5));
    expect(f.ticks).toHaveLength(1);
    f.feeds.dispose();
  });
});
