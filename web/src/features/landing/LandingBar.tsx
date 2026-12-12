import type { RefObject } from "react";
import { Link } from "react-router";
import { AccountMenuButton } from "../account-menu/AccountMenuButton";
import { BrandWordmark } from "../brand";
import { BrandIcon } from "../../ui/icons";
import { pathOfPage } from "../page-rail/pages";

interface Props {
  signedOut: boolean;
  restoring?: boolean;
  loginOpen: boolean;
  loginRef: RefObject<HTMLButtonElement | null>;
  onToggleLogin(): void;
}

export function LandingBar({ signedOut, restoring = false, loginOpen, loginRef, onToggleLogin }: Props) {
  return (
    <header className="landing-bar">
      <span className="flex items-center gap-2 text-xl">
        <span className="text-accent"><BrandIcon size={24} /></span>
        <BrandWordmark />
      </span>
      {signedOut ? (
        <button ref={loginRef} type="button" aria-expanded={loginOpen} className="landing-login" onClick={onToggleLogin}>
          로그인
        </button>
      ) : (
        <div className="landing-bar-actions">
          <Link to={pathOfPage("workspace")} className="landing-login">작업 영역 열기</Link>
          <AccountMenuButton disabled={restoring} />
        </div>
      )}
    </header>
  );
}
