import { describe, expect, it } from "vitest";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import { EMPTY_BROKER_STATE, reduceBrokers } from "./model";
import {
  barBins,
  bigTradeThreshold,
  BOARD_COLUMNS,
  boardAxis,
  boardAxisLabels,
  boardHourTicks,
  brokerTracks,
  eventCountUntil,
  eventsUntil,
  formatBrokerShare,
  isBigTrade,
  isForeignBroker,
  listOrder,
  topBrokers,
  type BrokerTrack,
} from "./board";

const entry = (code: string, qty: number) => ({ code, name: `사${code}`, qty, qtyChange: 0 });
const feed = (t: number, buys: [string, number][], sells: [string, number][] = []): FeedBrokers => ({ t, buys: buys.map(([c, q]) => entry(c, q)), sells: sells.map(([c, q]) => entry(c, q)) });
const gridOf = (...feeds: FeedBrokers[]) => feeds.reduce((state, brokers) => reduceBrokers(state, { type: "snapshot", brokers }), EMPTY_BROKER_STATE).grid;
const track = (code: string, cumulative: number | null, events: [number, number][] = []): BrokerTrack => ({ code, name: code, cumulative, events: events.map(([t, net]) => ({ t, net, cumulative: net, first: false, gap: false })) });
const kst = (clock: string) => Date.parse(`2026-11-24T${clock}:00+09:00`) / 1000;

describe("거래원 카드 자료", () => {
  it("거래원 사건은 순매수 변화가 있는 시각만 남고 처음 관측과 끊긴 뒤 관측을 구분한다", () => {
    const tracks = brokerTracks(gridOf(feed(60, [["a", 100]], [["b", 30]]), feed(120, [["a", 150]]), feed(180, [["a", 150]], [["b", 80]])));
    const a = tracks.find((t) => t.code === "a")!;
    const b = tracks.find((t) => t.code === "b")!;
    expect(a.events.map((e) => [e.t, e.net, e.cumulative, e.first, e.gap])).toEqual([[60, 100, 100, true, false], [120, 50, 150, false, false]]);
    expect(b.events.map((e) => [e.t, e.net, e.cumulative, e.first, e.gap])).toEqual([[60, -30, -30, true, false], [180, -50, -80, false, true]]);
    expect(tracks.map((t) => [t.code, t.cumulative])).toEqual([["a", 150], ["b", -80]]);
  });

  it("막대는 시각 구간마다 순매수를 더한다", () => {
    const bins = barBins(track("a", 8, [[10, 5], [290, 7], [300, -4]]), { from: 0, to: 600 }, 300);
    expect(bins).toEqual([12, -4]);
    expect(barBins(track("a", 1, [[600, 1]]), { from: 0, to: 600 }, 300)).toEqual([0, 1]);
  });

  it("숫자 줄은 커서 시각까지의 최근 건부터다", () => {
    const t = track("a", 3, [[10, 1], [20, 1], [30, 1]]);
    expect(eventsUntil(t, 25, 5).map((e) => e.t)).toEqual([20, 10]);
    expect(eventsUntil(t, null, 2).map((e) => e.t)).toEqual([30, 20]);
    expect(eventCountUntil(t, null)).toBe(3);
    expect(eventCountUntil(t, 25)).toBe(2);
    expect(eventCountUntil(t, 5)).toBe(0);
  });

  it("축은 09:00부터 지금까지이고 마감 뒤는 15:30, 시간외 자료가 있으면 20:00까지다", () => {
    const at = (last: string, now: string) => boardAxis([kst("09:30"), kst(last)], kst(now));
    expect(at("14:19", "14:20")).toEqual({ from: kst("09:00"), to: kst("14:20") });
    expect(at("15:29", "16:00")).toEqual({ from: kst("09:00"), to: kst("15:30") });
    expect(at("17:50", "18:00")).toEqual({ from: kst("09:00"), to: kst("18:00") });
    expect(at("19:50", "22:00")).toEqual({ from: kst("09:00"), to: kst("20:00") });
    expect(boardAxis([kst("08:10"), kst("08:29")], kst("08:30"))).toEqual({ from: kst("08:10"), to: kst("08:30") });
  });

  it("개장 지연일(수능 10:00~16:30) 축은 10:00 시작·16:30 정규 마감·16:40 이후 시간외 20:00을 따른다", () => {
    const csatKst = (clock: string) => Date.parse(`2026-11-19T${clock}+09:00`) / 1000;
    const csatHours = { openMinute: 600, closeMinute: 990 };

    expect(boardAxis([csatKst("10:10:00"), csatKst("15:50:00")], csatKst("16:00:00"), csatHours)).toEqual({
      from: csatKst("10:00:00"),
      to: csatKst("16:00:00"),
    });
    expect(boardAxis([csatKst("10:10:00"), csatKst("16:30:10")], csatKst("17:00:00"), csatHours)).toEqual({
      from: csatKst("10:00:00"),
      to: csatKst("16:30:00"),
    });
    expect(boardAxis([csatKst("09:10:00"), csatKst("09:20:00")], csatKst("09:30:00"), csatHours)).toEqual({
      from: csatKst("09:10:00"),
      to: csatKst("09:30:00"),
    });
    expect(boardAxis([csatKst("10:10:00"), csatKst("16:45:00")], csatKst("18:00:00"), csatHours)).toEqual({
      from: csatKst("10:00:00"),
      to: csatKst("18:00:00"),
    });
    expect(boardAxis([csatKst("10:10:00"), csatKst("16:45:00")], csatKst("22:00:00"), csatHours)).toEqual({
      from: csatKst("10:00:00"),
      to: csatKst("20:00:00"),
    });
  });

  it("거래원 목록은 순매수가 큰 순이고 순매도와 나뉜다", () => {
    const { rows, sellStart } = listOrder([track("a", -5), track("b", 30), track("c", 7), track("d", -80)]);
    expect(rows.map((r) => r.code)).toEqual(["b", "c", "a", "d"]);
    expect(sellStart).toBe(2);
    expect(listOrder([track("a", 1)]).sellStart).toBe(1);
  });

  it("외국계 이름을 알아본다", () => {
    expect(["JP모간서울", "골드만", "모건스탠리", "키움증권", "신한투자"].map(isForeignBroker)).toEqual([true, true, true, false, false]);
  });

  it("topBrokers는 절댓값 상위 N곳을 뽑고 동률은 코드 오름차순으로 정한다", () => {
    const input = [
      track("200", 500),
      track("100", -500),
      track("300", 800),
      track("150", -500),
      track("400", 100),
    ];
    const result = topBrokers(input, 3);
    expect(result.shown.map((t) => t.code)).toEqual(["300", "100", "150"]);
    expect(result.overflow.map((t) => t.code)).toEqual(["200", "400"]);
    expect(result.rest).toEqual({ count: 2, net: 600, buyers: 2, sellers: 0, absTotal: 600 });
  });

  it("topBrokers는 10곳 이하이면 모두 보이고 기타는 비운다", () => {
    const input = Array.from({ length: 10 }, (_, i) => track(String(100 + i), (i + 1) * 10));
    const result = topBrokers(input, 10);
    expect(result.shown).toHaveLength(10);
    expect(result.overflow).toEqual([]);
    expect(result.rest).toEqual({ count: 0, net: 0, buyers: 0, sellers: 0, absTotal: 0 });
  });

  it("topBrokers는 null 누적을 0보다 뒤로 보내고 기타 합계와 매수·매도 수를 센다", () => {
    const input = [
      track("001", 900),
      track("002", -700),
      track("003", 0),
      track("004", null),
      track("005", 300),
      track("006", -200),
      track("007", 50),
    ];
    const result = topBrokers(input, 3);
    expect(result.shown.map((t) => t.code)).toEqual(["001", "002", "005"]);
    expect(result.overflow.map((t) => t.code)).toEqual(["006", "007", "003", "004"]);
    expect(result.rest).toEqual({ count: 4, net: -150, buyers: 1, sellers: 1, absTotal: 250 });
  });

  it("카드 그리드는 5열 고정이다", () => {
    expect(BOARD_COLUMNS).toBe(5);
  });

  it("정각 눈금과 시간축 라벨과 비중 문자열을 계산한다", () => {
    expect(boardHourTicks({ from: kst("09:00"), to: kst("14:30") })).toEqual([
      kst("10:00"),
      kst("11:00"),
      kst("12:00"),
      kst("13:00"),
      kst("14:00"),
    ]);
    expect(boardHourTicks({ from: kst("09:00"), to: kst("09:32") })).toEqual([]);
    expect(boardHourTicks({ from: kst("08:10"), to: kst("09:30") })).toEqual([kst("09:00")]);

    expect(boardAxisLabels({ from: kst("09:00"), to: kst("14:30") })).toEqual(["09:00", "11:00", "13:00", "14:30"]);
    expect(boardAxisLabels({ from: kst("09:00"), to: kst("15:30") })).toEqual(["09:00", "11:00", "13:00", "15:30"]);
    expect(boardAxisLabels({ from: kst("09:00"), to: kst("09:32") })).toEqual(["09:00", "09:32"]);
    expect(boardAxisLabels({ from: kst("09:00"), to: kst("20:00") })).toEqual(["09:00", "12:00", "15:00", "18:00", "20:00"]);

    expect(formatBrokerShare(0)).toBe("0%");
    expect(formatBrokerShare(0.045)).toBe("4.5%");
    expect(formatBrokerShare(0.246)).toBe("25%");
  });

  it("큰 건 강조 기준은 0이 아닌 순간 절댓값 상위 10%이고 최소 1건을 잡는다", () => {
    expect(bigTradeThreshold([])).toBe(Infinity);
    const zeroOnly = track("z", 0, [[10, 0], [20, 0]]).events;
    expect(bigTradeThreshold(zeroOnly)).toBe(Infinity);
    expect(isBigTrade(0, bigTradeThreshold(zeroOnly))).toBe(false);

    const small = track("s", 300, [[10, 100], [20, -500], [30, 200]]).events;
    const smallThreshold = bigTradeThreshold(small);
    expect(smallThreshold).toBe(500);
    expect(small.map((e) => isBigTrade(e.net, smallThreshold))).toEqual([false, true, false]);

    const twentyFive = track(
      "m",
      0,
      Array.from({ length: 25 }, (_, i) => [i * 60, (i + 1) * 10 * (i % 2 === 0 ? 1 : -1)] as [number, number]),
    ).events;
    const twentyFiveThreshold = bigTradeThreshold(twentyFive);
    expect(twentyFiveThreshold).toBe(240);
    expect(twentyFive.filter((e) => isBigTrade(e.net, twentyFiveThreshold)).map((e) => Math.abs(e.net))).toEqual([240, 250]);
  });
});
