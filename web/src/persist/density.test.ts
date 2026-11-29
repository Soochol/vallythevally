import { describe, expect, test } from "vitest";
import {
  appliedDensity,
  applyDensity,
  DENSITY_OPTIONS,
  DENSITY_STORAGE_KEY,
  densityLabel,
  listRowHeightPx,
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
  });

  test("이전 저장값 regular와 default는 보통으로, compact는 촘촘으로 하위 호환한다", () => {
    expect(parseDensity("regular")).toBe("normal");
    expect(parseDensity("default")).toBe("normal");
    expect(parseDensity("compact")).toBe("compact");
    expect(readDensity(() => memory({ [DENSITY_STORAGE_KEY]: "regular" }))).toBe("normal");
    expect(readDensity(() => memory({ [DENSITY_STORAGE_KEY]: "default" }))).toBe("normal");
  });

  test("저장소를 쓸 수 없으면 촘촘 밀도로 동작한다", () => {
    expect(readDensity(blocked)).toBe("compact");
    expect(readDensity(() => ({ getItem: blocked, setItem: blocked }))).toBe("compact");
    expect(() => writeDensity("normal", blocked)).not.toThrow();
    expect(() => writeDensity("normal", () => ({ getItem: blocked, setItem: blocked }))).not.toThrow();
  });

  test("네 단계 밀도를 저장하고 다시 읽으며 행 높이 표와 이름이 일치한다", () => {
    const storage = memory();
    expect(DENSITY_OPTIONS.map((option) => option.value)).toEqual(["ultra", "compact", "normal", "spacious"]);
    for (const [value, label, listPx, tapePx] of [
      ["ultra", "초촘촘", 24, 18],
      ["compact", "촘촘", 28, 21],
      ["normal", "보통", 32, 24],
      ["spacious", "여유", 36, 28],
    ] as const) {
      writeDensity(value, () => storage);
      expect(readDensity(() => storage)).toBe(value);
      expect(densityLabel(value)).toBe(label);
      expect(listRowHeightPx(value)).toBe(listPx);
      expect(tapeRowHeightPx(value)).toBe(tapePx);
    }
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
    applyDensity("normal", root);
    applyDensity("ultra", root);
    expect(seen).toEqual(["normal", "ultra"]);
    unsubscribe();
    applyDensity("compact", root);
    expect(seen).toEqual(["normal", "ultra"]);
  });
});
