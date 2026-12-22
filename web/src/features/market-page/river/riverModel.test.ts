import { describe, expect, it } from "vitest";
import { dropPosition, foldSmallSectors, layoutRiver, seedDrops, streamAt, turnoverOf, withOther, type RiverSector } from "./riverModel";
import { headlineOf, leadOf } from "./riverStory";

const sector = (code: string, changeRate: number, foreign: number, institution: number, individual: number): RiverSector => ({
  code,
  name: `업종${code}`,
  changeRate,
  tradeValueEok: 1_000,
  net: withOther(foreign, institution, individual),
  members: [],
});

const SECTORS = [sector("a", -4, -20_000, -2_000, 21_500), sector("b", 2, 900, 600, -1_480), sector("c", 1, -10, 6, 2), sector("d", 0.5, 8, -9, 3)];

describe("수급 강 배치", () => {
  const layout = layoutRiver(SECTORS, 1_600, 560)!;

  it("업종은 많이 오른 차례로 위에서 아래로 놓이고 작은 업종은 하나로 묶인다", () => {
    expect(foldSmallSectors(SECTORS).map((entry) => entry.code)).toEqual(["b", "rest", "a"]);
    expect(layout.blocks.every((block, index) => index === 0 || block.center > layout.blocks[index - 1]!.center)).toBe(true);
  });

  it("판 쪽 합계와 산 쪽 합계가 같고 모든 띠가 높이 안에 든다", () => {
    const total = (side: "sell" | "buy") => layout.streams.filter((stream) => stream.side === side).reduce((sum, stream) => sum + stream.amountEok, 0);
    expect(total("sell")).toBeCloseTo(total("buy"), -1);
    for (const bank of layout.banks) {
      expect(bank.top).toBeGreaterThanOrEqual(0);
      expect(bank.top + bank.height).toBeLessThanOrEqual(560);
    }
  });

  it("업종 덩어리 두께는 금액에 비례한다", () => {
    for (const block of layout.blocks) expect(block.height).toBeCloseTo(turnoverOf(block.sector.net) * layout.pxPerEok);
  });

  it("점은 판 투자자에서 나와 산 투자자로 들어간다", () => {
    const drops = seedDrops(layout, () => 0.5);
    expect(drops.length).toBeGreaterThan(100);
    const drop = drops[0]!;
    expect(dropPosition(layout, drop, 0)[0]).toBeCloseTo(layout.columns.sellBank);
    expect(dropPosition(layout, drop, 1)[0]).toBeCloseTo(layout.columns.buyBank);
  });

  it("커서 아래 띠를 찾는다", () => {
    const stream = layout.streams.find((entry) => entry.side === "sell" && entry.investor === "foreign" && entry.block.sector.code === "a")!;
    expect(streamAt(layout, layout.columns.sellBank + 1, stream.bankTop + stream.thickness / 2)).toBe(stream);
    expect(streamAt(layout, 5, 100)).toBeNull();
  });

  it("낮은 화면에 고르게 퍼진 업종이 많아도 모두 그림 안에 들고 두께가 남는다", () => {
    const even = Array.from({ length: 21 }, (_, index) => sector(String(index), 1 - index * 0.1, 300, -100, -200));
    const low = layoutRiver(even, 1_200, 480)!;
    expect(low.pxPerEok).toBeGreaterThan(0);
    const last = low.blocks.at(-1)!;
    expect(last.top + last.height).toBeLessThanOrEqual(480);
    expect(last.center + 11).toBeLessThanOrEqual(480);
    expect(low.blocks.reduce((sum, block) => sum + turnoverOf(block.sector.net), 0)).toBeCloseTo(21 * 300);
  });

  it("흐름이 없으면 그리지 않는다", () => {
    expect(layoutRiver([sector("z", 1, 0, 0, 0)], 1_600, 560)).toBeNull();
  });
});

describe("수급 강 문장", () => {
  it("가장 많이 판 쪽과 산 쪽을 제목으로 쓴다", () => {
    expect(headlineOf(withOther(-26_000, -1_400, 27_000))).toEqual({ seller: "foreign", buyers: ["individual"], boughtNearlyAll: true, soldText: "2.6조 원어치" });
    expect(headlineOf(withOther(0, 0, 0))).toBeNull();
  });

  it("둘이 나눠 샀으면 둘 다 적고, 둘로도 모자라면 가장 많이 산 쪽만 적는다", () => {
    expect(headlineOf(withOther(-10_000, 4_900, 5_100))).toMatchObject({ seller: "foreign", buyers: ["individual", "institution"], boughtNearlyAll: true });
    expect(headlineOf(withOther(-10_000, 3_200, 4_000))).toMatchObject({ buyers: ["individual"], boughtNearlyAll: false });
    expect(headlineOf(withOther(-10_000, 0, 3_000))).toMatchObject({ buyers: ["other", "individual"], boughtNearlyAll: true });
  });

  it("오른 업종이나 내린 업종이 없으면 그쪽은 말하지 않는다", () => {
    const rose = [sector("a", 1, 900, -400, -500), sector("b", 2, 585, -285, -300)];
    expect(leadOf("코스피", "foreign", rose)).toBe("코스피에서 외국인은 오른 업종을 1,485억 원어치 샀습니다.");
    expect(leadOf("코스피", "foreign", rose.map((entry) => ({ ...entry, changeRate: -1 })))).toBe("코스피에서 외국인은 내린 업종을 1,485억 원어치 샀습니다.");
    expect(leadOf("코스피", "foreign", [])).toBeNull();
  });

  it("산 쪽이 오른 업종과 내린 업종에서 한 일을 적는다", () => {
    expect(leadOf("코스피", "individual", SECTORS)).toBe("코스피에서 개인은 내린 업종을 2.2조 원어치 사고, 오른 업종을 1,475억 원어치 팔았습니다.");
  });
});
