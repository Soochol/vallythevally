import { describe, expect, test } from "vitest";
import { feedRejectionText } from "../../features/market-window/feedStatus";
import { savedBadgeText, savedDetailLines } from "../savedSource";
import { jumpNotice, periodKeepNotice } from "../../chart/barJump";
import type { ApiErrorReason } from "../generated/ApiErrorReason";
import type { KiwoomLinkStatus } from "../generated/KiwoomLinkStatus";
import { connectionView } from "../../features/status/connectionView";
import { beforeConnect, NOT_CONNECTED_FALLBACK } from "../../features/status/beforeConnect";
import { EDGE_LABEL } from "../../features/grid/savedMode";
import { causeText, failureCause, isUpstreamMaintenance, isUpstreamPath, keptBarsLine, outageBannerDetail, outageBannerText, realtimeFlowing, UPSTREAM_MAINTENANCE, waitPhrase } from "./upstreamOutage";

const failure = (code: string, reason: ApiErrorReason | null, retryAt: number | null = null) => ({ code, reason, retryAt });
const NOW = 1_000_000;

describe("실패 원인", () => {
  test("사유와 코드로 원인을 가른다", () => {
    expect(failureCause(failure("kiwoom_unavailable", UPSTREAM_MAINTENANCE))).toBe("upstream");
    expect(failureCause(failure("kiwoom_unavailable", "rate_limited"))).toBe("crowded");
    expect(failureCause(failure("kiwoom_unavailable", "account_read_limit"))).toBe("account");
    expect(failureCause(failure("network", null))).toBe("network");
    expect(failureCause(failure("kiwoom_unavailable", "kiwoom_error"))).toBe("other");
    expect(failureCause(failure("kiwoom_unavailable", null))).toBe("other");
  });

  test("점검 사유만 점검으로 센다", () => {
    expect(isUpstreamMaintenance({ reason: UPSTREAM_MAINTENANCE })).toBe(true);
    expect(isUpstreamMaintenance({ reason: "rate_limited" })).toBe(false);
    expect(isUpstreamMaintenance({ reason: null })).toBe(false);
  });

  test("기다릴 시간은 초와 분으로 말한다", () => {
    expect(waitPhrase(null, NOW)).toBeNull();
    expect(waitPhrase(NOW - 5, NOW)).toBe("곧");
    expect(waitPhrase(NOW + 12, NOW)).toBe("12초 뒤");
    expect(waitPhrase(NOW + 59, NOW)).toBe("59초 뒤");
    expect(waitPhrase(NOW + 61, NOW)).toBe("2분 뒤");
  });
});

describe("원인별 문구", () => {
  test("시세 중단은 시각이 있으면 기다릴 시간을, 없으면 잠시 뒤를 안내한다", () => {
    expect(causeText(failure("kiwoom_unavailable", UPSTREAM_MAINTENANCE, NOW + 30), NOW)).toEqual({ title: "시세를 잠시 받지 못하고 있습니다", detail: "30초 뒤 다시 시도하세요" });
    expect(causeText(failure("kiwoom_unavailable", UPSTREAM_MAINTENANCE), NOW)).toEqual({ title: "시세를 잠시 받지 못하고 있습니다", detail: "잠시 뒤 다시 시도하세요" });
  });

  test("공용 조회 한도와 서버 연결 실패는 서로 다른 말로 한다", () => {
    expect(causeText(failure("kiwoom_unavailable", "rate_limited", NOW + 4), NOW)).toEqual({ title: "공용 조회가 몰렸습니다", detail: "4초 뒤 다시 시도하세요" });
    expect(causeText(failure("network", null), NOW)?.title).toBe("서버에 연결하지 못했습니다");
  });

  test("계정 한도는 모든 창에서 같은 중립 문구이고 남은 초를 적지 않는다", () => {
    const expected = { title: "요청이 잠시 많아 곧 다시 불러옵니다", detail: "바로 받으려면 다시 시도하세요" };
    expect(causeText(failure("kiwoom_unavailable", "account_read_limit", NOW + 4), NOW)).toEqual(expected);
    expect(causeText(failure("internal", "account_read_limit"), NOW)).toEqual(expected);
    expect(causeText(failure("kiwoom_unavailable", "account_read_limit", NOW + 4), NOW, false)).toEqual({ title: "요청이 잠시 많아 불러오지 못했습니다", detail: "잠시 뒤 다시 시도하세요" });
  });

  test("알 수 없는 원인은 서버 문장에 맡긴다", () => {
    expect(causeText(failure("kiwoom_unavailable", "kiwoom_error"), NOW)).toBeNull();
  });

  test("봉을 유지하는 줄은 원인과 함께 실시간이 아님을 밝힌다", () => {
    expect(keptBarsLine(failure("kiwoom_unavailable", UPSTREAM_MAINTENANCE, NOW + 20), NOW)).toBe("새 봉을 잠시 받지 못해 보던 봉을 보여 드립니다. 실시간이 아닙니다. 20초 뒤 다시 시도하세요.");
    expect(keptBarsLine(failure("network", null), NOW)).toContain("서버에 연결하지 못해");
    expect(keptBarsLine(failure("kiwoom_unavailable", "kiwoom_error"), NOW)).toContain("실시간이 아닙니다");
  });
});

describe("전역 배너", () => {
  test("점검이 시작된 시각과 쉬는 기능을 알린다", () => {
    const since = Date.parse("2026-12-05T08:41:00+09:00") / 1000;
    expect(outageBannerText({ since, saved: false }, false)).toBe("실시간 시세가 잠시 멈췄습니다(08:41부터). 새 시세를 받지 못합니다. 실시간 호가·주문은 잠시 쉽니다");
    expect(outageBannerText({ since, saved: true }, false)).toBe("실시간 시세가 잠시 멈췄습니다(08:41부터). 저장된 자료로 보여 드립니다. 실시간 호가·주문은 잠시 쉽니다");
  });

  test("다음 확인 시각이 있으면 자세히에 적는다", () => {
    expect(outageBannerDetail({ retryAt: NOW + 120 }, NOW, false)).toContain("다음 확인은 2분 뒤입니다.");
    expect(outageBannerDetail({ retryAt: null }, NOW, false)).not.toContain("다음 확인");
  });
});

describe("조회만 막히고 실시간은 살아 있을 때", () => {
  const since = Date.parse("2026-12-08T09:37:00+09:00") / 1000;
  const live = (realtime: "notConnected" | "reconnecting" | "halted" | "live") => ({ socket: "open", status: { realtime, since, backfilling: false } }) as const;
  const link = (state: KiwoomLinkStatus["state"]) => ({ state }) as KiwoomLinkStatus;

  test("서버와 열린 실시간이 live일 때만 흐른다고 본다", () => {
    expect(realtimeFlowing(live("live"), null, false)).toBe(true);
    expect(realtimeFlowing(live("live"), link("connected"), false)).toBe(true);
    for (const realtime of ["notConnected", "reconnecting", "halted"] as const) expect(realtimeFlowing(live(realtime), null, false), realtime).toBe(false);
    expect(realtimeFlowing({ socket: "closed" }, null, false)).toBe(false);
    expect(realtimeFlowing(live("live"), link("failed"), false)).toBe(false);
    expect(realtimeFlowing(live("live"), null, true), "공개 모드의 live는 소켓 없이 만든 값이다").toBe(false);
  });

  test("시세가 멈췄다거나 주문이 쉰다고 하지 않고 조회가 늦다고 알린다", () => {
    const text = outageBannerText({ since, saved: false }, true);
    expect(text).toBe("일부 조회가 잠시 늦습니다(09:37부터). 실시간 시세는 계속 들어옵니다. 주문·계좌 요청이 안 되면 잠시 뒤 다시 시도하세요");
    expect(outageBannerText({ since, saved: true }, true)).toContain("일부 차트는 저장된 자료입니다.");
    for (const saved of [false, true]) expect(outageBannerText({ since, saved }, true)).not.toMatch(/멈췄|쉽니다/);
    expect(outageBannerDetail({ retryAt: NOW + 30 }, NOW, true)).toContain("다음 확인은 30초 뒤입니다.");
    expect(outageBannerDetail({ retryAt: null }, NOW, true)).not.toContain("새 시세를 받지 못하는");
  });
});

describe("사용자에게 보이는 장애 문구", () => {
  const FORBIDDEN = /키움|한투|증권사|점검|장애/;
  const errors = [
    failure("kiwoom_unavailable", UPSTREAM_MAINTENANCE, NOW + 30),
    failure("kiwoom_unavailable", UPSTREAM_MAINTENANCE),
    failure("kiwoom_unavailable", "rate_limited", NOW + 4),
    failure("kiwoom_unavailable", "account_read_limit", NOW + 1),
    failure("network", null),
    failure("kiwoom_unavailable", "kiwoom_error"),
  ];

  test("증권사 이름과 점검·장애 표현이 나오지 않고 실시간이 아님은 계속 알린다", () => {
    const outage = { since: NOW, retryAt: NOW + 45 };
    const source = { origin: "saved", saved: { closedThrough: "2026-12-04", asOf: NOW, coverageFrom: NOW, venueBasis: "krx" }, nextCheckAt: NOW + 30 } as const;
    const texts = [
      ...errors.flatMap((error) => {
        const cause = causeText(error, NOW);
        return [cause?.title ?? "", cause?.detail ?? "", keptBarsLine(error, NOW)];
      }),
      ...[false, true].flatMap((flowing) => [
        outageBannerText({ since: NOW, saved: false }, flowing),
        outageBannerText({ since: NOW, saved: true }, flowing),
        outageBannerDetail(outage, NOW, flowing),
        outageBannerDetail({ retryAt: null }, NOW, flowing),
      ]),
      savedBadgeText(source.saved),
      ...savedDetailLines(source, NOW),
      ...savedDetailLines({ origin: "saved", saved: null, nextCheckAt: null }, NOW),
      EDGE_LABEL,
    ];
    for (const text of texts) expect(text).not.toMatch(FORBIDDEN);
    for (const text of texts) expect(text).not.toContain("다시 시도합니다");
    for (const error of errors) expect(keptBarsLine(error, NOW)).toContain("실시간이 아닙니다");
    expect(outageBannerText({ since: NOW, saved: true }, false)).toContain("실시간 호가·주문은 잠시 쉽니다");
  });
});

describe("연결 상태·끊김 문구", () => {
  const FORBIDDEN = /키움|한투|점검|장애/;
  const baseLink: KiwoomLinkStatus = {
    environment: "real", keySource: "file", appKeyTail: "1234", registeredIp: null, credentialId: null, state: "disconnected", problem: null, message: "",
    retryAt: null, needsAcknowledgement: false, step: null, tokenExpiresAt: null, realtimeRegistered: null, symbolCount: null, atStart: null,
  };
  const open = (realtime: "notConnected" | "reconnecting" | "halted" | "live") => ({ socket: "open", status: { realtime, since: NOW, backfilling: false } }) as never;

  test("연결 전·연결 중·끊김·인증 실패 문장에 증권사 이름과 점검·장애가 나오지 않는다", () => {
    const links: Partial<KiwoomLinkStatus>[] = [
      { state: "disconnected" },
      { state: "disconnected", atStart: "connects" },
      { state: "connecting" },
      { state: "connecting", step: "token" },
      { state: "connecting", step: "issueInterval", retryAt: NOW + 30 },
      { state: "failed", problem: "authBlocked8050" },
      { state: "failed", problem: "keyNeedsCheck" },
      { state: "failed", problem: "tokenFileUnusable" },
      { state: "failed", problem: "keyFileUnusable" },
      { state: "failed", problem: "issueIntervalWait" },
      { state: "failed", problem: "authUncertain" },
      { state: "failed", problem: "network" },
      { state: "failed", problem: "pathStopped" },
    ];
    const texts: string[] = [];
    for (const patch of links) {
      const link = { ...baseLink, ...patch };
      texts.push(connectionView(open("live"), NOW, link).text);
      const guide = beforeConnect(link);
      if (guide) texts.push(guide.title, guide.note ?? "");
    }
    for (const realtime of ["notConnected", "reconnecting", "halted"] as const) texts.push(connectionView(open(realtime), NOW).text);
    texts.push(NOT_CONNECTED_FALLBACK.title, feedRejectionText("kiwoom_unavailable"), jumpNotice([{ period: "1m", outcome: "empty" }], "2026-01-05") ?? "", periodKeepNotice("empty", "2024-11-29", "5m") ?? "");
    for (const text of texts) expect(text).not.toMatch(FORBIDDEN);
  });
});

describe("시세 중단을 푸는 경로", () => {
  test("증권사에 닿는 경로의 성공만 센다", () => {
    for (const path of ["/api/quotes?symbols=005930", "/api/bars", "/api/trading/open-orders", "/api/trading/balance", "/api/trading/orderable", "/api/trading/executions?account=a"]) {
      expect(isUpstreamPath(path), path).toBe(true);
    }
  });

  test("주문을 보내는 쓰기는 같은 경로여도 센다", () => {
    for (const path of ["/api/trading/commands/place", "/api/trading/commands/cancel"]) {
      expect(isUpstreamPath(path, "POST"), path).toBe(true);
    }
  });

  test("로컬 저널과 저장 자료만 읽는 주문 경로는 세지 않는다", () => {
    for (const path of ["/api/trading/commands", "/api/trading/commands/7", "/api/trading/auto-orders", "/api/trading/executions/history", "/api/trading/executions/forensics", "/api/trading/executions/context"]) {
      expect(isUpstreamPath(path), path).toBe(false);
    }
  });
});
