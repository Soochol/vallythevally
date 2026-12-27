import { describe, expect, test, vi } from "vitest";
import type { BarsQuery, JumpQuery, SeriesKey } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { JumpBarsPage } from "../api/generated/JumpBarsPage";
import { ApiRequestError } from "../api/http";
import type { SubEvent } from "../feed/marketSocket";
import { displayBars, type History } from "./barFeed";
import { JumpableFeed, keepsJumpMode } from "./jumpFeed";

const key = (symbol: string, period: SeriesKey["period"] = "1m", venue: SeriesKey["venue"] = "combined"): SeriesKey => ({ symbol, venue, period });
const bar = (t: number): Bar => ({ t, o: t, h: t, l: t, c: t, v: 1 });
const latest = (bars: Bar[], nextBefore: number | null = null): BarsPage => ({ symbol: "005930", venue: "combined", period: "1m", bars, current: null, nextBefore, seq: null });
const jump = (bars: Bar[], nextBefore: number | null = null, unadjustedDays: string[] = []): JumpBarsPage => ({ symbol: "005930", venue: "combined", period: "1m", date: "2026-11-09", bars, nextBefore, unadjustedDays });

function harness() {
  const normal: { q: BarsQuery; resolve: (p: BarsPage) => void; reject: (e: unknown) => void }[] = [];
  const jumps: { q: JumpQuery; resolve: (p: JumpBarsPage) => void; reject: (e: unknown) => void }[] = [];
  const subs = new Map<number, (m: SubEvent) => void>();
  let nextSub = 0;
  const events: string[] = [];
  let history: History | null = null;
  const feed = new JumpableFeed(
    (q) => new Promise((resolve, reject) => normal.push({ q, resolve, reject })),
    (q) => new Promise((resolve, reject) => jumps.push({ q, resolve, reject })),
    {
      reset: (h) => { history = h; events.push(`reset ${h.bars.length}`); },
      jumpEntered: (h) => { history = h; events.push(`entered ${h.bars.length}`); },
      modeChanged: () => events.push("mode"),
      prepended: (h, added) => { history = h; events.push(`prepend ${added}`); },
      failed: (e) => events.push(`failed ${e.code}`),
      olderFailed: (e) => events.push(`olderFailed ${e.code}`),
      olderLoading: () => events.push("olderLoading"),
      live: (h, b) => { history = h; events.push(`live ${b.t}`); },
      confirmed: (h, b) => { history = h; events.push(`confirmed ${b.t}`); },
      closing: (b) => events.push(`closing ${b.t}`),
      closed: (_h, b) => events.push(`closed ${b.t}`),
      subError: () => {},
    },
    { subscribe: (_k, handler) => { const id = nextSub++; subs.set(id, handler as (m: SubEvent) => void); return () => subs.delete(id); } },
  );
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const push = (m: SubEvent) => { for (const handler of [...subs.values()]) handler(m); };
  return { feed, normal, jumps, events, flush, push, subscribers: () => subs.size, shown: () => (history ? displayBars(history).map((b) => b.t) : null) };
}

async function entered(h = harness(), symbol = "005930") {
  h.feed.open(key(symbol));
  h.normal[0]!.resolve(latest([bar(100), bar(101)]));
  await h.flush();
  const entry = h.feed.enterMode("2026-11-09");
  h.jumps[0]!.resolve(jump([bar(10), bar(11)], 10, ["2026-11-02"]));
  expect(await entry).toBe("entered");
  return h;
}

describe("바로가기 모드 과거 채우기", () => {
  test("모드 중 채우기는 현재 날짜 원천으로 이어 받는다", async () => {
    const h = await entered();
    h.feed.fillOlder(900);
    expect(h.jumps[1]!.q).toMatchObject({ date: "2026-11-09", before: 10, limit: 900 });
    h.jumps[1]!.resolve(jump([bar(8), bar(9)], 8));
    await h.flush();
    expect(h.jumps[2]!.q).toMatchObject({ date: "2026-11-09", before: 8 });
    h.jumps[2]!.resolve(jump([bar(7)], null));
    await h.flush();
    expect(h.events).toContain("prepend 3");
    expect(h.normal).toHaveLength(1);
  });
});

describe("바로가기 모드 진입", () => {
  test("첫 페이지 요청에 기준 날짜가 실리고, 도착하면 평소 구독이 닫힌다", async () => {
    const h = harness();
    h.feed.open(key("005930"));
    h.normal[0]!.resolve(latest([bar(100)]));
    await h.flush();
    expect(h.subscribers()).toBe(1);
    const entry = h.feed.enterMode("2026-11-09");
    expect(h.jumps[0]!.q).toMatchObject({ symbol: "005930", period: "1m", date: "2026-11-09" });
    expect(h.jumps[0]!.q.before).toBeUndefined();
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: true, unadjustedDays: [] });
    expect(h.subscribers()).toBe(1);
    h.jumps[0]!.resolve(jump([bar(10), bar(11)], 10, ["2026-11-02"]));
    expect(await entry).toBe("entered");
    expect(h.subscribers()).toBe(0);
    expect(h.shown()).toEqual([10, 11]);
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: false, unadjustedDays: ["2026-11-02"] });
    expect(h.feed.activeDate).toBe("2026-11-09");
  });

  test("모드 중 과거 받기는 같은 날짜와 before로 나가고 수정주가 미반영 날짜가 쌓인다", async () => {
    const h = await entered();
    h.feed.needOlder();
    expect(h.jumps[1]!.q).toMatchObject({ date: "2026-11-09", before: 10 });
    h.jumps[1]!.resolve(jump([bar(8), bar(9)], null, ["2026-10-30"]));
    await h.flush();
    expect(h.shown()).toEqual([8, 9, 10, 11]);
    expect(h.feed.mode?.unadjustedDays).toEqual(["2026-10-30", "2026-11-02"]);
    expect(h.normal).toHaveLength(1);
  });

  test("모드 중에는 실시간 메시지를 붙이지 않는다", async () => {
    const h = await entered();
    const before = [...h.events];
    h.push({ type: "bar", sub: "s1", seq: 5, bar: bar(120) });
    h.push({ type: "confirmed", sub: "s1", seq: 6, bar: bar(120) });
    expect(h.events).toEqual(before);
    expect(h.shown()).toEqual([10, 11]);
  });

  test("끝내기 뒤 평소 최신 페이지를 다시 받고 구독을 다시 연다", async () => {
    const h = await entered();
    h.feed.endMode();
    expect(h.normal).toHaveLength(2);
    expect(h.normal[1]!.q.before).toBeUndefined();
    expect(h.subscribers()).toBe(1);
    expect(h.feed.mode).toBeNull();
    h.normal[1]!.resolve(latest([bar(100), bar(101), bar(102)]));
    await h.flush();
    expect(h.events.at(-1)).toBe("reset 3");
    h.push({ type: "bar", sub: "s1", seq: 1, bar: bar(103) });
    expect(h.events.at(-1)).toBe("live 103");
  });

  test("모드 중 다른 날짜가 오면 새 기준일 계열로 바꾸고 앞 계열의 응답은 버린다", async () => {
    const h = await entered();
    h.feed.needOlder();
    const stale = h.jumps[1]!;
    const entry = h.feed.enterMode("2026-10-20");
    expect(h.feed.mode?.entering).toBe(true);
    expect(h.feed.activeDate).toBe("2026-11-09");
    stale.resolve(jump([bar(8)], null));
    h.jumps[2]!.resolve(jump([bar(1), bar(2), bar(3)], 1));
    expect(await entry).toBe("entered");
    expect(h.feed.activeDate).toBe("2026-10-20");
    expect(h.shown()).toEqual([1, 2, 3]);
    expect(h.jumps[2]!.q.date).toBe("2026-10-20");
  });
});

describe("모드 중 새 기준일", () => {
  test("받는 동안 뱃지에는 앞 기준일의 수정주가 미반영 날짜가 섞이지 않는다", async () => {
    const h = await entered();
    expect(h.feed.mode?.unadjustedDays).toEqual(["2026-11-02"]);
    const entry = h.feed.enterMode("2026-11-05");
    expect(h.feed.mode).toEqual({ date: "2026-11-05", entering: true, unadjustedDays: [] });
    h.jumps[1]!.resolve(jump([bar(1), bar(2)], null, ["2026-10-20"]));
    expect(await entry).toBe("entered");
    expect(h.feed.mode).toEqual({ date: "2026-11-05", entering: false, unadjustedDays: ["2026-10-20"] });
  });

  test("새 기준일 받기가 실패하면 앞 모드와 그 날짜가 그대로다", async () => {
    const h = await entered();
    const entry = h.feed.enterMode("2026-11-05");
    h.jumps[1]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));
    expect(await entry).toBe("failed");
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: false, unadjustedDays: ["2026-11-02"] });
    expect(h.shown()).toEqual([10, 11]);
  });
});

describe("바로가기 모드에 들지 않는 경우", () => {
  test("받는 도중 종목이 바뀌면 앞 응답을 버린다", async () => {
    const h = harness();
    h.feed.open(key("005930"));
    h.normal[0]!.resolve(latest([bar(100)]));
    await h.flush();
    const entry = h.feed.enterMode("2026-11-09");
    h.feed.open(key("000660"));
    expect(await entry).toBe("cancelled");
    h.jumps[0]!.resolve(jump([bar(10)]));
    await h.flush();
    expect(h.feed.mode).toBeNull();
    expect(h.events.some((e) => e.startsWith("entered"))).toBe(false);
    expect(h.normal[1]!.q.symbol).toBe("000660");
    expect(h.subscribers()).toBe(1);
  });

  test("받는 도중 끝내기나 취소도 앞 응답을 버린다", async () => {
    const h = harness();
    h.feed.open(key("005930"));
    h.normal[0]!.resolve(latest([bar(100)]));
    await h.flush();
    const entry = h.feed.enterMode("2026-11-09");
    h.feed.cancelEntering();
    expect(await entry).toBe("cancelled");
    h.jumps[0]!.resolve(jump([bar(10)]));
    await h.flush();
    expect(h.feed.mode).toBeNull();
    expect(h.shown()).toEqual([100]);
  });

  test("빈 첫 페이지면 모드에 들지 않고 평소 받기가 그대로 남는다", async () => {
    const h = harness();
    h.feed.open(key("005930"));
    h.normal[0]!.resolve(latest([bar(100)]));
    await h.flush();
    const entry = h.feed.enterMode("2026-01-05");
    h.jumps[0]!.resolve(jump([]));
    expect(await entry).toBe("empty");
    expect(h.feed.mode).toBeNull();
    expect(h.subscribers()).toBe(1);
    expect(h.shown()).toEqual([100]);
    h.push({ type: "bar", sub: "s1", seq: 1, bar: bar(101) });
    expect(h.shown()).toEqual([100, 101]);
  });

  test("받기에 실패하면 모드에 들지 않고 평소 받기가 그대로 남는다", async () => {
    const h = harness();
    h.feed.open(key("005930"));
    h.normal[0]!.resolve(latest([bar(100)]));
    await h.flush();
    const entry = h.feed.enterMode("2026-11-09");
    h.jumps[0]!.reject(new ApiRequestError("kiwoom_unavailable", "조회가 응답하지 않습니다"));
    expect(await entry).toBe("failed");
    expect(h.feed.mode).toBeNull();
    expect(h.subscribers()).toBe(1);
    expect(h.events.some((e) => e.startsWith("failed"))).toBe(false);
  });

  test("열기 전에는 들 수 없다", async () => {
    expect(await harness().feed.enterMode("2026-11-09")).toBe("cancelled");
  });
});

describe("이어 받기", () => {
  test("olderUntil은 조건을 만족할 때까지 과거 페이지를 받고, 끝에 닿으면 exhausted다", async () => {
    const h = harness();
    h.feed.open(key("005930", "D"));
    h.normal[0]!.resolve(latest([bar(100), bar(101)], 100));
    await h.flush();
    const reached = h.feed.olderUntil((history) => history.bars[0]!.t <= 50);
    h.normal[1]!.resolve(latest([bar(80), bar(90)], 80));
    await h.flush();
    h.normal[2]!.resolve(latest([bar(40), bar(60)], null));
    expect(await reached).toBe("reached");
    expect(h.shown()).toEqual([40, 60, 80, 90, 100, 101]);
    expect(await h.feed.olderUntil(() => false)).toBe("exhausted");
  });

  test("받기 실패와 세대 교체를 알린다", async () => {
    const h = harness();
    h.feed.open(key("005930", "D"));
    h.normal[0]!.resolve(latest([bar(100)], 100));
    await h.flush();
    const failing = h.feed.olderUntil(() => false);
    h.normal[1]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));
    expect(await failing).toBe("failed");
    h.feed.retryOlder();
    const replaced = h.feed.olderUntil(() => false);
    h.feed.open(key("000660", "D"));
    expect(await replaced).toBe("stale");
  });
});

describe("분봉 주기 전환 시 바로가기 모드 유지", () => {
  test("keepsJumpMode는 같은 종목·거래소의 분봉끼리만 참이다", () => {
    expect(keepsJumpMode(null, key("005930", "1m"))).toBe(false);
    expect(keepsJumpMode(key("005930", "5m"), key("005930", "1m"))).toBe(true);
    expect(keepsJumpMode(key("005930", "1m"), key("005930", "60m"))).toBe(true);
    expect(keepsJumpMode(key("005930", "5m"), key("005930", "D"))).toBe(false);
    expect(keepsJumpMode(key("005930", "D"), key("005930", "5m"))).toBe(false);
    expect(keepsJumpMode(key("005930", "5m"), key("000660", "1m"))).toBe(false);
    expect(keepsJumpMode(key("005930", "5m", "combined"), key("005930", "1m", "krx"))).toBe(false);
  });

  test("활성 모드 중 분봉에서 다른 분봉으로 바꾸면 같은 기준일로 점프 페이지를 받고 평소 조회·구독을 열지 않는다", async () => {
    const h = await entered();
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: false, unadjustedDays: ["2026-11-02"] });
    const normalCountBefore = h.normal.length;

    h.feed.open(key("005930", "5m"));
    expect(h.normal).toHaveLength(normalCountBefore);
    expect(h.subscribers()).toBe(0);
    expect(h.feed.activeDate).toBe("2026-11-09");
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: true, unadjustedDays: [] });
    expect(h.jumps).toHaveLength(2);
    expect(h.jumps[1]!.q).toMatchObject({ symbol: "005930", venue: "combined", period: "5m", date: "2026-11-09" });

    h.jumps[1]!.resolve(jump([bar(20), bar(25), bar(30)], 20, ["2026-11-03"]));
    await h.flush();
    expect(h.feed.activeDate).toBe("2026-11-09");
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: false, unadjustedDays: ["2026-11-03"] });
    expect(h.shown()).toEqual([20, 25, 30]);
    expect(h.events.at(-2)).toBe("entered 3");
    expect(h.events.at(-1)).toBe("mode");
    expect(h.subscribers()).toBe(0);
  });

  test("분봉 전환 응답이 오기 전에 다른 분봉으로 빠르게 바꾸면 마지막 주기만 반영되고 이전 응답은 무시한다", async () => {
    const h = await entered();
    h.feed.open(key("005930", "5m"));
    const firstSwitch = h.jumps[1]!;
    h.feed.open(key("005930", "3m"));
    const secondSwitch = h.jumps[2]!;
    expect(h.feed.activeDate).toBe("2026-11-09");
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: true, unadjustedDays: [] });
    expect(secondSwitch.q).toMatchObject({ period: "3m", date: "2026-11-09" });

    firstSwitch.resolve(jump([bar(50), bar(55)]));
    await h.flush();
    expect(h.shown()).toEqual([10, 11]);
    expect(h.feed.mode?.entering).toBe(true);

    secondSwitch.resolve(jump([bar(30), bar(33), bar(36)]));
    await h.flush();
    expect(h.shown()).toEqual([30, 33, 36]);
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: false, unadjustedDays: [] });
    expect(h.normal).toHaveLength(1);
    expect(h.subscribers()).toBe(0);
  });

  test("분봉에서 일봉으로 바꾸면 모드가 끝나고 평소 조회와 구독을 연다", async () => {
    const h = await entered();
    h.feed.open(key("005930", "D"));
    expect(h.feed.mode).toBeNull();
    expect(h.feed.activeDate).toBeNull();
    expect(h.normal).toHaveLength(2);
    expect(h.normal[1]!.q).toMatchObject({ symbol: "005930", period: "D" });
    expect(h.subscribers()).toBe(1);
  });

  test("같은 분봉 주기라도 종목이나 거래소가 바뀌면 모드가 끝난다", async () => {
    const h1 = await entered();
    h1.feed.open(key("000660", "1m"));
    expect(h1.feed.mode).toBeNull();
    expect(h1.feed.activeDate).toBeNull();
    expect(h1.normal).toHaveLength(2);
    expect(h1.subscribers()).toBe(1);

    const h2 = await entered();
    h2.feed.open(key("005930", "1m", "krx"));
    expect(h2.feed.mode).toBeNull();
    expect(h2.feed.activeDate).toBeNull();
    expect(h2.normal).toHaveLength(2);
    expect(h2.subscribers()).toBe(1);
  });

  test("분봉 전환 점프 응답을 받는 중 endMode를 누르면 새 주기의 평소 조회와 구독으로 돌아가고 늦은 점프 응답은 버린다", async () => {
    const h = await entered();
    h.feed.open(key("005930", "3m"));
    const pendingJump = h.jumps[1]!;
    expect(h.feed.mode?.entering).toBe(true);

    h.feed.endMode();
    expect(h.feed.mode).toBeNull();
    expect(h.feed.activeDate).toBeNull();
    expect(h.normal).toHaveLength(2);
    expect(h.normal[1]!.q).toMatchObject({ symbol: "005930", period: "3m" });
    expect(h.subscribers()).toBe(1);

    pendingJump.resolve(jump([bar(99)]));
    await h.flush();
    expect(h.feed.mode).toBeNull();
    expect(h.shown()).toEqual([10, 11]);

    h.normal[1]!.resolve(latest([bar(200), bar(201)]));
    await h.flush();
    expect(h.shown()).toEqual([200, 201]);
  });

  test("분봉 전환 점프가 실패하면 로딩이 풀리고 reload로 같은 기준일 점프를 다시 시도한다", async () => {
    const h = await entered();
    h.feed.open(key("005930", "5m"));
    h.jumps[1]!.reject(new ApiRequestError("kiwoom_unavailable", "timeout"));
    await h.flush();
    expect(h.feed.activeDate).toBe("2026-11-09");
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: false, unadjustedDays: [] });
    expect(h.events).toContain("failed kiwoom_unavailable");

    h.feed.reload();
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: true, unadjustedDays: [] });
    expect(h.jumps).toHaveLength(3);
    expect(h.jumps[2]!.q).toMatchObject({ symbol: "005930", period: "5m", date: "2026-11-09" });

    h.jumps[2]!.resolve(jump([bar(40), bar(45)], null, ["2026-11-01"]));
    await h.flush();
    expect(h.feed.mode).toEqual({ date: "2026-11-09", entering: false, unadjustedDays: ["2026-11-01"] });
    expect(h.shown()).toEqual([40, 45]);
  });

  test("일반 모드에서 date 옵션을 주면 평소 조회·구독 없이 바로가기 모드로 직행하고 endMode로 새 주기의 평소 조회로 돌아온다", async () => {
    const h = harness();
    h.feed.open(key("005930", "D"));
    h.normal[0]!.resolve(latest([bar(100), bar(101)]));
    await h.flush();
    expect(h.subscribers()).toBe(1);

    h.feed.open(key("005930", "5m"), { date: "2026-10-20" });
    expect(h.normal).toHaveLength(1);
    expect(h.subscribers()).toBe(0);
    expect(h.feed.activeDate).toBe("2026-10-20");
    expect(h.feed.mode).toEqual({ date: "2026-10-20", entering: true, unadjustedDays: [] });
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ symbol: "005930", period: "5m", date: "2026-10-20" });

    h.jumps[0]!.resolve(jump([bar(20), bar(25)], null, ["2026-10-19"]));
    await h.flush();
    expect(h.feed.mode).toEqual({ date: "2026-10-20", entering: false, unadjustedDays: ["2026-10-19"] });
    expect(h.shown()).toEqual([20, 25]);

    h.feed.endMode();
    expect(h.feed.mode).toBeNull();
    expect(h.normal).toHaveLength(2);
    expect(h.normal[1]!.q).toMatchObject({ symbol: "005930", period: "5m" });
    expect(h.subscribers()).toBe(1);
  });

  test("endMode 프로미스는 평소 첫 페이지 도착·실패·취소 시점에 맞춰 완료된다", async () => {
    const h1 = await entered();
    let settled1: string | null = null;
    const p1 = h1.feed.endMode().then((exit) => {
      settled1 = exit;
      return exit;
    });
    await h1.flush();
    expect(settled1).toBeNull();
    h1.normal[1]!.resolve(latest([bar(200), bar(201)]));
    expect(await p1).toBe("ended");
    expect(h1.shown()).toEqual([200, 201]);

    const h2 = await entered();
    const p2 = h2.feed.endMode();
    h2.normal[1]!.reject(new ApiRequestError("kiwoom_unavailable", "timeout"));
    expect(await p2).toBe("failed");

    const h3 = await entered();
    const p3 = h3.feed.endMode();
    h3.feed.open(key("000660", "1m"));
    expect(await p3).toBe("cancelled");
  });
});

describe("끝난 봉 알림 전달", () => {
  test("보통 모드에서만 closing과 closed를 넘긴다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(100_000);
    const h = harness();
    h.feed.open(key("005930"));
    h.normal[0]!.resolve(latest([bar(0)]));
    await h.flush();
    h.push({ type: "confirmed", sub: "s", seq: 1, bar: bar(60) });
    expect(h.events.slice(-3)).toEqual(["confirmed 60", "closing 60", "closed 60"]);
    const entry = h.feed.enterMode("2026-11-09");
    h.jumps[0]!.resolve(jump([bar(10), bar(11)]));
    await entry;
    const before = h.events.length;
    h.push({ type: "confirmed", sub: "s", seq: 2, bar: bar(120) });
    expect(h.events).toHaveLength(before);
    vi.useRealTimers();
  });
});
