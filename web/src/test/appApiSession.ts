import { afterAll, vi } from "vitest";
import { forgetAccountRead } from "../session/accountFetch";
import { installAppApiSession } from "../session/apiSession";
import { getGlobalRealTimerTracker } from "./realTimerTracker";
import { resetRegisteredState } from "./sharedReset";

const tracker = getGlobalRealTimerTracker();
tracker.install();

forgetAccountRead();
installAppApiSession(async () => true);

afterAll(() => {
  vi.restoreAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  tracker.install();
  resetRegisteredState();
  installAppApiSession(async () => true);
  if (typeof document !== "undefined") {
    for (const name of document.documentElement.getAttributeNames()) {
      document.documentElement.removeAttribute(name);
    }
    document.body.innerHTML = "";
    document.head.innerHTML = "";
  }
  if (typeof localStorage !== "undefined") localStorage.clear();
  if (typeof sessionStorage !== "undefined") sessionStorage.clear();
  tracker.clear();
});
