import { expect, test } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SnapshotRow } from "./arrange";
import { arrangeAtlas, ATLAS_HEAD_HEIGHT, type AtlasThemeInput } from "./atlas";

const code = (value: string) => value as SymbolCode;

function row(id: string, rate: number | null, traded: number | null): SnapshotRow {
  return { code: code(id), name: `종목${id}`, price: 10_000, changeRate: rate, tradedMillionWon: traded };
}

function theme(id: string, count: number, tradedEach: number | null, rate: number | null = 1): AtlasThemeInput {
  return {
    id,
    rate,
    rows: Array.from({ length: count }, (_, i) => row(`${id}-${i}`, ((i % 5) - 2) * 1.5, tradedEach)),
  };
}

test("테마 칸의 넓이 합이 전체와 같고 종목 칸은 각 테마 칸 안에 놓인다", () => {
  const input = [theme("a", 4, 300), theme("b", 3, 200), theme("c", 2, 100)];
  const layout = arrangeAtlas(input, "traded", "rate", 1200, 600, 600);

  expect(layout.emptyThemeIds).toEqual([]);
  expect(layout.cells).toHaveLength(3);
  expect(layout.tileCount).toBe(9);

  const totalArea = layout.cells.reduce((sum, cell) => sum + cell.rect.w * cell.rect.h, 0);
  expect(totalArea).toBeCloseTo(1200 * 600, 6);

  for (const cell of layout.cells) {
    expect(cell.kind).toBe("expanded");
    if (cell.kind !== "expanded") continue;
    expect(cell.hasHead).toBe(true);
    expect(cell.headHeight).toBe(ATLAS_HEAD_HEIGHT);
    expect(cell.bodyHeight).toBeCloseTo(cell.rect.h - ATLAS_HEAD_HEIGHT, 6);
    for (const tile of cell.arrangement.rects.values()) {
      expect(tile.x).toBeGreaterThanOrEqual(-1e-6);
      expect(tile.y).toBeGreaterThanOrEqual(-1e-6);
      expect(tile.x + tile.w).toBeLessThanOrEqual(cell.bodyWidth + 1e-6);
      expect(tile.y + tile.h).toBeLessThanOrEqual(cell.bodyHeight + 1e-6);
    }
  }
});

test("상한을 넘으면 넓이가 작은 테마부터 접히고 상한 안이면 크기 조건을 넘는 테마는 접히지 않는다", () => {
  const input = [theme("big", 6, 500), theme("mid", 5, 300), theme("small", 4, 100)];

  const withinCap = arrangeAtlas(input, "traded", "rate", 1000, 500, 15);
  expect(withinCap.cells.every((cell) => cell.kind === "expanded")).toBe(true);
  expect(withinCap.tileCount).toBe(15);

  const capped = arrangeAtlas(input, "traded", "rate", 1000, 500, 11);
  expect(capped.tileCount).toBe(11);
  expect(capped.cells.find((cell) => cell.themeId === "big")?.kind).toBe("expanded");
  expect(capped.cells.find((cell) => cell.themeId === "mid")?.kind).toBe("expanded");
  expect(capped.cells.find((cell) => cell.themeId === "small")?.kind).toBe("collapsed");
});

test("테마 칸이 최소 크기보다 작으면 접히고 머리 최소 크기보다 작으면 머리 없이 놓인다", () => {
  const smallCollapsed = arrangeAtlas([theme("huge", 4, 10_000), theme("tiny", 1, 1)], "traded", "rate", 800, 400, 600);
  expect(smallCollapsed.cells.find((cell) => cell.themeId === "tiny")?.kind).toBe("collapsed");

  const headless = arrangeAtlas([theme("only", 2, 100)], "traded", "rate", 72, 48, 600);
  expect(headless.cells).toHaveLength(1);
  const only = headless.cells[0]!;
  expect(only.kind).toBe("expanded");
  if (only.kind === "expanded") {
    expect(only.hasHead).toBe(false);
    expect(only.headHeight).toBe(0);
    expect(only.bodyHeight).toBe(48);
  }
});

test("빈 테마는 배치에서 빼고 목록에 남기며 크기가 0이면 빈 결과를 돌려준다", () => {
  const input = [theme("empty-1", 0, null), theme("a", 2, 100), theme("empty-2", 0, null)];
  const layout = arrangeAtlas(input, "traded", "rate", 800, 400, 600);
  expect(layout.emptyThemeIds).toEqual(["empty-1", "empty-2"]);
  expect(layout.cells.map((cell) => cell.themeId)).toEqual(["a"]);

  const zero = arrangeAtlas(input, "traded", "rate", 0, 400, 600);
  expect(zero.cells).toEqual([]);
  expect(zero.tileCount).toBe(0);
  expect(zero.emptyThemeIds).toEqual(["empty-1", "empty-2"]);
});

test("거래대금이 없는 보드에서는 traded 크기 기준에서도 테마 넓이가 종목 수 비율이 된다", () => {
  const input = [theme("six", 6, null), theme("two", 2, null)];
  const layout = arrangeAtlas(input, "traded", "rate", 800, 400, 600);
  const areaOf = (id: string) => {
    const cell = layout.cells.find((item) => item.themeId === id)!;
    return cell.rect.w * cell.rect.h;
  };
  expect(areaOf("six") / areaOf("two")).toBeCloseTo(3, 6);
});

test("오른 테마는 0% 선 위에, 내린 테마는 아래에 놓이고 많이 움직일수록 선에서 멀다", () => {
  const rates = [9, 7, 5, 4, 3, 2, 1, 0.5, 0.1, null, -0.1, -0.5, -1, -2, -3, -4, -5, -7, -9];
  const layout = arrangeAtlas(rates.map((rate) => theme(String(rate), 3, 100, rate)), "equal", "rate", 400, 800, 600);
  const line = layout.zeroLine!;
  const rectOf = (rate: number | null) => layout.cells.find((cell) => cell.themeId === String(rate))!.rect;

  for (const rate of rates) {
    const rect = rectOf(rate);
    if (rate !== null && rate < 0) expect(rect.y).toBeGreaterThanOrEqual(line.y + line.h - 1e-6);
    else expect(rect.y + rect.h).toBeLessThanOrEqual(line.y + 1e-6);
  }
  expect(rectOf(9).y).toBeLessThan(rectOf(0.1).y);
  expect(rectOf(-0.1).y).toBeLessThan(rectOf(-9).y);
  const topRates = layout.bands.map((band) => band.topRate);
  expect(topRates).toEqual([...topRates].sort((a, b) => (b ?? 0) - (a ?? 0)));
});

test("한쪽으로만 움직인 보드에는 0% 선이 없다", () => {
  expect(arrangeAtlas([theme("a", 2, 100, 1), theme("b", 2, 100, 0)], "even", "rate", 800, 400, 600).zeroLine).toBeNull();
  expect(arrangeAtlas([theme("a", 2, 100, -1), theme("b", 2, 100, -3)], "even", "rate", 800, 400, 600).zeroLine).toBeNull();
});
