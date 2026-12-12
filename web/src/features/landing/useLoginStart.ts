import { useState } from "react";
import { startLogin } from "../../session/accountApi";
import type { AccountProvider } from "../../api/generated/AccountProvider";
import { loginStartPath } from "../../session/session";
import { isPublicMode } from "../../api/serverMode";
import { beginDesktopLogin, isDesktopApp } from "../../shell";
import { markLoginStarted } from "../../stores/setupWizardOpen";

export function useLoginStart() {
  const [leaving, setLeaving] = useState<AccountProvider | null>(null);
  const [error, setError] = useState<string | null>(null);

  const login = async (provider: AccountProvider) => {
    setLeaving(provider);
    setError(null);
    try {
      if (isDesktopApp()) {
        markLoginStarted();
        await beginDesktopLogin(provider);
        setLeaving(null);
        return;
      }
      const url = isPublicMode() ? loginStartPath(provider) : (await startLogin(provider)).url;
      markLoginStarted();
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "로그인을 시작하지 못했습니다");
      setLeaving(null);
    }
  };

  return { leaving, error, login };
}
