import { afterEach, expect, test, vi } from "vitest";
import { useAccountStore } from "../stores/account";
import { accountLink, accountWorkerName } from "./accountLink";
import type { TabMessage, WorkerMessage } from "./protocol";

const wanting = (symbol: string): TabMessage => ({ type: "state", visible: true, wants: [{ channel: "trades", venue: "combined", symbol }] });
const IDLE: TabMessage = { type: "state", visible: true, wants: [] };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(names: (string | null)[]) {
  const opened: { name: string; posted: TabMessage[]; reply: (message: WorkerMessage) => void }[] = [];
  const received: WorkerMessage[] = [];
  const readAccount = vi.fn(async () => {});
  const link = accountLink({
    readAccount,
    workerName: () => names.shift() ?? null,
    open: (name) => {
      const worker = { name, posted: [] as TabMessage[], reply: (_: WorkerMessage) => {} };
      opened.push(worker);
      return { post: (message) => worker.posted.push(message), listen: (handler) => { worker.reply = handler; } };
    },
  });
  link.listen((message) => received.push(message));
  return { link, opened, received, readAccount };
}

afterEach(() => {
  vi.restoreAllMocks();
  useAccountStore.setState({ status: null, screenAccount: null });
});

test("구독이 생기면 계정을 읽은 뒤 그 계정의 워커를 한 번만 열고 마지막 구독 상태부터 보낸다", async () => {
  const { link, opened, received, readAccount } = setup(["account-a"]);
  link.post(IDLE);
  await settle();
  expect(readAccount).not.toHaveBeenCalled();

  link.post(wanting("005930"));
  link.post(wanting("000660"));
  await settle();
  link.post(IDLE);
  expect(opened.map(({ name, posted }) => ({ name, posted }))).toEqual([{ name: "account-a", posted: [wanting("000660"), IDLE] }]);

  opened[0]!.reply({ type: "need_ticket" });
  expect(received).toEqual([{ type: "need_ticket" }]);
});

test("계정을 읽는 사이 탭이 떠나면 워커를 열지 않는다", async () => {
  const { link, opened } = setup(["account-a"]);
  link.post(wanting("005930"));
  link.post({ type: "bye" });
  await settle();
  expect(opened).toEqual([]);
});

test("계정을 읽지 못하면 끊김을 알리고 다음 상태 보고 때 다시 읽어 연다", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { link, opened, received, readAccount } = setup([null, "account-a"]);
  readAccount.mockRejectedValueOnce(new Error("offline"));
  link.post(wanting("005930"));
  await settle();
  expect(received).toEqual([{ type: "socket", state: "lost" }]);
  expect(opened).toEqual([]);

  link.post(wanting("005930"));
  await settle();
  expect(opened.map(({ name }) => name)).toEqual(["account-a"]);
});

test("워커 이름은 화면의 계정마다 다르고 계정을 모르거나 로그아웃한 화면에는 없다", () => {
  expect(accountWorkerName()).toBeNull();
  useAccountStore.setState({ status: { state: "signed_out" } });
  expect(accountWorkerName()).toBeNull();
  useAccountStore.setState({ status: { state: "local_only" } });
  expect(accountWorkerName()).toBe("tikk-feed");
  useAccountStore.setState({ screenAccount: "a" });
  const first = accountWorkerName();
  useAccountStore.setState({ screenAccount: "b" });
  expect(accountWorkerName()).not.toBe(first);
});
