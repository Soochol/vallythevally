import { describe, expect, test } from "vitest";
import {
  appliedDensity,
  applyDensity,
  DEFAULT_DENSITY,
  DENSITY_OPTIONS,
  DENSITY_SCALE,
  DENSITY_STORAGE_KEY,
  densityFromStep,
  densityLabel,
  densitySpec,
  densityStep,
  LADDER_ROW_HEIGHT_BY_DENSITY,
  listRowHeightPx,
  pairRowHeightPx,
  MAX_DENSITY_STEP,
  MIN_DENSITY_STEP,
  parseDensity,
  readDensity,
  subscribeDensity,
  tapeRowHeightPx,
  writeDensity,
} from "./density";

const memory = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), values };
};

const blocked = () => {
  throw new DOMException("denied", "SecurityError");
};

describe("목록 밀도 저장", () => {
  test("저장된 값이 없으면 촘촘 밀도로 동작한다", () => {
    expect(readDensity(() => memory())).toBe("compact");
  });

  test("알 수 없는 값이면 촘촘 밀도로 동작한다", () => {
    expect(readDensity(() => memory({ [DENSITY_STORAGE_KEY]: "wide" }))).toBe("compact");
    expect(parseDensity(null)).toBe("compact");
    expect(parseDensity(34)).toBe("compact");
    expect(parseDensity("toString")).toBe("compact");
  });

  test("이전 저장값 regular와 default는 보통으로, 기존 4단계 키는 그대로 하위 호환한다", () => {
    expect(parseDensity("regular")).toBe("normal");
    expect(parseDensity("default")).toBe("normal");
    expect(parseDensity("ultra")).toBe("ultra");
    expect(parseDensity("compact")).toBe("compact");
    expect(parseDensity("normal")).toBe("normal");
    expect(parseDensity("spacious")).toBe("spacious");
    expect(readDensity(() => memory({ [DENSITY_STORAGE_KEY]: "regular" }))).toBe("normal");
    expect(readDensity(() => memory({ [DENSITY_STORAGE_KEY]: "default" }))).toBe("normal");
  });

  test("없앤 넓은 단계로 저장된 값은 여유로 읽는다", () => {
    for (const removed of ["relaxed", "max"]) {
      expect(parseDensity(removed)).toBe("spacious");
      expect(readDensity(() => memory({ [DENSITY_STORAGE_KEY]: removed }))).toBe("spacious");
    }
  });

  test("저장소를 쓸 수 없으면 촘촘 밀도로 동작한다", () => {
    expect(readDensity(blocked)).toBe("compact");
    expect(readDensity(() => ({ getItem: blocked, setItem: blocked }))).toBe("compact");
    expect(() => writeDensity("normal", blocked)).not.toThrow();
    expect(() => writeDensity("normal", () => ({ getItem: blocked, setItem: blocked }))).not.toThrow();
  });

  test("여섯 단계 밀도를 저장하고 다시 읽으며 행 높이 표·단계·이름이 단조 증가한다", () => {
    const storage = memory();
    expect(DENSITY_OPTIONS).toBe(DENSITY_SCALE);
    expect(MIN_DENSITY_STEP).toBe(1);
    expect(MAX_DENSITY_STEP).toBe(6);
    expect(DENSITY_OPTIONS.map((option) => option.value)).toEqual(["nano", "micro", "ultra", "compact", "normal", "spacious"]);
    const expected = [
      ["nano", 1, "최대 밀집", 16, 14, 14, 11, 11, 19, 6, 4, 2, 14],
      ["micro", 2, "밀집", 20, 16, 16, 11, 11, 20, 6, 4, 2, 14],
      ["ultra", 3, "초촘촘", 24, 18, 18, 12, 11, 21, 8, 6, 3, 15],
      ["compact", 4, "촘촘", 26, 21, 21, 13, 11, 22, 12, 8, 4, 16],
      ["normal", 5, "보통", 32, 24, 24, 13, 11, 26, 12, 8, 5, 18],
      ["spacious", 6, "여유", 36, 28, 28, 14, 12, 28, 14, 10, 6, 20],
    ] as const;
    for (const [value, step, label, listPx, tapePx, ladderPx, rowFontPx, rowSubFontPx, winColheadPx, winPadXPx, winPadXsPx, winGapPx, winChipPx] of expected) {
      writeDensity(value, () => storage);
      expect(readDensity(() => storage)).toBe(value);
      expect(densitySpec(value)).toEqual({
        value,
        step,
        label,
        listRowPx: listPx,
        tapeRowPx: tapePx,
        ladderRowPx: ladderPx,
        rowFontPx,
        rowSubFontPx,
        winColheadPx,
        winPadXPx,
        winPadXsPx,
        winGapPx,
        winChipPx,
      });
      expect(densityStep(value)).toBe(step);
      expect(densityFromStep(step)).toBe(value);
      expect(densityLabel(value)).toBe(label);
      expect(listRowHeightPx(value)).toBe(listPx);
      expect(pairRowHeightPx(value)).toBe(listPx + 20);
      expect(tapeRowHeightPx(value)).toBe(tapePx);
      expect(LADDER_ROW_HEIGHT_BY_DENSITY[value]).toBe(ladderPx);
    }
    for (let index = 1; index < DENSITY_SCALE.length; index++) {
      const prev = DENSITY_SCALE[index - 1]!;
      const curr = DENSITY_SCALE[index]!;
      expect(curr.step).toBe(prev.step + 1);
      expect(curr.listRowPx).toBeGreaterThan(prev.listRowPx);
      expect(curr.tapeRowPx).toBeGreaterThan(prev.tapeRowPx);
      expect(curr.ladderRowPx).toBeGreaterThan(prev.ladderRowPx);
      expect(curr.rowFontPx).toBeGreaterThanOrEqual(prev.rowFontPx);
      expect(curr.rowSubFontPx).toBeGreaterThanOrEqual(prev.rowSubFontPx);
      expect(curr.winColheadPx).toBeGreaterThan(prev.winColheadPx);
      expect(curr.winPadXPx).toBeGreaterThanOrEqual(prev.winPadXPx);
      expect(curr.winPadXsPx).toBeGreaterThanOrEqual(prev.winPadXsPx);
      expect(curr.winGapPx).toBeGreaterThanOrEqual(prev.winGapPx);
      expect(curr.winChipPx).toBeGreaterThanOrEqual(prev.winChipPx);
    }
  });

  test("단계 번호 변환은 범위를 1..6으로 자르고 반올림하며 유한하지 않은 값은 기본값으로 돌린다", () => {
    expect(densityFromStep(0)).toBe("nano");
    expect(densityFromStep(-5)).toBe("nano");
    expect(densityFromStep(7)).toBe("spacious");
    expect(densityFromStep(99)).toBe("spacious");
    expect(densityFromStep(4.4)).toBe("compact");
    expect(densityFromStep(4.6)).toBe("normal");
    expect(densityFromStep(Number.NaN)).toBe(DEFAULT_DENSITY);
    expect(densityFromStep(Number.POSITIVE_INFINITY)).toBe(DEFAULT_DENSITY);
    expect(densityFromStep(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_DENSITY);
  });

  test("문서 뿌리 속성으로 반영한다", () => {
    const root = { dataset: {} } as HTMLElement;
    applyDensity("spacious", root);
    expect(root.dataset.density).toBe("spacious");
  });

  test("적용한 밀도는 문서 뿌리 속성에서 읽고 구독자에게 바뀜을 알린다", () => {
    const root = { dataset: {} } as HTMLElement;
    expect(appliedDensity(root)).toBe("compact");
    const seen: string[] = [];
    const unsubscribe = subscribeDensity(() => seen.push(appliedDensity(root)));
    applyDensity("micro", root);
    applyDensity("spacious", root);
    expect(seen).toEqual(["micro", "spacious"]);
    unsubscribe();
    applyDensity("compact", root);
    expect(seen).toEqual(["micro", "spacious"]);
  });
});
