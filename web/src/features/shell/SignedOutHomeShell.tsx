import { useEffect, useMemo, useRef, useState } from "react";
import { useAccountStore } from "../../stores/account";
import { LoginPanel, useLoginPanel } from "../landing/LoginPanel";
import { LoginPromptProvider } from "../landing/loginPrompt";
import { BrandLink } from "../page-rail/BrandLink";
import { PageStage } from "../page-rail/PageStage";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarClock } from "../topbar/TopbarClock";

export function SignedOutHomeShell() {
  const [failure] = useState(() => useAccountStore.getState().loginFailure);
  useEffect(() => useAccountStore.getState().showLoginFailure(null), []);
  const loginRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLElement>(null);
  const [openedBy, setOpenedBy] = useState<HTMLElement | null>(null);
  const panel = useLoginPanel();
  const [resumed] = useState(() => panel.mail.pending !== null);
  useEffect(() => {
    if (failure !== null || resumed) setOpenedBy(loginRef.current);
  }, [failure, resumed]);
  anchorRef.current = openedBy;
  const prompt = useMemo(() => ({ openedBy, toggle: (trigger: HTMLElement) => setOpenedBy((current) => (current === trigger ? null : trigger)) }), [openedBy]);

  return (
    <div data-page-bg="" data-cardless="" className="app-shell relative flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-bg">
      <header
        role="toolbar"
        aria-label="사이트 메뉴"
        data-signed-out=""
        className="desktop-topbar page-topbar ui-island relative z-[var(--z-rail)] mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l"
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
            aria-expanded={openedBy !== null && openedBy === loginRef.current}
            onClick={(event) => prompt.toggle(event.currentTarget)}
          >
            로그인
          </button>
        </div>
      </header>
      <div className="signed-out-stage relative flex min-h-0 min-w-0 flex-1">
        <LoginPromptProvider value={prompt}>
          <PageStage page="home" />
        </LoginPromptProvider>
      </div>
      {openedBy !== null && (
        <LoginPanel
          key={openedBy === loginRef.current ? "bar" : "lead"}
          panel={panel}
          anchor={anchorRef}
          failure={failure}
          onClose={() => setOpenedBy(null)}
        />
      )}
    </div>
  );
}
