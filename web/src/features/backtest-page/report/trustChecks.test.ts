import { expect, test } from "vitest";
import type { BacktestMetrics } from "../../../api/generated/BacktestMetrics";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { judgeVerdict, type ServerVerdictState } from "../verdict";
import { trustChecks, trustTitle } from "./trustChecks";

const metrics = (over: Partial<BacktestMetrics> = {}) => ({ startEquity: 100, endEquity: 130, totalReturn: 0.3, cagr: 0.1, maxDrawdown: 0.1, trades: 10, ...over }) as BacktestMetrics;

const equity = Array.from({ length: 12 }, (_, i) => ({ date: `2024-${String(i + 1).padStart(2, "0")}-01`, equity: 100 + i * 3, drawdown: 0 }));

function result(profit: number[], over: Partial<BacktestResult> = {}): BacktestResult {
  return { metrics: metrics(), equity, ghost: equity, params: [], survivorsOnly: false, delisted: 0, badges: [], benchmark: null, firstDay: null, columns: { closed: profit.length, profit, regime: profit.map((_, i) => (i % 2 === 0 ? 1 : -1)) }, ...over } as unknown as BacktestResult;
}

const ready: ServerVerdictState = {
  status: "ready",
  data: { splitDay: "2024-09-01", inSample: metrics({ cagr: 0.2, trades: 30 }), outOfSample: metrics({ cagr: -0.05, trades: 10 }), stressed: metrics({ cagr: -0.01 }), neighbors: [] },
};

const checksFor = (value: BacktestResult, server: ServerVerdictState | null) => trustChecks({ result: value, report: judgeVerdict(value, server, null), server });

test("통과하지 못한 것이 앞에 오고 제목이 통과 수를 센다", () => {
  const checks = checksFor(result(Array.from({ length: 120 }, () => 1_000)), ready);
  expect(checks.map((check) => check.tone)).toEqual([...checks.map((check) => check.tone)].sort((a, b) => ["bad", "warn", "pending", "ok"].indexOf(a) - ["bad", "warn", "pending", "ok"].indexOf(b)));
  expect(checks.find((check) => check.key === "oos")?.title).toBe("떼어 둔 구간에서는 잃었습니다");
  expect(checks.find((check) => check.key === "cost")?.title).toBe("비용이 두 배면 손해입니다");
  expect(checks.find((check) => check.key === "sample")?.title).toBe("판단하기에 충분히 많이 사고팔았습니다");
  expect(checks.find((check) => check.key === "terrain")?.title).toBe("바꿔 볼 숫자가 없습니다");
  expect(trustTitle(checks)).toContain("가지를 통과했고");
});

test("계산 중에는 모른다고 하고 0으로 보이지 않는다", () => {
  const checks = checksFor(result([1_000, -500]), { status: "loading" });
  const oos = checks.find((check) => check.key === "oos")!;
  expect(oos).toMatchObject({ tone: "pending", title: "떼어 둔 구간은 아직 모릅니다", text: "확인하고 있습니다.", picture: null });
});

test("모두 손해면 돈을 번 매매가 없다고 말한다", () => {
  expect(checksFor(result([-100, -200]), ready).find((check) => check.key === "focus")?.title).toBe("돈을 번 매매가 없습니다");
});

test("제목의 세 갈래", () => {
  const of = (...tones: Array<"ok" | "warn" | "bad" | "pending">) => trustTitle(tones.map((tone) => ({ tone })));
  expect(of("ok", "ok", "ok", "ok", "ok", "ok")).toBe("여섯 가지를 모두 통과했습니다");
  expect(of("ok", "ok", "ok", "ok", "ok", "bad")).toBe("여섯 가지 가운데 다섯 가지를 통과했습니다");
  expect(of("bad", "bad", "warn", "warn", "bad", "bad")).toBe("여섯 가지 가운데 통과한 것이 없습니다");
  expect(of("pending", "pending", "pending", "pending", "pending", "pending")).toBe("여섯 가지를 확인하고 있습니다");
});

test("산 것을 하나도 팔지 않았으면 나쁘다고 하지 않고 아직 모른다고 한다", () => {
  const open = result([], { tradeCount: 8, metrics: metrics({ totalReturn: 0.4, positions: 0, positionWinRate: null }) });
  const checks = checksFor(open, ready);
  for (const key of ["sample", "focus", "bear"]) expect(checks.find((check) => check.key === key), key).toMatchObject({ tone: "pending", text: "산 종목을 아직 하나도 팔지 않았습니다." });
  expect(JSON.stringify(checks)).not.toContain("손해이거나 본전");
  expect(judgeVerdict(open, ready, null).signals.find((signal) => signal.key === "sample")?.value).toBe("판 거래 없음");
});
