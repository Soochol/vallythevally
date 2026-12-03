import { describe, expect, it } from "vitest";
import type { LadderRow } from "../market-window/ladder";
import { computeEmptyRowDock, LADDER_TOP_PAD_PX } from "./emptyRowDock";

function makeRow(index: number, price: number | null): LadderRow {
  return {
    key: price === null ? `blank-${index}` : `p-${price}`,
    price,
    ask: null,
    bid: null,
    askRatio: 0,
    bidRatio: 0,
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
      heightPx: 7 * 24,
      widthPx: 340,
      showDetails: true,
    });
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
