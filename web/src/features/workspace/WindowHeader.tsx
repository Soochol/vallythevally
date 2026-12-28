import { useWindowName, type WindowState } from "../../stores/layout";
import { CloseIcon, CollapseIcon, ExpandIcon, PinIcon } from "../../ui/icons";
import { LinkDot } from "./LinkDot";
import { closeFromHeader } from "./manage";
import { WindowHeadTitle } from "./WindowHeadTitle";
import { WindowHeadSlotHost } from "./windowHeadSlot";
import { useCloseAvailability, WindowBodyBadges, WindowHeadLeadTools, WindowHeadTools, WindowNameBadges } from "./windowHead";

type HeaderProps = {
  window: WindowState;
  maximized: boolean;
  onMaximize(): void;
  alwaysOnTop: boolean;
  onToggleAlwaysOnTop(): void;
};

export function WindowHeader({ window, maximized, onMaximize, alwaysOnTop, onToggleAlwaysOnTop }: HeaderProps) {
  const closing = useCloseAvailability(window);
  const name = useWindowName(window);
  return (
    <>
      <LinkDot window={window} selected />
      <WindowHeadTitle window={window} />
      <WindowNameBadges window={window} host="window" />
      <WindowBodyBadges window={window} host="window" />
      <WindowHeadSlotHost windowId={window.id} slot="info" />
      <WindowHeadLeadTools window={window} host="window" />
      <span className="window-actions" data-icon-tooltips=""><WindowHeadSlotHost windowId={window.id} slot="inline" /><WindowHeadTools window={window} host="window" />
        <span className="window-frame-ctl">
          <button type="button" className="window-action" data-skip-canvas-activate="" aria-label={`${name} ${alwaysOnTop ? "항상 위 해제" : "항상 위"}`} title={alwaysOnTop ? "항상 위 해제" : "항상 위"} aria-pressed={alwaysOnTop} onClick={onToggleAlwaysOnTop}><PinIcon size={14} filled={alwaysOnTop} /></button>
          <button type="button" className="window-action" data-skip-canvas-activate="" aria-label={`${name} ${maximized ? "원래 크기로" : "크게 보기"}`} title={maximized ? "원래 크기로" : "크게 보기"} aria-pressed={maximized} onClick={onMaximize}>{maximized ? <CollapseIcon size={14} /> : <ExpandIcon size={14} />}</button>
          <button type="button" className="window-action" aria-label={`${name} 닫기`} title={closing.reason ?? "닫기"} disabled={!closing.canClose} onClick={(event) => closeFromHeader(window.id, name, event.shiftKey)}><CloseIcon size={14} /></button>
        </span>
      </span>
    </>
  );
}
