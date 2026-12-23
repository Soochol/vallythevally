import { useEffect, useRef } from "react";
import { ownsChartKeyboard } from "../../ui/topLayer";

export interface StudioShortcutActions {
  readonly moveGroup: (delta: 1 | -1) => void;
  readonly moveRound: (delta: 1 | -1) => void;
  readonly chooseTf: (tf: "1" | "3" | "5" | "D") => void;
  readonly resetView: () => void;
  readonly escape: () => void;
  readonly nextTrade: () => void;
  readonly focusMemo: () => void;
  readonly openShortcuts: () => void;
  readonly replayToggle: (() => void) | null;
  readonly replayStep: ((delta: 1 | -1) => void) | null;
}

export const SHORTCUT_ROWS: readonly (readonly [string, string])[] = [
  ["↑ ↓ / j k", "다음·이전 종목"],
  ["← →", "같은 종목의 다음·이전 회차. 다시 보는 중에는 한 봉씩"],
  ["Space", "다시 보기·멈춤"],
  ["1 3 5 D", "봉 주기"],
  ["0", "차트를 처음 위치로"],
  ["M", "메모 쓰기"],
  ["Ctrl Enter", "저장하고 다음 매매"],
  ["Esc", "입력 끝내기, 다시 보기 닫기, 조건 지우기"],
  ["?", "단축키 보기"],
];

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
      const horizontal = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : null;
      if (event.key === "ArrowDown" || event.key === "j" || event.key === "ArrowUp" || event.key === "k") {
        event.preventDefault();
        act.moveGroup(event.key === "ArrowDown" || event.key === "j" ? 1 : -1);
      } else if (horizontal !== null) {
        if (target instanceof HTMLInputElement) return;
        event.preventDefault();
        (act.replayStep ?? act.moveRound)(horizontal);
      } else if (event.key === " " && act.replayToggle !== null && !(target instanceof Element && target.closest("button, a, [role=option]"))) {
        event.preventDefault();
        act.replayToggle();
      } else if (event.key === "1" || event.key === "3" || event.key === "5" || event.key.toLowerCase() === "d") {
        act.chooseTf(event.key.toUpperCase() as "1" | "3" | "5" | "D");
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
