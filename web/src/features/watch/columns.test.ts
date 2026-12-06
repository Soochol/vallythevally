import { expect, test } from "vitest";
import { WATCH_COLUMNS } from "../../lib/watchlist";
import { columnTemplate, fitColumnsAt, fittedWidth, WATCH_AUTO_COLUMN_WIDTH, WATCH_MIN_COLUMN_WIDTH } from "./columns";

const fitColumns = fitColumnsAt(13);

test("창 폭에 들어갈 때까지 우선순위가 낮은 열부터 빼고 마지막 한 열은 언제나 남긴다", () => {
  const four = ["price", "change", "changeRate", "volume"] as const;
  expect(fitColumns(four, fittedWidth(four, 13))).toBe(four);
  expect(fitColumns(four, fittedWidth(four, 13) - 1)).toEqual(["price", "change", "changeRate"]);
  expect(fitColumns(four, fittedWidth(["price", "change", "changeRate"], 13) - 1)).toEqual(["price", "changeRate"]);
  expect(fitColumns(four, fittedWidth(["price", "changeRate"], 13) - 1)).toEqual(["price"]);
  expect(fitColumns(WATCH_COLUMNS, 0)).toEqual(["price"]);
  expect(fitColumns(["change", "volume"], 0)).toEqual(["change"]);
  expect(fitColumns([], 0)).toEqual([]);
});

test("고른 열의 순서는 지키고 빠지는 열만 우선순위로 정한다", () => {
  expect(fitColumns(["tradedValue", "price", "volume"], fittedWidth(["tradedValue", "price"], 13))).toEqual(["tradedValue", "price"]);
  expect(fitColumns(["change", "changeRate", "volume"], fittedWidth(["change", "changeRate"], 13))).toEqual(["change", "changeRate"]);
});

test("창 폭에 따라 수급·거래대금 열도 우선순위로 빠진다", () => {
  const flow = ["price", "changeRate", "program", "whale"] as const;
  expect(fitColumns(flow, fittedWidth(flow, 13))).toBe(flow);
  expect(fitColumns(flow, fittedWidth(flow, 13) - 1)).toEqual(["price", "changeRate", "program"]);
  expect(fitColumns(flow, fittedWidth(["price", "changeRate"], 13) - 1)).toEqual(["price"]);
});

test("열 폭은 13px보다 큰 행 글자에서만 늘어 14px 글자에서는 13px 폭에 들던 열이 빠지고 작은 글자에서도 줄지 않는다", () => {
  const flow = ["price", "changeRate", "tradedValue", "program"] as const;
  expect(fittedWidth(flow, 13)).toBe(24 + 96 + 4 * 8 + 76 + 64 + 62 + 64);
  expect(fittedWidth(flow, 14)).toBe(24 + 104 + 4 * 8 + 82 + 69 + 67 + 69);
  expect(fittedWidth(flow, 11)).toBe(fittedWidth(flow, 13));
  expect(fitColumnsAt(13)(flow, fittedWidth(flow, 13))).toBe(flow);
  expect(fitColumnsAt(14)(flow, fittedWidth(flow, 13))).toEqual(["price", "changeRate", "tradedValue"]);
  expect(fitColumnsAt(11)(flow, fittedWidth(flow, 11))).toBe(flow);
  expect(columnTemplate("desktop", ["price", "changeRate"], 14)).toBe("minmax(104px, 237px) 82px 69px");
  expect(columnTemplate("desktop", ["price", "changeRate"], 13)).toBe("minmax(96px, 220px) 76px 64px");
  expect(columnTemplate("desktop", ["price", "changeRate"], 11)).toBe("minmax(96px, 220px) 76px 64px");
  expect(columnTemplate("phone", ["price", "changeRate"], 11)).toBe("minmax(0,1fr) 76px 64px");
});

test("다열 기준 폭 상수와 열 폭별 축약 경계가 일치한다", () => {
  expect(WATCH_MIN_COLUMN_WIDTH).toBe(204);
  expect(WATCH_AUTO_COLUMN_WIDTH).toBe(276);
  const chosen = ["price", "changeRate", "tradedValue", "program", "whale"] as const;
  expect(fitColumns(chosen, 490)).toEqual(["price", "changeRate", "tradedValue", "program", "whale"]);
  expect(fitColumns(chosen, 489)).toEqual(["price", "changeRate", "tradedValue", "program"]);
  expect(fitColumns(chosen, 418)).toEqual(["price", "changeRate", "tradedValue", "program"]);
  expect(fitColumns(chosen, 417)).toEqual(["price", "changeRate", "tradedValue"]);
  expect(fitColumns(chosen, 346)).toEqual(["price", "changeRate", "tradedValue"]);
  expect(fitColumns(chosen, 345)).toEqual(["price", "changeRate"]);
  expect(fitColumns(chosen, 276)).toEqual(["price", "changeRate"]);
  expect(fitColumns(chosen, 275)).toEqual(["price"]);
  expect(fitColumns(chosen, 204)).toEqual(["price"]);
});

test("좌우 패딩(--win-pad-x) 변화가 폭 계산과 열 축약 경계에 반영된다", () => {
  const flow = ["price", "changeRate", "tradedValue"] as const;
  const compactW = fittedWidth(flow, 13, 12);
  expect(fittedWidth(flow, 13, 6)).toBe(compactW - 12);
  expect(fittedWidth(flow, 13, 18)).toBe(compactW + 12);
  expect(fitColumnsAt(13, 12)(flow, compactW)).toEqual(flow);
  expect(fitColumnsAt(13, 18)(flow, compactW)).toEqual(["price", "changeRate"]);
  expect(fitColumnsAt(13, 6)(flow, compactW - 12)).toEqual(flow);
});
