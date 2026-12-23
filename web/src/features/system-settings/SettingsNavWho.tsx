import { AccountAvatar } from "../account-menu/AccountAvatar";
import { useAccountMenuView } from "../account-menu/useAccountMenuView";

export function SettingsNavWho() {
  const view = useAccountMenuView();
  if (view === null) return null;
  return (
    <div className="sys-nav-who">
      <AccountAvatar mark={view.trigger.mark} size={32} />
      <div className="sys-nav-who-text">
        <b title={view.head.title}>{view.head.title}</b>
        <small data-testid="settings-quote-state">{view.key.title}</small>
      </div>
    </div>
  );
}
