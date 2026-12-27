import { describe, expect, test } from "vitest";
import { HEALTHY_STATUS, OPS_NOW as NOW } from "../../test/opsSample";
import {
  AGE_WARN_SECS,
  ageDisplay,
  ageSeconds,
  BOARD_KIND_LABEL,
  boardAgeDisplay,
  boardKindLabel,
  budgetInputText,
  durationText,
  formatAgeSeconds,
  formatBudgetMicros,
  formatCell,
  formatCount,
  formatFramesPerBatch,
  formatUsdMicros,
  isAgeWarn,
  parseBudgetMicros,
  READ_CLASS_LABEL,
  readClassLabel,
  realtimeLimitsNote,
  sameDayTimeText,
  SOURCE_PHASE_META,
  sourcePhaseMeta,
  UNKNOWN_LABEL,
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

describe("자료 나이 표기", () => {
  test("실시간 가격은 장중에 멈추면 늦음으로, 체결 없는 시간에 쉬면 쉼으로 보인다", () => {
    const stopped = { kind: "live_price", asOf: NOW - 300, tradingSecsSince: 300 } as const;
    expect(boardAgeDisplay(stopped, NOW)).toEqual({ text: "5분 전", warn: true });
    const resting = { kind: "live_price", asOf: NOW - 10_800, tradingSecsSince: 2 } as const;
    expect(boardAgeDisplay(resting, NOW)).toEqual({ text: "3시간 전 · 체결 없는 시간", warn: false });
    expect(boardAgeDisplay({ ...stopped, asOf: NOW - 2, tradingSecsSince: 2 }, NOW)).toEqual({ text: "2초 전", warn: false });
  });

  test("같은 날이면 시각만, 다른 날이면 날짜까지 적는다", () => {
    expect(sameDayTimeText(NOW - 60, NOW)).toBe("09:29:12");
    expect(sameDayTimeText(NOW - 86_400, NOW)).toBe("2026-11-17 09:30:12");
  });
});

describe("실시간 연결 상한", () => {
  test("저장한 값이 허브에 있는지, 아직 없는지, 알 수 없는지 가른다", () => {
    const saved = { maxConnections: 300, maxVisitorConnections: 200 };
    const unknown = { state: "unknown" } as const;
    expect(realtimeLimitsNote(saved, HEALTHY_STATUS)).toBeNull();
    expect(realtimeLimitsNote(null, HEALTHY_STATUS)).toBeNull();
    expect(realtimeLimitsNote(null, { connections: unknown, visitors: unknown })).toBeNull();
    const waiting = "아직 적용되지 않았습니다. 1분 안에 다시 적용합니다";
    expect(realtimeLimitsNote({ ...saved, maxConnections: 400 }, HEALTHY_STATUS)).toBe(waiting);
    expect(realtimeLimitsNote({ ...saved, maxVisitorConnections: 100 }, HEALTHY_STATUS)).toBe(waiting);
    expect(realtimeLimitsNote({ ...saved, maxConnections: 400 }, { ...HEALTHY_STATUS, visitors: unknown })).toBe(waiting);
    const unconfirmed = "적용됐는지 알 수 없습니다. 실시간 허브가 응답하면 저장한 값을 적용합니다";
    expect(realtimeLimitsNote(saved, { connections: unknown, visitors: unknown })).toBe(unconfirmed);
    expect(realtimeLimitsNote(saved, { ...HEALTHY_STATUS, visitors: unknown })).toBe(unconfirmed);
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
  });
});
