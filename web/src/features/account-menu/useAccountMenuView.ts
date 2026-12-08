import { useMemo } from "react";
import { usePublicMode } from "../../public-mode/serverMode";
import { useSessionProfileStore } from "../../public-mode/session";
import { useAccountStore } from "../../stores/account";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { keyLabel } from "../../lib/hotkeys";
import { useActionKeys, useUiStore } from "../../stores/ui";
import { accountMenuView, type AccountMenuView } from "./accountMenuView";
import { usePublicQuoteLink } from "./publicQuoteLink";

export function useAccountMenuView(): AccountMenuView | null {
  const status = useAccountStore((s) => s.status);
  const link = useKiwoomLinkStore((s) => s.status);
  const publicLink = usePublicQuoteLink();
  const publicMode = usePublicMode();
  const displayName = useUiStore((s) => s.prefs.profile.displayName);
  const nickname = useSessionProfileStore((s) => s.nickname);
  const firstKey = useActionKeys().systemSettings?.[0];
  const settingsKey = firstKey === undefined ? null : keyLabel(firstKey);
  return useMemo(() => accountMenuView({ status, link, publicLink, publicMode, displayName, nickname, settingsKey }), [status, link, publicLink, publicMode, displayName, nickname, settingsKey]);
}
