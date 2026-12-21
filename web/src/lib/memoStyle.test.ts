import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WatchGroup } from "../api/generated/WatchGroup";
import {
  clampMemoOpacity,
  computeMemoRowPaint,
  contrastRatioRgb,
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
  paintMemo,
  readableIconColor,
  readLastMemoStyle,
  writeLastMemoStyle,
  type MemoThemeMode,
} from "./memoStyle";

describe("MEMO_PALETTE와 WCAG 대비", () => {
  test("4행 × 10색 = 40색이고 중복이 없다", () => {
    expect(MEMO_PALETTE.map((row) => [row.label, row.swatches.length])).toEqual([
      ["강하게", 10],
      ["기본", 10],
      ["약하게", 10],
      ["무채색", 10],
    ]);
    expect(MEMO_PALETTE_HEXES).toHaveLength(40);
    expect(new Set(MEMO_PALETTE_HEXES).size).toBe(40);
  });

  test("40색 × 농도 10·35·100% × 다크·화이트(240조합)에서 글자와 아이콘 대비가 모두 4.5:1 이상이다", () => {
    const opacities = [10, 35, 100] as const;
    const modes: readonly MemoThemeMode[] = ["dark", "light"];
    let checked = 0;

    for (const hex of MEMO_PALETTE_HEXES) {
      for (const opacity of opacities) {
        for (const mode of modes) {
          const painted = paintMemo(hex, opacity, mode);
          const textRatio = contrastRatioRgb(hexToRgb(painted.fg), painted.bgRgb);
          expect(textRatio, `${mode} ${hex} @${opacity}% text ${painted.fg}`).toBeGreaterThanOrEqual(4.5);

          const iconHex = readableIconColor(hex, painted.bgRgb);
          const iconRatio = contrastRatioRgb(hexToRgb(iconHex), painted.bgRgb);
          expect(iconRatio, `${mode} ${hex} @${opacity}% icon ${iconHex}`).toBeGreaterThanOrEqual(4.5);

          checked += 1;
        }
      }
    }

    expect(checked).toBe(240);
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
        expect(contrastRatioRgb(hexToRgb(paint.iconColor!), paint.iconBgRgb), `${mode} ${spec.id}`).toBeGreaterThanOrEqual(4.5);

        const serialized = JSON.stringify({ rowStyle: paint.rowStyle, chipStyle: paint.chipStyle });
        expect(serialized).not.toMatch(/animation/i);
        expect(serialized).not.toMatch(/blur\(/i);

        if (paint.rowStyle?.boxShadow !== undefined) {
          for (const layer of paint.rowStyle.boxShadow.split(/,(?![^(]*\))/)) {
            const lengths = [...layer.trim().matchAll(/-?\d+(?:\.\d+)?px|(?<!\S)0(?!\S)/g)].map((m) => m[0]);
            expect(lengths[2], `${mode} ${spec.id} blur radius`).toBe("0");
          }
        }
      }
    }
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

  test("농도는 10~100 범위 정수로 자른다", () => {
    expect(clampMemoOpacity(0)).toBe(10);
    expect(clampMemoOpacity(10)).toBe(10);
    expect(clampMemoOpacity(35.4)).toBe(35);
    expect(clampMemoOpacity(150)).toBe(100);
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
