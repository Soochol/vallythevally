import { expect, test } from "vitest";
import type { OpsBoard } from "../../api/generated/contract/OpsBoard";
import { HEALTHY_STATUS, OPS_NOW } from "../../test/opsSample";
import { freshnessRows } from "./freshness";

const rowsFor = (boards: readonly OpsBoard[]) => freshnessRows({ ...HEALTHY_STATUS, sharedData: { state: "known", value: [...boards] } });
const rowOf = (board: OpsBoard) => rowsFor([board]).find((row) => row.id === board.kind)!;

test("경과가 늦음 기준을 넘을 때만 늦고 늦은 자료가 위에 온다", () => {
  expect(rowOf({ kind: "rankings", asOf: OPS_NOW - 60, tradingSecsSince: null })).toMatchObject({ ratio: 1, late: false, ageText: "1분 전" });
  const rows = rowsFor([
    { kind: "symbols", asOf: OPS_NOW - 30, tradingSecsSince: null },
    { kind: "rankings", asOf: OPS_NOW - 120, tradingSecsSince: null },
  ]);
  expect(rows[0]).toMatchObject({ id: "rankings", ratio: 2, late: true });
  expect(rows.map((row) => row.id)).toEqual(["rankings", "upstream", "symbols", "screenerCopy"]);
});

test("기준 시각이 없는 자료는 알 수 없음이고 막대도 늦음도 없다", () => {
  expect(rowOf({ kind: "market_overview", asOf: null, tradingSecsSince: null })).toMatchObject({ ageText: "알 수 없음", ratio: null, late: false, asOf: null });
  const rows = freshnessRows({ ...HEALTHY_STATUS, upstream: { state: "unknown" }, sharedData: { state: "unknown" }, screenerCopy: { state: "unknown" } });
  expect(rows.map((row) => [row.label, row.ageText])).toEqual([["시세 원천 확인", "알 수 없음"], ["공용 자료", "알 수 없음"], ["스크리너 사본", "알 수 없음"]]);
});

test("실시간 가격은 체결 없는 시간에 쉰 것은 늦음으로 치지 않는다", () => {
  expect(rowOf({ kind: "live_price", asOf: OPS_NOW - 10_800, tradingSecsSince: 30 })).toMatchObject({ ageText: "3시간 전 · 체결 없는 시간", ratio: 0.5, late: false });
  expect(rowOf({ kind: "live_price", asOf: OPS_NOW - 300, tradingSecsSince: 300 })).toMatchObject({ ageText: "5분 전", ratio: 5, late: true });
});
