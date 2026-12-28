import { useMemo } from "react";
import { usePublicMode } from "../../api/serverMode";
import { useSessionProfileStore } from "../../session/session";
import { useAccountStore } from "../../stores/account";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { accountMenuView, type AccountMenuView } from "./accountMenuView";
import { usePublicQuoteLink } from "./publicQuoteLink";

export function useAccountMenuView(): AccountMenuView | null {
  const status = useAccountStore((s) => s.status);
  const link = useKiwoomLinkStore((s) => s.status);
  const publicLink = usePublicQuoteLink();
  const publicMode = usePublicMode();
  const chosenNickname = useSessionProfileStore((s) => s.chosenNickname);
  const nickname = useSessionProfileStore((s) => s.nickname);
  return useMemo(() => accountMenuView({ status, link, publicLink, publicMode, chosenNickname, nickname }), [status, link, publicLink, publicMode, chosenNickname, nickname]);
}
