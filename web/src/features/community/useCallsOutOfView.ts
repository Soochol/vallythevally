import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { ChatMessageItem } from "../../api/community";
import { usePhoneLive } from "../phone-shell/usePhoneVisibility";
import { markCallsSeen } from "./chatCalls";
import { oldestMessageId } from "./chatHistory";

const IN_VIEW_RATIO = 0.5;
const THRESHOLDS = [0, 0.25, IN_VIEW_RATIO, 0.75, 1];

function isInView({ isIntersecting, intersectionRatio, intersectionRect, rootBounds }: IntersectionObserverEntry): boolean {
  if (!isIntersecting) return false;
  return intersectionRatio >= IN_VIEW_RATIO || intersectionRect.height >= (rootBounds?.height ?? Infinity) * IN_VIEW_RATIO;
}

function isShownToReader(element: Element): boolean {
  if (document.visibilityState !== "visible") return false;
  return element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
}

function usePageShows(): number {
  const [shows, setShows] = useState(0);
  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState === "visible") setShows((count) => count + 1);
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return shows;
}

export function useCallsOutOfView(
  list: HTMLElement | null,
  unseenIds: readonly number[],
  messages: readonly ChatMessageItem[],
): readonly number[] {
  const queryClient = useQueryClient();
  const [away, setAway] = useState<ReadonlySet<number>>(() => new Set());
  const pageShows = usePageShows();
  const { live } = usePhoneLive();

  useEffect(() => {
    if (!live || list === null || unseenIds.length === 0 || typeof IntersectionObserver === "undefined") return;
    const bubbleIds = new Map<Element, number>();
    const sent = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        const reports = entries.map((entry) => ({ entry, id: bubbleIds.get(entry.target)!, inView: isInView(entry) }));
        setAway((previous) => {
          const next = new Set(previous);
          for (const { id, inView } of reports) {
            if (inView) next.delete(id);
            else next.add(id);
          }
          return next;
        });
        const seen = reports
          .filter(({ entry, id, inView }) => inView && !sent.has(id) && isShownToReader(entry.target))
          .map(({ id }) => id);
        if (seen.length === 0) return;
        for (const id of seen) sent.add(id);
        markCallsSeen(queryClient, seen);
      },
      { root: list, threshold: THRESHOLDS },
    );
    for (const id of unseenIds) {
      const bubble = list.querySelector(`.ch-m[data-message-id="${id}"] .ch-b`);
      if (bubble === null) continue;
      bubbleIds.set(bubble, id);
      observer.observe(bubble);
    }
    return () => observer.disconnect();
  }, [list, live, unseenIds, messages, pageShows, queryClient]);

  return useMemo(() => {
    const oldest = oldestMessageId(messages);
    if (oldest === null) return [];
    const loaded = new Set(messages.map((message) => message.id));
    return unseenIds.filter((id) => (loaded.has(id) ? away.has(id) : id < oldest));
  }, [away, messages, unseenIds]);
}
