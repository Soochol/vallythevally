// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { VAULT_UNKNOWN } from "../../feed/enginePort";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useLayoutStore } from "../../stores/layout";
import { useUiStore } from "../../stores/ui";
import { createTestQueryClient } from "../../test/domHarness";
import { openOrderFor } from "../portfolio/openOrder";
import { resetDomAfterEach } from "../../test/domSetup";
import { ACCOUNT_SETTLE_LIMIT_MS, useOrderAccount, usePickableOrderAccount } from "./useOrderAccount";

const runtime = vi.hoisted(() => ({ kind: "closed" as "closed" | "none", accounts: [] as OrdersAccount[] }));
vi.mock("../../orders/start", () => ({
  runtimeKindOf: () => runtime.kind,
  ordersRuntime: () => ({
    orders: { status: async () => ({ state: "on", accountRef: "kiwoom:5000000100", accountTail: "00", message: "", accounts: runtime.accounts }) satisfies OrdersStatus },
    client: { watchLink: () => () => {} },
  }),
}));

resetDomAfterEach();

const A = "A".repeat(43);
const B = "B".repeat(43);
const REF_A = "kiwoom:5000000100";
const REF_B = "kiwoom:50000501";
const LIST = [{ id: A, broker: "kiwoom" as const, alias: "주계좌" }, { id: B, broker: "kiwoom" as const, alias: "보조" }];
const accountA: OrdersAccount = { keyId: A, broker: "kiwoom", alias: "주계좌", market: true, state: "on", accountRef: REF_A, accountTail: "00" };
const accountB: OrdersAccount = { keyId: B, broker: "kiwoom", alias: "보조", market: false, state: "on", accountRef: REF_B, accountTail: "01" };
const presence = () => useKeyPresenceStore.getState();

const flush = () => act(async () => {
  for (let step = 0; step < 4; step += 1) await vi.advanceTimersByTimeAsync(0);
});
const elapse = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

async function renderInClient<T>(use: () => T) {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(use, { wrapper });
  await flush();
  return { hook, client };
}

const renderChoice = () => renderInClient(useOrderAccount);
const renderWindowChoice = () => renderInClient(() => usePickableOrderAccount().choice);

const saveAccount = (account: string | null) => {
  const ui = useUiStore.getState();
  ui.setOrderSettings({ ...ui.prefs.orderSettings, account });
};

const savedAccount = () => useUiStore.getState().prefs.orderSettings.account;

const lateAccountB = () => {
  runtime.accounts = [accountA, accountB];
  act(() => {
    engineReadyWithAccountA();
    presence().receiveEvent({ type: "key", key: B, view: { type: "ready" } });
    presence().receiveEvent({ type: "key_account", key: B, account: "50000501" });
  });
};

const engineStartingWithTwoKeys = () => {
  presence().setVault({ type: "keys", count: 2 });
  presence().setEngine("starting");
};

const engineReadyWithAccountA = () => {
  presence().setEngine("ready");
  presence().receiveKeys(LIST);
  presence().receiveEvent({ type: "key", key: A, view: { type: "ready" } });
  presence().receiveEvent({ type: "key_account", key: A, account: "5000000100" });
};

beforeEach(() => {
  vi.useFakeTimers();
  runtime.kind = "closed";
  runtime.accounts = [accountA];
  presence().setEngine("off");
  presence().setVault(VAULT_UNKNOWN);
  saveAccount(null);
  saveAccount(REF_B);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("주문창 계좌 확정 대기", () => {
  test("직결이 아니면 엔진 계좌를 기다리지 않고 바로 시세 키로 돌아가 고른 계좌를 지운다", async () => {
    runtime.kind = "none";
    engineStartingWithTwoKeys();
    const { hook, client } = await renderChoice();
    expect(hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "forgetSaved" });
    client.clear();
  });

  test("직결에서 엔진 계좌가 모이는 동안은 계좌를 비워 두고, 한도가 지나면 지우지 않고 돌아가며, 확정되면 그때 지운다", async () => {
    engineStartingWithTwoKeys();
    const { hook, client } = await renderChoice();
    expect(hook.result.current).toMatchObject({ current: null, fallback: "none" });

    await elapse(ACCOUNT_SETTLE_LIMIT_MS - 1);
    expect(hook.result.current).toMatchObject({ current: null, fallback: "none" });

    await elapse(1);
    expect(hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });

    act(() => {
      engineReadyWithAccountA();
      presence().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } });
    });
    await flush();
    expect(hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "forgetSaved" });
    client.clear();
  });

  test("한도 안에 고른 계좌가 도착하면 그 계좌를 쓴다", async () => {
    engineStartingWithTwoKeys();
    const { hook, client } = await renderChoice();
    act(() => engineReadyWithAccountA());
    await flush();
    expect(hook.result.current).toMatchObject({ current: null, fallback: "none" });

    runtime.accounts = [accountA, accountB];
    act(() => presence().receiveEvent({ type: "key_account", key: B, account: "50000501" }));
    expect(hook.result.current).toMatchObject({ current: null, fallback: "none" });
    await flush();
    expect(hook.result.current).toMatchObject({ current: { ref: REF_B }, fallback: "none" });

    await elapse(ACCOUNT_SETTLE_LIMIT_MS);
    expect(hook.result.current).toMatchObject({ current: { ref: REF_B }, fallback: "none" });
    client.clear();
  });

  test("한도가 지나 돌아간 창은 고른 계좌가 늦게 와도 돌아간 계좌를 지키고, 저장값이 바뀌면 그 계좌를 쓴다", async () => {
    engineStartingWithTwoKeys();
    const { hook, client } = await renderWindowChoice();
    await elapse(ACCOUNT_SETTLE_LIMIT_MS);
    expect(hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });

    lateAccountB();
    await flush();
    expect(hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });
    expect(savedAccount()).toBe(REF_B);

    const next = await renderChoice();
    expect(next.hook.result.current).toMatchObject({ current: { ref: REF_B }, fallback: "none" });
    next.client.clear();

    act(() => saveAccount(REF_A));
    await flush();
    expect(hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "none" });

    act(() => saveAccount(REF_B));
    await flush();
    expect(hook.result.current).toMatchObject({ current: { ref: REF_B }, fallback: "none" });
    client.clear();
  });

  test("돌아간 창에서 고른 계좌를 목록으로 다시 고르면 그 계좌를 쓴다", async () => {
    engineStartingWithTwoKeys();
    const { hook, client } = await renderInClient(usePickableOrderAccount);
    await elapse(ACCOUNT_SETTLE_LIMIT_MS);
    lateAccountB();
    await flush();
    expect(hook.result.current.choice).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });

    act(() => hook.result.current.pick(REF_B));
    await flush();
    expect(hook.result.current.choice).toMatchObject({ current: { ref: REF_B }, fallback: "none" });
    expect(savedAccount()).toBe(REF_B);
    client.clear();
  });

  test("한도 뒤 돌아간 계좌는 모든 호가주문창이 같이 쓰고, 한 창에서 고르면 모든 창이 그 계좌로 바뀐다", async () => {
    engineStartingWithTwoKeys();
    const first = await renderInClient(usePickableOrderAccount);
    await elapse(ACCOUNT_SETTLE_LIMIT_MS);
    lateAccountB();
    await flush();
    expect(first.hook.result.current.choice).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });

    const second = await renderInClient(usePickableOrderAccount);
    expect(second.hook.result.current.choice).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });

    act(() => second.hook.result.current.pick(REF_B));
    await flush();
    expect(first.hook.result.current.choice).toMatchObject({ current: { ref: REF_B }, fallback: "none" });
    expect(second.hook.result.current.choice).toMatchObject({ current: { ref: REF_B }, fallback: "none" });
    first.client.clear();
    second.client.clear();
  });

  test("조회 화면은 호가주문창이 돌아간 계좌를 지켜도 한도 뒤 늦게 온 고른 계좌를 바로 쓴다", async () => {
    engineStartingWithTwoKeys();
    const orderWindow = await renderWindowChoice();
    const view = await renderChoice();
    await elapse(ACCOUNT_SETTLE_LIMIT_MS);
    expect(view.hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });

    lateAccountB();
    await flush();
    expect(orderWindow.hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });
    expect(view.hook.result.current).toMatchObject({ current: { ref: REF_B }, fallback: "none" });
    orderWindow.client.clear();
    view.client.clear();
  });

  test("포트폴리오에서 고른 계좌를 지정해 주문창을 열면 저장값이 같아도 돌아간 계좌를 풀고 그 계좌를 쓴다", async () => {
    engineStartingWithTwoKeys();
    const { hook, client } = await renderWindowChoice();
    await elapse(ACCOUNT_SETTLE_LIMIT_MS);
    lateAccountB();
    await flush();
    expect(hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });

    act(() => openOrderFor("005930" as SymbolCode, REF_B));
    await flush();
    expect(hook.result.current).toMatchObject({ current: { ref: REF_B }, fallback: "none" });
    expect(savedAccount()).toBe(REF_B);
    expect(useLayoutStore.getState().layout.windows.some((window) => window.kind === "order")).toBe(true);
    client.clear();
  });

  test("엔진에 계좌가 있는데 주문 상태가 끝내 그 계좌를 싣지 않으면 한도 뒤 돌아가되 지우지 않는다", async () => {
    engineReadyWithAccountA();
    presence().receiveEvent({ type: "key", key: B, view: { type: "ready" } });
    presence().receiveEvent({ type: "key_account", key: B, account: "50000501" });
    const { hook, client } = await renderChoice();
    expect(hook.result.current).toMatchObject({ current: null, fallback: "none" });

    await elapse(ACCOUNT_SETTLE_LIMIT_MS);
    expect(hook.result.current).toMatchObject({ current: { ref: REF_A }, fallback: "keepSaved" });
    client.clear();
  });

  test("기다림이 풀렸다 다시 시작되면 한도를 처음부터 센다", async () => {
    engineStartingWithTwoKeys();
    const { hook, client } = await renderChoice();
    await elapse(ACCOUNT_SETTLE_LIMIT_MS - 1000);

    act(() => {
      presence().setEngine("ready");
      presence().receiveKeys(LIST);
      presence().receiveEvent({ type: "key", key: A, view: { type: "ready" } });
      presence().receiveEvent({ type: "key", key: B, view: { type: "blocked", reason: "token_rejected", sinceMs: 1 } });
      presence().receiveEvent({ type: "key_account", key: A, account: "5000000100" });
    });
    await flush();
    expect(hook.result.current).toMatchObject({ fallback: "forgetSaved" });

    act(() => presence().receiveEvent({ type: "key", key: B, view: { type: "issuing" } }));
    await flush();
    expect(hook.result.current).toMatchObject({ current: null, fallback: "none" });
    await elapse(ACCOUNT_SETTLE_LIMIT_MS - 1);
    expect(hook.result.current).toMatchObject({ current: null, fallback: "none" });
    await elapse(1);
    expect(hook.result.current).toMatchObject({ fallback: "keepSaved" });
    client.clear();
  });
});
