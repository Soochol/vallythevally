import { useEffect, useState } from "react";
import { addKey, keyLabel, keyOf, moveKey, removeKey, resetAction, resetAllActions } from "../../lib/hotkeys";
import { topic } from "../../lib/josa";
import { useUiStore } from "../../stores/ui";
import type { HotkeyNotice } from "./HotkeyActionRow";
import { useHotkeyRecording } from "./hotkeyRecording";
import { lockedReason } from "./hotkeysView";

const MODIFIER_ONLY = /^(Control|Alt|Shift|Meta)(Left|Right)$/;

export const hotkeyNoticeText = (notice: HotkeyNotice): string => {
  if (notice.kind === "taken") return `${topic(keyLabel(notice.key))} "${notice.by.name}"에 쓰고 있습니다. 이 동작으로 옮길까요?`;
  if (notice.kind === "locked") return `${topic(keyLabel(notice.key))} 바꿀 수 없는 키입니다. ${lockedReason(notice.key)}`.trim();
  return "이미 이 동작의 키입니다";
};

export function useHotkeyEditor() {
  const hotkeys = useUiStore((s) => s.prefs.hotkeys);
  const setHotkeys = useUiStore((s) => s.setHotkeys);
  const recordingId = useHotkeyRecording((s) => s.actionId);
  const startRecording = useHotkeyRecording((s) => s.start);
  const stopRecording = useHotkeyRecording((s) => s.stop);
  const [notice, setNotice] = useState<HotkeyNotice | null>(null);
  const [replacing, setReplacing] = useState<{ actionId: string; key: string } | null>(null);
  const withoutReplaced = (next: typeof hotkeys, actionId: string) => (replacing?.actionId === actionId ? removeKey(next, actionId, replacing.key) : next);

  useEffect(() => {
    if (recordingId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (MODIFIER_ONLY.test(e.code)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      stopRecording();
      if (e.code === "Escape") return;
      const key = keyOf(e);
      const result = addKey(hotkeys, recordingId, key);
      if (result.kind === "added") {
        setHotkeys(withoutReplaced(result.hotkeys, recordingId));
        setNotice(null);
      } else if (result.kind === "taken") setNotice({ actionId: recordingId, kind: "taken", key, by: result.by });
      else setNotice({ actionId: recordingId, kind: result.kind, key });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recordingId, replacing, hotkeys, setHotkeys, stopRecording]);

  useEffect(() => stopRecording, [stopRecording]);

  return {
    hotkeys,
    recordingId,
    notice,
    replacing,
    clearNotice: () => setNotice(null),
    quit: () => {
      stopRecording();
      setNotice(null);
    },
    record: (actionId: string) => {
      setReplacing(null);
      setNotice(null);
      if (recordingId === actionId) stopRecording();
      else startRecording(actionId);
    },
    replace: (actionId: string, key: string) => {
      setNotice(null);
      setReplacing({ actionId, key });
      if (recordingId === actionId) stopRecording();
      else startRecording(actionId);
    },
    remove: (actionId: string, key: string) => {
      setNotice(null);
      setHotkeys(removeKey(hotkeys, actionId, key));
    },
    reset: (actionId: string) => {
      setNotice(null);
      setHotkeys(resetAction(hotkeys, actionId));
    },
    resetAll: () => {
      setNotice(null);
      setHotkeys(resetAllActions());
    },
    takeOver: () => {
      if (notice?.kind !== "taken") return;
      setHotkeys(withoutReplaced(moveKey(hotkeys, notice.actionId, notice.key), notice.actionId));
      setNotice(null);
    },
  };
}
