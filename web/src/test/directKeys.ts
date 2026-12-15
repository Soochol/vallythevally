import { act } from "@testing-library/react";
import { useKeyPresenceStore } from "../stores/keyPresence";

const KEY = "A".repeat(43);

export function installDirectMeta(): () => void {
  const meta = document.createElement("meta");
  meta.name = "tikk-direct";
  meta.content = "on";
  document.head.append(meta);
  return () => {
    useKeyPresenceStore.getState().setEngine("off");
    meta.remove();
  };
}

export function connectEngineAccount(account = "5000000100"): void {
  act(() => {
    const presence = useKeyPresenceStore.getState();
    presence.setEngine("ready");
    presence.receiveKeys([{ id: KEY, broker: "kiwoom", alias: "주계좌", disabled: false }]);
    presence.receiveEvent({ type: "key", key: KEY, view: { type: "ready" } });
    presence.receiveEvent({ type: "key_account", key: KEY, account });
  });
}

export function setEngineKeyView(view: "issuing" | "waiting" | "ready"): void {
  act(() => useKeyPresenceStore.getState().receiveEvent({ type: "key", key: KEY, view: { type: view } }));
}

export function disconnectEngine(): void {
  act(() => useKeyPresenceStore.getState().setEngine("off"));
}
