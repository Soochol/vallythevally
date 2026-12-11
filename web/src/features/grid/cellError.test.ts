import { expect, test } from "vitest";
import { ApiRequestError } from "../../api/http";
import { autoReloadDelayMs, cellErrorView, keptBarsView, olderErrorView, retryWaitMs } from "./cellError";
import { UPSTREAM_MAINTENANCE } from "../../api/outage/upstreamOutage";

const maintenance = (retryAt: number | null) => new ApiRequestError("kiwoom_unavailable", "서버 문장", { reason: UPSTREAM_MAINTENANCE, retryAt });
const NOW = 1_000_000;

test("unknown_symbol은 정해진 문장과 종목 검색 버튼", () => {
  expect(cellErrorView(new ApiRequestError("unknown_symbol", "서버 문장"), "005930")).toEqual({
    title: "종목 005930을 찾을 수 없습니다",
    detail: "상장 폐지되었거나 코드가 바뀌었을 수 있습니다.",
    actions: ["search"],
  });
});

test("그 밖의 조회 실패는 서버 문장 대신 중립 문구와 다시 시도 버튼", () => {
  expect(cellErrorView(new ApiRequestError("kiwoom_unavailable", "키움 조회가 응답하지 않습니다."), "005930")).toEqual({
    title: "차트를 불러오지 못했습니다",
    detail: "잠시 뒤 다시 시도하세요",
    actions: ["retry"],
  });
});

test("서버에 닿지 못해도 다시 시도할 수 있다", () => {
  expect(cellErrorView(new ApiRequestError("network", "서버에 연결하지 못했습니다"), "005930").actions).toEqual(["retry"]);
});

test("사람이 고쳐야 하는 실패는 다시 시도 대신 시스템 설정 열기 버튼을 준다", () => {
  const stopped = new ApiRequestError("kiwoom_auth_failed", "키움 인증 실패", { reason: "auth_blocked", manualActionRequired: true });
  expect(cellErrorView(stopped, "005930")).toEqual({ title: "조회가 멈췄습니다", detail: "등록되지 않은 위치에서 접속해 막혔습니다. 시스템 설정에서 접속 IP를 확인하세요", actions: ["systemSettings"] });
  const path = new ApiRequestError("internal", "응답 형식이 다릅니다", { reason: "protocol", manualActionRequired: true });
  expect(cellErrorView(path, "005930").actions).toEqual(["systemSettings"]);
});

test("과거 페이지 실패는 서버 문장을 붙이지 않고 원인별 중립 문구를 쓰며, 사람이 고쳐야 할 때만 다시 시도를 두지 않는다", () => {
  expect(olderErrorView(new ApiRequestError("kiwoom_unavailable", "키움 조회에 실패했습니다. 잠시 뒤 다시 시도하세요"), "005930", NOW)).toEqual({
    text: "과거 봉을 받지 못했습니다. 잠시 뒤 다시 시도하세요",
    retry: true,
  });
  expect(olderErrorView(maintenance(NOW + 45), "005930", NOW)).toEqual({ text: "과거 봉을 받지 못했습니다. 45초 뒤 다시 시도하세요", retry: true });
  expect(olderErrorView(new ApiRequestError("network", "서버에 연결하지 못했습니다"), "005930", NOW).text).toBe("과거 봉을 받지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요");
  expect(olderErrorView(new ApiRequestError("kiwoom_auth_failed", "키움 인증에 실패했습니다. 운영자가 설정을 확인해야 합니다", { manualActionRequired: true }), "005930", NOW)).toEqual({
    text: "과거 봉을 받지 못했습니다. 조회가 멈췄습니다",
    retry: false,
  });
});

test("서버가 점검 문구를 실어 보낸 과거 봉 실패도 칸에는 증권사 이름·TR 번호·점검 표현이 나오지 않는다", () => {
  const serverText = "키움이 점검 중이거나 응답하지 못하는 것으로 보입니다(ka10080 HTTP 503)";
  const errors = [
    new ApiRequestError("kiwoom_unavailable", serverText, { reason: UPSTREAM_MAINTENANCE, retryAt: NOW + 30 }),
    new ApiRequestError("kiwoom_unavailable", serverText, { reason: "rate_limited" }),
    new ApiRequestError("kiwoom_unavailable", serverText, { reason: "kiwoom_timeout" }),
    new ApiRequestError("kiwoom_unavailable", serverText),
    new ApiRequestError("network", serverText),
    new ApiRequestError("kiwoom_auth_failed", serverText, { manualActionRequired: true }),
    ...(["auth_blocked", "auth_indeterminate", "token_invalid", "token_file", "issue_interval", "not_configured", "protocol"] as const).map((reason) => new ApiRequestError("kiwoom_auth_failed", `${serverText} [8050]`, { reason, manualActionRequired: true })),
  ];
  for (const error of errors) {
    const view = cellErrorView(error, "005930", NOW);
    for (const text of [olderErrorView(error, "005930", NOW).text, view.title, view.detail ?? "", keptBarsView(error, "005930", NOW).text]) expect(text).not.toMatch(/키움|한투|ka\d{5}|\[\d+\]|HTTP|점검|장애/);
  }
});

test("점검 응답은 점검 문구와 기다릴 시간을 보이고 다시 시도 버튼을 둔다", () => {
  expect(cellErrorView(maintenance(NOW + 45), "005930", NOW)).toEqual({ title: "시세를 잠시 받지 못하고 있습니다", detail: "45초 뒤 다시 시도하세요", actions: ["retry"] });
});

test("공용 조회 한도는 몰렸다는 문구로, 서버에 닿지 못한 실패는 연결 문구로 보인다", () => {
  const limited = new ApiRequestError("kiwoom_unavailable", "서버 문장", { reason: "rate_limited", retryAt: NOW + 3 });
  expect(cellErrorView(limited, "005930", NOW)).toEqual({ title: "공용 조회가 몰렸습니다", detail: "3초 뒤 다시 시도하세요", actions: ["retry"] });
  expect(cellErrorView(new ApiRequestError("network", "서버에 연결하지 못했습니다"), "005930", NOW).title).toBe("서버에 연결하지 못했습니다");
});

test("봉을 유지한 칸의 줄은 점검 원인과 다시 시도를 준다", () => {
  expect(keptBarsView(maintenance(null), "005930", NOW)).toEqual({ text: "새 봉을 잠시 받지 못해 보던 봉을 보여 드립니다. 실시간이 아닙니다.", retry: true });
  const stopped = new ApiRequestError("kiwoom_auth_failed", "키움 인증 실패", { reason: "auth_blocked", manualActionRequired: true });
  expect(keptBarsView(stopped, "005930", NOW).retry).toBe(false);
});

const accountLimited = (retryAt: number | null = NOW + 1) => new ApiRequestError("kiwoom_unavailable", "서버 문장", { reason: "account_read_limit", retryAt });

test("계정 한도는 공용 혼잡이 아니라 중립 문구로 곧 다시 불러온다고 말하고, 기다릴 초는 적지 않는다", () => {
  const view = cellErrorView(accountLimited(NOW + 2), "005930", NOW);
  expect(view).toEqual({ title: "요청이 잠시 많아 곧 다시 불러옵니다", detail: "바로 받으려면 다시 시도하세요", actions: ["retry"] });
  expect(view.title).not.toContain("공용");
  expect(cellErrorView(accountLimited(NOW + 2), "005930", NOW + 30)).toEqual(view);
});

test("자동으로 다시 불러오지 않을 때의 계정 한도 문구는 곧 불러온다고 약속하지 않는다", () => {
  expect(cellErrorView(accountLimited(), "005930", NOW, false)).toEqual({ title: "요청이 잠시 많아 불러오지 못했습니다", detail: "잠시 뒤 다시 시도하세요", actions: ["retry"] });
  expect(keptBarsView(accountLimited(), "005930", NOW, true).text).toContain("곧 다시 불러옵니다");
  expect(keptBarsView(accountLimited(), "005930", NOW, false).text).not.toContain("곧 다시 불러옵니다");
});

test("공용 혼잡 문구는 공용 조회 한도(rate_limited)에만 남는다", () => {
  const crowded = new ApiRequestError("kiwoom_unavailable", "서버 문장", { reason: "rate_limited", retryAt: NOW + 1 });
  expect(cellErrorView(crowded, "005930", NOW).title).toBe("공용 조회가 몰렸습니다");
  expect(cellErrorView(accountLimited(), "005930", NOW).title).not.toBe("공용 조회가 몰렸습니다");
});

test("자동 재적재 시각은 retryAt까지 남은 시간에 지터를 더하고, 그 밖의 실패에는 없다", () => {
  const nowMs = NOW * 1000;
  expect(autoReloadDelayMs(accountLimited(NOW + 2), nowMs, () => 0)).toBe(2000);
  expect(autoReloadDelayMs(accountLimited(NOW + 2), nowMs, () => 0.5)).toBe(2500);
  expect(autoReloadDelayMs(accountLimited(NOW - 3), nowMs, () => 0)).toBe(0);
  expect(autoReloadDelayMs(new ApiRequestError("kiwoom_unavailable", "x", { reason: "rate_limited", retryAt: NOW + 1 }), nowMs, () => 0)).toBe(1000);
  expect(autoReloadDelayMs(accountLimited(null), nowMs)).toBeNull();
  expect(autoReloadDelayMs(accountLimited(NOW + 61), nowMs)).toBeNull();
  expect(autoReloadDelayMs(maintenance(NOW + 1), nowMs)).toBeNull();
  expect(autoReloadDelayMs(new ApiRequestError("kiwoom_unavailable", "x", { reason: "account_read_limit", retryAt: NOW + 1, manualActionRequired: true }), nowMs)).toBeNull();
  expect(autoReloadDelayMs(new ApiRequestError("network", "x", { reason: "account_read_limit", retryAt: NOW + 1 }), nowMs)).toBeNull();
});

test("retryAt이 있는 실패는 문구를 새로 그릴 시각을 준다", () => {
  expect(retryWaitMs(maintenance(NOW + 5), NOW * 1000)).toBe(5000);
  expect(retryWaitMs(maintenance(null), NOW * 1000)).toBeNull();
});
