import { useState } from "react";
import type { AccountProvider } from "../../api/accountTypes";
import { loginStartPath } from "../../session/session";
import { beginDesktopLogin, isDesktopApp } from "../../shell";
import { markLoginStarted } from "../../stores/loginReturn";

const SHELL_UNKNOWN_PROVIDER = "지원하지 않는 로그인 방식입니다";
const OUTDATED_APP_TEXT = "이 앱 버전은 이메일 로그인을 지원하지 않습니다. 앱을 업데이트하세요.";

function failureOf(provider: AccountProvider, e: unknown): string {
  if (!(e instanceof Error)) return "로그인을 시작하지 못했습니다";
  return provider === "email" && e.message === SHELL_UNKNOWN_PROVIDER ? OUTDATED_APP_TEXT : e.message;
}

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
      setError(failureOf(provider, e));
      setLeaving(null);
    }
  };

  return { leaving, error, login };
}
