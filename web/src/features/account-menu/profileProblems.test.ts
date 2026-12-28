import { expect, test, vi } from "vitest";
import { NO_STOPS } from "../../stores/realtimeStops";
import type { ConnectionView } from "../status/connectionView";
import { accountSwitchedAlert, ipAlert, ordersAlert, overflowAlert, QUIET, realtimeAlert, type ShellAlert, slowAlert, updateAlert } from "../status/shellAlerts";
import { type ProblemInput, profileProblems } from "./profileProblems";

const view = (tone: ConnectionView["tone"], text: string): ConnectionView => ({ tone, text, brief: "", pulse: null, recovered: false, action: null });
const CONNECTED = view("mint", "실시간 연결됨");
const QUOTE_OK: ProblemInput["quote"] = { tone: "mint", title: "시세 연결됨", detail: null, storage: "keychain", action: null };
const QUOTE_ERROR: ProblemInput["quote"] = { ...QUOTE_OK, tone: "red", title: "시세 연결 오류", action: "fix" };
const stopped = realtimeAlert(NO_STOPS, { browserOffline: false, canOrder: true });
const blocked: ShellAlert = { ...QUIET, id: "connection", tone: "danger", label: "시세 인증 차단", title: "시세 인증 차단", text: "시스템 설정에서 확인하세요" };

const levels = (input: Partial<ProblemInput>) =>
  profileProblems({ alerts: [], quote: QUOTE_OK, connection: CONNECTED, publicMode: false, connectAction: null, connectError: null, linkFailed: false, ...input }).map(({ level, alert }) => [level, alert.id]);

test("이름까지 보일 문제가 점만 붙는 문제보다 앞선다", () => {
  const alerts = [accountSwitchedAlert(() => {}), updateAlert("feed"), slowAlert("늦음"), overflowAlert({ used: 1, keyCount: 1, overflowCodes: ["005930"] }), ordersAlert([]), ipAlert([]), stopped];
  expect(levels({ alerts })).toEqual([["named", "orders"], ["named", "ip"], ["named", "realtime"], ["dot", "account"], ["dot", "update"], ["dot", "slow"], ["dot", "overflow"]]);
});

test("문제가 없으면 비고, 다시 연결하는 중은 점, 연결하지 않은 것은 팝오버에만 보인다", () => {
  expect(levels({})).toEqual([]);
  expect(levels({ connection: view("amber", "시세에 다시 연결하는 중 (10:00부터)") })).toEqual([["dot", "link"]]);
  expect(levels({ connection: view("gray", "연결을 끊어 두었습니다") })).toEqual([["note", "link"]]);
});

test("같은 원인을 두 번 보이지 않는다", () => {
  const reconnecting = view("amber", "시세에 다시 연결하는 중 (10:00부터)");
  expect(levels({ alerts: [stopped], connection: reconnecting })).toEqual([["named", "realtime"]]);
  expect(levels({ alerts: [ordersAlert([])], connection: reconnecting })).toEqual([["named", "orders"]]);
  expect(levels({ alerts: [stopped], quote: { ...QUOTE_OK, tone: "amber", title: "시세 연결 중" }, publicMode: true })).toEqual([["named", "realtime"]]);
  expect(levels({ alerts: [ipAlert([])], quote: QUOTE_ERROR, publicMode: true })).toEqual([["named", "ip"]]);
  expect(levels({ quote: QUOTE_ERROR, publicMode: true })).toEqual([["named", "link"]]);
});

test("실시간이 멈췄어도 바로 연결할 수 있으면 연결 단추를 남긴다", () => {
  const run = vi.fn();
  const problems = profileProblems({
    alerts: [stopped],
    quote: QUOTE_OK,
    connection: view("amber", "시세 연결에 닿지 못했습니다: 네트워크를 확인하세요"),
    publicMode: false,
    connectAction: { label: "다시 시도", run, enabled: true },
    connectError: "닿지 못했습니다",
    linkFailed: true,
  });
  expect(problems.map(({ alert }) => alert.id)).toEqual(["realtime", "link"]);
  expect(problems[1]!.alert).toMatchObject({ title: "시세 연결에 닿지 못했습니다", text: "네트워크를 확인하세요", meta: "닿지 못했습니다" });
  problems[1]!.alert.action!.run();
  expect(run).toHaveBeenCalledOnce();
});

test("설정에서 고칠 연결 실패에는 고치기 단추를 붙인다", () => {
  const [problem] = profileProblems({ alerts: [blocked], quote: QUOTE_ERROR, connection: view("red", "시세 인증 차단: 시스템 설정에서 확인하세요"), publicMode: false, connectAction: null, connectError: null, linkFailed: true });
  expect(problem).toMatchObject({ level: "named", alert: { id: "connection", action: { label: "고치기", closeOnRun: true } } });
});

test("바로 다시 시도할 수 없는 연결 실패에는 고치기를 붙이고 지난 시도의 오류는 붙이지 않는다", () => {
  const [problem] = profileProblems({ alerts: [], quote: QUOTE_OK, connection: view("amber", "인증을 확신할 수 없습니다: 시스템 설정에서 확인하세요"), publicMode: false, connectAction: null, connectError: "지난 오류", linkFailed: true });
  expect(problem).toMatchObject({ level: "dot", alert: { title: "인증을 확신할 수 없습니다", meta: null, action: { label: "고치기" } } });
});
