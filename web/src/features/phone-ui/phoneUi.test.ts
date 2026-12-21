import { describe, expect, it } from "vitest";
import phoneCss from "../../styles/phone.css?raw";
import {
  buildSparklineGeometry,
  computeDirectionBarSpan,
  computeHorizontalCandleGeometry,
  computeVirtualWindow,
  extractHorizontalCandle,
  findMiniMapTileAt,
  formatStockRowTradeAmount,
  layoutMiniMapTiles,
  matrixTintPercent,
  nextTableSort,
  normalizeConsensusAxes,
  PHONE_DENSITY_HEIGHT,
  PHONE_VIRTUAL_MAX_ROWS,
  PHONE_VIRTUAL_OVERSCAN,
  resolveSwipeTabIndex,
  summarizeConsensusAxes,
  tileIntensity,
} from "./index";

describe("Sparkline 기하 계산", () => {
  it("전일 종가 점선 y좌표와 상승·하락·보합 방향을 계산한다", () => {
    const up = buildSparklineGeometry([100, 102, 105], 50, 20, 100);
    expect(up.direction).toBe("up");
    expect(up.baselineY).toBeCloseTo(18, 1);
    expect(up.linePoints.split(" ")).toHaveLength(3);
    expect(up.areaPoints.startsWith("0,20 ")).toBe(true);

    const down = buildSparklineGeometry([100, 96, 92], 50, 20, 100);
    expect(down.direction).toBe("down");
    expect(down.baselineY).toBeCloseTo(2, 1);

    const flat = buildSparklineGeometry([100, 100], 50, 20, 100);
    expect(flat.direction).toBe("flat");
    expect(flat.baselineY).toBeCloseTo(10, 1);
  });

  it("빈 배열과 1점 배열을 안전하게 다룬다", () => {
    expect(buildSparklineGeometry([], 50, 20, 100)).toEqual({
      linePoints: "",
      areaPoints: "",
      baselineY: null,
      direction: "flat",
    });
    const single = buildSparklineGeometry([100], 50, 20);
    expect(single.linePoints).toBe("0.0,10.0 50.0,10.0");
    expect(single.baselineY).toBeNull();
  });
});

describe("방향 막대 계산", () => {
  it("0을 중심으로 양수는 오른쪽, 음수는 왼쪽, 0은 폭 0으로 계산한다", () => {
    expect(computeDirectionBarSpan(50, 100)).toEqual({ direction: "up", leftPct: 50, widthPct: 25 });
    expect(computeDirectionBarSpan(-50, 100)).toEqual({ direction: "down", leftPct: 25, widthPct: 25 });
    expect(computeDirectionBarSpan(200, 100)).toEqual({ direction: "up", leftPct: 50, widthPct: 50 });
    expect(computeDirectionBarSpan(0, 100)).toEqual({ direction: "flat", leftPct: 50, widthPct: 0 });
  });
});

describe("합의 5점 정규화", () => {
  it("빠진 축은 중립으로 채워 항상 5축 순서를 유지한다", () => {
    const normalized = normalizeConsensusAxes([
      { key: "program", label: "프로그램", direction: "up", strength: 0.8 },
      { key: "whale", label: "고래", direction: "down", strength: 1.5 },
    ]);
    expect(normalized.map((axis) => axis.key)).toEqual(["whale", "program", "broker", "etf", "pressure"]);
    expect(normalized[0]!.strength).toBe(1);
    expect(normalized[2]!.direction).toBe("flat");
    expect(summarizeConsensusAxes(normalized)).toContain("매수 1 · 매도 1");
  });
});

describe("미니 지도 배치", () => {
  it("strip은 비중대로 가로 폭을 나누고 grid는 2~3줄로 겹침 없이 채운다", () => {
    const tiles = [
      { id: "a", label: "반도체", weight: 50, changeRate: 2.5 },
      { id: "b", label: "조선", weight: 30, changeRate: -1.4 },
      { id: "c", label: "자동차", weight: 20, changeRate: 0.4 },
      { id: "d", label: "바이오", weight: 15, changeRate: -3.2 },
    ];
    const strip = layoutMiniMapTiles(tiles, 200, 22, "strip", 2);
    expect(strip).toHaveLength(4);
    expect(strip[0]!.w).toBeGreaterThan(strip[3]!.w);
    expect(strip[3]!.x + strip[3]!.w).toBeCloseTo(200, 4);

    const grid = layoutMiniMapTiles(tiles, 360, 108, "grid", 2);
    expect(grid).toHaveLength(4);
    const hit = findMiniMapTileAt(grid, grid[0]!.x + 4, grid[0]!.y + 4);
    expect(hit?.id).toBe(grid[0]!.tile.id);
    expect(tileIntensity(5, 5)).toBeGreaterThan(tileIntensity(0.5, 5));
  });
});

describe("교차표 색 강도", () => {
  it("0~1 강도를 24~84% 범위로 제한한다", () => {
    expect(matrixTintPercent(0)).toBe(0);
    expect(matrixTintPercent(0.5)).toBe(54);
    expect(matrixTintPercent(1.5)).toBe(84);
  });
});

describe("구획 탭 가로 밀기 판정", () => {
  it("임계값을 넘고 가로 비율이 충분할 때만 인접 활성 탭으로 이동한다", () => {
    expect(resolveSwipeTabIndex(0, [false, false, false], -60, 10)).toBe(1);
    expect(resolveSwipeTabIndex(2, [false, true, false], 60, 5)).toBe(0);
    expect(resolveSwipeTabIndex(0, [false, false], 60, 0)).toBeNull();
    expect(resolveSwipeTabIndex(0, [false, false], -30, 0)).toBeNull();
    expect(resolveSwipeTabIndex(0, [false, false], -60, 50)).toBeNull();
  });
});

describe("가상 목록 창 상한", () => {
  it("세 밀도 모두 폰 본문 높이에서 앞뒤 6줄 오버스캔을 포함해 30줄 안쪽만 그린다", () => {
    const phoneListViewport = 696;
    for (const density of ["compact", "normal", "spacious"] as const) {
      const rowHeight = PHONE_DENSITY_HEIGHT[density];
      expect(rowHeight).toBeGreaterThanOrEqual(44);
      const middle = computeVirtualWindow({
        totalCount: 500,
        rowHeight,
        scrollTop: rowHeight * 120,
        viewportHeight: phoneListViewport,
        overscan: PHONE_VIRTUAL_OVERSCAN,
      });
      const renderedCount = middle.end - middle.start;
      expect(renderedCount).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);
      expect(middle.visibleEnd - middle.visibleStart).toBeLessThanOrEqual(24);
      expect(middle.offsetY).toBe(middle.start * rowHeight);
      expect(middle.totalHeight).toBe(500 * rowHeight);
    }
  });

  it("높은 뷰포트·촘촘 밀도에서도 가시 행을 잘라내지 않고 오버스캔만 줄여 30줄 상한을 지킨다", () => {
    const tall = computeVirtualWindow({
      totalCount: 500,
      rowHeight: PHONE_DENSITY_HEIGHT.compact,
      scrollTop: PHONE_DENSITY_HEIGHT.compact * 100,
      viewportHeight: 880,
      overscan: PHONE_VIRTUAL_OVERSCAN,
    });
    expect(tall.end - tall.start).toBeLessThanOrEqual(PHONE_VIRTUAL_MAX_ROWS);
    expect(tall.start).toBeLessThanOrEqual(tall.visibleStart);
    expect(tall.end).toBeGreaterThanOrEqual(tall.visibleEnd);
  });
});

describe("표 정렬 전환과 phone.css 규칙", () => {
  it("같은 열은 방향을 뒤집고 다른 열은 기본 방향으로 전환한다", () => {
    expect(nextTableSort(null, "price", "desc")).toEqual({ key: "price", direction: "desc" });
    expect(nextTableSort({ key: "price", direction: "desc" }, "price", "desc")).toEqual({ key: "price", direction: "asc" });
    expect(nextTableSort({ key: "price", direction: "asc" }, "rate", "desc")).toEqual({ key: "rate", direction: "desc" });
  });

  it("phone.css가 밀도 3단계(44/52/60px), 첫 열 150px 고정, 불투명 --strip-cover를 정의한다", () => {
    expect(phoneCss).toContain("--phone-row-compact: 44px");
    expect(phoneCss).toContain("--phone-row-normal: 52px");
    expect(phoneCss).toContain("--phone-row-spacious: 60px");
    expect(phoneCss).toContain("--phone-sticky-max-w: 150px");
    expect(phoneCss).toContain("background: var(--strip-cover)");
    expect(phoneCss).toContain(".phone-table tbody tr.phone-table-spacer td:first-child");
    expect(phoneCss).toContain("position: static");
    expect(phoneCss).not.toContain("--strip-bg");
  });
});

describe("가로 캔들 기하 계산과 거래대금 포맷", () => {
  it("extractHorizontalCandle은 유효한 OHLC와 전일 종가를 추출하고 불완전한 시세는 null을 반환한다", () => {
    expect(extractHorizontalCandle(null)).toBeNull();
    expect(extractHorizontalCandle(undefined)).toBeNull();
    expect(
      extractHorizontalCandle({
        symbol: "005930",
        price: 72000,
        change: 1000,
        changeRate: 1.41,
        volume: 1000,
        t: 1,
        source: "polled",
        venue: "krx",
        open: 71500,
        high: 73000,
        low: 71000,
      }),
    ).toEqual({
      open: 71500,
      high: 73000,
      low: 71000,
      price: 72000,
      prevClose: 71000,
    });

    expect(
      extractHorizontalCandle({
        symbol: "005930",
        price: 72000,
        change: 1000,
        changeRate: 1.41,
        volume: 1000,
        t: 1,
        source: "polled",
        venue: "krx",
        open: 71500,
        high: 70000,
        low: 71000,
      }),
    ).toBeNull();

    expect(
      extractHorizontalCandle({
        symbol: "005930",
        price: 72000,
        change: 72000,
        changeRate: 0,
        volume: 1000,
        t: 1,
        source: "polled",
        venue: "krx",
        open: 71500,
        high: 73000,
        low: 71000,
      }),
    ).toMatchObject({ prevClose: null });
  });

  it("computeHorizontalCandleGeometry는 시가 대비 방향과 전일 종가 눈금을 계산한다", () => {
    const gapUpRed = computeHorizontalCandleGeometry({
      open: 110,
      high: 115,
      low: 105,
      price: 106,
      prevClose: 100,
    });
    expect(gapUpRed.direction).toBe("down");
    expect(gapUpRed.prevCloseX).toBeCloseTo(2, 4);
    expect(gapUpRed.wickX2).toBeCloseTo(58, 4);
    expect(gapUpRed.bodyHeight).toBe(7);
    expect(gapUpRed.bodyY).toBe(4.5);
    expect(gapUpRed.midY).toBe(8);

    const flat = computeHorizontalCandleGeometry({
      open: 100,
      high: 100,
      low: 100,
      price: 100,
      prevClose: null,
    });
    expect(flat.direction).toBe("flat");
    expect(flat.bodyWidth).toBe(2);
    expect(flat.wickX1).toBe(30);
    expect(flat.wickX2).toBe(30);
    expect(flat.prevCloseX).toBeNull();

    const up = computeHorizontalCandleGeometry({
      open: 100,
      high: 110,
      low: 95,
      price: 108,
      prevClose: 98,
    });
    expect(up.direction).toBe("up");
    expect(up.bodyWidth).toBeGreaterThan(2);
  });

  it("formatStockRowTradeAmount는 양수 거래대금만 단위 축약 문자열로 반환한다", () => {
    expect(formatStockRowTradeAmount(null)).toBeNull();
    expect(formatStockRowTradeAmount(undefined)).toBeNull();
    expect(formatStockRowTradeAmount(0)).toBeNull();
    expect(formatStockRowTradeAmount(-10)).toBeNull();
    expect(formatStockRowTradeAmount(Number.NaN)).toBeNull();
    expect(formatStockRowTradeAmount(52)).toBe("52백만");
    expect(formatStockRowTradeAmount(3150)).toBe("31.5억");
    expect(formatStockRowTradeAmount(3150)).not.toContain("거래대금");
  });
});
