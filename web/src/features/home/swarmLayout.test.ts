import { describe, expect, test } from "vitest";
import type { HomeStock } from "./homeStocks";
import { layoutSwarm, nearestNode, rateOffset, rateTickLabel } from "./swarmLayout";

const stock = (index: number, rate: number, amountWon: number): HomeStock => ({
  code: String(index),
  name: `종목${index}`,
  price: 1_000,
  rate,
  amountWon,
  approximate: false,
});

const FRAME = { centerX: 500, halfWidth: 450, width: 1_000, room: 220 };

describe("점 그림 배치", () => {
  test("등락률 0은 가운데, 가격 제한 폭은 양 끝이다", () => {
    expect(rateOffset(0)).toBe(0);
    expect(rateOffset(30)).toBe(1);
    expect(rateOffset(-45)).toBe(-1);
    expect(rateOffset(-5)).toBeLessThan(rateOffset(-1));
  });

  test("점은 서로 겹치지 않고 주어진 높이 안에 들어간다", () => {
    const stocks = Array.from({ length: 300 }, (_, index) => stock(index, ((index * 37) % 120) / 10 - 6, 1e12 / (index + 1)));
    const nodes = layoutSwarm(stocks, FRAME);
    expect(nodes).toHaveLength(300);
    for (const [index, node] of nodes.entries()) {
      expect(Math.abs(node.y) + node.r).toBeLessThanOrEqual(FRAME.room);
      expect(node.x).toBeCloseTo(FRAME.centerX + rateOffset(node.stock.rate) * FRAME.halfWidth);
      for (const other of nodes.slice(index + 1)) {
        expect(Math.hypot(node.x - other.x, node.y - other.y)).toBeGreaterThan(node.r + other.r);
      }
    }
  });

  test("거래대금이 네 배면 반지름이 두 배다", () => {
    const [big, small] = layoutSwarm([stock(0, 5, 4e12), stock(1, -5, 1e12)], FRAME);
    expect(big!.r / small!.r).toBeCloseTo(2);
  });

  test("가리킨 자리에서 여유 거리 안의 가장 가까운 점을 고른다", () => {
    const nodes = layoutSwarm([stock(0, 5, 1e12), stock(1, -5, 1e12)], FRAME);
    const target = nodes[1]!;
    expect(nearestNode(nodes, target.x + target.r + 5, target.y, 9)?.stock.code).toBe("1");
    expect(nearestNode(nodes, target.x + target.r + 12, target.y, 9)).toBeNull();
  });

  test("축 이름은 양 끝을 상한가와 하한가로 쓴다", () => {
    expect([-30, -5, 0, 10, 30].map(rateTickLabel)).toEqual(["하한가", "−5%", "0%", "+10%", "상한가"]);
  });
});
