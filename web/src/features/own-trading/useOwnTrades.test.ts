import { expect, test } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import { tradesOfDay } from "./useOwnTrades";

const CODE = "005930" as SymbolCode;
const fill = (patch: Partial<TradingExecution>): TradingExecution => ({ orderNo: "1", code: CODE, name: "삼성전자", side: "buy", quantity: 3, price: 70_000, time: "090500", venue: "krx", ...patch });

test("그날 그 종목의 체결만 한국 시각으로 옮긴다", () => {
  const at = Date.parse("2026-11-09T09:05:00+09:00") / 1_000;
  const executions = [fill({}), fill({ code: "000660" })];
  for (const day of ["2026-11-09", "20261109"]) expect(tradesOfDay(day, executions, CODE)).toEqual([{ t: at, side: "buy", quantity: 3, price: 70_000 }]);
});
