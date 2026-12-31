import { useEffect, useRef } from "react";
import { ownsChartKeyboard } from "../../ui/topLayer";

export interface StudioShortcutActions {
  readonly moveGroup: (delta: 1 | -1) => void;
  readonly moveRound: (delta: 1 | -1) => void;
  readonly chooseTf: (tf: StudioTf) => void;
  readonly resetView: () => void;
  readonly escape: () => void;
  readonly nextTrade: () => void;
  readonly focusMemo: () => void;
  readonly openShortcuts: () => void;
  readonly replayToggle: (() => void) | null;
  readonly replayStep: ((delta: 1 | -1) => void) | null;
  readonly replayFill: ((delta: 1 | -1) => void) | null;
}

export const STUDIO_KEYS: readonly { readonly name: string; readonly keys: readonly string[] }[] = [
  { name: "다음 종목", keys: ["J", "↓"] },
  { name: "이전 종목", keys: ["K", "↑"] },
  { name: "같은 종목의 앞뒤 매매, 복기를 움직인 뒤에는 한 봉씩", keys: ["←", "→"] },
  { name: "복기 재생 · 멈춤", keys: ["Space"] },
  { name: "앞뒤 체결로 이동", keys: ["Shift+←", "Shift+→"] },
  { name: "1분", keys: ["1"] },
  { name: "3분", keys: ["2"] },
  { name: "5분", keys: ["3"] },
  { name: "일봉", keys: ["D"] },
  { name: "차트를 처음 위치로", keys: ["0"] },
  { name: "메모 쓰기", keys: ["M"] },
  { name: "복기 안 한 다음 매매", keys: ["Ctrl+Enter"] },
];

type StudioTf = "1" | "3" | "5" | "D";

const TF_OF_KEY: Readonly<Record<string, StudioTf>> = { "1": "1", "2": "3", "3": "5", d: "D" };

export function useStudioShortcuts(actions: StudioShortcutActions): void {
  const latest = useRef(actions);
  latest.current = actions;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || ownsChartKeyboard(event)) return;
      const act = latest.current;
      const target = event.target;
      const typing = target instanceof Element && target.matches("textarea, input:not([type=range]), select");
      if (event.key === "Escape") {
        if (typing && target instanceof HTMLElement) target.blur();
        else act.escape();
        return;
      }
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        act.nextTrade();
        return;
      }
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
      const tf = TF_OF_KEY[event.key.toLowerCase()];
      const horizontal = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : null;
      if (event.key === "ArrowDown" || event.key === "j" || event.key === "ArrowUp" || event.key === "k") {
        event.preventDefault();
        act.moveGroup(event.key === "ArrowDown" || event.key === "j" ? 1 : -1);
      } else if (horizontal !== null) {
        if (target instanceof HTMLInputElement) return;
        event.preventDefault();
        if (event.shiftKey) act.replayFill?.(horizontal);
        else (act.replayStep ?? act.moveRound)(horizontal);
      } else if (event.key === " " && act.replayToggle !== null && !(target instanceof Element && target.closest("button, a, [role=option]"))) {
        event.preventDefault();
        act.replayToggle();
      } else if (tf !== undefined) {
        act.chooseTf(tf);
      } else if (event.key === "0") {
        act.resetView();
      } else if (event.key.toLowerCase() === "m") {
        event.preventDefault();
        act.focusMemo();
      } else if (event.key === "?") {
        event.preventDefault();
        act.openShortcuts();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
}
