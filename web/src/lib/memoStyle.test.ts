import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WatchGroup } from "../api/generated/WatchGroup";
import { MEMO_ICON_CATEGORIES } from "../features/watch/memoIconCatalog";
import { MEMO_ICON_CATEGORY_NAMES } from "../features/watch/memoIcons";
import type { ThemeMode } from "../persist/theme";
import { contrastRatioHex } from "./colorContrast";
import {
  clampMemoOpacity,
  computeMemoRowPaint,
  DEFAULT_LAST_MEMO_STYLE,
  DEFAULT_MEMO_EFFECT,
  DEFAULT_MEMO_OPACITY,
  hexToRgb,
  isMemoEffect,
  LEGACY_MEMO_COLORS,
  LEGACY_MEMO_ICONS,
  MEMO_EFFECTS,
  MEMO_LAST_STORAGE_KEY,
  MEMO_PALETTE,
  MEMO_PALETTE_HEXES,
  memoColorLabel,
  migrateMemoColor,
  migrateMemoIcon,
  migrateWatchGroup,
  mixRgb,
  paintMemo,
  readableIconColor,
  readLastMemoStyle,
  rgbToHex,
  surfaceRgb,
  writeLastMemoStyle,
} from "./memoStyle";

const EXPECTED_40_HEXES = [
  "#82212F", "#763100", "#544400", "#394C00", "#005128", "#004F44", "#004D59", "#16438B", "#4C3788", "#76265E",
  "#B63043", "#A44700", "#776100", "#516C00", "#00723A", "#007061", "#006D7D", "#215FC4", "#6D4EBF", "#A63685",
  "#DF5F6A", "#D96923", "#A38600", "#719400", "#009D53", "#009A86", "#0096AB", "#4C87E9", "#9177E5", "#CE63AB",
  "#24272A", "#34373B", "#43464A", "#515458", "#606368", "#6F7378", "#808388", "#91959A", "#A4A8AD", "#B8BCC1",
] as const;

describe("MEMO_PALETTE와 WCAG 대비", () => {
  test("4행 × 10색 = 40색이고 이슈 #2408의 정확한 40개 hex와 일치하며 중복이 없다", () => {
    expect(MEMO_PALETTE.map((row) => [row.label, row.swatches.length])).toEqual([
      ["강하게", 10],
      ["기본", 10],
      ["약하게", 10],
      ["무채색", 10],
    ]);
    expect(MEMO_PALETTE_HEXES).toEqual(EXPECTED_40_HEXES);
    expect(new Set(MEMO_PALETTE_HEXES).size).toBe(40);
  });

  test("40색 × 농도 10·35·100% × 다크·화이트(240조합)에서 글자와 아이콘 대비가 모두 4.5:1 이상이다", () => {
    const opacities = [10, 35, 100] as const;
    const modes: readonly ThemeMode[] = ["dark", "light"];
    let checked = 0;

    for (const hex of MEMO_PALETTE_HEXES) {
      for (const opacity of opacities) {
        for (const mode of modes) {
          const painted = paintMemo(hex, opacity, mode);
          const bgHex = rgbToHex(painted.bgRgb);
          const textRatio = contrastRatioHex(painted.fg, bgHex);
          expect(textRatio, `${mode} ${hex} @${opacity}% text ${painted.fg}`).toBeGreaterThanOrEqual(4.5);

          const iconHex = readableIconColor(hex, painted.bgRgb);
          const iconRatio = contrastRatioHex(iconHex, bgHex);
          expect(iconRatio, `${mode} ${hex} @${opacity}% icon ${iconHex}`).toBeGreaterThanOrEqual(4.5);

          checked += 1;
        }
      }
    }

    expect(checked).toBe(240);
  });

  test("fade 효과는 40색 × 농도 10·35·100% × 다크·화이트(240조합)에서 시작(0%)과 끝(92%) 양쪽 대비가 모두 4.5:1 이상이다", () => {
    const opacities = [10, 35, 100] as const;
    const modes: readonly ThemeMode[] = ["dark", "light"];
    let checked = 0;

    for (const hex of MEMO_PALETTE_HEXES) {
      for (const opacity of opacities) {
        for (const mode of modes) {
          const paint = computeMemoRowPaint({
            color: hex,
            opacity,
            effect: "fade",
            iconTint: false,
            mode,
            hasContent: true,
          });
          const fg = String(paint.rowStyle?.color);
          const bg = String(paint.rowStyle?.background);
          const stops = [...bg.matchAll(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([0-9.]+)\)/g)].map((m) => ({
            rgb: [Number(m[1]), Number(m[2]), Number(m[3])] as const,
            alpha: Number(m[4]),
          }));
          expect(stops).toHaveLength(3);

          const surf = surfaceRgb(mode);
          const startBg = rgbToHex(mixRgb(stops[0]!.rgb, surf, stops[0]!.alpha));
          const endBg = rgbToHex(mixRgb(stops[2]!.rgb, surf, stops[2]!.alpha));

          expect(contrastRatioHex(fg, startBg), `${mode} ${hex} @${opacity}% fade start`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatioHex(fg, endBg), `${mode} ${hex} @${opacity}% fade end`).toBeGreaterThanOrEqual(4.5);
          expect(stops[0]!.alpha, `${mode} ${hex} @${opacity}% fades left-to-right`).toBeGreaterThanOrEqual(stops[2]!.alpha);

          checked += 1;
        }
      }
    }

    expect(checked).toBe(240);
  });

  test("chip 효과는 글자·아이콘이 없는 색 빈칸에서도 보이는 꼬리표 스타일을 만든다", () => {
    const sampleHex = MEMO_PALETTE[1]!.swatches[7]!.hex;
    for (const mode of ["dark", "light"] as const) {
      const paint = computeMemoRowPaint({
        color: sampleHex,
        opacity: 35,
        effect: "chip",
        iconTint: false,
        mode,
        hasContent: false,
      });
      expect(paint.rowStyle).toBeUndefined();
      expect(paint.chipStyle).toBeDefined();
      expect(paint.chipStyle?.background).toBeTruthy();
      expect(paint.chipStyle?.color).toBeTruthy();
    }
  });

  test("7종 효과 모두 애니메이션·blur·번지는 그림자 없이 유효한 스타일을 만들고 아이콘 색 대비가 4.5:1 이상이다", () => {
    const sampleHex = MEMO_PALETTE[1]!.swatches[7]!.hex;
    expect(MEMO_EFFECTS).toHaveLength(7);

    for (const mode of ["dark", "light"] as const) {
      for (const spec of MEMO_EFFECTS) {
        expect(isMemoEffect(spec.id)).toBe(true);
        const paint = computeMemoRowPaint({
          color: sampleHex,
          opacity: 45,
          effect: spec.id,
          iconTint: true,
          mode,
          hasContent: true,
        });

        expect(paint.color).toBe(sampleHex);
        expect(paint.effect).toBe(spec.id);
        expect(paint.iconColor).toBeDefined();
        expect(contrastRatioHex(paint.iconColor!, rgbToHex(paint.iconBgRgb)), `${mode} ${spec.id}`).toBeGreaterThanOrEqual(4.5);

        const serialized = JSON.stringify({ rowStyle: paint.rowStyle, chipStyle: paint.chipStyle });
        expect(serialized).not.toMatch(/animation/i);
        expect(serialized).not.toMatch(/blur\(/i);

        const boxShadow = paint.rowStyle?.boxShadow;
        if (typeof boxShadow === "string") {
          for (const layer of boxShadow.split(/,(?![^(]*\))/)) {
            const lengths = [...layer.trim().matchAll(/-?\d+(?:\.\d+)?px|(?<!\S)0(?!\S)/g)].map((m) => m[0]);
            expect(lengths[2], `${mode} ${spec.id} blur radius`).toBe("0");
          }
        }
      }
    }
  });
});

describe("아이콘 묶음 탭 일치", () => {
  test("MEMO_ICON_CATEGORY_NAMES가 카탈로그 묶음 목록과 같다", () => {
    expect(MEMO_ICON_CATEGORIES.map((category) => category.name)).toEqual([...MEMO_ICON_CATEGORY_NAMES]);
  });
});

describe("구형 7색·13아이콘 마이그레이션", () => {
  test("구형 7색 이름이 정확한 hex로 옮겨지고 잘못된 값은 undefined가 된다", () => {
    expect(Object.entries(LEGACY_MEMO_COLORS)).toEqual([
      ["gray", "#6F7378"],
      ["yellow", "#776100"],
      ["orange", "#A44700"],
      ["green", "#00723A"],
      ["teal", "#007061"],
      ["purple", "#6D4EBF"],
      ["pink", "#A63685"],
    ]);
    for (const [legacy, expected] of Object.entries(LEGACY_MEMO_COLORS)) {
      expect(migrateMemoColor(legacy)).toBe(expected);
      expect(memoColorLabel(legacy)).toBe(memoColorLabel(expected));
    }
    expect(migrateMemoColor("#215fc4")).toBe("#215FC4");
    expect(migrateMemoColor("not-a-color")).toBeUndefined();
    expect(migrateMemoColor(undefined)).toBeUndefined();
    expect(hexToRgb("#215FC4" as never)).toEqual([33, 95, 196]);
  });

  test("구형 13아이콘 중 이름 바뀐 5개가 Lucide 이름으로 옮겨지고 나머지 8개는 유지된다", () => {
    expect(LEGACY_MEMO_ICONS).toEqual({
      bolt: "zap",
      chip: "cpu",
      battery: "battery-full",
      flask: "flask-conical",
      coin: "coins",
    });
    for (const [legacy, lucide] of Object.entries(LEGACY_MEMO_ICONS)) {
      expect(migrateMemoIcon(legacy)).toBe(lucide);
    }
    for (const kept of ["star", "flag", "eye", "clock", "pin", "ship", "heart", "check"]) {
      expect(migrateMemoIcon(kept)).toBe(kept);
    }
  });

  test("migrateWatchGroup은 바뀐 게 없으면 같은 참조를 돌려주고, 구형 색·아이콘은 옮긴다", () => {
    const clean: WatchGroup = { id: "g1", name: "반도체", icon: "cpu", color: "#215FC4", opacity: 45, effect: "fade", symbols: ["005930"] };
    expect(migrateWatchGroup(clean)).toBe(clean);

    const legacy: WatchGroup = { id: "g2", name: "구형", icon: "chip", color: "purple", symbols: ["000660"] };
    expect(migrateWatchGroup(legacy)).toEqual({
      id: "g2",
      name: "구형",
      icon: "cpu",
      color: "#6D4EBF",
      symbols: ["000660"],
    });
  });

  test("농도는 10~100 범위 정수로 자르고 비유한 값은 기본값 35를 돌려준다", () => {
    expect(clampMemoOpacity(0)).toBe(10);
    expect(clampMemoOpacity(10)).toBe(10);
    expect(clampMemoOpacity(35.4)).toBe(35);
    expect(clampMemoOpacity(150)).toBe(100);
    expect(clampMemoOpacity(Number.NaN)).toBe(DEFAULT_MEMO_OPACITY);
    expect(clampMemoOpacity(Number.POSITIVE_INFINITY)).toBe(DEFAULT_MEMO_OPACITY);
    expect(clampMemoOpacity(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_MEMO_OPACITY);
  });
});

describe("마지막 값 기억 vv.memo-last.v1", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("저장 값이 없으면 기본값(없음·35%·흐려짐)을 돌려준다", () => {
    expect(DEFAULT_MEMO_OPACITY).toBe(35);
    expect(DEFAULT_MEMO_EFFECT).toBe("fade");
    expect(readLastMemoStyle()).toEqual(DEFAULT_LAST_MEMO_STYLE);
  });

  test("배경색·농도·효과 세 가지만 저장하고 복원한다", () => {
    writeLastMemoStyle({ color: "#215FC4" as never, opacity: 60, effect: "edge" });
    const raw = storage.get(MEMO_LAST_STORAGE_KEY);
    expect(raw).toBeDefined();
    expect(Object.keys(JSON.parse(raw!)).sort()).toEqual(["color", "effect", "opacity"]);
    expect(readLastMemoStyle()).toEqual({ color: "#215FC4", opacity: 60, effect: "edge" });

    writeLastMemoStyle({ color: null, opacity: 35, effect: "hatch" });
    expect(readLastMemoStyle()).toEqual({ color: null, opacity: 35, effect: "hatch" });
  });

  test("깨진 JSON이나 잘못된 형식은 기본값으로 돌아간다", () => {
    storage.set(MEMO_LAST_STORAGE_KEY, "{broken");
    expect(readLastMemoStyle()).toEqual(DEFAULT_LAST_MEMO_STYLE);

    storage.set(MEMO_LAST_STORAGE_KEY, JSON.stringify({ color: "#215FC4", opacity: "bad", effect: "fade" }));
    expect(readLastMemoStyle()).toEqual(DEFAULT_LAST_MEMO_STYLE);

    storage.set(MEMO_LAST_STORAGE_KEY, JSON.stringify({ color: "#215FC4", opacity: 50, effect: "unknown" }));
    expect(readLastMemoStyle()).toEqual(DEFAULT_LAST_MEMO_STYLE);
  });
});
