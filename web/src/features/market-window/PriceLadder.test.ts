import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { PriceLadder, tradeBoxStart, type LadderRowSlots } from "./PriceLadder";
import { buildDefaultLadder, buildLadder } from "./ladder";

const rows = buildLadder({
  asks: [{ price: 71600, quantity: 300, change: 40 }, { price: 71700, quantity: 900, change: 0 }],
  bids: [{ price: 71500, quantity: 450, change: -20 }],
  lastPrice: 71500,
  previousClose: 70000,
  bounds: { lower: null, upper: null },
  tickRule: "stock",
});
const render = (props: Partial<Parameters<typeof PriceLadder>[0]> = {}) => renderToStaticMarkup(createElement(PriceLadder, { rows, previousClose: 70000, ...props }));

test("행은 스무 개이고 현재가 행에만 강조가 붙으며 등락률은 값이 있는 모든 행에 있다", () => {
  const html = render();
  expect(html.match(/class="mw-lr"/g)).toHaveLength(20);
  expect(html.match(/data-current/g)).toHaveLength(1);
  expect(html).toContain("<small>2.14%</small>");
  expect(html.match(/<small>/g)).toHaveLength(20);
});

test("잔량 막대는 가장 큰 잔량 900을 100%로 잡는다", () => {
  const html = render();
  expect(html).toContain("transform:scaleX(1)");
  expect(html).toContain("transform:scaleX(0.5)");
});

test("모든 행의 열 정의가 같고 왼쪽·오른쪽 칸은 slot이 있을 때만 고정 폭 열이 생긴다", () => {
  const slotted = render({ slots: { left: (row) => createElement("em", { className: "left" }, row.key), right: (row) => createElement("em", { className: "right" }, row.key) } });
  expect(render().match(/grid-template-columns:([^"]*)"/g)?.every((style) => style === 'grid-template-columns:minmax(0, 1fr) var(--mw-price-col, calc(84px + 48px)) minmax(0, 1fr)"')).toBe(true);
  expect(new Set(slotted.match(/grid-template-columns:[^"]*/g))).toEqual(new Set(["grid-template-columns:var(--od-cell-w, 64px) minmax(0, 1fr) var(--mw-price-col, calc(84px + 48px)) minmax(0, 1fr) var(--od-cell-w, 64px)"]));
  expect(slotted.match(/class="left"/g)).toHaveLength(20);
  expect(slotted.match(/class="right"/g)).toHaveLength(20);
});

test("잔량이 늘면 상승, 줄면 하락 증감 글자를 부호와 함께 잔량 칸 안에 보인다", () => {
  const html = render();
  expect(html).toContain('class="mw-qty-change" data-flash="up">+40');
  expect(html).toContain('class="mw-qty-change" data-flash="down">−20');
  expect(html).not.toContain("mw-qty-delta");
  expect(html).not.toContain("주");
  expect(html).toMatch(/mw-qty-change" data-flash="up">\+40<\/span><span class="mw-qty-value">300/);
  expect(html).toMatch(/mw-qty-value">450<\/span><span class="mw-qty-change" data-flash="down">/);
});

test("기준가가 0이면 가격은 상승색이 아니다", () => {
  const html = render({ previousClose: 0 });
  expect(html).not.toContain("mw-up");
  expect(html).not.toContain("mw-down");
});

test("정보 카드는 1~10행 높이의 겹침 층 하나로 그리고, 아래 왼쪽 자리는 11~20행을 덮는 상자 하나로 그린다", () => {
  const rowSlots: LadderRowSlots = {
    infoCard: (rowCount) => createElement("em", { className: "top" }, `t${rowCount}`),
    bottomLeft: (rowCount) => createElement("em", { className: "bottom" }, `b${rowCount}`),
  };
  const html = render({ rowSlots });
  expect(tradeBoxStart(rows)).toBe(10);
  expect(html).toContain("top:calc(var(--s1) + 10 * var(--mw-row-h, 24px));height:calc(10 * var(--mw-row-h, 24px))");
  expect(html).toContain("top:var(--s1);height:calc(10 * var(--mw-row-h, 24px))");
  expect(html.match(/<em class="top">t\d+<\/em>/g)).toEqual(['<em class="top">t10</em>']);
  expect(html).toContain('class="mw-info-cell" style="grid-column:3"');
  expect(html.match(/<em class="bottom">b\d+<\/em>/g)).toEqual(['<em class="bottom">b10</em>']);
  expect(html.indexOf('class="bottom"')).toBeGreaterThan(html.indexOf("mw-box-layer"));
  expect(html.indexOf('class="top"')).toBeGreaterThan(html.indexOf("mw-info-layer"));
});

test("정보 카드 자리는 바깥 열이 있으면 한 칸 밀리고 슬롯이 없으면 층이 없다", () => {
  const withLeft = renderToStaticMarkup(createElement(PriceLadder, { rows, previousClose: 70000, slots: { left: () => null }, rowSlots: { infoCard: () => null } }));
  expect(withLeft).toContain('class="mw-info-cell" style="grid-column:4"');
  expect(render()).not.toContain("mw-info-layer");
});

test("11~20행 가운데 매도 잔량이 있는 행은 상자가 가리지 않고, 1~10행 가운데 매수 잔량이 있는 행은 카드가 가리지 않는다", () => {
  const crossed = buildLadder({
    asks: [{ price: 71000, quantity: 5, change: 0 }, { price: 70100, quantity: 7, change: 0 }, { price: 69500, quantity: 2, change: 0 }],
    bids: [{ price: 70900, quantity: 9, change: 0 }, { price: 69100, quantity: 3, change: 0 }],
    lastPrice: 70000,
    previousClose: 70000,
    bounds: { lower: null, upper: null },
  tickRule: "stock",
  });
  const html = renderToStaticMarkup(createElement(PriceLadder, {
    rows: crossed,
    previousClose: 70000,
    rowSlots: { infoCard: (rowCount) => createElement("em", { className: "top" }, `t${rowCount}`), bottomLeft: (rowCount) => createElement("em", { className: "bottom" }, `b${rowCount}`) },
  }));
  expect(html.match(/<em class="top">t\d<\/em>/g)).toEqual(['<em class="top">t1</em>']);
  expect(html).toContain("top:var(--s1);height:calc(1 * var(--mw-row-h, 24px))");
  expect(html.match(/class="bottom"/g)).toHaveLength(1);
  expect(html).toContain('<em class="bottom">b4</em>');
  expect(tradeBoxStart(crossed)).toBe(16);
  expect(html).toContain("top:calc(var(--s1) + 16 * var(--mw-row-h, 24px));height:calc(4 * var(--mw-row-h, 24px))");
});

test("7자리 가격이 있거나 기준가가 7자리면 가격 칸을 넓히는 표시가 붙고 6자리면 붙지 않는다", () => {
  const near = buildLadder({ asks: [{ price: 1_000_000, quantity: 1, change: 0 }], bids: [{ price: 999_000, quantity: 1, change: 0 }], lastPrice: 999_000, previousClose: 990_000, bounds: { lower: null, upper: null }, tickRule: "stock" });
  expect(render()).not.toContain("data-long-price");
  expect(render({ rows: near, previousClose: 990_000 })).toContain("data-long-price");
  expect(render({ previousClose: 1_000_000 })).toContain("data-long-price");
});

test("표시 가격 하나에만 가격 숫자 앞에 점이 붙는다", () => {
  const html = render({ mark: { price: 71700, label: "평단가" } });
  expect(html.match(/ladder-mark/g)).toHaveLength(1);
  expect(html).toContain('<i class="mw-px-mark" data-private="omit" data-testid="ladder-mark" title="평단가"></i><span class="mw-px-num">71,700</span>');
  expect(render({ mark: { price: 12345, label: "평단가" } })).not.toContain("ladder-mark");
});

test("예상체결가와 같은 가격의 행 하나에만 data-expected가 붙고 행 수는 그대로다", () => {
  const html = render({ expectedPrice: 71_700 });
  expect(html.match(/data-expected/g)).toHaveLength(1);
  expect(html.match(/class="mw-lr"/g)).toHaveLength(20);
  expect(html).toMatch(/data-expected=""[^>]*>.*?71,700/);
  expect(render().match(/data-expected/g)).toBeNull();
  expect(render({ expectedPrice: 12_345 }).match(/data-expected/g)).toBeNull();
});

test("교차 호가의 같은 가격에서 평단가 점과 예상체결 강조는 위 매도 줄 하나에만 붙는다", () => {
  const crossed = buildDefaultLadder({
    asks: Array.from({ length: 10 }, (_, i) => ({ price: 855_000 + 1_000 * i, quantity: 100 + i, change: 0 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: 855_000 - 1_000 * i, quantity: 200 + i, change: 0 })),
    lastPrice: 855_000,
    previousClose: 855_000,
    bounds: { lower: null, upper: null },
    tickRule: "stock",
  });
  const html = renderToStaticMarkup(createElement(PriceLadder, {
    rows: crossed,
    previousClose: 855_000,
    mark: { price: 855_000, label: "평단가" },
    expectedPrice: 855_000,
  }));
  const lines = html.split('<div class="mw-lr"').slice(1);
  expect(lines).toHaveLength(20);
  expect(html.match(/data-testid="ladder-mark"/g)).toHaveLength(1);
  expect(html.match(/data-expected=""/g)).toHaveLength(1);
  expect(lines[9]).toContain('data-side="ask"');
  expect(lines[9]).toContain("855,000");
  expect(lines[9]).toContain('data-testid="ladder-mark"');
  expect(lines[9]).toContain('data-expected=""');
  expect(lines[10]).toContain('data-side="bid"');
  expect(lines[10]).toContain("855,000");
  expect(lines[10]).not.toContain('data-testid="ladder-mark"');
  expect(lines[10]).not.toContain("data-expected");
});

const dayTagsAt = (html: string, price: number) => {
  const line = html.split('<div class="mw-lr"').find((part) => part.includes(`data-price="${price}"`)) ?? "";
  return [...line.matchAll(/data-testid="ladder-day-tag-[a-z]+">([^<]+)</g)].map((match) => match[1]);
};

test.each([
  { name: "고·종은 고", dayPrices: { open: 71_500, high: 71_700, low: 71_500, close: 71_700 }, price: 71_700, shown: "고" },
  { name: "저·종은 저", dayPrices: { open: 71_600, high: 71_700, low: 71_500, close: 71_500 }, price: 71_500, shown: "저" },
  { name: "시·고는 고", dayPrices: { open: 71_700, high: 71_700, low: 71_500 }, price: 71_700, shown: "고" },
  { name: "시·저는 저", dayPrices: { open: 71_500, high: 71_700, low: 71_500 }, price: 71_500, shown: "저" },
  { name: "시·종은 시", dayPrices: { open: 71_600, high: 71_700, low: 71_500, close: 71_600 }, price: 71_600, shown: "시" },
  { name: "시·고·저는 시", dayPrices: { open: 71_500, high: 71_500, low: 71_500 }, price: 71_500, shown: "시" },
  { name: "시·고·저·종은 시", dayPrices: { open: 71_500, high: 71_500, low: 71_500, close: 71_500 }, price: 71_500, shown: "시" },
  { name: "종만 있으면 종", dayPrices: { open: null, high: null, low: null, close: 71_600 }, price: 71_600, shown: "종" },
])("가격 뱃지는 한 행에 하나만 보인다: $name", ({ dayPrices, price, shown }) => {
  const html = render({ dayPrices });
  expect(dayTagsAt(html, price)).toEqual([shown]);
  expect(html).not.toContain("title=");
});

test("extractedRange 밖의 미수신 매도·매수 행만 - 와 data-unreceived를 그리고 범위 안 빈 행과 일반 호가는 비워 둔다", () => {
  const extractedRows = buildDefaultLadder({
    asks: [181_500, 181_600, 181_700, 181_900, 182_000, 182_100, 182_200, 182_300].map((price, i) => ({ price, quantity: 10 + i, change: 0 })),
    bids: [181_400, 181_300, 181_200, 181_000, 180_900, 180_800, 180_700, 180_600].map((price, i) => ({ price, quantity: 20 + i, change: 0 })),
    lastPrice: 181_400,
    previousClose: 181_000,
    bounds: { lower: null, upper: null },
    tickRule: "stock",
    extractedRange: { maxAsk: 182_300, minBid: 180_600 },
  });
  const html = renderToStaticMarkup(createElement(PriceLadder, { rows: extractedRows, previousClose: 181_000 }));
  const lines = html.split('<div class="mw-lr"').slice(1);
  expect(lines).toHaveLength(20);

  expect(lines[0]).toContain('data-price="182400"');
  expect(lines[0]).toContain('<div class="mw-qty" data-side="ask" data-unreceived=""><span class="mw-qty-unreceived" aria-label="미수신">-</span></div>');
  expect(lines[0]).not.toContain('data-side="bid" data-unreceived=""');

  expect(lines[6]).toContain('data-price="181800"');
  expect(lines[6]).toContain('<div class="mw-qty" data-side="ask"></div>');
  expect(lines[6]).not.toContain("data-unreceived");
  expect(lines[6]).not.toContain("mw-qty-unreceived");

  expect(lines[13]).toContain('data-price="181100"');
  expect(lines[13]).toContain('<div class="mw-qty" data-side="bid"></div>');
  expect(lines[13]).not.toContain("data-unreceived");

  expect(lines[19]).toContain('data-price="180500"');
  expect(lines[19]).toContain('<div class="mw-qty" data-side="bid" data-unreceived=""><span class="mw-qty-unreceived" aria-label="미수신">-</span></div>');
  expect(lines[19]).not.toContain('data-side="ask" data-unreceived=""');

  const plainHtml = render();
  expect(plainHtml).not.toContain("data-unreceived");
  expect(plainHtml).not.toContain("mw-qty-unreceived");
});
