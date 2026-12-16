import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { ReplayFill } from "../../journal/replayFills";
import { type BookLevel, buildDefaultLadder, buildLadder, LADDER_ROWS, type LadderRow, ROWS_ABOVE_BASE, repeatedPrices } from "../market-window/ladder";
import { type LadderRowSlots, PriceLadder } from "../market-window/PriceLadder";
import { fillMarkWidths, fillQuantityAt, fillTitle, ladderFillsOf, sameLadderFills, snapToTick } from "./rowFills";

const fill = (side: "buy" | "sell", price: number, quantity: number, secondOfDay = 33_000): ReplayFill => ({ side, price, quantity, secondOfDay });

describe("호가 단위 보정", () => {
  test("호가 단위에 맞는 가격은 그대로 두고 어긋난 평균가는 가장 가까운 호가 단위로 맞춘다", () => {
    expect(snapToTick(190_100, "stock")).toBe(190_100);
    expect(snapToTick(190_130, "stock")).toBe(190_100);
    expect(snapToTick(190_150, "stock")).toBe(190_200);
    expect(snapToTick(49_975, "stock")).toBe(50_000);
    expect(snapToTick(10_003, "etf")).toBe(10_005);
  });
});

describe("체결 합산", () => {
  test("같은 방향·가격은 수량을 더하고 방향이 다르면 따로 둔다", () => {
    const fills = ladderFillsOf([fill("buy", 70_000, 3), fill("buy", 70_000, 2), fill("sell", 70_000, 4), fill("sell", 70_100, 1)], "fill", "stock");
    expect(fills?.byPrice.get(70_000)).toEqual({ buy: 5, sell: 4 });
    expect(fills?.byPrice.get(70_100)).toEqual({ buy: 0, sell: 1 });
  });

  test("호가 단위에 맞지 않는 한투 평균가는 가장 가까운 호가 줄에 합쳐진다", () => {
    const fills = ladderFillsOf([fill("buy", 70_020, 3), fill("buy", 69_980, 2), fill("buy", 70_000, 1)], "order", "stock");
    expect([...fills!.byPrice]).toEqual([[70_000, { buy: 6, sell: 0 }]]);
  });

  test("체결이 없으면 null이고 키움은 설명이 없고 한투는 주문 시각 기준 설명이 붙는다", () => {
    expect(ladderFillsOf([], "fill", "stock")).toBeNull();
    expect(ladderFillsOf([fill("buy", 70_000, 1)], "fill", "stock")?.note).toBeNull();
    expect(ladderFillsOf([fill("buy", 70_000, 1)], "order", "stock")?.note).toBe("주문 시각 기준");
  });

  test("내용이 같으면 같은 체결 집합으로 본다", () => {
    const a = ladderFillsOf([fill("buy", 70_000, 3), fill("sell", 70_100, 1)], "fill", "stock");
    const b = ladderFillsOf([fill("sell", 70_100, 1), fill("buy", 70_000, 3)], "fill", "stock");
    expect(sameLadderFills(a, b)).toBe(true);
    expect(sameLadderFills(a, ladderFillsOf([fill("buy", 70_000, 4), fill("sell", 70_100, 1)], "fill", "stock"))).toBe(false);
    expect(sameLadderFills(a, ladderFillsOf([fill("buy", 70_000, 3), fill("sell", 70_100, 1)], "order", "stock"))).toBe(false);
    expect(sameLadderFills(null, null)).toBe(true);
    expect(sameLadderFills(a, null)).toBe(false);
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
    const fills = ladderFillsOf([fill("buy", 855_000, 5), fill("sell", 855_000, 3)], "fill", "stock");
    const upper = rows[ROWS_ABOVE_BASE - 1]!;
    const lower = rows[ROWS_ABOVE_BASE]!;
    expect([upper.price, upper.repeat, lower.price, lower.repeat]).toEqual([855_000, false, 855_000, true]);
    expect([fillQuantityAt(fills, "sell", upper, repeated), fillQuantityAt(fills, "buy", upper, repeated)]).toEqual([3, 0]);
    expect([fillQuantityAt(fills, "sell", lower, repeated), fillQuantityAt(fills, "buy", lower, repeated)]).toEqual([0, 5]);
  });

  test("사다리에 없는 가격과 빈 줄에는 붙지 않는다", () => {
    const rows = crossed();
    const fills = ladderFillsOf([fill("buy", 700_000, 5)], "fill", "stock");
    expect(rows.every((row) => fillQuantityAt(fills, "buy", row, repeatedPrices(rows)) === 0)).toBe(true);
    expect(fillQuantityAt(fills, "buy", { ...rows[0]!, price: null }, null)).toBe(0);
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
const marks = (html: string) => [...html.matchAll(/<span class="fill-mark" role="img" data-testid="ladder-fill" data-side="(\w+)" data-price="(\d+)" data-quantity="(\d+)"[^>]*title="([^"]*)"/g)].map((m) => ({ side: m[1], price: Number(m[2]), quantity: Number(m[3]), title: m[4] }));


const fixedBounds = { lower: 49_000, upper: 91_000 };
const fixedMarkup = (fills: ReturnType<typeof ladderFillsOf>) =>
  renderToStaticMarkup(createElement(PriceLadder, { rows: slotRows, previousClose: 70_000, fills, limitRows: true, limitRowBounds: fixedBounds }));
const fixedRow = (html: string, kind: "upper" | "lower") => {
  const start = html.indexOf(`<div class="mw-limit" data-limit-row="${kind}"`);
  const next = html.slice(start + 1).search(/<div class="mw-(lr|limit|current-layer)/);
  return html.slice(start, next < 0 ? undefined : start + 1 + next);
};

describe("고정 상·하한가 줄 체결 표시", () => {
  test("상한가 줄에는 그 가격의 매수·매도가, 하한가 줄에는 그 가격의 체결이 붙는다", () => {
    const html = fixedMarkup(ladderFillsOf([fill("buy", 91_000, 5), fill("sell", 91_000, 2), fill("sell", 49_000, 7)], "fill", "stock"));
    expect(marks(fixedRow(html, "upper"))).toEqual([
      { side: "sell", price: 91_000, quantity: 2, title: "매도 2" },
      { side: "buy", price: 91_000, quantity: 5, title: "매수 5" },
    ]);
    expect(marks(fixedRow(html, "lower"))).toEqual([{ side: "sell", price: 49_000, quantity: 7, title: "매도 7" }]);
    expect(marks(html)).toHaveLength(3);
  });

  test("상·하한가 줄 가격이 아닌 체결은 고정 줄에 붙지 않는다", () => {
    const html = fixedMarkup(ladderFillsOf([fill("buy", 70_000, 5)], "fill", "stock"));
    expect(marks(fixedRow(html, "upper"))).toEqual([]);
    expect(marks(fixedRow(html, "lower"))).toEqual([]);
  });
});

describe("10호가창 체결 표시", () => {
  test("매수와 매도가 각자의 호가 줄에 방향·가격·수량과 함께 나타난다", () => {
    const html = markup(ladderFillsOf([fill("buy", 70_000, 5), fill("sell", 70_300, 7)], "fill", "stock"));
    expect(marks(html)).toEqual([
      { side: "sell", price: 70_300, quantity: 7, title: "매도 7" },
      { side: "buy", price: 70_000, quantity: 5, title: "매수 5" },
    ]);
    expect(html).toContain('data-fill-sell=""');
    expect(html).toContain('data-fill-buy=""');
  });

  test("한투 체결은 title에 주문 시각 기준이 붙고 호가 단위에 어긋난 가격은 가까운 줄에 합쳐진다", () => {
    const html = markup(ladderFillsOf([fill("buy", 70_020, 2), fill("buy", 69_990, 1)], "order", "stock"));
    expect(marks(html)).toEqual([{ side: "buy", price: 70_000, quantity: 3, title: "매수 3 · 주문 시각 기준" }]);
    expect(html).toContain('aria-label="매수 3 · 주문 시각 기준"');
  });

  test("사다리 밖 가격과 체결이 없는 경우에는 표시가 없다", () => {
    expect(marks(markup(ladderFillsOf([fill("buy", 90_000, 2)], "fill", "stock")))).toEqual([]);
    expect(marks(markup(null))).toEqual([]);
  });

  test("체결 목록은 매도 표시가 있는 줄만, 정보 카드는 구역에 매수 표시가 있을 때만 자리를 내준다", () => {
    const plain = markup(ladderFillsOf([fill("sell", 70_300, 7), fill("buy", 70_000, 5)], "fill", "stock"), slots);
    expect(plain).not.toContain("data-fill-gutter");
    const sells: (readonly number[])[] = [];
    const boxZone = markup(ladderFillsOf([fill("sell", 70_000, 7)], "fill", "stock"), { ...slots, bottomLeft: (_rowCount, fillSells) => { sells.push(fillSells); return null; } });
    expect(sells).toEqual([[7, 0, 0, 0, 0, 0, 0, 0, 0, 0]]);
    expect(boxZone.match(/--fill-box-full/g)).toHaveLength(1);
    expect(boxZone).not.toMatch(/class="mw-info-cell" data-fill-gutter/);
    const cardZone = markup(ladderFillsOf([fill("buy", 70_600, 12_345)], "fill", "stock"), slots);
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
    const html = markup(ladderFillsOf([fill("sell", 70_300, 7), fill("buy", 70_000, 12_345)], "fill", "stock"));
    expect(html).toMatch(/<div class="mw-qty" data-side="ask">[^]*?<span class="fill-mark"[^>]*data-side="sell"[^>]*><i class="fill-lead">매<\/i><span class="fill-core"><i>도<\/i> <b>7<\/b><\/span><\/span>[^]*?<span class="mw-qty-value">/);
    expect(html).toMatch(/<span class="mw-qty-value">[^<]*<\/span><span class="fill-mark"[^>]*data-side="buy"[^>]*><i class="fill-lead">매<\/i><span class="fill-core"><i>수<\/i> <b>12,345<\/b>/);
  });

  test("체결 목록 구역 줄의 매도 표시와 정보 카드 구역 줄의 매수 표시만 구역 여백 안에 두도록 줄에 구역을 적는다", () => {
    const html = markup(ladderFillsOf([fill("sell", 70_000, 7), fill("buy", 70_600, 12_345)], "fill", "stock"), slots);
    expect(html.match(/data-fill-zone="box"/g)).toHaveLength(10);
    expect(html.match(/data-fill-zone="card"/g)).toHaveLength(10);
    const withFourLines = markup(ladderFillsOf([fill("sell", 70_000, 7), fill("buy", 70_600, 12_345)], "fill", "stock"), { ...slots, infoLineCount: 4 });
    expect(withFourLines.match(/data-fill-zone="card"/g)).toHaveLength(4);
    expect(html).toMatch(/class="mw-ladder"[^>]*style="[^"]*--fill-card-full:calc\([^"]*--fill-card-short:calc\(/);
    expect(markup(ladderFillsOf([fill("sell", 70_000, 7)], "fill", "stock"))).not.toContain("data-fill-zone");
  });

  test("줄 수와 줄 안의 칸 구성은 표시 유무와 상관없이 같다", () => {
    const withFills = markup(ladderFillsOf([fill("buy", 70_000, 5)], "fill", "stock"));
    const without = markup(null);
    expect(withFills.match(/class="mw-lr"/g)).toHaveLength(LADDER_ROWS);
    expect(without.match(/class="mw-lr"/g)).toHaveLength(LADDER_ROWS);
    expect(withFills.replace(/<span class="fill-mark".*?<\/b><\/span><\/span>/g, "").replace(/ data-fill-buy=""/g, "")).toBe(without);
  });
});
