import { ApiRequestError, sendJson } from "../api/http";
import { withReadRetry } from "../api/retry";
import { fetchLayout, layoutPath, fetchLayouts, fetchOtherLayoutWindows, fetchUiState, fetchWatchlists } from "../api/userData";
import { MAX_WATCH_GROUPS } from "../lib/watchlist";
import { followLastMinute } from "../stores/lastMinute";
import { chartWindows, useLayoutStore } from "../stores/layout";
import { SAVE_TARGETS, usePersistStore } from "../stores/persist";
import { useSelectionStore } from "../stores/selection";
import { useUiStore } from "../stores/ui";
import { useWatchlistStore } from "../stores/watchlist";
import { type Autosave, startAutosave } from "./autosave";
import { DEFAULT_OPEN_MESSAGE, takeDefaultOpenRequest } from "./defaultOpen";
import { layoutReceipt } from "./layoutReceipt";
import { restore } from "./restore";
import { clearUnsaved, readUnsaved } from "./unsaved";
import { DEFAULT_UI_PREFS } from "./uiState";

export const OFFLINE_MESSAGE = "서버에 연결하지 못해 기본 화면으로 열었습니다. 바꾼 것은 저장하지 않습니다";

let running: Autosave | null = null;
let suspended = false;
let visibilityListener: (() => void) | null = null;
let bootAbort: AbortController | null = null;

export function suspendSetup() {
  suspended = true;
  bootAbort?.abort();
  bootAbort = null;
  if (visibilityListener !== null) {
    document.removeEventListener("visibilitychange", visibilityListener);
    visibilityListener = null;
  }
  running?.stop();
  running = null;
}

function openWithDefaults(message: string) {
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  followLastMinute();
  usePersistStore.getState().setPhase({ kind: "offline", message });
}

export async function boot() {
  if (suspended) return;
  bootAbort?.abort();
  bootAbort = null;
  const toast = (text: string) => useSelectionStore.getState().showToast(text);
  if (takeDefaultOpenRequest()) {
    openWithDefaults(DEFAULT_OPEN_MESSAGE);
    toast(DEFAULT_OPEN_MESSAGE);
    return;
  }
  const controller = new AbortController();
  bootAbort = controller;
  const { setPhase } = usePersistStore.getState();
  try {
    const restored = await restore({
      uiState: () => withReadRetry((s) => fetchUiState(s), controller.signal),
      layouts: () => withReadRetry((s) => fetchLayouts(s), controller.signal),
      layout: (id) => withReadRetry((s) => fetchLayout(id, s), controller.signal),
      watchlists: () => withReadRetry((s) => fetchWatchlists(s), controller.signal),
      unsaved: readUnsaved,
    });
    if (suspended || controller.signal.aborted) return;
    useLayoutStore.getState().load(restored.layout);
    useSelectionStore.setState({ activeCell: chartWindows(restored.layout)[0]!.id, hoveredCell: null });
    useUiStore.getState().load(restored.ui.prefs, restored.ui.extra);
    useWatchlistStore.getState().load(restored.watchlists);
    for (const notice of restored.watchlistNotices) {
      toast(`${notice.listName}의 메모가 ${MAX_WATCH_GROUPS}개라 미분류 ${notice.count}종목을 ${notice.groupName === "" ? "목록" : `'${notice.groupName}'`} 끝에 넣었습니다`);
    }
    for (const target of SAVE_TARGETS) clearUnsaved(target, restored.serverRevisions[target], target === "layout" ? layoutPath(restored.layout.id) : undefined);
    const autosave = startAutosave({ put: (path, json, o) => sendJson("PUT", path, json, o), toast, revisions: restored.revisions, serverCharts: restored.serverCharts, receipt: layoutReceipt, otherLayoutWindows: (excludeLayoutId) => fetchOtherLayoutWindows(excludeLayoutId) });
    running = autosave;
    followLastMinute();
    // 탭을 닫거나 새로고침할 때도 hidden이 온다. 미저장 본문은 편집마다 이미 남겨 두었으므로 여기서는 보내 보기만 한다.
    if (visibilityListener !== null) document.removeEventListener("visibilitychange", visibilityListener);
    visibilityListener = () => {
      if (document.visibilityState === "hidden") running?.flush();
    };
    document.addEventListener("visibilitychange", visibilityListener);
    setPhase({ kind: "ready" });
    if (restored.layoutDirty) autosave.savers.layout.changed();
    if (restored.uiDirty) autosave.savers.ui.changed();
    if (restored.watchlistDirty) autosave.savers.watchlist.changed();
  } catch (e) {
    if (suspended || controller.signal.aborted) return;
    console.warn("마지막 화면을 되살리지 못했습니다", e);
    const reason = e instanceof ApiRequestError ? e.message : String(e);
    openWithDefaults(`${OFFLINE_MESSAGE} (${reason})`);
    toast(OFFLINE_MESSAGE);
  } finally {
    if (bootAbort === controller) bootAbort = null;
  }
}
