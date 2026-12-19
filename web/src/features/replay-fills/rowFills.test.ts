import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { ReplayFill } from "../../journal/replayFills";
import { type BookLevel, buildDefaultLadder, buildLadder, LADDER_ROWS, type LadderRow, ROWS_ABOVE_BASE, repeatedPrices } from "../market-window/ladder";
import { type LadderRowSlots, PriceLadder } from "../market-window/PriceLadder";
import { fillAt, fillMarkWidths, fillTitle, ladderFillsOf, ladderFillSummaryOf, sameLadderFills, sameLadderFillSummary, snapToTick } from "./rowFills";

const NOW = 33_000;
const fill = (side: "buy" | "sell", price: number, quantity: number, secondOfDay = NOW): ReplayFill => ({ side, price, quantity, secondOfDay });

describe("호가 단위 보정", () => {
  test("호가 단위에 맞는 가격은 그대로 두고 어긋난 평균가는 가장 가까운 호가 단위로 맞춘다", () => {
    expect(snapToTick(190_100, "stock")).toBe(190_100);
    expect(snapToTick(190_130, "stock")).toBe(190_100);
    expect(snapToTick(190_150, "stock")).toBe(190_200);
    expect(snapToTick(49_975, "stock")).toBe(50_000);
    expect(snapToTick(10_003, "etf")).toBe(10_005);
  });
});

describe("체결 잔상 창 합산", () => {
  test("창 안의 같은 방향·가격은 수량을 더하고 방향이 다르면 따로 두며 창 밖은 뺀다", () => {
    const fills = ladderFillsOf(
      [
        fill("buy", 70_000, 9, NOW - 3),
        fill("buy", 70_000, 3, NOW - 2),
        fill("buy", 70_000, 2, NOW - 1),
        fill("sell", 70_000, 4, NOW),
        fill("sell", 70_100, 1, NOW - 2),
        fill("buy", 70_200, 6, NOW + 1),
      ],
      "fill",
      "stock",
      NOW,
    );
    expect(fills?.byPrice.get(70_000)).toEqual({
      buy: { quantity: 5, opacity: 0.75 },
      sell: { quantity: 4, opacity: 1 },
    });
    expect(fills?.byPrice.get(70_100)).toEqual({
      buy: null,
      sell: { quantity: 1, opacity: 0.5 },
    });
    expect(fills?.byPrice.get(70_200)).toBeUndefined();
  });

  test("시각이 나아가면 투명도가 줄어들고 창이 지나면 사라지며 같은 시각으로 돌아오면 같은 값이다", () => {
    const source = [fill("buy", 70_000, 5, NOW)];
    const at0 = ladderFillsOf(source, "fill", "stock", NOW);
    const at1 = ladderFillsOf(source, "fill", "stock", NOW + 1);
    const at2 = ladderFillsOf(source, "fill", "stock", NOW + 2);
    const at3 = ladderFillsOf(source, "fill", "stock", NOW + 3);
    expect(at0?.byPrice.get(70_000)?.buy).toEqual({ quantity: 5, opacity: 1 });
    expect(at1?.byPrice.get(70_000)?.buy).toEqual({ quantity: 5, opacity: 0.75 });
    expect(at2?.byPrice.get(70_000)?.buy).toEqual({ quantity: 5, opacity: 0.5 });
    expect(at3).toBeNull();
    expect(ladderFillsOf(source, "fill", "stock", NOW + 1)).toEqual(at1);
  });

  test("배속이 높으면 잔상 창이 늘어난다", () => {
    const source = [fill("buy", 70_000, 5, NOW)];
    expect(ladderFillsOf(source, "fill", "stock", NOW + 6, 1)).toBeNull();
    expect(ladderFillsOf(source, "fill", "stock", NOW + 6, 10)?.byPrice.get(70_000)?.buy).toEqual({ quantity: 5, opacity: 0.5 });
    expect(ladderFillsOf(source, "fill", "stock", NOW + 9, 10)).toBeNull();
  });

  test("호가 단위에 맞지 않는 한투 평균가는 가장 가까운 호가 줄에 합쳐진다", () => {
    const fills = ladderFillsOf([fill("buy", 70_020, 3), fill("buy", 69_980, 2), fill("buy", 70_000, 1)], "order", "stock", NOW);
    expect([...fills!.byPrice]).toEqual([[70_000, { buy: { quantity: 6, opacity: 1 }, sell: null }]]);
  });

  test("체결이 없으면 null이고 키움은 설명이 없고 한투는 주문 시각 기준 설명이 붙는다", () => {
    expect(ladderFillsOf([], "fill", "stock", NOW)).toBeNull();
    expect(ladderFillsOf([fill("buy", 70_000, 1)], "fill", "stock", NOW)?.note).toBeNull();
    expect(ladderFillsOf([fill("buy", 70_000, 1)], "order", "stock", NOW)?.note).toBe("주문 시각 기준");
  });

  test("내용이 같으면 같은 체결 집합으로 본다", () => {
    const a = ladderFillsOf([fill("buy", 70_000, 3), fill("sell", 70_100, 1)], "fill", "stock", NOW);
    const b = ladderFillsOf([fill("sell", 70_100, 1), fill("buy", 70_000, 3)], "fill", "stock", NOW);
    expect(sameLadderFills(a, b)).toBe(true);
    expect(sameLadderFills(a, ladderFillsOf([fill("buy", 70_000, 4), fill("sell", 70_100, 1)], "fill", "stock", NOW))).toBe(false);
    expect(sameLadderFills(a, ladderFillsOf([fill("buy", 70_000, 3), fill("sell", 70_100, 1)], "fill", "stock", NOW + 1))).toBe(false);
    expect(sameLadderFills(a, ladderFillsOf([fill("buy", 70_000, 3), fill("sell", 70_100, 1)], "order", "stock", NOW))).toBe(false);
    expect(sameLadderFills(null, null)).toBe(true);
    expect(sameLadderFills(a, null)).toBe(false);
  });

  test("당일 누적 체결 요약은 방향별 수량·건수와 시각 설명을 담는다", () => {
    expect(ladderFillSummaryOf([], "fill")).toBeNull();
    const kiwoom = ladderFillSummaryOf([fill("buy", 70_000, 3), fill("sell", 70_100, 4)], "fill");
    const kis = ladderFillSummaryOf([fill("buy", 70_000, 3), fill("sell", 70_100, 4)], "order");
    expect(kiwoom).toEqual({ buy: { quantity: 3, count: 1 }, sell: { quantity: 4, count: 1 }, note: null });
    expect(kis?.note).toBe("주문 시각 기준");
    expect(sameLadderFillSummary(kiwoom, ladderFillSummaryOf([fill("sell", 70_100, 4), fill("buy", 70_000, 3)], "fill"))).toBe(true);
    expect(sameLadderFillSummary(kiwoom, kis)).toBe(false);
    expect(sameLadderFillSummary(null, null)).toBe(true);
    expect(sameLadderFillSummary(kiwoom, null)).toBe(false);
  });

  test("표시 문구는 방향과 수량이고 한투면 끝에 주문 시각 기준이 붙는다", () => {
    expect(fillTitle("buy", 1_250, null)).toBe("매수 1,250");
    expect(fillTitle("sell", 5, "주문 시각 기준")).toBe("매도 5 · 주문 시각 기준");
  });
});

const level = (price: number, quantity: number): BookLevel => ({ price, quantity, change: 0 });
const side = (from: number, step: number, quantity: number) => Array.from({ length: ROWS_ABOVE_BASE }, (_, i) => level(from + step * i, quantity + i));
const crossed = (): readonly LadderRow[] =>
  buildDefaultLadder({ asks: side(855_000, 1_000, 177), bids: side(855_000, -1_000, 45), lastPrice: 855_000, previousClose: 855_000, bounds: { lower: null, upper: null }, tickRule: "stock" });

describe("교차 호가", () => {
  test("같은 가격이 두 줄이면 매수는 두 번째(repeat) 줄에만, 매도는 첫 줄에만 붙는다", () => {
    const rows = crossed();
    const repeated = repeatedPrices(rows);
    const fills = ladderFillsOf([fill("buy", 855_000, 5), fill("sell", 855_000, 3)], "fill", "stock", NOW);
    const upper = rows[ROWS_ABOVE_BASE - 1]!;
    const lower = rows[ROWS_ABOVE_BASE]!;
    expect([upper.price, upper.repeat, lower.price, lower.repeat]).toEqual([855_000, false, 855_000, true]);
    expect([fillAt(fills, "sell", upper, repeated), fillAt(fills, "buy", upper, repeated)]).toEqual([{ quantity: 3, opacity: 1 }, null]);
    expect([fillAt(fills, "sell", lower, repeated), fillAt(fills, "buy", lower, repeated)]).toEqual([null, { quantity: 5, opacity: 1 }]);
  });

  test("사다리에 없는 가격과 빈 줄에는 붙지 않는다", () => {
    const rows = crossed();
    const fills = ladderFillsOf([fill("buy", 700_000, 5)], "fill", "stock", NOW);
    expect(rows.every((row) => fillAt(fills, "buy", row, repeatedPrices(rows)) === null)).toBe(true);
    expect(fillAt(fills, "buy", { ...rows[0]!, price: null }, null)).toBeNull();
  });
});

const slotRows = buildLadder({
  asks: Array.from({ length: 10 }, (_, i) => level(70_100 + 100 * i, 100 + i)),
  bids: Array.from({ length: 10 }, (_, i) => level(70_000 - 100 * i, 200 + i)),
  lastPrice: 70_000,
  previousClose: 70_000,
  bounds: { lower: null, upper: null },
  tickRule: "stock",
});
const slots: LadderRowSlots = { infoCard: () => createElement("em", null, "card"), bottomLeft: () => createElement("em", null, "box") };
const markup = (fills: ReturnType<typeof ladderFillsOf>, rowSlots?: LadderRowSlots) =>
  renderToStaticMarkup(createElement(PriceLadder, { rows: slotRows, previousClose: 70_000, fills, rowSlots }));
const marks = (html: string) => [...html.matchAll(/<span class="fill-mark" role="img" data-testid="ladder-fill" data-side="(\w+)" data-price="(\d+)" data-quantity="(\d+)"[^>]*style="opacity:([^"]+)"[^>]*title="([^"]*)"/g)].map((m) => ({ side: m[1], price: Number(m[2]), quantity: Number(m[3]), opacity: Number(m[4]), title: m[5] }));


describe("10호가창 체결 표시", () => {
  test("매수와 매도가 각자의 호가 줄에 방향·가격·수량·투명도와 함께 나타난다", () => {
    const html = markup(ladderFillsOf([fill("buy", 70_000, 5, NOW - 1), fill("sell", 70_300, 7, NOW)], "fill", "stock", NOW));
    expect(marks(html)).toEqual([
      { side: "sell", price: 70_300, quantity: 7, opacity: 1, title: "매도 7" },
      { side: "buy", price: 70_000, quantity: 5, opacity: 0.75, title: "매수 5" },
    ]);
    expect(html).toContain('data-fill-sell=""');
    expect(html).toContain('data-fill-buy=""');
  });

  test("한투 체결은 title에 주문 시각 기준이 붙고 호가 단위에 어긋난 가격은 가까운 줄에 합쳐진다", () => {
    const html = markup(ladderFillsOf([fill("buy", 70_020, 2), fill("buy", 69_990, 1)], "order", "stock", NOW));
    expect(marks(html)).toEqual([{ side: "buy", price: 70_000, quantity: 3, opacity: 1, title: "매수 3 · 주문 시각 기준" }]);
    expect(html).toContain('aria-label="매수 3 · 주문 시각 기준"');
  });

  test("사다리 밖 가격과 체결이 없는 경우에는 표시가 없다", () => {
    expect(marks(markup(ladderFillsOf([fill("buy", 90_000, 2)], "fill", "stock", NOW)))).toEqual([]);
    expect(marks(markup(null))).toEqual([]);
  });

  test("체결 목록은 매도 표시가 있는 줄만, 정보 카드는 구역에 매수 표시가 있을 때만 자리를 내준다", () => {
    const plain = markup(ladderFillsOf([fill("sell", 70_300, 7), fill("buy", 70_000, 5)], "fill", "stock", NOW), slots);
    expect(plain).not.toContain("data-fill-gutter");
    const sells: (readonly number[])[] = [];
    const boxZone = markup(ladderFillsOf([fill("sell", 70_000, 7)], "fill", "stock", NOW), { ...slots, bottomLeft: (_rowCount, fillSells) => { sells.push(fillSells); return null; } });
    expect(sells).toEqual([[7, 0, 0, 0, 0, 0, 0, 0, 0, 0]]);
    expect(boxZone.match(/--fill-box-full/g)).toHaveLength(1);
    expect(boxZone).not.toMatch(/class="mw-info-cell" data-fill-gutter/);
    const cardZone = markup(ladderFillsOf([fill("buy", 70_600, 12_345)], "fill", "stock", NOW), slots);
    expect(cardZone).toMatch(/class="mw-info-cell" data-fill-gutter=""/);
    expect(cardZone).not.toContain("--fill-box-full");
  });

  test("여백 폭은 구역 안 가장 긴 수량에 맞고 수량이 길수록 넓다", () => {
    expect(fillMarkWidths([0, 0])).toBeNull();
    const short = fillMarkWidths([5])!;
    const long = fillMarkWidths([5, 1_234_567])!;
    expect(short.short).toMatch(/^calc\(var\(--mw-card-fs, var\(--fs-xs\)\) \* [\d.]+\)$/);
    const em = (value: string) => Number(value.match(/\* ([\d.]+)\)$/)![1]);
    expect(em(long.short)).toBeGreaterThan(em(short.short));
    expect(em(short.full)).toBeGreaterThan(em(short.short));
  });

  test("표시는 방향과 수량이 한 덩어리이고 잔량 칸 안에 놓여 잔량 숫자와 겹치지 않는다", () => {
    const html = markup(ladderFillsOf([fill("sell", 70_300, 7), fill("buy", 70_000, 12_345)], "fill", "stock", NOW));
    expect(html).toMatch(/<div class="mw-qty" data-side="ask">[^]*?<span class="fill-mark"[^>]*data-side="sell"[^>]*><i class="fill-lead">매<\/i><span class="fill-core"><i>도<\/i> <b>7<\/b><\/span><\/span>[^]*?<span class="mw-qty-value">/);
    expect(html).toMatch(/<span class="mw-qty-value">[^<]*<\/span><span class="fill-mark"[^>]*data-side="buy"[^>]*><i class="fill-lead">매<\/i><span class="fill-core"><i>수<\/i> <b>12,345<\/b>/);
  });

  test("체결 목록 구역 줄의 매도 표시와 정보 카드 구역 줄의 매수 표시만 구역 여백 안에 두도록 줄에 구역을 적는다", () => {
    const html = markup(ladderFillsOf([fill("sell", 70_000, 7), fill("buy", 70_600, 12_345)], "fill", "stock", NOW), slots);
    expect(html.match(/data-fill-zone="box"/g)).toHaveLength(10);
    expect(html.match(/data-fill-zone="card"/g)).toHaveLength(10);
    const withFourLines = markup(ladderFillsOf([fill("sell", 70_000, 7), fill("buy", 70_600, 12_345)], "fill", "stock", NOW), { ...slots, infoLineCount: 4 });
    expect(withFourLines.match(/data-fill-zone="card"/g)).toHaveLength(4);
    expect(html).toMatch(/class="mw-ladder"[^>]*style="[^"]*--fill-card-full:calc\([^"]*--fill-card-short:calc\(/);
    expect(markup(ladderFillsOf([fill("sell", 70_000, 7)], "fill", "stock", NOW))).not.toContain("data-fill-zone");
  });

  test("줄 수와 줄 안의 칸 구성은 표시 유무와 상관없이 같다", () => {
    const withFills = markup(ladderFillsOf([fill("buy", 70_000, 5)], "fill", "stock", NOW));
    const without = markup(null);
    expect(withFills.match(/class="mw-lr"/g)).toHaveLength(LADDER_ROWS);
    expect(without.match(/class="mw-lr"/g)).toHaveLength(LADDER_ROWS);
    expect(withFills.replace(/<span class="fill-mark".*?<\/b><\/span><\/span>/g, "").replace(/ data-fill-buy=""/g, "")).toBe(without);
  });
});
