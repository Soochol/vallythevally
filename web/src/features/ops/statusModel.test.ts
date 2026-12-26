import { describe, expect, test } from "vitest";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";

const NO_LATENCY = { within10Ms: 0, within50Ms: 0, within200Ms: 0, within1000Ms: 0, slower: 0 };
import {
  AGE_WARN_SECS,
  ageDisplay,
  ageSeconds,
  assistSpendText,
  attentionItems,
  BOARD_KIND_LABEL,
  boardAgeDisplay,
  boardKindLabel,
  budgetInputText,
  budgetRangeText,
  durationText,
  formatAgeSeconds,
  formatBudgetMicros,
  formatCell,
  formatConnectionUse,
  formatCount,
  formatFramesPerBatch,
  formatUsdMicros,
  isAgeWarn,
  lateBoardsFirst,
  parseBudgetMicros,
  parseRealtimeLimits,
  READ_CLASS_LABEL,
  readClassLabel,
  realtimeLimitsNote,
  realtimeLimitsRangeText,
  sameDayTimeText,
  SOURCE_PHASE_META,
  sourcePhaseMeta,
  UNKNOWN_LABEL,
  unknownCount,
} from "./statusModel";

describe("운영 상태 나이 계산과 경고 기준", () => {
  test("나이는 기준 시각 대비 경과를 큰 단위부터 표기한다", () => {
    expect(ageSeconds(1000, 955)).toBe(45);
    expect(ageSeconds(1000, 1020)).toBe(0);
    expect(ageSeconds(1000, null)).toBeNull();
    expect(formatAgeSeconds(45)).toBe("45초 전");
    expect(formatAgeSeconds(0)).toBe("0초 전");
    expect(formatAgeSeconds(120)).toBe("2분 전");
    expect(formatAgeSeconds(5400)).toBe("1시간 30분 전");
    expect(formatAgeSeconds(null)).toBe(UNKNOWN_LABEL);
    expect([59, 60, 119, 3600, 86_400, 97_200].map(durationText)).toEqual(["59초", "1분", "1분", "1시간", "1일", "1일 3시간"]);
  });

  test("기준값을 정확히 넘을 때만 경고다", () => {
    expect(isAgeWarn(AGE_WARN_SECS.rankings, AGE_WARN_SECS.rankings)).toBe(false);
    expect(isAgeWarn(AGE_WARN_SECS.rankings + 1, AGE_WARN_SECS.rankings)).toBe(true);
    expect(isAgeWarn(null, AGE_WARN_SECS.rankings)).toBe(false);

    expect(ageDisplay(1000, 1000 - AGE_WARN_SECS.rankings, AGE_WARN_SECS.rankings)).toEqual({
      text: "1분 전",
      warn: false,
    });
    expect(ageDisplay(1000, 1000 - AGE_WARN_SECS.rankings - 1, AGE_WARN_SECS.rankings)).toEqual({
      text: "1분 전",
      warn: true,
    });
    expect(ageDisplay(1000, null, AGE_WARN_SECS.rankings)).toEqual({
      text: UNKNOWN_LABEL,
      warn: false,
    });
  });
});

describe("OpsCell 및 중립 라벨 규칙", () => {
  test("unknown 칸은 알 수 없음으로, known 칸은 형식 결과로 표기한다", () => {
    expect(formatCell<number>({ state: "unknown" }, formatCount)).toBe(UNKNOWN_LABEL);
    expect(formatCell<number>({ state: "known", value: 1234 }, formatCount)).toBe("1,234");
  });

  test("시세 원천 단계와 공용 자료·읽기 분류 라벨에 금지어가 없다", () => {
    expect(sourcePhaseMeta("up")).toEqual({ label: "정상", tone: "ok" });
    expect(sourcePhaseMeta("suspect")).toEqual({ label: "확인 중", tone: "warn" });
    expect(sourcePhaseMeta("outage")).toEqual({ label: "받지 못함", tone: "bad" });
    expect(sourcePhaseMeta("probing")).toEqual({ label: "확인 중", tone: "warn" });
    expect(sourcePhaseMeta("recovering")).toEqual({ label: "회복 중", tone: "warn" });
    expect(boardKindLabel("source_themes")).toBe("원천 테마");
    expect(readClassLabel("source")).toBe("시세 원천 조회");

    const allLabels = [
      ...Object.values(SOURCE_PHASE_META).map((entry) => entry.label),
      ...Object.values(BOARD_KIND_LABEL),
      ...Object.values(READ_CLASS_LABEL),
    ].join(" ");
    expect(allLabels).not.toMatch(/키움|한투|한국투자|점검|게이트웨이/i);
  });

  test("비용과 묶음당 프레임을 표기한다", () => {
    expect(formatUsdMicros(0)).toBe("$0.0000");
    expect(formatUsdMicros(12_500)).toBe("$0.0125");
    expect(formatUsdMicros(1_500_000)).toBe("$1.5000");
    expect(formatFramesPerBatch(0, 0)).toBe("—");
    expect(formatFramesPerBatch(250, 10)).toBe("25");
    expect(formatFramesPerBatch(255, 10)).toBe("25.5");
  });
});

const NOW = Date.parse("2026-11-18T09:30:12+09:00") / 1000;

const HEALTHY: OpsStatus = {
  accounts: { count: { state: "known", value: 38 }, limit: 100 },
  reads: { rejections: [], queryLanes: { state: "known", value: { open: 6, cooling: 0 } }, backtest: { state: "known", value: { running: 0, waiting: 0 } } },
  sharedData: { state: "known", value: [{ kind: "symbols", asOf: NOW - 5400, tradingSecsSince: null }, { kind: "rankings", asOf: NOW - 60, tradingSecsSince: null }] },
  screenerCopy: { state: "known", value: { enabled: true, generation: 1, modifiedAt: NOW - 600 } },
  upstream: { state: "known", value: { phase: "up", observedAt: NOW - 15 } },
  assist: { enabled: true, dailyBudgetMicros: { state: "known", value: 10_000_000 }, today: { state: "known", value: { calls: 0, costMicros: 0, heldMicros: 0 } }, month: { state: "known", value: { calls: 0, costMicros: 0, heldMicros: 0 } } },
  hub: { state: "known", value: { connections: 1, batches: 1, framesSent: 1, framesDropped: 0, tap: { planLoaded: true, collectedSymbols: 1, interruptedStreams: 0 }, whaleSource: true, receivedToQueued: NO_LATENCY, queuedToWritten: NO_LATENCY } },
  connections: { state: "known", value: { connections: 0, limit: 300, rejected: 0 } },
  visitors: { state: "known", value: { connections: 0, limit: 200, rejected: 0 } },
  generatedAt: NOW,
};

describe("확인할 것", () => {
  test("모두 기준 안이면 비어 있고 모르는 칸도 없다", () => {
    expect(attentionItems(HEALTHY)).toEqual([]);
    expect(unknownCount(HEALTHY)).toBe(0);
  });

  test("기준을 넘은 자료는 마지막 시각과 기준을 함께 알리고 표 맨 앞에 온다", () => {
    const boards = [{ kind: "symbols", asOf: NOW - 5400, tradingSecsSince: null }, { kind: "rankings", asOf: NOW - 120, tradingSecsSince: null }] as const;
    expect(attentionItems({ ...HEALTHY, sharedData: { state: "known", value: [...boards] } })).toEqual([
      { id: "board-rankings", title: "순위 자료가 늦습니다", detail: "마지막 자료 09:28:12 · 2분 전 · 1분을 넘으면 표시" },
    ]);
    expect(lateBoardsFirst(boards, NOW).map((board) => board.kind)).toEqual(["rankings", "symbols"]);
  });

  test("실시간 가격은 장중에 멈추면 늦음으로, 체결 없는 시간에 쉬면 쉼으로 보인다", () => {
    const stopped = { kind: "live_price", asOf: NOW - 300, tradingSecsSince: 300 } as const;
    expect(boardAgeDisplay(stopped, NOW)).toEqual({ text: "5분 전", warn: true });
    expect(attentionItems({ ...HEALTHY, sharedData: { state: "known", value: [stopped] } })).toEqual([
      { id: "board-live_price", title: "실시간 가격 자료가 늦습니다", detail: "마지막 자료 09:25:12 · 5분 전 · 장중 1분을 넘으면 표시" },
    ]);

    const resting = { kind: "live_price", asOf: NOW - 10_800, tradingSecsSince: 2 } as const;
    expect(boardAgeDisplay(resting, NOW)).toEqual({ text: "3시간 전 · 체결 없는 시간", warn: false });
    expect(attentionItems({ ...HEALTHY, sharedData: { state: "known", value: [resting] } })).toEqual([]);
    expect(lateBoardsFirst([resting, stopped], NOW)).toEqual([stopped, resting]);

    expect(boardAgeDisplay({ ...stopped, asOf: NOW - 2, tradingSecsSince: 2 }, NOW)).toEqual({ text: "2초 전", warn: false });
  });

  test("원천 장애, 늦은 사본, 허브 문제를 모두 모은다", () => {
    const status: OpsStatus = {
      ...HEALTHY,
      upstream: { state: "known", value: { phase: "outage", observedAt: NOW - 301 } },
      screenerCopy: { state: "known", value: { enabled: true, generation: 1, modifiedAt: NOW - 90_000 } },
      hub: { state: "known", value: { connections: 1, batches: 1, framesSent: 1, framesDropped: 3, tap: { planLoaded: false, collectedSymbols: 0, interruptedStreams: 2 }, whaleSource: false, receivedToQueued: NO_LATENCY, queuedToWritten: NO_LATENCY } },
    };
    expect(attentionItems(status).map((item) => item.id)).toEqual(["upstream-phase", "upstream-age", "screener-copy", "hub-streams", "hub-dropped", "hub-plan"]);
  });

  test("받지 못한 칸은 정상으로 치지 않고 따로 센다", () => {
    const status: OpsStatus = { ...HEALTHY, hub: { state: "unknown" }, connections: { state: "unknown" }, visitors: { state: "unknown" }, sharedData: { state: "known", value: [{ kind: "market_overview", asOf: null, tradingSecsSince: null }] } };
    expect(attentionItems(status)).toEqual([]);
    expect(unknownCount(status)).toBe(4);
  });

  test("같은 날이면 시각만, 다른 날이면 날짜까지 적는다", () => {
    expect(sameDayTimeText(NOW - 60, NOW)).toBe("09:29:12");
    expect(sameDayTimeText(NOW - 86_400, NOW)).toBe("2026-11-17 09:30:12");
  });
});

describe("실시간 연결 상한", () => {
  test("연결 수와 상한과 거절 수를 함께 보이고 모르면 알 수 없음이다", () => {
    expect(formatConnectionUse({ state: "known", value: { connections: 1200, limit: 1500, rejected: 3 } })).toBe("1,200 / 1,500 · 거절 3");
    expect(formatConnectionUse({ state: "unknown" })).toBe(UNKNOWN_LABEL);
  });

  test("방문자 몫이 1 이상이고 전체보다 작으며 전체가 서버가 준 끝 안일 때만 보낼 값이 된다", () => {
    expect(parseRealtimeLimits("2", "1", 1000)).toEqual({ maxConnections: 2, maxVisitorConnections: 1 });
    expect(parseRealtimeLimits("1000", "999", 1000)).toEqual({ maxConnections: 1000, maxVisitorConnections: 999 });
    for (const [connections, visitors] of [["1001", "1"], ["20", "20"], ["20", "21"], ["20", "0"], ["", "1"], ["20", ""], ["20.5", "1"], ["20", "-1"], ["1e2", "1"]] as const) {
      expect(parseRealtimeLimits(connections, visitors, 1000), `${connections}/${visitors}`).toBeNull();
    }
    expect(parseRealtimeLimits("600", "1", 500)).toBeNull();
    expect(realtimeLimitsRangeText(1000)).toBe("방문자 몫은 1 이상이고 전체 상한보다 작아야 하며, 전체 상한은 1,000까지입니다");
  });

  test("저장한 값이 허브에 있는지, 아직 없는지, 알 수 없는지 가른다", () => {
    const saved = { maxConnections: 300, maxVisitorConnections: 200 };
    const unknown = { state: "unknown" } as const;
    expect(realtimeLimitsNote(saved, HEALTHY)).toBeNull();
    expect(realtimeLimitsNote(null, HEALTHY)).toBeNull();
    expect(realtimeLimitsNote(null, { connections: unknown, visitors: unknown })).toBeNull();
    const waiting = "아직 적용되지 않았습니다. 1분 안에 다시 적용합니다";
    expect(realtimeLimitsNote({ ...saved, maxConnections: 400 }, HEALTHY)).toBe(waiting);
    expect(realtimeLimitsNote({ ...saved, maxVisitorConnections: 100 }, HEALTHY)).toBe(waiting);
    expect(realtimeLimitsNote({ ...saved, maxConnections: 400 }, { ...HEALTHY, visitors: unknown })).toBe(waiting);
    const unconfirmed = "적용됐는지 알 수 없습니다. 실시간 허브가 응답하면 저장한 값을 적용합니다";
    expect(realtimeLimitsNote(saved, { connections: unknown, visitors: unknown })).toBe(unconfirmed);
    expect(realtimeLimitsNote(saved, { ...HEALTHY, visitors: unknown })).toBe(unconfirmed);
  });
});

describe("AI 하루 예산", () => {
  test("달러 글자를 부동소수점 없이 마이크로달러로 바꾼다", () => {
    const parse = (text: string) => parseBudgetMicros(text, 100_000_000);
    expect(["10", "0.000001", "100", "100.000000", "2.5", "1.000009", "0.1"].map(parse)).toEqual([10_000_000, 1, 100_000_000, 100_000_000, 2_500_000, 1_000_009, 100_000]);
    expect(["", "0", "0.000000", "-1", "100.000001", "101", "1.0000001", ".5", "5.", "1e2", " 5", "1,000"].map(parse)).toEqual(Array(12).fill(null));
  });

  test("저장한 값은 입력 칸과 안내에 같은 금액으로 보인다", () => {
    expect([10_000_000, 2_500_000, 1].map(budgetInputText)).toEqual(["10", "2.5", "0.000001"]);
    expect([10_000_000, 2_500_000, 1].map(formatBudgetMicros)).toEqual(["$10.00", "$2.50", "$0.000001"]);
    expect(budgetRangeText(100_000_000)).toBe("0보다 크고 100 이하인 금액을 소수점 여섯 자리까지 입력하세요");
    const today = { state: "known", value: { calls: 1, costMicros: 125_000, heldMicros: 0 } } as const;
    expect(assistSpendText({ enabled: false, dailyBudgetMicros: { state: "known", value: 10_000_000 }, today, month: today })).toBe("오늘 비용 $0.1250 / 하루 예산 $10.00");
    expect(assistSpendText({ enabled: false, dailyBudgetMicros: { state: "unknown" }, today: { state: "unknown" }, month: today })).toBe(`오늘 비용 ${UNKNOWN_LABEL} / 하루 예산 ${UNKNOWN_LABEL}`);
  });
});
