import { useCallback } from "react";
import { useNavigate } from "react-router";
import { useServerModeStore } from "../../api/serverMode";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import type { SymbolTarget } from "../../stores/layout";
import { useLoginPrompt } from "../landing/loginPrompt";
import { pathOfPage } from "../page-rail/pages";
import { resolveSignedOutView } from "../shell/signedOutRoute";
import { useSendSymbol } from "./sendSymbol";

const pathnameOf = (path: string): string => path.split("?", 1)[0]!;

export function useOpenOrLogin(): (path: string, trigger: HTMLElement, open?: () => void) => void {
  const navigate = useNavigate();
  const toggle = useLoginPrompt()?.toggle;
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const visitorAccess = useServerModeStore((state) => state.visitorAccess);
  return useCallback(
    (path, trigger, open = () => navigate(path)) => {
      const view = resolveSignedOutView({ pathname: pathnameOf(path), signedOutRedirect: false, desktop, visitorAccess });
      if (toggle !== undefined && view.kind === "redirect") toggle(trigger, path);
      else open();
    },
    [navigate, toggle, desktop, visitorAccess],
  );
}

export function useSendSymbolOrLogin(): (target: SymbolTarget, trigger: HTMLElement) => void {
  const open = useOpenOrLogin();
  const send = useSendSymbol();
  return useCallback((target, trigger) => open(`${pathOfPage("workspace")}?symbol=${encodeURIComponent(target.code)}`, trigger, () => send(target)), [open, send]);
}
