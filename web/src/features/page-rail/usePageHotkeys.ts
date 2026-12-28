import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { isPublicMode } from "../../api/serverMode";
import { isEffectHotkey, matchPageHotkey } from "../../lib/hotkeys";
import { isTypingTarget } from "../../lib/typingTarget";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore } from "../../stores/selection";
import { currentActionKeys } from "../../stores/ui";
import { passVisitorGate } from "../../stores/visitorGate";
import { ownsChartKeyboard } from "../../ui/topLayer";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { openSystemSettings } from "../system-settings/open";
import { isPageShown, type PageId, pathOfPage } from "./pages";

const PAGES_WITH_OWN_SHEET_KEY: ReadonlySet<PageId> = new Set<PageId>(["workspace", "journal", "backtest"]);

const opensSheet = (event: KeyboardEvent) => event.code === "Slash" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;

export function usePageHotkeys(enabled: boolean, page: PageId) {
  const navigate = useNavigate();
  const go = useRef(navigate);
  go.current = navigate;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || isTypingTarget(event.target)) return;
      const overview = useLayoutMenuPresentation.getState().surface.kind === "menu";
      if (useSelectionStore.getState().dialog !== null || (ownsChartKeyboard(event) && !overview)) return;
      const keys = currentActionKeys();
      const take = () => {
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const wanted = matchPageHotkey(event, keys);
      if (wanted !== null) {
        if (!isPageShown(wanted, isPublicMode(), { signedIn: useAccountStore.getState().status?.state === "signed_in" })) return;
        take();
        if (!passVisitorGate({ page: wanted })) return;
        if (overview) layoutMenu.dismissMenu();
        if (wanted !== page) void go.current(pathOfPage(wanted));
        return;
      }
      if (page === "workspace") return;
      if (isEffectHotkey(event, keys, "systemSettings")) {
        take();
        openSystemSettings();
      } else if (!PAGES_WITH_OWN_SHEET_KEY.has(page) && opensSheet(event)) {
        take();
        useSelectionStore.getState().openHotkeySheet();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, page]);
}
