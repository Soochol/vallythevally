import { describe, expect, it } from "vitest";
import { generateDemoTrades } from "./journalEngine";
import { buildTagConclusion, tagRows, timeRows } from "./journalWhereParts";

const trades = generateDemoTrades("2026-11-27").slice(0, 3);
const text = (segments: readonly { readonly text: string }[]) => segments.map((segment) => segment.text).join("");

describe("어디서 벌고 잃었나 표", () => {
  it("매매가 없는 시간대도 줄로 남고 승률이 없다", () => {
    const rows = timeRows(trades, true);
    expect(rows).toHaveLength(8);
    expect(rows.filter((row) => row.agg.n === 0).map((row) => row.agg.wr)).toContain(null);
    expect(rows.reduce((sum, row) => sum + row.agg.n, 0)).toBe(trades.length);
  });

  it("태그가 여럿인 매매는 태그마다 세고, 고른 태그는 매매가 없어도 남는다", () => {
    const rows = tagRows(trades, () => ["돌파매매", "스윙"], true, "눌림목");
    expect(rows.map((row) => [row.key, row.agg.n])).toEqual([["돌파매매", 3], ["스윙", 3], ["눌림목", 0]]);
  });

  it("태그 문장은 가장 번 태그와 가장 잃은 태그를 말한다", () => {
    const rows = tagRows(trades, (trade) => [trade.id === trades[0]!.id ? "가" : "나"], true, null);
    expect(text(buildTagConclusion(rows))).toContain("한 매매에 태그가 여럿이면 각각 셉니다.");
    expect(text(buildTagConclusion([]))).toBe("태그를 붙인 매매가 없습니다.");
  });
});
