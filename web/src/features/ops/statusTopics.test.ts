import { expect, test } from "vitest";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import { HEALTHY_STATUS, OPS_NOW, OPS_SETTINGS } from "../../test/opsSample";
import { statusTopics } from "./statusTopics";
import { attentionCount } from "./topics";

const attentions = (status: OpsStatus, settings = OPS_SETTINGS) =>
  Object.fromEntries(statusTopics(status, settings).flatMap((topic) => (topic.attention === null ? [] : [[topic.id, topic.attention]])));

test("모두 기준 안이면 확인할 것이 없다", () => {
  expect(attentionCount(statusTopics(HEALTHY_STATUS, OPS_SETTINGS))).toBe(0);
});

test("원천 장애와 늦은 자료, 허브 문제를 항목마다 이유로 적는다", () => {
  const hub = HEALTHY_STATUS.hub.state === "known" ? HEALTHY_STATUS.hub.value : null;
  const status: OpsStatus = {
    ...HEALTHY_STATUS,
    upstream: { state: "known", value: { phase: "outage", observedAt: OPS_NOW - 15 } },
    sharedData: { state: "known", value: [{ kind: "rankings", asOf: OPS_NOW - 120, tradingSecsSince: null }, { kind: "live_price", asOf: OPS_NOW - 300, tradingSecsSince: 300 }] },
    hub: { state: "known", value: { ...hub!, framesDropped: 2, tap: { planLoaded: false, collectedSymbols: 10, interruptedStreams: 1 } } },
  };
  expect(attentions(status)).toEqual({ fresh: "시세 원천 받지 못함, 2개 늦음", hub: "스트림 1개 끊김, 건너뛴 프레임 2, 수신 계획 미적재" });
  expect(statusTopics(status, OPS_SETTINGS)[0]).toMatchObject({ detail: "순위, 실시간 가격" });
});

test("상한의 80%부터 그 항목에 쓰는 양을 적는다", () => {
  const status: OpsStatus = {
    ...HEALTHY_STATUS,
    accounts: { count: { state: "known", value: 42 }, limit: 50 },
    connections: { state: "known", value: { connections: 240, limit: 300, rejected: 4 } },
    visitors: { state: "known", value: { connections: 170, limit: 200, rejected: 1 } },
    assist: { ...HEALTHY_STATUS.assist, today: { state: "known", value: { calls: 3, costMicros: 8_000_000, heldMicros: 0 } } },
  };
  expect(attentions(status)).toEqual({ conn: "실시간 240 / 300, 방문자 170 / 200", acc: "계정 42 / 50", ai: "AI 비용 $8.0000 / $10.00" });
});

test("방문자 거절이 이미 든 실시간 연결 거절에 방문자 거절을 다시 더하지 않는다", () => {
  const status: OpsStatus = {
    ...HEALTHY_STATUS,
    connections: { state: "known", value: { connections: 41, limit: 300, rejected: 5 } },
    visitors: { state: "known", value: { connections: 12, limit: 200, rejected: 2 } },
  };
  expect(statusTopics(status, OPS_SETTINGS).find((topic) => topic.id === "conn")?.aside).toBe("거절 5건");
});

test("쉬는 실시간 가격과 누적 거절은 확인할 것이 아니다", () => {
  const status: OpsStatus = {
    ...HEALTHY_STATUS,
    sharedData: { state: "known", value: [{ kind: "live_price", asOf: OPS_NOW - 10_800, tradingSecsSince: 30 }] },
    reads: { ...HEALTHY_STATUS.reads, rejections: [{ class: "source", count: 84 }] },
  };
  expect(attentions(status)).toEqual({});
  expect(statusTopics(status, OPS_SETTINGS).find((topic) => topic.id === "read")?.state).toBe("거절 84건");
});

test("받지 못해도 여덟 항목이 남고 모르는 값은 알 수 없음이다", () => {
  const topics = statusTopics(null, null);
  expect(topics.map((topic) => topic.title)).toEqual(["자료 시각", "접속과 거절", "공개와 가입", "실시간 허브", "읽기", "AI 보조", "종목 이야기", "로그인 메일"]);
  expect(topics.map((topic) => topic.state)).toEqual(["알 수 없음", "알 수 없음", "계정 알 수 없음", "알 수 없음", "알 수 없음", "알 수 없음", "오늘 알 수 없음", "알 수 없음"]);
  expect(attentionCount(topics)).toBe(0);
});
