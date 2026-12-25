import { describe, expect, it } from "vitest";
import { activeIndex, readingLine } from "./outlineModel";

const VIEWPORT = 1_000;
const CONTENT = 5_000;
const lineAt = (top: number) => readingLine({ top, viewport: VIEWPORT, content: CONTENT });

describe("읽는 자리", () => {
  it("평소에는 화면 위쪽 5분의 1이다", () => {
    expect(lineAt(0)).toBe(200);
    expect(lineAt(2_000)).toBe(2_200);
  });

  it("끝에 가까워지면 아래로 내려가 맨 끝에서 내용 끝에 닿는다", () => {
    expect(lineAt(3_500)).toBe(4_100);
    expect(lineAt(4_000)).toBe(CONTENT);
  });
});

describe("지금 구획", () => {
  const tops = [0, 900, 1_500, 4_700];

  it("읽는 자리를 지난 마지막 구획이다", () => {
    expect(activeIndex(tops, 100)).toBe(0);
    expect(activeIndex(tops, 900)).toBe(1);
    expect(activeIndex(tops, 4_600)).toBe(2);
  });

  it("짧은 마지막 구획도 맨 아래에서 지금 구획이 된다", () => {
    expect(activeIndex(tops, lineAt(4_000))).toBe(3);
  });

  it("첫 구획에 닿기 전에도 첫 구획이다", () => {
    expect(activeIndex([300, 900], 100)).toBe(0);
  });
});
