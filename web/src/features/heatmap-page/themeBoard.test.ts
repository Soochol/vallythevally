import { expect, test } from "vitest";
import type { SnapshotRow } from "./arrange";
import { boardMinHeight, type BoardTheme, fitCellText, fittingMovers, layoutThemeBoard, moversOf, reasonLinesOf, stripOf } from "./themeBoard";

const themes = (rates: readonly (number | null)[]): BoardTheme[] => rates.map((rate, i) => ({ id: `t${i}`, rate, tradedMillionWon: 1_000 * (1 + ((i * 7) % 13)) }));
const row = (code: string, changeRate: number | null, tradedMillionWon: number | null = 100): SnapshotRow => ({ code, name: code, price: 1_000, changeRate, tradedMillionWon });
const widthOf = (text: string) => text.length * 0.6;

test.each([[1640, 820], [1240, 620], [800, 900]])("%d×%d에서 테마 53개가 겹치지 않고 판 안에 놓인다", (width, height) => {
  const { cells, divider } = layoutThemeBoard(themes(Array.from({ length: 53 }, (_, i) => 19 - i)), "even", width, height);
  expect(new Set(cells.map((cell) => cell.key)).size).toBe(53);
  for (const cell of cells) {
    expect(cell.w).toBeGreaterThan(40);
    expect(cell.x).toBeGreaterThanOrEqual(0);
    expect(cell.x + cell.w).toBeLessThanOrEqual(width + 0.01);
    expect(cell.y + cell.h).toBeLessThanOrEqual(height + 0.01);
  }
  cells.forEach((a, i) => cells.slice(i + 1).forEach((b) => {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    expect(w > 0.01 && h > 0.01).toBe(false);
  }));
  expect(divider).not.toBeNull();
});

test("많이 오른 테마는 왼쪽 위, 많이 내린 테마는 오른쪽 아래에 놓이고 가운데 띠가 둘을 나눈다", () => {
  const { cells, divider } = layoutThemeBoard(themes([-1, 5, -6, 0, null, 9]), "even", 600, 700);
  const at = (id: string) => cells.find((cell) => cell.key === id)!;
  expect([at("t5").x, at("t5").y]).toEqual([0, 0]);
  expect(at("t2").x + at("t2").w).toBeCloseTo(600);
  expect(at("t2").y + at("t2").h).toBeCloseTo(700);
  for (const id of ["t1", "t3", "t4", "t5"]) expect(at(id).y + at(id).h).toBeLessThanOrEqual(divider!.y + 0.01);
  for (const id of ["t0", "t2"]) expect(at(id).y).toBeGreaterThanOrEqual(divider!.y + divider!.h - 0.01);
});

test("한쪽으로만 움직였으면 나누는 띠가 없고 판을 다 쓴다", () => {
  for (const rates of [[3, 2, 1], [-3, -2, -1]]) {
    const { cells, divider } = layoutThemeBoard(themes(rates), "even", 900, 400);
    expect(divider).toBeNull();
    expect(Math.min(...cells.map((cell) => cell.y))).toBeCloseTo(0);
    expect(Math.max(...cells.map((cell) => cell.y + cell.h))).toBeCloseTo(400);
  }
  expect(layoutThemeBoard([], "even", 900, 400)).toEqual({ cells: [], divider: null });
});

test("크기를 같게 고르면 한 줄의 칸 폭이 같다", () => {
  const { cells } = layoutThemeBoard(themes([3, 2, 1]), "equal", 600, 300);
  expect(new Set(cells.map((cell) => Math.round(cell.w))).size).toBe(1);
});

const mixedRates = (count: number) => Array.from({ length: count }, (_, i) => (i % 3) - 1);

test("테마가 많고 폭이 좁으면 판이 길어진다", () => {
  expect(boardMinHeight(mixedRates(100), 1440)).toBeGreaterThan(boardMinHeight(mixedRates(53), 1440));
  expect(boardMinHeight(mixedRates(53), 800)).toBeGreaterThan(boardMinHeight(mixedRates(53), 1640));
});

test.each([500, 800, 1192, 1592])("폭 %d에서 가장 낮은 판도 칸마다 이름과 등락률이 들어갈 높이를 준다", (width) => {
  const rates = mixedRates(53);
  const { cells } = layoutThemeBoard(themes(rates), "even", width, boardMinHeight(rates, width));
  expect(Math.min(...cells.map((cell) => cell.h))).toBeGreaterThanOrEqual(65.9);
});

test("이유는 끝까지 들어가는 칸에만 적는다", () => {
  const reason = "정부가 사이버보안 예산을 두 배로 늘린다고 발표했습니다";
  const tall = fitCellText("반도체", "+0.00%", 240, 260, widthOf);
  expect(reasonLinesOf(reason, tall, widthOf)).toBeGreaterThan(0);
  expect(reasonLinesOf(reason, tall, widthOf)).toBeLessThanOrEqual(tall.moverRoom);
  expect(reasonLinesOf(reason.repeat(4), tall, widthOf)).toBe(0);
  expect(reasonLinesOf(reason, fitCellText("반도체", "+0.00%", 240, 110, widthOf), widthOf)).toBe(0);
  expect(reasonLinesOf(reason, fitCellText("반도체", "+0.00%", 120, 260, widthOf), widthOf)).toBe(0);
});

test("칸에는 테마와 같은 쪽으로 많이 움직인 종목만 들어갈 만큼 적는다", () => {
  const rows = [row("a", 1), row("b", 9), row("c", -4), row("d", null), row("e", -7)];
  expect(moversOf(rows, 2).map(({ code }) => code)).toEqual(["b", "a"]);
  expect(moversOf(rows, -2).map(({ code }) => code)).toEqual(["e", "c"]);
  const tall = fitCellText("반도체", "+0.00%", 240, 200, widthOf);
  const low = fitCellText("반도체", "+0.00%", 110, 86, widthOf);
  expect(fittingMovers(moversOf(rows, 2), tall, "+0.00%", widthOf)).toHaveLength(2);
  expect(fittingMovers(moversOf(rows, 2), low, "+0.00%", widthOf)).toHaveLength(0);
  expect(low.rateSize * widthOf("+0.00%")).toBeLessThanOrEqual(110 - low.pad * 2);
});

test("구성 띠는 많이 오른 종목부터 놓고 몫의 합이 1이다", () => {
  const strip = stripOf([row("a", -2, 400), row("b", 5, 100), row("c", null)]);
  expect(strip.map(({ code }) => code)).toEqual(["b", "a"]);
  expect(strip.reduce((total, piece) => total + piece.share, 0)).toBeCloseTo(1);
});
