import { describe, expect, test } from "vitest";
import {
  AGE_WARN_SECS,
  ageDisplay,
  ageSeconds,
  BOARD_KIND_LABEL,
  boardKindLabel,
  formatAgeSeconds,
  formatCell,
  formatCount,
  formatFramesPerBatch,
  formatUsdMicros,
  isAgeWarn,
  READ_CLASS_LABEL,
  readClassLabel,
  SOURCE_PHASE_META,
  sourcePhaseMeta,
  UNKNOWN_LABEL,
} from "./statusModel";

describe("운영 상태 나이 계산과 경고 기준", () => {
  test("나이는 기준 시각 대비 경과 초로 n초 전 형식으로 표기한다", () => {
    expect(ageSeconds(1000, 955)).toBe(45);
    expect(ageSeconds(1000, 1020)).toBe(0);
    expect(ageSeconds(1000, null)).toBeNull();
    expect(formatAgeSeconds(45)).toBe("45초 전");
    expect(formatAgeSeconds(0)).toBe("0초 전");
    expect(formatAgeSeconds(null)).toBe(UNKNOWN_LABEL);
  });

  test("기준값을 정확히 넘을 때만 경고다", () => {
    expect(isAgeWarn(AGE_WARN_SECS.rankings, AGE_WARN_SECS.rankings)).toBe(false);
    expect(isAgeWarn(AGE_WARN_SECS.rankings + 1, AGE_WARN_SECS.rankings)).toBe(true);
    expect(isAgeWarn(null, AGE_WARN_SECS.rankings)).toBe(false);

    expect(ageDisplay(1000, 1000 - AGE_WARN_SECS.rankings, AGE_WARN_SECS.rankings)).toEqual({
      text: `${AGE_WARN_SECS.rankings}초 전`,
      warn: false,
    });
    expect(ageDisplay(1000, 1000 - AGE_WARN_SECS.rankings - 1, AGE_WARN_SECS.rankings)).toEqual({
      text: `${AGE_WARN_SECS.rankings + 1}초 전`,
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
