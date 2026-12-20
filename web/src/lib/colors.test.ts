import { expect, test } from "vitest";
import { COLOR_TABLE, colorName, fromDrawingPaletteToken, hexToHsv, hsvToHex, isDrawingPaletteToken, isHexColor, isPaletteColorToken, normalizeHex, PALETTE_HEX, PALETTE_TABLE, PALETTE_TOKENS, paletteCssVar, paletteHex, paletteTokenName, PRESET_COLORS, toDrawingPaletteToken } from "./colors";

test("색상표는 10색 4줄이고 색은 서로 다르며 색조·채도·밝기를 거쳐도 그대로다", () => {
  expect(COLOR_TABLE.map((row) => row.label)).toEqual(["밝게", "기본", "진하게", "무채색"]);
  for (const row of COLOR_TABLE) expect(row.swatches).toHaveLength(10);
  expect(COLOR_TABLE[1]!.swatches.map((swatch) => swatch.name)).toEqual(["빨강", "주황", "노랑", "라임", "초록", "청록", "하늘", "파랑", "보라", "분홍"]);
  expect(new Set(PRESET_COLORS).size).toBe(40);
  expect(new Set(COLOR_TABLE.flatMap((row) => row.swatches.map((swatch) => swatch.name))).size).toBe(40);
  for (const color of [...PRESET_COLORS, "#000000", "#FFFFFF"]) {
    const parsed = normalizeHex(color);
    expect(parsed).not.toBeNull();
    if (parsed) expect(hsvToHex(hexToHsv(parsed))).toBe(parsed);
  }
});

test("직접 입력한 색은 정규화하고 CSS 식이나 깨진 색은 받지 않는다", () => {
  expect(normalizeHex(" 8b5cf6 ")).toBe("#8B5CF6");
  expect(normalizeHex("#abc")).toBe("#AABBCC");
  for (const color of ["red", "#12", "#FFFFFF00", "var(--accent)", "url(x)", "#GGGGGG"]) expect(normalizeHex(color)).toBeNull();
});

test("색 이름은 대소문자와 상관없이 표에서 찾고 표에 없는 색은 HEX로 부른다", () => {
  expect(colorName(normalizeHex("#d9485a")!)).toBe("진한 빨강");
  expect(colorName(normalizeHex("#123456")!)).toBe("#123456");
});

test("공용 테마 색상표 PALETTE_TABLE은 4줄 10칸 40개 고유 토큰과 이름으로 구성된다", () => {
  expect(PALETTE_TABLE.map((row) => row.label)).toEqual(["강하게", "기본", "약하게", "무채색"]);
  for (const row of PALETTE_TABLE) expect(row.swatches).toHaveLength(10);
  expect(PALETTE_TABLE[0]!.swatches[0]).toEqual({ token: "pal-red-strong", name: "강한 빨강", css: "var(--pal-red-strong)" });
  expect(PALETTE_TABLE[0]!.swatches[9]).toEqual({ token: "pal-pink-strong", name: "강한 분홍", css: "var(--pal-pink-strong)" });
  expect(PALETTE_TABLE[1]!.swatches.map((s) => s.name)).toEqual(["빨강", "주황", "노랑", "라임", "초록", "청록", "하늘", "파랑", "보라", "분홍"]);
  expect(PALETTE_TABLE[2]!.swatches[0]).toEqual({ token: "pal-red-soft", name: "약한 빨강", css: "var(--pal-red-soft)" });
  expect(PALETTE_TABLE[3]!.swatches[0]).toEqual({ token: "pal-gray-1", name: "무채색 1", css: "var(--pal-gray-1)" });
  expect(PALETTE_TABLE[3]!.swatches[9]).toEqual({ token: "pal-gray-10", name: "무채색 10", css: "var(--pal-gray-10)" });
  expect(PALETTE_TOKENS).toHaveLength(40);
  expect(new Set(PALETTE_TOKENS).size).toBe(40);
  expect(new Set(PALETTE_TABLE.flatMap((row) => row.swatches.map((s) => s.name))).size).toBe(40);
});

test("PALETTE_HEX는 다크·라이트 모드별로 40개 토큰의 정확한 HEX 값을 제공한다", () => {
  for (const mode of ["dark", "light"] as const) {
    expect(Object.keys(PALETTE_HEX[mode])).toHaveLength(40);
    for (const token of PALETTE_TOKENS) {
      expect(isHexColor(PALETTE_HEX[mode][token]), `${mode} ${token}`).toBe(true);
      expect(paletteHex(token, mode)).toBe(PALETTE_HEX[mode][token]);
    }
  }
  expect(PALETTE_HEX.dark["pal-red-strong"]).toBe("#FBA7AA");
  expect(PALETTE_HEX.dark["pal-red-base"]).toBe("#EE6D76");
  expect(PALETTE_HEX.dark["pal-pink-soft"]).toBe("#A94E8B");
  expect(PALETTE_HEX.dark["pal-gray-1"]).toBe("#E8ECF1");
  expect(PALETTE_HEX.dark["pal-gray-10"]).toBe("#43474B");
  expect(PALETTE_HEX.light["pal-red-strong"]).toBe("#82212F");
  expect(PALETTE_HEX.light["pal-red-base"]).toBe("#B63043");
  expect(PALETTE_HEX.light["pal-pink-soft"]).toBe("#CE63AB");
  expect(PALETTE_HEX.light["pal-gray-1"]).toBe("#24272A");
  expect(PALETTE_HEX.light["pal-gray-10"]).toBe("#B8BCC1");
});

test("팔레트 토큰 가드·변환·이름·CSS 변수 헬퍼가 유효한 토큰만 받아들인다", () => {
  for (const token of PALETTE_TOKENS) {
    expect(isPaletteColorToken(token)).toBe(true);
    const drawing = toDrawingPaletteToken(token);
    expect(drawing).toBe(`$${token}`);
    expect(isDrawingPaletteToken(drawing)).toBe(true);
    expect(fromDrawingPaletteToken(drawing)).toBe(token);
    expect(paletteCssVar(token)).toBe(`var(--${token})`);
  }
  expect(paletteTokenName("pal-blue-strong")).toBe("강한 파랑");
  expect(paletteTokenName("pal-teal-base")).toBe("청록");
  expect(paletteTokenName("pal-lime-soft")).toBe("약한 라임");
  expect(paletteTokenName("pal-gray-5")).toBe("무채색 5");

  for (const invalid of ["", "ind-1", "pal-red-bright", "pal-gray-0", "pal-gray-11", "$pal-red-base", "#EE6D76", null, 42]) {
    expect(isPaletteColorToken(invalid)).toBe(false);
  }
  for (const invalid of ["pal-red-base", "$ind-1", "$pal-gray-0", "$pal-gray-11", "$accent", "#EE6D76", null]) {
    expect(isDrawingPaletteToken(invalid)).toBe(false);
  }
  expect(fromDrawingPaletteToken("pal-red-base")).toBeNull();
  expect(fromDrawingPaletteToken("$accent")).toBeNull();
  expect(fromDrawingPaletteToken("$pal-gray-11")).toBeNull();
});
