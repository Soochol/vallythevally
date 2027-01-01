import { useEffect } from "react";
import { checkNewBuild } from "../../stores/newBuild";

const CHECK_EVERY_MS = 10 * 60_000;
const LEAST_GAP_MS = 60_000;

export function useNewBuildWatch(): void {
  useEffect(() => {
    let checkedAt = Date.now();
    const check = () => {
      if (document.visibilityState === "hidden" || Date.now() - checkedAt < LEAST_GAP_MS) return;
      checkedAt = Date.now();
      void checkNewBuild();
    };
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
}
