import { describe, expect, test } from "vitest";
import { HEALTHY_STATUS, OPS_SETTINGS } from "../../test/opsSample";
import { editedLimits, limitBlocked, limitChange, limitView, type LimitDrafts, type LimitId } from "./limits";

const silentHub = { ...HEALTHY_STATUS, connections: { state: "unknown" }, visitors: { state: "unknown" } } as const;
const unset = { ...OPS_SETTINGS, feedLimits: null };

const sent = (id: LimitId, drafts: LimitDrafts, settings = OPS_SETTINGS, status = HEALTHY_STATUS) => limitChange(id, drafts, settings, status);

describe("상한의 지금 값과 쓰는 양", () => {
  test("저장한 값이 없으면 허브가 알려 준 상한을 쓴다", () => {
    expect(limitView("conn", OPS_SETTINGS, HEALTHY_STATUS)).toMatchObject({ value: 300, use: 18, hot: false });
    expect(limitView("conn", { ...OPS_SETTINGS, realtimeLimits: { maxConnections: 20, maxVisitorConnections: 5 } }, HEALTHY_STATUS)).toMatchObject({ value: 20, ratio: 0.9, hot: true });
  });

  test.each([
    [39, false],
    [40, true],
  ])("계정 %i / 50의 주의 표시는 %s", (count, hot) => {
    expect(limitView("acc", OPS_SETTINGS, { ...HEALTHY_STATUS, accounts: { count: { state: "known", value: count }, limit: 50 } }).hot).toBe(hot);
  });

  test("상한이 0이면 가득 찬 것이고 모르는 값은 비율이 없다", () => {
    expect(limitView("acc", { ...OPS_SETTINGS, signup: { gate: "open", maxAccounts: 0 } }, HEALTHY_STATUS)).toMatchObject({ value: 0, ratio: 1, hot: true });
    expect(limitView("conn", OPS_SETTINGS, silentHub)).toEqual({ value: null, use: null, ratio: null, hot: false });
    expect(limitView("sym", OPS_SETTINGS, null)).toMatchObject({ value: 20, use: undefined, ratio: null });
  });
});

describe("상한 저장 값", () => {
  test("함께 보내는 값은 지금 값으로 채운다", () => {
    expect(sent("conn", { conn: "400" })).toEqual({ kind: "ok", value: { kind: "realtime_limits", limits: { maxConnections: 400, maxVisitorConnections: 200 } } });
    expect(sent("addr", { addr: "7" })).toEqual({ kind: "ok", value: { kind: "feed_limits", limits: { visitorSymbols: 20, visitorConnectionsPerAddress: 7, connectionsPerAccount: 6 } } });
    expect(sent("mon", { mon: "500" })).toEqual({ kind: "ok", value: { kind: "assist_calls", calls: { dayCalls: 20, monthCalls: 500 } } });
    expect(sent("acc", { acc: "0" })).toEqual({ kind: "ok", value: { kind: "max_accounts", maxAccounts: 0 } });
    expect(sent("mail", { mail: "10000" })).toEqual({ kind: "ok", value: { kind: "mail_limit", limit: { dailyLimit: 10_000 } } });
    expect(sent("cost", { cost: "2.5" })).toEqual({ kind: "ok", value: { kind: "assist_budget", dailyBudgetMicros: 2_500_000 } });
  });

  test("짝의 지금 값을 모르면 그 칸도 함께 입력받는다", () => {
    expect(editedLimits("conn", OPS_SETTINGS, silentHub)).toEqual(["conn", "vis"]);
    expect(editedLimits("conn", OPS_SETTINGS, HEALTHY_STATUS)).toEqual(["conn"]);
    expect(editedLimits("addr", unset, HEALTHY_STATUS)).toEqual(["sym", "addr", "per"]);
    expect(sent("conn", { conn: "10" }, OPS_SETTINGS, silentHub)).toEqual({ kind: "invalid", message: "방문자 연결: 1부터 999까지 입력하세요" });
    expect(sent("conn", { conn: "10", vis: "3" }, OPS_SETTINGS, silentHub)).toEqual({ kind: "ok", value: { kind: "realtime_limits", limits: { maxConnections: 10, maxVisitorConnections: 3 } } });
  });

  test.each<[LimitId, string, string]>([
    ["conn", "200", "방문자 연결 상한 200보다 커야 합니다"],
    ["conn", "1001", "1부터 1,000까지 입력하세요"],
    ["vis", "300", "실시간 연결 상한 300보다 작아야 합니다"],
    ["vis", "0", "1부터 999까지 입력하세요"],
    ["sym", "101", "1부터 100까지 입력하세요"],
    ["sym", "1e2", "1부터 100까지 입력하세요"],
    ["per", "51", "1부터 50까지 입력하세요"],
    ["acc", "-1", "0부터 4,294,967,295까지 입력하세요"],
    ["acc", "4294967296", "0부터 4,294,967,295까지 입력하세요"],
    ["acc", "1.5", "0부터 4,294,967,295까지 입력하세요"],
    ["day", "201", "한 달 횟수보다 클 수 없습니다"],
    ["mon", "19", "하루 횟수보다 작을 수 없습니다"],
    ["mail", "", "1부터 10,000까지 입력하세요"],
    ["cost", "0", "0보다 크고 100까지 입력하세요"],
    ["cost", "101", "0보다 크고 100까지 입력하세요"],
    ["cost", "1.0000001", "0보다 크고 100까지 입력하세요"],
  ])("%s 상한 %j는 보내지 않는다", (id, text, message) => {
    expect(sent(id, { [id]: text })).toEqual({ kind: "invalid", message });
  });

  test("공급자 키나 메일 서버가 없으면 그 상한은 바꿀 수 없다", () => {
    const bare = { ...OPS_SETTINGS, assist: { ...OPS_SETTINGS.assist, keyConfigured: false }, mail: { serverConfigured: false, dailyLimit: 300 } };
    expect(limitBlocked("day", bare)).toBe("AI 공급자 키가 없어 바꿀 수 없습니다");
    expect(limitBlocked("mon", bare)).toBe("AI 공급자 키가 없어 바꿀 수 없습니다");
    expect(limitBlocked("mail", bare)).toBe("메일 서버가 없어 바꿀 수 없습니다");
    expect(limitBlocked("cost", bare)).toBeNull();
    expect(limitBlocked("day", OPS_SETTINGS)).toBeNull();
  });
});
