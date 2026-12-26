import { describe, expect, test } from "vitest";
import type { OpsUsageCeilings } from "../../api/generated/contract/OpsUsageCeilings";
import { parseAssistCalls, parseFeedLimits, parseMailLimit } from "./usageLimitsModel";

const CEILINGS: OpsUsageCeilings = { visitorSymbols: 100, visitorConnectionsPerAddress: 100, connectionsPerAccount: 50, assistDayCalls: 1_000, assistMonthCalls: 10_000, mailDaily: 10_000 };
const reading = <K extends string>(texts: Readonly<Record<K, string>>) => (key: K) => texts[key];
const feed = (visitorSymbols: string, visitorConnectionsPerAddress = "10", connectionsPerAccount = "5") =>
  parseFeedLimits(reading({ visitorSymbols, visitorConnectionsPerAddress, connectionsPerAccount }), CEILINGS);

describe("사용 한도 입력 해석", () => {
  test("범위의 양 끝을 받는다", () => {
    expect(feed("1", "100", "50")).toEqual({ kind: "ok", value: { visitorSymbols: 1, visitorConnectionsPerAddress: 100, connectionsPerAccount: 50 } });
    expect(parseAssistCalls(reading({ dayCalls: "1000", monthCalls: "10000" }), CEILINGS)).toEqual({ kind: "ok", value: { dayCalls: 1_000, monthCalls: 10_000 } });
    expect(parseMailLimit(reading({ dailyLimit: "1" }), CEILINGS)).toEqual({ kind: "ok", value: { dailyLimit: 1 } });
  });

  test.each(["", "0", "101", "1.5", "-1", "1e2"])("방문자 종목 한도 %j는 거절하고 범위를 알린다", (text) => {
    expect(feed(text)).toEqual({ kind: "invalid", message: "방문자 종목 한도: 1부터 100까지의 정수를 입력하세요" });
  });

  test("범위를 넘은 칸의 이름과 상한을 말한다", () => {
    expect(feed("2", "10", "51")).toEqual({ kind: "invalid", message: "계정당 실시간 연결: 1부터 50까지의 정수를 입력하세요" });
    expect(parseMailLimit(reading({ dailyLimit: "10001" }), CEILINGS)).toEqual({ kind: "invalid", message: "로그인 메일 하루 발송 수: 1부터 10,000까지의 정수를 입력하세요" });
  });

  test("하루 횟수가 한 달 횟수보다 크면 거절하고 같으면 받는다", () => {
    expect(parseAssistCalls(reading({ dayCalls: "101", monthCalls: "100" }), CEILINGS)).toEqual({ kind: "invalid", message: "하루 횟수는 한 달 횟수보다 클 수 없습니다" });
    expect(parseAssistCalls(reading({ dayCalls: "100", monthCalls: "100" }), CEILINGS).kind).toBe("ok");
  });
});
