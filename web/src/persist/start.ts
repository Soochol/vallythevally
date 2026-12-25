import { loadAccount } from "../session/accountApi";
import { useAccountStore } from "../stores/account";
import { noteAccountSwitch } from "../stores/accountSwitch";
import type { AccountStatus } from "../api/accountTypes";
import { isVisitor } from "../stores/persist";
import { boot, suspendSetup } from "./boot";
import { opensSetup, type SetupLifecycle, stepFor } from "./startFlow";

export interface StartDeps {
  loadAccount(): Promise<void>;
  knownStatus(): AccountStatus | null;
  screenAccount(): string | null;
  noteAccountSwitch(): void;
  boot(): Promise<void>;
  suspendSetup(): void;
  reload(): void;
  visiting(): boolean;
  subscribe(listener: (status: AccountStatus) => void): () => void;
}

export const browserStartDeps: StartDeps = {
  loadAccount: () => loadAccount(),
  knownStatus: () => useAccountStore.getState().status,
  screenAccount: () => useAccountStore.getState().screenAccount,
  noteAccountSwitch,
  boot,
  suspendSetup,
  reload: () => location.reload(),
  visiting: isVisitor,
  subscribe: (listener) => useAccountStore.subscribe((s, prev) => s.status !== null && s.status !== prev.status && listener(s.status)),
};

export async function start(deps: StartDeps = browserStartDeps): Promise<void> {
  let lifecycle: SetupLifecycle = "waiting";
  deps.subscribe((status) => {
    const step = deps.visiting() && opensSetup(status) ? "reload" : stepFor(lifecycle, status, deps.screenAccount());
    if (step === "boot") {
      lifecycle = "running";
      void deps.boot();
    } else if (step === "suspend") {
      lifecycle = "suspended";
      deps.suspendSetup();
    } else if (step === "switch") {
      lifecycle = "suspended";
      deps.suspendSetup();
      deps.noteAccountSwitch();
      deps.reload();
    } else if (step === "reload") deps.reload();
  });
  try {
    await deps.loadAccount();
  } catch (e) {
    console.warn("계정 상태를 읽지 못했습니다", e);
    if (lifecycle === "waiting" && deps.knownStatus() === null) {
      lifecycle = "running";
      await deps.boot();
    }
  }
}
