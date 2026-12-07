// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { createTestQueryClient, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { chooseAccount } from "./orderAccount";
import { DISCONNECTED_REASON, useOrderAccess } from "./useOrderData";

vi.mock("../../feed/direct/config", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../feed/direct/config")>()), readDirectEnabled: () => true }));

resetDomAfterEach();

const KEY = "A".repeat(43);
const REF = "kiwoom:5000000100";
const choice = chooseAccount(
  { state: "on", accountRef: REF, accountTail: "00", message: "", accounts: [{ keyId: REF, broker: "kiwoom", alias: "주", market: false, state: "on", accountRef: REF, accountTail: "00" }] },
  null,
);
const state = () => useKeyPresenceStore.getState();
const view = (reason: "token_rejected" | "token_lost" | null) =>
  state().receiveEvent({ type: "key", key: KEY, view: reason === null ? { type: "ready" } : { type: "blocked", reason, sinceMs: 1 } });

beforeEach(() => {
  stubFetch(() => ({ status: 404, body: {} }));
  state().setEngine("off");
  state().setEngine("ready");
  state().receiveKeys([{ id: KEY, broker: "kiwoom", alias: "주" }]);
  view(null);
  state().receiveEvent({ type: "key_account", key: KEY, account: "5000000100" });
});

test.each(["token_rejected", "token_lost"] as const)("F55 %s 키의 계좌는 목록에 남아도 주문 접근이 닫히고 다시 연결되면 열린다", (reason) => {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(() => useOrderAccess(choice), { wrapper });
  expect(hook.result.current).toEqual({ open: true, reason: null });

  act(() => view(reason));
  expect(state().keys[0]!.account).toBe("5000000100");
  expect(hook.result.current).toEqual({ open: false, reason: DISCONNECTED_REASON });

  act(() => view(null));
  expect(hook.result.current).toEqual({ open: true, reason: null });
  client.clear();
});
