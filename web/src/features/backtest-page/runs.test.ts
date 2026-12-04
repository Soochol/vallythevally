import { expect, test } from "vitest";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { buildRun, codeFingerprint, createMemoryRunStore, generationChanged, MAX_RUNS_PER_STRATEGY, nextSeq, paramDiff } from "./runs";

const METRICS: BacktestResult["metrics"] = {
  startEquity: 100_000_000,
  endEquity: 135_000_000,
  totalReturn: 0.35,
  cagr: 0.16,
  maxDrawdown: 0.12,
  sharpe: 1.25,
  sortino: 1.5,
  trades: 120,
  openTrades: 1,
  winRate: 0.5,
  payoffRatio: 1.4,
  profitFactor: 1.45,
  averageBarsHeld: 6,
  calmar: 1.33,
  volatility: 0.19,
  exposure: 0.55,
  turnover: 4.1,
  positions: 96,
  positionWinRate: 0.48,
  expectancy: 85_000,
  averageReturn: 0.011,
  sqn: 2.1,
  averageWin: 400_000,
  averageLoss: 200_000,
  bestTrade: 0.32,
  worstTrade: -0.09,
  maxConsecutiveLosses: 4,
  longestDrawdownBars: 30,
  recoveryBars: 18,
  monthlyWinRate: 0.6,
};

function sampleResult(overrides: Partial<BacktestResult> = {}): BacktestResult {
  return {
    generation: 7,
    name: "60일 신고가 돌파",
    period: "1D",
    firstDay: "2024-01-02",
    lastDay: "2025-12-30",
    stocks: 2400,
    survivorsOnly: true,
    delisted: 2,
    badges: [],
    params: [60, 2.0],
    metrics: METRICS,
    equity: [
      { date: "2024-01-02", equity: 100_000_000, drawdown: 0 },
      { date: "2025-12-30", equity: 135_000_000, drawdown: 0.02 },
    ],
    ghost: [
      { date: "2024-01-02", equity: 100_000_000, drawdown: 0 },
      { date: "2025-12-30", equity: 140_000_000, drawdown: 0 },
    ],
    monthly: [{ year: 2024, month: 1, value: 0.03 }],
    trades: [],
    tradeCount: 120,
    elapsedMs: 120,
    benchmark: null,
    columns: {
      reasons: [],
      returnPct: [],
      profit: [],
      barsHeld: [],
      mfePct: [],
      maePct: [],
      reason: [],
      regime: [],
      codes: [],
      code: [],
      entryDay: [],
      entryMinute: [],
      stopLossPct: 8,
      closed: 96,
    },
    ...overrides,
  };
}

test("실험 기록 요약은 수익곡선·거래 내역을 저장하지 않고 요약 지표와 지문만 남긴다", () => {
  const source = 'strategy("60일 신고가 돌파", period="1D")\nn = param(60, 10, 180)\n';
  const run = buildRun({
    id: "r1",
    seq: 1,
    strategyKey: "60일 신고가 돌파",
    source,
    located: null,
    result: sampleResult(),
    verdict: "warn",
    memo: "기준선",
    ranAt: 1_700_000_000_000,
  });
  expect(run.fingerprint).toBe(codeFingerprint(source));
  expect(run.fingerprint).not.toBe(codeFingerprint(`${source}stop_loss(8)\n`));
  expect(run.metrics).toEqual({
    totalReturn: 0.35,
    cagr: 0.16,
    maxDrawdown: 0.12,
    sharpe: 1.25,
    trades: 96,
    winRate: 0.48,
  });
  expect(run.generation).toBe(7);
  expect(run.firstDay).toBe("2024-01-02");
  expect(run.lastDay).toBe("2025-12-30");
  expect("equity" in run).toBe(false);
  expect("trades" in run).toBe(false);
  expect("ghost" in run).toBe(false);
  expect("columns" in run).toBe(false);
});

test("실험 기록 저장소는 전략당 최근 50건만 유지하고 다른 전략의 기록은 지우지 않는다", async () => {
  const store = createMemoryRunStore();
  const base = sampleResult();
  await store.save(
    buildRun({
      id: "other-1",
      seq: 1,
      strategyKey: "다른 전략",
      source: 'strategy("다른 전략")\n',
      located: null,
      result: base,
      verdict: "ok",
      ranAt: 1_000,
    }),
  );

  for (let i = 1; i <= MAX_RUNS_PER_STRATEGY + 5; i++) {
    await store.save(
      buildRun({
        id: `s-${i}`,
        seq: i,
        strategyKey: "신고가",
        source: `strategy("신고가")\nx = ${i}\n`,
        located: null,
        result: base,
        verdict: "ok",
        ranAt: 10_000 + i * 100,
      }),
    );
  }

  const listed = await store.list("신고가");
  expect(listed).toHaveLength(MAX_RUNS_PER_STRATEGY);
  expect(listed[0]!.id).toBe(`s-${MAX_RUNS_PER_STRATEGY + 5}`);
  expect(listed.at(-1)!.id).toBe("s-6");
  expect(nextSeq(listed)).toBe(MAX_RUNS_PER_STRATEGY + 6);
  expect(await store.list("다른 전략")).toHaveLength(1);

  await store.updateMemo(listed[0]!.id, "손절 조정");
  const updated = await store.list("신고가");
  expect(updated[0]!.memo).toBe("손절 조정");

  await store.remove(listed[0]!.id);
  expect(await store.list("신고가")).toHaveLength(MAX_RUNS_PER_STRATEGY - 1);
});

test("파라미터 차이와 세대 비교를 정확히 계산한다", () => {
  expect(
    paramDiff(
      [
        { name: "신고가 봉 수", value: 60 },
        { name: "거래대금 배수", value: 2 },
      ],
      [
        { name: "신고가 봉 수", value: 90 },
        { name: "거래대금 배수", value: 2 },
      ],
    ),
  ).toEqual([{ name: "신고가 봉 수", a: 60, b: 90 }]);

  expect(
    paramDiff(
      [{ name: "n", value: 60 }],
      [{ name: "n", value: 60 }],
    ),
  ).toEqual([]);

  expect(generationChanged({ generation: 7 }, { generation: 7 })).toBe(false);
  expect(generationChanged({ generation: 7 }, { generation: 8 })).toBe(true);
});
