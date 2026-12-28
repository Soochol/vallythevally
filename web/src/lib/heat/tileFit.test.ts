import { expect, test } from "vitest";
import { fitTileText, rateSlotOf, tileTextSizes, type TextWidth } from "./tileFit";

const widthOf: TextWidth = (text) => [...text].reduce((sum, char) => sum + (/[가-힣]/.test(char) ? 0.9 : 0.6), 0);
const fit = (name: string, w: number, h: number) => fitTileText(name, rateSlotOf("+1.00%"), w, h, tileTextSizes(w, h), widthOf);

test("넉넉한 칸은 이름 한 줄과 등락률을 가장 큰 글자로 보인다", () => {
  expect(fit("삼성전자", 220, 120)).toEqual({ lines: ["삼성전자"], nameSize: 20, rateSize: 17 });
  expect(fit("삼성전자", 90, 62)).toEqual({ lines: ["삼성전자"], nameSize: 14, rateSize: 13 });
});

test("좁은 칸은 이름을 나누거나 글자를 줄이고 등락률은 자리가 남을 때만 보인다", () => {
  const narrow = fit("레인보우로보틱스", 48, 34)!;
  expect(narrow.lines.join("")).toBe("레인보우로보틱스");
  expect(narrow.lines.length).toBeGreaterThan(1);
  expect(narrow.nameSize).toBeLessThan(13);
  expect(narrow.nameSize).toBeGreaterThanOrEqual(9);
  expect(narrow.rateSize).toBeNull();
});

test("9px 세 줄로도 넘치면 아무것도 보이지 않는다", () => {
  expect(fit("레인보우로보틱스", 20, 40)).toBeNull();
  expect(fit("삼성전자", 60, 12)).toBeNull();
  expect(fit("삼성전자", 0, 0)).toBeNull();
});

test("어떤 크기에서도 글자가 칸을 넘치지 않는다", () => {
  for (const name of ["LG", "S-Oil", "한화에어로스페이스", "HD현대일렉트릭", "두산 로보틱스"]) {
    for (let w = 16; w <= 240; w += 7) {
      for (let h = 12; h <= 130; h += 7) {
        const text = fit(name, w, h);
        if (!text) continue;
        expect(Math.max(...text.lines.map(widthOf)) * text.nameSize).toBeLessThanOrEqual(w);
        expect((text.lines.length * text.nameSize + (text.rateSize ?? 0)) * 1.15).toBeLessThanOrEqual(h);
      }
    }
  }
});

test("영문과 숫자 사이는 끊지 않는다", () => {
  for (let w = 16; w <= 80; w += 1) {
    const lines = fit("S-Oil", w, 60)?.lines;
    if (lines) expect(lines).toEqual(["S-Oil"]);
    const mixed = fit("HD현대일렉트릭", w, 60)?.lines;
    if (mixed) expect(mixed[0]!.startsWith("HD")).toBe(true);
  }
});

test("등락률 자리는 숫자가 바뀌어도 같고 세 자리 등락률만 넓게 잡는다", () => {
  expect(rateSlotOf("+1.50%")).toBe(rateSlotOf("−29.98%"));
  expect(rateSlotOf("+300.00%")).toBe("+000.00%");
});
