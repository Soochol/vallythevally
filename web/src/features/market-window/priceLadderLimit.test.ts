import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { LadderRow } from "./ladder";
import { limitSideOf, PriceLadder } from "./PriceLadder";

const row = (price: number | null, current = false): LadderRow => ({ key: `${price}${current}`, price, ask: null, bid: null, askRatio: 0, bidRatio: 0, askUnreceived: false, bidUnreceived: false, current, repeat: false, rate: null });

const ladder = (prices: (number | null)[], currentIndex: number): LadderRow[] => prices.map((price, index) => row(price, index === currentIndex));

const limits = { upper: 91_000, lower: 49_000 };

const renderLadder = (rows: readonly LadderRow[], previousClose: number | null, bounds: { upper: number | null; lower: number | null } | null = null) =>
  renderToStaticMarkup(createElement(PriceLadder, { rows, previousClose, limits: bounds }));

const currentLayerOf = (html: string) => /<div class="mw-current-layer"[^>]*>/.exec(html)?.[0] ?? "";

test("현재가가 상한가와 같으면 상한이다", () => {
  expect(limitSideOf(ladder([null, null, 91_000, 90_900], 2), limits)).toBe("up");
});

test("현재가가 하한가와 같으면 하한이다", () => {
  expect(limitSideOf(ladder([49_100, 49_000, null, null], 1), limits)).toBe("down");
});

test("상한가보다 한 호가 아래면 상한이 아니다", () => {
  expect(limitSideOf(ladder([null, 91_000, 90_900], 2), limits)).toBeNull();
});

test("위가 비어 있어도 한도값이 다르면 상한이 아니다", () => {
  expect(limitSideOf(ladder([null, null, 80_000, 79_900], 2), limits)).toBeNull();
});

test("한도값이 없거나 현재가 행이 없으면 아니다", () => {
  expect(limitSideOf(ladder([null, 91_000], 1), null)).toBeNull();
  expect(limitSideOf(ladder([null, 91_000], 1), { upper: null, lower: null })).toBeNull();
  expect(limitSideOf(ladder([null, 91_000], -1), limits)).toBeNull();
});

test("현재가 테두리 층은 전일 종가 대비 방향에 따라 data-tone을 싣고 종가가 없으면 flat이다", () => {
  expect(currentLayerOf(renderLadder(ladder([70_100, 70_000, 69_900], 0), 70_000))).toContain('data-testid="ladder-current-box" data-tone="up"');
  expect(currentLayerOf(renderLadder(ladder([70_100, 70_000, 69_900], 2), 70_000))).toContain('data-testid="ladder-current-box" data-tone="down"');
  expect(currentLayerOf(renderLadder(ladder([70_100, 70_000, 69_900], 1), 70_000))).toContain('data-testid="ladder-current-box" data-tone="flat"');
  expect(currentLayerOf(renderLadder(ladder([70_100, 70_000, 69_900], 0), null))).toContain('data-testid="ladder-current-box" data-tone="flat"');
});

test("상·하한가 현재가는 전일 종가가 없어도 상·하 뱃지와 가격 칸 data-limit, 테두리 data-tone을 방향에 맞춘다", () => {
  for (const previousClose of [70_000, null]) {
    const upper = renderLadder(ladder([null, 91_000, 90_900], 1), previousClose, limits);
    expect(upper).toContain('<i class="mw-px-limit" data-side="up" data-testid="ladder-limit">상</i>');
    expect(upper).toMatch(/class="mw-px[^"]*" data-limit="up"/);
    expect(currentLayerOf(upper)).toContain('data-testid="ladder-current-box" data-tone="up"');

    const lower = renderLadder(ladder([49_100, 49_000, null], 1), previousClose, limits);
    expect(lower).toContain('<i class="mw-px-limit" data-side="down" data-testid="ladder-limit">하</i>');
    expect(lower).toMatch(/class="mw-px[^"]*" data-limit="down"/);
    expect(currentLayerOf(lower)).toContain('data-testid="ladder-current-box" data-tone="down"');
  }
});
