import { expect, test } from "vitest";
import type { CollectorCoverage } from "../../api/generated/CollectorCoverage";
import type { CollectorDisk } from "../../api/generated/CollectorDisk";
import type { CollectorStatus } from "../../api/generated/CollectorStatus";
import type { CollectorStatusPage } from "../../api/generated/CollectorStatusPage";
import { collectorTopics } from "./collectorTopics";
import { attentionCount } from "./topics";

const GB = 1024 ** 3;

const status: CollectorStatus = {
  date: 20261118,
  phase: "collecting",
  today: { planned_stocks: 2600, receiving_stocks: 2600, register_failed_batches: 0, disconnected_stocks: 0, handed_off_stocks: 0, excluded_stocks: 2 },
  keys: [{ name: "수신-01", app_key_hash_prefix: "a1b2c3d4", role: "collecting", state: "receiving", stocks: 190, messages_per_second: 1, register_failures: 0, restarts: 0, rest: { planned_jobs: 0, finished_jobs: 0 } }],
  universe_changes: { added: [{ code: "000001", name: "새종목" }], removed: [], renamed: [], halt_started: [{ code: "000002", name: "정지" }], halt_lifted: [] },
  observation_day: { verdict: "observed", reasons: [] },
  alerts: [],
};
const page: CollectorStatusPage = { judgment: "healthy", status, sent_at: null, received_at: 1 };
const coverage: CollectorCoverage = {
  sent_at: "",
  days: [{ date: 20261117, state: "complete", verified: true, planned_stocks: 2600, received_stocks: 2588 }],
};
const disk: CollectorDisk = { sent_at: "", disk: { filesystem: { free_bytes: 800 * GB, total_bytes: 2000 * GB }, raw: [], store: [] } };

const byId = (topics: ReturnType<typeof collectorTopics>) => Object.fromEntries(topics.map((topic) => [topic.id, topic]));

test("정상이면 여섯 항목에 지금 값을 적고 확인할 것이 없다", () => {
  const topics = collectorTopics(page, coverage, disk);
  expect(attentionCount(topics)).toBe(0);
  expect(topics.map((topic) => [topic.title, topic.state, topic.detail])).toEqual([
    ["받는 중", "정상", "2,600 / 2,600종목"],
    ["시세 지연", "지금 받는 호가 없음", ""],
    ["날짜별 자료", "원문 대조 통과", "2026-11-17"],
    ["종목 목록 변동", "2종목", "신규 1, 거래정지 시작 1"],
    ["관측일 판단", "관측일", "2026-11-18"],
    ["디스크", "여유 800 GB", "1.2 TB / 2.0 TB"],
  ]);
});

test("받는 중은 가장 중요한 이유 하나를 적는다", () => {
  const today = { ...status.today, disconnected_stocks: 12, register_failed_batches: 1 };
  const alerts = [{ at: "", kind: "key_stopped", message: "멈춤" }, { at: "", kind: "plan_note", message: "안내" }];
  const reason = (next: CollectorStatusPage) => byId(collectorTopics(next, coverage, disk)).now!.attention;
  expect(reason({ ...page, judgment: "down", status: { ...status, today } })).toBe("감독 데몬이 꺼져 있습니다");
  expect(reason({ ...page, status: { ...status, today, alerts } })).toBe("12종목 끊김");
  expect(reason({ ...page, status: { ...status, keys: [{ ...status.keys[0]!, state: "stopped" }] } })).toBe("수신-01 멈춤");
  expect(reason({ ...page, status: { ...status, alerts } })).toBe("경보 2");
  expect(byId(collectorTopics({ ...page, status: { ...status, alerts } }, coverage, disk)).univ!.attention).toBe("계획 안내 1건");
});

test("시세 지연은 가장 밀린 연결을 적고 10초부터 확인할 것이다", () => {
  const lagged = (seconds: readonly number[], receivedAt: number) =>
    byId(collectorTopics({ ...page, received_at: receivedAt, status: { ...status, keys: seconds.map((secs, index) => ({ ...status.keys[0]!, name: `수신-0${index + 1}`, quote_lag: [{ minute: 100, books: 5, median_secs: secs, max_secs: secs }] })) } }, coverage, disk)).lag;
  expect(lagged([1, 9], 6_100)).toMatchObject({ attention: null, detail: "가장 밀린 연결 9초" });
  expect(lagged([1, 15], 6_100)).toMatchObject({ attention: "수신-02 15초 늦음" });
  expect(lagged([1, 15], 7_000)).toMatchObject({ attention: null, state: "지금 받는 호가 없음" });
});

test("대조에 실패한 날, 관측일 불명, 디스크 80%는 그 항목의 확인할 것이다", () => {
  const failed: CollectorCoverage = { sent_at: "", days: [...coverage.days, { date: 20261116, state: "verify_failed", verified: false, planned_stocks: 1, received_stocks: 1 }] };
  const full: CollectorDisk = { sent_at: "", disk: { filesystem: { free_bytes: 20 * GB, total_bytes: 100 * GB }, raw: [], store: [] } };
  const topics = byId(collectorTopics({ ...page, status: { ...status, observation_day: { verdict: "unknown", reasons: [] } } }, failed, full));
  expect([topics.days!.attention, topics.obs!.attention, topics.disk!.attention]).toEqual(["2026-11-16 대조 실패", "관측일 알 수 없음", "여유 20.0 GB"]);
});

test("받지 못한 자료는 알 수 없음이고 여섯 항목은 남는다", () => {
  const topics = collectorTopics(null, null, null);
  expect(topics.map((topic) => topic.state)).toEqual(["알 수 없음", "알 수 없음", "알 수 없음", "알 수 없음", "알 수 없음", "알 수 없음"]);
  expect(byId(collectorTopics({ ...page, status: null }, null, null)).now!.state).toBe("받은 상태 없음");
});

test("받는 중의 경보 수는 내용의 경보 표와 같고 계획 안내만 있으면 확인할 것이 아니다", () => {
  const note = { at: "2026-11-18T08:00:00+09:00", kind: "plan_note", message: "안내" } as const;
  const withAlerts = (alerts: CollectorStatus["alerts"]) => byId(collectorTopics({ ...page, status: { ...status, alerts } }, coverage, disk)).now;
  expect(withAlerts([note])).toMatchObject({ attention: null, aside: "경보 1" });
  expect(withAlerts([note, { ...note, kind: "disconnect" }])).toMatchObject({ attention: "경보 2", aside: "경보 2" });
});
