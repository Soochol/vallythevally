// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AccountUpdate } from "../api/generated/contract/AccountUpdate";
import type { BrokerAccountRef } from "../api/generated/contract/BrokerAccountRef";
import { useKeyPresenceStore } from "../stores/keyPresence";
import { resetDomAfterEach } from "../test/domSetup";
import { type EngineCaller, installEngineCaller } from "./transport";
import { useAccountUpdates } from "./useAccountUpdates";

const KEY = "A".repeat(43);
const UPDATE: AccountUpdate = { type: "balance_changed" };

resetDomAfterEach();
beforeEach(() => useKeyPresenceStore.getState().setEngine("off"));
afterEach(() => {
  installEngineCaller(null);
  useKeyPresenceStore.getState().setEngine("off");
});

test("엔진이 계좌를 알게 된 때부터 계좌 소식을 듣고 엔진이 꺼지면 구독을 푼다", () => {
  const watchers = new Map<string, (update: AccountUpdate) => void>();
  installEngineCaller({
    knows: () => true,
    watch: (target: BrokerAccountRef, onUpdate: (update: AccountUpdate) => void) => {
      watchers.set(target.brokerAccount, onUpdate);
      return () => watchers.delete(target.brokerAccount);
    },
  } as unknown as EngineCaller);
  const heard: AccountUpdate[] = [];
  const view = renderHook(() => useAccountUpdates("kiwoom:5000000100", (update) => heard.push(update)));
  expect(watchers.size).toBe(0);

  act(() => {
    const presence = useKeyPresenceStore.getState();
    presence.setEngine("ready");
    presence.receiveKeys([{ id: KEY, broker: "kiwoom", alias: "주계좌" }]);
    presence.receiveEvent({ type: "key_account", key: KEY, account: "5000000100" });
  });
  watchers.get("5000000100")?.(UPDATE);
  expect(heard).toEqual([UPDATE]);

  act(() => useKeyPresenceStore.getState().setEngine("off"));
  expect(watchers.size).toBe(0);
  view.unmount();
});
