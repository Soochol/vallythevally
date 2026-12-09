// @vitest-environment happy-dom
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { useAccountStore } from "../../stores/account";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { renderWithProviders } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { SUNSET_FORBIDDEN_WORDS, SUNSET_TEXT } from "./copy";
import * as copy from "./copy";
import { SUNSET_SEEN_STORAGE, SunsetNotice } from "./SunsetNotice";

const enabled = vi.hoisted(() => ({ value: true }));
const orders = vi.hoisted(() => ({ accounts: [] as unknown[], watchers: new Set<(view: { link: string }) => void>() }));
vi.mock("../../gateway/start", () => ({
  gatewayRuntime: () => ({
    orders: { status: async () => ({ accounts: orders.accounts }) },
    client: {
      watchLink: (watcher: (view: { link: string }) => void) => {
        orders.watchers.add(watcher);
        return () => orders.watchers.delete(watcher);
      },
    },
  }),
}));
vi.mock("../../feed/direct/config", () => ({ readDirectEnabled: () => enabled.value }));

resetDomAfterEach();

const A = "A".repeat(43);
const B = "B".repeat(43);
const C = "C".repeat(43);
const SIGNED_IN = { state: "signed_in" as const, provider: "google" as const, accountId: "0123456789abcdef0123", signedInAt: 1_762_650_000, sync: { state: "running" as const, lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } };
const account = (keyId: string, broker: "kis" | "kiwoom", alias: string) => ({ keyId, broker, alias, market: false, state: "on", accountRef: null, accountTail: null });
const KIS = (id: string, alias: string) => account(id, "kis", alias);
const KIWOOM = account(C, "kiwoom", "시세용");
const setAccounts = async (accounts: unknown[]) => {
  orders.accounts = accounts;
  await act(async () => {
    for (const watcher of [...orders.watchers]) watcher({ link: "open" });
    await settled();
  });
};
const settled = async () => {
  for (let tick = 0; tick < 3; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const mount = async () => {
  const view = renderWithProviders(<SunsetNotice />);
  await act(settled);
  return view;
};
const notice = () => screen.queryByTestId("sunset-notice");

beforeEach(() => {
  enabled.value = true;
  localStorage.clear();
  useAccountStore.setState({ status: SIGNED_IN });
  orders.accounts = [];
});

test("직결이 켜져 있고 로그인했고 앱 전용 키가 있으면 별칭과 안내 한 줄이 뜬다", async () => {
  await mount();
  expect(notice()).toBeNull();
  await setAccounts([KIS(A, "한투 주계좌 별칭"), KIWOOM]);
  const body = notice()?.textContent ?? "";
  expect(body).toContain("한투 주계좌 별칭");
  expect(body).toContain(SUNSET_TEXT);
  expect(body).not.toContain("시세용");
});

test("meta가 꺼졌거나 로그인하지 않았거나 앱 전용 키가 없으면 뜨지 않는다", async () => {
  await mount();
  await setAccounts([KIWOOM]);
  expect(notice()).toBeNull();
  await setAccounts([KIS(A, "a"), KIWOOM]);
  expect(notice()).not.toBeNull();
  act(() => useAccountStore.setState({ status: { state: "signed_out" } }));
  expect(notice()).toBeNull();
  act(() => useAccountStore.setState({ status: { state: "local_only" } }));
  expect(notice()).toBeNull();
});

test("meta가 꺼져 있으면 뜨지 않는다", async () => {
  enabled.value = false;
  await mount();
  await setAccounts([KIS(A, "a")]);
  expect(notice()).toBeNull();
});

test("이미 본 키는 뜨지 않고 새 키만 뜬다", async () => {
  localStorage.setItem(SUNSET_SEEN_STORAGE, JSON.stringify([A]));
  await mount();
  await setAccounts([KIS(A, "본것")]);
  expect(notice()).toBeNull();
  await setAccounts([KIS(A, "본것"), KIS(B, "새것")]);
  expect(notice()?.textContent).toContain("새것");
  expect(notice()?.textContent).not.toContain("본것");
});

test("키가 둘이면 한 번에 뜨고 확인하면 모두 본 것으로 적혀 다시 뜨지 않는다", async () => {
  const view = await mount();
  await setAccounts([KIS(A, "첫째"), KIS(B, "둘째")]);
  expect(screen.getAllByTestId("sunset-notice")).toHaveLength(1);
  expect(notice()?.textContent).toContain("첫째");
  expect(notice()?.textContent).toContain("둘째");
  fireEvent.click(screen.getByRole("button", { name: "확인" }));
  expect(notice()).toBeNull();
  expect(JSON.parse(localStorage.getItem(SUNSET_SEEN_STORAGE)!)).toEqual([A, B]);
  view.unmount();
  await mount();
  expect(notice()).toBeNull();
});

test("새 키가 나중에 더해지면 그 키만 한 번 더 알린다", async () => {
  await mount();
  await setAccounts([KIS(A, "첫째")]);
  fireEvent.click(screen.getByRole("button", { name: "확인" }));
  await setAccounts([KIS(A, "첫째"), KIS(B, "둘째")]);
  expect(notice()?.textContent).toContain("둘째");
  expect(notice()?.textContent).not.toContain("첫째");
});

test("증권사 이름이나 점검 표현이 화면과 문구 상수에 없다", async () => {
  await mount();
  await setAccounts([KIS(A, "별칭")]);
  expect(screen.getByRole("alertdialog").textContent).not.toMatch(SUNSET_FORBIDDEN_WORDS);
  for (const value of Object.values(copy)) {
    if (typeof value === "string") expect(value).not.toMatch(SUNSET_FORBIDDEN_WORDS);
  }
});

test("F56 계좌번호 없이 저장한 앱 전용 키도 안내에 별칭이 뜨고 확인하면 다시 뜨지 않는다", async () => {
  useKeyPresenceStore.getState().setEngine("ready");
  useKeyPresenceStore.getState().receiveKeys([], [{ id: "K".repeat(43), broker: "kis", brokerAccount: null, alias: "번호 없는 한투" }]);
  const view = await mount();
  expect(notice()?.textContent ?? "").toContain("번호 없는 한투");
  fireEvent.click(screen.getByRole("button", { name: copy.SUNSET_CONFIRM_ACTION }));
  expect(notice()).toBeNull();
  view.unmount();
  await mount();
  expect(notice()).toBeNull();
  useKeyPresenceStore.getState().setEngine("off");
});
