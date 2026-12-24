import { GearIcon, UserIcon } from "../../ui/icons";
import type { AvatarMark } from "./avatarMark";
import type { AccountMenuView } from "./accountMenuView";
import "./account-menu.css";

const PROVIDER_LETTER = { naver: "N", google: "G", email: "@" } as const;

interface Props {
  mark: AvatarMark;
  dot?: AccountMenuView["trigger"]["dot"];
  size: 22 | 28 | 32 | 40;
  badge?: boolean;
}

export function AccountAvatar({ mark, dot = null, size, badge = false }: Props) {
  const hue = mark.kind === "local" ? undefined : mark.hue;
  return (
    <span className="acct-avatar" data-size={size} data-kind={mark.kind} style={hue === undefined ? undefined : { "--seed-h": hue } as React.CSSProperties} aria-hidden="true">
      {mark.kind === "initials" && <span className="acct-avatar-text">{mark.text}</span>}
      {mark.kind === "seed" && <UserIcon size={Math.round(size * 0.55)} />}
      {mark.kind === "local" && <GearIcon size={Math.round(size * 0.55)} />}
      {badge && mark.kind !== "local" && <span className="acct-avatar-badge">{PROVIDER_LETTER[mark.provider]}</span>}
      {dot !== null && <span className="acct-avatar-dot" data-tone={dot} />}
    </span>
  );
}
