import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SeriesKey } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import type { HubFeed } from "./client";
import { BAR_CHECK_SPREAD_MS } from "./barCloser";
import { hubBarRoute } from "./hubRoutes";
import type { SubEvent } from "./marketSocket";
import type { HubEvent, StreamRef } from "./protocol";

const kst = (time: string, day = "2026-11-06"): number => Date.parse(`${day}T${time}+09:00`);
const sec = (time: string, day?: string): number => kst(time, day) / 1000;
const minute = (time: string, close: number, volume = 1): MinuteBar => ({ startMs: kst(time), open: close, high: close, low: close, close, volume });
const bar = (t: number, c: number, v = 1): Bar => ({ t, o: c, h: c, l: c, c, v });
const page = (bars: Bar[], source?: "saved"): BarsPage => ({ symbol: "005930", venue: "combined", period: "1m", bars, current: null, nextBefore: null, seq: null, ...(source ? { source } : {}) });

function harness(options: { period?: SeriesKey["period"]; openAt?: string; seed?: Bar | null } = {}) {
  vi.setSystemTime(kst(options.openAt ?? "09:00:00"));
  const subs: ((event: HubEvent) => void)[] = [];
  const ref: StreamRef = { channel: "bars", venue: "combined", symbol: "005930" };
  const feed = {
    subscribe: (_ref: StreamRef, handler: (event: HubEvent) => void) => {
      subs.push(handler);
      return () => {};
    },
  } as unknown as HubFeed;
  const asked: number[] = [];
  const answers: (BarsPage | Error)[] = [];
  const got: SubEvent[] = [];
  const route = hubBarRoute(
    feed,
    async () => options.seed ?? null,
    () => Date.now(),
    async (query) => {
      if (query.limit === 1) return page(options.seed ? [options.seed] : []);
      asked.push(Date.now());
      const answer = answers.shift() ?? page([]);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  );
  const stop = route.subscribe({ symbol: "005930", venue: "combined", period: options.period ?? "1m" }, "s1", (event) => got.push(event));
  const push = (kind: "snapshot" | "delta", coveredFrom: string, bars: MinuteBar[]) =>
    subs[0]!({ type: "frame", stream: ref, frame: { kind, venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: kst(coveredFrom), bars } } } });
  const lose = (cause: "socket_close" | "source_interrupted") => subs[0]!({ type: "link", stream: ref, live: false, atMs: Date.now(), cause });
  const restore = () => subs[0]!({ type: "link", stream: ref, live: true, atMs: Date.now() });
  const resubscribed = () => subs[0]!({ type: "subscribed", stream: ref });
  const reject = () => subs[0]!({ type: "rejected", stream: ref, reason: "subscription_limit" });
  const to = (time: string, day?: string) => vi.advanceTimersByTimeAsync(kst(time, day) - Date.now());
  const confirmed = () => got.flatMap((event) => (event.type === "confirmed" ? [[event.bar.t, event.bar.c, event.incomplete === true ? "incomplete" : "complete"]] : []));
  return { push, lose, restore, resubscribed, reject, to, got, asked, answers, confirmed, stop };
}

const t = sec("09:00:00");

describe("허브 봉의 끝 알림", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("다음 체결이 없어도 봉이 끝난 2초 뒤에 확정한다", async () => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 100)]);
    await h.to("09:01:01.999");
    expect(h.confirmed()).toEqual([]);
    await h.to("09:01:02");
    expect(h.confirmed()).toEqual([[t, 100, "complete"]]);
    await h.to("09:05:00");
    expect(h.asked).toEqual([]);
  });

  const losses = [
    ["허브 연결이 끊기면", (h: ReturnType<typeof harness>) => h.lose("socket_close")],
    ["원천이 끊기면", (h: ReturnType<typeof harness>) => h.lose("source_interrupted")],
    ["구독이 거절되면", (h: ReturnType<typeof harness>) => h.reject()],
  ] as const;

  test.each(losses)("봉 도중에 %s 그때까지의 값은 incomplete로 확정하고 조회로 대조한다", async (_name, lose) => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 110)]);
    await h.to("09:00:05");
    lose(h);
    h.answers.push(page([bar(t, 115, 4)]));
    await h.to("09:02:00");
    expect(h.confirmed()).toEqual([[t, 110, "incomplete"], [t, 115, "complete"]]);
    expect(h.asked).toHaveLength(1);
  });

  test.each([
    ["원천이 돌아왔다고 알리면", (h: ReturnType<typeof harness>) => h.restore()],
    ["다시 구독되면", (h: ReturnType<typeof harness>) => h.resubscribed()],
  ])("봉이 끝나기 전에 %s 재생이 다 왔는지 알 수 없으므로 그 봉은 조회로 대조하고, 그 뒤에 시작한 봉은 바로 완전하다", async (_name, restored) => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 110)]);
    await h.to("09:00:05");
    h.lose("socket_close");
    await h.to("09:00:20");
    restored(h);
    h.push("delta", "08:59:00", [minute("09:00:00", 112, 3)]);
    h.answers.push(page([bar(t, 112, 3)]));
    await h.to("09:01:30");
    h.push("delta", "08:59:00", [minute("09:01:00", 120)]);
    await h.to("09:02:30");
    expect(h.confirmed()).toEqual([[t, 112, "incomplete"], [t, 112, "complete"], [sec("09:01:00"), 120, "complete"]]);
    expect(h.asked).toHaveLength(1);
  });

  test("끊긴 사이에 지나간 봉들은 다음 체결이 와도 incomplete다", async () => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 110)]);
    await h.to("09:00:05");
    h.lose("socket_close");
    await h.to("09:03:10");
    h.resubscribed();
    h.push("delta", "08:59:00", [minute("09:01:00", 101), minute("09:02:00", 102), minute("09:03:00", 103)]);
    expect(h.confirmed().map(([at, , whole]) => [at, whole])).toEqual([
      [t, "incomplete"],
      [sec("09:01:00"), "incomplete"],
      [sec("09:02:00"), "incomplete"],
    ]);
  });

  test("이미 확정한 뒤에 끊기면 그 봉은 다시 묻지 않는다", async () => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 110)]);
    await h.to("09:01:02");
    h.lose("socket_close");
    await h.to("09:05:00");
    expect(h.confirmed()).toEqual([[t, 110, "complete"]]);
    expect(h.asked).toEqual([]);
  });

  test("받기 전부터 열려 있던 구간은 incomplete로 확정하고 조회 값이 같으면 완전한 값을 다시 보낸다", async () => {
    const h = harness({ seed: bar(t, 100, 5) });
    h.push("snapshot", "09:00:30", [minute("09:00:00", 100)]);
    h.answers.push(page([bar(t, 100, 5)]));
    await h.to("09:01:12.999");
    expect(h.asked).toEqual([]);
    await h.to("09:01:16");
    expect(h.asked[0]).toBeGreaterThanOrEqual(kst("09:01:13"));
    expect(h.asked[0]).toBeLessThan(kst("09:01:13") + BAR_CHECK_SPREAD_MS);
    expect(h.confirmed()).toEqual([[t, 100, "incomplete"], [t, 100, "complete"]]);
  });

  test("가장 새 확정 봉의 조회 값이 다르면 그 값을 완전한 confirmed로 보낸다", async () => {
    const h = harness({ seed: bar(t, 100, 5) });
    h.push("snapshot", "09:00:30", [minute("09:00:00", 100)]);
    h.answers.push(page([bar(t, 103, 7)]));
    await h.to("09:01:30");
    expect(h.confirmed()).toEqual([[t, 100, "incomplete"], [t, 103, "complete"]]);
    expect(h.asked).toHaveLength(1);
  });

  test("뒤 봉이 이미 확정됐고 조회 값이 다르면 다시 받게 한다", async () => {
    const h = harness({ seed: bar(t, 100, 5) });
    h.push("snapshot", "09:00:30", [minute("09:00:00", 100)]);
    await h.to("09:01:03");
    h.push("delta", "09:00:30", [minute("09:01:00", 101)]);
    h.push("delta", "09:00:30", [minute("09:02:00", 102)]);
    h.answers.push(page([bar(t, 103, 7)]));
    await h.to("09:01:30");
    expect(h.got.filter((event) => event.type === "reload")).toMatchObject([{ reason: "replaced", from: t }]);
  });

  test("조회가 실패하거나 저장해 둔 값이면 세 번까지 다시 묻고 그만둔다", async () => {
    const h = harness({ seed: bar(t, 100, 5) });
    h.push("snapshot", "09:00:30", [minute("09:00:00", 100)]);
    h.answers.push(new Error("끊김"), page([bar(t, 999)], "saved"), page([]), new Error("끊김"));
    await h.to("09:10:00");
    expect(h.asked).toHaveLength(4);
    expect(h.confirmed()).toEqual([[t, 100, "incomplete"]]);
  });

  test("확정 뒤의 늦은 체결은 bar가 아니라 confirmed로 고친다", async () => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 100)]);
    await h.to("09:01:02");
    const before = h.got.length;
    h.push("delta", "08:59:00", [minute("09:00:00", 100)]);
    expect(h.got).toHaveLength(before);
    h.push("delta", "08:59:00", [minute("09:00:00", 104, 3)]);
    expect(h.got.slice(before)).toMatchObject([{ type: "confirmed", bar: { t, c: 104, v: 3 } }]);
  });

  test("이미 타이머로 확정한 봉은 다음 체결이 와도 다시 확정하지 않는다", async () => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 100)]);
    await h.to("09:03:00");
    h.push("delta", "08:59:00", [minute("09:03:00", 101)]);
    expect(h.confirmed()).toEqual([[t, 100, "complete"]]);
    expect(h.got.at(-1)).toMatchObject({ type: "bar", bar: { t: sec("09:03:00") } });
  });

  test("잠든 사이 시계만 지난 뒤 메시지가 오면 타이머를 기다리지 않고 확정한다", () => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 100)]);
    vi.setSystemTime(kst("09:30:00"));
    h.push("delta", "08:59:00", []);
    expect(h.confirmed()).toEqual([[t, 100, "complete"]]);
  });

  test("열기 전에 끝난 봉은 타이머로 확정하지 않는다", async () => {
    const h = harness({ openAt: "09:10:00" });
    h.push("snapshot", "08:59:00", [minute("09:00:00", 100)]);
    await h.to("09:20:00");
    expect(h.confirmed()).toEqual([]);
  });

  test("다시 받기 시작하면 걸어 둔 타이머를 버린다", async () => {
    const h = harness();
    h.push("snapshot", "08:59:00", [minute("09:00:00", 100)]);
    h.stop();
    await h.to("09:05:00");
    expect(h.confirmed()).toEqual([]);
  });

  test("조회하는 중에 구독을 풀면 요청을 끊고 다시 묻지 않는다", async () => {
    const h = harness({ seed: bar(t, 100, 5) });
    h.push("snapshot", "09:00:30", [minute("09:00:00", 100)]);
    h.answers.push(new Error("끊김"));
    await h.to("09:01:17");
    h.stop();
    await h.to("09:10:00");
    expect(h.asked).toHaveLength(1);
  });

  test("일봉은 20:00:10에 incomplete로 확정하고 조회로 마무리하며 그 뒤에는 bar를 보내지 않는다", async () => {
    const day = sec("00:00:00");
    const h = harness({ period: "D", openAt: "19:59:00", seed: bar(day, 100, 50) });
    h.push("snapshot", "19:58:00", [minute("19:59:00", 101)]);
    await vi.advanceTimersByTimeAsync(0);
    h.answers.push(page([bar(day, 101, 51)]));
    await h.to("20:00:09.999");
    expect(h.confirmed()).toEqual([]);
    await h.to("20:00:45");
    expect(h.confirmed()).toEqual([[day, 101, "incomplete"], [day, 101, "complete"]]);
    const before = h.got.length;
    h.push("delta", "19:58:00", [minute("19:59:00", 102, 2)]);
    expect(h.got.slice(before)).toMatchObject([{ type: "confirmed", bar: { t: day, c: 102 }, incomplete: true }]);
  });

  test.each([
    [0, "20:00:13"],
    [0.5, "20:00:28"],
    [0.999, "20:00:42.970"],
  ])("일봉의 확인 조회는 30초에 퍼져 난수 %s 이면 %s 에 묻는다", async (random, askedAt) => {
    vi.spyOn(Math, "random").mockReturnValue(random);
    const day = sec("00:00:00");
    const h = harness({ period: "D", openAt: "19:59:00", seed: bar(day, 100, 50) });
    h.push("snapshot", "19:58:00", [minute("19:59:00", 101)]);
    await vi.advanceTimersByTimeAsync(0);
    h.answers.push(page([bar(day, 101, 51)]));
    await h.to("20:01:00");
    expect(h.asked).toEqual([kst(askedAt)]);
    vi.restoreAllMocks();
  });

  test("일봉의 확인이 가장 늦게 퍼지고 세 번 다시 물어도 값은 닫은 지 90초 안에 온다", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999);
    const day = sec("00:00:00");
    const h = harness({ period: "D", openAt: "19:59:00", seed: bar(day, 100, 50) });
    h.push("snapshot", "19:58:00", [minute("19:59:00", 101)]);
    await vi.advanceTimersByTimeAsync(0);
    h.answers.push(page([]), page([]), page([]), page([bar(day, 101, 51)]));
    await h.to("20:01:40");
    expect(h.confirmed()).toEqual([[day, 101, "incomplete"], [day, 101, "complete"]]);
    expect(h.asked).toHaveLength(4);
    vi.restoreAllMocks();
  });

  test("연봉처럼 타이머 한도보다 먼 끝도 일찍 울리지 않는다", async () => {
    const year = sec("00:00:00", "2026-01-01");
    const h = harness({ period: "Y", openAt: "10:00:00", seed: bar(year, 100, 50) });
    h.push("snapshot", "09:59:00", [minute("10:00:00", 101)]);
    await vi.advanceTimersByTimeAsync(0);
    await h.to("20:00:09", "2026-12-31");
    expect(h.confirmed()).toEqual([]);
    await h.to("20:00:10", "2026-12-31");
    expect(h.confirmed()).toEqual([[year, 101, "incomplete"]]);
  });
});
