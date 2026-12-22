import { useEffect, useRef, useState } from "react";
import { useAccountStore } from "../../stores/account";
import { LoginPopover } from "../landing/LoginPopover";
import { useLoginStart } from "../landing/useLoginStart";
import { BrandLink } from "../page-rail/BrandLink";
import { PageStage } from "../page-rail/PageStage";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarClock } from "../topbar/TopbarClock";

export function SignedOutHomeShell() {
  const [failure] = useState(() => useAccountStore.getState().loginFailure);
  useEffect(() => useAccountStore.getState().showLoginFailure(null), []);
  const [loginOpen, setLoginOpen] = useState(() => failure !== null);
  const loginRef = useRef<HTMLButtonElement>(null);
  const { leaving, error, login } = useLoginStart();

  return (
    <div data-page-bg="" data-cardless="" className="app-shell relative flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-bg">
      <header
        role="toolbar"
        aria-label="사이트 메뉴"
        className="desktop-topbar page-topbar ui-island relative z-[var(--z-rail)] mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l phone:hidden"
      >
        <div className="page-topbar-start">
          <div className="topbar-zone" data-zone="app">
            <BrandLink />
            <MockBadge />
          </div>
        </div>
        <div className="page-topbar-end">
          <TopbarClock />
          <button
            ref={loginRef}
            type="button"
            className="btn btn-primary"
            aria-expanded={loginOpen}
            onClick={() => setLoginOpen((open) => !open)}
          >
            로그인
          </button>
        </div>
      </header>
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <PageStage page="home" />
      </div>
      {loginOpen && (
        <LoginPopover
          anchor={loginRef}
          failure={failure}
          leaving={leaving}
          error={error}
          onLogin={(provider) => void login(provider)}
          onClose={() => setLoginOpen(false)}
        />
      )}
    </div>
  );
}
