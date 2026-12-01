import { expect, test } from "vitest";
import type { HeatmapBoard } from "../../api/generated/HeatmapBoard";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { createSerialQueue, projectBoardThemes, rateIntensityLevel, snapshotVisualThemes } from "./themeInlineEdit";

const code = (value: string) => value as SymbolCode;

const SAMPLE_BOARD: HeatmapBoard = {
  revision: 10,
  order: "rate",
  asOf: 1_794_182_400,
  source: "mine",
  catalog: null,
  themes: [
    {
      id: "t-a",
      name: "반도체",
      summary: { weightedRate: 2.0, tradedMillionWon: 500_000, rising: 2, flat: 0, falling: 0, leader: code("000660") },
      members: [
        { symbol: code("005930"), name: "삼성전자", price: 10_000, changeRate: 1.0, tradedMillionWon: 300_000 },
        { symbol: code("000660"), name: "SK하이닉스", price: 10_000, changeRate: 3.5, tradedMillionWon: 200_000 },
      ],
      missing: [],
    },
    {
      id: "t-b",
      name: "바이오",
      summary: { weightedRate: -3.2, tradedMillionWon: 200_000, rising: 0, flat: 0, falling: 1, leader: code("196170") },
      members: [
        { symbol: code("196170"), name: "알테오젠", price: 10_000, changeRate: -3.2, tradedMillionWon: 200_000 },
      ],
      missing: [],
    },
  ],
};

test("등락률 크기와 색 범위에 따라 4단계 헤더 강도를 비례 구분한다", () => {
  expect(rateIntensityLevel(null, 8)).toBe(0);
  expect(rateIntensityLevel(0, 8)).toBe(0);
  expect(rateIntensityLevel(0.29, 8)).toBe(0);
  expect(rateIntensityLevel(-0.29, 8)).toBe(0);
  expect(rateIntensityLevel(0.3, 8)).toBe(1);
  expect(rateIntensityLevel(-1.49, 8)).toBe(1);
  expect(rateIntensityLevel(1.5, 8)).toBe(2);
  expect(rateIntensityLevel(-2.99, 8)).toBe(2);
  expect(rateIntensityLevel(3.0, 8)).toBe(3);
  expect(rateIntensityLevel(-5.4, 8)).toBe(3);

  expect(rateIntensityLevel(null, 3)).toBe(0);
  expect(rateIntensityLevel(0.11, 3)).toBe(0);
  expect(rateIntensityLevel(0.1125, 3)).toBe(1);
  expect(rateIntensityLevel(0.56, 3)).toBe(1);
  expect(rateIntensityLevel(0.5625, 3)).toBe(2);
  expect(rateIntensityLevel(1.12, 3)).toBe(2);
  expect(rateIntensityLevel(1.125, 3)).toBe(3);

  expect(rateIntensityLevel(null, 15)).toBe(0);
  expect(rateIntensityLevel(0.56, 15)).toBe(0);
  expect(rateIntensityLevel(0.5625, 15)).toBe(1);
  expect(rateIntensityLevel(2.81, 15)).toBe(1);
  expect(rateIntensityLevel(2.8125, 15)).toBe(2);
  expect(rateIntensityLevel(5.62, 15)).toBe(2);
  expect(rateIntensityLevel(5.625, 15)).toBe(3);
});

test("낙관적 보드 투영은 옮긴 종목과 가중 평균을 즉시 반영한다", () => {
  const projected = projectBoardThemes(
    SAMPLE_BOARD,
    [
      { id: "t-a", name: "반도체", symbols: [code("005930")] },
      { id: "t-b", name: "바이오", symbols: [code("196170"), code("000660")] },
      { id: "t-c", name: "신규", symbols: [code("999999")] },
    ],
    "custom",
  );
  expect(projected.themes.map((theme) => theme.name)).toEqual(["반도체", "바이오", "신규"]);
  expect(projected.themes[0]!.summary?.weightedRate).toBe(1);
  expect(projected.themes[1]!.summary?.weightedRate).toBeCloseTo(0.15, 4);
  expect(projected.themes[2]!.missing).toEqual([code("999999")]);
});

test("보드에 없던 종목은 실시간 시세의 현재가와 등락률로 멤버가 된다", () => {
  const live = new Map([[code("777777"), { price: 12_340, changeRate: 2.5 }]]);
  const projected = projectBoardThemes(
    SAMPLE_BOARD,
    [{ id: "t-a", name: "반도체", symbols: [code("777777"), code("999999")] }],
    "custom",
    (symbol) => live.get(symbol) ?? null,
    new Map([[code("777777"), "새종목"]]),
  );
  expect(projected.themes[0]!.members).toEqual([{ symbol: code("777777"), name: "새종목", price: 12_340, changeRate: 2.5 }]);
  expect(projected.themes[0]!.missing).toEqual([code("999999")]);
});

test("보드에 없던 종목은 실시간 시세의 거래대금도 실어 테마 합계와 가중 평균에 넣는다", () => {
  const live = new Map([[code("777777"), { price: 12_340, changeRate: 2.5, tradedMillionWon: 100_000 }]]);
  const projected = projectBoardThemes(
    SAMPLE_BOARD,
    [{ id: "t-a", name: "반도체", symbols: [code("005930"), code("777777")] }],
    "custom",
    (symbol) => live.get(symbol) ?? null,
  );
  expect(projected.themes[0]!.members[1]).toEqual({ symbol: code("777777"), name: "777777", price: 12_340, changeRate: 2.5, tradedMillionWon: 100_000 });
  expect(projected.themes[0]!.summary?.tradedMillionWon).toBe(400_000);
  expect(projected.themes[0]!.summary?.weightedRate).toBeCloseTo(1.375, 4);
});

test("현재 화면 정렬 상태를 스냅샷해 내 순서 전환 시 종목 순서를 보존한다", () => {
  const snapped = snapshotVisualThemes(SAMPLE_BOARD.themes, "rate", new Map());
  expect(snapped[0]!.symbols).toEqual([code("000660"), code("005930")]);
});

test("직렬 저장 큐는 작업이 겹치지 않고 순서대로 실행된다", async () => {
  const enqueue = createSerialQueue();
  const log: string[] = [];
  let releaseFirst!: () => void;
  const first = enqueue(async () => {
    log.push("start-1");
    await new Promise<void>((resolve) => { releaseFirst = resolve; });
    log.push("end-1");
    return 1;
  });
  const second = enqueue(async () => {
    log.push("start-2");
    log.push("end-2");
    return 2;
  });
  await Promise.resolve();
  expect(log).toEqual(["start-1"]);
  releaseFirst();
  expect(await Promise.all([first, second])).toEqual([1, 2]);
  expect(log).toEqual(["start-1", "end-1", "start-2", "end-2"]);
});
