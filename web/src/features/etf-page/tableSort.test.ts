import { describe, expect, it } from "vitest";
import { nextSort, sortRows } from "./tableSort";

interface SampleRow {
  id: string;
  name: string;
  score: number | null;
}

const ACCESSORS = {
  name: (row: SampleRow) => row.name,
  score: (row: SampleRow) => row.score,
};

describe("tableSort", () => {
  it("다른 열을 고르면 내림차순부터 시작하고 같은 열을 다시 누르면 방향을 뒤집는다", () => {
    const first = nextSort(null, "score");
    expect(first).toEqual({ key: "score", descending: true });

    const flipped = nextSort(first, "score");
    expect(flipped).toEqual({ key: "score", descending: false });

    const switched = nextSort(flipped, "name");
    expect(switched).toEqual({ key: "name", descending: true });
  });

  it("null은 정렬 방향과 관계없이 항상 뒤로 보낸다", () => {
    const rows: SampleRow[] = [
      { id: "a", name: "가", score: null },
      { id: "b", name: "나", score: 10 },
      { id: "c", name: "다", score: 30 },
      { id: "d", name: "라", score: 20 },
    ];
    expect(sortRows(rows, { key: "score", descending: true }, ACCESSORS).map((r) => r.id)).toEqual([
      "c",
      "d",
      "b",
      "a",
    ]);
    expect(sortRows(rows, { key: "score", descending: false }, ACCESSORS).map((r) => r.id)).toEqual([
      "b",
      "d",
      "c",
      "a",
    ]);
  });

  it("같은 값은 원래 순서를 지킨다", () => {
    const rows: SampleRow[] = [
      { id: "first", name: "A", score: 10 },
      { id: "second", name: "B", score: 10 },
      { id: "third", name: "C", score: 10 },
      { id: "null1", name: "D", score: null },
      { id: "null2", name: "E", score: null },
    ];
    expect(sortRows(rows, { key: "score", descending: true }, ACCESSORS).map((r) => r.id)).toEqual([
      "first",
      "second",
      "third",
      "null1",
      "null2",
    ]);
    expect(sortRows(rows, { key: "score", descending: false }, ACCESSORS).map((r) => r.id)).toEqual([
      "first",
      "second",
      "third",
      "null1",
      "null2",
    ]);
  });

  it("문자열은 한국어 사전순으로 정렬하고 없는 키는 원본 순서를 유지한다", () => {
    const rows: SampleRow[] = [
      { id: "1", name: "현대차", score: 1 },
      { id: "2", name: "기아", score: 2 },
      { id: "3", name: "삼성전자", score: 3 },
    ];
    expect(sortRows(rows, { key: "name", descending: false }, ACCESSORS).map((r) => r.name)).toEqual([
      "기아",
      "삼성전자",
      "현대차",
    ]);
    expect(sortRows(rows, { key: "unknown", descending: true }, ACCESSORS).map((r) => r.id)).toEqual([
      "1",
      "2",
      "3",
    ]);
  });
});
