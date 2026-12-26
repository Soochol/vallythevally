import { useMemo } from "react";
import { usePublicMode } from "../../api/serverMode";
import { useSessionProfileStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { keyLabel } from "../../lib/hotkeys";
import { useActionKeys } from "../../stores/ui";
import { accountMenuView, type AccountMenuView } from "./accountMenuView";
import { usePublicQuoteLink } from "./publicQuoteLink";

export function useAccountMenuView(): AccountMenuView | null {
  const status = useAccountStore((s) => s.status);
  const link = useKiwoomLinkStore((s) => s.status);
  const publicLink = usePublicQuoteLink();
  const publicMode = usePublicMode();
  const chosenNickname = useSessionProfileStore((s) => s.chosenNickname);
  const nickname = useSessionProfileStore((s) => s.nickname);
  const firstKey = useActionKeys().systemSettings?.[0];
  const settingsKey = firstKey === undefined ? null : keyLabel(firstKey);
  return useMemo(() => accountMenuView({ status, link, publicLink, publicMode, chosenNickname, nickname, settingsKey }), [status, link, publicLink, publicMode, chosenNickname, nickname, settingsKey]);
}
