import { expect, test } from "vitest";
import { nextWhaleRow, type WhaleRowRef, whaleRowIndex } from "./whaleKeys";

const trade = (eventId: number, symbol: string): WhaleRowRef => ({ symbol, eventId });
const TRADES = [trade(9, "005930"), trade(8, "005930"), trade(7, "000660"), trade(6, "005930"), trade(5, "035420"), trade(4, "035420")];

test("체결 줄은 이어진 같은 종목을 건너뛰어 다음 종목으로 간다", () => {
  expect(nextWhaleRow(TRADES, "down", 0)).toBe(TRADES[2]);
  expect(nextWhaleRow(TRADES, "down", 2)).toBe(TRADES[3]);
  expect(nextWhaleRow(TRADES, "up", 2)).toBe(TRADES[1]);
  expect(nextWhaleRow(TRADES, "down", 4)).toBeNull();
  expect(nextWhaleRow(TRADES, "up", 1)).toBeNull();
});

test("고른 줄이 없으면 아래는 첫 줄, 위는 마지막 줄에서 시작하고 Home·End는 양 끝으로 간다", () => {
  expect(nextWhaleRow(TRADES, "down", -1)).toBe(TRADES[0]);
  expect(nextWhaleRow(TRADES, "up", -1)).toBe(TRADES[5]);
  expect(nextWhaleRow(TRADES, "home", 3)).toBe(TRADES[0]);
  expect(nextWhaleRow(TRADES, "end", 3)).toBe(TRADES[5]);
  expect(nextWhaleRow(TRADES, "home", 0)).toBeNull();
  expect(nextWhaleRow(TRADES, "end", 5)).toBeNull();
  expect(nextWhaleRow([], "down", -1)).toBeNull();
});

test("고른 체결이 남아 있으면 그 줄을, 없거나 종목이 바뀌었으면 그 종목의 첫 줄을 가리킨다", () => {
  expect(whaleRowIndex(TRADES, trade(6, "005930"), "005930")).toBe(3);
  expect(whaleRowIndex(TRADES, trade(1, "005930"), "005930")).toBe(0);
  expect(whaleRowIndex(TRADES, trade(6, "005930"), "035420")).toBe(4);
  expect(whaleRowIndex(TRADES, null, "123456")).toBe(-1);
  expect(whaleRowIndex(TRADES, trade(6, "005930"), null)).toBe(-1);
});
