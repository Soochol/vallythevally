import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useAccountStore } from "../../stores/account";
import { aimLoginAt, recallLoginAim } from "../../stores/loginReturn";
import { LoginPanel, useLoginPanel } from "../landing/LoginPanel";
import { LoginPromptProvider } from "../landing/loginPrompt";
import { BrandLink } from "../page-rail/BrandLink";
import { TopbarSlot } from "../page-rail/TopbarSlot";
import { PageStage } from "../page-rail/PageStage";
import { MockBadge } from "../topbar/MockBadge";
import { TopbarClock } from "../topbar/TopbarClock";
import { SignedOutSiteNav } from "./SignedOutSiteNav";

interface OpenedLogin {
  readonly by: HTMLElement;
  readonly path: string | null;
}

export function SignedOutHomeShell() {
  const [failure] = useState(() => useAccountStore.getState().loginFailure);
  useEffect(() => useAccountStore.getState().showLoginFailure(null), []);
  const loginRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLElement>(null);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [opened, setOpened] = useState<OpenedLogin | null>(null);
  const openedBy = opened?.by ?? null;
  const openedPath = opened?.path ?? null;
  const panel = useLoginPanel();
  const [resumed] = useState(() => panel.mail.pending !== null);
  useEffect(() => {
    if (failure !== null || resumed) setOpened(loginRef.current && { by: loginRef.current, path: recallLoginAim() });
  }, [failure, resumed]);
  anchorRef.current = openedBy;
  useEffect(() => {
    aimLoginAt(openedPath);
    return () => aimLoginAt(null);
  }, [openedPath]);
  const mailPending = panel.mail.pending !== null;
  const toggleLogin = useCallback(
    (by: HTMLElement, path: string | null) => setOpened((current) => (current?.by === by ? null : { by, path: path ?? (mailPending ? recallLoginAim() : null) })),
    [mailPending],
  );
  const prompt = useMemo(() => ({ openedBy, toggle: (trigger: HTMLElement) => toggleLogin(trigger, null) }), [openedBy, toggleLogin]);

  return (
    <div data-page-bg="" data-cardless="" className="app-shell relative flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-bg">
      <header
        role="toolbar"
        aria-label="사이트 메뉴"
        data-signed-out=""
        data-nav={desktop ? "" : undefined}
        className="desktop-topbar page-topbar ui-island relative z-[var(--z-rail)] mx-[var(--island-gap)] mt-[var(--island-gap)] h-[var(--island-h)] flex-none rounded-l"
      >
        <div className="page-topbar-start">
          <div className="topbar-zone" data-zone="app">
            <BrandLink />
            <MockBadge />
          </div>
          <TopbarSlot />
        </div>
        {desktop && (
          <div className="page-topbar-center">
            <SignedOutSiteNav openedPath={openedBy === loginRef.current ? null : openedPath} onNeedLogin={toggleLogin} />
          </div>
        )}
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
          key={openedBy === loginRef.current ? "bar" : (openedPath ?? "lead")}
          panel={panel}
          anchor={anchorRef}
          failure={failure}
          onClose={() => setOpened(null)}
        />
      )}
    </div>
  );
}
