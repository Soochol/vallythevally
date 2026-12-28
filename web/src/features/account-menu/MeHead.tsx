import type { Ref } from "react";
import { keyLabel } from "../../lib/hotkeys";
import { useActionKeys } from "../../stores/ui";
import { CogIcon, LogoutIcon } from "../../ui/icons";
import { ChatAvatar } from "../community/ChatAvatar";
import { AccountAvatar } from "./AccountAvatar";
import type { AccountMenuView } from "./accountMenuView";
import { type MyStanding, pointsToNextLevel, useMyStanding } from "./useMyLevel";

interface Props {
  readonly view: AccountMenuView;
  readonly showsQuote: boolean;
  readonly logoutRef: Ref<HTMLButtonElement>;
  onProfile(): void;
  onSettings(): void;
  onLogout(): void;
}

function standingText(standing: MyStanding, fallback: string): string {
  if (standing.kind === "operator") return "운영자";
  if (standing.kind === "none") return fallback;
  const points = pointsToNextLevel(standing.summary);
  return points === null ? `레벨 ${standing.level}, 최고 레벨` : `레벨 ${standing.level}, 다음까지 ${points}점`;
}

function MeAvatar({ view, standing }: { readonly view: AccountMenuView; readonly standing: MyStanding }) {
  if (standing.kind === "none") return <AccountAvatar mark={view.trigger.mark} size={40} />;
  return <ChatAvatar accountId={standing.accountId} isOperator={standing.kind === "operator"} level={standing.kind === "member" ? standing.level : null} size="sm" />;
}

export function MeHead({ view, showsQuote, logoutRef, onProfile, onSettings, onLogout }: Props) {
  const standing = useMyStanding();
  const settingsKey = useActionKeys().systemSettings?.[0];
  const profile = (
    <>
      <MeAvatar view={view} standing={standing} />
      <span className="me-who-text">
        <b title={view.head.title}>{view.head.title}</b>
        <span className="me-who-sub">
          <span>{standingText(standing, view.head.sub)}</span>
          {showsQuote && <span className="me-link" data-testid="me-quote-state"><span className="conn-dot" data-tone={view.key.tone} aria-hidden="true" />{view.key.title}</span>}
        </span>
      </span>
    </>
  );
  return (
    <div className="me-head">
      {view.head.local ? (
        <div className="me-who">{profile}</div>
      ) : (
        <button type="button" className="me-who" title="계정 설정 열기" onClick={onProfile}>{profile}</button>
      )}
      <button type="button" className="me-act" aria-label="시스템 설정" title={settingsKey === undefined ? "시스템 설정" : `시스템 설정 (${keyLabel(settingsKey)})`} onClick={onSettings}>
        <CogIcon size={18} />
      </button>
      {view.canLogout && (
        <button ref={logoutRef} type="button" className="me-act" aria-label="로그아웃" title="로그아웃" onClick={onLogout}>
          <LogoutIcon size={18} />
        </button>
      )}
    </div>
  );
}
