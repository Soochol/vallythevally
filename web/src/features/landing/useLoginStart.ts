import { useState } from "react";
import type { AccountProvider } from "../../api/accountTypes";
import { loginStartPath } from "../../session/session";
import { beginDesktopLogin, isDesktopApp } from "../../shell";
import { markLoginStarted } from "../../stores/loginReturn";

export function useLoginStart() {
  const [leaving, setLeaving] = useState<AccountProvider | null>(null);
  const [error, setError] = useState<string | null>(null);

  const login = async (provider: AccountProvider) => {
    setLeaving(provider);
    setError(null);
    try {
      if (isDesktopApp()) {
        if (provider !== "email") markLoginStarted();
        await beginDesktopLogin(provider);
        setLeaving(null);
        return;
      }
      if (provider === "email") return;
      markLoginStarted();
      window.location.assign(loginStartPath(provider));
    } catch (e) {
      setError(e instanceof Error ? e.message : "로그인을 시작하지 못했습니다");
      setLeaving(null);
    }
  };

  return { leaving, error, login };
}
