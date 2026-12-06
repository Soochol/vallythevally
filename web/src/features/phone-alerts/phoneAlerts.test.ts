import { describe, expect, it } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { screenKey, type ScreenRun } from "../../stores/screener";
import {
  countUnreadAlerts,
  createScreenerEntryRecord,
  diffScreenerRuns,
  filterAlertRecords,
  formatAlertRateParts,
  formatKstClock,
  formatMinuteToTimeInput,
  isInQuietHours,
  isRealtimeLive,
  kstDateKey,
  mergeAlertHistory,
  parseAlertHistory,
  parseAlertSettings,
  parseTimeInputToMinute,
} from "./alertDomain";
import {
  type AlertRecord,
  DEFAULT_PHONE_ALERTS_SETTINGS,
  DEFAULT_QUIET_HOURS,
  MAX_ALERT_HISTORY,
} from "./types";

const SAMPLE_SCREEN: Screen = {
  id: "scr-1",
  name: "거래대금 돌파",
  markets: [],
  exclude: [],
  conditions: [{ kind: "new_high", period: "D", recentBars: 5, field: "high", n: 20 }],
};

function makeRow(symbol: string, name: string, changeRate: number | null = 3.25): ScreenerRow {
  return {
    symbol,
    name,
    close: 72_500,
    changeRate,
    matchedDate: "2026-11-09",
    latestBarDate: "2026-11-09",
    provisional: false,
  };
}

function makeResult(rows: ScreenerRow[], missingSummary = 0): ScreenerResult {
  return {
    asOf: "2026-11-09",
    collectionStartedAt: 1_794_186_000,
    collectionCompletedAt: 1_794_186_010,
    missingSummary,
    universe: 2_500,
    excluded: { listedTooShort: 0, historyShort: 0, unconfirmed: 0 },
    rows,
  };
}

function kstMs(isoKst: string): number {
  return Date.parse(`${isoKst}+09:00`);
}

describe("경계 파서 (parseAlertHistory · parseAlertSettings)", () => {
  it("유효한 스크리너·입체 규칙 기록을 파싱하고 잘못된 항목과 중복 id를 제거한다", () => {
    const raw: unknown = [
      {
        id: "a-1",
        symbol: "005930",
        symbolName: "삼성전자",
        changeRate: 2.5,
        close: 74_000,
        triggeredAtMs: kstMs("2026-11-09T09:10:00"),
        read: false,
        quiet: false,
        source: { kind: "screener_entry", screenId: "s1", screenName: "급등주" },
        evidence: [],
      },
      {
        id: "a-1",
        symbol: "005930",
        symbolName: "중복항목",
        changeRate: 1.0,
        close: 74_000,
        triggeredAtMs: kstMs("2026-11-09T09:11:00"),
        read: true,
        quiet: false,
        source: { kind: "screener_entry", screenId: "s1", screenName: "급등주" },
        evidence: [],
      },
      {
        id: "a-2",
        symbol: "000660",
        symbolName: "SK하이닉스",
        changeRate: -1.4,
        close: null,
        triggeredAtMs: kstMs("2026-11-09T10:15:30"),
        read: true,
        quiet: true,
        source: { kind: "composite_rule", ruleId: "r1", ruleName: "수급 교차", paper: true },
        evidence: [
          { id: "e1", text: "고래 순매수 30억 초과", met: true, cost: "high" },
          { id: "e2", text: "프로그램 연속 순매수", met: true, cost: "medium" },
          { id: "e3", text: "호가 잔량비 1.8 이상", met: false, cost: "low" },
          { id: "bad", text: "잘못된 비용", met: true, cost: "invalid" },
        ],
      },
      { id: "", symbol: "005930", symbolName: "빈 아이디" },
      null,
      "corrupted",
    ];

    const parsed = parseAlertHistory(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.id).toBe("a-2");
    expect(parsed[0]?.evidence).toHaveLength(3);
    expect(parsed[1]?.id).toBe("a-1");
    expect(parsed[1]?.symbolName).toBe("삼성전자");
  });

  it("배열이 아닌 입력은 빈 목록으로 안전하게 복구한다", () => {
    expect(parseAlertHistory(null)).toEqual([]);
    expect(parseAlertHistory({})).toEqual([]);
    expect(parseAlertHistory("bad")).toEqual([]);
  });

  it("설정 파서가 조용한 시간과 비활성 조건식 목록을 정규화한다", () => {
    expect(parseAlertSettings(null)).toEqual(DEFAULT_PHONE_ALERTS_SETTINGS);
    expect(
      parseAlertSettings({
        quietHours: { enabled: true, startMinute: 23 * 60 + 30, endMinute: 7 * 60 + 15 },
        disabledScreenIds: ["s1", "s1", "", 123, " s2 "],
      }),
    ).toEqual({
      quietHours: { enabled: true, startMinute: 23 * 60 + 30, endMinute: 7 * 60 + 15 },
      disabledScreenIds: ["s1", "s2"],
    });
    expect(
      parseAlertSettings({
        quietHours: { enabled: "yes", startMinute: 9999, endMinute: -5 },
        disabledScreenIds: "not-array",
      }),
    ).toEqual({
      quietHours: DEFAULT_QUIET_HOURS,
      disabledScreenIds: [],
    });
  });

  it("시간 문자열과 분 변환이 경계를 지킨다", () => {
    expect(parseTimeInputToMinute("22:00")).toBe(22 * 60);
    expect(parseTimeInputToMinute("08:05")).toBe(8 * 60 + 5);
    expect(parseTimeInputToMinute("24:00")).toBeNull();
    expect(parseTimeInputToMinute("12:60")).toBeNull();
    expect(parseTimeInputToMinute("bad")).toBeNull();
    expect(formatMinuteToTimeInput(22 * 60)).toBe("22:00");
    expect(formatMinuteToTimeInput(8 * 60 + 5)).toBe("08:05");
  });
});

describe("조용한 시간과 KST 시각 계산", () => {
  it("자정을 넘기는 조용한 시간(22:00~08:00)을 KST 기준으로 판정한다", () => {
    const config = { enabled: true, startMinute: 22 * 60, endMinute: 8 * 60 };
    expect(isInQuietHours(kstMs("2026-11-09T21:59:00"), config)).toBe(false);
    expect(isInQuietHours(kstMs("2026-11-09T22:00:00"), config)).toBe(true);
    expect(isInQuietHours(kstMs("2026-11-10T00:00:00"), config)).toBe(true);
    expect(isInQuietHours(kstMs("2026-11-10T07:59:00"), config)).toBe(true);
    expect(isInQuietHours(kstMs("2026-11-10T08:00:00"), config)).toBe(false);
  });

  it("낮 시간 구간과 비활성·동일 시각 경계를 처리한다", () => {
    const lunch = { enabled: true, startMinute: 12 * 60, endMinute: 13 * 60 };
    expect(isInQuietHours(kstMs("2026-11-09T11:59:00"), lunch)).toBe(false);
    expect(isInQuietHours(kstMs("2026-11-09T12:00:00"), lunch)).toBe(true);
    expect(isInQuietHours(kstMs("2026-11-09T12:59:00"), lunch)).toBe(true);
    expect(isInQuietHours(kstMs("2026-11-09T13:00:00"), lunch)).toBe(false);

    expect(isInQuietHours(kstMs("2026-11-09T12:30:00"), { ...lunch, enabled: false })).toBe(false);
    expect(
      isInQuietHours(kstMs("2026-11-09T12:30:00"), {
        enabled: true,
        startMinute: 12 * 60,
        endMinute: 12 * 60,
      }),
    ).toBe(false);
  });

  it("UTC 자정 넘김에서도 KST 날짜와 HH:MM:SS를 정확히 포맷한다", () => {
    const utc15 = Date.parse("2026-11-09T15:05:09Z");
    expect(kstDateKey(utc15)).toBe("2026-11-10");
    expect(formatKstClock(utc15)).toBe("00:05:09");
  });
});

describe("이력 병합 · 상한 100 · 필터 · 읽지 않은 수", () => {
  it("중복 id를 막고 최신순 100건 상한을 유지한다", () => {
    const existing: AlertRecord[] = Array.from({ length: 95 }, (_, index) =>
      createScreenerEntryRecord({
        screenId: "s1",
        screenName: "조건",
        row: makeRow(`10${String(index).padStart(4, "0")}`, `종목${index}`),
        triggeredAtMs: kstMs("2026-11-09T09:00:00") + index * 1_000,
        quiet: false,
      }),
    );
    const duplicate = { ...existing[0]!, read: true };
    const incoming: AlertRecord[] = [
      duplicate,
      ...Array.from({ length: 10 }, (_, index) =>
        createScreenerEntryRecord({
          screenId: "s1",
          screenName: "조건",
          row: makeRow(`20${String(index).padStart(4, "0")}`, `신규${index}`),
          triggeredAtMs: kstMs("2026-11-09T10:00:00") + index * 1_000,
          quiet: false,
        }),
      ),
    ];

    const merged = mergeAlertHistory(existing, incoming);
    expect(merged).toHaveLength(MAX_ALERT_HISTORY);
    expect(merged[0]?.symbol).toBe("200009");
    expect(countUnreadAlerts(merged)).toBe(MAX_ALERT_HISTORY);
  });

  it("오늘/전체 필터가 KST 날짜 기준으로 가른다", () => {
    const yesterday = createScreenerEntryRecord({
      screenId: "s1",
      screenName: "조건",
      row: makeRow("005930", "삼성전자"),
      triggeredAtMs: kstMs("2026-11-08T15:20:00"),
      quiet: false,
    });
    const today = createScreenerEntryRecord({
      screenId: "s1",
      screenName: "조건",
      row: makeRow("000660", "SK하이닉스"),
      triggeredAtMs: kstMs("2026-11-09T09:05:00"),
      quiet: false,
    });
    const todayKey = kstDateKey(kstMs("2026-11-09T10:00:00"));
    expect(filterAlertRecords([today, yesterday], "today", todayKey).map((item) => item.symbol)).toEqual(["000660"]);
    expect(filterAlertRecords([today, yesterday], "all", todayKey).map((item) => item.symbol)).toEqual(["000660", "005930"]);
  });
});

describe("스크리너 실행 차분 (diffScreenerRuns)과 상태 판정", () => {
  it("첫 완료는 기준선만 잡고, 같은 key의 다음 완료에서 새로 들어온 종목만 반환한다", () => {
    const key = screenKey(SAMPLE_SCREEN);
    const firstResult = makeResult([makeRow("110030", "가상분할"), makeRow("110040", "가상정지")]);
    const secondResult = makeResult([
      makeRow("110030", "가상분할"),
      makeRow("110040", "가상정지"),
      makeRow("110050", "가상관리", 4.1),
    ]);

    const running: Readonly<Record<string, ScreenRun>> = {
      [SAMPLE_SCREEN.id]: { kind: "running", screen: SAMPLE_SCREEN, key, shown: null },
    };
    const firstDone: Readonly<Record<string, ScreenRun>> = {
      [SAMPLE_SCREEN.id]: { kind: "done", screen: SAMPLE_SCREEN, key, result: firstResult, storeVersion: 0 },
    };
    const sameRefDone: Readonly<Record<string, ScreenRun>> = {
      [SAMPLE_SCREEN.id]: { kind: "done", screen: SAMPLE_SCREEN, key, result: firstResult, storeVersion: 1 },
    };
    const secondDone: Readonly<Record<string, ScreenRun>> = {
      [SAMPLE_SCREEN.id]: { kind: "done", screen: SAMPLE_SCREEN, key, result: secondResult, storeVersion: 1 },
    };
    const changedKeyScreen: Screen = { ...SAMPLE_SCREEN, name: "다른 조건식", markets: ["kospi"] };
    const changedKeyDone: Readonly<Record<string, ScreenRun>> = {
      [SAMPLE_SCREEN.id]: {
        kind: "done",
        screen: changedKeyScreen,
        key: screenKey(changedKeyScreen),
        result: secondResult,
        storeVersion: 1,
      },
    };

    expect(diffScreenerRuns({}, firstDone)).toEqual([]);
    expect(diffScreenerRuns(running, firstDone)).toEqual([]);
    expect(diffScreenerRuns(firstDone, sameRefDone)).toEqual([]);
    expect(diffScreenerRuns(firstDone, changedKeyDone)).toEqual([]);

    const entered = diffScreenerRuns(firstDone, secondDone);
    expect(entered).toHaveLength(1);
    expect(entered[0]?.screenName).toBe("거래대금 돌파");
    expect(entered[0]?.enteredRows.map((row) => row.symbol)).toEqual(["110050"]);
  });

  it("방향 표기와 실시간 연결 여부를 판정한다", () => {
    expect(formatAlertRateParts(3.5)).toEqual({
      direction: "up",
      mark: "▲",
      magnitude: "3.50%",
      spoken: "+3.50%",
    });
    expect(formatAlertRateParts(-2.1)).toEqual({
      direction: "down",
      mark: "▼",
      magnitude: "2.10%",
      spoken: "−2.10%",
    });
    expect(formatAlertRateParts(0)).toEqual({
      direction: "flat",
      mark: "",
      magnitude: "0.00%",
      spoken: "0.00%",
    });
    expect(isRealtimeLive({ socket: "closed" })).toBe(false);
    expect(
      isRealtimeLive({
        socket: "open",
        status: { realtime: "reconnecting", since: 1, backfilling: false },
      }),
    ).toBe(false);
    expect(
      isRealtimeLive({
        socket: "open",
        status: { realtime: "live", since: 1, backfilling: false },
      }),
    ).toBe(true);
  });
});
