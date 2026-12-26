import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { ChatMessageItem } from "../../api/community";
import { CHAT_CALLS_KEY } from "./chatCalls";
import { loadChatBackTo } from "./chatHistory";

export function useCallJump(
  list: HTMLElement | null,
  messages: readonly ChatMessageItem[],
  stickToBottomRef: RefObject<boolean>,
  onFailed: (error: unknown) => void,
): (id: number) => Promise<void> {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<number | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (target === null || list === null) return;
    const row = list.querySelector(`.ch-m[data-message-id="${target}"]`);
    if (row === null) return;
    const rowBox = row.getBoundingClientRect();
    stickToBottomRef.current = false;
    list.scrollTop += rowBox.top - list.getBoundingClientRect().top - (list.clientHeight - rowBox.height) / 2;
    setTarget(null);
  }, [list, messages, stickToBottomRef, target]);

  return useCallback(
    async (id: number) => {
      if (busy.current) return;
      busy.current = true;
      stickToBottomRef.current = false;
      setTarget(id);
      try {
        if ((await loadChatBackTo(queryClient, id)) === "gone") {
          setTarget(null);
          await queryClient.invalidateQueries({ queryKey: CHAT_CALLS_KEY });
        }
      } catch (error) {
        setTarget(null);
        onFailed(error);
      } finally {
        busy.current = false;
      }
    },
    [onFailed, queryClient, stickToBottomRef],
  );
}
