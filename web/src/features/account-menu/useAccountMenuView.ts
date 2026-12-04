import { useMemo } from "react";
import { usePublicMode } from "../../public-mode/serverMode";
import { useAccountStore } from "../../stores/account";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { useUiStore } from "../../stores/ui";
import { accountMenuView, type AccountMenuView } from "./accountMenuView";

export function useAccountMenuView(): AccountMenuView | null {
  const status = useAccountStore((s) => s.status);
  const link = useKiwoomLinkStore((s) => s.status);
  const publicMode = usePublicMode();
  const displayName = useUiStore((s) => s.prefs.profile.displayName);
  return useMemo(() => accountMenuView({ status, link, publicMode, displayName }), [status, link, publicMode, displayName]);
}
