import { useWindowName, type WindowState } from "../../stores/layout";
import { CloseIcon, CollapseIcon, DockIcon, ExpandIcon, PinIcon } from "../../ui/icons";
import { LinkDot } from "./LinkDot";
import { closeWindow } from "./manage";
import { useCloseAvailability, WindowBodyBadges, WindowHeadLeadTools, WindowHeadTools, WindowNameBadges } from "./windowHead";

type HeaderProps = { window: WindowState } & (
  | { action: { kind: "attach"; run(): void }; maximized?: never; onMaximize?: never; alwaysOnTop?: never; onToggleAlwaysOnTop?: never }
  | { action?: never; maximized: boolean; onMaximize(): void; alwaysOnTop: boolean; onToggleAlwaysOnTop(): void }
);

export function WindowHeader({ window, maximized, onMaximize, alwaysOnTop, onToggleAlwaysOnTop, action }: HeaderProps) {
  const closing = useCloseAvailability(window);
  const name = useWindowName(window);
  return (
    <>
      <span className="window-name">
        <span className="window-title">{name}</span>
      </span>
      <LinkDot window={window} selected />
      <WindowNameBadges window={window} host="window" />
      <WindowBodyBadges window={window} host="window" />
      <WindowHeadLeadTools window={window} host="window" />
      <span className="window-actions"><WindowHeadTools window={window} host="window" />
        <span className="window-frame-ctl">{action ? (
          <button type="button" className="window-action" aria-label={`${name} 붙이기`} title="붙이기" onClick={action.run}><DockIcon size={14} /></button>
        ) : (
          <>
            <button type="button" className="window-action" data-skip-canvas-activate="" aria-label={`${name} ${alwaysOnTop ? "항상 위 해제" : "항상 위"}`} title={alwaysOnTop ? "항상 위 해제" : "항상 위"} aria-pressed={alwaysOnTop} onClick={onToggleAlwaysOnTop}><PinIcon size={14} filled={alwaysOnTop} /></button>
            <button type="button" className="window-action" aria-label={`${name} ${maximized ? "원래 크기로" : "크게 보기"}`} title={maximized ? "원래 크기로" : "크게 보기"} aria-pressed={maximized} onClick={onMaximize}>{maximized ? <CollapseIcon size={14} /> : <ExpandIcon size={14} />}</button>
          </>
        )}
        <button type="button" className="window-action" aria-label={`${name} 닫기`} title={closing.reason ?? undefined} disabled={!closing.canClose} onClick={() => closeWindow(window.id, name)}><CloseIcon size={14} /></button></span>
      </span>
    </>
  );
}
