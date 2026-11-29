import { beforeEach, describe, expect, it } from "vitest";
import type { WindowId } from "../../layout/kinds";
import { addSymbolToTapeMatrix, loadTapeMatrixConfig, MAX_TAPE_MATRIX_SYMBOLS, maxFitColumns, priceToneClass } from "./TapeMatrixWindow";

describe("priceToneClass", () => {
  it("전일종가 대비 상승 호가는 매도·매수 구분 없이 tm-up을 반환한다", () => {
    expect(priceToneClass(77_000, 70_000)).toBe("tm-up");
  });

  it("전일종가 대비 하락 호가는 매도·매수 구분 없이 tm-down을 반환한다", () => {
    expect(priceToneClass(63_000, 70_000)).toBe("tm-down");
  });

  it("전일종가와 같거나 기준가가 없으면 빈 클래스를 반환한다", () => {
    expect(priceToneClass(70_000, 70_000)).toBe("");
    expect(priceToneClass(70_000, null)).toBe("");
    expect(priceToneClass(70_000, 0)).toBe("");
  });
});

describe("tape matrix alphanumeric code support", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
        clear: () => store.clear(),
      },
      configurable: true,
    });
  });

  it("영문 대문자가 섞인 6자리 종목코드를 추가하고 불러온다", () => {
    const id = "tm-alpha" as WindowId;
    expect(addSymbolToTapeMatrix(id, "0001A0")).toBe("added");
    expect(loadTapeMatrixConfig(id).symbols).toContain("0001A0");
    expect(addSymbolToTapeMatrix(id, "0001A0")).toBe("duplicate");
    expect(addSymbolToTapeMatrix(id, "BAD")).toBe("invalid");
  });

  it("종목 수 상한에 도달하면 추가를 limit으로 거절한다", () => {
    const id = "tm-limit" as WindowId;
    for (let i = 1; i <= MAX_TAPE_MATRIX_SYMBOLS - 1; i++) {
      expect(addSymbolToTapeMatrix(id, String(100000 + i))).toBe("added");
    }
    expect(loadTapeMatrixConfig(id).symbols).toHaveLength(MAX_TAPE_MATRIX_SYMBOLS);
    expect(addSymbolToTapeMatrix(id, "999001")).toBe("limit");
  });

  it("좁은 창 폭에서는 들어가는 최대 열 수만 허용한다", () => {
    expect(maxFitColumns(360)).toBe(2);
    expect(maxFitColumns(540)).toBe(3);
    expect(maxFitColumns(720)).toBe(4);
  });
});
