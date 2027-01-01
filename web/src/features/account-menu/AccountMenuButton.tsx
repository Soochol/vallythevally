import { lazy, Suspense, useEffect, useRef } from "react";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { unseenCount } from "../alert-center/receivedAlerts";
import { useReceivedAlerts } from "../alert-center/useReceivedAlerts";
import { useNewBuildStore } from "../../stores/newBuild";
import { formatBadgeCount } from "../community/badgeCount";
import { loadScreenPart, ScreenPartBoundary } from "../shell/screenPart";
import { WarningIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { ReleaseNews } from "../whats-new/ReleaseNews";
import { AccountAvatar } from "./AccountAvatar";
import type { AccountMenuView } from "./accountMenuView";
import { MeProblems } from "./MeProblems";
import { type ProfileProblem, useProfileProblems } from "./profileProblems";
import { useAccountMenuView } from "./useAccountMenuView";
import "./account-menu.css";

const LazyMePopover = lazy(() => loadScreenPart(() => import("./MePopover")).then((module) => ({ default: module.MePopover })));

const problemName = ([first, ...others]: readonly ProfileProblem[]): string | null =>
  first === undefined ? null : others.length === 0 ? first.alert.label : `${first.alert.label} 외 ${others.length}`;

function MeButton({ view, disabled }: { readonly view: AccountMenuView; readonly disabled: boolean }) {
  const unseen = unseenCount(useReceivedAlerts().items);
  const problems = useProfileProblems(view.key);
  const shown = problems.filter(({ level }) => level !== "note");
  const loudest = shown[0];
  const problem = problemName(shown);
  const newBuild = useNewBuildStore((s) => s.version !== null);
  const quiet = loudest?.level !== "named" && !problems.some(({ alert }) => alert.id === "update");
  const news = quiet && newBuild ? "새 버전" : null;
  const open = useAlertCenterStore((s) => s.open) && !disabled;
  const toggle = useAlertCenterStore((s) => s.toggle);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => () => useAlertCenterStore.getState().close(), []);
  useEffect(() => {
    if (disabled) useAlertCenterStore.getState().close();
  }, [disabled]);
  const close = useAlertCenterStore((s) => s.close);
  const problemsOnly = problems.length > 0 && (
    <Popover anchor={trigger} focusTarget={trigger} role="dialog" aria-label="알림과 계정" className="me-pop" data-drop="" onClose={close}>
      <PopoverFrame>
        <MeProblems problems={problems} onClose={close} />
      </PopoverFrame>
    </Popover>
  );
  const label = [view.trigger.label, problem, news, unseen > 0 ? `안 본 알림 ${unseen}개` : null].filter((part) => part !== null).join(", ");
  return (
    <div className="acct-menu-anchor">
      <span role="status" className="sr-only">
        {loudest !== undefined && <span data-testid="shell-alert" data-alert={loudest.alert.id} data-tone={loudest.alert.tone}>{problem}</span>}
      </span>
      <button
        ref={trigger}
        type="button"
        className="acct-trigger"
        data-testid="account-menu-button"
        data-local={view.head.local ? "" : undefined}
        disabled={disabled}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        {loudest?.level === "named" && (
          <span className="acct-problem" aria-hidden="true">
            <WarningIcon size={14} />
            <span className="acct-problem-name">{problem}</span>
          </span>
        )}
        {news !== null && <ReleaseNews text={news} />}
        <AccountAvatar mark={view.trigger.mark} dot={loudest?.level === "dot" ? "amber" : null} size={28} />
        {unseen > 0 && <span className="acct-count num" aria-hidden="true">{formatBadgeCount(unseen)}</span>}
      </button>
      {open && (
        <ScreenPartBoundary fallback={problemsOnly}>
          <Suspense fallback={null}>
            <LazyMePopover anchor={trigger} view={view} problems={problems} />
          </Suspense>
        </ScreenPartBoundary>
      )}
    </div>
  );
}

export function AccountMenuButton({ disabled = false }: { disabled?: boolean } = {}) {
  const view = useAccountMenuView();
  return view === null ? null : <MeButton view={view} disabled={disabled} />;
}
