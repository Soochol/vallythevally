import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchReleaseNotes, markReleaseNotes, type ReleaseMark, type ReleaseNote, type ReleaseNotes } from "../../api/releaseNotes";
import { useUiStore } from "../../stores/ui";
import { useInboxEnabled } from "../alert-center/useReceivedAlerts";
import { isOpeningRush } from "../moment-help/progress";
import { useServerTime } from "../status/useServerTime";
import { itemsOf, newestPublishedAt, unreadReleases } from "./releaseModel";

export const RELEASE_NOTES_KEY = ["release-notes"] as const;
const REFRESH_MS = 10 * 60_000;
const NO_RELEASES: readonly ReleaseNote[] = [];

export function useReleaseNotes() {
  const enabled = useInboxEnabled();
  return useQuery({ queryKey: RELEASE_NOTES_KEY, queryFn: ({ signal }) => fetchReleaseNotes(signal), enabled, staleTime: REFRESH_MS, refetchInterval: REFRESH_MS, retry: false });
}

export function useUnreadReleases(): readonly ReleaseNote[] {
  const shown = useUiStore((s) => s.prefs.releaseNews);
  const { data } = useReleaseNotes();
  return useMemo(() => (shown && data !== undefined ? unreadReleases(data) : NO_RELEASES), [shown, data]);
}

export function useUnreadCount(): number {
  const count = itemsOf(useUnreadReleases()).length;
  const rush = isOpeningRush(useServerTime("minute") * 1000);
  const [shownBefore, setShownBefore] = useState(false);
  const shown = rush && !shownBefore ? 0 : count;
  useEffect(() => setShownBefore(shown > 0), [shown]);
  return shown;
}

export function useMarkReleases(): (mark: ReleaseMark) => void {
  const client = useQueryClient();
  return useCallback((mark) => {
    const notes = client.getQueryData<ReleaseNotes>(RELEASE_NOTES_KEY);
    if (notes === undefined) return;
    const throughMs = newestPublishedAt(notes.releases);
    if (throughMs <= (mark === "read" ? notes.readThroughMs : notes.popupThroughMs)) return;
    client.setQueryData<ReleaseNotes>(RELEASE_NOTES_KEY, { ...notes, popupThroughMs: Math.max(notes.popupThroughMs, throughMs), ...(mark === "read" ? { readThroughMs: throughMs } : {}) });
    markReleaseNotes(mark, throughMs).catch(() => undefined);
  }, [client]);
}
