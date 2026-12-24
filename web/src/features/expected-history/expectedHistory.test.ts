import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LadderRow } from "../market-window/ladder";
import {
  AUCTION_FOLDED_KEY,
  type FoldableSession,
  forgetLoadedCollapse,
  isSessionCollapsed,
  toggleSessionCollapsed,
} from "./collapseMemory";
import { computeEmptyRowDock, LADDER_TOP_PAD_PX } from "./emptyRowDock";
import { type ActiveAuctionSession, resolveExpectedTimer, resolveViTimer } from "./model";
import { ENDED_HOLD_SEC, remainingHoldSeconds } from "./useExpectedSessionLatch";

function makeRow(index: number, price: number | null): LadderRow {
  return {
    key: price === null ? `blank-${index}` : `p-${price}`,
    price,
    ask: null,
    bid: null,
    askRatio: 0,
    bidRatio: 0,
    askUnreceived: false,
    bidUnreceived: false,
    current: false,
    repeat: false,
    rate: null,
  };
}

function singlePriceRows(askCount = 3, bidCount = 3): LadderRow[] {
  const rows: LadderRow[] = [];
  for (let i = 0; i < 20; i++) {
    const isAsk = i >= 10 - askCount && i < 10;
    const isBid = i >= 10 && i < 10 + bidCount;
    const price = isAsk ? 70_000 + (10 - i) * 100 : isBid ? 70_000 - (i - 10) * 100 : null;
    rows.push(makeRow(i, price));
  }
  return rows;
}

describe("computeEmptyRowDock", () => {
  it("단일가 호가 상단 빈 행 7개가 모두 보이면 상단에 상세 패널을 도킹한다", () => {
    const dock = computeEmptyRowDock({
      rows: singlePriceRows(3, 3),
      rowHeightPx: 24,
      scrollTop: 0,
      viewportHeight: 520,
      headHeightPx: 24,
      containerWidth: 340,
    });
    expect(dock).toEqual({
      position: "top",
      startRow: 0,
      rowCount: 7,
      topPx: LADDER_TOP_PAD_PX,
      leftPx: 0,
      heightPx: 7 * 24,
      widthPx: 340,
      showDetails: true,
    });
  });

  it("정보 카드·체결 박스가 있는 구간을 피하도록 topSpan·bottomSpan을 적용하고 최소 폭 미만이면 도킹하지 않는다", () => {
    const topDock = computeEmptyRowDock({
      rows: singlePriceRows(3, 3),
      rowHeightPx: 24,
      scrollTop: 0,
      viewportHeight: 520,
      headHeightPx: 24,
      containerWidth: 360,
      topSpan: { leftPx: 0, widthPx: 240 },
      bottomSpan: { leftPx: 120, widthPx: 240 },
    });
    expect(topDock).toMatchObject({ position: "top", leftPx: 0, widthPx: 240 });

    const bottomDock = computeEmptyRowDock({
      rows: singlePriceRows(3, 3),
      rowHeightPx: 24,
      scrollTop: 140,
      viewportHeight: 380,
      headHeightPx: 24,
      containerWidth: 360,
      topSpan: { leftPx: 0, widthPx: 240 },
      bottomSpan: { leftPx: 120, widthPx: 240 },
    });
    expect(bottomDock).toMatchObject({ position: "bottom", leftPx: 120, widthPx: 240 });

    const tooNarrow = computeEmptyRowDock({
      rows: singlePriceRows(3, 3),
      rowHeightPx: 24,
      scrollTop: 0,
      viewportHeight: 520,
      headHeightPx: 24,
      containerWidth: 360,
      topSpan: { leftPx: 0, widthPx: 140 },
      bottomSpan: { leftPx: 220, widthPx: 140 },
    });
    expect(tooNarrow).toBeNull();
  });

  it("상단 빈 행이 스크롤로 3행 미만만 남으면 하단 보이는 빈 행으로 도킹한다", () => {
    const dock = computeEmptyRowDock({
      rows: singlePriceRows(3, 3),
      rowHeightPx: 24,
      scrollTop: 140,
      viewportHeight: 380,
      headHeightPx: 24,
      containerWidth: 320,
    });
    expect(dock).not.toBeNull();
    expect(dock!.position).toBe("bottom");
    expect(dock!.startRow).toBe(13);
    expect(dock!.rowCount).toBeGreaterThanOrEqual(3);
  });

  it("보이는 빈 행이 위아래 모두 3행 미만이면 null로 폴백한다", () => {
    const rows = singlePriceRows(3, 3).slice(5, 15);
    const dock = computeEmptyRowDock({
      rows,
      rowHeightPx: 24,
      scrollTop: 0,
      viewportHeight: 300,
      headHeightPx: 0,
      containerWidth: 280,
    });
    expect(dock).toBeNull();
  });

  it("연속매매 20호가에서는 빈 행이 없어 null을 반환한다", () => {
    const rows = Array.from({ length: 20 }, (_, i) => makeRow(i, 71_000 - i * 100));
    const dock = computeEmptyRowDock({
      rows,
      rowHeightPx: 24,
      scrollTop: 0,
      viewportHeight: 520,
      headHeightPx: 24,
      containerWidth: 340,
    });
    expect(dock).toBeNull();
  });

  it("가격 있는 행이 하나도 없거나 뷰포트가 0이면 null을 반환한다", () => {
    const emptyRows = Array.from({ length: 20 }, (_, i) => makeRow(i, null));
    expect(
      computeEmptyRowDock({
        rows: emptyRows,
        rowHeightPx: 24,
        scrollTop: 0,
        viewportHeight: 520,
        headHeightPx: 24,
        containerWidth: 340,
      }),
    ).toBeNull();
    expect(
      computeEmptyRowDock({
        rows: singlePriceRows(),
        rowHeightPx: 24,
        scrollTop: 0,
        viewportHeight: 0,
        headHeightPx: 24,
        containerWidth: 340,
      }),
    ).toBeNull();
  });

  it("초밀집 14px 행 높이에서 3행(42px)은 최소 높이 60px 미만이라 도킹하지 않고 5행(70px)은 도킹한다", () => {
    const fourEmpty = singlePriceRows(6, 6);
    expect(
      computeEmptyRowDock({
        rows: fourEmpty,
        rowHeightPx: 14,
        scrollTop: 0,
        viewportHeight: 400,
        headHeightPx: 0,
        containerWidth: 300,
      }),
    ).toBeNull();

    const fiveEmpty = singlePriceRows(5, 5);
    const dock = computeEmptyRowDock({
      rows: fiveEmpty,
      rowHeightPx: 14,
      scrollTop: 0,
      viewportHeight: 400,
      headHeightPx: 0,
      containerWidth: 300,
    });
    expect(dock).not.toBeNull();
    expect(dock!.rowCount).toBe(5);
    expect(dock!.heightPx).toBe(70);
    expect(dock!.showDetails).toBe(false);
  });
});

describe("resolveViTimer", () => {
  it("120초 이하는 MM:SS 카운트다운을, 120초 초과는 해제 대기 +n초를 반환한다", () => {
    expect(resolveViTimer(100, 20)).toEqual({
      fullText: "00:20",
      shortText: "00:20",
      spoken: "남은 시간 20초",
      late: false,
      overtime: false,
    });
    expect(resolveViTimer(110, 10)).toEqual({
      fullText: "00:10",
      shortText: "00:10",
      spoken: "남은 시간 10초",
      late: true,
      overtime: false,
    });
    expect(resolveViTimer(120, 0)).toEqual({
      fullText: "00:00",
      shortText: "00:00",
      spoken: "남은 시간 0초",
      late: true,
      overtime: false,
    });
    expect(resolveViTimer(127, 0)).toEqual({
      fullText: "대기 +7초",
      shortText: "+7초",
      spoken: "해제 대기 7초 경과",
      late: true,
      overtime: true,
    });
  });
});

describe("resolveExpectedTimer", () => {
  it("동시호가 awaitingFill이면 카운트다운 대신 체결 대기를 반환한다", () => {
    const base: ActiveAuctionSession = {
      kind: "auction",
      sessionKey: "auction:005930:1:closing",
      auctionKind: "closing",
      market: "krx",
      tone: "warning",
      badgeFull: "장후동시",
      badgeShort: "장후",
      fullLabel: "장후 동시호가 · KRX",
      startSecond: 15 * 3600 + 20 * 60,
      endSecond: 15 * 3600 + 30 * 60,
      remainingSec: 0,
      durationSec: 600,
      expectedSeries: [],
      outcomeLabel: "종가",
      awaitingFill: true,
    };
    expect(resolveExpectedTimer(base)).toEqual({
      fullText: "체결 대기",
      shortText: "대기",
      spoken: "체결 대기",
      late: true,
      overtime: true,
    });
    expect(resolveExpectedTimer({ ...base, remainingSec: 10, awaitingFill: false })).toEqual({
      fullText: "00:10",
      shortText: "00:10",
      spoken: "남은 시간 10초",
      late: true,
      overtime: false,
    });
  });
});

describe("collapseMemory", () => {
  const samsungOpening: FoldableSession = { kind: "auction", sessionKey: "auction:005930:1:opening" };
  const hynixClosing: FoldableSession = { kind: "auction", sessionKey: "auction:000660:2:closing" };
  const samsungVi: FoldableSession = { kind: "vi", sessionKey: "vi:005930:krx:up:200" };
  const hynixVi: FoldableSession = { kind: "vi", sessionKey: "vi:000660:krx:up:200" };

  beforeEach(() => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
      removeItem: (key: string) => void saved.delete(key),
    });
    forgetLoadedCollapse();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    forgetLoadedCollapse();
  });

  it("동시호가를 한 번 접으면 모든 창과 종목에서 접히고 다시 불러와도 남으며 펴면 모두 펴진다", () => {
    toggleSessionCollapsed("order-1", samsungOpening);
    expect(isSessionCollapsed("book-1", hynixClosing)).toBe(true);
    forgetLoadedCollapse();
    expect(isSessionCollapsed("order-1", samsungOpening)).toBe(true);

    toggleSessionCollapsed("book-1", hynixClosing);
    expect(isSessionCollapsed("order-1", samsungOpening)).toBe(false);
    expect(localStorage.getItem(AUCTION_FOLDED_KEY)).toBeNull();
  });

  it("VI는 창과 세션마다 따로 접히고 동시호가에 영향을 주지 않는다", () => {
    toggleSessionCollapsed("order-1", samsungVi);
    expect(isSessionCollapsed("order-1", samsungVi)).toBe(true);
    expect(isSessionCollapsed("book-1", samsungVi)).toBe(false);
    expect(isSessionCollapsed("order-1", hynixVi)).toBe(false);
    expect(isSessionCollapsed("order-1", samsungOpening)).toBe(false);
  });
});

describe("remainingHoldSeconds", () => {
  it("종료 시각 기준 60초 동안 남은 초를 반환하고 60초 이후 0이 된다", () => {
    const start = 1_000_000;
    expect(remainingHoldSeconds(start, start)).toBe(ENDED_HOLD_SEC);
    expect(remainingHoldSeconds(start, start + 30_000)).toBe(30);
    expect(remainingHoldSeconds(start, start + 60_000)).toBe(0);
    expect(remainingHoldSeconds(start, start + 90_000)).toBe(0);
  });
});
