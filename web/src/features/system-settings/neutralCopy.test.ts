import { expect, test } from "vitest";
import { marketLinkOf } from "../../stores/kiwoomLink";
import { FEED_CHOICE_TOOLTIP, FEED_UNAVAILABLE_TEXT, SCREENER_REFRESH_TOOLTIP } from "../status/marketFeed";
import { brokerOrder, brokerTagAmong, neutralBrokerName } from "../../lib/brokers";
import { targetText } from "./targetText";

const FORBIDDEN = /키움|한투|한국투자|kiwoom|koreainvestment|점검|장애/i;

test("접속 대상은 증권사 이름과 주소 없이 말하고 로컬 시험 서버만 주소를 보인다", () => {
  expect(targetText({ kind: "kiwoom", host: "api.kiwoom.com" }, false)).toBe("증권사 서버 (고정)");
  expect(targetText({ kind: "kiwoom", host: "mockapi.kiwoom.com" }, true)).toBe("증권사 모의투자 서버 (고정)");
  expect(targetText({ kind: "local", host: "127.0.0.1:9" } as never, false)).toBe("로컬 시험 서버 · 127.0.0.1:9 (고정)");
  expect(targetText(undefined, false)).toBe("—");
});

test("증권사는 번호로만 부르고 하나뿐이면 붙이지 않는다", () => {
  expect(brokerOrder().map(neutralBrokerName)).toEqual(["증권사 1", "증권사 2", "증권사 3"]);
  expect(brokerTagAmong("kis", [{ broker: "kis" }, { broker: "kis" }])).toBeNull();
  expect(brokerTagAmong("kis", [{ broker: "kiwoom" }, { broker: "kis" }])).toBe("증권사 2");
});

test("시세 공급 안내와 시세 키 없음 문구에 증권사 이름이 없다", () => {
  const noKey = marketLinkOf(null, { broker: "kis", state: "noKey", problem: null, retryAt: null, step: null } as never);
  expect(noKey?.message).toBe("시세 키가 없습니다");
  for (const text of [noKey!.message, FEED_CHOICE_TOOLTIP, FEED_UNAVAILABLE_TEXT, SCREENER_REFRESH_TOOLTIP]) expect(text).not.toMatch(FORBIDDEN);
});
